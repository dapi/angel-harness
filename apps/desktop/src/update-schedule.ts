/** Ordinary feed polling; policy queries and user-authorized transfers keep their own lifetimes. */

import { resolveDurationMs } from './duration-env.ts'
import type { DesktopUpdateCoordinator } from './update-coordinator.ts'
import type { DesktopUpdateState } from './ipc.ts'

/** Validated polling delays; maxBackoffMs caps the final randomized delay. */
export interface DesktopUpdateScheduleConfig {
  readonly intervalMs: number
  readonly maxBackoffMs: number
  readonly jitter: number
  readonly retryMs?: number
}

/**
 * Resolve ordinary-update polling settings without changing mandatory-policy scheduling.
 * @param env - Desktop process environment.
 * @param background - Whether this is the Angel background schedule; defaults to the legacy schedule.
 * @returns Validated durations and fractional jitter.
 */
export function resolveDesktopUpdateScheduleConfig(env: NodeJS.ProcessEnv, background = false): DesktopUpdateScheduleConfig {
  const intervalMs = resolveDurationMs(env, 'DSH_DESKTOP_UPDATE_CHECK_INTERVAL_MS', background ? 86_400_000 : 600_000)
  const backoffDefault = background ? Math.min(intervalMs * 2, 2_147_483_647) : intervalMs
  const maxBackoffMs = resolveDurationMs(env, 'DSH_DESKTOP_UPDATE_CHECK_MAX_BACKOFF_MS', Math.max(backoffDefault, 3_600_000))
  const jitter = Number(env.DSH_DESKTOP_UPDATE_CHECK_JITTER ?? 0.2)
  if (!Number.isFinite(jitter) || jitter < 0 || jitter > 1 || maxBackoffMs < intervalMs) {
    throw new Error('desktop update: check jitter must be in [0, 1] and max backoff must cover the check interval')
  }
  return { intervalMs, maxBackoffMs, jitter, ...(background ? { retryMs: Math.min(60_000, intervalMs) } : {}) }
}

/** One completion-based deadline shared by periodic, foreground, resume, and explicit checks. */
export class DesktopUpdateSchedule {
  private timer: ReturnType<typeof setTimeout> | undefined
  private pending: Promise<DesktopUpdateState> | undefined
  private activeChecks = 0
  private disposed = false
  private nextCheck = -Infinity
  private failureDelay: number | undefined

  /**
   * @param updates - Coordinator that joins network checks and retains prepared packages.
   * @param config - Validated polling options.
   * @param random - Instance-local uniform sample in [0, 1).
   * @param now - Monotonic milliseconds, independent of wall-clock corrections.
   * @param onAvailable - Optional background transfer trigger, invoked by the final joined caller.
   */
  constructor(
    private readonly updates: Pick<DesktopUpdateCoordinator, 'check' | 'state'>,
    private readonly config: DesktopUpdateScheduleConfig,
    private readonly random: () => number = Math.random,
    private readonly now: () => number = () => performance.now(),
    private readonly onAvailable?: (version: string) => void,
  ) {}

  /**
   * Start immediately when due; explicit requests bypass the deadline and share in-flight work.
   * @param manual - Whether a check failure must be visible, including when joining an automatic request.
   * @param force - Whether policy arrival or explicit intent bypasses the automatic deadline.
   * @returns Current state when not due, otherwise the coordinator result. Disposal rejects new work.
   */
  async check(manual = false, force = manual): Promise<DesktopUpdateState> {
    if (this.disposed) throw new Error('desktop update: polling is disposed')
    if (this.pending !== undefined && !manual) return this.pending
    if (!force && this.now() < this.nextCheck) return this.updates.state
    clearTimeout(this.timer)
    this.timer = undefined
    this.activeChecks++
    this.pending = Promise.resolve().then(() => {
      if (this.disposed) throw new Error('desktop update: polling is disposed')
      return this.updates.check(manual)
    }).then(
      (state) => {
        if (this.complete(state.phase === 'error' && state.failedOperation === 'check')
          && state.phase === 'available' && state.version !== undefined) this.onAvailable?.(state.version)
        return state
      },
      (error: unknown) => { this.complete(true); throw error },
    )
    return this.pending
  }

  /** Stop timers and prevent late completion from rearming; the coordinator owns pending network teardown. */
  dispose(): void {
    this.disposed = true
    clearTimeout(this.timer)
    this.timer = undefined
  }

  private complete(failed: boolean): boolean {
    // Joined manual callers publish through the coordinator but advance the retry delay only once.
    if (--this.activeChecks !== 0) return false
    this.pending = undefined
    this.schedule(failed)
    return !this.disposed
  }

  private schedule(failed: boolean): void {
    if (this.disposed) return
    const { intervalMs, maxBackoffMs, jitter } = this.config
    // A failed startup poll should not suppress Angel updates for two days.
    const firstRetry = this.config.retryMs ?? intervalMs * 2
    this.failureDelay = failed ? Math.min(maxBackoffMs, this.failureDelay === undefined ? firstRetry : this.failureDelay * 2) : undefined
    const base = this.failureDelay ?? intervalMs
    const lower = Math.max(1_000, base * (1 - jitter))
    const upper = Math.min(maxBackoffMs, base * (1 + jitter))
    const delay = Math.round(lower + (upper - lower) * this.random())
    this.nextCheck = this.now() + delay
    this.timer = setTimeout(() => {
      void this.check(false, true).catch((error: unknown) => { console.error(error) })
    }, delay)
  }
}

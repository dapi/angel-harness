/** Wait for native macOS staging without requesting a relaunch. */
import type { AutoUpdater } from 'electron'

/**
 * Prepare the exact ZIP already served by MacUpdater's loopback feed. Do not use this after a native restart handoff.
 * @param updater - Electron's native updater, whose feed MacUpdater assigned during download.
 * @param timeoutMs - Maximum wait; a timeout does not cancel native staging.
 * @returns When native staging reports readiness. A failure does not establish whether a late install will occur.
 */
export function stageMacUpdateOnQuit(updater: AutoUpdater, timeoutMs: number): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const cleanup = (): void => {
      clearTimeout(timer)
      updater.off('update-downloaded', ready)
      updater.off('update-not-available', missing)
      updater.off('error', failed)
    }
    const ready = (): void => { cleanup(); resolve() }
    const failed = (error: Error): void => { cleanup(); reject(error) }
    const missing = (): void => { failed(new Error('desktop update: native staging found no update')) }
    const timer = setTimeout(() => { failed(new Error('desktop update: native staging outcome unconfirmed')) }, timeoutMs)
    updater.once('update-downloaded', ready)
    updater.once('update-not-available', missing)
    updater.once('error', failed)
    try { updater.checkForUpdates() } catch (error) { cleanup(); reject(error) }
  })
}

/** Fresh authorization for one Angel Desktop installer, independent of minimum-version policy. */

/** Release coordinates. The publisher must never replace the bytes at an existing coordinate. */
export interface DesktopUpdateTarget {
  readonly channel: 'stable'
  readonly platform: 'darwin' | 'win32'
  readonly arch: 'arm64' | 'x64'
  readonly version: string
}

/** An explicit denial differs from a failure to obtain a decision. */
export type DesktopUpdateAdmission = 'allowed' | 'revoked' | 'unavailable'

/**
 * Read the HTTPS origin embedded by the Angel packager. No runtime override is accepted.
 * @param manifest - Packaged application manifest.
 * @returns The validated origin or undefined when Angel updates are not configured.
 */
export function desktopUpdateOrigin(manifest: unknown): string | undefined {
  if (typeof manifest !== 'object' || manifest === null || !('dshAngelUpdateOrigin' in manifest)) return undefined
  const value = manifest.dshAngelUpdateOrigin
  if (typeof value !== 'string' || new URL(value).origin !== value || !value.startsWith('https://')) {
    throw new Error('desktop update: invalid packaged Angel HTTPS origin')
  }
  return value
}

/**
 * Request an uncached, version-specific decision from the trusted Angel origin.
 * @param origin - Validated packaged HTTPS origin, or a loopback origin in a test fixture.
 * @param target - Exact prepared release identity.
 * @param timeoutMs - Per-attempt deadline, including the response body.
 * @param request - Fetch transport; defaults to the main-process Fetch.
 * @param pause - Backoff between transient failures.
 * @returns Allowed only for an exact affirmative response; every transport or protocol failure is unavailable.
 */
export async function checkDesktopUpdateAdmission(
  origin: string, target: DesktopUpdateTarget, timeoutMs: number, request: typeof fetch = fetch,
  pause: (ms: number) => Promise<void> = ms => new Promise(resolve => setTimeout(resolve, ms)),
): Promise<DesktopUpdateAdmission> {
  const url = new URL('/api/v1/desktop-updates/admission', origin)
  for (const key of ['channel', 'platform', 'arch', 'version'] as const) url.searchParams.set(key, target[key])
  // A quit must stay bounded even if connectivity disappears after the download.
  for (const delay of [0, 250, 750]) {
    if (delay) await pause(delay)
    const signal = AbortSignal.timeout(timeoutMs)
    try {
      const response = await request(url, {
        signal, cache: 'no-store', credentials: 'omit', redirect: 'manual',
      })
      if (!response.ok) {
        void response.body?.cancel().catch(() => {})
        if ([408, 500, 502, 503, 504].includes(response.status)) continue
        return 'unavailable'
      }
      const result: unknown = await response.json()
      if (typeof result !== 'object' || result === null || !('decision' in result)
        || !('channel' in result) || result.channel !== target.channel
        || !('platform' in result) || result.platform !== target.platform
        || !('arch' in result) || result.arch !== target.arch
        || !('version' in result) || result.version !== target.version) return 'unavailable'
      return result.decision === 'allowed' || result.decision === 'revoked' ? result.decision : 'unavailable'
    } catch (error) {
      if (signal.aborted || error instanceof TypeError) continue
      if (error instanceof Error) return 'unavailable'
      throw error
    }
  }
  return 'unavailable'
}

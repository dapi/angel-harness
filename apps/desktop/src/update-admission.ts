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
 * @param timeoutMs - Total request deadline, including the response body.
 * @param request - Fetch transport; defaults to the main-process Fetch.
 * @returns Allowed only for an exact affirmative response; every transport or protocol failure is unavailable.
 */
export async function checkDesktopUpdateAdmission(
  origin: string, target: DesktopUpdateTarget, timeoutMs: number, request: typeof fetch = fetch,
): Promise<DesktopUpdateAdmission> {
  const url = new URL('/api/v1/desktop-updates/admission', origin)
  for (const [key, value] of Object.entries(target)) url.searchParams.set(key, value)
  try {
    const response = await request(url, {
      signal: AbortSignal.timeout(timeoutMs), cache: 'no-store', credentials: 'omit', redirect: 'error',
    })
    if (!response.ok) return 'unavailable'
    const result: unknown = await response.json()
    if (typeof result !== 'object' || result === null || !('decision' in result)
      || !('channel' in result) || result.channel !== target.channel
      || !('platform' in result) || result.platform !== target.platform
      || !('arch' in result) || result.arch !== target.arch
      || !('version' in result) || result.version !== target.version) return 'unavailable'
    return result.decision === 'allowed' || result.decision === 'revoked' ? result.decision : 'unavailable'
  } catch (error) {
    if (error instanceof Error) return 'unavailable'
    throw error
  }
}

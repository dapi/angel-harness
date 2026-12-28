/** A separate feed for internally signed macOS ARM64 pilots. */
export const pilotOrigin = 'https://gateway.angelagency.ru'
export const pilotPath = '/desktop-updates/pilot/mac-arm64/'

/** @param {string} version Packaged, strictly increasing pilot version. */
export function pilotNumber(version) {
  return /^\d+\.\d+\.\d+-test\.pilot\.([1-9]\d{0,3})$/u.exec(version)?.[1]
}

/**
 * Reject incompatible account layers before creating signed output.
 * @param {string} version Pilot version from the packaged application.
 * @param {(path: string) => any} packaged JSON reader scoped to app.asar.
 */
export function verifyAngelPilotAccount(version, packaged) {
  const product = packaged('dsh/desktop-runtime.json').release.version
  const account = packaged('dsh/node_modules/@deepseek-ai/dsh-angel-account/package.json')
  if (!pilotNumber(version) || version !== `${product}-test.pilot.${pilotNumber(version)}` ||
      packaged('dsh/package.json').version !== product || account.name !== '@deepseek-ai/dsh-angel-account' ||
      account.version !== product || account.engines?.dsh !== product) {
    throw new Error(`Angel Account version and engines.dsh must match packaged runtime ${product}`)
  }
}

/** A separate feed for internally signed macOS ARM64 pilots. */
export const pilotOrigin = 'https://gateway.angelagency.ru'
export const pilotPath = '/desktop-updates/pilot/mac-arm64/'

/** @param {string} version Packaged, strictly increasing pilot version. */
export function pilotNumber(version) {
  return /^\d+\.\d+\.\d+-test\.pilot\.([1-9]\d{0,3})$/u.exec(version)?.[1]
}

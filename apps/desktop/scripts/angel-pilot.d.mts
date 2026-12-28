/** Fixed origin and update path for the signed Apple Silicon pilot. */
export const pilotOrigin: string
export const pilotPath: string
export function pilotNumber(version: string): string | undefined
export function verifyAngelPilotAccount(version: string, packaged: (path: string) => unknown): void

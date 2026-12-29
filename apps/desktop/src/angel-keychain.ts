/** The packaged main process brokers only the private Host's Angel grant. */
import { randomUUID } from 'node:crypto'
import { readFile, rename, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import type { ChildProcess } from 'node:child_process'

type Operation = 'read' | 'write' | 'erase'
type Exchange = (operation: Operation, value: string) => Promise<string | null>

type Protection = Pick<typeof import('electron').safeStorage, 'isEncryptionAvailable' | 'encryptString' | 'decryptString'>

/** Persist only DPAPI ciphertext for this Windows user. The Host never chooses the path. */
export async function windowsExchange(path: string, protection: Protection, operation: Operation, value: string): Promise<string | null> {
  if (operation === 'erase') {
    await rm(path, { force: true })
    return null
  }
  if (!protection.isEncryptionAvailable()) throw new Error('Windows account storage unavailable')
  if (operation === 'read') {
    let ciphertext: Buffer
    try {
      ciphertext = await readFile(path)
    } catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return null
      throw error
    }
    if (!ciphertext.length || ciphertext.length > 131072) throw new Error('Invalid encrypted grant')
    return protection.decryptString(ciphertext)
  }
  const encrypted = protection.encryptString(value)
  if (!encrypted.length) throw new Error('Windows encryption failed')
  const temporary = path + '.' + randomUUID()
  try {
    await writeFile(temporary, encrypted, { flag: 'wx', flush: true })
    await rename(temporary, path)
  } finally {
    await rm(temporary, { force: true })
  }
  return null
}

function nativeExchange(operation: Operation, value: string): Promise<string | null> {
  if (process.platform === 'win32') {
    const { app, safeStorage } = createRequire(import.meta.url)('electron') as typeof import('electron')
    if (!app.isPackaged || process.arch !== 'x64') throw new Error('Windows account storage unavailable')
    return windowsExchange(join(app.getPath('userData'), 'angel-authentik.dpapi'), safeStorage, operation, value)
  }
  const bridge = createRequire(import.meta.url)(join(process.resourcesPath, 'angel-keychain.node')) as { exchange: Exchange }
  return bridge.exchange(operation, value)
}

/** Reply on the specific Host pipe only. No renderer or network transport.
 * @param child Private Node-mode host.
 * @param message Untrusted request from the host.
 * @param exchange Native XPC transport, replaceable for tests.
 */
export async function answerAngelKeychain(child: Pick<ChildProcess, 'connected' | 'send'>, message: object,
  exchange: Exchange = nativeExchange): Promise<void> {
  if (!('id' in message) || typeof message.id !== 'string' || !/^[a-f0-9-]{36}$/u.test(message.id)) return
  const reply = { type: 'angel-keychain-result', id: message.id }
  let result: { ok: boolean; value?: string | null } = { ok: false }
  try {
    const op = 'operation' in message ? message.operation : undefined
    const data = 'value' in message ? message.value : undefined
    if ((op === 'read' || op === 'erase' || op === 'write') && typeof data === 'string'
      && (op === 'write' ? data.length > 0 && Buffer.byteLength(data) <= 65536 : data === '')) {
      const value = await exchange(op, data)
      result = { ok: true, value: op === 'read' ? value : null }
    }
  } catch { /* Keep Keychain errors and secrets out of Host diagnostics. */ }
  if (child.connected) child.send({ ...reply, ...result }, () => {})
}

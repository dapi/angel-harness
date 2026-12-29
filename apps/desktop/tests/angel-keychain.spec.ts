import { expect, it, vi } from 'vitest'
import { answerAngelKeychain } from '../src/angel-keychain.ts'

const id = '00000000-0000-0000-0000-000000000001'
const request = { type: 'angel-keychain', id, operation: 'read', value: '' }

it('returns the credential only for a read on the originating private pipe', async () => {
  const child = { connected: true, send: vi.fn((_message: unknown) => true) }
  const exchange = vi.fn(async () => 'synthetic')
  await answerAngelKeychain(child, request, exchange)
  expect(child.send.mock.calls[0]?.[0]).toEqual({ type: 'angel-keychain-result', id, ok: true, value: 'synthetic' })
  for (const [operation, value] of [['write', 'new'], ['erase', '']]) {
    await answerAngelKeychain(child, { ...request, operation, value }, exchange)
    expect(child.send.mock.lastCall?.[0]).toEqual({ type: 'angel-keychain-result', id, ok: true, value: null })
  }
  expect(exchange.mock.calls).toEqual([['read', ''], ['write', 'new'], ['erase', '']])
})

it('rejects malformed and oversized requests without accessing the Keychain', async () => {
  const child = { connected: true, send: vi.fn((_message: unknown) => true) }
  const exchange = vi.fn(async () => null)
  for (const [operation, value] of [['other', ''], ['write', ''], ['write', 'я'.repeat(32769)], ['erase', 'other'], ['read', 'other']]) {
    await answerAngelKeychain(child, { ...request, operation, value }, exchange)
    expect(child.send.mock.lastCall?.[0]).toEqual({ type: 'angel-keychain-result', id, ok: false })
  }
  await answerAngelKeychain(child, { ...request, id: 'bad' }, exchange)
  expect(exchange).not.toHaveBeenCalled()
  expect(child.send).toHaveBeenCalledTimes(5)
})

it('does not expose native error details or deliver after disconnect', async () => {
  const child = { connected: true, send: vi.fn((_message: unknown) => true) }
  await answerAngelKeychain(child, request, async () => { throw new Error('private') })
  expect(child.send.mock.calls[0]?.[0]).toEqual({ type: 'angel-keychain-result', id, ok: false })
  await answerAngelKeychain(child, request, async () => { child.connected = false; return 'synthetic' })
  expect(child.send).toHaveBeenCalledTimes(1)
})

it('keeps only encrypted data on disk and refuses plaintext fallback when Windows protection fails', async () => {
  const { mkdtemp, readFile, readdir, rm } = await import('node:fs/promises')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const { windowsExchange } = await import('../src/angel-keychain.ts')
  const dir = await mkdtemp(join(tmpdir(), 'angel-dpapi-'))
  const path = join(dir, 'account.dpapi')
  const protection = {
    isEncryptionAvailable: () => true,
    encryptString: vi.fn(() => Buffer.from('protected')),
    decryptString: vi.fn(() => 'synthetic'),
  }
  try {
    expect(await windowsExchange(path, protection, 'read', '')).toBeNull()
    await windowsExchange(path, protection, 'write', 'synthetic')
    expect(await readFile(path, 'utf8')).toBe('protected')
    expect(await windowsExchange(path, protection, 'read', '')).toBe('synthetic')
    protection.isEncryptionAvailable = () => false
    await expect(windowsExchange(path, protection, 'write', 'new')).rejects.toThrow()
    await expect(windowsExchange(path, protection, 'read', '')).rejects.toThrow()
    expect(await readFile(path, 'utf8')).toBe('protected')
    await windowsExchange(path, protection, 'erase', '')
    await windowsExchange(path, protection, 'erase', '')
    expect(await readdir(dir)).toEqual([])
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

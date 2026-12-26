import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassGrantStore, KeychainGrantStore, DiscardedGrantError } from '../src/secure-store.ts'
import type { Runner } from '../src/secure-store.ts'
const grant = {
  issuer: 'https://issuer.example',
  subject: 'synthetic',
  accessToken: 'secret-access-marker',
  refreshToken: 'secret-refresh-marker',
  expiresAt: 42,
}
const posixLockOnly = { skip: process.platform === 'win32' && 'Keychain uses the POSIX profile lock' }
test('secrets enter pass via stdin only and deletion erases grant', async () => {
  let content = 'angel-oauth-empty-v1'
  const calls: { args: string[]; input: string | undefined }[] = []
  const run: Runner = async (args, input) => {
    calls.push({ args, input })
    if (args[0] === 'show') return { code: 0, stdout: content }
    assert(input !== undefined)
    content = input
    return { code: 0, stdout: '' }
  }
  const store = PassGrantStore.forTest('angel/oauth/synthetic', run)
  assert.equal(await store.load(), undefined)
  await store.save(grant)
  assert.deepEqual(await store.load(), grant)
  assert(!JSON.stringify(calls.map(c => c.args)).includes('secret-'))
  await store.delete()
  assert.equal(await store.load(), undefined)
})
test('missing or unrelated entries are not overwritten', async () => {
  let writes = 0
  for (const result of [
    { code: 1, stdout: '' },
    { code: 0, stdout: 'unrelated-password' },
  ]) {
    const store = PassGrantStore.forTest('angel/oauth/synthetic', async (args) => {
      if (args[0] !== 'show') writes++
      return result
    })
    await assert.rejects(store.save(grant))
    await assert.rejects(store.delete())
  }
  assert.equal(writes, 0)
  assert.throws(() => PassGrantStore.forTest('../unrelated', async () => ({ code: 0, stdout: '' })))
})
test('write and deletion failures are visible', async () => {
  const store = PassGrantStore.forTest('angel/oauth/synthetic', async args =>
    args[0] === 'show' ? { code: 0, stdout: 'angel-oauth-empty-v1' } : { code: 1, stdout: '' },
  )
  await assert.rejects(store.save(grant), /write failed/)
  await assert.rejects(store.delete(), /deletion failed/)
})
test('exclusive profile lock fails second owner and releases only on disposal', async () => {
  const root = await mkdtemp(join(tmpdir(), 'angel-store-test-'))
  const runner: Runner = async () => ({ code: 0, stdout: 'angel-oauth-empty-v1' })
  try {
    const first = await PassGrantStore.open('angel/oauth/synthetic', root, runner)
    await assert.rejects(PassGrantStore.open('angel/oauth/synthetic', root, runner), /already owned/)
    await first.dispose()
    await assert.rejects(first.load(), /disposed/)
    const next = await PassGrantStore.open('angel/oauth/synthetic', root, runner)
    await next.dispose()
  } finally {
    assert(root.startsWith(join(tmpdir(), 'angel-store-test-')))
    await rm(root, { recursive: true })
  }
})
test('failed encrypted deletion cannot restore a tombstoned grant after restart', async () => {
  const root = await mkdtemp(join(tmpdir(), 'angel-store-test-'))
  let content = JSON.stringify({ owner: 'angel-oauth-v1', grant })
  let failWrite = true
  const runner: Runner = async (args, input) => {
    if (args[0] === 'show') return { code: 0, stdout: content }
    if (failWrite) return { code: 1, stdout: '' }
    content = input!
    return { code: 0, stdout: '' }
  }
  try {
    const first = await PassGrantStore.open('angel/oauth/synthetic', root, runner)
    await first.blockReuse()
    await assert.rejects(first.delete())
    await first.dispose()
    const next = await PassGrantStore.open('angel/oauth/synthetic', root, runner)
    try {
      await assert.rejects(next.load(), DiscardedGrantError)
      failWrite = false
      await next.save(grant)
      assert.deepEqual(await next.load(), grant, 'explicit fresh login clears tombstone after encrypted save')
    } finally {
      await next.dispose()
    }
  } finally {
    assert(root.startsWith(join(tmpdir(), 'angel-store-test-')))
    await rm(root, { recursive: true })
  }
})

async function keychainFixture() {
  const root = await mkdtemp(join(tmpdir(), 'angel-keychain-test-'))
  const items = new Map<string, string>()
  const calls = { read: 0, write: 0, delete: 0 }
  const failures = { read: false, write: false, delete: false }
  const open = (entry: string) =>
    KeychainGrantStore.open(entry, root, async (service, account) => {
      assert.equal(service, 'com.angelagency.harness.oauth.v1')
      return {
        async getPassword() {
          calls.read++
          if (failures.read) throw new Error('native-diagnostic-placeholder')
          return items.get(account) ?? null
        },
        async setPassword(value) {
          calls.write++
          if (failures.write) throw new Error('native-diagnostic-placeholder')
          items.set(account, value)
        },
        async deleteCredential() {
          calls.delete++
          if (failures.delete) throw new Error('native-diagnostic-placeholder')
          return items.delete(account)
        },
      }
    })
  return { root, items, calls, failures, open }
}

test(
  'Keychain first run needs no preseeded item; grants survive reopen and are isolated by profile',
  posixLockOnly,
  async (t) => {
    const { root, items, calls, open } = await keychainFixture()
    t.after(() => rm(root, { recursive: true }))
    const first = await open('angel/oauth/first')
    const other = await open('angel/oauth/other')
    try {
      assert.equal(await first.load(), undefined)
      assert.equal(calls.write, 0)
      await first.save(grant)
      assert.deepEqual(await first.load(), grant)
      assert.equal(await other.load(), undefined)
      await assert.rejects(open('angel/oauth/first'), /already owned/)
    } finally {
      await Promise.all([first.dispose(), other.dispose()])
    }
    const reopened = await open('angel/oauth/first')
    try {
      assert.deepEqual(await reopened.load(), grant)
      await reopened.delete()
      assert.equal(items.has('angel/oauth/first'), false)
      await reopened.delete()
      assert.equal(await reopened.load(), undefined)
    } finally {
      await reopened.dispose()
    }
  },
)

test('Keychain distinguishes failure from absence and never overwrites a foreign record', posixLockOnly, async (t) => {
  const { root, items, calls, failures, open } = await keychainFixture()
  t.after(() => rm(root, { recursive: true }))
  const entry = 'angel/oauth/first'
  const store = await open(entry)
  try {
    failures.read = true
    const unavailable = { code: 'ANGEL_STORE_UNAVAILABLE', message: /Keychain entry unavailable/ }
    await assert.rejects(store.load(), unavailable)
    await assert.rejects(store.save(grant), unavailable)
    await assert.rejects(store.delete(), unavailable)
    failures.read = false
    items.set(entry, 'foreign-record')
    await assert.rejects(store.save(grant), /not an Angel grant/)
    await assert.rejects(store.delete(), /not an Angel grant/)
    assert.equal(items.get(entry), 'foreign-record')
    assert.deepEqual(calls, { read: 5, write: 0, delete: 0 })
  } finally {
    await store.dispose()
  }
})

test(
  'Keychain tombstone prevents access to a stale grant after failed deletion and failed re-login',
  posixLockOnly,
  async (t) => {
    const { root, calls, failures, open } = await keychainFixture()
    t.after(() => rm(root, { recursive: true }))
    const entry = 'angel/oauth/first'
    const first = await open(entry)
    try {
      await first.save(grant)
      await first.blockReuse()
      failures.delete = true
      await assert.rejects(first.delete(), { code: 'ANGEL_STORE_DELETE_FAILED' })
    } finally {
      await first.dispose()
    }
    const reopened = await open(entry)
    try {
      const reads = calls.read
      await assert.rejects(reopened.load(), DiscardedGrantError)
      assert.equal(calls.read, reads)
      failures.write = true
      await assert.rejects(reopened.save(grant), { code: 'ANGEL_STORE_WRITE_FAILED' })
      await assert.rejects(reopened.load(), DiscardedGrantError)
      failures.write = false
      const newGrant = { ...grant, subject: 'replacement', invitationPending: true }
      await reopened.save(newGrant)
      assert.deepEqual(await reopened.load(), newGrant)
    } finally {
      await reopened.dispose()
    }
  },
)

test('disposing waits for a native operation before handing the profile lock to a new owner', posixLockOnly, async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'angel-keychain-test-'))
  t.after(() => rm(root, { recursive: true }))
  const entered = Promise.withResolvers<undefined>()
  const finish = Promise.withResolvers<undefined>()
  const open = () =>
    KeychainGrantStore.open('angel/oauth/first', root, async () => ({
      getPassword: async () => null,
      setPassword: async () => {
        entered.resolve(undefined)
        await finish.promise
      },
      deleteCredential: async () => false,
    }))
  const first = await open()
  const save = first.save(grant)
  try {
    await entered.promise
    const dispose = first.dispose()
    await assert.rejects(first.load(), /disposed/)
    await assert.rejects(open(), /already owned/)
    finish.resolve(undefined)
    await save
    await dispose
  } finally {
    finish.resolve(undefined)
    await first.dispose()
  }
  const reopened = await open()
  await reopened.dispose()
})

test('a killed Keychain owner releases the lock but not its tombstone', { ...posixLockOnly, timeout: 10_000 }, async (t) => {
  const { root, items, open } = await keychainFixture()
  t.after(() => rm(root, { recursive: true }))
  const entry = 'angel/oauth/first'
  items.set(entry, JSON.stringify({ owner: 'angel-oauth-v1', grant }))
  const storeModule = new URL('../src/secure-store.ts', import.meta.url)
  const child = spawn(
    process.execPath,
    [
      '--import',
      'tsx/esm',
      '--input-type=module',
      '-e',
      String.raw`
    import { KeychainGrantStore } from ${JSON.stringify(storeModule.href)}
    const store = await KeychainGrantStore.open(process.argv[1], process.argv[2], async () => ({
      getPassword: async () => null, setPassword: async () => {}, deleteCredential: async () => false,
    }))
    await store.blockReuse()
    process.stdout.write('owned\n')
    process.stdin.resume()
  `,
      entry,
      root,
    ],
    { stdio: ['pipe', 'pipe', 'inherit'] },
  )
  const closed = once(child, 'close')
  let killed = false
  try {
    const [ready] = await Promise.race([
      once(child.stdout, 'data'),
      closed.then(() => {
        throw new Error('Keychain owner exited before acquiring its lock')
      }),
    ])
    assert.equal(String(ready), 'owned\n')
    await assert.rejects(open(entry), /already owned/)
  } finally {
    killed = child.kill('SIGKILL')
    await closed
  }
  assert(killed)
  const [, signal] = await closed
  assert.equal(signal, 'SIGKILL')
  const reopened = await open(entry)
  try {
    await assert.rejects(reopened.load(), DiscardedGrantError)
  } finally {
    await reopened.dispose()
  }
})

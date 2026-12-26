import test from 'node:test'
import assert from 'node:assert/strict'
import AngelAccount from '../src/index.ts'

test('late failure of an earlier login cannot clear the newer Host catalog or failure state', async () => {
  let generation = 0,
    cleared = 0,
    loaded = 0
  const attempts: { resolve(): void; reject(): void }[] = []
  const account = {
    snapshot: () => ({ generation }),
    beginLogin: async () => {
      generation += 1
      let resolve!: () => void, reject!: () => void
      const wait = new Promise<void>((yes, no) => {
        resolve = yes
        reject = () => no(new Error('Synthetic cancellation'))
      })
      attempts.push({ resolve, reject })
      return { url: 'https://issuer.invalid/login', wait, cancel() {} }
    },
  }
  // Method-level fixture avoids opening secure stores/listeners and tests only Host ownership.
  const host = Object.create(AngelAccount.prototype) as AngelAccount
  for (const [key, value] of Object.entries({
    ready: Promise.resolve(),
    config: { callbackPort: 12345 },
    failed: false,
    account: () => account,
    clearModels: () => {
      cleared += 1
    },
    loadCatalog: async (expected: number) => {
      if (expected === generation) loaded += 1
    },
  }))
    Reflect.set(host, key, value)
  await host.beginSignIn()
  await host.beginSignIn()
  attempts[1]!.resolve()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(loaded, 1)
  const before = cleared
  attempts[0]!.reject()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(cleared, before)
  assert.equal(Reflect.get(host, 'failed'), false)
})
test('Host accepts invitation through account only and loads catalog for its generation', async () => {
  let cleared = 0,
    loaded = 0,
    received = ''
  const host = Object.create(AngelAccount.prototype) as AngelAccount
  const account = {
    snapshot: () => ({ generation: 4 }),
    acceptInvitation: async (token: string) => {
      received = token
      return { status: 'accepted_active' as const }
    },
  }
  for (const [key, value] of Object.entries({
    ready: Promise.resolve(),
    failed: false,
    account: () => account,
    clearModels: () => {
      cleared++
    },
    loadCatalog: async (generation: number) => {
      assert.equal(generation, 4)
      loaded++
    },
  }))
    Reflect.set(host, key, value)
  assert.deepEqual(await host.acceptInvitation('a'.repeat(43)), { status: 'accepted_active' })
  assert.equal(received, 'a'.repeat(43))
  assert.equal(loaded, 1)
  assert.equal(cleared, 1)
  await assert.rejects(host.acceptInvitation('short'), /Invalid invitation/)
  assert.equal(loaded, 1)
})
test('stale catalog denial after token refresh does not clear newer models', async () => {
  const originalFetch = globalThis.fetch
  let clearCalls = 0,
    rejected = 0
  const host = Object.create(AngelAccount.prototype) as AngelAccount
  const account = {
    snapshot: () => ({ state: 'ready', generation: 1 }),
    authorize: async () => ({
      generation: 1,
      revision: 1,
      signal: new AbortController().signal,
      headers: { authorization: 'Bearer synthetic' },
    }),
    reject: () => {
      rejected++
      return false
    },
  }
  for (const [key, value] of Object.entries({
    config: { gatewayOrigin: 'https://gateway.example' },
    account: () => account,
    clearModels: () => {
      clearCalls++
    },
  }))
    Reflect.set(host, key, value)
  globalThis.fetch = async () => new Response('{}', { status: 401 })
  try {
    const load = Reflect.get(host, 'loadCatalog') as (generation: number) => Promise<void>
    await load.call(host, 1)
    assert.equal(rejected, 1)
    assert.equal(clearCalls, 0)
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('a transient catalog failure offers model refresh without rechecking account access', async () => {
  const host = Object.create(AngelAccount.prototype) as AngelAccount
  let rejectCatalog!: (error: Error) => void
  const catalog = new Promise<void>((_resolve, reject) => {
    rejectCatalog = reject
  })
  let retry = false
  const snapshot = () => ({ state: 'ready', generation: 1 })
  const identity = {
    snapshot,
    refreshAccess: () => assert.fail('Does not repeat device registration for a confirmed account'),
  }
  for (const [key, value] of Object.entries({
    ready: Promise.resolve(),
    account: () => identity,
    domain: identity,
    failed: false,
    models: [],
    clearModels() {},
    loadCatalog: async () => {
      if (!retry) await catalog
    },
  }))
    Reflect.set(host, key, value)
  const pending = host.refreshCatalog()
  assert.equal((await host.getState()).catalog, 'loading')
  rejectCatalog(new Error('Synthetic catalog failure'))
  await assert.rejects(pending)
  assert.equal((await host.getState()).catalog, 'unavailable')
  assert.equal((await host.getState()).state, 'ready')
  retry = true
  await host.refreshCatalog()
  assert.equal((await host.getState()).catalog, undefined)
})

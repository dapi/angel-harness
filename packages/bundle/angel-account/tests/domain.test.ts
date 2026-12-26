import { test } from 'node:test'
import assert from 'node:assert/strict'
import { AccountDomain } from '../src/domain.ts'
import type { OAuthDriver, Tokens } from '../src/domain.ts'
import type { Grant, SecureStore } from '../src/secure-store.ts'
const issuer = 'https://auth.example',
  gatewayOrigin = 'https://gateway.example'
const tokens = (subject = 'one', expiresAt = Date.now() + 600_000): Tokens => ({
  subject,
  expiresAt,
  accessToken: 'synthetic-access',
  refreshToken: 'synthetic-refresh',
})
function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((r) => {
    resolve = r
  })
  return { promise, resolve }
}
function fixture(initial?: Grant) {
  let stored = initial,
    deletes = 0,
    refreshes = 0
  const login = deferred<Tokens>(),
    refresh = deferred<Tokens>()
  const store: SecureStore = {
    load: async () => stored,
    save: async (value) => {
      stored = value
    },
    delete: async () => {
      stored = undefined
      deletes++
    },
    blockReuse: async () => {},
  }
  const oauth: OAuthDriver = {
    begin: async () => ({ url: 'https://auth.example/login', wait: login.promise, cancel: () => {} }),
    refresh: async () => {
      refreshes++
      return refresh.promise
    },
    revoke: async () => {},
  }
  const domain = new AccountDomain({ issuer, gatewayOrigin }, store, oauth, async () => new Response('{}', { status: 200 }))
  return {
    domain,
    store,
    oauth,
    login,
    refresh,
    get stored() {
      return stored
    },
    get deletes() {
      return deletes
    },
    get refreshes() {
      return refreshes
    },
  }
}
test('login commits safe snapshot, exact-origin authorization and durable logout', async () => {
  const f = fixture()
  const attempt = await f.domain.beginLogin(4567)
  f.login.resolve(tokens())
  await attempt.wait
  assert.equal(f.domain.snapshot().state, 'ready')
  assert(!JSON.stringify(f.domain.snapshot()).includes('synthetic-access'))
  const lease = await f.domain.authorize(gatewayOrigin + '/v1/models')
  await assert.rejects(f.domain.authorize('https://evil.example/v1'), /forbidden/)
  assert.equal(lease.headers.authorization, 'Bearer synthetic-access')
  assert.deepEqual(await f.domain.logout(), { deviceRevoked: true, issuerRevoked: true })
  assert(lease.signal.aborted)
  assert.equal(f.stored, undefined)
  assert.equal(f.deletes, 1)
})
test('approved inference origin receives only v1 authorization, not product API', async () => {
  const f = fixture()
  const domain = new AccountDomain(
    { issuer, gatewayOrigin: 'https://api.angelagency.ru', inferenceOrigin: 'https://gateway.angelagency.ru' },
    f.store,
    {
      begin: async () => ({ url: issuer, wait: Promise.resolve(tokens()), cancel() {} }),
      refresh: async () => tokens(),
      revoke: async () => {},
    },
    async () => new Response('{}'),
  )
  await (
    await domain.beginLogin(4567)
  ).wait
  assert.equal(
    (await domain.authorize('https://gateway.angelagency.ru/v1/models')).headers.authorization,
    'Bearer synthetic-access',
  )
  await assert.rejects(domain.authorize('https://gateway.angelagency.ru/api/v1/me'), /forbidden/)
  await assert.rejects(domain.authorize('https://auth.angelagency.ru/v1/models'), /forbidden/)
  await assert.rejects(domain.authorize('https://llm.angelagency.ru/v1/models'), /forbidden/)
  await assert.rejects(domain.authorize('https://gateway.angelagency.ru.attacker.invalid/v1/models'), /forbidden/)
  await domain.dispose()
})
test('late login cannot resurrect signed out generation', async () => {
  const f = fixture()
  const attempt = await f.domain.beginLogin(4567)
  await f.domain.logout()
  f.login.resolve(tokens())
  await assert.rejects(attempt.wait)
  assert.equal(f.domain.snapshot().state, 'signedout')
  assert.equal(f.stored, undefined)
})
test('refresh is single flight and stale rejection cannot scrub newer account', async () => {
  const f = fixture({ ...tokens('one', 0), issuer })
  const restore = f.domain.restore()
  await new Promise(resolve => setImmediate(resolve))
  await assert.rejects(f.domain.refreshAccess(), /registration in progress/)
  assert.equal(f.refreshes, 1)
  f.refresh.resolve(tokens())
  await restore
  const lease = await f.domain.authorize(gatewayOrigin + '/v1/models')
  await f.domain.logout()
  f.domain.reject(lease)
  assert.equal(f.domain.snapshot().state, 'signedout')
})
test('logout during refresh prevents persisted late rotation', async () => {
  const f = fixture({ ...tokens('one', 0), issuer })
  const restore = f.domain.restore()
  await new Promise(resolve => setImmediate(resolve))
  await f.domain.logout()
  f.refresh.resolve(tokens())
  await assert.rejects(restore)
  assert.equal(f.stored, undefined)
  assert.equal(f.domain.snapshot().state, 'signedout')
})
test('failed grant deletion visibly rejects logout and does not restore memory', async () => {
  const f = fixture()
  const attempt = await f.domain.beginLogin(4567)
  f.login.resolve(tokens())
  await attempt.wait
  f.store.delete = async () => {
    throw new Error('synthetic store locked')
  }
  await assert.rejects(
    f.domain.logout(),
    error =>
      error instanceof Error &&
      'deviceRevoked' in error &&
      error.deviceRevoked === true &&
      'issuerRevoked' in error &&
      error.issuerRevoked === true &&
      'persistenceDiscarded' in error &&
      error.persistenceDiscarded === true,
  )
  assert.equal(f.domain.snapshot().state, 'signedout')
})
test('dispose refuses restore and invalidates issued lease', async () => {
  const f = fixture()
  const attempt = await f.domain.beginLogin(4567)
  f.login.resolve(tokens())
  await attempt.wait
  const lease = await f.domain.authorize(gatewayOrigin + '/v1/models')
  await f.domain.dispose()
  assert(lease.signal.aborted)
  await assert.rejects(f.domain.restore(), /disposed/)
  await assert.rejects(f.domain.beginLogin(4567), /disposed/)
})
test('gateway is HTTPS except loopback and destination config is pinned', async () => {
  const f = fixture()
  assert.throws(
    () =>
      new AccountDomain({ issuer, gatewayOrigin: 'http://remote.example' }, f.store, {
        begin: async () => {
          throw new Error()
        },
        refresh: async () => tokens(),
        revoke: async () => {},
      }),
    /HTTPS/,
  )
  const config = { issuer, gatewayOrigin }
  const domain = new AccountDomain(
    config,
    f.store,
    {
      begin: async () => ({ url: 'https://auth.example/login', wait: Promise.resolve(tokens()), cancel: () => {} }),
      refresh: async () => tokens(),
      revoke: async () => {},
    },
    async () => new Response('{}'),
  )
  const attempt = await domain.beginLogin(4567)
  await attempt.wait
  config.gatewayOrigin = 'https://evil.example'
  config.issuer = 'https://evil.example'
  assert.equal((await domain.authorize(gatewayOrigin + '/v1')).headers.authorization, 'Bearer synthetic-access')
  await assert.rejects(domain.authorize(config.gatewayOrigin + '/v1'), /forbidden/)
})
test('refresh cannot replace the signed-in subject', async () => {
  const f = fixture({ ...tokens('one', 0), issuer })
  const restore = f.domain.restore()
  await new Promise(resolve => setImmediate(resolve))
  f.refresh.resolve(tokens('different'))
  await assert.rejects(restore)
  assert.equal(f.domain.snapshot().state, 'signinrequired')
  assert.equal(f.domain.snapshot().subject, undefined)
  assert.equal(f.stored?.subject, 'one')
})
test('late rejection of an older token revision cannot scrub a refreshed grant', async () => {
  let now = 1_000_000
  const originalNow = Date.now
  Date.now = () => now
  const f = fixture()
  try {
    const attempt = await f.domain.beginLogin(4567)
    f.login.resolve({ ...tokens(), expiresAt: now + 60_000, accessToken: 'synthetic-old' })
    await attempt.wait
    const old = await f.domain.authorize(gatewayOrigin + '/v1/models')
    now += 40_000
    const freshPromise = f.domain.authorize(gatewayOrigin + '/v1/models')
    f.refresh.resolve({ ...tokens(), accessToken: 'synthetic-new' })
    const fresh = await freshPromise
    assert.equal(old.generation, fresh.generation)
    assert.notEqual(old.revision, fresh.revision)
    assert.equal(old.signal.aborted, false, 'normal refresh preserves active stream leases')
    f.domain.reject(old)
    assert.equal(f.domain.snapshot().state, 'ready')
    assert.equal((await f.domain.authorize(gatewayOrigin + '/v1/models')).headers.authorization, 'Bearer synthetic-new')
    f.domain.reject(fresh)
    assert.equal(f.domain.snapshot().state, 'signinrequired')
    assert.equal(fresh.signal.aborted, true)
  } finally {
    Date.now = originalNow
    await f.domain.dispose()
  }
})

test('uninvited authenticated account cannot authorize inference before acceptance and enrollment', async () => {
  const f = fixture()
  let enrolled = false
  const requests: string[] = []
  const domain = new AccountDomain(
    { issuer, gatewayOrigin },
    f.store,
    {
      begin: async () => ({ url: issuer, wait: Promise.resolve(tokens()), cancel() {} }),
      refresh: async () => tokens(),
      revoke: async () => {},
    },
    async (url, options) => {
      requests.push(String(url))
      if (String(url).endsWith('/invitations/accept')) {
        assert.equal(JSON.parse(String(options?.body)).token, 'a'.repeat(43))
        enrolled = true
        return Response.json({ status: 'accepted_active', memberId: 'member' })
      }
      return new Response('{}', { status: enrolled ? 200 : 403 })
    },
  )
  await (
    await domain.beginLogin(4567)
  ).wait
  assert.equal(domain.snapshot().state, 'awaiting-invitation')
  await assert.rejects(domain.authorize(gatewayOrigin + '/v1/models'), /access required/)
  await assert.rejects(domain.authorize(gatewayOrigin + '/api/v1/me'), /access required/)
  assert.equal(requests.length, 1)
  assert.deepEqual(await domain.acceptInvitation('a'.repeat(43)), { status: 'accepted_active' })
  assert.equal(domain.snapshot().state, 'ready')
  assert.equal((await domain.authorize(gatewayOrigin + '/v1/models')).headers.authorization, 'Bearer synthetic-access')
})
test('pending provisioning never replays invitation and refresh retries enrollment only', async () => {
  const f = fixture()
  let accepted = 0,
    active = false
  const domain = new AccountDomain(
    { issuer, gatewayOrigin },
    f.store,
    {
      begin: async () => ({ url: issuer, wait: Promise.resolve(tokens()), cancel() {} }),
      refresh: async () => tokens(),
      revoke: async () => {},
    },
    async (url) => {
      if (String(url).endsWith('/invitations/accept')) {
        accepted++
        return Response.json({ status: 'accepted_pending_provisioning' })
      }
      return new Response('{}', { status: active ? 200 : 403 })
    },
  )
  await (
    await domain.beginLogin(4567)
  ).wait
  await domain.acceptInvitation('b'.repeat(43))
  assert.equal(domain.snapshot().state, 'provisioning-pending')
  await assert.rejects(domain.acceptInvitation('b'.repeat(43)), /unavailable/)
  await assert.rejects(domain.authorize(gatewayOrigin + '/v1/models'))
  await domain.refreshAccess()
  assert.equal(accepted, 1)
  active = true
  await domain.refreshAccess()
  assert.equal(domain.snapshot().state, 'ready')
})
test('wrong-email or invalid invitation denial retains awaiting account without inference access', async () => {
  const f = fixture()
  let calls = 0
  const domain = new AccountDomain(
    { issuer, gatewayOrigin },
    f.store,
    {
      begin: async () => ({ url: issuer, wait: Promise.resolve(tokens()), cancel() {} }),
      refresh: async () => tokens(),
      revoke: async () => {},
    },
    async () => {
      calls++
      return new Response('{}', { status: 403 })
    },
  )
  await (
    await domain.beginLogin(4567)
  ).wait
  await assert.rejects(domain.acceptInvitation('invalid'), /Invalid/)
  assert.equal(calls, 1)
  await assert.rejects(domain.acceptInvitation('c'.repeat(43)), /not accepted/)
  assert.equal(domain.snapshot().state, 'awaiting-invitation')
  await assert.rejects(domain.authorize(gatewayOrigin + '/v1/models'))
})
test('unknown invitation response persists pending state across restart without token replay', async () => {
  const f = fixture()
  let acceptCalls = 0
  const oauth: OAuthDriver = {
    begin: async () => ({ url: issuer, wait: Promise.resolve(tokens()), cancel() {} }),
    refresh: async () => tokens(),
    revoke: async () => {},
  }
  const request: typeof fetch = async (url) => {
    if (String(url).endsWith('/invitations/accept')) {
      acceptCalls++
      throw new Error('Synthetic transport lost after commit')
    }
    return new Response('{}', { status: 403 })
  }
  const first = new AccountDomain({ issuer, gatewayOrigin }, f.store, oauth, request)
  await (
    await first.beginLogin(4567)
  ).wait
  await assert.rejects(first.acceptInvitation('d'.repeat(43)))
  assert.equal(first.snapshot().state, 'provisioning-pending')
  assert(!JSON.stringify(f.stored).includes('d'.repeat(43)))
  await first.dispose()
  const restarted = new AccountDomain({ issuer, gatewayOrigin }, f.store, oauth, request)
  await restarted.restore()
  assert.equal(restarted.snapshot().state, 'provisioning-pending')
  await assert.rejects(restarted.acceptInvitation('d'.repeat(43)))
  await restarted.refreshAccess()
  assert.equal(acceptCalls, 1)
  await assert.rejects(restarted.authorize(gatewayOrigin + '/v1/models'))
})

test('setup failure leaves sign-in retryable', async () => {
  const f = fixture()
  const open = f.oauth.begin
  f.oauth.begin = async () => {
    throw new Error('synthetic discovery unavailable')
  }
  await assert.rejects(f.domain.beginLogin(4567), /could not start/)
  assert.equal(f.domain.snapshot().state, 'signinrequired')
  f.oauth.begin = open
  const attempt = await f.domain.beginLogin(4567)
  f.login.resolve(tokens())
  await attempt.wait
  assert.equal(f.domain.snapshot().state, 'ready')
  await f.domain.dispose()
})

test('cancellation during preparation settles before opening the replacement attempt', async () => {
  const f = fixture(),
    started = deferred<AbortSignal>()
  const open = f.oauth.begin
  f.oauth.begin = async (_port, _presentation, signal) => {
    assert(signal)
    return new Promise((_resolve, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason), { once: true })
      started.resolve(signal)
    })
  }
  const opening = f.domain.beginLogin(4567)
  const rejected = assert.rejects(opening, /could not start/)
  const signal = await started.promise
  await f.domain.cancelLogin()
  await rejected
  assert(signal.aborted)
  assert.equal(f.domain.snapshot().state, 'signedout')
  f.oauth.begin = open
  const retry = await f.domain.beginLogin(4567)
  f.login.resolve(tokens())
  await retry.wait
  assert.equal(f.domain.snapshot().state, 'ready')
  await f.domain.dispose()
})

for (const stop of ['cancel', 'dispose', 'logout', 'replace'] as const) {
  test(`${stop} during credential save cannot restore the interrupted grant`, async () => {
    const f = fixture(),
      saving = deferred<undefined>(),
      releaseSave = deferred<undefined>()
    const save = f.store.save
    f.store.save = async (grant) => {
      saving.resolve(undefined)
      await releaseSave.promise
      await save(grant)
    }
    const attempt = await f.domain.beginLogin(4567)
    f.login.resolve(tokens('interrupted'))
    await saving.promise
    assert.equal(f.domain.snapshot().state, 'signingin')
    const late = deferred<Tokens>()
    f.oauth.begin = async () => ({ url: issuer, wait: late.promise, cancel() {} })
    let completed = false
    const operation = (
      stop === 'cancel'
        ? attempt.cancel()
        : stop === 'dispose'
          ? f.domain.dispose()
          : stop === 'logout'
            ? f.domain.logout()
            : f.domain.beginLogin(4567)
    ).then((result) => {
      completed = true
      return result
    })
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(completed, false)
    releaseSave.resolve(undefined)
    const result = await operation
    await assert.rejects(attempt.wait)
    assert.equal(f.stored, undefined)
    if (result && 'wait' in result) {
      late.resolve(tokens('replacement'))
      await result.wait
      assert.equal(f.domain.snapshot().subject, 'replacement')
    } else {
      const restored = new AccountDomain({ issuer, gatewayOrigin }, f.store, f.oauth)
      await restored.restore()
      assert.equal(restored.snapshot().state, 'signedout')
      await restored.dispose()
    }
    await f.domain.dispose()
  })
}

for (const failure of [403, 503, 'network'] as const) {
  test(`device registration waits for ${failure} before publishing the next step`, async () => {
    const f = fixture(),
      checking = deferred<undefined>(),
      outcome = deferred<undefined>()
    let retry = false
    const domain = new AccountDomain({ issuer, gatewayOrigin }, f.store, f.oauth, async () => {
      checking.resolve(undefined)
      await outcome.promise
      if (retry) return new Response('{}')
      if (failure === 'network') throw new Error('synthetic unavailable')
      return new Response('{}', { status: failure })
    })
    const attempt = await domain.beginLogin(4567)
    f.login.resolve(tokens())
    await checking.promise
    assert.equal(domain.snapshot().state, 'signingin')
    await assert.rejects(domain.authorize(gatewayOrigin + '/v1/models'))
    outcome.resolve(undefined)
    await attempt.wait
    assert.equal(domain.snapshot().state, failure === 403 ? 'awaiting-invitation' : 'access-unavailable')
    assert.equal(f.stored?.subject, 'one')
    await assert.rejects(domain.authorize(gatewayOrigin + '/v1/models'))
    retry = true
    await domain.refreshAccess()
    assert.equal(domain.snapshot().state, 'ready')
    await domain.dispose()
  })
}

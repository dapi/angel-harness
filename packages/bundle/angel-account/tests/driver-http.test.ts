import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { createServer, request } from 'node:http'
import { test, type TestContext } from 'node:test'
import { AccountDomain, OpenIdDriver } from '../src/domain.ts'

async function idp(
  t: TestContext,
  opts: { expired?: boolean; requireIssuer?: boolean; stallDiscovery?: boolean; stallExchange?: boolean; extraScopes?: string } = {},
) {
  let nonce: string,
    challenge: string,
    exchanges = 0,
    failDiscovery = false,
    wrongNonce = false
  const discovery = Promise.withResolvers<undefined>(),
    exchange = Promise.withResolvers<undefined>()
  const server = createServer(async (req, res) => {
    res.setHeader('content-type', 'application/json')
    if (req.url === '/.well-known/openid-configuration') {
      discovery.resolve(undefined)
      if (opts.stallDiscovery) return
      if (failDiscovery) {
        res.writeHead(503).end('{}')
        return
      }
      res.end(
        JSON.stringify({
          issuer,
          authorization_endpoint: `${issuer}/authorize`,
          token_endpoint: `${issuer}/tokens`,
          authorization_response_iss_parameter_supported: !!opts.requireIssuer,
        }),
      )
      return
    }
    if (req.url !== '/tokens') {
      res.writeHead(404).end()
      return
    }
    exchanges++
    exchange.resolve(undefined)
    if (opts.stallExchange) return
    let body = ''
    for await (const chunk of req) body += chunk
    const data = new URLSearchParams(body)
    if (
      data.get('code') !== 'synthetic-code' ||
      createHash('sha256')
        .update(data.get('code_verifier') ?? '')
        .digest('base64url') !== challenge
    ) {
      res.writeHead(400).end('{"error":"invalid_grant"}')
      return
    }
    const now = Math.floor(Date.now() / 1000)
    const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url')
    const idToken = `${encode({ alg: 'RS256' })}.${encode({ iss: issuer, aud: 'lab', sub: 'synthetic-user', nonce: wrongNonce ? 'different' : nonce, iat: now, exp: opts.expired ? now - 3600 : now + 600 })}.synthetic-signature`
    res.end(
      JSON.stringify({
        access_token: 'synthetic-token',
        refresh_token: 'synthetic-refresh',
        token_type: 'Bearer',
        expires_in: 600,
        id_token: idToken,
      }),
    )
  })
  t.after(
    () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve())
        server.closeAllConnections()
      }),
  )
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  assert(address && typeof address === 'object')
  const issuer = `http://127.0.0.1:${address.port}`
  const driver = new OpenIdDriver(issuer, 'lab', true, opts.extraScopes)
  const begin = async (port = 0, locale: 'ru' | 'en' = 'en', signal?: AbortSignal) => {
    return capture(await driver.begin(port, { locale, target: 'web' }, signal))
  }
  const capture = <T extends { url: string; cancel(): void | Promise<void> }>(attempt: T) => {
    t.after(() => attempt.cancel())
    const auth = new URL(attempt.url).searchParams
    nonce = auth.get('nonce') ?? ''
    challenge = auth.get('code_challenge') ?? ''
    assert(nonce && challenge)
    assert.equal(auth.get('code_challenge_method'), 'S256')
    const redirect = new URL(auth.get('redirect_uri') ?? '')
    const callback = (query: URLSearchParams | Record<string, string>) => {
      const url = new URL(redirect)
      url.search = new URLSearchParams(query).toString()
      return url
    }
    return { ...attempt, redirect, callback, state: auth.get('state') ?? '' }
  }
  return {
    issuer,
    driver,
    begin,
    capture,
    discovery: discovery.promise,
    exchange: exchange.promise,
    get exchanges() {
      return exchanges
    },
    failDiscovery(fail: boolean) {
      failDiscovery = fail
    },
    wrongNonce() {
      wrongNonce = true
    },
  }
}

async function rawCallback(url: URL, method: string, path: string, host: string): Promise<number | undefined> {
  return new Promise((resolve, reject) => {
    const req = request(url, { method, path, headers: { host } }, (response) => {
      response.resume()
      response.on('end', () => resolve(response.statusCode))
      response.on('error', reject)
    })
    req.on('error', reject)
    req.end()
  })
}

test('loopback HTTP validates callback target, exact parameters and configured issuer before one PKCE exchange', async (t) => {
  const f = await idp(t, { requireIssuer: true })
  const attempt = await f.begin()
  assert.equal(new URL(attempt.url).searchParams.get('scope'), 'openid email profile')
  const valid = { state: attempt.state, code: 'synthetic-code', iss: f.issuer }
  const url = attempt.callback(valid)
  assert.equal(await rawCallback(url, 'POST', url.pathname + url.search, url.host), 404)
  assert.equal(await rawCallback(url, 'GET', '/elsewhere' + url.search, url.host), 404)
  assert.equal(await rawCallback(url, 'GET', url.href, url.host), 404)
  assert.equal(await rawCallback(url, 'GET', url.pathname + url.search, 'elsewhere.invalid'), 400)
  const invalid = [
    { ...valid, state: 'different' },
    { ...valid, code: '' },
    { ...valid, error: 'access_denied' },
    { state: attempt.state, iss: f.issuer },
    { state: attempt.state, code: valid.code },
    { ...valid, iss: 'http://different.invalid' },
  ].map(query => new URLSearchParams(query))
  for (const [key, value] of Object.entries(valid)) {
    const duplicate = new URLSearchParams(valid)
    duplicate.append(key, value)
    invalid.push(duplicate)
  }
  const duplicateError = new URLSearchParams({ state: attempt.state, iss: f.issuer, error: 'denied' })
  duplicateError.append('error', 'denied')
  invalid.push(duplicateError)
  for (const query of invalid) {
    const response = await fetch(attempt.callback(query))
    assert.equal(response.status, 400)
    assert.match(await response.text(), /<html[^>]*lang="en"/)
  }
  assert.equal(f.exchanges, 0)
  const arrivals = await Promise.allSettled([fetch(url), fetch(url)])
  const responses = arrivals.flatMap(arrival => (arrival.status === 'fulfilled' ? [arrival.value] : []))
  assert.equal(responses.filter(response => response.status === 200).length, 1)
  for (const response of responses) {
    assert.equal(response.headers.get('content-type'), 'text/html; charset=utf-8')
    assert.equal(response.headers.get('cache-control'), 'no-store')
    assert.equal(response.headers.get('referrer-policy'), 'no-referrer')
    assert(response.headers.has('content-security-policy'))
    const html = await response.text()
    assert.match(html, /<\/html>/)
    assert(!html.includes(attempt.state) && !html.includes(valid.code) && !html.includes('angel://open'))
  }
  assert.equal((await attempt.wait).subject, 'synthetic-user')
  assert.equal(f.exchanges, 1)
  await assert.rejects(fetch(attempt.redirect))
  const next = await f.begin(Number(attempt.redirect.port))
  await next.cancel()
})

test('the provider profile adds its scopes to the original authorization request', async (t) => {
  const f = await idp(t, { extraScopes: 'offline_access angel_access openid' })
  const attempt = await f.begin()
  assert.equal(new URL(attempt.url).searchParams.get('scope'), 'openid email profile offline_access angel_access')
  assert.equal((await fetch(attempt.callback({ state: attempt.state, code: 'synthetic-code' }))).status, 200)
  assert.equal((await attempt.wait).subject, 'synthetic-user')
})

test('matched IdP refusal returns a complete localized page without exchanging the code', async (t) => {
  const f = await idp(t)
  const attempt = await f.begin(0, 'ru')
  const response = await fetch(
    attempt.callback({ state: attempt.state, error: 'access_denied', error_description: 'synthetic-refusal-detail' }),
  )
  assert.equal(response.status, 400)
  const html = await response.text()
  assert.match(html, /<html[^>]*lang="ru"/)
  assert.match(html, /Вход не завершён/)
  assert.match(html, /<\/html>/)
  assert(!html.includes('synthetic-refusal-detail') && !html.includes('access_denied'))
  await assert.rejects(attempt.wait)
  assert.equal(f.exchanges, 0)
  await assert.rejects(fetch(attempt.redirect))
})

test('failed discovery and occupied ports leave setup retryable', async (t) => {
  const f = await idp(t)
  const attempt = await f.begin()
  const port = Number(attempt.redirect.port)
  await assert.rejects(f.begin(port), /could not start/)
  await attempt.cancel()
  const next = await f.begin(port)
  await next.cancel()
  f.failDiscovery(true)
  await assert.rejects(f.begin(port), /could not start/)
  f.failDiscovery(false)
  const recovered = await f.begin(port)
  await recovered.cancel()
})

test('browser return does not confirm a token response with a mismatched OIDC nonce', async (t) => {
  const f = await idp(t)
  const attempt = await f.begin()
  f.wrongNonce()
  const response = await fetch(attempt.callback({ state: attempt.state, code: 'synthetic-code' }))
  assert.equal(response.status, 200)
  assert.match(await response.text(), /<\/html>/)
  await assert.rejects(attempt.wait)
  assert.equal(f.exchanges, 1)
  await assert.rejects(fetch(attempt.redirect))
})

for (const expired of [true, false]) {
  test(`only an invalid token timestamp shows clock guidance (expired=${expired})`, async (t) => {
    const f = await idp(t, { expired })
    const domain = new AccountDomain(
      { issuer: f.issuer, gatewayOrigin: f.issuer },
      {
        load: async () => undefined,
        save: async () => assert.fail('unexpected credential write'),
        delete: async () => {},
        blockReuse: async () => {},
      },
      f.driver,
    )
    t.after(() => domain.dispose())
    const attempt = f.capture(await domain.beginLogin(0))
    if (!expired) f.wrongNonce()
    const rejected = assert.rejects(attempt.wait, /sign-in failed or cancelled/)
    await fetch(attempt.callback({ state: attempt.state, code: 'synthetic-code' }))
    await rejected
    assert.equal(domain.snapshot().state, 'signinrequired')
    assert.equal(domain.snapshot().signInIssue, expired ? 'time' : undefined)
    const retry = await domain.beginLogin(0)
    assert.equal(domain.snapshot().signInIssue, undefined)
    await retry.cancel()
  })
}

test('cancelling discovery releases the account before a listener starts', async (t) => {
  const f = await idp(t, { stallDiscovery: true })
  const domain = new AccountDomain(
    { issuer: f.issuer, gatewayOrigin: f.issuer },
    {
      load: async () => undefined,
      save: async () => assert.fail('unexpected credential write'),
      delete: async () => {},
      blockReuse: async () => {},
    },
    f.driver,
  )
  t.after(() => domain.dispose())
  const login = domain.beginLogin(0)
  const rejection = assert.rejects(login, /could not start/)
  await f.discovery
  await domain.cancelLogin()
  await rejection
  assert.equal(domain.snapshot().state, 'signedout')
})

test('deadline cancels a hung exchange after delivering the full browser response', async (t) => {
  const f = await idp(t, { stallExchange: true })
  const controller = new AbortController()
  t.after(() => controller.abort())
  const attempt = await f.begin(0, 'en', controller.signal)
  const response = await fetch(attempt.callback({ state: attempt.state, code: 'synthetic-code' }))
  assert.equal(response.status, 200)
  assert.match(await response.text(), /<\/html>/)
  await f.exchange
  const deadline = AbortSignal.timeout(1)
  deadline.addEventListener('abort', () => controller.abort(deadline.reason), { once: true })
  await assert.rejects(attempt.wait)
  const replacement = await f.begin(Number(attempt.redirect.port))
  await replacement.cancel()
  assert.equal(f.exchanges, 1)
})

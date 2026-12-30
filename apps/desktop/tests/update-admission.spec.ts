import { createServer } from 'node:http'
import { once } from 'node:events'
import { expect, it } from 'vitest'
import { checkDesktopUpdateAdmission, desktopUpdateOrigin } from '../src/update-admission.ts'

it('gets a new exact decision over HTTP and refuses denial, mismatch, redirects, and transport failures', async () => {
  const target = { channel: 'stable', platform: 'darwin', arch: 'arm64', version: '0.1.8' } as const
  const requests: URLSearchParams[] = []
  let mode: 'allowed' | 'revoked' | 'mismatch' | 'redirect' | 'failure' = 'allowed'
  const server = createServer((req, res) => {
    requests.push(new URL(req.url!, 'http://localhost').searchParams)
    if (mode === 'redirect') { res.writeHead(302, { location: '/unexpected' }).end(); return }
    if (mode === 'failure') { res.writeHead(503).end(); return }
    res.writeHead(200, { 'cache-control': 'no-store' }).end(JSON.stringify({ ...target,
      version: mode === 'mismatch' ? '0.1.9' : target.version, decision: mode === 'revoked' ? 'revoked' : 'allowed' }))
  }).listen(0, '127.0.0.1')
  try {
    await once(server, 'listening')
    const address = server.address()
    if (address === null || typeof address === 'string') throw new Error('test server has no TCP address')
    const origin = `http://127.0.0.1:${address.port}`
    for (const [operation, expected] of [['allowed', 'allowed'], ['revoked', 'revoked'], ['mismatch', 'unavailable'],
      ['redirect', 'unavailable'], ['failure', 'unavailable']] as const) {
      mode = operation
      expect(await checkDesktopUpdateAdmission(origin, target, 3_000, fetch, async () => {})).toBe(expected)
    }
    expect(requests.map(params => Object.fromEntries(params))).toEqual(Array.from({ length: 7 }, () => target))
  } finally {
    const closed = once(server, 'close')
    server.close()
    server.closeAllConnections()
    await closed
  }
})

it('only accepts an exact HTTPS build origin', () => {
  expect(desktopUpdateOrigin({})).toBeUndefined()
  expect(desktopUpdateOrigin({ dshAngelUpdateOrigin: 'https://updates.example.test' })).toBe('https://updates.example.test')
  for (const value of ['http://127.0.0.1', 'https://updates.example.test/path', 'https://user@updates.example.test']) {
    expect(() => desktopUpdateOrigin({ dshAngelUpdateOrigin: value })).toThrow()
  }
})

const pilot = { channel: 'stable', platform: 'darwin', arch: 'arm64', version: '0.1.7-test.pilot.612' } as const

it('recovers from connection loss and a temporary outage with fresh deadlines', async () => {
  const delays: number[] = []
  const signals = new Set<AbortSignal>()
  const result = await checkDesktopUpdateAdmission('https://updates.example.test', pilot, 3_000, async (_, init) => {
    signals.add(init!.signal!)
    if (signals.size === 1) throw new TypeError('fetch failed')
    if (signals.size === 2) return new Response(null, { status: 502 })
    return Response.json({ ...pilot, decision: 'allowed' })
  }, async (ms) => { delays.push(ms) })
  expect(result).toBe('allowed')
  expect(delays).toEqual([250, 750])
  expect(signals.size).toBe(3)
})

it('stops immediately on revocation, invalid JSON, or an HTTP denial', async () => {
  for (const [response, expected] of [
    [Response.json({ ...pilot, decision: 'revoked' }), 'revoked'],
    [new Response('{'), 'unavailable'], [new Response(null, { status: 403 }), 'unavailable'],
  ] as const) {
    let calls = 0
    const result = await checkDesktopUpdateAdmission('https://updates.example.test', pilot, 3_000, async () => {
      calls++
      return response
    }, async () => {})
    expect(result).toBe(expected)
    expect(calls).toBe(1)
  }
})

it('stops after three timed-out attempts without granting installation', async () => {
  let calls = 0
  const result = await checkDesktopUpdateAdmission('https://updates.example.test', pilot, 10, (_, init) => {
    calls++
    return new Promise<Response>((_, reject) => {
      const signal = init!.signal!
      signal.addEventListener('abort', () => { reject(new Error('request aborted')) }, { once: true })
    })
  }, async () => {})
  expect(result).toBe('unavailable')
  expect(calls).toBe(3)
})

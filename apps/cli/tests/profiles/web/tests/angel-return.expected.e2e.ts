/** Keyless profile smoke for the shipping Angel bundle and its browser response. */
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { delimiter, join } from 'node:path'
import { expect, it } from 'vitest'
import { withDefaultWeb, webGet, webRequest } from './default-web-process.ts'

it.skipIf(process.platform === 'win32')('renders a keyless Angel Web denial through the installed bundle', async (test) => {
  let issuer = ''
  let exchanged = false
  const idp = createServer((request, response) => {
    if (request.url === '/token') exchanged = true
    if (request.url !== '/.well-known/openid-configuration') { response.writeHead(404).end(); return }
    response.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({
      issuer, authorization_endpoint: `${issuer}/authorize`, token_endpoint: `${issuer}/token`, jwks_uri: `${issuer}/jwks`,
      response_types_supported: ['code'], subject_types_supported: ['public'], id_token_signing_alg_values_supported: ['RS256'],
      token_endpoint_auth_methods_supported: ['none'], code_challenge_methods_supported: ['S256'],
    }))
  })
  idp.listen(0, '127.0.0.1')
  try {
    await once(idp, 'listening')
    const address = idp.address()
    if (!address || typeof address === 'string') throw new Error('Missing test issuer address')
    issuer = `http://127.0.0.1:${address.port}`
    const patches: string[] = []
    const env: NodeJS.ProcessEnv = {}
    await withDefaultWeb(test, async ({ url }) => {
      const auth = await webGet(url, test.signal)
      const cookie = auth.headers['set-cookie']?.[0]?.split(';', 1)[0]
      if (!cookie) throw new Error('Test Web profile did not issue an authentication cookie')
      const rpc = async (method: string, args: Record<string, object> = {}) => {
        const response = await webRequest(new URL(`/api/angelAccount/${method}`, url), test.signal, {
          method: 'POST', headers: { cookie, 'content-type': 'application/json' },
          body: JSON.stringify({ type: 'client-request', rpcId: randomUUID(), method: `angelAccount/${method}`, payload: { args } }),
        })
        expect(response.status, response.text).toBe(200)
        return JSON.parse(response.text).result
      }
      const started = await rpc('beginSignIn', { presentation: { locale: 'ru', target: 'web' } })
      expect(started).toMatchObject({ ok: true })
      const authorization = new URL(started.value.url)
      const callback = new URL(authorization.searchParams.get('redirect_uri')!)
      callback.searchParams.set('state', authorization.searchParams.get('state')!)
      callback.searchParams.set('error', 'access_denied')
      const page = await webGet(callback, test.signal)
      expect(page.headers['cache-control']).toBe('no-store')
      expect(page.headers['content-type']).toBe('text/html; charset=utf-8')
      expect(page.text).not.toContain('angel://open')
      const visible = page.text.match(/<h1>([^<]*)<\/h1><p>([^<]*)<\/p><p class="help">([^<]*)<\/p>/)
      expect(visible?.slice(1).join('\n') + '\n').toBe(await readFile(new URL('./expected/angel-return-denied.ru.txt', import.meta.url), 'utf8'))
      await expect.poll(() => rpc('getState')).toMatchObject({ ok: true, value: { state: 'signinrequired', models: [] } })
      expect(exchanged).toBe(false)
    }, {
      patches, env,
      prepare: async (root) => {
        const bin = join(root, 'bin')
        await mkdir(bin)
        // No credentials are read: the isolated fixture supports only an uninitialized account.
        await writeFile(join(bin, 'pass'), '#!/bin/sh\nif [ "$1" = show ]; then printf "angel-oauth-empty-v1\\n"; else exit 1; fi\n', { mode: 0o700 })
        Object.assign(env, { PATH: `${bin}${delimiter}${process.env.PATH ?? ''}` })
        const patch = join(root, 'angel.patch.yml')
        patches.push(patch)
        await writeFile(patch, JSON.stringify([{ insert: [{ id: 'angel-account', name: '@deepseek-ai/dsh-angel-account', config: {
          issuer, clientId: 'synthetic-desktop', gatewayOrigin: issuer, passEntry: 'angel/oauth/test',
          privateRuntimeDir: join(root, 'angel-runtime'), callbackPort: 0, allowLoopbackHttp: true, contextWindow: 8192, maxOutputTokens: 4096,
        } }] }]))
      },
    })
  } finally {
    idp.closeAllConnections()
    await new Promise<void>(resolve => idp.close(() => resolve()))
  }
}, 25_000)

import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import type { GenerateOptions } from '@deepseek-ai/dsh-llm'
import { AccountDomain } from '../src/domain.ts'
import { checkChatOrganization } from '../src/organizations.ts'
import type { Grant, SecureStore } from '../src/secure-store.ts'
import type { OrganizationChoice } from '../src/types.ts'

const issuer = 'https://idp.invalid'
const gatewayOrigin = 'https://api.invalid'
const inferenceOrigin = 'https://gateway.invalid'
const endpoint = inferenceOrigin + '/v1/chat/completions'
function company(name: string): OrganizationChoice {
  return { name, membership_id: randomUUID(), organization_id: 'angel-org-' + randomUUID().replaceAll('-', ''), availability: 'ready' }
}
function fixture(...organizations: OrganizationChoice[]) {
  const tokens = { subject: 'user', accessToken: 'access', refreshToken: 'refresh', expiresAt: Date.now() + 600_000 }
  let grant: Grant | undefined
  const store: SecureStore = {
    load: async () => grant, save: async (value) => { grant = value },
    delete: async () => { grant = undefined }, blockReuse: async () => {},
  }
  const contexts = new Map<string, string>()
  const request = async (input: string | URL | Request, init?: RequestInit) => {
    const headers = new Headers(init?.headers)
    assert.equal(headers.get('authorization'), 'Bearer access')
    assert.equal(init?.redirect, 'error')
    const context = headers.get('x-angel-context') ?? ''
    switch (String(input).replace(gatewayOrigin, '')) {
      case '/api/v1/devices/register':
        assert.deepEqual(JSON.parse(String(init?.body)), { capabilities: ['organization_sessions_v1'] })
        return Response.json({ ok: true, organization_sessions_v1: true })
      case '/api/v1/organizations': return Response.json({ organizations })
      case '/api/v1/organization-sessions': {
        assert.ok(headers.get('idempotency-key'))
        const company = organizations.find(row => row.membership_id === JSON.parse(String(init?.body)).membership_id)
        if (!company || company.availability !== 'ready') return new Response(null, { status: 403 })
        const id = randomUUID()
        contexts.set(id, company.organization_id)
        return Response.json({ context_id: id, organization_id: company.organization_id }, { status: 201 })
      }
      case '/api/v1/me': return contexts.has(context)
        ? Response.json({ organization_id: contexts.get(context) }) : new Response(null, { status: 403 })
      case '/api/v1/organization-sessions/current':
        assert.equal(init?.method, 'DELETE')
        contexts.delete(context)
        return Response.json({ ok: true })
      default: throw new Error('Unexpected request')
    }
  }
  const create = () => new AccountDomain({ issuer, gatewayOrigin, inferenceOrigin }, store, {
    begin: async () => ({ url: issuer, wait: Promise.resolve(tokens), cancel() {} }),
    refresh: async () => tokens, revoke: async () => {},
  }, request as typeof fetch)
  const domain = create()
  return { domain, contexts, organizations, create, login: async () => (await domain.beginLogin(4567)).wait }
}

test('multiple companies require explicit choice, session restoration validates it, fresh login asks again', async () => {
  const a = company('Север'), b = company('Юг')
  const f = fixture(a, b)
  await f.login()
  assert.equal(f.domain.snapshot().state, 'choose-organization')
  assert.equal(f.contexts.size, 0)
  await assert.rejects(f.domain.authorize(endpoint))
  await assert.rejects(f.domain.selectOrganization(randomUUID()))
  await f.domain.selectOrganization(b.membership_id)
  const lease = await f.domain.authorize(endpoint)
  const id = lease.headers['x-angel-context']!
  assert.equal(f.contexts.get(id), b.organization_id)
  assert.equal(f.domain.snapshot().organization, b.name)
  assert.ok(!JSON.stringify(f.domain.snapshot()).includes(id))
  const restored = f.create()
  await restored.restore()
  assert.equal((await restored.authorize(endpoint)).headers['x-angel-context'], id)
  await f.domain.changeOrganization()
  assert.ok(lease.signal.aborted)
  assert.equal(f.contexts.size, 0)
  await assert.rejects(f.domain.authorize(endpoint))
  await f.domain.selectOrganization(a.membership_id)
  assert.equal(f.domain.snapshot().organization, a.name)
  await f.login()
  assert.equal(f.domain.snapshot().state, 'choose-organization')
})

test('only a sole ready assignment is automatic, a revoked choice cannot fall back to the remaining company', async () => {
  const a = company('Север'), b = company('Юг')
  const single = fixture(a)
  await single.login()
  assert.equal(single.domain.snapshot().organization, a.name)
  single.organizations.splice(0, 1, b)
  const restored = single.create()
  await restored.restore()
  assert.equal(restored.snapshot().state, 'choose-organization')
  await assert.rejects(restored.authorize(endpoint))
  assert.equal(single.contexts.size, 1)
  for (const f of [fixture(), fixture(a, { ...b, availability: 'subscription_inactive' })]) {
    await f.login()
    assert.equal(f.domain.snapshot().state, 'choose-organization')
    await assert.rejects(f.domain.selectOrganization(b.membership_id))
    assert.equal(f.contexts.size, 0)
  }
})

test('a stale choice fails closed and refreshes the list without spending in another company', async () => {
  const a = company('Север'), b = company('Юг')
  const f = fixture(a, b)
  await f.login()
  f.organizations.pop()
  await assert.rejects(f.domain.selectOrganization(b.membership_id))
  assert.equal(f.domain.snapshot().organizations?.length, 1)
  assert.equal(f.domain.snapshot().state, 'choose-organization')
  assert.equal(f.contexts.size, 0)
})

test('a conversation is pinned across restarts, user changes and late calls, including missing history pins', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'angel-chat-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const turn = (history: boolean, sessionId: string | undefined = 'one') =>
    ({ sessionId, messages: [{ role: history ? 'assistant' : 'user', content: 'hello' }] } as GenerateOptions)
  await checkChatOrganization(dir, 'me', 'a', turn(false))
  await checkChatOrganization(dir, 'me', 'a', turn(true))
  await assert.rejects(checkChatOrganization(dir, 'me', 'b', turn(true)))
  await assert.rejects(checkChatOrganization(dir, 'me', 'b', turn(false)))
  await assert.rejects(checkChatOrganization(dir, 'other', 'a', turn(true)))
  await assert.rejects(checkChatOrganization(dir, 'me', 'a', turn(true, 'legacy')))
  await assert.rejects(checkChatOrganization(dir, 'me', 'a', turn(true, '')))
})

test('the active payer stays distinguishable after selecting one of two companies with the same name', async () => {
  const a = company('Север'), b = company('Север')
  const f = fixture(a, b)
  await f.login()
  await f.domain.selectOrganization(b.membership_id)
  assert.equal(f.domain.snapshot().organization, 'Север · ' + b.organization_id.slice(-8))
})

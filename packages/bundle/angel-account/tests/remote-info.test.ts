import assert from 'node:assert/strict'
import test from 'node:test'
import { accountRemoteInfo } from '../src/remote-info.ts'

test('strict account descriptors reject unexpected named arguments and secret result fields', () => {
  assert.equal(accountRemoteInfo.descriptors.length, 8)
  for (const [name, method] of Object.entries(accountRemoteInfo.methods)) {
    if (name === 'angelAccount/acceptInvitation' || name === 'angelAccount/selectOrganization') continue
    assert.deepEqual(method.input({ strict: true }).create().parse({}), {})
    assert.throws(() => method.input({ strict: true }).create().parse({ token: 'synthetic' }))
    assert.equal(method.result.mode, 'strict')
  }
  const result = accountRemoteInfo.methods['angelAccount/getState']!.result.create()
  const state = { state: 'ready', generation: 1, models: ['coding'], failed: false, warning: 'prototype-soft-budget' }
  assert.deepEqual(result.parse(state), state)
  assert.throws(() => result.parse({ ...state, accessToken: 'synthetic' }))
})
test('login presentation is optional and accepts only display choices', () => {
  const input = accountRemoteInfo.methods['angelAccount/beginSignIn']!.input({ strict: true }).create()
  assert.deepEqual(input.parse({ presentation: { locale: 'ru', target: 'desktop-link' } }), { presentation: { locale: 'ru', target: 'desktop-link' } })
  assert.throws(() => input.parse({ presentation: { locale: 'ru', target: 'desktop-link', href: 'https://example.invalid' } }))
  assert.throws(() => input.parse({ presentation: { locale: '<html>', target: 'desktop' } }))
})
test('invitation RPC accepts one bounded token and never exposes token in result', () => {
  const method = accountRemoteInfo.methods['angelAccount/acceptInvitation']!
  const input = method.input({ strict: true }).create()
  assert.deepEqual(input.parse({ token: 'a'.repeat(43) }), { token: 'a'.repeat(43) })
  for (const value of [{}, { token: 'short' }, { token: 'a'.repeat(44) }, { token: 'a'.repeat(43), subject: 'forged' }]) assert.throws(() => input.parse(value))
  assert.deepEqual(method.result.create().parse({ status: 'accepted_pending_provisioning' }), { status: 'accepted_pending_provisioning' })
  assert.throws(() => method.result.create().parse({ status: 'accepted_active', token: 'a'.repeat(43) }))
})
test('company selection accepts only a membership ID and hides context credentials', () => {
  const method = accountRemoteInfo.methods['angelAccount/selectOrganization']!
  const input = method.input({ strict: true }).create()
  const membershipId = '72ebac27-8101-4933-8315-78067c578fee'
  assert.deepEqual(input.parse({ membershipId }), { membershipId })
  assert.throws(() => input.parse({ membershipId, subject: 'forged' }))
  assert.throws(() => input.parse({ membershipId: 'invalid' }))
  const state = { state: 'choose-organization', generation: 1, models: [], failed: false, warning: 'prototype-soft-budget',
    organizations: [{ membership_id: membershipId, organization_id: 'angel-org-' + 'a'.repeat(32), name: 'Север', availability: 'ready' }] }
  const result = accountRemoteInfo.methods['angelAccount/getState']!.result.create()
  assert.deepEqual(result.parse(state), state)
  assert.throws(() => result.parse({ ...state, contextId: membershipId }))
})

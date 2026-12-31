/** Explicit strict wire schemas for the account capability, independent of source fallback. */
import { z } from 'zod'
import { createTypertRemoteInfo } from '@deepseek-ai/dsh-typert-protocol/remote-info'

const view = z.strictObject({
  state: z.enum(['choose-organization', 'signedout', 'signingin', 'ready', 'awaiting-invitation', 'provisioning-pending', 'checking-access', 'access-unavailable', 'unavailable', 'signinrequired']),
  organization: z.string().max(111).optional(),
  organizations: z.array(z.strictObject({
    name: z.string().max(100), membership_id: z.uuid(), organization_id: z.string().regex(/^angel-org-[a-f0-9]{32}$/),
    availability: z.enum(['ready', 'subscription_inactive', 'provisioning', 'unavailable']),
  })).max(1000).optional(),
  subject: z.string().optional(), generation: z.number().int().nonnegative(),
  models: z.array(z.string()), failed: z.boolean(), signInIssue: z.literal('time').optional(), catalog: z.enum(['loading', 'unavailable']).optional(), warning: z.literal('prototype-soft-budget'),
})
const codec = (name: string, schema: z.ZodType) => ({
  mode: 'strict' as const, typeSymbol: `@deepseek-ai/dsh-angel-account#${name}`, create: () => schema,
})
const presentation = codec('LoginPresentation', z.strictObject({
  locale: z.enum(['ru', 'en']), target: z.enum(['manual', 'web', 'desktop', 'desktop-link']),
}))
const resultCodecs = {
  getState: codec('AccountView', view),
  beginSignIn: codec('LoginStart', z.strictObject({ url: z.url() })),
  cancelSignIn: codec('Void', z.void()),
  signOut: codec('LogoutResult', z.strictObject({ deviceRevoked: z.boolean(), issuerRevoked: z.boolean() })),
  changeOrganization: codec('Void', z.void()),
  refreshCatalog: codec('Void', z.void()),
}

/** Register these descriptors with the owning Host fiber; no declaration exposes grants. */
export const accountRemoteInfo = createTypertRemoteInfo({
  package: '@deepseek-ai/dsh-angel-account',
  methods: { ...Object.fromEntries(Object.entries(resultCodecs).map(([method, result]) => [
    `angelAccount/${method}`, {
      service: 'angelAccount', invocation: { kind: 'direct' as const }, parameters: method === 'beginSignIn'
        ? [{ name: 'presentation', source: 'json' as const, acceptsUndefined: true, codec: presentation, strictCodec: presentation }] : [], result,
      description: `Angel account operation ${method}.`,
    },
  ])),
  'angelAccount/selectOrganization': {
    service: 'angelAccount', invocation: { kind: 'direct' as const },
    parameters: [{ name: 'membershipId', source: 'json' as const, codec: codec('Membership', z.uuid()), strictCodec: codec('Membership', z.uuid()) }],
    result: codec('Void', z.void()),
    description: 'Select a verified Angel organization for this session.',
  },
  'angelAccount/acceptInvitation': {
    service: 'angelAccount', invocation: { kind: 'direct' as const },
    parameters: [{ name: 'token', source: 'json' as const, codec: codec('InvitationToken', z.string().regex(/^[A-Za-z0-9_-]{43}$/)), strictCodec: codec('InvitationToken', z.string().regex(/^[A-Za-z0-9_-]{43}$/)) }],
    result: codec('InvitationResult', z.strictObject({ status: z.enum(['accepted_active', 'accepted_pending_provisioning']) })),
    description: 'Accept a one-use invitation for the signed-in account.',
  },
  },
}, z)

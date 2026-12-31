/** Client-safe account state; grant material is never part of a Remote response. */
export interface AccountView {
  state: string
  organizations?: OrganizationChoice[]
  organization?: string
  subject?: string
  generation: number
  models: string[]
  failed: boolean
  signInIssue?: 'time'
  catalog?: 'loading' | 'unavailable'
  warning: 'prototype-soft-budget'
}

/** Public browser authorization destination for one pending sign-in attempt. */
export interface LoginStart { url: string }

/** Optional, display-only context for the browser return page. */
export interface LoginPresentation {
  locale: 'ru' | 'en'
  target: 'manual' | 'web' | 'desktop' | 'desktop-link'
}

/** Independent server-side revocation outcomes after local sign-out. */
export interface LogoutResult { deviceRevoked: boolean; issuerRevoked: boolean }

/** Invitation acceptance outcome; pending provisioning does not grant inference. */
export interface InvitationResult { status: 'accepted_active' | 'accepted_pending_provisioning' }

/** Client-safe organization choice. No context identifiers or credentials. */
export interface OrganizationChoice {
  organization_id: string
  membership_id: string
  name: string
  availability: 'ready' | 'subscription_inactive' | 'provisioning' | 'unavailable'
}

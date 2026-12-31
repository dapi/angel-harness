import * as oidc from 'openid-client'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { renderCallbackPage } from './callback-page.ts'
import { DiscardedGrantError, type Grant, type SecureStore } from './secure-store.ts'
import { OrganizationClient, type OrganizationSelection } from './organizations.ts'
import type { OrganizationChoice, LoginPresentation } from './types.ts'

class SignInTimeError extends Error {}

/** Sign-in and provisioning states visible to the client. */
export type State =
  | 'signedout'
  | 'signingin'
  | 'ready'
  | 'choose-organization'
  | 'checking-access'
  | 'access-unavailable'
  | 'awaiting-invitation'
  | 'provisioning-pending'
  | 'unavailable'
  | 'signinrequired'
/** Membership status after redeeming an invitation. */
export interface InvitationResult {
  status: 'accepted_active' | 'accepted_pending_provisioning'
}
/** Account state without bearer credentials. */
export interface Snapshot {
  signInIssue?: 'time'
  state: State
  subject?: string
  generation: number
  organizations?: OrganizationChoice[]
  organization?: string
}
/** Authorization scoped to a request and account generation. */
export interface AuthLease {
  headers: { authorization: string; 'x-angel-context'?: string }
  chatScope?: { account: string; organization: string }
  signal: AbortSignal
  generation: number
  revision: number
}
/** Verified issuer response held in process memory. */
export interface Tokens {
  accessToken: string
  refreshToken: string
  expiresAt: number
  subject: string
}
/** Browser handoff and cancellation for one sign-in attempt. */
export interface LoginAttempt {
  url: string
  wait: Promise<Tokens>
  cancel(): void | Promise<void>
}
/** Operations provided by the configured identity provider. */
export interface OAuthDriver {
  /** Prepare a temporary callback listener. Omitted presentation uses manual return. A signal cancels discovery, listening and exchange. */
  begin(port: number, presentation?: LoginPresentation, signal?: AbortSignal): Promise<LoginAttempt>
  refresh(grant: Grant): Promise<Tokens>
  revoke(grant: Grant): Promise<void>
}
/** Trusted origins for one account. */
export interface AccountConfig {
  issuer: string
  gatewayOrigin: string
  inferenceOrigin?: string
}
const LOGIN_TIMEOUT_MS = 300_000
const DEVICE_TIMEOUT_MS = 10_000

function withAbort<T>(pending: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const abort = () => reject(signal.reason)
    if (signal.aborted) abort()
    else signal.addEventListener('abort', abort, { once: true })
    void pending.then(
      (value) => {
        signal.removeEventListener('abort', abort)
        resolve(value)
      },
      (error) => {
        signal.removeEventListener('abort', abort)
        reject(error)
      },
    )
  })
}

interface AccountLogin {
  generation: number
  controller: AbortController
  persistenceError?: LogoutPersistenceError
}
/** Revocation results when local sign-out could not be persisted. */
export class LogoutPersistenceError extends Error {
  constructor(
    readonly deviceRevoked: boolean,
    readonly issuerRevoked: boolean,
    readonly persistenceDiscarded: boolean,
  ) {
    super(
      persistenceDiscarded
        ? 'Credential deletion failed; persisted authorization quarantined; sign in again'
        : 'Credential deletion and quarantine failed; persistent sign-out is unverified',
    )
  }
}

/** Instance-owned lifecycle; consumers receive destination-bound short-lived leases only. */
export class AccountDomain {
  private timeCheckFailed = false
  private generation = 0
  private authorizationRevision = 0
  private state: State = 'signedout'
  private grant: Grant | undefined
  private issued = new AbortController()
  private login: AccountLogin | undefined
  private loginSettled = Promise.resolve()
  private loggingOut: Promise<{ deviceRevoked: boolean; issuerRevoked: boolean }> | undefined
  private refreshing: Promise<void> | undefined
  private writes = Promise.resolve()
  private disposed = false
  private enrolled = false
  private organizations: OrganizationChoice[] | undefined
  private accepting = false
  private readonly config: Readonly<AccountConfig>
  constructor(
    config: AccountConfig,
    private readonly store: SecureStore,
    private readonly oauth: OAuthDriver,
    private readonly request: typeof fetch = fetch,
  ) {
    const gateway = new URL(config.gatewayOrigin)
    if (gateway.origin !== config.gatewayOrigin || gateway.username || gateway.password)
      throw new Error('Exact gateway origin required')
    if (gateway.protocol !== 'https:' && !(gateway.protocol === 'http:' && gateway.hostname === '127.0.0.1'))
      throw new Error('HTTPS gateway required except loopback lab')
    const inference = new URL(config.inferenceOrigin ?? config.gatewayOrigin)
    if (inference.origin !== (config.inferenceOrigin ?? config.gatewayOrigin) || inference.username || inference.password)
      throw new Error('Exact inference origin required')
    if (inference.protocol !== 'https:' && !(inference.protocol === 'http:' && inference.hostname === '127.0.0.1'))
      throw new Error('HTTPS inference required except loopback lab')
    this.config = Object.freeze({
      issuer: config.issuer,
      gatewayOrigin: config.gatewayOrigin,
      inferenceOrigin: inference.origin,
    })
  }
  /**
   * Read the public account state.
   * @returns The current account snapshot.
   */
  snapshot(): Snapshot {
    const chosen = this.grant?.organization
    const company = chosen && this.organizations?.find(row => row.organization_id === chosen.id)
    const duplicate = company && this.organizations?.some(row =>
      row.name === company.name && row.organization_id !== company.organization_id)
    return {
      ...(company ? { organization: duplicate ? company.name + ' · ' + company.organization_id.slice(-8) : company.name } : {}),
      ...(this.organizations ? { organizations: this.organizations.map(row => ({ ...row })) } : {}),
      ...(this.timeCheckFailed ? { signInIssue: 'time' as const } : {}),
      state: this.state,
      ...(this.grant ? { subject: this.grant.subject } : {}),
      generation: this.generation,
    }
  }
  private invalidate(): number {
    this.timeCheckFailed = false
    this.generation += 1
    this.issued.abort()
    this.issued = new AbortController()
    this.login?.controller.abort()
    this.login = undefined
    this.refreshing = undefined
    this.grant = undefined
    this.organizations = undefined
    this.enrolled = false
    this.accepting = false
    return this.generation
  }
  private storage<T>(operation: () => Promise<T>): Promise<T> {
    const next = this.writes.then(operation)
    this.writes = next.then(
      () => {},
      () => {
        /* The caller receives failure; subsequent storage work still runs. */
      },
    )
    return next
  }
  private async commit(tokens: Tokens, generation: number): Promise<void> {
    if (generation !== this.generation || this.disposed) throw new Error('Account operation cancelled')
    const grant = {
      ...tokens,
      ...(this.grant?.organization !== undefined ? { organization: this.grant.organization } : {}),
      issuer: this.config.issuer,
      ...(this.grant && 'invitationPending' in this.grant && this.grant.invitationPending === true
        ? { invitationPending: true }
        : {}),
    }
    await this.storage(async () => {
      if (generation !== this.generation || this.disposed) throw new Error('Account operation cancelled')
      await this.store.save(grant)
    })
    if (generation !== this.generation || this.disposed) throw new Error('Account operation cancelled')
    this.grant = grant
    this.authorizationRevision += 1
  }
  /**
   * Restore the saved account grant and check membership.
   */
  async restore(): Promise<void> {
    if (this.disposed) throw new Error('Account disposed')
    const generation = this.invalidate()
    try {
      const grant = await this.storage(() => this.store.load())
      if (generation !== this.generation) return
      if (!grant) {
        this.state = 'signedout'
        return
      }
      if (grant.issuer !== this.config.issuer) throw new Error('Stored issuer mismatch')
      this.grant = grant
      this.authorizationRevision += 1
      this.state = 'checking-access'
      await this.ensureFresh()
      await this.registerDevice(generation)
    } catch (error) {
      if (generation === this.generation && this.state !== 'access-unavailable' && this.state !== 'signinrequired') {
        this.state = error instanceof DiscardedGrantError ? 'signinrequired' : 'unavailable'
      }
      throw new Error('Account restore unavailable')
    }
  }

  /** Start a bounded account login, replacing any pending login after its listener and writes settle.
   * @param port Registered loopback callback port.
   * @param presentation Browser copy and return instructions; omitted uses manual return.
   * @returns Browser authorization URL, completion, and per-attempt cancellation.
   */
  async beginLogin(
    port: number,
    presentation?: LoginPresentation,
  ): Promise<{ url: string; wait: Promise<void>; cancel: () => Promise<void> }> {
    if (this.disposed) throw new Error('Account disposed')
    if (this.loggingOut) throw new Error('Account sign-out in progress')
    const previous = this.loginSettled
    const login: AccountLogin = { generation: this.invalidate(), controller: new AbortController() }
    this.login = login
    this.state = 'signingin'
    const { signal } = login.controller
    const timer = setTimeout(() => {
      login.controller.abort(new Error('Login expired'))
      if (this.login === login && this.state === 'signingin') this.state = 'signinrequired'
    }, LOGIN_TIMEOUT_MS)
    timer.unref()
    const opening = withAbort(previous, signal).then(() => {
      signal.throwIfAborted()
      return this.oauth.begin(port, presentation, signal)
    })
    const wait = opening
      .then(async (attempt) => {
        try {
          const tokens = await withAbort(attempt.wait, signal)
          signal.throwIfAborted()
          await this.finishLogin(tokens, login)
        } finally {
          await attempt.cancel()
        }
      })
      .catch((error) => {
        if (this.login === login && this.state === 'signingin') {
          this.state = 'signinrequired'
          this.timeCheckFailed = error instanceof SignInTimeError
        }
        if (error instanceof LogoutPersistenceError) throw error
        throw new Error('Account sign-in failed or cancelled')
      })
      .finally(() => {
        clearTimeout(timer)
        if (this.login === login) this.login = undefined
      })
    this.loginSettled = Promise.all([
      previous,
      wait.then(
        () => {},
        () => {},
      ),
    ]).then(() => {})
    const attempt = await opening.catch(() => {
      if (this.login === login && this.state === 'signingin') this.state = 'signinrequired'
      throw new Error('Account sign-in could not start')
    })
    signal.throwIfAborted()
    return { url: attempt.url, wait, cancel: () => this.cancelAttempt(login, wait) }
  }

  /** Cancel setup or completion of the current login and await listener and storage settlement. */
  async cancelLogin(): Promise<void> {
    if (this.login) await this.cancelAttempt(this.login)
    else await this.loginSettled
  }

  private async cancelAttempt(login: AccountLogin, wait?: Promise<void>): Promise<void> {
    if (this.login === login && (this.state === 'signingin' || this.state === 'signinrequired')) {
      this.invalidate()
      this.state = 'signedout'
    }
    await wait?.catch(() => {})
    if (!wait) await this.loginSettled
    if (login.persistenceError) throw login.persistenceError
  }

  private async finishLogin(tokens: Tokens, login: AccountLogin): Promise<void> {
    const { generation, controller } = login
    const { signal } = controller
    const access = await this.checkDevice(tokens.accessToken, signal)
    signal.throwIfAborted()
    if (access === 'signinrequired') throw new Error('Device authorization rejected')
    const grant: Grant = { ...tokens, issuer: this.config.issuer }
    await this.storage(async () => {
      signal.throwIfAborted()
      try {
        await this.store.save(grant)
        signal.throwIfAborted()
      } catch (error) {
        try {
          await this.discardStoredGrant(false, false)
        } catch (discardError) {
          if (discardError instanceof LogoutPersistenceError) login.persistenceError = discardError
          throw discardError
        }
        throw error
      }
      if (generation !== this.generation || this.disposed) throw new Error('Account operation cancelled')
      this.grant = grant
      this.authorizationRevision += 1
      this.enrolled = access === 'ready'
      this.state = access === 'choose-organization' ? 'checking-access' : access
    })
    if (access === 'choose-organization') await this.loadOrganizations(generation, true)
  }

  private async checkDevice(
    token: string,
    signal: AbortSignal,
  ): Promise<'ready' | 'choose-organization' | 'awaiting-invitation' | 'access-unavailable' | 'signinrequired'> {
    signal.throwIfAborted()
    const requestSignal = AbortSignal.any([signal, AbortSignal.timeout(DEVICE_TIMEOUT_MS)])
    try {
      const response = await withAbort(
        this.request(this.config.gatewayOrigin + '/api/v1/devices/register', {
          method: 'POST',
          headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
          body: JSON.stringify({ capabilities: ['organization_sessions_v1'] }),
          signal: requestSignal,
          redirect: 'error',
        }),
        requestSignal,
      )
      if (response.status === 403) return 'awaiting-invitation'
      if (response.status === 401) return 'signinrequired'
      if (!response.ok) return 'access-unavailable'
      const body = await response.json() as { organization_sessions_v1?: boolean }
      return body.organization_sessions_v1 === true ? 'choose-organization' : 'ready'
    } catch {
      signal.throwIfAborted()
      return 'access-unavailable'
    }
  }

  private async registerDevice(generation: number): Promise<void> {
    if (generation !== this.generation) throw new Error('Account operation cancelled')
    const lease = await this.productAuthorization()
    if (generation !== this.generation || lease.generation !== generation) throw new Error('Account operation cancelled')
    const access = await this.checkDevice(lease.headers.authorization.slice(7), lease.signal)
    if (generation !== this.generation) throw new Error('Account operation cancelled')
    if (access === 'awaiting-invitation' || access === 'access-unavailable') {
      this.enrolled = false
      this.issued.abort()
      this.issued = new AbortController()
      this.state = access === 'awaiting-invitation' && this.grant?.invitationPending ? 'provisioning-pending' : access
      return
    }
    if (access === 'signinrequired') {
      this.reject(lease)
      throw new Error('Device authorization rejected')
    }
    if (this.grant && 'invitationPending' in this.grant && this.grant.invitationPending === true) {
      const enrolledGrant = { ...this.grant, invitationPending: false }
      await this.storage(async () => {
        if (generation !== this.generation) throw new Error('Account operation cancelled')
        await this.store.save(enrolledGrant)
      })
      if (generation !== this.generation) throw new Error('Account operation cancelled')
      this.grant = enrolledGrant
    }
    if (access === 'choose-organization') {
      await this.loadOrganizations(generation, this.grant?.organization === undefined)
      return
    }
    if (this.grant?.organization !== undefined) throw new Error('Organization session support required')
    this.enrolled = true
    this.state = 'ready'
  }

  private async organizationClient(generation: number): Promise<OrganizationClient> {
    const lease = await this.productAuthorization()
    if (lease.generation !== generation) throw new Error('Account changed')
    return new OrganizationClient(this.config.gatewayOrigin, this.request, lease.headers.authorization, lease.signal)
  }

  private async saveOrganization(generation: number, choice: OrganizationSelection | null): Promise<void> {
    await this.storage(async () => {
      if (!this.grant || generation !== this.generation) throw new Error('Account changed')
      const grant = { ...this.grant, organization: choice }
      await this.store.save(grant)
      if (generation !== this.generation) throw new Error('Account changed')
      this.grant = grant
      this.authorizationRevision++
      this.enrolled = choice !== null
      this.state = choice ? 'ready' : 'choose-organization'
    })
  }

  private async loadOrganizations(generation: number, auto: boolean): Promise<void> {
    try {
      this.enrolled = false
      const api = await this.organizationClient(generation)
      const choices = await api.list()
      if (generation !== this.generation) throw new Error('Account changed')
      this.organizations = choices
      const saved = this.grant?.organization
      if (saved && choices.some(row => row.organization_id === saved.id && row.availability === 'ready') &&
          await api.valid(saved)) {
        if (generation !== this.generation) throw new Error('Account changed')
        this.enrolled = true
        this.state = 'ready'
        return
      }
      const single = choices.length === 1 ? choices[0] : undefined
      const selection = auto && single?.availability === 'ready' ? await api.open(single) : null
      await this.saveOrganization(generation, selection)
    } catch {
      if (generation === this.generation) this.state = 'access-unavailable'
    }
  }

  /** Open a listed membership. Never grant a different company after a failed selection. */
  async selectOrganization(membershipId: string): Promise<void> {
    const choice = this.organizations?.find(row => row.membership_id === membershipId && row.availability === 'ready')
    if (!choice || this.state !== 'choose-organization') throw new Error('Organization unavailable')
    const generation = this.generation
    this.state = 'checking-access'
    try {
      const api = await this.organizationClient(generation)
      await this.saveOrganization(generation, await api.open(choice))
    } catch {
      if (generation === this.generation) await this.loadOrganizations(generation, false)
      throw new Error('Organization unavailable')
    }
  }

  /** Cancel existing leases before closing the current company and offering a new choice. */
  async changeOrganization(): Promise<void> {
    const selected = this.grant?.organization
    if (!selected || this.state !== 'ready') throw new Error('Organization required')
    this.state = 'checking-access'
    this.enrolled = false
    this.issued.abort()
    this.issued = new AbortController()
    const generation = ++this.generation
    this.refreshing = undefined
    try {
      const api = await this.organizationClient(generation)
      await api.close(selected)
      await this.saveOrganization(generation, null)
      if (generation !== this.generation) return
      this.state = 'checking-access'
      await this.loadOrganizations(generation, false)
    } catch {
      if (generation === this.generation) this.state = 'access-unavailable'
      throw new Error('Organization change unavailable')
    }
  }

  /** Retry enrollment after operator provisioning; never replays an invitation. */
  async refreshAccess(): Promise<void> {
    if (!this.grant || this.disposed) throw new Error('Sign-in required')
    if (this.state === 'checking-access' || this.accepting) throw new Error('Device registration in progress')
    this.state = 'checking-access'
    const generation = this.generation
    try {
      await this.registerDevice(generation)
    } catch (error) {
      if (generation === this.generation && this.state === 'checking-access') this.state = 'access-unavailable'
      throw error
    }
  }
  /**
   * Redeem an invitation for the current account.
   * @param token - One-use invitation.
   * @returns Membership status after redemption.
   */
  async acceptInvitation(token: string): Promise<InvitationResult> {
    if (!/^[A-Za-z0-9_-]{43}$/.test(token)) throw new Error('Invalid invitation')
    if (this.state !== 'awaiting-invitation' || this.accepting) throw new Error('Invitation acceptance unavailable')
    const generation = this.generation
    this.accepting = true
    try {
      const lease = await this.productAuthorization()
      if (generation !== this.generation) throw new Error('Account operation cancelled')
      if (!this.grant) throw new Error('Account operation cancelled')
      const pendingGrant = { ...this.grant, invitationPending: true }
      await this.storage(async () => {
        if (generation !== this.generation) throw new Error('Account operation cancelled')
        await this.store.save(pendingGrant)
      })
      if (generation !== this.generation) throw new Error('Account operation cancelled')
      this.grant = pendingGrant
      this.state = 'provisioning-pending'
      const response = await this.request(this.config.gatewayOrigin + '/api/v1/invitations/accept', {
        method: 'POST',
        headers: { ...lease.headers, 'content-type': 'application/json' },
        body: JSON.stringify({ token }),
        signal: AbortSignal.any([lease.signal, AbortSignal.timeout(10000)]),
        redirect: 'error',
      })
      if (generation !== this.generation || lease.signal.aborted) throw new Error('Account operation cancelled')
      if (!response.ok) {
        if (response.status === 401) this.reject(lease)
        else if (response.status < 500) {
          if (!this.grant) throw new Error('Account operation cancelled')
          const deniedGrant = { ...this.grant, invitationPending: false }
          await this.storage(async () => {
            if (generation !== this.generation) throw new Error('Account operation cancelled')
            await this.store.save(deniedGrant)
          })
          if (generation !== this.generation) throw new Error('Account operation cancelled')
          this.grant = deniedGrant
          this.state = 'awaiting-invitation'
        }
        throw new Error('Invitation was not accepted')
      }
      const result = (await response.json()) as { status?: unknown }
      if (generation !== this.generation) throw new Error('Account operation cancelled')
      if (result.status !== 'accepted_active' && result.status !== 'accepted_pending_provisioning')
        throw new Error('Invitation outcome unavailable')
      this.state = 'provisioning-pending'
      if (result.status === 'accepted_active') await this.registerDevice(generation)
      return { status: result.status }
    } finally {
      if (generation === this.generation) this.accepting = false
    }
  }
  private async productAuthorization(): Promise<AuthLease> {
    await this.ensureFresh()
    if (!this.grant || this.disposed) throw new Error('Sign-in required')
    return {
      headers: { authorization: `Bearer ${this.grant.accessToken}` },
      signal: this.issued.signal,
      generation: this.generation,
      revision: this.authorizationRevision,
    }
  }
  private ensureFresh(): Promise<void> {
    if (!this.grant) return Promise.reject(new Error('Sign-in required'))
    if (this.grant.expiresAt > Date.now() + 30_000) return Promise.resolve()
    if (this.refreshing) return this.refreshing
    const generation = this.generation,
      grant = this.grant
    const refresh = this.oauth
      .refresh(grant)
      .then((tokens) => {
        if (tokens.subject !== grant.subject) throw new Error('Refresh identity changed')
        return this.commit(tokens, generation)
      })
      .catch(() => {
        if (generation === this.generation) {
          this.issued.abort()
          this.grant = undefined
          this.state = 'signinrequired'
        }
        throw new Error('Account refresh unavailable; sign in again')
      })
      .finally(() => {
        if (this.refreshing === refresh) this.refreshing = undefined
      })
    this.refreshing = refresh
    return refresh
  }
  /**
   * Authorize a request to a configured endpoint.
   * @param destination - Absolute request URL.
   * @returns A revocable authorization lease.
   */
  async authorize(destination: string): Promise<AuthLease> {
    const url = new URL(destination)
    const approved =
      url.origin === this.config.gatewayOrigin ||
      (url.origin === this.config.inferenceOrigin && url.pathname.startsWith('/v1/'))
    if (!approved || url.username || url.password) throw new Error('Credential destination forbidden')
    if (!this.enrolled) throw new Error('Angel access required')
    const generation = this.generation
    await this.ensureFresh()
    if (generation !== this.generation || !this.grant || this.disposed) throw new Error('Sign-in required')
    if (!this.enrolled) throw new Error('Angel access required')
    return {
      headers: { authorization: `Bearer ${this.grant.accessToken}`,
        ...(this.grant.organization ? { 'x-angel-context': this.grant.organization.contextId } : {}) },
      ...(this.grant.organization ? { chatScope: { account: this.grant.subject, organization: this.grant.organization.id } } : {}),
      signal: this.issued.signal,
      generation: this.generation,
      revision: this.authorizationRevision,
    }
  }
  /**
   * Invalidate a rejected lease if it still belongs to the active account.
   * @param lease - Generation and revision of the rejected request.
   * @returns Whether the active account was invalidated.
   */
  reject(lease: Pick<AuthLease, 'generation' | 'revision'>): boolean {
    if (lease.generation !== this.generation || lease.revision !== this.authorizationRevision) return false
    this.invalidate()
    this.state = 'signinrequired'
    return true
  }
  private async discardStoredGrant(deviceRevoked: boolean, issuerRevoked: boolean): Promise<void> {
    let persistenceDiscarded = false
    try {
      await this.store.blockReuse()
      persistenceDiscarded = true
    } catch (_quarantineFailed) {
      /* Credential deletion still runs. */
    }
    try {
      await this.store.delete()
    } catch {
      throw new LogoutPersistenceError(deviceRevoked, issuerRevoked, persistenceDiscarded)
    }
    if (!persistenceDiscarded) throw new LogoutPersistenceError(deviceRevoked, issuerRevoked, false)
  }

  /** Invalidate leases, drain the pending login, and discard stored authorization before permitting a new login.
   * @returns Independent device and issuer revocation outcomes.
   */
  logout(): Promise<{ deviceRevoked: boolean; issuerRevoked: boolean }> {
    if (this.loggingOut) return this.loggingOut
    if (this.disposed) return Promise.reject(new Error('Account disposed'))
    const grant = this.grant
    this.invalidate()
    this.state = 'signedout'
    const logout = this.finishLogout(grant).finally(() => {
      this.loggingOut = undefined
    })
    this.loggingOut = logout
    return logout
  }

  private async finishLogout(grant: Grant | undefined): Promise<{ deviceRevoked: boolean; issuerRevoked: boolean }> {
    const discarded = this.storage(() => this.discardStoredGrant(false, false)).then(
      () => undefined,
      (error: unknown) => error,
    )
    let deviceRevoked = false,
      issuerRevoked = false
    if (grant) {
      try {
        const response = await this.request(this.config.gatewayOrigin + '/api/v1/devices/current', {
          method: 'DELETE',
          headers: { authorization: `Bearer ${grant.accessToken}` },
          signal: AbortSignal.timeout(3000),
          redirect: 'error',
        })
        deviceRevoked = response.ok
      } catch {
        /* Local signout remains committed; return remote failure explicitly. */
      }
      let revokeTimer: ReturnType<typeof setTimeout> | undefined
      try {
        await Promise.race([
          this.oauth.revoke(grant),
          new Promise((_, reject) => {
            revokeTimer = setTimeout(() => reject(new Error('Revoke deadline')), 3000)
            revokeTimer.unref()
          }),
        ])
        issuerRevoked = true
      } catch {
        /* Returned issuerRevoked remains false; no remote guarantee is claimed. */
      } finally {
        clearTimeout(revokeTimer)
      }
    }
    const error = await discarded
    await this.loginSettled
    if (error instanceof LogoutPersistenceError)
      throw new LogoutPersistenceError(deviceRevoked, issuerRevoked, error.persistenceDiscarded)
    if (error !== undefined) throw error
    return { deviceRevoked, issuerRevoked }
  }

  /** Stop account work and wait before releasing the secure-store owner. Established grants remain restorable. */
  async dispose(): Promise<void> {
    const login = this.login
    if (!this.disposed) {
      this.disposed = true
      this.invalidate()
      this.state = 'signedout'
    }
    await Promise.all([this.loginSettled, this.writes, this.loggingOut])
    if (login?.persistenceError) throw login.persistenceError
  }
}

/** Maintained OIDC protocol implementation with an owned, temporary loopback listener. */
export class OpenIdDriver implements OAuthDriver {
  private configuration: Promise<oidc.Configuration> | undefined
  private readonly scope: string
  constructor(
    private readonly issuer: string,
    private readonly clientId: string,
    private readonly allowLoopbackHttp = false,
    extraScopes = '',
  ) {
    const url = new URL(issuer)
    if (url.protocol !== 'https:' && !(allowLoopbackHttp && url.protocol === 'http:' && url.hostname === '127.0.0.1'))
      throw new Error('HTTPS issuer required')
    const scopes = extraScopes.split(' ').filter(Boolean)
    if (scopes.some(scope => !/^[\x21\x23-\x5B\x5D-\x7E]+$/.test(scope))) throw new Error('Invalid OAuth scope')
    this.scope = [...new Set(['openid', 'email', 'profile', ...scopes])].join(' ')
  }
  private discover(signal?: AbortSignal): Promise<oidc.Configuration> {
    return oidc
      .discovery(new URL(this.issuer), this.clientId, { token_endpoint_auth_method: 'none' }, oidc.None(), {
        ...(this.allowLoopbackHttp ? { execute: [oidc.allowInsecureRequests] } : {}),
        ...(signal
          ? {
            [oidc.customFetch]: (url, { body, ...options }) =>
              fetch(url, {
                ...options,
                body: body instanceof Uint8Array ? Uint8Array.from(body) : (body ?? null),
                signal: options.signal ? AbortSignal.any([signal, options.signal]) : signal,
              }),
          }
          : {}),
      })
      .then((config) => {
        const metadata = config.serverMetadata()
        if (metadata.issuer !== this.issuer) throw new Error('Issuer mismatch')
        for (const endpoint of [
          metadata.authorization_endpoint,
          metadata.token_endpoint,
          metadata.revocation_endpoint,
          metadata.jwks_uri,
        ]) {
          if (endpoint && new URL(endpoint).origin !== new URL(this.issuer).origin)
            throw new Error('Identity endpoint origin forbidden')
        }
        return config
      })
  }
  private config(): Promise<oidc.Configuration> {
    return (this.configuration ??= this.discover().catch((error) => {
      this.configuration = undefined
      throw error
    }))
  }
  private tokens(
    value: { access_token: string; refresh_token?: string; expires_in?: number; claims(): { sub: string } | undefined },
    prior?: Grant,
  ): Tokens {
    const claims = value.claims()
    const subject = claims?.sub ?? prior?.subject
    if (prior && subject !== prior.subject) throw new Error('Refresh identity changed')
    const refreshToken = value.refresh_token ?? prior?.refreshToken
    if (!subject || !refreshToken) throw new Error('Refresh grant and verified identity required')
    return { subject, accessToken: value.access_token, refreshToken, expiresAt: Date.now() + (value.expires_in ?? 0) * 1000 }
  }
  /**
   * Start browser authorization.
   * @param port - Loopback callback port.
   * @param presentation - Browser language and return target.
   * @param parent - Cancellation signal from the caller.
   * @returns The pending authorization attempt.
   */
  async begin(
    port: number,
    presentation: LoginPresentation = { locale: 'ru', target: 'manual' },
    parent?: AbortSignal,
  ): Promise<LoginAttempt> {
    if (!(this.allowLoopbackHttp && port === 0) && (!Number.isInteger(port) || port < 1024 || port > 65535))
      throw new Error('Allocated loopback port required')
    const controller = new AbortController()
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(LOGIN_TIMEOUT_MS), ...(parent ? [parent] : [])])
    try {
      signal.throwIfAborted()
      const config = await this.discover(signal)
      const verifier = oidc.randomPKCECodeVerifier(),
        state = oidc.randomState(),
        nonce = oidc.randomNonce()
      const challenge = await oidc.calculatePKCECodeChallenge(verifier)
      signal.throwIfAborted()
      const listener = await listenForCallback(
        port,
        state,
        this.issuer,
        config.serverMetadata().authorization_response_iss_parameter_supported === true,
        presentation,
        signal,
      )
      const wait = listener.callback
        .then(async (callback) => {
          // Close only after the complete response was written; exchange does not need the listener.
          await listener.close()
          signal.throwIfAborted()
          if (!callback) throw new Error('Login denied')
          return this.tokens(
            await oidc.authorizationCodeGrant(config, callback, {
              expectedState: state,
              expectedNonce: nonce,
              pkceCodeVerifier: verifier,
              idTokenExpected: true,
            }),
          )
        })
        .catch((error) => {
          if (error instanceof oidc.ClientError && error.code === 'OAUTH_JWT_TIMESTAMP_CHECK_FAILED')
            throw new SignInTimeError()
          throw new Error('Browser sign-in did not complete')
        })
        .finally(() => listener.close())
      void wait.catch(() => {})
      const url = oidc.buildAuthorizationUrl(config, {
        redirect_uri: listener.redirect.href,
        response_type: 'code',
        scope: this.scope,
        code_challenge: challenge,
        code_challenge_method: 'S256',
        state,
        nonce,
      }).href
      return {
        url,
        wait,
        cancel: async () => {
          controller.abort()
          await listener.close()
          await wait.catch(() => {})
        },
      }
    } catch {
      controller.abort()
      throw new Error('Browser sign-in could not start')
    }
  }
  async refresh(grant: Grant): Promise<Tokens> {
    return this.tokens(await oidc.refreshTokenGrant(await this.config(), grant.refreshToken), grant)
  }
  async revoke(grant: Grant): Promise<void> {
    await oidc.tokenRevocation(await this.config(), grant.refreshToken, { token_type_hint: 'refresh_token' })
  }
}

async function listenForCallback(
  port: number,
  state: string,
  issuer: string,
  issuerRequired: boolean,
  presentation: LoginPresentation,
  signal: AbortSignal,
) {
  const pages = {
    return: renderCallbackPage('return', presentation),
    denied: renderCallbackPage('denied', presentation),
    invalid: renderCallbackPage('invalid', presentation),
  }
  const { promise, resolve } = Promise.withResolvers<URL | undefined>()
  let accepted = false
  let closing: Promise<void> | undefined
  const responses = new Set<Promise<void>>()
  const server = createServer((req, res) => {
    if (closing) {
      res.destroy()
      return
    }
    const send = (status: number, outcome: keyof typeof pages) => {
      const { headers, html } = pages[outcome]
      const { promise, resolve } = Promise.withResolvers<void>()
      responses.add(promise)
      const done = () => {
        responses.delete(promise)
        resolve()
      }
      res.once('finish', done)
      res.once('close', done)
      res.writeHead(status, { ...headers, Connection: 'close' }).end(html)
    }
    const raw = req.url ?? ''
    if (req.method !== 'GET' || raw.split('?', 1)[0] !== redirect.pathname) {
      send(404, 'invalid')
      return
    }
    const host = req.headersDistinct.host
    if (signal.aborted || accepted || host?.length !== 1 || host[0] !== redirect.host) {
      send(400, 'invalid')
      return
    }
    const url = new URL(raw, redirect)
    const params = url.searchParams
    const states = params.getAll('state'),
      codes = params.getAll('code'),
      errors = params.getAll('error'),
      issuers = params.getAll('iss')
    const isReturn = codes.length === 1 && !!codes[0] && errors.length === 0
    const isDenial = errors.length === 1 && !!errors[0] && codes.length === 0
    if (
      url.origin !== redirect.origin ||
      url.hash ||
      states.length !== 1 ||
      states[0] !== state ||
      (!isReturn && !isDenial) ||
      (issuers.length ? issuers.length !== 1 || issuers[0] !== issuer : issuerRequired)
    ) {
      send(400, 'invalid')
      return
    }
    accepted = true
    send(isReturn ? 200 : 400, isReturn ? 'return' : 'denied')
    resolve(isReturn ? url : undefined)
  })
  const close = () =>
    (closing ??= Promise.all(responses).then(
      () =>
        new Promise<void>((done) => {
          server.close(() => done())
          server.closeAllConnections()
        }),
    ))
  const listening = once(server, 'listening')
  server.listen(port, '127.0.0.1')
  await listening
  const address = server.address()
  if (!address || typeof address === 'string' || signal.aborted) {
    await close()
    throw new Error('Browser sign-in listener cancelled')
  }
  const redirect = new URL(`http://127.0.0.1:${address.port}/oauth/callback`)
  const callback = withAbort(promise, signal)
  void callback.catch(() => close())
  return { callback, close, redirect }
}

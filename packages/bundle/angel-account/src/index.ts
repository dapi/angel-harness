/** Angel Gateway account owner and model-provider integration for configured profiles. */
import { Context } from '@deepseek-ai/cordis'
import { Remote, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import Schema from '@deepseek-ai/schemastery'
import { PiAiAdapter, resolveProfiles } from '@deepseek-ai/dsh-llm-pi-ai'
import { LlmAdapter, LlmError, type GenerateOptions, type StreamChunk } from '@deepseek-ai/dsh-llm'
import { checkChatOrganization } from './organizations.ts'
import { AccountDomain, OpenIdDriver } from './domain.ts'
import { KeychainGrantStore, PassGrantStore, type SecureStore } from './secure-store.ts'
import { accountRemoteInfo } from './remote-info.ts'
import { angelPromptMessages } from './prompt-order.ts'
import { parseAngelModelCatalog } from './model-catalog.ts'
import type {} from '@deepseek-ai/dsh-typert-registry'
import type {} from '@deepseek-ai/dsh-agent-default-model'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { AccountView, LoginPresentation, LoginStart, LogoutResult, InvitationResult } from './types.ts'

interface Config {
  /** Trusted OpenID Connect issuer URL. */
  issuer: string
  /** Public client identifier for the authorization code flow. */
  clientId: string
  /** Account API origin for membership and device requests. */
  gatewayOrigin: string
  /** Origin for the model catalog and inference requests. */
  inferenceOrigin?: string
  /** Dedicated pass entry for this profile. */
  passEntry?: string
  /** Registered loopback port for the browser callback. */
  callbackPort: number
  /** Private directory for storage locks and recovery markers. */
  privateRuntimeDir: string
  /** Storage backend for refresh grants. */
  credentialStore?: 'pass' | 'keychain'
  /** Allow HTTP on loopback for local tests. */
  allowLoopbackHttp: boolean
  /** Additional scopes requested from the issuer. */
  oidcExtraScopes?: string
  /** Fallback context size in tokens when the catalog omits it. */
  contextWindow: number
  /** Fallback output token limit when the catalog omits it. */
  maxOutputTokens: number
}
const Config = Schema.object({
  issuer: Schema.string().required(),
  clientId: Schema.string().required(),
  gatewayOrigin: Schema.string().required(),
  inferenceOrigin: Schema.string(),
  passEntry: Schema.string(),
  privateRuntimeDir: Schema.string().required(),
  callbackPort: Schema.number().min(0).max(65535).step(1).required(),
  credentialStore: Schema.union([Schema.const('pass'), Schema.const('keychain')]).default('pass'),
  allowLoopbackHttp: Schema.boolean().default(false),
  contextWindow: Schema.number().min(1).step(1).required(),
  maxOutputTokens: Schema.number().min(1).step(1).required(),
  oidcExtraScopes: Schema.string(),
})
declare module '@deepseek-ai/cordis' {
  interface Context {
    angelAccount: AngelAccount
  }
}

const UNAVAILABLE_MODEL = '(Angel model unavailable)'

/** One local account owner; every Remote result intentionally excludes grants. */
export default class AngelAccount extends TypertRemoteService {
  static inject = ['llm', 'typert']
  static Config = Config
  private domain?: AccountDomain
  private store?: SecureStore & { dispose(): Promise<void> }
  private models: string[] = []
  private failed = false
  private catalog: AccountView['catalog']
  private catalogRequest: { generation: number; wait: Promise<void> } | undefined
  private profiles = resolveProfiles({})
  private readonly ready: Promise<void>
  constructor(
    ctx: Context,
    private readonly config: Config,
  ) {
    super(ctx, 'angelAccount', { namespace: 'angelAccount' })
    if (config.callbackPort < 1024 && (config.callbackPort !== 0 || !config.allowLoopbackHttp))
      throw new Error('Allocated Angel callback port required')
    const useKeychain = config.credentialStore === 'keychain' && config.passEntry === undefined
    const usesAuthentik = config.issuer === 'https://login.angelagency.ru/application/o/angel-harness/'
    const privateRuntimeDir = useKeychain
      ? join(homedir(), '.angel', 'keychain-runtime')
      : config.privateRuntimeDir || join(homedir(), '.angel', 'account-runtime')
    if (
      useKeychain &&
      ((process.platform !== 'darwin' && !(process.platform === 'win32' && process.arch === 'x64'
        && process.env.ANGEL_DESKTOP_DPAPI === '1')) ||
        config.allowLoopbackHttp ||
        !usesAuthentik ||
        config.clientId !== 'angel-desktop' ||
        config.gatewayOrigin !== 'https://api.angelagency.ru' ||
        config.inferenceOrigin !== 'https://gateway.angelagency.ru')
    ) {
      throw new Error('Angel Desktop requires secure storage and production account endpoints')
    }
    ctx.typert.remotes.register(accountRemoteInfo)
    const inferenceOrigin = config.inferenceOrigin ?? config.gatewayOrigin
    const adapter = new PiAiAdapter({
      profiles: () => this.profiles,
      resolveApiKey: async (_provider, profile) => {
        try {
          await this.ready
          const lease = await this.account().authorize(inferenceOrigin + '/v1/chat/completions')
          if (profile.headers?.['x-angel-context'] !== lease.headers['x-angel-context']) throw new Error('Stale catalog')
          return lease.headers.authorization.slice(7)
        } catch {
          throw new LlmError('Sign in to Angel Gateway to use this model.', 'MISSING_CREDENTIAL')
        }
      },
      auth: {
        credentials: {
          read: async () => undefined,
          list: async () => [],
          modify: async (_id, mutate) => mutate(undefined),
          delete: async () => {},
        },
        authContext: { env: async () => undefined, fileExists: async () => false },
      },
    })
    const account = () => this.account()
    const ready = () => this.ready
    const refreshAfterError = async (lease: Awaited<ReturnType<AccountDomain['authorize']>>) => {
      if (lease.chatScope && !lease.signal.aborted && lease.generation === account().snapshot().generation) {
        // Recheck permissions only. Never retry a failed completion in a new context.
        await this.updateCatalog(lease.generation).catch(() => {})
      }
    }
    class AccountAdapter extends LlmAdapter {
      override providerInfo(provider: string) {
        return adapter.providerInfo(provider)
      }
      override providerRetryPolicy(_provider: string) {
        return {
          mode: 'normal' as const,
          maxRetries: 0,
          retryableCodes: [],
          initialDelayMs: 1000,
          maxDelayMs: 1000,
          jitterRatio: 0,
        }
      }
      override listModels(provider: string) {
        return adapter.listModels(provider)
      }
      override resolveModel(provider: string, model: string, signal?: AbortSignal) {
        return adapter.resolveModel(provider, model, signal)
      }
      override async prepareCall(provider: string, model: string, signal?: AbortSignal) {
        await ready()
        if (model === UNAVAILABLE_MODEL)
          throw new LlmError(
            'Angel model is unavailable. Finish sign-in or refresh the catalog in Angel account settings.',
            'UNKNOWN_MODEL',
          )
        const lease = await account().authorize(inferenceOrigin + '/v1/chat/completions')
        const bound = await adapter.prepareCall(provider, model, signal)
        return {
          model: bound.model,
          stream: async function* (options: GenerateOptions) {
            if (lease.chatScope)
              await checkChatOrganization(privateRuntimeDir, lease.chatScope.account, lease.chatScope.organization, options)
            if (lease.generation !== account().snapshot().generation || lease.signal.aborted)
              throw new LlmError('Angel account changed. Retry after signing in.', 'MISSING_CREDENTIAL')
            try {
              yield* bound.stream({
                ...options,
                messages: angelPromptMessages(options.messages),
                signal: AbortSignal.any([lease.signal, ...(options.signal ? [options.signal] : [])]),
              })
            } catch (error) {
              await refreshAfterError(lease)
              throw error
            }
          },
        }
      }
      async *stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
        await ready()
        const lease = await account().authorize(inferenceOrigin + '/v1/chat/completions')
        if (lease.chatScope)
          await checkChatOrganization(privateRuntimeDir, lease.chatScope.account, lease.chatScope.organization, options)
        lease.signal.throwIfAborted()
        try {
          yield* adapter.stream({
            ...options,
            messages: angelPromptMessages(options.messages),
            signal: AbortSignal.any([lease.signal, ...(options.signal ? [options.signal] : [])]),
          })
        } catch (error) {
          await refreshAfterError(lease)
          throw error
        }
      }
    }
    ctx.llm.registerAdapter(['angel-gateway'], new AccountAdapter())
    ctx.inject(['agentDefaultModel'], (child) => {
      child.effect(
        () =>
          child.agentDefaultModel.registerManagedSelection(() => {
            const state = this.domain?.snapshot().state
            if (state !== 'ready' && state !== 'signingin' && state !== 'choose-organization' && state !== 'checking-access') return undefined
            const [model] = this.models
            // Keep the saved default hidden during login or a failed catalog read.
            return {
              provider: 'angel-gateway',
              model: this.models.length === 1 && model !== undefined ? model : UNAVAILABLE_MODEL,
            }
          }),
        'angel-account: managed model',
      )
    })
    const storage = useKeychain
      ? KeychainGrantStore.open(
        usesAuthentik ? 'angel/oauth/gateway-desktop-authentik' : 'angel/oauth/gateway-desktop',
        privateRuntimeDir,
      )
      : PassGrantStore.open(config.passEntry ?? 'angel/oauth/desktop', privateRuntimeDir)
    this.ready = storage
      .then(async (store) => {
        this.store = store
        this.domain = new AccountDomain(
          config,
          store,
          new OpenIdDriver(config.issuer, config.clientId, config.allowLoopbackHttp, config.oidcExtraScopes),
        )
        await this.domain.restore()
        await this.updateCatalog()
      })
      .catch(() => {
        if (this.catalog !== 'unavailable') this.failed = true
      })
    ctx.effect(
      () => async () => {
        await this.ready
        try {
          await this.domain?.dispose()
        } finally {
          this.clearModels()
          await this.store?.dispose()
        }
      },
      'angel-account: account lifetime',
    )
  }
  private account(): AccountDomain {
    if (!this.domain) throw new Error('Angel secure store unavailable')
    return this.domain
  }
  private clearModels(): void {
    this.models = []
    this.profiles = resolveProfiles({})
    this.ctx.emit('llm/models-updated', 'angel-gateway')
  }
  private async updateCatalog(generation = this.account().snapshot().generation): Promise<void> {
    if (generation !== this.account().snapshot().generation) return
    if (this.catalogRequest?.generation === generation) return this.catalogRequest.wait
    this.catalog = this.account().snapshot().state === 'ready' ? 'loading' : undefined
    const wait = this.loadCatalog(generation)
      .catch((error) => {
        if (generation === this.account().snapshot().generation) {
          this.catalog = this.account().snapshot().state === 'ready' ? 'unavailable' : undefined
          this.clearModels()
        }
        throw error
      })
      .finally(() => {
        if (this.catalogRequest?.wait !== wait) return
        this.catalogRequest = undefined
        if (this.catalog === 'loading') this.catalog = undefined
      })
    this.catalogRequest = { generation, wait }
    return wait
  }
  private async loadCatalog(expectedGeneration = this.account().snapshot().generation): Promise<void> {
    if (expectedGeneration !== this.account().snapshot().generation) return
    if (this.account().snapshot().state !== 'ready') {
      this.clearModels()
      return
    }
    const endpoint = (this.config.inferenceOrigin ?? this.config.gatewayOrigin) + '/v1/models'
    const lease = await this.account().authorize(endpoint)
    if (lease.generation !== expectedGeneration || lease.signal.aborted) return
    const response = await fetch(endpoint, {
      headers: lease.headers,
      redirect: 'error',
      signal: AbortSignal.any([lease.signal, AbortSignal.timeout(5000)]),
    })
    if (lease.generation !== this.account().snapshot().generation || lease.signal.aborted) return
    if (lease.chatScope && (response.status === 403 || response.status === 409)) {
      const body = await response.clone().json().catch(() => undefined) as { error?: { code?: string } } | undefined
      if (lease.signal.aborted || this.account().snapshot().generation !== expectedGeneration) return
      if (body?.error?.code !== 'access_denied') {
        this.clearModels()
        await this.account().changeOrganization()
        this.catalog = undefined
        return
      }
    }
    if (response.status === 401 || response.status === 403) {
      if (!this.account().reject(lease)) return
      this.catalog = undefined
      this.clearModels()
    }
    if (!response.ok) throw new Error('Angel catalog unavailable')
    const models = parseAngelModelCatalog(await response.json(), this.config)
    if (lease.generation !== this.account().snapshot().generation || lease.signal.aborted) return
    this.profiles = resolveProfiles({
      'angel-gateway': {
        api: 'openai-completions',
        ...(lease.headers['x-angel-context'] ? { headers: { 'x-angel-context': lease.headers['x-angel-context'] } } : {}),
        ...(this.account().snapshot().organization ? { displayName: 'Angel · ' + this.account().snapshot().organization } : {}),
        baseURL: (this.config.inferenceOrigin ?? this.config.gatewayOrigin) + '/v1',
        models,
      },
    })
    this.models = models.map(model => model.id)
    this.failed = false
    this.ctx.emit('llm/models-updated', 'angel-gateway')
  }
  /**
   * Read the current account status.
   * @returns The client-safe account view.
   */
  @Remote
  async getState(): Promise<AccountView> {
    await this.ready
    return {
      ...(this.domain?.snapshot() ?? { state: 'unavailable', generation: 0 }),
      models: [...this.models],
      failed: this.failed,
      ...(this.catalog === undefined ? {} : { catalog: this.catalog }),
      warning: 'prototype-soft-budget',
    }
  }
  /** Begin a user-initiated browser login.
   * @param presentation - Display options; omitted callers receive manual return instructions.
   * @returns Only the public authorization URL for the pending attempt.
   */
  @Remote
  async beginSignIn(presentation?: LoginPresentation): Promise<LoginStart> {
    await this.ready
    this.failed = false
    this.catalog = undefined
    const pending = this.account().beginLogin(this.config.callbackPort, presentation)
    this.clearModels()
    const generation = this.account().snapshot().generation
    const attempt = await pending
    if (generation !== this.account().snapshot().generation) {
      await attempt.cancel()
      throw new Error('Angel sign-in superseded')
    }
    void attempt.wait.then(
      () =>
        this.updateCatalog(generation).catch((_catalogError) => {
          // The catalog reports its own outcome; sign-in status remains independent.
        }),
      () => {
        if (generation === this.account().snapshot().generation) {
          this.failed = true
          this.clearModels()
        }
      },
    )
    return { url: attempt.url }
  }
  /** Cancel only the local pending login. */
  @Remote
  async cancelSignIn(): Promise<void> {
    await this.ready
    if (this.account().snapshot().state !== 'signingin') return
    await this.account().cancelLogin()
  }
  /**
   * Clear stored grants and revoke access.
   * @returns The device and identity provider revocation results.
   */
  @Remote
  async signOut(): Promise<LogoutResult> {
    await this.ready
    this.catalog = undefined
    this.clearModels()
    return this.account().logout()
  }
  /** Choose one of the memberships returned to this signed-in account.
   * @param membershipId Membership selected in the account settings.
   */
  @Remote
  async selectOrganization(membershipId: string): Promise<void> {
    await this.ready
    await this.account().selectOrganization(membershipId)
    await this.updateCatalog()
  }

  /** Stop work in this company and return to the organization picker. */
  @Remote
  async changeOrganization(): Promise<void> {
    await this.ready
    const changing = this.account().changeOrganization()
    this.clearModels()
    this.catalog = undefined
    await changing
  }

  /** Re-read the same account's permitted catalog; no account secrets enter UI. */
  @Remote
  async refreshCatalog(): Promise<void> {
    await this.ready
    const generation = this.account().snapshot().generation
    const state = this.account().snapshot().state
    if (state === 'choose-organization' || state === 'access-unavailable' || state === 'awaiting-invitation' || state === 'provisioning-pending')
      await this.account().refreshAccess()
    await this.updateCatalog(generation)
  }
  /**
   * Accept an invitation through the account service.
   * @param token - One-use invitation supplied by the user.
   * @returns The resulting membership status.
   */
  @Remote
  async acceptInvitation(token: string): Promise<InvitationResult> {
    await this.ready
    if (!/^[A-Za-z0-9_-]{43}$/.test(token)) throw new Error('Invalid invitation')
    const generation = this.account().snapshot().generation
    this.failed = false
    this.clearModels()
    try {
      const result = await this.account().acceptInvitation(token)
      await this.updateCatalog(generation).catch((_catalogError) => {
        // Acceptance is already recorded; model loading has a separate retry.
      })
      return result
    } catch {
      if (generation === this.account().snapshot().generation) {
        this.failed = true
        this.clearModels()
      }
      throw new Error('Invitation acceptance unavailable')
    }
  }
}

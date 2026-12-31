/** Angel account UI; credentials never cross this module. */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-connection/client'
import type { ConnectionHandle } from '@deepseek-ai/dsh-client-connection/client'
import type { PrimaryAccountAction } from '@deepseek-ai/dsh-client-ui-settings-account/client'
import type { PropsRuntime, PropsLocale, InjectFace } from '@deepseek-ai/dsh-client-ui-slots'
import { useState } from 'react'
import { en, ru, type LocaleKey } from './locales.ts'
import type { AccountView, LoginPresentation, LoginStart } from '../types.ts'
// @ts-expect-error CSS is consumed by the repository Client bundler.
import './client.css'

interface UiSnapshot {
  view?: AccountView
  failed: boolean
  revokeIncomplete: boolean
}
type DesktopReturnBridge = { angelReturnAvailable?(): Promise<boolean> }
interface Injected {
  hooks: { account: { getSnapshot(): UiSnapshot; subscribe(listener: () => void): () => void } }
  signIn(): Promise<void>
  cancel(): Promise<void>
  signOut(): Promise<void>
  refresh(): Promise<void>
  choose(membershipId: string): Promise<void>
  change(): Promise<void>
  acceptInvitation(token: string): Promise<void>
}
declare module '@deepseek-ai/dsh-client-ui-slots' {
  interface LocaleNamespaceMap {
    'angel.account': LocaleKey
  }
}
type Props = PropsRuntime<'settings.section'> & PropsLocale<'angel.account'> & InjectFace<Injected>
export function AccountPanel({ t, useAccount, signIn, cancel, signOut, refresh, choose, change, acceptInvitation }: Props) {
  const { view, failed, revokeIncomplete } = useAccount(value => value)
  const [busy, setBusy] = useState(false)
  const [invitation, setInvitation] = useState('')
  const run = async (action: () => Promise<void>) => {
    setBusy(true)
    try {
      await action()
    } finally {
      setBusy(false)
    }
  }
  const status =
    view?.state === 'choose-organization' ? 'choose' : view?.state === 'ready'
      ? 'ready'
      : view?.state === 'signingin'
        ? 'signingin'
        : view?.state === 'signedout'
          ? 'signedout'
          : view?.state === 'signinrequired'
            ? 'signinrequired'
            : view?.state === 'awaiting-invitation'
              ? 'awaitingInvitation'
              : view?.state === 'provisioning-pending'
                ? 'provisioningPending'
                : view?.state === 'checking-access'
                  ? 'checkingAccess'
                  : view?.state === 'access-unavailable'
                    ? 'accessUnavailable'
                    : 'unavailable'
  const canCheckAccess = ['choose', 'awaitingInvitation', 'provisioningPending', 'accessUnavailable'].includes(status)
  return (
    <section className="angel-account-panel">
      <h2>{t(status === 'choose' ? 'choose' : 'heading')}</h2>
      {status === 'choose' ? (
        <>
          <p>{t(view?.organizations?.length ? 'chooseHelp' : 'noCompany')}</p>
          <div className="angel-account-actions angel-account-companies">
            {view?.organizations?.map(row => (
              <button key={row.membership_id} disabled={busy || row.availability !== 'ready'}
                onClick={() => { void run(() => choose(row.membership_id)) }}>
                {row.name}
                {view.organizations?.some(other => other.name === row.name && other.membership_id !== row.membership_id)
                  ? ' · ' + row.organization_id.slice(-8) : ''}
                {row.availability === 'ready' ? ' →' : ' · ' + t(row.availability)}
              </button>
            ))}
          </div>
        </>
      ) : null}
      <dl>
        <dt>{t('status')}</dt>
        <dd>{t(status)}</dd>
        {view?.subject ? (
          <>
            <dt>{t('subject')}</dt>
            <dd>{view.subject}</dd>
          </>
        ) : null}
        {view?.organization ? <><dt>{t('organization')}</dt><dd>{view.organization}</dd></> : null}
        <dt>{t('models')}</dt>
        <dd>
          {view?.catalog === 'loading'
            ? t('catalogLoading')
            : view?.catalog === 'unavailable'
              ? t('unavailable')
              : view?.models.length
                ? view.models.join(', ')
                : status === 'ready'
                  ? t('empty')
                  : '—'}
        </dd>
      </dl>
      {view?.catalog === 'unavailable' ? (
        <p role="alert">{t('catalogFailed')}</p>
      ) : status === 'accessUnavailable' ? (
        <p role="alert">{t('accessFailed')}</p>
      ) : view?.signInIssue === 'time' ? (
        <p role="alert">{t('timeError')}</p>
      ) : failed || view?.failed ? (
        <p role="alert">{t('failed')}</p>
      ) : null}
      {revokeIncomplete ? <p role="status">{t('revokeIncomplete')}</p> : null}
      {status === 'awaitingInvitation' ? (
        <form
          className="angel-account-actions"
          onSubmit={(event) => {
            event.preventDefault()
            const token = invitation
            setInvitation('')
            void run(() => acceptInvitation(token))
          }}
        >
          <label>
            {t('invitation')}
            <input
              type="password"
              autoComplete="off"
              spellCheck={false}
              maxLength={43}
              value={invitation}
              disabled={busy}
              onChange={event => setInvitation(event.target.value)}
            />
          </label>
          <button type="submit" disabled={busy || !/^[A-Za-z0-9_-]{43}$/.test(invitation)}>
            {t('acceptInvitation')}
          </button>
        </form>
      ) : null}
      {status === 'provisioningPending' ? <p role="status">{t('pendingHelp')}</p> : null}
      <div className="angel-account-actions">
        {status === 'signingin' ? (
          <button
            disabled={busy}
            onClick={() => {
              void run(cancel)
            }}
          >
            {t('cancel')}
          </button>
        ) : !canCheckAccess && !['ready', 'checkingAccess'].includes(status) ? (
          <button
            disabled={busy}
            onClick={() => {
              void run(signIn)
            }}
          >
            {t('signIn')}
          </button>
        ) : null}
        {status === 'ready' ? (
          <>
            {view?.organization ? (
              <button disabled={busy} onClick={() => {
                if (window.confirm(t('confirmChange'))) void run(change)
              }}>{t('change')}</button>
            ) : null}
            <button
              disabled={busy || view?.catalog === 'loading'}
              onClick={() => {
                void run(refresh)
              }}
            >
              {t('refresh')}
            </button>
            <button
              disabled={busy}
              onClick={() => {
                void run(signOut)
              }}
            >
              {t('signOut')}
            </button>
          </>
        ) : null}
        {canCheckAccess ? (
          <>
            <button
              disabled={busy}
              onClick={() => {
                void run(refresh)
              }}
            >
              {t('refreshAccess')}
            </button>
            <button
              disabled={busy}
              onClick={() => {
                setInvitation('')
                void run(signOut)
              }}
            >
              {t('signOut')}
            </button>
          </>
        ) : null}
      </div>
    </section>
  )
}
export const inject = ['slots', 'locale', 'connection']
/** Mount one account section using the existing Connection RPC and owned polling lifetime. */
export function apply(ctx: Context): void {
  ctx.effect(() => ctx.locale.register('angel.account', { en, ru, zh: en }), 'angel-account: dictionaries')
  const t = ctx.locale.bind('angel.account')
  let snapshot: UiSnapshot = { failed: false, revokeIncomplete: false }
  const listeners = new Set<() => void>()
  const publish = (value: UiSnapshot) => {
    snapshot = value
    for (const listener of listeners) listener()
  }
  const lifecycle = new AbortController()
  const connection = ctx.get('connection') as ConnectionHandle
  let loginWindow: Window | null = null
  let stopped = false
  let starting = false
  const subscribe = (listener: () => void) => {
    listeners.add(listener)
    return () => {
      listeners.delete(listener)
    }
  }
  const call = async <T,>(
    method: string, args: { membershipId?: string; token?: string; presentation?: LoginPresentation } = {},
  ): Promise<T> => {
    const result = await connection.rpc.call('/api', `angelAccount/${method}`, { args }, lifecycle.signal)
    if (!result.ok) throw new Error('Angel account operation unavailable')
    return result.value as T
  }
  const refreshState = async () => {
    try {
      const view = await call<AccountView>('getState')
      if (!stopped) publish({ ...snapshot, view, failed: false })
    } catch {
      if (!stopped) publish({ ...snapshot, failed: true })
    }
  }
  const operation = async (action: () => Promise<void>) => {
    try {
      await action()
      await refreshState()
      return true
    } catch {
      if (!stopped) publish({ ...snapshot, failed: true })
      return false
    }
  }
  const signIn = async () => {
    if (starting || snapshot.view?.state === 'signingin' || snapshot.view?.state === 'checking-access' || stopped)
      return true
    starting = true
    publish(snapshot)
    const locale = ctx.locale.getSnapshot().active === 'en' ? 'en' : 'ru'
    try {
      const desktop = (window as Window & { dshDesktop?: DesktopReturnBridge }).dshDesktop
      if (desktop !== undefined) {
        return await operation(async () => {
          const supported = await desktop.angelReturnAvailable?.().catch(_error => false)
          const { url } = await call<LoginStart>('beginSignIn', {
            presentation: { locale, target: supported === true ? 'desktop-link' : 'desktop' },
          })
          // Desktop forwards HTTP(S) windows to the system browser and deliberately returns no window handle.
          window.open(url, '_blank', 'noopener,noreferrer')
        })
      }
      // Open synchronously from the click before awaiting the Host to avoid popup blocking.
      const popup = window.open('about:blank', '_blank')
      loginWindow?.close()
      loginWindow = popup
      if (popup) popup.opener = null
      return await operation(async () => {
        try {
          if (!popup) {
            await call('cancelSignIn')
            throw new Error('Browser sign-in window unavailable')
          }
          const { url } = await call<LoginStart>('beginSignIn', { presentation: { locale, target: 'web' } })
          popup.location.href = url
        } catch (error) {
          popup?.close()
          if (loginWindow === popup) loginWindow = null
          throw error
        }
      })
    } finally {
      starting = false
      if (!stopped) publish(snapshot)
    }
  }
  const operations: Injected = {
    hooks: { account: { getSnapshot: () => snapshot, subscribe } },
    signIn: async () => {
      await signIn()
    },
    cancel: async () => {
      await operation(async () => {
        await call('cancelSignIn')
        loginWindow?.close()
        loginWindow = null
      })
    },
    signOut: async () => {
      await operation(async () => {
        const result = await call<{ deviceRevoked: boolean; issuerRevoked: boolean }>('signOut')
        publish({ ...snapshot, revokeIncomplete: !result.deviceRevoked || !result.issuerRevoked })
      })
    },
    refresh: async () => {
      await operation(async () => {
        await call('refreshCatalog')
      })
    },
    choose: async (membershipId) => {
      await operation(async () => { await call('selectOrganization', { membershipId }) })
    },
    change: async () => {
      await operation(async () => { await call('changeOrganization') })
    },
    acceptInvitation: async (token) => {
      await operation(async () => {
        await call('acceptInvitation', { token })
      })
    },
  }
  const tick = async () => {
    await refreshState()
    if (!stopped)
      timer = setTimeout(() => {
        void tick()
      }, 1000)
  }
  let timer: ReturnType<typeof setTimeout> | undefined
  ctx.effect(() => {
    void tick()
    return () => {
      stopped = true
      lifecycle.abort()
      clearTimeout(timer)
      listeners.clear()
      loginWindow?.close()
      loginWindow = null
    }
  }, 'angel-account: client status polling')
  ctx.inject(['accountUi'], (child) => {
    child.effect(() => {
      let action: PrimaryAccountAction | undefined
      return child.accountUi.registerPrimarySignIn({
        sectionId: 'angel-account',
        signIn,
        state: {
          getSnapshot: () => {
            const state = snapshot.view?.state
            const kind =
              starting || state === 'signingin' || state === 'checking-access' || (state === undefined && !snapshot.failed)
                ? 'pending'
                : state === 'choose-organization' || state === 'ready' ||
                    state === 'awaiting-invitation' ||
                    state === 'provisioning-pending' ||
                    state === 'access-unavailable'
                  ? 'settings'
                  : 'sign-in'
            const label = state === 'choose-organization' ? t('choose') : snapshot.view?.organization
              ? t('title') + ' · ' + snapshot.view.organization
              : t(kind === 'pending' ? 'menuPending' : kind === 'settings' ? 'title' : 'menuSignIn')
            const settingsRequestId = state === 'choose-organization' ? snapshot.view?.generation : undefined
            const failureId = snapshot.view?.signInIssue === 'time' ? snapshot.view.generation : undefined
            const contextLabel = state === 'ready' ? snapshot.view?.organization : undefined
            if (action?.kind !== kind || action.label !== label || action.settingsRequestId !== settingsRequestId ||
                action.failureId !== failureId || action.contextLabel !== contextLabel)
              action = {
                kind, label, ...(settingsRequestId === undefined ? {} : { settingsRequestId }),
                ...(failureId === undefined ? {} : { failureId }), ...(contextLabel ? { contextLabel } : {}),
              }
            return action
          },
          subscribe: (listener) => {
            const unwatch = subscribe(listener)
            const unlocale = ctx.locale.subscribe(listener)
            return () => {
              unwatch()
              unlocale()
            }
          },
        },
      })
    }, 'angel-account: footer sign-in')
  })
  ctx.slots.inject('settings.section', () =>
    ctx.slots.register(
      {
        name: 'settings.section',
        id: 'angel-account',
        order: -20,
        label: () => t('title'),
        locale: 'angel.account',
        inject: () => operations,
      },
      AccountPanel,
    ),
  )
}

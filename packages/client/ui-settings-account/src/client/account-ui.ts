/** Account state and presentation extension points shared with client plugins. */
import type { AccountClientMetadata, AccountView } from '@deepseek-ai/dsh-deepseek-account/types'
import type { HostObservable } from '@deepseek-ai/dsh-client-ui-slots'

/** Localized footer action and the current state of its sign-in operation. */
export interface PrimaryAccountAction {
  /** Failed attempt whose recovery instructions should be shown once. */
  readonly failureId?: number
  /** Sign-in continuation that needs the account section, once per attempt. */
  readonly settingsRequestId?: number
  /** Active billing organization shown while the menu is closed. */
  readonly contextLabel?: string
  readonly label: string
  readonly kind: 'sign-in' | 'pending' | 'settings'
}

/** One profile-owned alternative to the footer's built-in DeepSeek sign-in. */
export interface PrimaryAccountSignIn {
  readonly state: HostObservable<PrimaryAccountAction>
  readonly sectionId: string
  /** @returns Whether the sign-in flow could be opened. */
  signIn(): Promise<boolean>
}

/** Latest account-stream availability, without notification state. */
export interface AccountUiState {
  readonly view: AccountView | undefined
  readonly failed: boolean
}

/** Read the account stream already owned by the account settings plugin. */
export interface AccountUi {
  /** Read the current state from the existing account snapshot.
   * @returns the latest account state.
   */
  getSnapshot(): AccountUiState
  /** Build metadata for one account request.
   * @param locale - requested language.
   * @returns this client's version, language, and timezone.
   */
  clientMetadata(locale: string): AccountClientMetadata
  /**
   * Replace the footer sign-in action for the lifetime of one Client plugin.
   * @param contribution - The profile's primary sign-in and observable state.
   * @returns A disposer that restores the built-in action.
   */
  registerPrimarySignIn(contribution: PrimaryAccountSignIn): () => void
}

/** Account presentation facts supplied to its notification extension. */
export interface AccountNotificationsOwnerProps {
  /** Whether a signed-in account can display notifications outside onboarding. */
  active: boolean
  /** Open the account section in the existing settings shell. */
  openAccount: () => void
}

declare module '@deepseek-ai/cordis' {
  interface Context { accountUi: AccountUi }
  interface Events {
    /** Account stream update or loss of access. @mode parallel
     * @param state - latest account state.
     * @param reset - whether account availability, credentials, or the connection lifetime changed.
     */
    'account-ui/change'(state: AccountUiState, reset: boolean): void
    /** Explicit account refresh from Settings or a returned Platform page. @mode parallel */
    'account-ui/refresh'(): Promise<void>
  }
}

declare module '@deepseek-ai/dsh-client-ui-slots' {
  interface SlotMap {
    /** Notifications in the row above the account launcher; the contribution owns its markup and lifecycle. */
    'settings.launcher.notifications': { kind: 'single'; scope: 'root'; owner: AccountNotificationsOwnerProps }
  }
}

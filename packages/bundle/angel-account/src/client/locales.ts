/** Client-owned account copy; no credential material belongs in these dictionaries. */
export const en = {
  choose: 'Choose an organization', change: 'Switch organization', organization: 'Organization',
  chooseHelp: 'The selected organization pays for the requests in this session.', noCompany: 'There are no organizations with Harness access.',
  confirmChange: 'Stop current requests and switch organizations? Start a separate conversation in the other organization.',
  subscription_inactive: 'Subscription paused', provisioning: 'Preparing access',
  title: 'Angel account', heading: 'Connect to Angel Gateway', status: 'Status', subject: 'Account', models: 'Available models',
  signIn: 'Sign in', cancel: 'Cancel sign-in', signOut: 'Sign out', refresh: 'Refresh models',
  menuSignIn: 'Sign in to Angel', menuPending: 'Signing in to Angel…',
  timeError: 'Sign-in failed. Check the date, time and time zone on your computer. In Windows, open Settings → Time & language → Date & time → Sync now, then sign in again.',
  failed: 'The operation could not be completed. Check the server and secure credential store, then retry.',
  warning: 'The budget is a soft limit; in-flight requests may exceed it.',
  signedout: 'Signed out', signingin: 'Waiting for browser sign-in', ready: 'Connected', unavailable: 'Unavailable', signinrequired: 'Sign in again',
  empty: 'No models assigned', revokeIncomplete: 'Signed out locally. Remote revocation was not fully confirmed.',
  awaitingInvitation: 'Signed in; invitation required', provisioningPending: 'Access provisioning pending',
  invitation: 'Invitation token', acceptInvitation: 'Accept invitation', refreshAccess: 'Check access',
  pendingHelp: 'The invitation may already be consumed. Do not submit it again; ask the administrator to check access provisioning.',
  checkingAccess: 'Checking Angel access…', accessUnavailable: 'Could not check Angel access',
  accessFailed: 'Your identity was verified. Try checking access again.',
  catalogLoading: 'Loading models…', catalogFailed: 'Could not load the model list. Try refreshing models without signing in again.',
}
/** Russian account messages. */
export const ru: typeof en = {
  choose: 'Выберите организацию', change: 'Сменить организацию', organization: 'Организация',
  chooseHelp: 'Запросы в этой сессии оплачивает выбранная организация.', noCompany: 'Нет организаций с доступом к Harness.',
  confirmChange: 'Остановить текущие запросы и сменить организацию? Для другой компании понадобится отдельный чат.',
  subscription_inactive: 'Подписка приостановлена', provisioning: 'Готовим доступ',
  title: 'Аккаунт Angel', heading: 'Подключение к Angel Gateway', status: 'Статус', subject: 'Аккаунт', models: 'Доступные модели',
  signIn: 'Войти', cancel: 'Отменить вход', signOut: 'Выйти', refresh: 'Обновить модели',
  menuSignIn: 'Войти в Angel', menuPending: 'Вход в Angel…',
  timeError: 'Не удалось войти. Проверьте дату, время и часовой пояс на компьютере. В Windows откройте «Параметры» → «Время и язык» → «Дата и время», нажмите «Синхронизировать» и повторите вход.',
  failed: 'Не удалось выполнить операцию. Проверьте сервер и защищённое хранилище, затем повторите попытку.',
  warning: 'Бюджет — мягкий лимит: незавершённые запросы могут его превысить.',
  signedout: 'Вход не выполнен', signingin: 'Ожидание входа в браузере', ready: 'Подключено', unavailable: 'Недоступно', signinrequired: 'Войдите повторно',
  empty: 'Модели не назначены', revokeIncomplete: 'Локальный выход выполнен. Отзыв на сервере подтверждён не полностью.',
  awaitingInvitation: 'Вход выполнен; требуется приглашение', provisioningPending: 'Ожидание выдачи доступа',
  invitation: 'Код приглашения', acceptInvitation: 'Принять приглашение', refreshAccess: 'Проверить доступ',
  pendingHelp: 'Приглашение могло быть уже использовано. Не отправляйте его повторно; попросите администратора проверить выдачу доступа.',
  checkingAccess: 'Проверяем доступ к Angel…', accessUnavailable: 'Не удалось проверить доступ к Angel',
  accessFailed: 'Ваша учётная запись подтверждена. Попробуйте проверить доступ ещё раз.',
  catalogLoading: 'Загружаем модели…', catalogFailed: 'Не удалось загрузить список. Обновите модели — входить заново не нужно.',
}
/** Message keys shared by account translations. */
export type LocaleKey = keyof typeof en

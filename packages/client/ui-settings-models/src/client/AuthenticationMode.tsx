/** Explicit authentication choice for custom OpenAI-compatible routes. */
import type { en } from './locales.ts'
import styles from './ModelsSection.module.css'

/**
 * Render the route's authentication mode without changing saved credentials.
 * @param props - mode, availability, update callback and localized copy.
 * @returns authentication selector and keyless endpoint notice.
 */
export function AuthenticationMode({ optional, disabled, keylessDisabled, onChange, t }: {
  optional: boolean
  disabled: boolean
  keylessDisabled?: boolean
  onChange: (optional: boolean) => void
  t: (key: keyof typeof en) => string
}) {
  return <div className={styles['field']}>
    <span className={styles['fieldLabel']}>{t('authenticationMode')}</span>
    <select className={`${styles['input']} ${styles['selectInput']}`}
      aria-label={t('authenticationMode')} value={optional ? 'none' : 'key'} disabled={disabled}
      onChange={(event) => { onChange(event.target.value === 'none') }}>
      <option value="key">{t('authenticationKey')}</option>
      <option value="none" disabled={keylessDisabled}>{t('authenticationNone')}</option>
    </select>
    {optional ? <p className={styles['advancedHint']}>{t('authenticationNoneHint')}</p> : null}
  </div>
}

/** Self-contained browser return page; it never receives callback query values. */
import { createHash } from 'node:crypto'
import type { LoginPresentation } from './types.ts'

// Desktop brand mark, embedded so the temporary listener serves only one document.
const mark = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 40" width="40" height="40" aria-hidden="true"><rect width="40" height="40" rx="10" fill="#303bd9"/><path d="M8 29 14 15l4-2-4 12zm6 0L21 11l5-3-6 17zm7-1L29 9l4-2-5 16z" fill="#fff"/></svg>'
const scrub = 'history.replaceState(null, "", location.pathname);'
const style = `:root{color-scheme:light dark;--bg:#f1f3fa;--card:#fff;--line:#dbe0ee;--ink:#181b2d;--muted:#515b73;--action:#303bd9;--hover:#242ebc;--focus:#303bd9;font:16px/1.55 system-ui,sans-serif}
@media(prefers-color-scheme:dark){:root{--bg:#131523;--card:#1d2033;--line:#343953;--ink:#f4f5ff;--muted:#bdc5da;--action:#404ce2;--hover:#3944d1;--focus:#afb6ff}}
*{box-sizing:border-box}body{margin:0;min-block-size:100svh;display:grid;place-items:center;padding:clamp(1rem,5vw,2.5rem);background:var(--bg);color:var(--ink)}
main{inline-size:min(100%,31rem);padding:clamp(1.5rem,6vw,2.5rem);border:1px solid var(--line);border-radius:1.25rem;background:var(--card);overflow-wrap:anywhere}
.brand{display:flex;align-items:center;gap:.75rem;font-size:1.25rem;font-weight:500;margin-block-end:2rem}.brand svg{flex:none}
h1,p{margin:0}h1{font-size:clamp(1.55rem,5vw,2rem);font-weight:500;line-height:1.2;text-wrap:balance}h1+p{margin-block-start:.75rem}
.action{display:inline-grid;place-items:center;min-block-size:3rem;max-inline-size:100%;margin-block-start:1.5rem;padding:.6rem 1.15rem;border-radius:.65rem;background:var(--action);color:white;text-align:center;text-decoration:none;font-weight:500}
@media(hover:hover){.action:hover{background:var(--hover)}}.action:focus-visible{outline:3px solid var(--focus);outline-offset:4px}
.help{border-block-start:1px solid var(--line);margin-block-start:1.5rem;padding-block-start:1rem;color:var(--muted);font-size:.875rem}`

const copy = {
  ru: {
    return: 'Вернитесь в Angel', denied: 'Вход не завершён', invalid: 'Не удалось продолжить вход',
    status: 'В браузере больше ничего делать не нужно. Статус входа появится в Angel.',
    retry: 'Вернитесь туда, где начали вход, и попробуйте войти снова.',
    check: 'Проверьте статус в Angel. Если вход не выполнен, начните его заново.',
    action: 'Открыть Angel', close: 'Эту страницу можно закрыть.',
    desktopLink: 'Если приложение не открылось, переключитесь в Angel вручную.',
    desktop: 'Переключитесь в приложение Angel, в котором вы начали вход.',
    web: 'Вернитесь к вкладке или окну Angel, где вы начали вход.',
    manual: 'Вернитесь туда, где вы начали вход.',
  },
  en: {
    return: 'Return to Angel', denied: 'Sign-in not completed', invalid: 'Could not continue sign-in',
    status: 'There is nothing else to do in this browser page. Check your sign-in status in Angel.',
    retry: 'Return to where you started sign-in and try again.',
    check: 'Check your status in Angel. If you are not signed in, start again.',
    action: 'Open Angel', close: 'You can close this page.',
    desktopLink: 'If the app did not open, switch back to Angel manually.',
    desktop: 'Switch back to the Angel app where you started sign-in.',
    web: 'Return to the Angel tab or window where you started sign-in.',
    manual: 'Return to where you started sign-in.',
  },
} as const

function hash(text: string): string { return `'sha256-${createHash('sha256').update(text).digest('base64')}'` }

/** Render one localized, non-authoritative response with a fixed opt-in desktop link.
 * @param outcome - Callback disposition, not the account's authentication result.
 * @param presentation - Locale and return instructions captured when sign-in starts.
 * @returns The complete UTF-8 document and its response headers.
 */
export function renderCallbackPage(outcome: 'return' | 'denied' | 'invalid', presentation: LoginPresentation): { html: string; headers: Record<string, string> } {
  const t = copy[presentation.locale]
  const link = presentation.target === 'desktop-link' && outcome !== 'invalid'
  const help = link ? t.desktopLink : presentation.target === 'desktop-link' ? t.desktop : t[presentation.target]
  const message = outcome === 'return' ? t.status : outcome === 'denied' ? t.retry : t.check
  return {
    headers: {
      'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': `default-src 'none'; style-src ${hash(style)}; script-src ${hash(scrub)}; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
    },
    html: `<!doctype html>
<html lang="${presentation.locale}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${t[outcome]} — Angel</title><style>${style}</style><script>${scrub}</script></head>
<body><main><div class="brand">${mark}<span>Angel</span></div><h1>${t[outcome]}</h1><p>${message}</p>${link ? `<a class="action" href="angel://open">${t.action}</a>` : ''}<p class="help">${help} ${t.close}</p></main></body></html>`,
  }
}

import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import test from 'node:test'
import { renderCallbackPage } from '../src/callback-page.ts'

test('the desktop page provides the fixed return link and works without script', () => {
  const { html, headers } = renderCallbackPage('return', { locale: 'ru', target: 'desktop-link' })
  assert.match(html, /<html lang="ru">/)
  assert.match(html, /<h1>Вернитесь в Angel<\/h1>/)
  assert.match(html, /href="angel:\/\/open">Открыть Angel<\/a>/)
  assert.match(html, /переключитесь в Angel вручную/)
  assert.equal(headers['Cache-Control'], 'no-store')
  assert.equal(headers['Referrer-Policy'], 'no-referrer')
  assert.equal(headers['Content-Type'], 'text/html; charset=utf-8')
  for (const [tag, directive] of [['style', 'style-src'], ['script', 'script-src']]) {
    const body = html.match(new RegExp(`<${tag}>(.*?)</${tag}>`, 's'))?.[1]
    assert.ok(body)
    assert.ok(headers['Content-Security-Policy']!.includes(`${directive} 'sha256-${createHash('sha256').update(body).digest('base64')}'`))
  }
  assert.doesNotMatch(html, /(?:src|href)="https?:/)
})

test('manual, Web and invalid callbacks do not offer an app link', () => {
  for (const target of ['manual', 'web', 'desktop'] as const) {
    const { html } = renderCallbackPage('return', { locale: 'en', target })
    assert.match(html, /Return to Angel/)
    assert.doesNotMatch(html, /angel:\/\//)
  }
  const options = { locale: 'en', target: 'desktop-link' } as const
  assert.match(renderCallbackPage('denied', options).html, /Sign-in not completed/)
  assert.doesNotMatch(renderCallbackPage('invalid', options).html, /angel:\/\//)
})

/** LiteLLM discovery adoption survives real Loader settings persistence and page reload. */
import { createServer } from 'node:http'
import type { Server } from 'node:http'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { chromium } from 'playwright'
import type { Browser, Page } from 'playwright'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { launchWebScaffold, watchConsole } from './scaffold.ts'
import type { WebScaffold } from './scaffold.ts'
import { openSettings } from './support.ts'

let scaffold: WebScaffold
let browser: Browser
let page: Page
let server: Server
const paths: string[] = []
let endpoint: string

beforeAll(async () => {
  server = createServer((request, response) => {
    paths.push(request.url ?? '')
    response.setHeader('content-type', 'application/json')
    response.end(JSON.stringify(request.url === '/v1/models'
      ? { data: [{ id: 'vision-reasoner' }] }
      : { data: [{ model_name: 'vision-reasoner', model_info: {
        supports_vision: true, supports_reasoning: true, reasoning_effort_levels: ['low', 'high'],
      } }, { model_name: 'hidden', model_info: { supports_vision: true } }] }))
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  if (address === null || typeof address === 'string') throw new Error('Missing test listener')
  endpoint = `http://127.0.0.1:${address.port}/v1`
  scaffold = await launchWebScaffold({})
  await scaffold.ctx.settings.mutate('locale', [{ op: 'set', path: ['preference'], value: 'en' }])
  browser = await chromium.launch()
  page = await browser.newPage({ locale: 'en-US', viewport: { width: 1680, height: 1000 } })
  await page.goto(scaffold.authenticatedUrl)
  await page.waitForSelector('[class*="frame"]', { timeout: 30_000 })
}, 120_000)

afterAll(async () => {
  await browser?.close()
  await scaffold?.close()
  if (server !== undefined) await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()))
})

it('adopts authorized capabilities, persists them, and reloads the same runtime configuration', async () => {
  const console = watchConsole(page)
  await openSettings(page, 'en')
  const dialog = page.getByRole('dialog', { name: 'Settings', exact: true })
  await dialog.getByRole('button', { name: 'Models', exact: true }).click()
  await dialog.getByRole('button', { name: 'Add model provider', exact: true }).click()
  await dialog.getByRole('tab', { name: 'Custom model API', exact: true }).click()
  const custom = dialog.getByRole('tabpanel', { name: 'Custom model API', exact: true })
  await custom.getByLabel('Provider ID', { exact: true }).fill('litellm-fixture')
  await custom.getByLabel('Display name', { exact: true }).fill('LiteLLM Fixture')
  await custom.getByLabel('Base URL', { exact: true }).fill(endpoint)
  await custom.getByRole('checkbox', { name: /LiteLLM:/ }).check()
  await custom.getByRole('button', { name: 'Fetch available models', exact: true }).click()
  const picker = page.getByRole('dialog', { name: 'Choose models', exact: true })
  await picker.getByText('vision-reasoner', { exact: true }).waitFor()
  expect(await picker.getByText('hidden', { exact: true }).count()).toBe(0)
  await picker.getByRole('checkbox').check()
  await picker.getByRole('button', { name: 'Update list', exact: true }).click()
  await custom.getByRole('button', { name: 'Create provider', exact: true }).click()
  await dialog.getByText('LiteLLM Fixture', { exact: true }).first().waitFor()
  await expect(scaffold.ctx.llm.resolveModelInfo('litellm-fixture', 'vision-reasoner')).resolves.toMatchObject({
    inputModalities: ['text', 'image'], reasoning: { efforts: [{ id: 'low' }, { id: 'high' }] },
  })
  const stored = await readFile(join(scaffold.harnessHome, 'profiles', 'scaffold', 'cordis.patch.yml'), 'utf8')
  expect(stored).toContain('reasoningEfforts:')
  expect(stored).toContain('high: high')
  expect(stored).not.toContain('hidden')
  await page.reload()
  await openSettings(page, 'en')
  await dialog.getByRole('button', { name: 'Models', exact: true }).click()
  await dialog.getByRole('button', { name: 'Edit LiteLLM Fixture (litellm-fixture)', exact: true }).click()
  await dialog.getByText('Customized settings', { exact: true }).click()
  await dialog.getByRole('button', { name: 'Model options 1', exact: true }).click()
  expect(await dialog.getByRole('group', { name: 'Input types 1', exact: true }).getByRole('checkbox', { name: 'Image', exact: true }).isChecked()).toBe(true)
  expect(await dialog.getByLabel('high API value', { exact: true }).inputValue()).toBe('high')
  expect(paths).toEqual(['/v1/models', '/v1/model/info'])
  expect(console.pageErrors).toEqual([])
}, 90_000)

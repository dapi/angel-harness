// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { AccountPanel } from '../src/client/account-panel.tsx'
import { ru } from '../src/client/locales.ts'
import type { AccountView } from '../src/types.ts'

afterEach(() => { cleanup(); vi.restoreAllMocks() })

function fixture(changes: Partial<AccountView>) {
  const view: AccountView = {
    state: 'choose-organization', generation: 2, models: [], failed: false, warning: 'prototype-soft-budget',
    ...changes,
  }
  const choose = vi.fn(), change = vi.fn()
  const props = {
    useAccount: () => ({ view, failed: false, revokeIncomplete: false }),
    t: (key: keyof typeof ru) => ru[key],
    choose, change,
  } as unknown as Parameters<typeof AccountPanel>[0]
  render(<AccountPanel {...props} />)
  return { choose, change }
}

it('lists both organizations before inference, disambiguates names and disables a paused subscription', async () => {
  const { choose } = fixture({ organizations: [
    { organization_id: 'angel-org-' + 'a'.repeat(32), membership_id: 'a', availability: 'ready', name: 'Север' },
    { organization_id: 'angel-org-' + 'b'.repeat(32), membership_id: 'b', availability: 'subscription_inactive', name: 'Север' },
  ] })
  expect(screen.getByRole('heading', { name: ru.choose })).toBeDefined()
  expect(screen.getByRole('button', { name: /bbbbbbbb.*приостановлена/ }).hasAttribute('disabled')).toBe(true)
  expect(choose).not.toHaveBeenCalled()
  await act(async () => fireEvent.click(screen.getByRole('button', { name: /Север.*aaaaaaaa/ })))
  expect(choose).toHaveBeenCalledExactlyOnceWith('a')
})

it('shows the active payer and requires confirmation before changing it', async () => {
  const { change } = fixture({ state: 'ready', organization: 'Маяк', models: ['shared'] })
  expect(screen.getByText('Маяк')).toBeDefined()
  vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValueOnce(true)
  const button = screen.getByRole('button', { name: ru.change })
  fireEvent.click(button)
  expect(change).not.toHaveBeenCalled()
  await act(async () => fireEvent.click(button))
  expect(change).toHaveBeenCalledOnce()
})

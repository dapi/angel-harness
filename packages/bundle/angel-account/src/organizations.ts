import { createHash, randomUUID } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import type { GenerateOptions } from '@deepseek-ai/dsh-llm'
import type { OrganizationChoice } from './types.ts'

const id = z.string().regex(/^angel-org-[a-f0-9]{32}$/)
const choices = z.object({
  organizations: z.array(z.object({
    name: z.string().trim().min(1).max(100),
    organization_id: id,
    membership_id: z.uuid(),
    availability: z.enum(['ready', 'subscription_inactive', 'provisioning', 'unavailable']),
  })).max(1000),
})
const session = z.object({ organization_id: id, context_id: z.uuid() })

/** Host-only selection, persisted in the existing protected grant store. */
export interface OrganizationSelection { id: string; contextId: string }

/** Bind all selection requests to a single trusted origin and authorization lease. */
export class OrganizationClient {
  constructor(
    private readonly origin: string,
    private readonly request: typeof fetch,
    private readonly authorization: string,
    private readonly signal: AbortSignal,
  ) {}

  private async call(path: string, method: string, context?: string, membership?: string) {
    const response = await this.request(this.origin + '/api/v1/' + path, {
      method, redirect: 'error',
      headers: {
        authorization: this.authorization,
        ...(context ? { 'x-angel-context': context } : {}),
        ...(membership ? { 'content-type': 'application/json', 'idempotency-key': randomUUID() } : {}),
      },
      ...(membership ? { body: JSON.stringify({ membership_id: membership }) } : {}),
      signal: AbortSignal.any([this.signal, AbortSignal.timeout(10000)]),
    })
    this.signal.throwIfAborted()
    return response
  }

  /** Return the current employee assignments, including paused companies. */
  async list(): Promise<OrganizationChoice[]> {
    const response = await this.call('organizations', 'GET')
    if (!response.ok) throw new Error('Organization list unavailable')
    const rows = choices.parse(await response.json()).organizations
    if (new Set(rows.map(row => row.membership_id)).size !== rows.length ||
        new Set(rows.map(row => row.organization_id)).size !== rows.length) throw new Error('Duplicate organization')
    return rows
  }

  /** Confirm the original context before reusing a persisted choice. */
  async valid(selection: OrganizationSelection): Promise<boolean> {
    const response = await this.call('me', 'GET', selection.contextId)
    if (response.status === 403 || response.status === 409) return false
    if (!response.ok) throw new Error('Organization verification unavailable')
    return z.object({ organization_id: id }).parse(await response.json()).organization_id === selection.id
  }

  /** Open a new immutable context for the selected membership. */
  async open(choice: OrganizationChoice): Promise<OrganizationSelection> {
    const response = await this.call('organization-sessions', 'POST', undefined, choice.membership_id)
    if (response.status !== 201) throw new Error('Organization unavailable')
    const opened = session.parse(await response.json())
    if (opened.organization_id !== choice.organization_id) throw new Error('Organization mismatch')
    return { id: opened.organization_id, contextId: opened.context_id }
  }

  /** Close only this context. A missing context is already unusable. */
  async close(selection: OrganizationSelection): Promise<void> {
    const response = await this.call('organization-sessions/current', 'DELETE', selection.contextId)
    if (!response.ok && response.status !== 403) throw new Error('Organization sign-out unavailable')
  }
}

const hash = (value: string) => createHash('sha256').update(value).digest('hex')

/** A chat keeps its original account and company across restarts, including when the same model exists elsewhere. */
export async function checkChatOrganization(
  directory: string, account: string, organization: string,
  options: Pick<GenerateOptions, 'sessionId'> & { messages: readonly Pick<GenerateOptions['messages'][number], 'role'>[] },
): Promise<void> {
  const history = options.messages.some(message => message.role === 'assistant' || message.role === 'tool')
  if (!options.sessionId) {
    if (history) throw new Error('Angel session identity required for conversation history')
    return
  }
  const root = join(directory, 'organizations')
  const path = join(root, hash(options.sessionId))
  const expected = hash(JSON.stringify([account, organization]))
  await mkdir(root, { recursive: true, mode: 0o700 })
  if (!history) {
    try {
      await writeFile(path, expected, { flag: 'wx', mode: 0o600 })
      return
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
    }
  }
  if (await readFile(path, 'utf8').catch(() => '') !== expected)
    throw new Error('This conversation belongs to a different or unverified Angel organization. Start a new chat.')
}

const THINKING_LEVELS = ['minimal', 'low', 'medium', 'high', 'xhigh', 'max'] as const
type ThinkingLevel = typeof THINKING_LEVELS[number] | 'off'
type InputModality = 'text' | 'image'

function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined
}

function positiveInteger(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 && value <= 2_147_483_647
    ? value : fallback
}

function thinkingEfforts(capabilities: Record<string, unknown>): false | Partial<Record<ThinkingLevel, string>> | undefined {
  if (capabilities['supports_reasoning'] === false) return false
  const levels = capabilities['reasoning_effort_levels']
  if (capabilities['supports_reasoning'] !== true || !Array.isArray(levels)) return undefined
  const result: Partial<Record<ThinkingLevel, string>> = {}
  for (const level of THINKING_LEVELS) if (levels.includes(level)) result[level] = level
  if (!Object.keys(result).length) return undefined
  if (levels.includes('none')) result.off = 'none'
  return result
}

interface CatalogModel {
  id: string
  contextWindow: number
  maxTokens: number
  input?: InputModality[]
  reasoningEfforts?: false | Partial<Record<ThinkingLevel, string>>
}

/**
 * Validate the model catalog and retain capabilities supported by the adapter.
 * @param body - Decoded catalog response.
 * @param defaults - Limits used when the server omits model capabilities.
 * @returns Validated model descriptions.
 */
export function parseAngelModelCatalog(body: unknown, defaults: { contextWindow: number; maxOutputTokens: number }): CatalogModel[] {
  const rows = record(body)?.['data']
  if (!Array.isArray(rows) || rows.length > 100) throw new Error('Angel catalog invalid')
  const seen = new Set<string>()
  return rows.map((value) => {
    const row = record(value)
    const id = row?.['id']
    if (typeof id !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/.test(id) || seen.has(id)) {
      throw new Error('Angel catalog invalid')
    }
    seen.add(id)
    const capabilities = record(row?.['capabilities']) ?? {}
    const modalities = capabilities['input_modalities']
    const input: InputModality[] | undefined = Array.isArray(modalities) && modalities.includes('text')
      ? ['text', ...modalities.includes('image') ? ['image' as const] : []]
      : undefined
    const efforts = thinkingEfforts(capabilities)
    return {
      id,
      contextWindow: positiveInteger(capabilities['context_window'], defaults.contextWindow),
      maxTokens: positiveInteger(capabilities['max_output_tokens'], defaults.maxOutputTokens),
      ...(input === undefined ? {} : { input }),
      ...(efforts === undefined ? {} : { reasoningEfforts: efforts }),
    }
  })
}

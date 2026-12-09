/** Allowlisted LiteLLM capability metadata for models visible to the caller. */
import type { LlmDiscoveredModel } from '@deepseek-ai/dsh-llm'

const LEVELS = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'] as const

type Facts = Record<string, unknown>

function record(value: unknown): Facts | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Facts : undefined
}

/**
 * Project confirmed capabilities, intersecting duplicate deployments.
 * @param models - the caller's authorized model listing.
 * @param body - untrusted LiteLLM model-info response.
 * @returns listed models with allowlisted capability fields only.
 */
export function enrichLiteLlmModels(models: readonly LlmDiscoveredModel[], body: unknown): LlmDiscoveredModel[] {
  const rows = record(body)?.['data']
  if (!Array.isArray(rows)) return [...models]
  const groups = new Map<string, Facts[]>()
  for (const raw of rows) {
    const row = record(raw)
    const name = row?.['model_name']
    if (typeof name !== 'string') continue
    const facts = record(row?.['model_info']) ?? {}
    groups.set(name, [...groups.get(name) ?? [], facts])
  }
  return models.map((model) => {
    const facts = groups.get(model.id)
    if (facts === undefined || facts.length === 0) return model
    const vision = facts.every(f => f['supports_vision'] === true)
      ? true
      : facts.every(f => typeof f['supports_vision'] === 'boolean') ? false : undefined
    const reasoning = facts.every(f => f['supports_reasoning'] === true)
      ? true
      : facts.every(f => f['supports_reasoning'] === false) ? false : undefined
    const efforts: Partial<Record<typeof LEVELS[number], string | null>> = {}
    // Only explicit complete lists establish a level contract. Per-level flags
    // and a supported parameter name do not establish missing default levels.
    if (reasoning === true && facts.every(f => Array.isArray(f['reasoning_effort_levels']))) {
      for (const level of LEVELS) {
        const wire = level === 'off' ? 'none' : level
        if (facts.every((f) => {
          const levels = f['reasoning_effort_levels']
          return Array.isArray(levels) && levels.includes(wire)
        })) efforts[level] = wire
      }
    }
    const hasThinking = Object.keys(efforts).some(level => level !== 'off')
    return {
      ...model,
      ...vision === undefined ? {} : { inputModalities: vision ? ['text', 'image'] : ['text'] },
      ...reasoning === undefined ? {} : { supportsReasoning: reasoning },
      ...reasoning === false ? { reasoningEfforts: false } : hasThinking ? { reasoningEfforts: efforts } : {},
    }
  })
}

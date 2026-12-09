import { describe, expect, it } from 'vitest'
import { enrichLiteLlmModels } from '../src/litellm-discovery.ts'

const listing = [{ id: 'alias' }]
const info = (...facts: Record<string, unknown>[]) => ({ data: facts.map(model_info => ({ model_name: 'alias', model_info })) })

describe('LiteLLM metadata projection', () => {
  it('imports confirmed vision and explicit reasoning levels without raw deployment data', () => {
    expect(enrichLiteLlmModels(listing, info({ supports_vision: true, supports_reasoning: true, reasoning_effort_levels: ['none', 'low', 'high'], api_key: 'synthetic' }))).toEqual([
      { id: 'alias', inputModalities: ['text', 'image'], supportsReasoning: true, reasoningEfforts: { off: 'none', low: 'low', high: 'high' } },
    ])
  })
  it('does not invent levels from boolean flags', () => {
    expect(enrichLiteLlmModels(listing, info({ supports_reasoning: true, supports_xhigh_reasoning_effort: true, reasoning_effort_levels: null }))).toEqual([{ id: 'alias', supportsReasoning: true }])
  })
  it('retains false and unknown distinctly', () => {
    expect(enrichLiteLlmModels(listing, info({ supports_vision: false, supports_reasoning: false }))).toEqual([{ id: 'alias', inputModalities: ['text'], supportsReasoning: false, reasoningEfforts: false }])
    expect(enrichLiteLlmModels(listing, info({ supports_vision: null, supports_reasoning: 'true' }))).toEqual(listing)
  })
  it('intersects duplicate deployments and never adds invisible aliases', () => {
    const body = info({ supports_vision: true, supports_reasoning: true, reasoning_effort_levels: ['low', 'high'] }, { supports_vision: false, supports_reasoning: true, reasoning_effort_levels: ['high'] })
    body.data.push({ model_name: 'hidden', model_info: {} })
    expect(enrichLiteLlmModels(listing, body)).toEqual([{ id: 'alias', inputModalities: ['text'], supportsReasoning: true, reasoningEfforts: { high: 'high' } }])
  })
  it('does not claim vision if a duplicate has missing metadata', () => {
    expect(enrichLiteLlmModels(listing, info({ supports_vision: true }, {}))).toEqual(listing)
  })
  it('ignores malformed bodies, missing aliases, unknown levels and off-only maps', () => {
    for (const body of [null, {}, { data: 'wrong' }, { data: [null, 3, []] }]) expect(enrichLiteLlmModels(listing, body)).toEqual(listing)
    expect(enrichLiteLlmModels(listing, info({ supports_reasoning: true, reasoning_effort_levels: ['none', 'invented'] }))).toEqual([{ id: 'alias', supportsReasoning: true }])
  })
})

import test from 'node:test'
import assert from 'node:assert/strict'
import { parseAngelModelCatalog } from '../src/model-catalog.ts'

const fallback = { contextWindow: 1000, maxOutputTokens: 100 }

test('legacy catalogs load with safe defaults', () => {
  assert.deepEqual(parseAngelModelCatalog({ data: [{ id: 'basic' }] }, fallback),
    [{ id: 'basic', contextWindow: 1000, maxTokens: 100 }])
})

test('uses confirmed image and reasoning facts without exposing unsupported audio', () => {
  const [model] = parseAngelModelCatalog({ data: [{ id: 'advanced', capabilities: {
    input_modalities: ['text', 'image', 'audio'], context_window: 4000, max_output_tokens: 200,
    supports_reasoning: true, reasoning_effort_levels: ['none', 'low', 'high', 'unrecognized'],
  } }] }, fallback)
  assert.deepEqual(model, { id: 'advanced', contextWindow: 4000, maxTokens: 200,
    input: ['text', 'image'], reasoningEfforts: { off: 'none', low: 'low', high: 'high' } })
})

test('unknown reasoning levels and duplicate aliases cannot become selectable capabilities', () => {
  const [model] = parseAngelModelCatalog({ data: [{ id: 'basic', capabilities: {
    supports_reasoning: true, reasoning_effort_levels: ['none'], max_output_tokens: -1,
  } }] }, fallback)
  assert.equal(model?.reasoningEfforts, undefined)
  assert.equal(model?.maxTokens, fallback.maxOutputTokens)
  assert.throws(() => parseAngelModelCatalog({ data: [{ id: 'basic' }, { id: 'basic' }] }, fallback))
})

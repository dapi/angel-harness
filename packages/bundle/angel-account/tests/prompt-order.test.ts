import test from 'node:test'
import assert from 'node:assert/strict'
import type { GenerateOptions } from '@deepseek-ai/dsh-llm'
import { angelPromptMessages } from '../src/prompt-order.ts'

type Item = GenerateOptions['messages'][number]
function item(kind: string, role = 'user'): Item {
  return { role, source: { kind }, content: [] } as unknown as Item
}

void test('Angel keeps the initial prefix stable on replay without rewriting the session or later turns', () => {
  const system = item('system-prompt', 'system')
  const user = item('user')
  const runtime = item('runtime-context')
  const skills = item('skill-catalog')
  const time = item('time-context')
  const first = [system, user, runtime, skills, time]
  const expected = [system, runtime, skills, user, time]
  Object.freeze(first)
  assert.deepEqual(angelPromptMessages(first), expected)
  const tail = [item('model', 'assistant'), item('user'), item('runtime-context'), item('time-context')]
  assert.deepEqual(angelPromptMessages([...first, ...tail]), [...expected, ...tail])
  assert.deepEqual(angelPromptMessages([user, skills]), [skills, user])
  assert.deepEqual(angelPromptMessages([system, user, runtime]), [system, runtime, user])
  assert.deepEqual(angelPromptMessages(expected), expected)
})

void test('Angel respects input, tool and context boundaries', () => {
  const user = item('user')
  const runtime = item('runtime-context')
  const anonymous: Item = { role: 'user', content: [{ type: 'text', text: 'skill-catalog' }] }
  for (const messages of [[], [anonymous, runtime], [user, anonymous, runtime], [user, item('time-context'), runtime],
    [user, item('tool', 'tool'), runtime], [user, user, runtime], [item('model', 'assistant'), user, runtime]]) {
    assert.equal(angelPromptMessages(messages), messages)
  }
})

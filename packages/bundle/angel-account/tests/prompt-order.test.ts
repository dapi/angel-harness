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
  const expected = [system, skills, runtime, user, time]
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

function clockMessage(local: string, kind = 'time-context'): Item {
  const text = `Time sampled while preparing turn 1, step 1: ${local}+05:45[Asia/Kathmandu]\nElapsed since the preceding model-visible message: 7s.`
  return { ...item(kind), content: [{ type: 'text', text }] }
}

void test('Angel shares ten-minute readings across sessions and replays without changing the recorded time', () => {
  const first = clockMessage('2026-12-28T23:59:59')
  const user = item('user')
  const runtime = item('runtime-context')
  const later = clockMessage('2026-12-29T00:09:59')
  const input = [user, runtime, first, later]
  const snapshot = structuredClone(input)
  const expected = [runtime, user, clockMessage('2026-12-28T23:50:00'), clockMessage('2026-12-29T00:00:00')]
  const replay = angelPromptMessages(input)
  assert.deepEqual(replay, expected)
  assert.deepEqual(angelPromptMessages(input), expected)
  assert.deepEqual(input, snapshot)
  assert.equal(angelPromptMessages(replay), replay)
  assert.deepEqual(angelPromptMessages([clockMessage('2026-12-29T00:00:01')]), [expected[3]])
  const boundary = [clockMessage('2026-12-29T00:10:00')]
  assert.equal(angelPromptMessages(boundary), boundary)
  assert.deepEqual(angelPromptMessages([clockMessage('2026-12-29T00:19:59')]), boundary)
})

void test('Angel leaves ordinary text, unknown formats and other context intact', () => {
  const input = [clockMessage('2026-12-28T23:59:59', 'user'), clockMessage('2026-12-28T23:59:59', 'runtime-context'),
    clockMessage('not-a-clock'), clockMessage('2026-12-28T25:59:59'), item('time-context')]
  for (const message of input) {
    const single = [message]
    assert.equal(angelPromptMessages(single), single)
  }
})

void test('Angel shares the full runtime prefix across Desktop ports without changing recorded URLs', () => {
  const system = item('system-prompt', 'system')
  const user = item('user')
  const skills = item('skill-catalog')
  const moreSkills = item('skill-catalog')
  for (const port of [4567, 4568]) {
    const text = `Current DeepSeek Harness Web GUI URL: "http://127.0.0.1:${port}".`
    const runtime: Item = { ...item('runtime-context'), content: [{ type: 'text', text }] }
    const original = [system, user, runtime, skills, moreSkills]
    const snapshot = structuredClone(original)
    const ordered = angelPromptMessages(original)
    const stable = { ...runtime, content: [{ type: 'text', text: 'Current DeepSeek Harness Web GUI URL: read $DSH_WEB_URL in the managed shell.' }] }
    assert.deepEqual(ordered, [system, skills, moreSkills, stable, user])
    assert.deepEqual(original, snapshot)
    assert.equal(angelPromptMessages(ordered), ordered)
  }
})

void test('Angel resolves only generated loopback lines, including replayed runtime updates', () => {
  const local = 'Current DeepSeek Harness Web GUI URL: "http://127.0.0.1:54321".'
  const publicUrl = 'Current DeepSeek Harness Web GUI URL: "https://example.com:54321".'
  const runtime = (text: string, kind = 'runtime-context'): Item => ({
    ...item(kind), content: [{ type: 'text', text }],
  })
  const original = [runtime(local, 'user'), item('model', 'assistant'), runtime(publicUrl),
    runtime('See ' + local), runtime(`before\n${local}\nafter`)]
  const snapshot = structuredClone(original)
  const replay = angelPromptMessages(original)
  assert.deepEqual(replay.slice(0, 4), original.slice(0, 4))
  assert.deepEqual(replay[4], runtime('before\nCurrent DeepSeek Harness Web GUI URL: read $DSH_WEB_URL in the managed shell.\nafter'))
  assert.deepEqual(original, snapshot)
  assert.equal(angelPromptMessages(replay), replay)
})

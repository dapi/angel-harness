/** Prepare Angel provider input independently of the durable session log. */
import type { GenerateOptions } from '@deepseek-ai/dsh-llm'

/**
 * Reuse the opening catalog, resolve local GUI ports on demand and round Angel clock readings on every replay.
 * @param messages - Session history or a one-shot request.
 * @returns Provider input with the original session timestamps and messages left intact.
 */
export function angelPromptMessages(messages: GenerateOptions['messages']): GenerateOptions['messages'] {
  const ordered = orderOpeningContext(messages)
  let result: GenerateOptions['messages'][number][] | undefined
  for (const [index, message] of ordered.entries()) {
    const kind: string | undefined = message.source?.kind
    if (message.role !== 'user' || (kind !== 'time-context' && kind !== 'runtime-context')) continue
    const [reading] = message.content
    if (reading?.type !== 'text') continue
    const text = kind === 'runtime-context'
      ? reading.text.replace(localGuiLine, 'Current DeepSeek Harness Web GUI URL: read $DSH_WEB_URL in the managed shell.')
      : reading.text.replace(clockReading, '$<prefix>0:00')
    if (text === reading.text) continue
    result ??= [...ordered]
    result[index] = { ...message, content: [{ ...reading, text }, ...message.content.slice(1)] }
  }
  return result ?? ordered
}

// Match only the generated loopback origin. Public URLs and user-provided links stay literal.
const localGuiLine = /^Current DeepSeek Harness Web GUI URL: "http:\/\/127\.0\.0\.1:[1-9]\d{0,4}"\.$/mu

// Work on local calendar digits so fractional UTC offsets and DST folds stay intact.
const clockReading =
  /^(?<prefix>Time sampled while preparing turn \d+, step \d+: \d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5])\d:[0-5]\d(?=[+-]\d{2}:\d{2}\[)/u

function orderOpeningContext(messages: GenerateOptions['messages']): GenerateOptions['messages'] {
  let first = 0
  while (messages[first]?.role === 'system') first++
  const question = messages[first]
  if (question?.role !== 'user' || question.source?.kind !== 'user') return messages

  const skills: GenerateOptions['messages'][number][] = []
  const runtime: GenerateOptions['messages'][number][] = []
  let end = first + 1
  for (; end < messages.length; end++) {
    const message = messages[end]
    if (message?.role !== 'user') break
    const kind: string | undefined = message.source?.kind
    if (kind === 'skill-catalog') skills.push(message)
    else if (kind === 'runtime-context') runtime.push(message)
    else break
  }
  if (end === first + 1) return messages
  return [...messages.slice(0, first), ...skills, ...runtime, question, ...messages.slice(end)]
}

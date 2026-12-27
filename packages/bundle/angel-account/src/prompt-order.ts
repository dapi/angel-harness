/** Order Angel provider input independently of the durable session log. */
import type { GenerateOptions } from '@deepseek-ai/dsh-llm'

/**
 * Keep the first Angel request's stable context together on every replay.
 * @param messages - Session history or a one-shot request.
 * @returns History with adjacent runtime and skill context before the opening question, preserving later turns.
 */
export function angelPromptMessages(messages: GenerateOptions['messages']): GenerateOptions['messages'] {
  let first = 0
  while (messages[first]?.role === 'system') first++
  const question = messages[first]
  if (question?.role !== 'user' || question.source?.kind !== 'user') return messages

  let end = first + 1
  while (end < messages.length) {
    const message = messages[end]
    if (message?.role !== 'user' || !['runtime-context', 'skill-catalog'].includes(message.source?.kind ?? '')) break
    end++
  }
  if (end === first + 1) return messages
  return [...messages.slice(0, first), ...messages.slice(first + 1, end), question, ...messages.slice(end)]
}

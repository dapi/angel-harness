/** Recognize the Gateway envelope without exposing arbitrary upstream error text. */
export function isBudgetFailure(code: unknown, message: string): boolean {
  if (code !== 'QUOTA' || !message.startsWith('402: ')) return false
  try {
    const error = JSON.parse(message.slice(5))
    return error?.type === 'budget_exceeded' && error.code === 'insufficient_quota'
  } catch {
    return false
  }
}

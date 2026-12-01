// The platform operator is whoever the deployment names in PLATFORM_OPERATOR_EMAILS (comma separated).
// Nothing set means nobody is an operator: the operator screens stay closed, never open.

export function parseOperatorEmails(value: string | undefined): string[] {
  return String(value ?? '')
    .split(',')
    .map(entry => entry.trim().toLowerCase())
    .filter(entry => entry.includes('@'))
}

export function isPlatformOperator(email: string | undefined | null, configured: string | undefined = process.env.PLATFORM_OPERATOR_EMAILS): boolean {
  const normalized = String(email ?? '').trim().toLowerCase()
  if (!normalized) return false
  return parseOperatorEmails(configured).includes(normalized)
}

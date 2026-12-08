/**
 * Parse a workflow's `settings` column into its failure-handling config.
 * Malformed or absent settings mean "no error workflow configured".
 */
export function parseFailureSettings(settings: unknown): { errorWorkflowId?: string; notifySlackDisabled?: boolean; notifyEmailDisabled?: boolean; emailTo: string[] } {
  const none = { emailTo: [] as string[] }
  if (!settings || typeof settings !== 'object' || Array.isArray(settings)) return none
  const onFailure = (settings as Record<string, unknown>).onFailure
  if (!onFailure || typeof onFailure !== 'object' || Array.isArray(onFailure)) return none
  const record = onFailure as Record<string, unknown>
  const errorWorkflowId = typeof record.errorWorkflowId === 'string' && record.errorWorkflowId.trim()
    ? record.errorWorkflowId.trim()
    : undefined
  const notifySlackDisabled = record.notifySlack === false
  const emailTo = Array.isArray(record.emailTo)
    ? [...new Set(record.emailTo.filter((value): value is string => typeof value === 'string').map(value => value.trim().toLowerCase()).filter(Boolean))].slice(0, 5)
    : []
  return { errorWorkflowId, notifySlackDisabled, notifyEmailDisabled: record.notifyEmail === false, emailTo }
}

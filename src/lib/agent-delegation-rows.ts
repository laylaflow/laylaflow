/** Display helpers for the delegation history on the agent memory page. Pure, so they can be unit tested. */

export interface DelegationEntryView {
  childRunId: string
  parentRunId: string
  rootRunId: string
  depth: number
  toolNames: string[]
  status: 'running' | 'completed' | 'failed' | 'refused'
  errorCode: string | null
  totalTokens: number | null
  toolCalls: number | null
  startedAt: string
  finishedAt: string | null
  startedByMe: boolean
  trace?: unknown
}

export const delegationStatusLabel = (status: DelegationEntryView['status']): string =>
  status === 'completed' ? 'Completed' : status === 'running' ? 'Running' : status === 'refused' ? 'Refused (limit reached)' : 'Failed'

export function delegationDuration(entry: Pick<DelegationEntryView, 'startedAt' | 'finishedAt'>): string {
  if (!entry.finishedAt) return 'In progress'
  const ms = Date.parse(entry.finishedAt) - Date.parse(entry.startedAt)
  if (!Number.isFinite(ms) || ms < 0) return 'Unknown'
  return ms < 1000 ? 'Under 1s' : ms < 60_000 ? `${Math.round(ms / 1000)}s` : `${Math.round(ms / 60_000)}m`
}

export const delegationSummary = (entries: DelegationEntryView[]): string => {
  if (entries.length === 0) return 'No delegated runs yet.'
  const failed = entries.filter(e => e.status === 'failed' || e.status === 'refused').length
  const tokens = entries.reduce((sum, e) => sum + (e.totalTokens ?? 0), 0)
  return `${entries.length} recent delegated run${entries.length === 1 ? '' : 's'} · ${failed} failed or refused · ${tokens.toLocaleString()} tokens`
}

/** The rows a person may bulk-approve: pending and manageable by them. The server still decides each one. */
export const bulkApprovable = <T extends { status: string; scope: unknown }>(rows: T[], canManage: (row: T) => boolean): T[] =>
  rows.filter(row => row.status === 'pending' && canManage(row))

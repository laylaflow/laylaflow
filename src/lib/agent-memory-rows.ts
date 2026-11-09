/** Display helpers for the agent memory page. Pure, so they can be unit tested. */

export interface MemoryRow {
  id: string
  scope: { kind: 'org' } | { kind: 'project'; projectId: string } | { kind: 'user'; userId: string }
  kind: 'fact' | 'preference' | 'procedure'
  content: string | null
  source: 'user' | 'agent' | 'import'
  status: 'pending' | 'active' | 'superseded' | 'deleted'
  createdAt: string
  expiresAt: string | null
  supersedesId: string | null
}

export const isExpired = (row: Pick<MemoryRow, 'expiresAt'>, now: Date) => row.expiresAt !== null && Date.parse(row.expiresAt) <= now.getTime()

export interface GroupedMemory { pending: MemoryRow[]; active: MemoryRow[]; history: MemoryRow[] }

/** Pending (waiting for a person), active (what a run can use), and history (superseded, deleted or expired). Newest first. */
export function groupMemories(rows: MemoryRow[], now: Date): GroupedMemory {
  const newest = (a: MemoryRow, b: MemoryRow) => Date.parse(b.createdAt) - Date.parse(a.createdAt) || a.id.localeCompare(b.id)
  const out: GroupedMemory = { pending: [], active: [], history: [] }
  for (const row of rows) {
    if (row.status === 'pending' && !isExpired(row, now)) out.pending.push(row)
    else if (row.status === 'active' && !isExpired(row, now)) out.active.push(row)
    else out.history.push(row)
  }
  out.pending.sort(newest); out.active.sort(newest); out.history.sort(newest)
  return out
}

export const scopeLabel = (scope: MemoryRow['scope'], currentUserId?: string, projectNames?: Record<string, string>): string =>
  scope.kind === 'org' ? 'Organization' : scope.kind === 'project' ? `Project ${projectNames?.[scope.projectId] ?? scope.projectId}` : scope.userId === currentUserId ? 'Only me' : 'Private'

export const sourceLabel = (source: MemoryRow['source']): string =>
  source === 'user' ? 'Written by a person' : source === 'agent' ? 'Suggested by an AI agent' : 'Imported'

export function statusLabel(row: MemoryRow, now: Date): string {
  if (row.status === 'deleted') return 'Deleted (text erased)'
  if (row.status === 'superseded') return 'Replaced by a correction'
  if (isExpired(row, now)) return 'Expired'
  return row.status === 'pending' ? 'Waiting for approval' : 'Active'
}

export function expiryLabel(row: Pick<MemoryRow, 'expiresAt'>, now: Date): string {
  if (!row.expiresAt) return 'Kept until deleted'
  const days = Math.ceil((Date.parse(row.expiresAt) - now.getTime()) / 86_400_000)
  if (days <= 0) return 'Expired'
  return days === 1 ? 'Expires in 1 day' : `Expires in ${days} days`
}

/** Whether to SHOW manage buttons. The server decides; this only avoids offering actions that will be refused. */
export function canManageRow(row: Pick<MemoryRow, 'scope'>, user: { id?: string; role?: string } | null | undefined): boolean {
  if (!user) return false
  if (row.scope.kind === 'org') return user.role === 'owner' || user.role === 'admin'
  if (row.scope.kind === 'user') return row.scope.userId === user.id
  return true
}

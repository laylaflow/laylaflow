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
  sourceRunId?: string | null
  /** Present for agent suggestions from a run the viewer started. */
  origin?: { runId: string; startedAt: string; status: string; provider: string; model: string } | null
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

/** How many private notes this person has that "Delete all my notes" would erase (their own, not yet deleted). */
export function ownPrivateNoteCount(rows: Array<Pick<MemoryRow, 'scope' | 'status'>>, userId: string | null | undefined): number {
  if (!userId) return 0
  return rows.filter(row => row.scope.kind === 'user' && row.scope.userId === userId && row.status !== 'deleted').length
}

/** One plain line saying where an agent suggestion came from, so a person can judge it before approving. */
export function originLabel(row: Pick<MemoryRow, 'source' | 'sourceRunId' | 'origin'>): string | null {
  if (row.source !== 'agent') return null
  const short = row.sourceRunId ? ` (run ${row.sourceRunId.slice(0, 8)})` : ''
  if (!row.origin) return row.sourceRunId ? `Suggested during an agent run you can no longer look up${short}` : 'Suggested by an agent run'
  const when = Number.isFinite(Date.parse(row.origin.startedAt)) ? ` on ${new Date(row.origin.startedAt).toLocaleDateString()}` : ''
  const model = row.origin.model ? ` using ${row.origin.model}` : ''
  const outcome = row.origin.status === 'failed' ? ', which then failed' : row.origin.status === 'running' ? ', still running' : ''
  return `Suggested during your agent run${when}${model}${outcome}${short}`
}

/**
 * A downloadable copy of what this person may read: every note with its scope,
 * type, source, status, dates and (for earlier versions) which note it replaced.
 * Deleted or expired notes appear as records without text, because their text is
 * erased on the server. Expired notes whose text has not been swept yet are
 * exported without text too, so the file never shows what a run could no longer use.
 */
export function buildMemoryExport(rows: MemoryRow[], now: Date) {
  const notes = [...rows]
    .sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt) || a.id.localeCompare(b.id))
    .map(row => ({
      id: row.id,
      scope: row.scope,
      kind: row.kind,
      source: row.source,
      status: isExpired(row, now) && row.status !== 'deleted' ? 'expired' : row.status,
      text: row.status === 'deleted' || isExpired(row, now) ? null : row.content,
      createdAt: row.createdAt,
      expiresAt: row.expiresAt,
      replaces: row.supersedesId,
    }))
  return {
    filename: `agent-memory-${now.toISOString().slice(0, 10)}.json`,
    json: JSON.stringify({ exportedAt: now.toISOString(), notes }, null, 2),
  }
}

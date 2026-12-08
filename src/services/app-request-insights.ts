// Groups "Request this app" rows so the platform team sees demand, not a raw list.

export type AppRequestStatus = 'open' | 'built' | 'declined'

export interface AppRequestRow {
  id: string
  org_id: string
  query: string
  note: string
  status: AppRequestStatus
  created_at: string
}

export interface AppRequestGroup {
  key: string
  name: string
  requests: number
  organizations: number
  status: AppRequestStatus
  latestAt: string
  notes: string[]
}

export const APP_REQUEST_STATUSES: readonly AppRequestStatus[] = ['open', 'built', 'declined']

export function appRequestKey(query: string): string {
  return query.replace(/\s+/g, ' ').trim().toLowerCase()
}

/** Open if anyone is still asking; otherwise the status of the newest request. Sorted by demand, then recency. */
export function groupAppRequests(rows: readonly AppRequestRow[], maxNotes = 3): AppRequestGroup[] {
  const groups = new Map<string, { name: string; nameAt: string; rows: AppRequestRow[] }>()
  for (const row of rows) {
    const key = appRequestKey(row.query)
    if (!key) continue
    const group = groups.get(key)
    if (!group) groups.set(key, { name: row.query.replace(/\s+/g, ' ').trim(), nameAt: row.created_at, rows: [row] })
    else {
      group.rows.push(row)
      if (row.created_at > group.nameAt) { group.name = row.query.replace(/\s+/g, ' ').trim(); group.nameAt = row.created_at }
    }
  }
  const result: AppRequestGroup[] = []
  for (const [key, group] of groups) {
    const newestFirst = [...group.rows].sort((a, b) => (a.created_at < b.created_at ? 1 : a.created_at > b.created_at ? -1 : 0))
    const status: AppRequestStatus = newestFirst.some(row => row.status === 'open') ? 'open' : newestFirst[0].status
    const notes: string[] = []
    for (const row of newestFirst) {
      const note = row.note.trim()
      if (note && !notes.includes(note)) notes.push(note)
      if (notes.length >= maxNotes) break
    }
    result.push({ key, name: group.name, requests: group.rows.length, organizations: new Set(group.rows.map(row => row.org_id)).size, status, latestAt: newestFirst[0].created_at, notes })
  }
  return result.sort((a, b) => b.requests - a.requests || (a.latestAt < b.latestAt ? 1 : -1))
}

/** Escape a name for a case-insensitive exact match with ILIKE. */
export function escapeIlike(value: string): string {
  return value.replace(/[\\%_]/g, match => `\\${match}`)
}

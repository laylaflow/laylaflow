/**
 * Incident and maintenance notices for the public status page.
 *
 * The notices live in content/incidents.json so they are edited on GitHub and every change is in git history.
 * Entries that do not pass validation are skipped rather than breaking the page, so a typo in the file can
 * never take /status down.
 */

import raw from '../../content/incidents.json'

export const INCIDENT_STATUSES = ['investigating', 'identified', 'monitoring', 'resolved', 'scheduled', 'in_progress', 'completed'] as const
export type IncidentStatus = (typeof INCIDENT_STATUSES)[number]

export const INCIDENT_IMPACTS = ['minor', 'major', 'maintenance'] as const
export type IncidentImpact = (typeof INCIDENT_IMPACTS)[number]

export interface IncidentUpdate {
  /** ISO 8601 time of this update. */
  at: string
  status: IncidentStatus
  message: string
}

export interface Incident {
  id: string
  title: string
  impact: IncidentImpact
  /** Newest information first or last: the page sorts by time. */
  updates: IncidentUpdate[]
}

const RESOLVED: IncidentStatus[] = ['resolved', 'completed']

const isTime = (value: unknown): value is string => typeof value === 'string' && Number.isFinite(Date.parse(value))
const isText = (value: unknown, max: number): value is string => typeof value === 'string' && value.trim().length > 0 && value.length <= max

/** Returns the notices that are well formed, with updates in time order. Anything malformed is dropped. */
export function parseIncidents(input: unknown): Incident[] {
  const list = (input as { incidents?: unknown } | null)?.incidents
  if (!Array.isArray(list)) return []
  const seen = new Set<string>()
  const out: Incident[] = []
  for (const item of list) {
    const row = item as Partial<Incident> | null
    if (!row || typeof row !== 'object') continue
    if (!isText(row.id, 80) || seen.has(row.id) || !isText(row.title, 200)) continue
    if (!INCIDENT_IMPACTS.includes(row.impact as IncidentImpact)) continue
    if (!Array.isArray(row.updates) || row.updates.length === 0) continue
    const updates = row.updates.filter(
      (u): u is IncidentUpdate => !!u && isTime(u.at) && INCIDENT_STATUSES.includes(u.status) && isText(u.message, 2000),
    )
    if (updates.length !== row.updates.length) continue
    updates.sort((a, b) => Date.parse(a.at) - Date.parse(b.at))
    seen.add(row.id)
    out.push({ id: row.id, title: row.title.trim(), impact: row.impact as IncidentImpact, updates })
  }
  return out
}

export const latestUpdate = (incident: Incident): IncidentUpdate => incident.updates[incident.updates.length - 1]
export const isIncidentResolved = (incident: Incident): boolean => RESOLVED.includes(latestUpdate(incident).status)

export interface IncidentGroups {
  /** Unresolved incidents, and maintenance that has started or is within the notice window. Newest first. */
  active: Incident[]
  /** Maintenance announced for later. Soonest first. */
  upcoming: Incident[]
  /** Resolved within the history window. Newest first. */
  past: Incident[]
}

export const HISTORY_DAYS = 90

export function groupIncidents(incidents: Incident[], now: Date = new Date()): IncidentGroups {
  const cutoff = now.getTime() - HISTORY_DAYS * 86_400_000
  const active: Incident[] = []
  const upcoming: Incident[] = []
  const past: Incident[] = []
  for (const incident of incidents) {
    const last = latestUpdate(incident)
    if (isIncidentResolved(incident)) {
      if (Date.parse(last.at) >= cutoff) past.push(incident)
    } else if (last.status === 'scheduled' && Date.parse(last.at) > now.getTime()) {
      upcoming.push(incident)
    } else {
      active.push(incident)
    }
  }
  const byLatest = (a: Incident, b: Incident) => Date.parse(latestUpdate(b).at) - Date.parse(latestUpdate(a).at)
  active.sort(byLatest)
  past.sort(byLatest)
  upcoming.sort((a, b) => Date.parse(latestUpdate(a).at) - Date.parse(latestUpdate(b).at))
  return { active, upcoming, past }
}

export function loadIncidents(now: Date = new Date()): IncidentGroups {
  return groupIncidents(parseIncidents(raw), now)
}

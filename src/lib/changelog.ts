/**
 * Public changelog entries.
 *
 * The entries live in content/changelog.json so they are edited on GitHub and every change is in git history.
 * Entries that do not pass validation are skipped rather than breaking the page, so a typo in the file can
 * never take /changelog down.
 */

import raw from '../../content/changelog.json'

export const CHANGELOG_CATEGORIES = ['new', 'improved', 'fixed', 'security'] as const
export type ChangelogCategory = (typeof CHANGELOG_CATEGORIES)[number]

export interface ChangelogEntry {
  id: string
  /** Calendar day, YYYY-MM-DD. */
  date: string
  title: string
  category: ChangelogCategory
  summary: string
}

const isText = (value: unknown, max: number): value is string => typeof value === 'string' && value.trim().length > 0 && value.length <= max
const DAY = /^\d{4}-\d{2}-\d{2}$/
const isDay = (value: unknown): value is string => {
  if (typeof value !== 'string' || !DAY.test(value)) return false
  const parsed = new Date(`${value}T00:00:00Z`)
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value
}

/** Returns the well formed entries, newest first (entries on the same day keep their file order). */
export function parseChangelog(input: unknown): ChangelogEntry[] {
  const list = (input as { entries?: unknown } | null)?.entries
  if (!Array.isArray(list)) return []
  const seen = new Set<string>()
  const out: ChangelogEntry[] = []
  for (const item of list) {
    const row = item as Partial<ChangelogEntry> | null
    if (!row || typeof row !== 'object') continue
    if (!isText(row.id, 80) || seen.has(row.id)) continue
    if (!isDay(row.date) || !isText(row.title, 200) || !isText(row.summary, 2000)) continue
    if (!CHANGELOG_CATEGORIES.includes(row.category as ChangelogCategory)) continue
    seen.add(row.id)
    out.push({ id: row.id, date: row.date, title: row.title.trim(), category: row.category as ChangelogCategory, summary: row.summary.trim() })
  }
  return out
    .map((entry, index) => ({ entry, index }))
    .sort((a, b) => (a.entry.date < b.entry.date ? 1 : a.entry.date > b.entry.date ? -1 : a.index - b.index))
    .map(x => x.entry)
}

export const loadChangelog = (): ChangelogEntry[] => parseChangelog(raw)

/** Same-day entries only appear once the day has started in UTC, so a future dated entry stays hidden until its day. */
export function visibleChangelog(entries: ChangelogEntry[], now: Date = new Date()): ChangelogEntry[] {
  const today = now.toISOString().slice(0, 10)
  return entries.filter(e => e.date <= today)
}

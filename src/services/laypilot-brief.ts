import { supabaseAdmin, TABLES } from '@/lib/db'
import { realJarvisDeps, type JarvisDeps } from '@/services/jarvis-assistant'

/**
 * The "needs attention" brief LayPilot shows when it opens.
 *
 * It is plain counting over data the person can already see: failed runs, approvals waiting, connections that stopped
 * working. No model is called, so it costs no tokens, sends nothing to a provider and cannot make anything up. Each item
 * carries what is needed to ask LayPilot about it with one click; the words are written in the person's language by
 * the app, not here.
 */

export const BRIEF_WINDOW_HOURS = 24
export const BRIEF_MAX_WORKFLOW_ITEMS = 5
/** A workflow that failed this many times in the window is flagged as a repeat problem. */
export const REPEAT_FAILURE_THRESHOLD = 3
const RUN_SAMPLE = 200
const APPROVAL_SAMPLE = 100

export type BriefSeverity = 'high' | 'medium'

export type BriefItem =
  | { kind: 'workflow_failures'; severity: BriefSeverity; workflowId: string; workflowName: string; count: number }
  | { kind: 'approvals_waiting'; severity: BriefSeverity; count: number; oldestHours: number }
  | { kind: 'credentials_invalid'; severity: BriefSeverity; count: number }

export interface AttentionBrief { generatedAt: string; windowHours: number; items: BriefItem[]; truncated: boolean }

export interface BriefDeps {
  recentRuns: JarvisDeps['recentRuns']
  pendingApprovals: JarvisDeps['pendingApprovals']
  /** How many connections in the organization are marked as not working. */
  invalidCredentialCount(orgId: string): Promise<number>
}

export const realBriefDeps: BriefDeps = {
  recentRuns: (orgId, opts) => realJarvisDeps.recentRuns(orgId, opts),
  pendingApprovals: (orgId, limit) => realJarvisDeps.pendingApprovals(orgId, limit),
  async invalidCredentialCount(orgId) {
    const { data: projects, error: projectError } = await supabaseAdmin.from(TABLES.projects).select('id').eq('org_id', orgId)
    if (projectError) throw new Error('project lookup failed')
    const ids = (projects ?? []).map(p => String((p as { id: unknown }).id))
    if (ids.length === 0) return 0
    const { count, error } = await supabaseAdmin.from(TABLES.credentials).select('id', { count: 'exact', head: true }).in('project_id', ids).eq('is_valid', false)
    if (error) throw new Error('credential lookup failed')
    return count ?? 0
  },
}

/** One line of plain text, so a workflow name can never carry formatting or instructions into a question. */
export function oneLine(text: string, max = 80): string {
  return text.replace(/[\u0000-\u001F\u007F\u2028\u2029]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max)
}

export async function buildAttentionBrief(orgId: string, deps: BriefDeps = realBriefDeps, now: () => number = Date.now): Promise<AttentionBrief> {
  const nowMs = now()
  const sinceIso = new Date(nowMs - BRIEF_WINDOW_HOURS * 3_600_000).toISOString()
  // Each source fails on its own: a problem reading approvals must not hide failed runs.
  const [runs, approvals, credentials] = await Promise.all([
    deps.recentRuns(orgId, { sinceIso, status: 'failed', limit: RUN_SAMPLE }).catch(() => null),
    deps.pendingApprovals(orgId, APPROVAL_SAMPLE).catch(() => null),
    deps.invalidCredentialCount(orgId).catch(() => null),
  ])
  if (runs === null && approvals === null && credentials === null) throw new Error('brief unavailable')

  const items: BriefItem[] = []
  let truncated = false

  if (runs) {
    const byWorkflow = new Map<string, { name: string; count: number }>()
    for (const run of runs) {
      const entry = byWorkflow.get(run.workflowId) ?? { name: run.workflowName, count: 0 }
      entry.count += 1
      byWorkflow.set(run.workflowId, entry)
    }
    const ranked = [...byWorkflow.entries()].sort((a, b) => b[1].count - a[1].count || a[1].name.localeCompare(b[1].name))
    for (const [workflowId, entry] of ranked.slice(0, BRIEF_MAX_WORKFLOW_ITEMS)) {
      items.push({ kind: 'workflow_failures', severity: entry.count >= REPEAT_FAILURE_THRESHOLD ? 'high' : 'medium', workflowId, workflowName: oneLine(entry.name), count: entry.count })
    }
    if (ranked.length > BRIEF_MAX_WORKFLOW_ITEMS || runs.length >= RUN_SAMPLE) truncated = true
  }

  if (approvals && approvals.length > 0) {
    const oldest = Math.min(...approvals.map(a => Date.parse(a.createdAt)).filter(Number.isFinite))
    const oldestHours = Number.isFinite(oldest) ? Math.max(0, Math.floor((nowMs - oldest) / 3_600_000)) : 0
    items.push({ kind: 'approvals_waiting', severity: oldestHours >= 24 ? 'high' : 'medium', count: approvals.length, oldestHours })
    if (approvals.length >= APPROVAL_SAMPLE) truncated = true
  }

  if (credentials && credentials > 0) items.push({ kind: 'credentials_invalid', severity: 'medium', count: credentials })

  const rank = (item: BriefItem) => (item.severity === 'high' ? 0 : 1)
  items.sort((a, b) => rank(a) - rank(b))
  return { generatedAt: new Date(nowMs).toISOString(), windowHours: BRIEF_WINDOW_HOURS, items, truncated }
}

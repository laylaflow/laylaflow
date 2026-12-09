// ===== Virtual Office — record and read how an AI Employee's work was received (server) =====
//
// Recording never decides whether a review or a click works: a failure is logged and the person's action stands.

import logger from '@/lib/logger'
import { supabaseAdmin } from '@/lib/db'
import {
  assess, cleanReason, kindForDecision, scoreFacts, weeklyScores,
  type Concern, type FeedbackFact, type FeedbackKind, type Health, type Score, type StepFact, type WeekScore,
} from './agent-outcome-rules'

export class AgentOutcomeError extends Error {
  constructor(readonly code: 'not_found' | 'invalid', message: string) { super(message); this.name = 'AgentOutcomeError' }
}

const DUPLICATE = '23505'

/** A reviewer decided on a run: every agent step that produced work in it gets the signal. Best effort. */
export async function recordRunDecision(input: { orgId: string; userId: string; runId: string; decision: 'approve' | 'edit_approve' | 'reject'; awaitingSecondApproval: boolean; reason?: unknown }): Promise<number> {
  const kind = kindForDecision(input.decision, input.awaitingSecondApproval)
  if (!kind) return 0
  try {
    const { data: steps, error } = await supabaseAdmin.from('office_run_steps')
      .select('id, agent_id').eq('org_id', input.orgId).eq('run_id', input.runId).eq('node_type', 'agent').eq('status', 'COMPLETED').not('agent_id', 'is', null)
    if (error) throw error
    let saved = 0
    for (const step of (steps ?? []) as { id: string; agent_id: string }[]) {
      const { error: insertError } = await supabaseAdmin.from('office_agent_feedback').insert({
        org_id: input.orgId, agent_id: step.agent_id, run_id: input.runId, step_id: step.id, kind, reason: cleanReason(input.reason), created_by: input.userId,
      })
      if (!insertError) saved += 1
      else if (insertError.code !== DUPLICATE) logger.warn({ error: insertError, runId: input.runId }, 'Could not record an agent outcome')
    }
    return saved
  } catch (error) {
    logger.warn({ error, runId: input.runId }, 'Could not record agent outcomes for a decision')
    return 0
  }
}

/** A person's thumbs up or down on one agent step. Choosing the other thumb replaces the first; the same thumb twice counts once. */
export async function recordThumb(input: { orgId: string; userId: string; stepId: string; up: boolean; reason?: unknown }): Promise<void> {
  const { data: step } = await supabaseAdmin.from('office_run_steps')
    .select('id, run_id, agent_id, status').eq('org_id', input.orgId).eq('id', input.stepId).eq('node_type', 'agent').maybeSingle()
  const row = step as { id: string; run_id: string; agent_id: string | null; status: string } | null
  if (!row || !row.agent_id) throw new AgentOutcomeError('not_found', 'That result was not found.')
  if (row.status !== 'COMPLETED') throw new AgentOutcomeError('invalid', 'Only a finished result can be rated.')
  const kind: FeedbackKind = input.up ? 'thumb_up' : 'thumb_down'
  const other: FeedbackKind = input.up ? 'thumb_down' : 'thumb_up'
  await supabaseAdmin.from('office_agent_feedback').delete().eq('step_id', row.id).eq('kind', other).eq('created_by', input.userId)
  const { error } = await supabaseAdmin.from('office_agent_feedback').insert({
    org_id: input.orgId, agent_id: row.agent_id, run_id: row.run_id, step_id: row.id, kind, reason: cleanReason(input.reason), created_by: input.userId,
  })
  if (error && error.code !== DUPLICATE) throw new Error('Could not save the rating')
}

export interface Scorecard {
  windowDays: number
  score: Score
  weeks: WeekScore[]
  health: Health
  concerns: Concern[]
  paused: { at: string; reason: string | null } | null
  /** The person's own thumb on each step, so the buttons show their choice. */
  myThumbs: Record<string, 'up' | 'down'>
}

export async function loadScorecard(orgId: string, agentId: string, userId: string, windowDays = 30, now: Date = new Date()): Promise<Scorecard> {
  if (!/^[A-Za-z0-9_-]{1,100}$/.test(agentId)) throw new AgentOutcomeError('not_found', 'That AI Employee no longer exists.')
  const days = Math.max(7, Math.min(90, Math.floor(windowDays)))
  const since = new Date(now.getTime() - Math.max(days, 28) * 86_400_000).toISOString()
  const { data: agent } = await supabaseAdmin.from('virtual_office_agents').select('id').eq('org_id', orgId).eq('id', agentId).maybeSingle()
  if (!agent) throw new AgentOutcomeError('not_found', 'That AI Employee no longer exists.')

  const { data: stepRows, error } = await supabaseAdmin.from('office_run_steps')
    .select('id, status, started_at').eq('org_id', orgId).eq('node_type', 'agent').eq('agent_id', agentId).gte('started_at', since).limit(5000)
  if (error) throw new Error('Failed to read the agent steps')
  const steps: StepFact[] = ((stepRows ?? []) as { id: string; status: string; started_at: string }[]).map(r => ({ id: r.id, status: r.status, startedAt: r.started_at }))
  const { data: fbRows, error: fbError } = await supabaseAdmin.from('office_agent_feedback')
    .select('step_id, kind, created_at, created_by').eq('org_id', orgId).eq('agent_id', agentId).gte('created_at', since).limit(10000)
  if (fbError) throw new Error('Failed to read the agent feedback')
  const raw = (fbRows ?? []) as { step_id: string; kind: FeedbackKind; created_at: string; created_by: string | null }[]
  const feedback: FeedbackFact[] = raw.map(r => ({ stepId: r.step_id, kind: r.kind, createdAt: r.created_at }))
  const myThumbs: Record<string, 'up' | 'down'> = {}
  for (const r of raw) if (r.created_by === userId && (r.kind === 'thumb_up' || r.kind === 'thumb_down')) myThumbs[r.step_id] = r.kind === 'thumb_up' ? 'up' : 'down'

  const cutoff = now.getTime() - days * 86_400_000
  const windowSteps = steps.filter(s => Date.parse(s.startedAt) >= cutoff)
  const score = scoreFacts(windowSteps, feedback)
  const { health, concerns } = assess(score, days)
  const { data: limits } = await supabaseAdmin.from('office_agent_limits').select('paused_at, paused_reason').eq('org_id', orgId).eq('agent_id', agentId).maybeSingle()
  const lim = limits as { paused_at: string | null; paused_reason: string | null } | null
  return { windowDays: days, score, weeks: weeklyScores(steps, feedback, now), health, concerns, paused: lim?.paused_at ? { at: lim.paused_at, reason: lim.paused_reason } : null, myThumbs }
}

/** Pause or resume an AI Employee. A paused agent's desk steps stop with a clear message. */
export async function setAgentPaused(orgId: string, userId: string, agentId: string, paused: boolean, reason?: unknown): Promise<void> {
  const { data: agent } = await supabaseAdmin.from('virtual_office_agents').select('id').eq('org_id', orgId).eq('id', agentId).maybeSingle()
  if (!agent) throw new AgentOutcomeError('not_found', 'That AI Employee no longer exists.')
  const patch = paused
    ? { paused_at: new Date().toISOString(), paused_by: userId, paused_reason: cleanReason(reason) || null }
    : { paused_at: null, paused_by: null, paused_reason: null }
  const { data: updated } = await supabaseAdmin.from('office_agent_limits').update(patch).eq('org_id', orgId).eq('agent_id', agentId).select('agent_id')
  if (updated && updated.length > 0) return
  // No limits row yet: create one with no budget and no fallback, so nothing else changes.
  const { error } = await supabaseAdmin.from('office_agent_limits').insert({ org_id: orgId, agent_id: agentId, monthly_budget_microusd: null, fallback_model: null, ...patch })
  if (error) throw new Error('Could not change the agent')
}

/** Is this agent paused? Throws if it cannot be read, so the caller chooses what an unreadable state means. */
export async function readAgentPause(orgId: string, agentId: string): Promise<{ reason: string | null } | null> {
  const { data, error } = await supabaseAdmin.from('office_agent_limits').select('paused_at, paused_reason').eq('org_id', orgId).eq('agent_id', agentId).maybeSingle()
  if (error) throw new Error(`Agent pause could not be read: ${error.message}`)
  const row = data as { paused_at: string | null; paused_reason: string | null } | null
  return row?.paused_at ? { reason: row.paused_reason } : null
}

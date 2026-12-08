import { z } from 'zod'
import { getOrgProjectIds, type AuthContext } from '@/lib/api-handler'
import { supabaseAdmin } from '@/lib/db'
import type { MemoryActor } from './agent-memory'

/** Request shapes for the memory routes. The API only ever creates memory as a person ('user'); agent proposals are server-side only. */
export const CreateMemoryBodySchema = z.object({
  scope: z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('org') }).strict(),
    z.object({ kind: z.literal('project'), projectId: z.string().trim().min(1).max(120) }).strict(),
    // The user is always the caller; the API never accepts another user's id.
    z.object({ kind: z.literal('user') }).strict(),
  ]),
  content: z.string().max(5000),
  kind: z.enum(['fact', 'preference', 'procedure']).default('fact'),
  retentionDays: z.number().int().min(1).max(3650).nullable().optional(),
}).strict()

export const UpdateMemoryBodySchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('approve') }).strict(),
  z.object({ action: z.literal('correct'), content: z.string().max(5000), retentionDays: z.number().int().min(1).max(3650).nullable().optional() }).strict(),
])

export interface SuggestionOrigin { runId: string; startedAt: string; status: string; provider: string; model: string }

/**
 * Which agent run produced a suggestion. Only runs the caller started are described
 * (run audit rows are metadata only: no prompts or results), so one person's run
 * details are never shown to another.
 */
export async function loadSuggestionOrigins(orgId: string, userId: string, runIds: string[]): Promise<Map<string, SuggestionOrigin>> {
  const out = new Map<string, SuggestionOrigin>()
  const ids = [...new Set(runIds)].slice(0, 200)
  if (ids.length === 0) return out
  const { data, error } = await supabaseAdmin.from('agent_runs').select('id,org_id,user_id,status,provider,model,started_at').eq('org_id', orgId).in('id', ids)
  if (error) return out // origin is a convenience: the page still works without it
  const wanted = new Set(ids)
  for (const row of (data ?? []) as Array<Record<string, unknown>>) {
    if (row.org_id !== orgId || row.user_id !== userId || !wanted.has(String(row.id))) continue
    out.set(String(row.id), { runId: String(row.id), startedAt: String(row.started_at ?? ''), status: String(row.status ?? ''), provider: String(row.provider ?? ''), model: String(row.model ?? '') })
  }
  return out
}

/** The actor comes from the verified session and the server's own project list, never from the request. */
export async function actorFromContext(ctx: AuthContext): Promise<MemoryActor> {
  const role = ctx.role === 'owner' || ctx.role === 'admin' ? ctx.role : 'member'
  return { orgId: ctx.orgId, userId: ctx.userId, role, accessibleProjectIds: await getOrgProjectIds(ctx.orgId) }
}

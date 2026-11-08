import { z } from 'zod'
import { getOrgProjectIds, type AuthContext } from '@/lib/api-handler'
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

/** The actor comes from the verified session and the server's own project list, never from the request. */
export async function actorFromContext(ctx: AuthContext): Promise<MemoryActor> {
  const role = ctx.role === 'owner' || ctx.role === 'admin' ? ctx.role : 'member'
  return { orgId: ctx.orgId, userId: ctx.userId, role, accessibleProjectIds: await getOrgProjectIds(ctx.orgId) }
}

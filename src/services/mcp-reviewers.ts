import { supabaseAdmin, TABLES } from '@/lib/db'

/**
 * Reviewer rule for MCP tool call requests: whoever queued a request (a person, or the person who
 * ran the agent that proposed it) cannot approve it themselves, unless they are the only active
 * owner or admin. Then the approval is allowed and recorded as self-approved. Rejecting is always
 * allowed. Migration 0068 enforces the same rule in the database; this gives a clear message first.
 */
export type ReviewerVerdict = { allowed: true; selfApproved: boolean } | { allowed: false; message: string }

export const OTHER_REVIEWER_REQUIRED_MESSAGE = 'You queued this request, so another owner or admin must approve it. You can still reject it.'

export function decideReviewerRule(input: { requestedBy: string | null; reviewerId: string; otherReviewerExists: boolean }): ReviewerVerdict {
  if (!input.requestedBy || input.requestedBy !== input.reviewerId) return { allowed: true, selfApproved: false }
  if (input.otherReviewerExists) return { allowed: false, message: OTHER_REVIEWER_REQUIRED_MESSAGE }
  return { allowed: true, selfApproved: true }
}

/** True when another ACTIVE owner or admin of the organization exists besides `userId`. Throws on database errors (fail closed). */
export async function otherReviewerExists(orgId: string, userId: string): Promise<boolean> {
  const { count, error } = await supabaseAdmin.from(TABLES.organization_members)
    .select('id', { count: 'exact', head: true })
    .eq('org_id', orgId).eq('status', 'active').in('role', ['owner', 'admin']).not('user_id', 'is', null).neq('user_id', userId)
  if (error) throw new Error('Failed to check reviewers')
  return (count ?? 0) > 0
}

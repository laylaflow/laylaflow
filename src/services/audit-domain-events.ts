import logger from '@/lib/logger'
import { getClientIp } from '@/lib/client-ip'
import { writeAuditLog } from '@/services/audit-log'
import type { AuthContext } from '@/lib/api-handler'
import type { NextRequest } from 'next/server'

/**
 * Structured domain audit events — slice B2 of the "Collaboration correctness
 * & audit trail" work package.
 *
 * The generic API wrapper (api-handler.ts) writes a coarse
 * `resourceType: 'api_route'` row (`"POST /api/v1/..."`) for every successful
 * non-GET request. That answers "which endpoint was hit" but not "what
 * happened": collaboration and service-token mutations carry their meaning in
 * the request body, so they emit the structured events below instead —
 * queryable through the B1 reader's action / resource-type / resource-id
 * filters.
 *
 * Exactly one audit row per mutation: the routes listed in
 * isDomainAuditedRoute emit their structured row, and the wrapper suppresses
 * its coarse row for those same paths. Failure semantics follow platform
 * convention (an audit-write failure never fails the request — the wrapper
 * behaves the same way for coarse rows).
 */

export const AUDIT_ACTIONS = {
  MEMBER_INVITED: 'member.invited',
  MEMBER_ROLE_CHANGED: 'member.role_changed',
  MEMBER_REMOVED: 'member.removed',
  MEMBER_SUSPENDED: 'member.suspended',
  MEMBER_REACTIVATED: 'member.reactivated',
  INVITE_RESENT: 'invite.resent',
  INVITE_REVOKED: 'invite.revoked',
  API_TOKEN_CREATED: 'api_token.created',
  API_TOKEN_REVOKED: 'api_token.revoked',
  APPROVAL_DECIDED: 'approval.decided',
  AGENT_SKILL_CREATED: 'agent_skill.created',
  AGENT_SKILL_UPDATED: 'agent_skill.updated',
  AGENT_SKILL_DELETED: 'agent_skill.deleted',
  STRIPE_WEBHOOK_RECONCILIATION_CHECKED: 'stripe_webhook.reconciliation_checked',
  STRIPE_WEBHOOK_RECONCILIATION_MISSING: 'stripe_webhook.reconciliation_missing',
  STRIPE_WEBHOOK_RECONCILIATION_IMPORTED: 'stripe_webhook.reconciliation_imported',
  STRIPE_WEBHOOK_RECONCILIATION_RESTORED: 'stripe_webhook.reconciliation_restored',
  EXECUTION_RETRY_QUEUED: 'execution.retry_queued',
  EXECUTION_RETRY_BLOCKED: 'execution.retry_blocked',
  SHOPIFY_WEBHOOK_RECONCILIATION_CHECKED: 'shopify_webhook.reconciliation_checked',
  SHOPIFY_WEBHOOK_RECONCILIATION_MISSING: 'shopify_webhook.reconciliation_missing',
  SHOPIFY_WEBHOOK_RECONCILIATION_RESTORED: 'shopify_webhook.reconciliation_restored',
  GITHUB_WEBHOOK_RECONCILIATION_CHECKED: 'github_webhook.reconciliation_checked',
  GITHUB_WEBHOOK_RECONCILIATION_MISSING: 'github_webhook.reconciliation_missing',
  GITHUB_WEBHOOK_RECONCILIATION_RESTORED: 'github_webhook.reconciliation_restored',
  TELEGRAM_WEBHOOK_RECONCILIATION_CHECKED: 'telegram_webhook.reconciliation_checked',
  TELEGRAM_WEBHOOK_RECONCILIATION_MISSING: 'telegram_webhook.reconciliation_missing',
  TELEGRAM_WEBHOOK_RECONCILIATION_RESTORED: 'telegram_webhook.reconciliation_restored',
  WEBHOOK_DELIVERY_RECONCILED: 'webhook_delivery.reconciled',
} as const

/** Resource types follow the existing snake_case singular convention. */
export const AUDIT_RESOURCES = {
  MEMBER: 'member',
  INVITATION: 'invitation',
  API_TOKEN: 'api_token',
  APPROVAL: 'approval',
  EXECUTION: 'execution',
  AGENT_SKILL: 'agent_skill',
} as const

/**
 * Routes whose successful non-GET responses carry their own structured audit
 * event, so the wrapper's coarse `api_route` row is suppressed for them.
 * Exact-match paths plus the dynamic `/api/v1/api-tokens/[id]` prefix. Any
 * future route added here MUST emit a structured event on every successful
 * mutation path — tests in 179-audit-domain-events.test.ts pin one audit row
 * per mutation for each of these routes.
 */
const DOMAIN_AUDITED_ROUTES = new Set([
  '/api/v1/organizations/members',
  '/api/v1/organizations/members/invites',
  '/api/v1/organizations/members/status',
  '/api/v1/api-tokens',
  '/api/v1/ai/skills',
])

export function isDomainAuditedRoute(pathname: string): boolean {
  if (DOMAIN_AUDITED_ROUTES.has(pathname)) return true
  // Dynamic segment: /api/v1/api-tokens/[id] (service-token revoke).
  if (pathname.startsWith('/api/v1/api-tokens/')) return true
  if (/^\/api\/v1\/ai\/skills\/[^/]+$/.test(pathname)) return true
  if (/^\/api\/v1\/approvals\/[^/]+$/.test(pathname)) return true
  if (/^\/api\/v1\/webhooks\/[^/]+\/sync$/.test(pathname)) return true
  if (/^\/api\/v1\/webhooks\/[^/]+\/deliveries$/.test(pathname)) return true
  return /^\/api\/v1\/executions\/[^/]+\/retry$/.test(pathname)
}

/**
 * Write a structured domain event. Fire-and-forget from the caller's error
 * perspective: failures are logged (mirroring the wrapper's coarse-row
 * behavior) and never fail the mutation that produced them.
 */
export async function writeDomainAuditEvent(
  req: NextRequest,
  ctx: AuthContext,
  action: string,
  resourceType: string,
  resourceId?: string,
  metadata: Record<string, unknown> = {},
): Promise<void> {
  try {
    const ip = getClientIp(req.headers)
    await writeAuditLog({
      orgId: ctx.orgId,
      userId: ctx.userId,
      action,
      resourceType,
      resourceId,
      metadata,
      ipAddress: ip === 'unknown' ? undefined : ip,
      userAgent: req.headers.get('user-agent') || undefined,
    })
  } catch (error) {
    logger.error(
      { error, userId: ctx.userId, action, resourceType, resourceId },
      'Failed to write domain audit event',
    )
  }
}

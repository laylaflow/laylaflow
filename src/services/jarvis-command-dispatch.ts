import { createHash } from 'node:crypto'
import { supabaseAdmin, TABLES } from '@/lib/db'
import { checkPlanLimit } from '@/lib/plan-limits'
import { IdempotencyConflictError, startExecution } from '@/services/execution-engine'
import { writeAuditLog } from '@/services/audit-log'
import logger from '@/lib/logger'
import {
  routeJarvisCommandToWorkflows,
  type JarvisWorkflowCandidate,
  type JarvisWorkflowMatch,
  readJarvisTriggerConfig,
  inspectJarvisApprovalRequirements,
} from '@/services/jarvis-trigger-router'

export interface AuthenticatedJarvisCommand {
  orgId: string
  userId: string
  command: string
  channel: 'web' | 'whatsapp'
  recipientId?: string
  /** Derived from the authenticated session; never read from the request body. */
  senderId: string
  idempotencyKey: string
}

export type JarvisDispatchResult =
  | { status: 'started'; workflowId: string; executionId: string; intent: string }
  | { status: 'no_match' }
  | { status: 'ambiguous' }

export class JarvisDispatchError extends Error {
  constructor(message: string, readonly code: 'INVALID_INPUT' | 'LOOKUP_FAILED' | 'PLAN_LIMIT' = 'LOOKUP_FAILED') {
    super(message)
    this.name = 'JarvisDispatchError'
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function workflowCandidates(rows: Record<string, unknown>[], orgId: string): JarvisWorkflowCandidate[] {
  const candidates: JarvisWorkflowCandidate[] = []
  for (const row of rows) {
    const definition = row.published_definition
    if (!isRecord(definition) || !Array.isArray(definition.nodes)) continue
    for (const node of definition.nodes) {
      if (!isRecord(node) || node.type !== 'jarvis_trigger' || !isRecord(node.data)) continue
      candidates.push({
        workflowId: String(row.id),
        orgId,
        active: row.is_active === true && Number(row.published_version) > 0,
        config: readJarvisTriggerConfig(node.data),
      })
    }
  }
  return candidates
}

function uniqueBestMatch(matches: JarvisWorkflowMatch[]): JarvisWorkflowMatch | null | 'ambiguous' {
  const byWorkflow = new Map<string, JarvisWorkflowMatch>()
  for (const match of matches) {
    const previous = byWorkflow.get(match.workflowId)
    if (!previous || match.score > previous.score) byWorkflow.set(match.workflowId, match)
  }
  const ranked = [...byWorkflow.values()].sort((a, b) => b.score - a.score)
  if (ranked.length === 0) return null
  if (ranked.length > 1 && Math.abs(ranked[0].score - ranked[1].score) < 0.0001) return 'ambiguous'
  return ranked[0]
}

/**
 * Dispatches a command only after the caller has established the tenant and
 * sender from a trusted authentication boundary. The public web route derives
 * both from the live Supabase membership; provider adapters must verify their
 * provider signature and resolve their own org mapping before calling here.
 */
export async function dispatchJarvisCommand(input: AuthenticatedJarvisCommand): Promise<JarvisDispatchResult> {
  const command = input.command.trim()
  const idempotencyKey = input.idempotencyKey.trim()
  if (!input.orgId || !input.userId ||
      (input.channel === 'web' && input.senderId !== input.userId) ||
      (input.channel === 'whatsapp' && (!/^\+[1-9]\d{7,14}$/.test(input.senderId) || !input.recipientId || !/^\d{5,30}$/.test(input.recipientId))) ||
      !command || command.length > 10_000 ||
      !idempotencyKey || idempotencyKey.length > 200 || /[\r\n]/.test(idempotencyKey)) {
    throw new JarvisDispatchError('A valid authenticated sender, command and idempotency key are required.', 'INVALID_INPUT')
  }

  // Re-check the actor against the tenant at dispatch time for every channel.
  // The web route has already authorized the request, but membership can be
  // revoked between middleware authorization and this durable execution handoff.
  // Provider adapters use the same check after resolving their trusted actor.
  const { data: member, error: memberError } = await supabaseAdmin
    .from(TABLES.organization_members)
    .select('user_id')
    .eq('org_id', input.orgId)
    .eq('user_id', input.userId)
    .eq('status', 'active')
    .maybeSingle()
  if (memberError) {
    logger.error({ orgId: input.orgId, userId: input.userId, channel: input.channel, error: memberError }, 'Jarvis actor membership verification failed')
    throw new JarvisDispatchError('LayPilot could not verify the command owner.')
  }
  if (!member) {
    throw new JarvisDispatchError('The command owner is no longer an active organization member.', 'INVALID_INPUT')
  }

  let plan: Awaited<ReturnType<typeof checkPlanLimit>>
  try {
    plan = await checkPlanLimit(input.orgId)
  } catch (error) {
    logger.error({ orgId: input.orgId, error }, 'Jarvis plan limit lookup failed')
    throw new JarvisDispatchError('LayPilot could not verify the organisation execution allowance.')
  }
  if (!plan.allowed) throw new JarvisDispatchError(plan.reason || 'Your organisation has reached its execution limit.', 'PLAN_LIMIT')

  const { data: projects, error: projectsError } = await supabaseAdmin
    .from(TABLES.projects)
    .select('id')
    .eq('org_id', input.orgId)
  if (projectsError) {
    logger.error({ orgId: input.orgId, error: projectsError }, 'Jarvis project lookup failed')
    throw new JarvisDispatchError('LayPilot could not load this organisation’s workflows.')
  }
  const projectIds = (projects || []).map((project: Record<string, unknown>) => String(project.id)).filter(Boolean)
  if (projectIds.length === 0) return { status: 'no_match' }

  const { data: workflows, error: workflowsError } = await supabaseAdmin
    .from(TABLES.workflows)
    .select('id, project_id, is_active, published_definition, published_version')
    .in('project_id', projectIds)
    .eq('is_active', true)
    .not('published_definition', 'is', null)
    .not('published_version', 'is', null)
    .limit(500)
  if (workflowsError) {
    logger.error({ orgId: input.orgId, error: workflowsError }, 'Jarvis published workflow lookup failed')
    throw new JarvisDispatchError('LayPilot could not load published workflows.')
  }
  if ((workflows || []).length >= 500) {
    throw new JarvisDispatchError('Too many active workflows to route this command safely.')
  }

  const event = {
    orgId: input.orgId,
    command,
    channel: input.channel,
    senderId: input.senderId,
    ...(input.recipientId ? { recipientId: input.recipientId, rawPayload: { recipientId: input.recipientId } } : {}),
  } as const
  const candidates = workflowCandidates((workflows || []) as Record<string, unknown>[], input.orgId)
  const matches = routeJarvisCommandToWorkflows(event, candidates)
  const selected = uniqueBestMatch(matches)
  if (!selected) return { status: 'no_match' }
  if (selected === 'ambiguous') return { status: 'ambiguous' }

  const selectedRow = (workflows || []).find((row: Record<string, unknown>) => String(row.id) === selected.workflowId) as Record<string, unknown> | undefined
  const selectedCandidates = candidates.filter(candidate => candidate.workflowId === selected.workflowId)
  if (!selectedRow || selectedCandidates.length === 0) {
    throw new JarvisDispatchError('LayPilot could not resolve the selected published workflow.')
  }
  const approval = inspectJarvisApprovalRequirements(
    selectedRow.published_definition,
    selectedCandidates.some(candidate => candidate.config.requireApprovalForExternal !== false),
  )
  if (!approval.ok) {
    logger.warn({ orgId: input.orgId, workflowId: selected.workflowId, unguardedNodeIds: approval.unguardedNodeIds }, 'Jarvis refused a workflow with unapproved external writes')
    throw new JarvisDispatchError('This LayPilot workflow has external actions that are not protected by a Human Approval step. Add approval gates before publishing or disable this requirement explicitly.', 'INVALID_INPUT')
  }

  const digest = createHash('sha256')
    .update([input.orgId, input.channel, input.senderId, idempotencyKey, selected.workflowId].join(':'))
    .digest('hex')
  const triggerData = {
    ...selected.output,
    // startExecution strips this marker from every non-Jarvis trigger type.
    // The executor therefore cannot be unlocked by caller-supplied trigger data.
    jarvisIngressVerified: true,
  }

  let executionId: string
  try {
    executionId = await startExecution({
      workflowId: selected.workflowId,
      projectId: String(selectedRow.project_id || ''),
      userId: input.userId,
      triggeredBy: 'jarvis',
      triggerData,
      requireActive: true,
      // Pin the exact published snapshot whose approval graph was inspected
      // above. Re-reading published_definition inside startExecution would
      // create a TOCTOU window: a concurrent publish could replace it with an
      // unreviewed graph between the approval check and execution creation.
      workflowDefinition: selectedRow.published_definition as Parameters<typeof startExecution>[0]['workflowDefinition'],
      workflowVersion: Number(selectedRow.published_version),
      definitionSource: 'published',
      triggerIdempotencyKey: `jarvis:${digest}`,
    })
  } catch (error) {
    if (error instanceof IdempotencyConflictError) throw error
    logger.error({ orgId: input.orgId, workflowId: selected.workflowId, error }, 'Jarvis workflow dispatch failed')
    throw error
  }

  try {
    await writeAuditLog({
      orgId: input.orgId,
      userId: input.userId,
      action: 'jarvis.command_dispatched',
      resourceType: 'workflow',
      resourceId: selected.workflowId,
      metadata: {
        channel: input.channel,
        senderId: input.senderId,
        executionId,
        commandSha256: createHash('sha256').update(command).digest('hex'),
      },
    })
  } catch (error) {
    // The durable execution already exists. Do not tell the caller it failed
    // and encourage a second command merely because the audit sink is down.
    logger.error({ orgId: input.orgId, workflowId: selected.workflowId, executionId, error }, 'Jarvis dispatch audit write failed')
  }

  return { status: 'started', workflowId: selected.workflowId, executionId, intent: selected.output.intent }
}

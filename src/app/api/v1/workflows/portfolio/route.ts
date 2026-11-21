import { createHandlers, badRequest, forbidden, ok, rateLimited, requireOrgRole, serverError, serviceUnavailable, getOrgProjectIds } from '@/lib/api-handler'
import { supabaseAdmin, TABLES } from '@/lib/db'
import { checkRateLimit } from '@/services/rate-limiter'
import { requestLogger } from '@/lib/logger'
import {
  MAX_PORTFOLIO_WORKFLOWS,
  buildPortfolioOverview,
  evaluatePolicies,
  findDuplicateClusters,
  parseGovernanceRules,
  scanWorkflowRisk,
  type GovernancePolicyInput,
} from '@/services/workflow-governance'
import type { DraftReviewData } from '@/services/ai/draft-review'

/**
 * GET /api/v1/workflows/portfolio — the org-wide governance scan.
 *
 * One deterministic pass over every workflow the caller's org owns (or one
 * project's, with ?projectId=): per-workflow side-effect risk from the
 * canonical classifier, credential gaps from the canonical review builder,
 * duplicate clusters by shape fingerprint, and the violations of every
 * enabled governance policy pack. Pure analysis — nothing is executed,
 * nothing is persisted, and every query is org/project-scoped.
 *
 * The scan is bounded (MAX_PORTFOLIO_WORKFLOWS rows, newest first) and the
 * response says when it truncated, so an org at Trendyol-scale adoption gets
 * a stable, honest inventory instead of an unbounded query.
 */

const MAX_RETURNED_CLUSTERS = 20

const handlers = createHandlers({
  async GET(req, ctx) {
    const log = requestLogger(req, ctx)
    const denied = requireOrgRole(ctx, ['owner', 'admin', 'member'])
    if (denied) return denied

    // The scan classifies up to MAX_PORTFOLIO_WORKFLOWS definitions —
    // bounded CPU, but heavy enough to deserve its own fail-closed limit on
    // top of the handler's default per-user rate limit.
    try {
      const limit = await checkRateLimit(`workflow-portfolio:${ctx.userId}`, 10, 60_000)
      if (!limit.allowed) return rateLimited(Math.max(1, Math.ceil((limit.resetAt - Date.now()) / 1000)))
    } catch {
      return serviceUnavailable('Portfolio governance is temporarily unavailable')
    }

    const url = new URL(req.url)
    const projectId = url.searchParams.get('projectId') || ''
    if (projectId.length > 200) return badRequest('projectId is too long')

    let projectIds: string[]
    try { projectIds = await getOrgProjectIds(ctx.orgId) } catch { return serverError('Unable to verify project access') }
    let scopeProjectIds = projectIds
    if (projectId) {
      if (!projectIds.includes(projectId)) return forbidden('Project not found in your organization')
      scopeProjectIds = [projectId]
    }

    if (scopeProjectIds.length === 0) {
      return ok({
        overview: buildPortfolioOverview([], 0),
        entries: [],
        duplicateClusters: [],
        policies: [],
        violations: [],
        meta: { scannedWorkflowCount: 0, truncated: false, evaluatedPolicies: 0, skippedPolicies: 0 },
      })
    }

    // Every query is scoped by keys the caller has already been gated on:
    // project ids from the caller's org, connectors and policies by org_id.
    const [workflowsResult, credentialsResult, connectorsResult, policiesResult] = await Promise.all([
      supabaseAdmin.from(TABLES.workflows)
        .select('id,name,project_id,is_active,is_valid,definition,updated_at,last_execution_at')
        .in('project_id', scopeProjectIds)
        .order('updated_at', { ascending: false })
        .limit(MAX_PORTFOLIO_WORKFLOWS + 1),
      supabaseAdmin.from(TABLES.credentials)
        .select('id,integration_id,project_id,name,auth_type,is_valid')
        .in('project_id', scopeProjectIds),
      supabaseAdmin.from(TABLES.custom_connectors)
        .select('id,name,base_url,auth_type,status,operations')
        .eq('org_id', ctx.orgId),
      supabaseAdmin.from(TABLES.workflow_governance_policies)
        .select('id,project_id,name,description,rules,enabled,created_at,updated_at')
        .eq('org_id', ctx.orgId)
        .order('created_at', { ascending: false }),
    ])
    if (workflowsResult.error || credentialsResult.error || connectorsResult.error || policiesResult.error) {
      log.error({
        workflows: workflowsResult.error,
        credentials: credentialsResult.error,
        connectors: connectorsResult.error,
        policies: policiesResult.error,
      }, 'Portfolio governance scan failed to load evidence')
      return serverError('Unable to load the workflow portfolio')
    }

    const workflowRows = workflowsResult.data || []
    const truncated = workflowRows.length > MAX_PORTFOLIO_WORKFLOWS
    const scannedRows = truncated ? workflowRows.slice(0, MAX_PORTFOLIO_WORKFLOWS) : workflowRows

    const credentialsByProject = new Map<string, DraftReviewData['credentials']>()
    for (const credential of credentialsResult.data || []) {
      const bucket = credentialsByProject.get(credential.project_id) || []
      bucket.push(credential)
      credentialsByProject.set(credential.project_id, bucket)
    }

    const workflowsByProject = new Map<string, Array<{ id: string; name: string; is_active: boolean; is_valid: boolean }>>()
    for (const row of workflowRows) {
      const bucket = workflowsByProject.get(row.project_id) || []
      bucket.push({ id: row.id, name: row.name, is_active: row.is_active, is_valid: row.is_valid })
      workflowsByProject.set(row.project_id, bucket)
    }

    const customConnectors = connectorsResult.data || []
    const localRagProvider = Boolean(process.env.LAYLAFLOW_LOCAL_AI_BASE_URL)

    const scans = scannedRows.map(row => scanWorkflowRisk(row, {
      credentials: credentialsByProject.get(row.project_id) || [],
      customConnectors,
      workflows: workflowsByProject.get(row.project_id) || [],
      localRagProvider,
    }))

    // Policy rules are parsed strictly. A malformed stored rules object (only
    // possible through an out-of-band write) is skipped and reported — never
    // guessed into "no violations". The enabled flag rides alongside the
    // parsed pack; evaluatePolicies only ever receives enabled ones.
    type ParsedPolicyRow = GovernancePolicyInput & { enabled: boolean }
    const parsedPolicies: ParsedPolicyRow[] = []
    let skippedPolicies = 0
    for (const row of policiesResult.data || []) {
      const parsed = parseGovernanceRules(row.rules)
      if (!parsed.ok) {
        skippedPolicies += 1
        continue
      }
      parsedPolicies.push({ id: row.id, name: row.name, projectId: row.project_id ?? null, rules: parsed.rules, enabled: row.enabled })
    }
    const enabledPolicies = parsedPolicies.filter(policy => policy.enabled)
    const violations = evaluatePolicies(enabledPolicies, scans)

    const clusters = findDuplicateClusters(scans)
    const overview = buildPortfolioOverview(scans, clusters.length)

    log.info(
      { workflows: scans.length, truncated, policies: enabledPolicies.length, violations: violations.length },
      'Portfolio governance scan complete',
    )

    return ok({
      overview,
      entries: scans,
      duplicateClusters: clusters.slice(0, MAX_RETURNED_CLUSTERS),
      policies: policiesResult.data || [],
      violations,
      meta: {
        scannedWorkflowCount: scans.length,
        truncated,
        evaluatedPolicies: enabledPolicies.length,
        skippedPolicies,
      },
    })
  },
})

export const { GET } = handlers

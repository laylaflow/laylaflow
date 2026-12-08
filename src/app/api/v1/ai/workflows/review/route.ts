import { createHandlers, badRequest, forbidden, ok, rateLimited, serverError, serviceUnavailable, getOrgProjectIds, requireOrgRole } from '@/lib/api-handler'
import { WorkflowDefinitionSchema } from '@/lib/validations'
import { validateWorkflowDAG } from '@/services/dag-validator'
import { list as listNodeExecutors } from '@/services/node-executor-registry'
import { checkRateLimit } from '@/services/rate-limiter'
import { supabaseAdmin, TABLES } from '@/lib/db'
import { readBoundedRequestJson } from '@/services/http-utils'
import { buildDraftReview } from '@/services/ai/draft-review'
import { loadManagedConnectionMap } from '@/services/managed-connections'
import type { WorkflowDefinition } from '@/lib/types'

/**
 * POST /api/v1/ai/workflows/review — the deterministic pre-publish review
 * for AI-generated (and user-edited) workflow drafts (Track 3).
 *
 * The draft — whether it came from the model or from the editor — is
 * untrusted input: zod-parsed, size-capped and type-allowlisted before any
 * analysis. The review itself is pure (no LLM, no execution, no secrets): it
 * classifies every node's external side effects, matches the draft's
 * credential needs against the project's real credential rows, and computes
 * what publishing will demand (MFA step-up for money movement, explicit
 * confirmation for approval-requiring writes that are not yet guarded by a
 * human_approval node).
 *
 * A structurally invalid draft still gets a review (the DAG findings ride
 * along in the response) — the point of this endpoint is diagnosis before
 * publish, not gatekeeping the analysis itself. Only unparseable input is
 * rejected.
 */

const MAX_REVIEW_NODES = 100
const MAX_REVIEW_EDGES = 200

// The editor canvas may contain composition-only executors (merge,
// transform, mcp_tool) that AI drafts exclude — review accepts everything
// registered plus the three orchestrated canvas-only types.
const REVIEW_NODE_TYPES = new Set([
  ...listNodeExecutors().map(executor => executor.type),
  'manual_trigger',
  'human_approval',
  'sub_workflow',
])

const handlers = createHandlers({
  async POST(req, ctx) {
    const denied = requireOrgRole(ctx, ['owner', 'admin', 'member'])
    if (denied) return denied

    try {
      const limit = await checkRateLimit(`ai-workflow-review:${ctx.userId}`, 30, 60_000)
      if (!limit.allowed) return rateLimited(Math.max(1, Math.ceil((limit.resetAt - Date.now()) / 1000)))
    } catch {
      return serviceUnavailable('Workflow review is temporarily unavailable')
    }

    let body: Record<string, unknown>
    try { body = await readBoundedRequestJson(req, 256 * 1024) } catch { return badRequest('Invalid or oversized JSON body') }

    const projectId = typeof body.projectId === 'string' ? body.projectId : ''
    const workflowId = typeof body.workflowId === 'string' ? body.workflowId : ''
    const definitionInput = body.definition
    if (!projectId || projectId.length > 200) return badRequest('projectId is required')
    if (!definitionInput || typeof definitionInput !== 'object' || Array.isArray(definitionInput)) {
      return badRequest('definition is required')
    }

    let projectIds: string[]
    try { projectIds = await getOrgProjectIds(ctx.orgId) } catch { return serverError('Unable to verify project access') }
    if (!projectIds.includes(projectId)) return forbidden('Project not found in your organization')
    if (workflowId && workflowId.length > 200) return badRequest('workflowId is too long')

    const parsed = WorkflowDefinitionSchema.safeParse(definitionInput)
    if (!parsed.success) return badRequest('Draft definition does not match the LaylaFlow workflow schema')
    const definition = parsed.data as WorkflowDefinition

    if (definition.nodes.length < 1 || definition.nodes.length > MAX_REVIEW_NODES || definition.edges.length > MAX_REVIEW_EDGES) {
      return badRequest(`A reviewable draft has 1-${MAX_REVIEW_NODES} nodes and at most ${MAX_REVIEW_EDGES} edges`)
    }

    const unsupported = [...new Set(definition.nodes.map(node => node.type).filter(type => !REVIEW_NODE_TYPES.has(type)))]
    if (unsupported.length) return badRequest(`The draft contains unsupported node types: ${unsupported.slice(0, 10).join(', ')}`)

    // Org/project-scoped evidence for the credential gap analysis. All three
    // queries are scoped by keys the caller has already been gated on — the
    // project membership check above pins the project to the caller's org.
    const [credentialsResult, connectorsResult, workflowsResult] = await Promise.all([
      supabaseAdmin.from(TABLES.credentials)
        .select('id,integration_id,name,auth_type,is_valid')
        .eq('project_id', projectId),
      supabaseAdmin.from(TABLES.custom_connectors)
        .select('id,name,base_url,auth_type,status,operations')
        .eq('org_id', ctx.orgId),
      supabaseAdmin.from(TABLES.workflows)
        .select('id,name,is_active,is_valid')
        .eq('project_id', projectId),
    ])
    if (credentialsResult.error || connectorsResult.error || workflowsResult.error) {
      return serverError('Unable to load the draft review evidence')
    }

    const validation = validateWorkflowDAG(definition, { allowIncompleteConfig: true })
    // The review the AI builder surfaces must match what the publish gate
    // enforces, so it evaluates the same managed-connection designations.
    // A lookup failure fails closed: no review without the policy.
    let managedConnections
    try {
      managedConnections = await loadManagedConnectionMap(ctx.orgId)
    } catch {
      return serverError('Unable to verify managed connection policy')
    }
    const review = buildDraftReview(definition, {
      credentials: credentialsResult.data || [],
      customConnectors: connectorsResult.data || [],
      workflows: workflowsResult.data || [],
      excludeWorkflowId: workflowId || undefined,
      localRagProvider: Boolean(process.env.LAYLAFLOW_LOCAL_AI_BASE_URL),
      managedConnections,
    })

    return ok({
      review,
      dag: { isValid: validation.isValid, errors: validation.errors, warnings: validation.warnings },
      changed: false,
    })
  },
})

export const { POST } = handlers

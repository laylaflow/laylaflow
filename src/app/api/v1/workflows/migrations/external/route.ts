import crypto from 'node:crypto'
import { createHandlers, badRequest, ok, rateLimited, requireOrgRole, serverError, serviceUnavailable, getOrgProjectIds } from '@/lib/api-handler'
import { supabaseAdmin, TABLES } from '@/lib/db'
import { importExternalWorkflow, MAX_IMPORT_NODES, MAX_IMPORT_NODE_DATA_BYTES, type ExternalWorkflow } from '@/lib/external-workflow-importer'
import { WorkflowDefinitionSchema } from '@/lib/validations'
import { validateWorkflowDAG } from '@/services/dag-validator'
import { readBoundedRequestJson } from '@/services/http-utils'
import { checkRateLimit } from '@/services/rate-limiter'
import { analyzeWorkflowMigration, type MigrationFixture } from '@/services/workflow-migration'
import { requestLogger } from '@/lib/logger'
import { z } from 'zod'

/**
 * POST /api/v1/workflows/migrations/external — workflow migration report.
 *
 * One call answers the cutover question for a source workflow: does every node
 * stand on real LaylaFlow ground (first-party node, registry-verified
 * connector, or honest generic HTTP stand-in), which credentials must be
 * re-mapped where (canonical credential-gap analysis), what the workflow
 * will do to the outside world once live (canonical side-effect classifier
 * and portfolio scan), and — when the caller attaches per-node records from
 * real source tool executions — whether conversion preserved the requests the
 * workflow actually made.
 *
 * The shadow compare consumes RECORDED fixtures only. Nothing here executes
 * the workflow, performs an external call, or writes any external system: a
 * migration preview must never be able to do what the real workflow would
 * do. Save (save: true + projectId) persists the converted workflow through
 * the same atomic create_workflow_with_version RPC the import route uses —
 * still inactive until the team chooses to cut over.
 *
 * Every query is org/project-scoped; untrusted source payloads are hard-capped
 * before conversion (same caps as the import route).
 */

// The workflow body keeps the import route's 4 MiB envelope; fixtures ride
// in the same request under their own tight caps.
const MAX_REQUEST_BYTES = 6 * 1024 * 1024
const MAX_FIXTURES = 500

const FixtureSchema = z.object({
  node: z.string().trim().min(1).max(200),
  request: z.object({
    method: z.string().trim().max(20),
    url: z.string().trim().max(2048),
  }).partial().optional(),
  outputPresent: z.boolean().optional(),
  error: z.string().max(500).optional(),
}).strict()

const MigrationBodySchema = z.object({
  format: z.literal('workflow_json'),
  workflow: z.record(z.string(), z.unknown()),
  name: z.string().trim().min(1).max(200).optional(),
  projectId: z.string().min(1).max(200).optional(),
  save: z.boolean().optional(),
  fixtures: z.array(FixtureSchema).max(MAX_FIXTURES).optional(),
}).strict()

const handlers = createHandlers({
  async POST(req, ctx) {
    const log = requestLogger(req, ctx)
    const denied = requireOrgRole(ctx, ['owner', 'admin', 'member'])
    if (denied) return denied

    // The analysis runs the classifier over every node and consults the
    // connector registry — bounded CPU, but heavy enough to deserve its own
    // fail-closed limit on top of the handler's default per-user rate limit.
    try {
      const limit = await checkRateLimit(`workflow-migration:${ctx.userId}`, 10, 60_000)
      if (!limit.allowed) return rateLimited(Math.max(1, Math.ceil((limit.resetAt - Date.now()) / 1000)))
    } catch {
      return serviceUnavailable('Migration analysis is temporarily unavailable')
    }

    let body: Record<string, unknown>
    try {
      body = await readBoundedRequestJson(req, MAX_REQUEST_BYTES)
    } catch {
      return badRequest('Invalid or oversized JSON body')
    }

    const parsed = MigrationBodySchema.safeParse(body)
    if (!parsed.success) return badRequest('Invalid migration request', parsed.error.issues)

    const workflow = parsed.data.workflow as unknown as ExternalWorkflow
    if (!workflow || typeof workflow !== 'object' || !Array.isArray(workflow.nodes)) {
      return badRequest('Invalid source workflow: missing nodes array.')
    }

    // Enforce the importer's caps before doing any conversion work.
    if (workflow.nodes.length > MAX_IMPORT_NODES) {
      return badRequest(`source workflow exceeds the ${MAX_IMPORT_NODES}-node import limit (${workflow.nodes.length} nodes).`)
    }
    if (Buffer.byteLength(JSON.stringify(workflow.nodes), 'utf8') > MAX_IMPORT_NODE_DATA_BYTES) {
      return badRequest('source workflow node data exceeds the 2 MB import limit.')
    }

    // Convert — the importer is the only conversion path; the migration
    // report never re-implements it.
    let converted
    try {
      converted = importExternalWorkflow(workflow)
    } catch (error) {
      const message = error instanceof Error ? error.message : ''
      return badRequest(message.startsWith('source workflow') ? message : 'Invalid source workflow: could not be converted.')
    }

    // Org-scoped evidence, the same shape the portfolio scan loads. A
    // projectId narrows both the evidence and the save destination.
    let projectIds: string[]
    try { projectIds = await getOrgProjectIds(ctx.orgId) } catch { return serverError('Unable to verify project access') }
    if (projectIds.length === 0) return badRequest('Your organization has no projects to migrate into.')

    let scopeProjectIds = projectIds
    const projectId = parsed.data.projectId || ''
    if (projectId) {
      if (!projectIds.includes(projectId)) return badRequest('Project not found in your organization.')
      scopeProjectIds = [projectId]
    }

    const [credentialsResult, connectorsResult, workflowsResult] = await Promise.all([
      supabaseAdmin.from(TABLES.credentials)
        .select('id,integration_id,project_id,name,auth_type,is_valid')
        .in('project_id', scopeProjectIds),
      supabaseAdmin.from(TABLES.custom_connectors)
        .select('id,name,base_url,auth_type,status,operations')
        .eq('org_id', ctx.orgId),
      supabaseAdmin.from(TABLES.workflows)
        .select('id,name,is_active,is_valid')
        .in('project_id', scopeProjectIds),
    ])
    if (credentialsResult.error || connectorsResult.error || workflowsResult.error) {
      log.error({
        credentials: credentialsResult.error,
        connectors: connectorsResult.error,
        workflows: workflowsResult.error,
      }, 'workflow migration report failed to load evidence')
      return serverError('Unable to load your organization data for the migration report')
    }

    const dag = validateWorkflowDAG(converted.definition as Parameters<typeof validateWorkflowDAG>[0])

    const report = analyzeWorkflowMigration({
      source: workflow,
      definition: converted.definition,
      warnings: converted.warnings,
      dagValid: dag.isValid,
      dagErrors: dag.errors,
      fixtures: (parsed.data.fixtures || []) as MigrationFixture[],
      data: {
        credentials: credentialsResult.data || [],
        customConnectors: connectorsResult.data || [],
        workflows: workflowsResult.data || [],
        localRagProvider: Boolean(process.env.LAYLAFLOW_LOCAL_AI_BASE_URL),
      },
    })

    // Optional save — the identical atomic persistence path as the import
    // route, so the migrated workflow always lands with its first version
    // row and its DAG validation result. It stays inactive: cutover is a
    // separate decision the team makes after reading the report.
    let workflowId: string | undefined
    if (parsed.data.save === true && projectId) {
      const schemaParsed = WorkflowDefinitionSchema.safeParse(converted.definition)
      if (!schemaParsed.success) {
        return badRequest('Converted workflow did not pass validation.', schemaParsed.error.issues)
      }
      const name = parsed.data.name || (workflow.name ? String(workflow.name).slice(0, 200) : 'Imported workflow')
      const id = `wf-${crypto.randomUUID()}`
      const { error } = await supabaseAdmin.rpc('create_workflow_with_version', {
        p_workflow_id: id,
        p_project_id: projectId,
        p_name: name,
        p_description: `Migrated from another workflow tool. ${report.cutover.ready ? 'Cutover-ready.' : `Cutover blocked: ${report.cutover.blockers.length} blocker(s).`}`,
        p_definition: schemaParsed.data,
        p_is_valid: dag.isValid,
        p_validation_errors: dag.errors,
        p_user_id: ctx.userId,
        p_actor_user_id: ctx.userId,
      })
      if (error) {
        log.error({ error, id, projectId }, 'Failed to save migrated workflow atomically')
        return badRequest('Could not save the migrated workflow.')
      }
      workflowId = id
    }

    log.info(
      { nodeCount: converted.nodeCount, ready: report.cutover.ready, upgrades: report.cutover.totals.upgradesAvailable, saved: Boolean(workflowId) },
      'workflow migration report generated',
    )

    return ok({ ...report, ...(workflowId ? { workflowId } : {}) })
  },
})

export const { POST } = handlers

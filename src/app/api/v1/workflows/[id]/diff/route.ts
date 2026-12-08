import { createHandlers, ok, badRequest, notFound, serverError, verifyOrgAccess } from '@/lib/api-handler'
import { supabaseAdmin, TABLES } from '@/lib/db'
import { WorkflowDefinitionSchema } from '@/lib/validations'
import { computeWorkflowPrDiff } from '@/services/workflow-pr-diff'
import { emptyDraftReviewData, type DraftReviewData } from '@/services/ai/draft-review'
import type { WorkflowDefinition } from '@/lib/types'

/**
 * GET /api/v1/workflows/{id}/diff?base=published&head=draft
 * GET /api/v1/workflows/{id}/diff?baseVersion=N&headVersion=M
 *
 * Compute the production-side PR diff between two versions of a
 * workflow. The diff includes visual diff (per-node + per-edge), risk
 * deltas (side-effect classification, approval-gate, credential-
 * reference changes), parameter deltas (redacted values), publish-
 * requirement deltas, credential-gap deltas, and AI-cost deltas.
 *
 * Two modes:
 *   1. published-vs-draft: base = the currently published snapshot
 *      (workflows.published_definition, stamped by publish_workflow),
 *      head = the editor draft (workflows.definition). This is the
 *      "what would I be promoting" view.
 *   2. version-vs-version: base = workflow_versions.definition where
 *      version=baseVersion, head = workflow_versions.definition where
 *      version=headVersion. This is the "what changed between two
 *      saved versions" view.
 *
 * Member-and-above only. The workflow is org-scoped via
 * verifyOrgAccess; the evidence data (project credentials, custom
 * connectors, available workflows) is loaded once for the diff.
 *
 * The diff never includes decrypted credential payloads. Parameter
 * values that match secret patterns (sk-*, ghp_*, xox-*, AIza*,
 * PEM keys) are replaced with '[REDACTED]'.
 */
const handlers = createHandlers({
  async GET(req, ctx, params) {
    const id = params.id
    const workflow = await verifyOrgAccess(TABLES.workflows, id, ctx.orgId)
    if (!workflow) return notFound('Workflow not found')

    const url = new URL(req.url)
    const baseMode = url.searchParams.get('base')
    const headMode = url.searchParams.get('head')
    const baseVersionRaw = url.searchParams.get('baseVersion')
    const headVersionRaw = url.searchParams.get('headVersion')

    // Mode validation: either published/draft or version/version, not both.
    const usingModes = baseMode !== null || headMode !== null
    const usingVersions = baseVersionRaw !== null || headVersionRaw !== null
    if (usingModes && usingVersions) {
      return badRequest('Use either base/head modes or baseVersion/headVersion, not both')
    }
    if (!usingModes && !usingVersions) {
      return badRequest('Provide base and head query params (e.g. ?base=published&head=draft) or baseVersion and headVersion')
    }

    let baseDefinition: WorkflowDefinition
    let headDefinition: WorkflowDefinition
    let baseVersionLabel: string
    let headVersionLabel: string

    if (usingModes) {
      if (baseMode !== 'published' || headMode !== 'draft') {
        return badRequest('base and head must be "published" and "draft" respectively (the only supported mode pair)')
      }
      // published-vs-draft: the base is the published snapshot
      // (workflows.published_definition, stamped by the publish RPC), the
      // head is the editor draft (workflows.definition). This is the
      // "what would I be promoting" view: every difference here goes live
      // when the draft is published.
      const currentDefinition = workflow.definition as WorkflowDefinition | null
      if (!currentDefinition || !Array.isArray(currentDefinition.nodes) || !Array.isArray(currentDefinition.edges)) {
        return badRequest('Workflow definition is missing or invalid')
      }
      headDefinition = currentDefinition
      headVersionLabel = `draft v${workflow.version ?? 1}`
      const publishedDefinition = workflow.published_definition as WorkflowDefinition | null
      if (publishedDefinition && Array.isArray(publishedDefinition.nodes) && Array.isArray(publishedDefinition.edges)) {
        baseDefinition = publishedDefinition
        baseVersionLabel = `published v${workflow.published_version ?? '—'}`
      } else {
        // Legacy row that predates its first publish in the new model: fall
        // back to the previous saved version, as before.
        const currentVersion = Number(workflow.version ?? 1)
        const { data: prevVersionRow, error: prevVersionError } = await supabaseAdmin
          .from(TABLES.workflow_versions)
          .select('definition, version')
          .eq('workflow_id', id)
          .eq('version', currentVersion - 1)
          .maybeSingle()
        if (prevVersionError) {
          return serverError('Failed to load the previous workflow version')
        }
        if (prevVersionRow) {
          const def = prevVersionRow.definition as WorkflowDefinition | null
          if (def && Array.isArray(def.nodes) && Array.isArray(def.edges)) {
            baseDefinition = def
            baseVersionLabel = `published v${prevVersionRow.version ?? currentVersion - 1}`
          } else {
            baseDefinition = { nodes: [], edges: [], variables: [] }
            baseVersionLabel = 'empty (first version)'
          }
        } else {
          baseDefinition = { nodes: [], edges: [], variables: [] }
          baseVersionLabel = 'empty (first version)'
        }
      }
    } else {
      // Version-vs-version mode. Parse and validate the version numbers.
      const baseVersionNum = Number(baseVersionRaw)
      const headVersionNum = Number(headVersionRaw)
      if (!Number.isInteger(baseVersionNum) || baseVersionNum < 1 || baseVersionNum > 100000) {
        return badRequest('baseVersion must be a positive integer between 1 and 100000')
      }
      if (!Number.isInteger(headVersionNum) || headVersionNum < 1 || headVersionNum > 100000) {
        return badRequest('headVersion must be a positive integer between 1 and 100000')
      }
      if (baseVersionNum === headVersionNum) {
        return badRequest('baseVersion and headVersion must be different')
      }
      const [baseRow, headRow] = await Promise.all([
        supabaseAdmin.from(TABLES.workflow_versions)
          .select('definition, version')
          .eq('workflow_id', id)
          .eq('version', baseVersionNum)
          .maybeSingle(),
        supabaseAdmin.from(TABLES.workflow_versions)
          .select('definition, version')
          .eq('workflow_id', id)
          .eq('version', headVersionNum)
          .maybeSingle(),
      ])
      if (baseRow.error || !baseRow.data) return notFound(`Workflow version ${baseVersionNum} not found`)
      if (headRow.error || !headRow.data) return notFound(`Workflow version ${headVersionNum} not found`)
      const baseDef = baseRow.data.definition as WorkflowDefinition | null
      const headDef = headRow.data.definition as WorkflowDefinition | null
      if (!baseDef || !Array.isArray(baseDef.nodes) || !Array.isArray(baseDef.edges)) {
        return badRequest(`Workflow version ${baseVersionNum} has an invalid definition`)
      }
      if (!headDef || !Array.isArray(headDef.nodes) || !Array.isArray(headDef.edges)) {
        return badRequest(`Workflow version ${headVersionNum} has an invalid definition`)
      }
      baseDefinition = baseDef
      headDefinition = headDef
      baseVersionLabel = `v${baseRow.data.version ?? baseVersionNum}`
      headVersionLabel = `v${headRow.data.version ?? headVersionNum}`
    }

    // Schema-validate both definitions before computing the diff so
    // the diff service never sees a malformed definition.
    const baseParsed = WorkflowDefinitionSchema.safeParse(baseDefinition)
    if (!baseParsed.success) return badRequest('Base workflow definition failed schema validation')
    const headParsed = WorkflowDefinitionSchema.safeParse(headDefinition)
    if (!headParsed.success) return badRequest('Head workflow definition failed schema validation')

    // Load the evidence data for the credential-gap analyzer.
    const projectId = String(workflow.project_id)
    let evidenceData: DraftReviewData = emptyDraftReviewData()
    try {
      const [credentialsResult, connectorsResult, workflowsResult] = await Promise.all([
        supabaseAdmin.from(TABLES.credentials)
          .select('id, integration_id, name, auth_type, is_valid')
          .eq('project_id', projectId),
        supabaseAdmin.from(TABLES.custom_connectors)
          .select('id, name, base_url, auth_type, status, operations')
          .eq('org_id', ctx.orgId),
        supabaseAdmin.from(TABLES.workflows)
          .select('id, name, is_active, is_valid')
          .eq('project_id', projectId),
      ])
      evidenceData = {
        credentials: credentialsResult.data ?? [],
        customConnectors: connectorsResult.data ?? [],
        workflows: workflowsResult.data ?? [],
        excludeWorkflowId: id,
        localRagProvider: Boolean(process.env.LAYLAFLOW_LOCAL_AI_BASE_URL),
      }
    } catch {
      // The diff is computed with empty evidence if the evidence load
      // fails — the credential-gap section is omitted from the diff
      // rather than failing the whole request.
    }

    const diff = computeWorkflowPrDiff(baseParsed.data as WorkflowDefinition, headParsed.data as WorkflowDefinition, evidenceData)
    return ok({
      workflowId: id,
      base: { label: baseVersionLabel },
      head: { label: headVersionLabel },
      diff,
    })
  },
})

export const { GET } = handlers

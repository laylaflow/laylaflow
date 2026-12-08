import crypto from 'node:crypto'
import { createHandlers, badRequest, ok, requireOrgRole } from '@/lib/api-handler'
import { importExternalWorkflow, MAX_IMPORT_NODES, MAX_IMPORT_NODE_DATA_BYTES, type ExternalWorkflow } from '@/lib/external-workflow-importer'
import { supabaseAdmin, TABLES } from '@/lib/db'
import { WorkflowDefinitionSchema } from '@/lib/validations'
import { validateWorkflowDAG } from '@/services/dag-validator'
import { readBoundedRequestJson } from '@/services/http-utils'
import { requestLogger } from '@/lib/logger'

/**
 * POST /api/v1/workflows/import
 *
 * Imports a workflow from another tool's JSON export format. Accepts the raw export
 * JSON and returns a LaylaFlow WorkflowDefinition + warnings.
 *
 * Body:
 *   { format: "workflow_json", workflow: { ...exported JSON... } }
 *
 * Optionally, if `save: true` and `projectId` + `name` are provided,
 * the imported workflow is also saved to the database through the
 * atomic create_workflow_with_version RPC (same persistence path as
 * POST /api/v1/workflows), so the workflow and its first version row
 * are written in one transaction.
 *
 * Untrusted import payloads are hard-capped (node count, node-data bytes,
 * overall request bytes) before conversion.
 */

// Only the importer's own cap-violation messages are safe to surface; any
// other conversion failure returns a generic refusal.
function importerErrorToClient(error: unknown): string {
  const message = error instanceof Error ? error.message : ''
  return message.startsWith('Imported workflow') ? message : 'Invalid imported workflow: could not be converted.'
}

const handlers = createHandlers({
  async POST(req, ctx) {
    const log = requestLogger(req, ctx)

    let body: Record<string, unknown>
    try {
      // req.json() buffers an unbounded body first; enforce a streaming byte
      // limit so an oversized paste cannot exhaust API memory (see
      // knowledge-base/route.ts for the rationale).
      body = await readBoundedRequestJson(req, 4 * 1024 * 1024)
    } catch {
      return badRequest('Invalid or oversized JSON body')
    }

    // Saving creates a workflow, which POST /api/v1/workflows restricts to owners and admins.
    // The import path must not be a way around that; converting without saving stays open to members.
    if (body.save === true) {
      const denied = requireOrgRole(ctx, ['owner', 'admin'])
      if (denied) return denied
    }

    const format = typeof body.format === 'string' ? body.format : ''
    if (format !== 'workflow_json') {
      return badRequest('Currently only "workflow_json" format is supported for import.')
    }

    const workflow = body.workflow as ExternalWorkflow | undefined
    if (!workflow || typeof workflow !== 'object' || !Array.isArray(workflow.nodes)) {
      return badRequest('Invalid imported workflow: missing nodes array.')
    }

    // Enforce the importer's caps before calling it so the rejection happens
    // without doing any conversion work.
    if (workflow.nodes.length > MAX_IMPORT_NODES) {
      return badRequest(`Imported workflow exceeds the ${MAX_IMPORT_NODES}-node import limit (${workflow.nodes.length} nodes).`)
    }
    if (Buffer.byteLength(JSON.stringify(workflow.nodes), 'utf8') > MAX_IMPORT_NODE_DATA_BYTES) {
      return badRequest('Imported workflow node data exceeds the 2 MB import limit.')
    }

    // Convert.
    let result
    try {
      result = importExternalWorkflow(workflow)
    } catch (error) {
      return badRequest(importerErrorToClient(error))
    }

    // Optionally save.
    const save = body.save === true
    const projectId = typeof body.projectId === 'string' ? body.projectId : ''
    const name = typeof body.name === 'string' ? body.name : (workflow.name ?? 'Imported workflow')

    if (save && projectId) {
      // Verify project belongs to org.
      const { data: project } = await supabaseAdmin
        .from(TABLES.projects)
        .select('org_id')
        .eq('id', projectId)
        .maybeSingle()

      if (!project || project.org_id !== ctx.orgId) {
        return badRequest('Project not found in your organization.')
      }

      // Validate the definition.
      const parsed = WorkflowDefinitionSchema.safeParse(result.definition)
      if (!parsed.success) {
        return badRequest('Imported workflow did not pass validation.', parsed.error)
      }

      // Create the workflow + its first version row atomically, exactly like
      // POST /api/v1/workflows does. The previous direct insert left imported
      // workflows without a workflow_versions row and skipped DAG validation.
      const dag = validateWorkflowDAG(parsed.data as import('@/lib/types').WorkflowDefinition)
      const id = `wf-${crypto.randomUUID()}`
      const { error } = await supabaseAdmin.rpc('create_workflow_with_version', {
        p_workflow_id: id,
        p_project_id: projectId,
        p_name: name,
        p_description: `Imported from another workflow tool. ${result.warnings.length} warning(s).`,
        p_definition: parsed.data,
        p_is_valid: dag.isValid,
        p_validation_errors: dag.errors,
        p_user_id: ctx.userId,
        p_actor_user_id: ctx.userId,
      })

      if (error) {
        log.error({ error, id, projectId }, 'Failed to save imported workflow atomically')
        return badRequest('Could not save the imported workflow.')
      }

      log.info({ workflowId: id, nodeCount: result.nodeCount }, 'Imported external workflow')
      return ok({
        workflowId: id,
        definition: result.definition,
        warnings: result.warnings,
        nodeCount: result.nodeCount,
        edgeCount: result.edgeCount,
      })
    }

    log.info({ nodeCount: result.nodeCount }, 'Converted external workflow (not saved)')
    return ok({
      definition: result.definition,
      warnings: result.warnings,
      nodeCount: result.nodeCount,
      edgeCount: result.edgeCount,
    })
  },
})

export const { POST } = handlers

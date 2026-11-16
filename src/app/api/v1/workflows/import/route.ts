import { createHandlers, badRequest, ok } from '@/lib/api-handler'
import { importN8nWorkflow, type N8nWorkflow } from '@/lib/n8n-importer'
import { supabaseAdmin, TABLES } from '@/lib/db'
import { WorkflowDefinitionSchema } from '@/lib/validations'
import { requestLogger } from '@/lib/logger'
import { NextResponse } from 'next/server'

/**
 * POST /api/v1/workflows/import
 *
 * Imports a workflow from n8n JSON format. Accepts the raw n8n export
 * JSON and returns a FlowPilot WorkflowDefinition + warnings.
 *
 * Strictly additive: a new route. No existing route is modified.
 *
 * Body:
 *   { format: "n8n", workflow: { ...n8n JSON... } }
 *
 * Optionally, if `save: true` and `projectId` + `name` are provided,
 * the imported workflow is also saved to the database.
 */

const handlers = createHandlers({
  async POST(req, ctx) {
    const log = requestLogger(req, ctx)

    let body: Record<string, unknown>
    try { body = await req.json() } catch { return badRequest('Invalid JSON body') }

    const format = typeof body.format === 'string' ? body.format : ''
    if (format !== 'n8n') {
      return badRequest('Currently only "n8n" format is supported for import.')
    }

    const workflow = body.workflow as N8nWorkflow | undefined
    if (!workflow || !Array.isArray(workflow.nodes)) {
      return badRequest('Invalid n8n workflow: missing nodes array.')
    }

    // Convert.
    const result = importN8nWorkflow(workflow)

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

      // Create the workflow.
      const { data: newWorkflow, error } = await supabaseAdmin
        .from(TABLES.workflows)
        .insert({
          project_id: projectId,
          name,
          description: `Imported from n8n. ${result.warnings.length} warning(s).`,
          definition: parsed.data,
          is_active: false,
          is_valid: false,
          version: 1,
        })
        .select('id')
        .single()

      if (error || !newWorkflow) {
        return badRequest('Could not save the imported workflow.')
      }

      log.info({ workflowId: newWorkflow.id, nodeCount: result.nodeCount }, 'Imported n8n workflow')
      return ok({
        workflowId: newWorkflow.id,
        definition: result.definition,
        warnings: result.warnings,
        nodeCount: result.nodeCount,
        edgeCount: result.edgeCount,
      })
    }

    log.info({ nodeCount: result.nodeCount }, 'Converted n8n workflow (not saved)')
    return ok({
      definition: result.definition,
      warnings: result.warnings,
      nodeCount: result.nodeCount,
      edgeCount: result.edgeCount,
    })
  },
})

export const { POST } = handlers

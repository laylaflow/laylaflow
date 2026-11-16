import { createHandlers, ok, notFound, badRequest, serverError, verifyOrgAccess, requireOrgRole } from '@/lib/api-handler'
import { validateWorkflowDAG } from '@/services/dag-validator'
import { WorkflowDefinitionSchema } from '@/lib/validations'
import { supabaseAdmin, TABLES } from '@/lib/db'
import { readBoundedRequestJson } from '@/services/http-utils'

const handlers = createHandlers({
  async POST(req, ctx, params) {
    const id = params.id
    const workflow = await verifyOrgAccess(TABLES.workflows, id, ctx.orgId)
    if (!workflow) return notFound('Workflow not found')

    let body: Record<string, unknown> = {}
    try {
      // Definitions can be large; enforce a streaming byte limit before
      // buffering (see knowledge-base/route.ts for the rationale).
      body = await readBoundedRequestJson(req, 4 * 1024 * 1024)
    } catch {
      return badRequest('Invalid or oversized JSON body')
    }

    const definition = body.definition ?? workflow.definition
    const parsed = WorkflowDefinitionSchema.safeParse(definition)
    if (!parsed.success) return badRequest('Invalid workflow definition', parsed.error.issues)

    const result = validateWorkflowDAG(parsed.data as import('@/lib/types').WorkflowDefinition)

    // Persist validation state only when validating the stored workflow definition.
    // A caller-provided draft is validation-only and must not mutate persisted state.
    if (body.definition === undefined) {
      const denial = requireOrgRole(ctx, ['owner', 'admin']); if (denial) return denial
      const { error: persistError } = await supabaseAdmin
        .from(TABLES.workflows)
        .update({
          is_valid: result.isValid,
          validation_errors: result.errors,
          updated_at: new Date().toISOString(),
        })
        .eq('id', id)
        .eq('project_id', String((workflow as Record<string, unknown>).project_id))
      if (persistError) return serverError('Failed to persist workflow validation state')
    }

    return ok({ isValid: result.isValid, errors: result.errors, warnings: result.warnings })
  },
})

export const { POST } = handlers

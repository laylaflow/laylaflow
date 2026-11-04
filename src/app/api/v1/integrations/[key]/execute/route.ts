import { createHandlers, ok, badRequest, serverError, safeSingle, AuthContext, requireOrgRole } from '@/lib/api-handler'
import { executeIntegrationOperation } from '@/services/integration-manager'
import { supabaseAdmin, TABLES } from '@/lib/db'
import { validateInput, ExecuteIntegrationSchema } from '@/lib/validations'

const handlers = createHandlers({
  async POST(req, ctx, params) {
    const denied = requireOrgRole(ctx, ['owner', 'admin'])
    if (denied) return denied
    const key = params.key

    let body: Record<string, unknown>
    try {
      body = await req.json()
    } catch {
      return badRequest('Invalid JSON body')
    }

    const parsed = validateInput(ExecuteIntegrationSchema, body)
    if ('error' in parsed) return badRequest(parsed.error)
    const { credentialId, operation, input } = parsed.data

    // Verify credential belongs to org via project
    const { data: credential, error: credError } = await safeSingle(
      supabaseAdmin
        .from(TABLES.credentials)
        .select('id, project_id, integration_id, projects!inner(org_id)')
        .eq('id', credentialId)
        .eq('projects.org_id', ctx.orgId),
    )

    if (credError || !credential) return badRequest('Credential not found')

    // Verify integration key matches
    if ((credential as Record<string, unknown>).integration_id !== key) {
      return badRequest('Credential does not match this integration')
    }

    const result = await executeIntegrationOperation(
      credentialId,
      operation,
      (input as Record<string, unknown>) || {},
      req.signal,
      { projectId: String((credential as Record<string, unknown>).project_id), integrationId: key, orgId: ctx.orgId },
    )

    if (result.error) {
      if (result.code === 'INVALID_INPUT') return badRequest(result.error)
      return serverError('Operation failed')
    }

    return ok(result.data)
  },
})

export const { POST } = handlers

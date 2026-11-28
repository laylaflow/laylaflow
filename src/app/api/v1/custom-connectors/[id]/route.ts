import { createHandlers, ok, notFound, serverError, badRequest, requireOrgRole } from '@/lib/api-handler'
import { supabaseAdmin, TABLES } from '@/lib/db'
import { validateInput, CustomConnectorOperationSchema } from '@/lib/validations'
import { validateConnectorManifest } from '@/services/extension-security'
import { readBoundedRequestJson } from '@/services/http-utils'
import { NextResponse } from 'next/server'

const CONNECTOR_SELECT = 'id,name,key,description,base_url,auth_type,operations,status,version,created_at,updated_at'
const ALLOWED_STATUSES = new Set(['draft', 'published', 'disabled'])

export const { PATCH, DELETE } = createHandlers({
  async PATCH(req, ctx, params) {
    const denied = requireOrgRole(ctx, ['owner', 'admin'])
    if (denied) return denied

    let body: Record<string, unknown>
    try { body = await readBoundedRequestJson(req, 256 * 1024) }
    catch { return badRequest('Invalid or oversized JSON body') }

    const allowed: Record<string, unknown> = {}
    if (body.description !== undefined) {
      if (typeof body.description !== 'string' || body.description.length > 2000) return badRequest('description must be a string of at most 2000 characters')
      allowed.description = body.description
    }

    if (body.status !== undefined) {
      if (typeof body.status !== 'string' || !ALLOWED_STATUSES.has(body.status)) return badRequest('status must be draft, published, or disabled')
      allowed.status = body.status
    }

    if (body.operations !== undefined) {
      if (!Array.isArray(body.operations) || body.operations.length < 1 || body.operations.length > 50) {
        return badRequest('operations must contain between 1 and 50 entries')
      }
      const validated = body.operations.map(operation => validateInput(CustomConnectorOperationSchema, operation))
      const invalid = validated.find(result => 'error' in result)
      if (invalid && 'error' in invalid) return badRequest('Invalid connector operation definition')
      allowed.operations = validated.map(result => 'data' in result ? result.data : undefined)
    }

    if (Object.keys(allowed).length === 0) return badRequest('No valid fields to update')

    const { data: current, error: currentError } = await supabaseAdmin
      .from(TABLES.custom_connectors)
      .select('id, version, operations, name, key, base_url, auth_type')
      .eq('id', params.id)
      .eq('org_id', ctx.orgId)
      .maybeSingle()
    if (currentError) return serverError('Failed to load connector')
    if (!current) return notFound('Connector not found')

    const resultingOperations = Array.isArray(allowed.operations) ? allowed.operations : current.operations
    if (allowed.status === 'published' && (!Array.isArray(resultingOperations) || resultingOperations.length === 0)) {
      return badRequest('A connector must have at least one operation before publishing')
    }

    // Same manifest checks as creation (POST /custom-connectors): every URL in the operation
    // definitions must pass outbound-URL safety (SSRF) and secret-like fields are flagged.
    // Without this, a connector created clean could be PATCHed to point at internal addresses.
    // Run whenever the operations change or the connector is being published.
    if (Array.isArray(allowed.operations) || allowed.status === 'published') {
      const manifestValidation = validateConnectorManifest({
        name: String(current.name ?? ''),
        key: String(current.key ?? ''),
        baseUrl: String(current.base_url ?? ''),
        authType: String(current.auth_type ?? ''),
        operations: Array.isArray(resultingOperations) ? resultingOperations : [],
      })
      if (!manifestValidation.valid) {
        return NextResponse.json(
          {
            success: false,
            error: 'Connector manifest failed validation',
            errors: manifestValidation.errors,
            warnings: manifestValidation.warnings,
          },
          { status: 400 },
        )
      }
    }
    if (Array.isArray(allowed.operations)) allowed.version = Number(current.version || 1) + 1

    const { data, error } = await supabaseAdmin
      .from(TABLES.custom_connectors)
      .update(allowed)
      .eq('id', params.id)
      .eq('org_id', ctx.orgId)
      .select(CONNECTOR_SELECT)
      .maybeSingle()

    if (error) return serverError('Failed to update connector')
    if (!data) return notFound('Connector not found')
    return ok(data)
  },

  async DELETE(_req, ctx, params) {
    const denied = requireOrgRole(ctx, ['owner', 'admin'])
    if (denied) return denied

    const { data, error } = await supabaseAdmin
      .from(TABLES.custom_connectors)
      .delete()
      .eq('id', params.id)
      .eq('org_id', ctx.orgId)
      .select('id')
      .maybeSingle()

    if (error) return serverError('Failed to delete connector')
    if (!data) return notFound('Connector not found')
    return ok(data)
  },
})

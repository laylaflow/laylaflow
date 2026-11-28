import crypto from 'node:crypto'
import { createHandlers, ok, created, badRequest, serverError, requireOrgRole } from '@/lib/api-handler'
import { supabaseAdmin, TABLES } from '@/lib/db'
import { validateInput, CreateCustomConnectorSchema } from '@/lib/validations'
import { validateCustomConnectorBaseUrl } from '@/services/custom-connector-url'
import { validateConnectorManifest } from '@/services/extension-security'
import { readBoundedRequestJson } from '@/services/http-utils'
import { NextResponse } from 'next/server'

const CONNECTOR_SELECT = 'id,name,key,description,base_url,auth_type,operations,status,version,created_at,updated_at'

export const { GET, POST } = createHandlers({
  async GET(_req, ctx) {
    const { data, error } = await supabaseAdmin
      .from(TABLES.custom_connectors)
      .select(CONNECTOR_SELECT)
      .eq('org_id', ctx.orgId)
      .order('updated_at', { ascending: false })
    if (error) return serverError('Failed to fetch custom connectors')
    return ok(data || [])
  },

  async POST(req, ctx) {
    const denied = requireOrgRole(ctx, ['owner', 'admin'])
    if (denied) return denied

    let body: unknown
    try { body = await readBoundedRequestJson(req, 256 * 1024) }
    catch { return badRequest('Invalid or oversized JSON body') }

    const parsed = validateInput(CreateCustomConnectorSchema, body)
    if ('error' in parsed) return badRequest(parsed.error)

    const { name, key, description, baseUrl, authType, operations } = parsed.data

    // Marketplace-grade manifest validation BEFORE insert: every URL field
    // goes through outbound-URL safety (SSRF), plus secret-like field name
    // and structure checks. Same 400 contract as the marketplace submit
    // route: errors list rejects, warnings are returned but don't block.
    const manifestValidation = validateConnectorManifest({ name, key, baseUrl, authType, operations })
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

    let normalizedBaseUrl: string
    try { normalizedBaseUrl = validateCustomConnectorBaseUrl(baseUrl) }
    catch { return badRequest('Connector base URL must be a public HTTPS endpoint without embedded credentials, query parameters, or fragments') }

    const id = `cc-${crypto.randomUUID()}`
    const { data, error } = await supabaseAdmin
      .from(TABLES.custom_connectors)
      .insert({
        id,
        org_id: ctx.orgId,
        name,
        key,
        description,
        base_url: normalizedBaseUrl,
        auth_type: authType,
        operations,
        created_by: ctx.userId,
      })
      .select(CONNECTOR_SELECT)
      .single()

    if (error || !data) return serverError('Failed to create custom connector')
    return created(data)
  },
})

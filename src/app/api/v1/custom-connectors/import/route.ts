import { createHandlers, ok, badRequest, forbidden, serverError, requireOrgRole } from '@/lib/api-handler'
import { supabaseAdmin, TABLES } from '@/lib/db'
import { validateCustomConnectorBaseUrl } from '@/services/custom-connector-url'
import { validateConnectorManifest } from '@/services/extension-security'
import { parseOpenApiSpec, parseCurlCommand, type ParsedConnector } from '@/services/openapi-curl-parser'
import { readBoundedRequestJson } from '@/services/http-utils'
import { requestLogger } from '@/lib/logger'
import crypto from 'node:crypto'
import { NextResponse } from 'next/server'

/**
 * POST /api/v1/custom-connectors/import
 *
 * Auto-generate a custom connector from an OpenAPI spec or a cURL
 * command. The user pastes the spec/command; the route parses it into
 * the existing CreateCustomConnector shape, validates the manifest,
 * and inserts the connector — same flow as the manual create route,
 * but with the operations auto-generated from the spec.
 *
 * Body:
 *   {
 *     source: 'openapi' | 'curl',
 *     spec?: string (required when source=openapi — the JSON OpenAPI document),
 *     curl?: string (required when source=curl — the cURL command)
 *   }
 *
 * Owner/admin only. The connector's name and key are derived from the
 * spec; the user can rename them later via PATCH.
 */
const MAX_BODY_BYTES = 2 * 1024 * 1024 // 2 MB to allow a 1 MB spec + overhead

const handlers = createHandlers({
  async POST(req, ctx) {
    const denial = requireOrgRole(ctx, ['owner', 'admin']); if (denial) return denial
    const log = requestLogger(req, ctx)

    let body: Record<string, unknown>
    try { body = await readBoundedRequestJson(req, MAX_BODY_BYTES) } catch { return badRequest('Invalid or oversized JSON body') }

    const source = typeof body.source === 'string' ? body.source : ''
    if (source !== 'openapi' && source !== 'curl') {
      return badRequest('source must be one of: openapi, curl')
    }
    const input = typeof body.spec === 'string' ? body.spec : typeof body.curl === 'string' ? body.curl : ''
    if (!input) {
      return badRequest(source === 'openapi' ? 'spec is required when source=openapi' : 'curl is required when source=curl')
    }
    // Parse the input.
    const parseResult = source === 'openapi' ? parseOpenApiSpec(input) : parseCurlCommand(input)
    if (!parseResult.ok) {
      log.warn({ source, error: parseResult.error }, 'OpenAPI/cURL import parse failed')
      return badRequest(parseResult.error)
    }
    const connector: ParsedConnector = parseResult.connector
    // Validate the base URL (HTTPS-only, no embedded creds, no query, no fragment).
    let normalizedBaseUrl: string
    try {
      normalizedBaseUrl = validateCustomConnectorBaseUrl(connector.baseUrl)
    } catch {
      return badRequest('Parsed base URL must be a public HTTPS endpoint without embedded credentials, query parameters, or fragments')
    }
    // Validate the manifest (same as the manual create route).
    const manifestValidation = validateConnectorManifest({
      name: connector.name,
      key: connector.key,
      baseUrl: normalizedBaseUrl,
      authType: connector.authType,
      operations: connector.operations,
    })
    if (!manifestValidation.valid) {
      return NextResponse.json(
        {
          success: false,
          error: 'Parsed connector manifest failed validation',
          errors: manifestValidation.errors,
          warnings: [...manifestValidation.warnings, ...connector.warnings],
        },
        { status: 400 },
      )
    }
    // Check for a unique key conflict (org + key).
    const { data: existing } = await supabaseAdmin
      .from(TABLES.custom_connectors)
      .select('id')
      .eq('org_id', ctx.orgId)
      .eq('key', connector.key)
      .maybeSingle()
    if (existing) {
      return badRequest(`A connector with key '${connector.key}' already exists in your organization. Rename the spec's info.title to generate a different key.`)
    }
    // Insert the connector.
    const id = `cc-${crypto.randomUUID()}`
    const { data, error } = await supabaseAdmin
      .from(TABLES.custom_connectors)
      .insert({
        id,
        org_id: ctx.orgId,
        name: connector.name,
        key: connector.key,
        description: connector.description,
        base_url: normalizedBaseUrl,
        auth_type: connector.authType,
        operations: connector.operations,
        status: 'draft',
        created_by: ctx.userId,
      })
      .select('id,name,key,description,base_url,auth_type,operations,status,version,created_at,updated_at')
      .single()
    if (error || !data) {
      log.error({ error, id }, 'Failed to insert imported custom connector')
      return serverError('Failed to create the imported custom connector')
    }
    log.info({ id, source, key: connector.key, operationCount: connector.operations.length }, 'Custom connector imported from spec')
    return ok({
      connector: data,
      source,
      warnings: [...manifestValidation.warnings, ...connector.warnings],
      truncated: connector.truncated === true,
    })
  },
})

export const { POST } = handlers

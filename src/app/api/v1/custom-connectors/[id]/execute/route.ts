import { NextResponse } from 'next/server'
import { createHandlers, badRequest, notFound, ok, requireOrgRole, serverError } from '@/lib/api-handler'
import { supabaseAdmin, TABLES } from '@/lib/db'
import { decryptCredentialAsync } from '@/services/credential-vault'
import { validateInput, ExecuteCustomConnectorSchema } from '@/lib/validations'
import { readBoundedData, readBoundedRequestJson } from '@/services/http-utils'
import { getCustomConnectorPathParameters, resolveCustomConnectorTarget } from '@/services/custom-connector-url'
import { UnsafeUrlError } from '@/lib/url-safety'
import { safeFetch } from '@/lib/safe-fetch'

const REQUEST_TIMEOUT_MS = 30_000

function gatewayFailure(message: string): NextResponse {
  return NextResponse.json({ success: false, error: message }, { status: 502, headers: { 'Cache-Control': 'no-store' } })
}

export const { POST } = createHandlers({
  async POST(req, ctx, params) {
    const denied = requireOrgRole(ctx, ['owner', 'admin'])
    if (denied) return denied

    let body: unknown
    try {
      body = await readBoundedRequestJson(req, 256 * 1024)
    } catch {
      return badRequest('Invalid or oversized JSON body')
    }

    const parsed = validateInput(ExecuteCustomConnectorSchema, body)
    if ('error' in parsed) return badRequest(parsed.error)

    const { data: connector, error: connectorError } = await supabaseAdmin
      .from(TABLES.custom_connectors)
      .select('id, org_id, base_url, auth_type, operations, status')
      .eq('id', params.id)
      .eq('org_id', ctx.orgId)
      .maybeSingle()

    if (connectorError) return serverError('Failed to load connector')
    if (!connector) return notFound('Connector not found')
    if (connector.status !== 'published') return badRequest('Connector must be published before execution')

    const operations = Array.isArray(connector.operations) ? connector.operations as Array<Record<string, unknown>> : []
    const operation = operations.find(item => item.key === parsed.data.operation)
    if (!operation) return badRequest('Operation not found')

    const input = parsed.data.input || {}
    let targetUrl: string
    try {
      targetUrl = resolveCustomConnectorTarget(String(connector.base_url), String(operation.path || ''), input)
    } catch {
      return badRequest('Connector operation URL is invalid or not allowed')
    }

    const credentialId = parsed.data.credentialId
    if (connector.auth_type !== 'none' && !credentialId) return badRequest('A credential is required for this connector')
    if (connector.auth_type === 'none' && credentialId) return badRequest('This connector does not use credentials')

    let credential: Record<string, unknown> = {}
    if (credentialId) {
      const { data: row, error: credentialError } = await supabaseAdmin
        .from(TABLES.credentials)
        .select('encrypted_data, auth_type, projects!inner(org_id)')
        .eq('id', credentialId)
        .eq('projects.org_id', ctx.orgId)
        .maybeSingle()

      if (credentialError) return serverError('Failed to load connector credential')
      if (!row) return badRequest('Credential not found')
      if (row.auth_type !== connector.auth_type) return badRequest('Credential authentication type does not match this connector')
      try {
        credential = await decryptCredentialAsync(String(row.encrypted_data || ''))
      } catch {
        return serverError('Failed to decrypt connector credential')
      }
    }

    const headers: Record<string, string> = { Accept: 'application/json' }
    if (connector.auth_type === 'api_key') {
      const key = credential.api_key || credential.apiKey
      if (!key) return badRequest('The selected credential has no API key')
      headers['X-API-Key'] = String(key)
    } else if (connector.auth_type === 'bearer_token') {
      const token = credential.access_token || credential.token
      if (!token) return badRequest('The selected credential has no bearer token')
      headers.Authorization = `Bearer ${String(token)}`
    } else if (connector.auth_type === 'basic_auth') {
      if (!credential.username || !credential.password) return badRequest('The selected credential requires a username and password')
      headers.Authorization = `Basic ${Buffer.from(`${credential.username}:${credential.password}`).toString('base64')}`
    } else if (connector.auth_type !== 'none') {
      return badRequest('Unsupported connector authentication type')
    }

    const method = String(operation.method || 'GET').toUpperCase()
    if (!['GET', 'POST', 'PUT', 'PATCH', 'DELETE'].includes(method)) return badRequest('Unsupported connector HTTP method')
    const pathParameters = new Set(getCustomConnectorPathParameters(String(operation.path || '')))
    const requestInput = Object.fromEntries(Object.entries(input).filter(([key]) => !pathParameters.has(key)))
    let requestUrl = targetUrl
    const init: RequestInit = { method, headers, redirect: 'manual' }
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS)
    init.signal = controller.signal

    try {
      if (['GET', 'DELETE'].includes(method)) {
        const url = new URL(targetUrl)
        for (const [key, value] of Object.entries(requestInput)) {
          if (value === undefined || value === null) continue
          if (typeof value === 'object') return badRequest(`Query parameter "${key}" must be a scalar value`)
          url.searchParams.set(key, String(value))
        }
        requestUrl = url.toString()
      } else {
        headers['Content-Type'] = 'application/json'
        init.body = JSON.stringify(requestInput)
      }

      // Resolves once, validates every answer and connects to that exact IP (no DNS rebinding).
      let response: Response
      try { response = await safeFetch(requestUrl, init) }
      catch (error) {
        if (error instanceof UnsafeUrlError) return badRequest('Connector target is not allowed')
        throw error
      }
      if (response.status >= 300 && response.status < 400) return gatewayFailure('Connector redirects are not followed for authenticated requests')
      const data = await readBoundedData(response)
      if (!response.ok) return gatewayFailure(`Connector request failed (${response.status})`)
      return ok({ status: response.status, data })
    } catch (error) {
      if (controller.signal.aborted) return gatewayFailure('Connector request timed out')
      return serverError('Connector execution failed')
    } finally {
      clearTimeout(timer)
    }
  },
})

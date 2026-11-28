/**
 * OpenAPI + cURL parser — Gap #1 item 1: "Generic HTTP/OpenAPI Node".
 *
 * "Make your custom-api node best-in-class. Allow users to paste any
 * Swagger/OpenAPI spec or cURL command and auto-generate a typed,
 * authenticated node on the fly."
 *
 * Source-level contract tests for the parser service and the new
 * import route. Pure-function unit tests for the parsers live in
 * 248-openapi-curl-parser-unit.test.ts.
 */

import { describe, expect, it } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const ROOT = process.cwd()

function readSource(rel: string): string {
  return readFileSync(join(ROOT, rel), 'utf8')
}

describe('openapi-curl-parser service — source contract', () => {
  const source = () => readSource('src/services/openapi-curl-parser.ts')

  it('exports parseOpenApiSpec, parseCurlCommand, and the result types', () => {
    const src = source()
    expect(src).toContain('export function parseOpenApiSpec')
    expect(src).toContain('export function parseCurlCommand')
    expect(src).toContain('export interface ParsedConnector')
    expect(src).toContain('export interface ParsedOperation')
    expect(src).toContain('export type ParseResult')
  })

  it('exports the size bounds (OPENAPI_MAX_BYTES, CURL_MAX_BYTES, OPENAPI_MAX_OPERATIONS)', () => {
    const src = source()
    expect(src).toContain('export const OPENAPI_MAX_BYTES')
    expect(src).toContain('export const CURL_MAX_BYTES')
    expect(src).toContain('export const OPENAPI_MAX_OPERATIONS')
  })

  it('bounds the OpenAPI spec at 1 MB', () => {
    expect(source()).toContain('MAX_OPENAPI_BYTES = 1 * 1024 * 1024')
  })

  it('bounds the cURL command at 64 KB', () => {
    expect(source()).toContain('MAX_CURL_BYTES = 64 * 1024')
  })

  it('bounds the operations at 50 per spec', () => {
    expect(source()).toContain('MAX_OPERATIONS = 50')
  })

  it('parseOpenApiSpec detects YAML and returns a clear error', () => {
    expect(source()).toContain('YAML specs are not supported')
  })

  it('parseOpenApiSpec supports both OpenAPI 3.x and Swagger 2.0', () => {
    const src = source()
    expect(src).toContain('isSwagger2 = typeof spec_obj.swagger ===')
    expect(src).toContain('isOpenApi3 = typeof spec_obj.openapi ===')
  })

  it('parseOpenApiSpec extracts the base URL from servers (OpenAPI 3) or host+basePath (Swagger 2)', () => {
    const src = source()
    expect(src).toContain('spec_obj.servers')
    expect(src).toContain('spec_obj.host')
    expect(src).toContain('spec_obj.basePath')
  })

  it('parseOpenApiSpec resolves auth type from securitySchemes/securityDefinitions', () => {
    const src = source()
    expect(src).toContain('resolveOpenApiAuthType')
    expect(src).toContain('securityDefinitions')
    expect(src).toContain('securitySchemes')
  })

  it('parseOpenApiSpec maps bearer → bearer_token, basic → basic_auth, apiKey → api_key', () => {
    const src = source()
    expect(src).toContain("'bearer'")
    expect(src).toContain("'basic'")
    expect(src).toContain("'apiKey'")
  })

  it('parseOpenApiSpec maps OpenAPI types (integer, number, boolean, array, object, string)', () => {
    const src = source()
    expect(src).toContain('function mapOpenApiType')
    expect(src).toContain("case 'integer'")
    expect(src).toContain("case 'boolean'")
    expect(src).toContain("case 'array'")
  })

  it('parseCurlCommand supports -X, -H, -d, --data, --data-raw, -u, --url', () => {
    const src = source()
    expect(src).toContain("tok === '-X' || tok === '--request'")
    expect(src).toContain("tok === '-H' || tok === '--header'")
    expect(src).toContain("tok === '-d' || tok === '--data' || tok === '--data-raw' || tok === '--data-binary'")
    expect(src).toContain("tok === '-u' || tok === '--user'")
    expect(src).toContain("tok === '--url'")
  })

  it('parseCurlCommand strips auth headers from the operations array (never stored)', () => {
    const src = source()
    // The auth headers are NOT added to inputSchema; only header_<name>
    // for non-auth headers.
    expect(src).toContain("if (key === 'content-type' || key === 'authorization') continue")
  })

  it('parseCurlCommand determines auth type from -u and Authorization header', () => {
    const src = source()
    expect(src).toContain('if (basicAuth) {')
    expect(src).toContain("authType = 'basic_auth'")
    expect(src).toContain("auth.toLowerCase().startsWith('bearer ')")
    expect(src).toContain("auth.toLowerCase().startsWith('basic ')")
  })

  it('parseCurlCommand parses JSON body into typed input params when content-type is JSON', () => {
    const src = source()
    expect(src).toContain("contentType.includes('application/json')")
    expect(src).toContain('JSON.parse(body)')
    expect(src).toContain("inputSchema[name] = typeof value === 'number' ? 'number' : typeof value === 'boolean' ? 'boolean' : 'string'")
  })

  it('parseCurlCommand treats -d as POST when method is GET', () => {
    expect(source()).toContain("if (method === 'GET') method = 'POST' // -d implies POST")
  })

  it('parseCurlCommand rejects URLs that are not http/https', () => {
    expect(source()).toContain('cURL URL must use http or https')
  })

  it('both parsers use a shell-style tokenizer that respects single and double quotes', () => {
    expect(source()).toContain('function tokenizeCurl')
  })

  it('slugify produces lowercase kebab-case keys', () => {
    expect(source()).toContain("function slugify(value: string): string {")
  })
})

describe('POST /api/v1/custom-connectors/import — route contract', () => {
  const source = () => readSource('src/app/api/v1/custom-connectors/import/route.ts')

  it('uses the shared handler wrapper and exports POST', () => {
    const src = source()
    expect(src).toContain('const handlers = createHandlers({')
    expect(src).toContain('export const { POST } = handlers')
  })

  it('gates to owner/admin only', () => {
    expect(source()).toContain("requireOrgRole(ctx, ['owner', 'admin'])")
  })

  it('bounds the request body to 2 MB', () => {
    expect(source()).toContain('readBoundedRequestJson(req, MAX_BODY_BYTES)')
    expect(source()).toContain('MAX_BODY_BYTES = 2 * 1024 * 1024')
  })

  it('validates source ∈ {openapi, curl}', () => {
    expect(source()).toContain("'source must be one of: openapi, curl'")
  })

  it('requires spec when source=openapi, curl when source=curl', () => {
    const src = source()
    expect(src).toContain("'spec is required when source=openapi'")
    expect(src).toContain("'curl is required when source=curl'")
  })

  it('delegates to parseOpenApiSpec or parseCurlCommand based on source', () => {
    const src = source()
    expect(src).toContain('parseOpenApiSpec(input)')
    expect(src).toContain('parseCurlCommand(input)')
  })

  it('validates the parsed base URL via validateCustomConnectorBaseUrl', () => {
    expect(source()).toContain('validateCustomConnectorBaseUrl(connector.baseUrl)')
  })

  it('validates the parsed manifest via validateConnectorManifest', () => {
    expect(source()).toContain('validateConnectorManifest(')
  })

  it('checks for a unique key conflict (org + key) before insert', () => {
    const src = source()
    expect(src).toContain("from(TABLES.custom_connectors)")
    expect(src).toContain(".eq('key', connector.key)")
  })

  it('returns a clear badRequest on a key conflict', () => {
    expect(source()).toContain('A connector with key')
  })

  it('inserts the connector with status=draft and created_by=ctx.userId', () => {
    const src = source()
    expect(src).toContain("status: 'draft'")
    expect(src).toContain('created_by: ctx.userId')
  })

  it('returns the connector, source, warnings, and truncated flag', () => {
    const src = source()
    expect(src).toContain('connector: data')
    expect(src).toContain('source,')
    expect(src).toContain('warnings:')
    expect(src).toContain('truncated: connector.truncated === true')
  })

  it('uses a UUID-based id (cc-<uuid>) to avoid collisions', () => {
    expect(source()).toContain("const id = `cc-${crypto.randomUUID()}`")
  })
})

describe('OpenAPI inventory — import route', () => {
  it('declares the new import route', () => {
    const spec = JSON.parse(readSource('src/app/api/v1/docs/openapi.generated.json'))
    expect(spec.paths['/api/v1/custom-connectors/import']).toBeDefined()
    expect(spec.paths['/api/v1/custom-connectors/import'].post).toBeDefined()
  })
})

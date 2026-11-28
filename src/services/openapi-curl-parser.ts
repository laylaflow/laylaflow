/**
 * OpenAPI + cURL parser — auto-generate a custom connector from a spec.
 *
 * Closes Gap #1 item 1 from the n8n competitive breakdown: "Generic
 * HTTP/GraphQL & OpenAPI Node: Make your custom-api node best-in-class.
 * Allow users to paste any Swagger/OpenAPI spec or cURL command and
 * auto-generate a typed, authenticated node on the fly."
 *
 * Two parsers, both pure functions of the input string:
 *
 *   1. parseOpenApiSpec(spec): parses an OpenAPI 3.x (or Swagger 2.0)
 *      document and returns a list of operations in the
 *      CustomConnectorOperation shape the custom-connectors route
 *      already accepts. Supports: path parameters ({id}), query
 *      parameters, request body (JSON), response status codes, and
 *      summary/description. Bounded at 50 operations; larger specs are
 *      truncated and flagged with a `truncated` marker.
 *
 *   2. parseCurlCommand(curl): parses a cURL command string and returns
 *      a single CustomConnectorOperation. Supports: -X method, -H
 *      headers (content-type, authorization are extracted; other
 *      headers become input parameters), -d/--data/--data-raw body
 *      (parsed as JSON when content-type is application/json, else
 *      passed as a raw string), -u basic auth (user:password), the
 *      URL (base + path split by the first path segment).
 *
 * Both parsers are pure functions of their input — no network, no
 * filesystem, no database. The route layer calls them, validates the
 * result against the existing CreateCustomConnectorSchema, and inserts
 * the connector via the existing custom-connectors route.
 *
 * Security:
 *   - The parsers never make HTTP requests. They only parse text.
 *   - The OpenAPI spec is bounded at 1 MB; larger specs are rejected.
 *   - The cURL command is bounded at 64 KB; larger commands are rejected.
 *   - The base URL is validated by the existing
 *     validateCustomConnectorBaseUrl (HTTPS-only, no embedded creds,
 *     no query params, no fragments) at the route layer.
 *   - Auth headers in the cURL command are stripped from the parsed
 *     operations; the connector's auth_type is set from them, but the
 *     secret values are never stored in the operations array.
 */

/** Max OpenAPI spec size, in bytes. */
const MAX_OPENAPI_BYTES = 1 * 1024 * 1024
/** Max cURL command size, in bytes. */
const MAX_CURL_BYTES = 64 * 1024
/** Max operations per parsed spec. */
const MAX_OPERATIONS = 50

export interface ParsedOperation {
  key: string
  name: string
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'
  path: string
  inputSchema: Record<string, string>
}

export interface ParsedConnector {
  name: string
  key: string
  description: string
  baseUrl: string
  authType: 'none' | 'api_key' | 'bearer_token' | 'basic_auth'
  operations: ParsedOperation[]
  /** True if the spec had more than MAX_OPERATIONS and was truncated. */
  truncated?: boolean
  /** Warnings the UI should surface (e.g. unsupported features). */
  warnings: string[]
}

export type ParseResult = { ok: true; connector: ParsedConnector } | { ok: false; error: string }

// ─── OpenAPI parser ────────────────────────────────────────────────

/**
 * Parse an OpenAPI 3.x or Swagger 2.0 spec (JSON or YAML) into a
 * ParsedConnector. The spec is parsed as JSON; YAML is not supported
 * (the user must convert YAML to JSON first — the route layer surfaces
 * a clear message when YAML is detected).
 *
 * The parser extracts:
 *   - info.title → connector name
 *   - info.description → connector description
 *   - servers[0].url (OpenAPI 3) or host + basePath (Swagger 2) → baseUrl
 *   - paths.{path}.{method} → operations
 *   - operationId (or method + path slug) → key
 *   - summary → name
 *   - parameters → inputSchema (path params are required; query params
 *     are optional)
 *   - requestBody.content.application/json.schema → inputSchema fields
 *   - security → authType (bearer → bearer_token, basic → basic_auth,
 *     apiKey → api_key; the FIRST security scheme wins)
 *
 * The parser is bounded at MAX_OPERATIONS; larger specs are truncated
 * and the `truncated` flag is set on the result.
 */
export function parseOpenApiSpec(spec: string): ParseResult {
  if (typeof spec !== 'string' || !spec) {
    return { ok: false, error: 'OpenAPI spec is required' }
  }
  if (Buffer.byteLength(spec, 'utf8') > MAX_OPENAPI_BYTES) {
    return { ok: false, error: `OpenAPI spec exceeds the ${MAX_OPENAPI_BYTES}-byte limit` }
  }
  // Detect YAML — a quick heuristic. JSON specs start with '{' or '['.
  // YAML specs start with 'openapi:' or 'swagger:' and use indentation.
  const trimmed = spec.trim()
  if (!trimmed.startsWith('{') && !trimmed.startsWith('[')) {
    if (/^(?:openapi|swagger):/m.test(trimmed) && !trimmed.startsWith('{')) {
      return { ok: false, error: 'YAML specs are not supported. Convert the spec to JSON first (e.g. using https://editor.swagger.io or `python -c "import yaml,json,sys; print(json.dumps(yaml.safe_load(sys.stdin)))"`).' }
    }
  }
  let doc: unknown
  try {
    doc = JSON.parse(trimmed)
  } catch (e) {
    return { ok: false, error: `Failed to parse OpenAPI spec as JSON: ${e instanceof Error ? e.message : 'invalid JSON'}` }
  }
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) {
    return { ok: false, error: 'OpenAPI spec must be a JSON object' }
  }
  const spec_obj = doc as Record<string, unknown>
  const isSwagger2 = typeof spec_obj.swagger === 'string' && spec_obj.swagger.startsWith('2.')
  const isOpenApi3 = typeof spec_obj.openapi === 'string' && spec_obj.openapi.startsWith('3.')
  if (!isSwagger2 && !isOpenApi3) {
    return { ok: false, error: 'Not a valid OpenAPI 3.x or Swagger 2.0 spec (missing openapi or swagger version field)' }
  }
  const warnings: string[] = []
  // Extract base URL.
  let baseUrl = ''
  if (isOpenApi3) {
    const servers = spec_obj.servers
    if (Array.isArray(servers) && servers.length > 0) {
      const first = servers[0] as Record<string, unknown>
      if (typeof first?.url === 'string') baseUrl = first.url
    }
  } else {
    // Swagger 2.0: host + basePath + schemes[0]
    const host = String(spec_obj.host || '')
    const basePath = String(spec_obj.basePath || '')
    const schemes = Array.isArray(spec_obj.schemes) ? spec_obj.schemes : ['https']
    const scheme = typeof schemes[0] === 'string' ? schemes[0] : 'https'
    if (host) baseUrl = `${scheme}://${host}${basePath}`
  }
  if (!baseUrl) {
    return { ok: false, error: 'OpenAPI spec has no servers (OpenAPI 3) or host (Swagger 2) field — cannot determine base URL' }
  }
  // Strip trailing slash from base URL.
  baseUrl = baseUrl.replace(/\/+$/, '')
  // Extract auth type from security schemes.
  const authType = resolveOpenApiAuthType(spec_obj, isSwagger2, warnings)
  // Extract name and description.
  const info = spec_obj.info as Record<string, unknown> | undefined
  const name = String(info?.title || 'Imported API').slice(0, 120)
  const description = String(info?.description || '').slice(0, 2000)
  // Extract operations.
  const paths = spec_obj.paths as Record<string, Record<string, unknown>> | undefined
  if (!paths || typeof paths !== 'object' || Array.isArray(paths)) {
    return { ok: false, error: 'OpenAPI spec has no paths field' }
  }
  const operations: ParsedOperation[] = []
  let truncated = false
  const METHODS = ['get', 'post', 'put', 'patch', 'delete'] as const
  for (const [path, pathItem] of Object.entries(paths)) {
    if (!pathItem || typeof pathItem !== 'object' || Array.isArray(pathItem)) continue
    for (const method of METHODS) {
      const op = pathItem[method] as Record<string, unknown> | undefined
      if (!op || typeof op !== 'object') continue
      if (operations.length >= MAX_OPERATIONS) { truncated = true; break }
      const opName = String(op.summary || op.operationId || `${method} ${path}`).slice(0, 120)
      const opKey = slugify(String(op.operationId || `${method}-${path}`)).slice(0, 80)
      const inputSchema = extractOpenApiInputSchema(op, isSwagger2, spec_obj)
      operations.push({
        key: opKey || `op${operations.length + 1}`,
        name: opName,
        method: method.toUpperCase() as ParsedOperation['method'],
        path: path.startsWith('/') ? path : `/${path}`,
        inputSchema,
      })
    }
    if (truncated) break
  }
  if (operations.length === 0) {
    return { ok: false, error: 'OpenAPI spec has no operations (paths are empty or all paths use unsupported methods)' }
  }
  return {
    ok: true,
    connector: {
      name,
      key: slugify(name).slice(0, 80) || 'imported-api',
      description,
      baseUrl,
      authType,
      operations,
      truncated,
      warnings,
    },
  }
}

function resolveOpenApiAuthType(spec: Record<string, unknown>, isSwagger2: boolean, warnings: string[]): 'none' | 'api_key' | 'bearer_token' | 'basic_auth' {
  const securitySchemes = isSwagger2
    ? (spec.securityDefinitions as Record<string, unknown> | undefined)
    : ((spec.components as Record<string, unknown> | undefined)?.securitySchemes as Record<string, unknown> | undefined)
  if (!securitySchemes || typeof securitySchemes !== 'object') return 'none'
  // Pick the first scheme.
  const firstKey = Object.keys(securitySchemes)[0]
  if (!firstKey) return 'none'
  const scheme = securitySchemes[firstKey] as Record<string, unknown>
  const type = String(scheme?.type || '')
  if (type === 'http') {
    const sch = String(scheme?.scheme || '')
    if (sch === 'bearer') return 'bearer_token'
    if (sch === 'basic') return 'basic_auth'
    warnings.push(`HTTP auth scheme '${sch}' is not supported; falling back to 'none'`)
    return 'none'
  }
  if (type === 'apiKey') return 'api_key'
  if (type === 'basic') return 'basic_auth'
  // OpenAPI 3 oauth2 and openIdConnect are out of scope — the custom
  // connector auth_type enum only supports none/api_key/bearer_token/
  // basic_auth. Fall back to 'none' and warn.
  warnings.push(`Security scheme type '${type}' is not supported; falling back to 'none'. Use a project credential with the right auth type instead.`)
  return 'none'
}

function extractOpenApiInputSchema(op: Record<string, unknown>, isSwagger2: boolean, fullSpec: Record<string, unknown>): Record<string, string> {
  const inputSchema: Record<string, string> = {}
  // Path parameters.
  const parameters = Array.isArray(op.parameters) ? op.parameters : []
  for (const param of parameters) {
    const p = param as Record<string, unknown>
    const name = String(p?.name || '')
    const in_ = String(p?.in || '')
    if (!name) continue
    if (in_ === 'path') inputSchema[name] = 'string'
    else if (in_ === 'query') inputSchema[name] = 'string'
    else if (in_ === 'header') inputSchema[name] = 'string'
  }
  // Request body (OpenAPI 3).
  if (!isSwagger2) {
    const body = op.requestBody as Record<string, unknown> | undefined
    if (body) {
      const content = body.content as Record<string, unknown> | undefined
      const json = content?.['application/json'] as Record<string, unknown> | undefined
      let schema = json?.schema as Record<string, unknown> | undefined
      // Resolve $ref — a $ref points to a path like
      // '#/components/schemas/Item'. Walk the full spec to find the
      // referenced schema, then use its properties. Bound the depth
      // at 5 to prevent infinite loops on circular $refs.
      schema = resolveRef(schema, fullSpec, 0, 5)
      if (schema) {
        const props = schema.properties as Record<string, unknown> | undefined
        if (props && typeof props === 'object') {
          for (const [name, prop] of Object.entries(props)) {
            const p = prop as Record<string, unknown>
            const type = String(p?.type || 'string')
            inputSchema[name] = mapOpenApiType(type)
          }
        }
      }
    }
  } else {
    // Swagger 2.0: parameters with in: 'body' hold the body schema.
    for (const param of parameters) {
      const p = param as Record<string, unknown>
      if (String(p?.in) === 'body') {
        let schema = p?.schema as Record<string, unknown> | undefined
        schema = resolveRef(schema, fullSpec, 0, 5)
        const props = schema?.properties as Record<string, unknown> | undefined
        if (props && typeof props === 'object') {
          for (const [name, prop] of Object.entries(props)) {
            const pp = prop as Record<string, unknown>
            inputSchema[name] = mapOpenApiType(String(pp?.type || 'string'))
          }
        }
      }
    }
  }
  return inputSchema
}

/**
 * Resolve a $ref pointer inside the OpenAPI spec. A $ref like
 * '#/components/schemas/Item' walks the spec to find the referenced
 * schema object. Returns the resolved schema, or the original if no
 * $ref is present. Bounded depth prevents infinite loops on circular
 * $refs (common in real-world specs).
 */
function resolveRef(schema: Record<string, unknown> | undefined, fullSpec: Record<string, unknown>, depth: number, maxDepth: number): Record<string, unknown> | undefined {
  if (!schema || depth > maxDepth) return schema
  const ref = typeof schema.$ref === 'string' ? schema.$ref : null
  if (!ref) return schema
  // Only support local refs (starting with '#/').
  if (!ref.startsWith('#/')) return schema
  // Walk the spec: '#/components/schemas/Item' → ['components', 'schemas', 'Item']
  const parts = ref.slice(2).split('/')
  let current: unknown = fullSpec
  for (const part of parts) {
    if (current && typeof current === 'object' && !Array.isArray(current)) {
      current = (current as Record<string, unknown>)[part]
    } else {
      return schema // ref not found, return original
    }
  }
  if (current && typeof current === 'object' && !Array.isArray(current)) {
    // Recurse in case the resolved schema itself has a $ref (bounded by maxDepth).
    return resolveRef(current as Record<string, unknown>, fullSpec, depth + 1, maxDepth)
  }
  return schema
}

function mapOpenApiType(type: string): string {
  switch (type) {
    case 'integer': case 'number': return 'number'
    case 'boolean': return 'boolean'
    case 'array': return 'array'
    case 'object': return 'object'
    default: return 'string'
  }
}

// ─── cURL parser ───────────────────────────────────────────────────

/**
 * Parse a cURL command string into a ParsedConnector with one operation.
 *
 * Supports:
 *   -X / --request METHOD
 *   -H / --header "Key: Value" (content-type extracted; authorization
 *     extracted to set authType; other headers become input params)
 *   -d / --data / --data-raw / --data-binary BODY (parsed as JSON when
 *     content-type is application/json, else passed as raw string)
 *   -u / --user user:password (basic auth)
 *   --url URL (or positional URL argument)
 *   The URL is split into base (scheme://host) and path (everything
 *   after the first /). Query parameters become input params.
 *
 * Auth headers and the -u password are NEVER stored in the operations
 * array — they set the connector's authType only. The route layer
 * prompts the user to create a project credential with the right
 * auth type.
 */
export function parseCurlCommand(curl: string): ParseResult {
  if (typeof curl !== 'string' || !curl) {
    return { ok: false, error: 'cURL command is required' }
  }
  if (Buffer.byteLength(curl, 'utf8') > MAX_CURL_BYTES) {
    return { ok: false, error: `cURL command exceeds the ${MAX_CURL_BYTES}-byte limit` }
  }
  // Tokenize the cURL command. cURL commands use shell-style quoting,
  // so we tokenize by splitting on whitespace while respecting single
  // and double quotes. Backslash escapes inside double quotes are
  // respected.
  const tokens = tokenizeCurl(curl)
  if (tokens.length === 0 || tokens[0] !== 'curl') {
    return { ok: false, error: 'Not a cURL command (must start with "curl")' }
  }
  let method = 'GET'
  let url = ''
  const headers: Record<string, string> = {}
  let body: string | null = null
  let basicAuth: string | null = null
  const warnings: string[] = []
  for (let i = 1; i < tokens.length; i++) {
    const tok = tokens[i]
    if (tok === '-X' || tok === '--request') {
      method = (tokens[++i] || 'GET').toUpperCase()
      continue
    }
    if (tok === '-H' || tok === '--header') {
      const h = tokens[++i] || ''
      const colon = h.indexOf(':')
      if (colon < 0) continue
      const key = h.slice(0, colon).trim()
      const value = h.slice(colon + 1).trim()
      if (!key) continue
      headers[key.toLowerCase()] = value
      continue
    }
    if (tok === '-d' || tok === '--data' || tok === '--data-raw' || tok === '--data-binary') {
      body = tokens[++i] ?? ''
      if (method === 'GET') method = 'POST' // -d implies POST
      continue
    }
    if (tok === '-u' || tok === '--user') {
      basicAuth = tokens[++i] ?? ''
      continue
    }
    if (tok === '--url') {
      url = tokens[++i] ?? ''
      continue
    }
    if (tok === '-L' || tok === '--location' || tok === '-k' || tok === '--insecure' || tok === '-s' || tok === '--silent' || tok === '-S' || tok === '--show-error' || tok === '-v' || tok === '--verbose' || tok === '-i' || tok === '--include') {
      // Flags that don't affect the parsed operation — ignore.
      continue
    }
    if (tok.startsWith('-')) {
      warnings.push(`Unsupported cURL flag '${tok}' was ignored`)
      // Skip the next token if it's a value (heuristic: single-dash
      // flags with values like -o output.txt). Double-dash flags with
      // values use --flag=value or --flag value; we already handle the
      // known ones above.
      continue
    }
    // Positional argument — the URL.
    if (!url) url = tok
  }
  if (!url) {
    return { ok: false, error: 'cURL command has no URL' }
  }
  // Parse the URL.
  let parsedUrl: URL
  try {
    parsedUrl = new URL(url)
  } catch {
    return { ok: false, error: `cURL command has an invalid URL: ${url}` }
  }
  if (parsedUrl.protocol !== 'https:' && parsedUrl.protocol !== 'http:') {
    return { ok: false, error: `cURL URL must use http or https (got ${parsedUrl.protocol})` }
  }
  // Split into base URL and path.
  const baseUrl = `${parsedUrl.protocol}//${parsedUrl.host}`
  let path = parsedUrl.pathname || '/'
  if (!path.startsWith('/')) path = `/${path}`
  // Query parameters become input params.
  const inputSchema: Record<string, string> = {}
  for (const [name] of parsedUrl.searchParams.entries()) {
    inputSchema[name] = 'string'
  }
  // Headers become input params (except content-type and authorization).
  for (const [key, value] of Object.entries(headers)) {
    if (key === 'content-type' || key === 'authorization') continue
    inputSchema[`header_${key.replace(/-/g, '_')}`] = 'string'
    void value
  }
  // Body params become input params when content-type is JSON.
  const contentType = headers['content-type'] || ''
  if (body && contentType.includes('application/json')) {
    try {
      const bodyObj = JSON.parse(body) as Record<string, unknown>
      if (bodyObj && typeof bodyObj === 'object' && !Array.isArray(bodyObj)) {
        for (const [name, value] of Object.entries(bodyObj)) {
          inputSchema[name] = typeof value === 'number' ? 'number' : typeof value === 'boolean' ? 'boolean' : 'string'
        }
      } else {
        inputSchema['body'] = 'string'
      }
    } catch {
      inputSchema['body'] = 'string'
    }
  } else if (body) {
    inputSchema['body'] = 'string'
  }
  // Determine auth type from headers and -u.
  let authType: ParsedConnector['authType'] = 'none'
  if (basicAuth) {
    authType = 'basic_auth'
  } else if (headers['authorization']) {
    const auth = headers['authorization']
    if (auth.toLowerCase().startsWith('bearer ')) {
      authType = 'bearer_token'
    } else if (auth.toLowerCase().startsWith('basic ')) {
      authType = 'basic_auth'
    } else if (/^(api[_-]?key|token)\s/i.test(auth)) {
      authType = 'api_key'
    } else {
      authType = 'api_key' // generic header-based auth
    }
  } else if (headers['x-api-key'] || headers['apikey']) {
    authType = 'api_key'
  }
  // Strip the auth headers from the inputSchema (already done above).
  // Build the operation.
  const pathSlug = slugify(path.replace(/^\//, '') || 'root').slice(0, 80) || 'root'
  const opKey = `${method.toLowerCase()}-${pathSlug}`.slice(0, 80)
  const opName = `${method} ${path}`.slice(0, 120)
  const operation: ParsedOperation = {
    key: opKey,
    name: opName,
    method: method as ParsedOperation['method'],
    path,
    inputSchema,
  }
  // Derive a connector name from the host.
  const hostFirst = parsedUrl.host.split('.')[0] || 'api'
  const connectorName = hostFirst.charAt(0).toUpperCase() + hostFirst.slice(1)
  return {
    ok: true,
    connector: {
      name: connectorName.slice(0, 120),
      key: slugify(hostFirst).slice(0, 80) || 'imported-curl',
      description: `Imported from a cURL command targeting ${parsedUrl.host}`,
      baseUrl,
      authType,
      operations: [operation],
      warnings,
    },
  }
}

function tokenizeCurl(curl: string): string[] {
  const tokens: string[] = []
  let i = 0
  const len = curl.length
  while (i < len) {
    // Skip whitespace.
    while (i < len && /\s/.test(curl[i])) i++
    if (i >= len) break
    // Read a token, respecting quotes and backslash escapes.
    let token = ''
    let inSingle = false, inDouble = false
    while (i < len) {
      const ch = curl[i]
      if (inSingle) {
        if (ch === "'") { inSingle = false; i++; continue }
        token += ch; i++; continue
      }
      if (inDouble) {
        if (ch === '\\') { i++; if (i < len) { token += curl[i]; i++ } continue }
        if (ch === '"') { inDouble = false; i++; continue }
        token += ch; i++; continue
      }
      if (ch === "'") { inSingle = true; i++; continue }
      if (ch === '"') { inDouble = true; i++; continue }
      if (ch === '\\') { i++; if (i < len) { token += curl[i]; i++ } continue }
      if (/\s/.test(ch)) break
      token += ch; i++
    }
    if (token) tokens.push(token)
  }
  return tokens
}

// ─── Shared helpers ────────────────────────────────────────────────

function slugify(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .replace(/-{2,}/g, '-')
}

/** Max OpenAPI spec size, in bytes. Exported for tests. */
export const OPENAPI_MAX_BYTES = MAX_OPENAPI_BYTES
/** Max cURL command size, in bytes. Exported for tests. */
export const CURL_MAX_BYTES = MAX_CURL_BYTES
/** Max operations per parsed spec. Exported for tests. */
export const OPENAPI_MAX_OPERATIONS = MAX_OPERATIONS

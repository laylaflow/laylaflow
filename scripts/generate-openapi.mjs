import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const apiRoot = path.join(root, 'src/app/api')
const output = path.join(apiRoot, 'v1/docs/openapi.generated.json')
const methodsAllowed = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS', 'HEAD']
const routes = []
function walk(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) walk(full)
    else if (entry.name === 'route.ts') routes.push(full)
  }
}
walk(apiRoot)
const uniqueRoutes = [...new Set(routes)]
const paths = {}
for (const file of uniqueRoutes) {
  const relative = path.relative(path.join(root, 'src/app'), path.dirname(file)).split(path.sep)
  const route = '/' + relative.map((part) => part.startsWith('[') && part.endsWith(']') ? `{${part.slice(1, -1)}}` : part).join('/')
  const source = fs.readFileSync(file, 'utf8')
  const methods = new Set()
  for (const match of source.matchAll(/export\s+(?:async\s+)?function\s+(GET|POST|PUT|PATCH|DELETE|OPTIONS|HEAD)\b/g)) methods.add(match[1])
  for (const match of source.matchAll(/export\s+(?:const|let)\s+(GET|POST|PUT|PATCH|DELETE|OPTIONS|HEAD)\s*=/g)) methods.add(match[1])
  for (const match of source.matchAll(/export\s+(?:const|let)\s+\{([^}]+)\}/g)) {
    for (const method of match[1].matchAll(/\b(GET|POST|PUT|PATCH|DELETE|OPTIONS|HEAD)\b/g)) methods.add(method[1])
  }
  if (!methods.size) continue
  const routeParts = relative.filter((part) => part !== '.')
  const tag = (routeParts[0] || 'API').replace(/^\[|\]$/g, '').replace(/-/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase())
  paths[route] ||= {}
  for (const method of methodsAllowed.filter((m) => methods.has(m))) {
    const operationId = `${method.toLowerCase()}_${route.replace(/[^a-zA-Z0-9]+/g, '_').replace(/^_|_$/g, '').replace(/[{}]/g, '')}`
    const publicRoute = route === '/api/v1/health' || route === '/api/v1/live' || route === '/api/v1/status' || route === '/api/auth' || route === '/api/openapi.json' || route === '/api/v1/oauth/callback' || route.startsWith('/api/webhooks/')
    const operation = {
      tags: [tag], summary: `${method} ${route}`, operationId,
      security: publicRoute ? [] : [{ bearerAuth: [] }],
      responses: {
        '200': { description: 'Successful response', content: { 'application/json': { schema: { $ref: '#/components/schemas/ApiSuccess' } } } },
        '400': { $ref: '#/components/responses/BadRequest' },
        '401': { $ref: '#/components/responses/Unauthorized' },
        '403': { $ref: '#/components/responses/Forbidden' },
        '500': { $ref: '#/components/responses/ServerError' },
      },
    }
    const params = [...route.matchAll(/\{([^}]+)\}/g)].map((m) => m[1])
    if (params.length) operation.parameters = params.map((name) => ({ name, in: 'path', required: true, schema: { type: 'string' } }))
    const conflictRoutes = new Set([
      '/api/v1/executions/{id}/replay',
      '/api/v1/executions/{id}/replay-step',
      '/api/v1/executions/{id}/resume',
      '/api/v1/ai/executions/debug',
      '/api/v1/ai/executions/incidents/{id}/apply',
      '/api/v1/ai/workflows/replay-step',
    ])
    if (method === 'POST' && conflictRoutes.has(route)) {
      operation.responses['409'] = { $ref: '#/components/responses/Conflict' }
    }
    if (route === '/api/v1/executions/{id}/replay' && method === 'POST') {
      operation.parameters = [
        ...(operation.parameters || []),
        {
          name: 'Idempotency-Key',
          in: 'header',
          required: false,
          description: 'Unique per deliberate replay. Reuse the same value when retrying an ambiguous request.',
          schema: { type: 'string', maxLength: 200 },
        },
      ]
    }
    if (['POST', 'PUT', 'PATCH'].includes(method) && !route.startsWith('/api/webhooks/')) {
      operation.requestBody = { required: true, content: { 'application/json': { schema: { type: 'object', additionalProperties: true } } } }
    }
    paths[route][method.toLowerCase()] = operation
  }
}
const tags = [...new Set(Object.values(paths).flatMap((operations) => Object.values(operations).map((operation) => operation.tags[0])))].sort()
const spec = {
  openapi: '3.0.3',
  info: { title: 'LaylaFlow API', version: '1.1.0', description: 'Generated from implemented Next.js route handlers. Generic request/response schemas are used where route-specific schemas have not yet been declared; inspect operation validation for exact fields.' },
  servers: [{ url: '/' }], tags: tags.map((name) => ({ name })), paths: Object.fromEntries(Object.entries(paths).sort(([a], [b]) => a.localeCompare(b))),
  components: {
    securitySchemes: { bearerAuth: { type: 'http', scheme: 'bearer', bearerFormat: 'JWT' } },
    schemas: {
      ApiSuccess: { type: 'object', description: 'Successful response; exact shape depends on operation.', additionalProperties: true },
      ApiError: { type: 'object', required: ['error'], properties: { error: { type: 'string' }, code: { type: 'string' }, details: { type: 'object', additionalProperties: true } } },
    },
    responses: Object.fromEntries(['BadRequest', 'Unauthorized', 'Forbidden', 'Conflict', 'ServerError'].map((name) => [name, {
      description: ({ BadRequest: 'Invalid request', Unauthorized: 'Authentication required', Forbidden: 'Insufficient permissions', Conflict: 'Operation conflicts with the current execution state', ServerError: 'Unexpected server error' })[name],
      content: { 'application/json': { schema: { $ref: '#/components/schemas/ApiError' } } },
    }])),
  },
}
const serialized = JSON.stringify(spec, null, 2) + '\n'
if (process.argv.includes('--check')) {
  if (!fs.existsSync(output) || fs.readFileSync(output, 'utf8') !== serialized) {
    console.error('OpenAPI generated file is stale. Run: bun run openapi:generate')
    process.exit(1)
  }
  console.log(`OpenAPI inventory is current: ${Object.keys(paths).length} paths, ${Object.values(paths).reduce((n, p) => n + Object.keys(p).length, 0)} operations.`)
} else {
  fs.writeFileSync(output, serialized)
  console.log(`Generated OpenAPI inventory: ${Object.keys(paths).length} paths, ${Object.values(paths).reduce((n, p) => n + Object.keys(p).length, 0)} operations.`)
}

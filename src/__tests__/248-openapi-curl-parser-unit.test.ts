/**
 * OpenAPI + cURL parser — pure-function unit tests.
 *
 * Exercises parseOpenApiSpec and parseCurlCommand against real spec
 * and cURL inputs. Pure functions, no database, no HTTP, no mocking.
 */

import { describe, expect, it } from 'bun:test'
import { parseOpenApiSpec, parseCurlCommand, OPENAPI_MAX_BYTES, CURL_MAX_BYTES, OPENAPI_MAX_OPERATIONS } from '@/services/openapi-curl-parser'

// ─── OpenAPI parser ─────────────────────────────────────────────────

describe('parseOpenApiSpec — OpenAPI 3', () => {
  const sampleSpec = JSON.stringify({
    openapi: '3.0.0',
    info: { title: 'Pet Store', description: 'A sample pet store API' },
    servers: [{ url: 'https://petstore.example.com/v1' }],
    paths: {
      '/pets': {
        get: {
          summary: 'List all pets',
          operationId: 'listPets',
          parameters: [{ name: 'limit', in: 'query', schema: { type: 'integer' } }],
        },
        post: {
          summary: 'Create a pet',
          operationId: 'createPet',
          requestBody: {
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    name: { type: 'string' },
                    tag: { type: 'string' },
                  },
                },
              },
            },
          },
        },
      },
      '/pets/{petId}': {
        get: {
          summary: 'Get a pet',
          operationId: 'showPetById',
          parameters: [{ name: 'petId', in: 'path', schema: { type: 'string' } }],
        },
      },
    },
    components: {
      securitySchemes: {
        bearerAuth: { type: 'http', scheme: 'bearer' },
      },
    },
  })

  it('parses the spec name and description', () => {
    const r = parseOpenApiSpec(sampleSpec)
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.connector.name).toBe('Pet Store')
    expect(r.connector.description).toBe('A sample pet store API')
  })

  it('derives a kebab-case key from the name', () => {
    const r = parseOpenApiSpec(sampleSpec)
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.connector.key).toBe('pet-store')
  })

  it('extracts the base URL from servers[0].url', () => {
    const r = parseOpenApiSpec(sampleSpec)
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.connector.baseUrl).toBe('https://petstore.example.com/v1')
  })

  it('extracts all three operations', () => {
    const r = parseOpenApiSpec(sampleSpec)
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.connector.operations).toHaveLength(3)
    expect(r.connector.operations.map(o => o.key)).toContain('listpets')
    expect(r.connector.operations.map(o => o.key)).toContain('createpet')
    expect(r.connector.operations.map(o => o.key)).toContain('showpetbyid')
  })

  it('maps query parameters to inputSchema', () => {
    const r = parseOpenApiSpec(sampleSpec)
    expect(r.ok).toBe(true)
    if (!r.ok) return
    const listOp = r.connector.operations.find(o => o.key === 'listpets')
    expect(listOp?.inputSchema.limit).toBe('string')
  })

  it('maps path parameters to inputSchema', () => {
    const r = parseOpenApiSpec(sampleSpec)
    expect(r.ok).toBe(true)
    if (!r.ok) return
    const showOp = r.connector.operations.find(o => o.key === 'showpetbyid')
    expect(showOp?.inputSchema.petId).toBe('string')
  })

  it('maps request body properties to inputSchema', () => {
    const r = parseOpenApiSpec(sampleSpec)
    expect(r.ok).toBe(true)
    if (!r.ok) return
    const createOp = r.connector.operations.find(o => o.key === 'createpet')
    expect(createOp?.inputSchema.name).toBe('string')
    expect(createOp?.inputSchema.tag).toBe('string')
  })

  it('resolves bearer auth from securitySchemes', () => {
    const r = parseOpenApiSpec(sampleSpec)
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.connector.authType).toBe('bearer_token')
  })
})

describe('parseOpenApiSpec — Swagger 2.0', () => {
  const swagger2Spec = JSON.stringify({
    swagger: '2.0',
    info: { title: 'Old API', description: 'A legacy API' },
    host: 'api.legacy.com',
    basePath: '/v1',
    schemes: ['https'],
    paths: {
      '/items': {
        get: {
          summary: 'List items',
          operationId: 'listItems',
          parameters: [{ name: 'q', in: 'query', type: 'string' }],
        },
      },
      '/items/{id}': {
        delete: {
          summary: 'Delete item',
          operationId: 'deleteItem',
          parameters: [{ name: 'id', in: 'path', type: 'string', required: true }],
        },
      },
    },
    securityDefinitions: {
      apiKey: { type: 'apiKey', name: 'X-API-Key', in: 'header' },
    },
  })

  it('parses the spec name from info.title', () => {
    const r = parseOpenApiSpec(swagger2Spec)
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.connector.name).toBe('Old API')
  })

  it('builds the base URL from host + basePath + schemes[0]', () => {
    const r = parseOpenApiSpec(swagger2Spec)
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.connector.baseUrl).toBe('https://api.legacy.com/v1')
  })

  it('extracts both operations', () => {
    const r = parseOpenApiSpec(swagger2Spec)
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.connector.operations).toHaveLength(2)
  })

  it('resolves apiKey auth from securityDefinitions', () => {
    const r = parseOpenApiSpec(swagger2Spec)
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.connector.authType).toBe('api_key')
  })
})

describe('parseOpenApiSpec — error handling', () => {
  it('returns an error for an empty spec', () => {
    const r = parseOpenApiSpec('')
    expect(r.ok).toBe(false)
    if (r.ok) return
    expect(r.error).toBe('OpenAPI spec is required')
  })

  it('returns an error for a YAML spec', () => {
    const yaml = 'openapi: 3.0.0\ninfo:\n  title: Test\n'
    const r = parseOpenApiSpec(yaml)
    expect(r.ok).toBe(false)
    if (r.ok) return
    expect(r.error).toContain('YAML specs are not supported')
  })

  it('returns an error for invalid JSON', () => {
    const r = parseOpenApiSpec('{not valid json')
    expect(r.ok).toBe(false)
    if (r.ok) return
    expect(r.error).toContain('Failed to parse OpenAPI spec as JSON')
  })

  it('returns an error for a spec without openapi or swagger version', () => {
    const r = parseOpenApiSpec(JSON.stringify({ info: { title: 'X' }, paths: {} }))
    expect(r.ok).toBe(false)
    if (r.ok) return
    expect(r.error).toContain('Not a valid OpenAPI 3.x or Swagger 2.0 spec')
  })

  it('returns an error for a spec without servers or host', () => {
    const r = parseOpenApiSpec(JSON.stringify({ openapi: '3.0.0', info: { title: 'X' }, paths: {} }))
    expect(r.ok).toBe(false)
    if (r.ok) return
    expect(r.error).toContain('cannot determine base URL')
  })

  it('returns an error for a spec with no paths', () => {
    const r = parseOpenApiSpec(JSON.stringify({ openapi: '3.0.0', info: { title: 'X' }, servers: [{ url: 'https://x.com' }] }))
    expect(r.ok).toBe(false)
    if (r.ok) return
    expect(r.error).toContain('no paths field')
  })

  it('returns an error for a spec with empty paths object', () => {
    const r = parseOpenApiSpec(JSON.stringify({ openapi: '3.0.0', info: { title: 'X' }, servers: [{ url: 'https://x.com' }], paths: {} }))
    expect(r.ok).toBe(false)
    if (r.ok) return
    expect(r.error).toContain('no operations')
  })

  it('returns an error for a spec with paths but no operations', () => {
    const r = parseOpenApiSpec(JSON.stringify({
      openapi: '3.0.0',
      info: { title: 'X' },
      servers: [{ url: 'https://x.com' }],
      paths: { '/items': {} },
    }))
    expect(r.ok).toBe(false)
    if (r.ok) return
    expect(r.error).toContain('no operations')
  })

  it('returns an error for an oversized spec', () => {
    const huge = JSON.stringify({ openapi: '3.0.0', info: { title: 'X' }, servers: [{ url: 'https://x.com' }], paths: {} }) + ' '.repeat(OPENAPI_MAX_BYTES + 1)
    const r = parseOpenApiSpec(huge)
    expect(r.ok).toBe(false)
    if (r.ok) return
    expect(r.error).toContain('exceeds the')
  })
})

describe('parseOpenApiSpec — truncation', () => {
  it('truncates at OPENAPI_MAX_OPERATIONS and sets the truncated flag', () => {
    const paths: Record<string, Record<string, unknown>> = {}
    for (let i = 0; i < OPENAPI_MAX_OPERATIONS + 5; i++) {
      paths[`/op${i}`] = { get: { summary: `Op ${i}`, operationId: `op${i}` } }
    }
    const spec = JSON.stringify({
      openapi: '3.0.0',
      info: { title: 'Big API' },
      servers: [{ url: 'https://big.example.com' }],
      paths,
    })
    const r = parseOpenApiSpec(spec)
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.connector.operations).toHaveLength(OPENAPI_MAX_OPERATIONS)
    expect(r.connector.truncated).toBe(true)
  })
})

// ─── cURL parser ───────────────────────────────────────────────────

describe('parseCurlCommand — basic', () => {
  it('parses a simple GET', () => {
    const r = parseCurlCommand('curl https://api.example.com/v1/users')
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.connector.baseUrl).toBe('https://api.example.com')
    expect(r.connector.operations[0].method).toBe('GET')
    expect(r.connector.operations[0].path).toBe('/v1/users')
  })

  it('parses -X POST', () => {
    const r = parseCurlCommand('curl -X POST https://api.example.com/v1/users')
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.connector.operations[0].method).toBe('POST')
  })

  it('treats -d as POST when method is GET', () => {
    const r = parseCurlCommand('curl -d \'{"name":"Alice"}\' https://api.example.com/v1/users -H "Content-Type: application/json"')
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.connector.operations[0].method).toBe('POST')
  })

  it('parses the host into a connector name', () => {
    const r = parseCurlCommand('curl https://api.example.com/v1/users')
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.connector.name).toBe('Api')
    expect(r.connector.key).toBe('api')
  })

  it('derives an operation key from method + path', () => {
    const r = parseCurlCommand('curl -X POST https://api.example.com/v1/users')
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.connector.operations[0].key).toBe('post-v1-users')
  })
})

describe('parseCurlCommand — headers', () => {
  it('parses content-type and authorization headers', () => {
    const cmd = 'curl -X POST https://api.example.com/v1/users -H "Content-Type: application/json" -H "Authorization: Bearer sk-test" -d \'{"name":"Alice"}\''
    const r = parseCurlCommand(cmd)
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.connector.authType).toBe('bearer_token')
  })

  it('parses basic auth from -u', () => {
    const cmd = 'curl -u alice:secret https://api.example.com/v1/users'
    const r = parseCurlCommand(cmd)
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.connector.authType).toBe('basic_auth')
  })

  it('parses non-auth headers into input params as header_<name>', () => {
    const cmd = 'curl -H "X-Custom-Header: value" https://api.example.com/v1/users'
    const r = parseCurlCommand(cmd)
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.connector.operations[0].inputSchema['header_x_custom_header']).toBe('string')
  })

  it('does NOT store auth headers in the operations array', () => {
    const cmd = 'curl -H "Authorization: Bearer sk-test" https://api.example.com/v1/users'
    const r = parseCurlCommand(cmd)
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.connector.operations[0].inputSchema['authorization']).toBeUndefined()
    expect(r.connector.operations[0].inputSchema['header_authorization']).toBeUndefined()
  })
})

describe('parseCurlCommand — body', () => {
  it('parses a JSON body into typed input params when content-type is JSON', () => {
    const cmd = 'curl -X POST https://api.example.com/v1/users -H "Content-Type: application/json" -d \'{"name":"Alice","age":30,"active":true}\''
    const r = parseCurlCommand(cmd)
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.connector.operations[0].inputSchema.name).toBe('string')
    expect(r.connector.operations[0].inputSchema.age).toBe('number')
    expect(r.connector.operations[0].inputSchema.active).toBe('boolean')
  })

  it('passes non-JSON body as a raw string param', () => {
    const cmd = 'curl -X POST https://api.example.com/v1/users -H "Content-Type: text/plain" -d "plain text body"'
    const r = parseCurlCommand(cmd)
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.connector.operations[0].inputSchema.body).toBe('string')
  })

  it('passes invalid JSON body as a raw string param', () => {
    const cmd = 'curl -X POST https://api.example.com/v1/users -H "Content-Type: application/json" -d \'not valid json\''
    const r = parseCurlCommand(cmd)
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.connector.operations[0].inputSchema.body).toBe('string')
  })
})

describe('parseCurlCommand — query parameters', () => {
  it('parses query parameters into input params', () => {
    const cmd = 'curl "https://api.example.com/v1/users?limit=10&offset=20"'
    const r = parseCurlCommand(cmd)
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.connector.operations[0].inputSchema.limit).toBe('string')
    expect(r.connector.operations[0].inputSchema.offset).toBe('string')
  })
})

describe('parseCurlCommand — error handling', () => {
  it('returns an error for an empty command', () => {
    const r = parseCurlCommand('')
    expect(r.ok).toBe(false)
    if (r.ok) return
    expect(r.error).toBe('cURL command is required')
  })

  it('returns an error for a non-cURL command', () => {
    const r = parseCurlCommand('wget https://example.com')
    expect(r.ok).toBe(false)
    if (r.ok) return
    expect(r.error).toContain('must start with "curl"')
  })

  it('returns an error for a command with no URL', () => {
    const r = parseCurlCommand('curl -X GET')
    expect(r.ok).toBe(false)
    if (r.ok) return
    expect(r.error).toContain('no URL')
  })

  it('returns an error for an invalid URL', () => {
    const r = parseCurlCommand('curl "not a url"')
    expect(r.ok).toBe(false)
    if (r.ok) return
    expect(r.error).toContain('invalid URL')
  })

  it('returns an error for a non-http/https URL', () => {
    const r = parseCurlCommand('curl "ftp://example.com/file"')
    expect(r.ok).toBe(false)
    if (r.ok) return
    expect(r.error).toContain('must use http or https')
  })

  it('returns an error for an oversized command', () => {
    const huge = 'curl https://api.example.com/v1/users -H "X-Huge: ' + 'a'.repeat(CURL_MAX_BYTES + 1) + '"'
    const r = parseCurlCommand(huge)
    expect(r.ok).toBe(false)
    if (r.ok) return
    expect(r.error).toContain('exceeds the')
  })
})

describe('parseCurlCommand — quoting', () => {
  it('respects single quotes', () => {
    const cmd = "curl -X POST 'https://api.example.com/v1/users' -H 'Content-Type: application/json' -d '{\"name\":\"Alice\"}'"
    const r = parseCurlCommand(cmd)
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.connector.operations[0].path).toBe('/v1/users')
    expect(r.connector.operations[0].inputSchema.name).toBe('string')
  })

  it('respects double quotes', () => {
    const cmd = 'curl -X POST "https://api.example.com/v1/users" -H "Content-Type: application/json" -d "{\\"name\\":\\"Alice\\"}"'
    const r = parseCurlCommand(cmd)
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.connector.operations[0].path).toBe('/v1/users')
    expect(r.connector.operations[0].inputSchema.name).toBe('string')
  })

  it('handles backslash escapes inside double quotes', () => {
    const cmd = 'curl -X POST "https://api.example.com/v1/users" -H "Content-Type: application/json" -d "{\\"name\\":\\"Alice\\"}"'
    const r = parseCurlCommand(cmd)
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.connector.operations[0].inputSchema.name).toBe('string')
  })

  it('handles multi-line commands with backslash continuation', () => {
    const cmd = `curl -X POST https://api.example.com/v1/users \\
      -H "Content-Type: application/json" \\
      -d '{"name":"Alice"}'`
    const r = parseCurlCommand(cmd)
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.connector.operations[0].path).toBe('/v1/users')
    expect(r.connector.operations[0].inputSchema.name).toBe('string')
  })
})

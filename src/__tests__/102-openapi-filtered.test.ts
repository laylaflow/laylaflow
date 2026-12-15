import { describe, expect, test } from 'bun:test'
import { GET, OPTIONS, ALLOWED_OPENAPI_PATHS, buildFilteredSpec } from '@/app/api/openapi.json/route'
import spec from '@/app/api/v1/docs/openapi.generated.json'

// /api/openapi.json: a filtered spec for ChatGPT Actions. Only the listed
// workflow, execution, approval and template routes may appear.

const url = 'https://app.test/api/openapi.json'
const req = (origin?: string) => new Request(url, { headers: origin ? { origin } : {} })

describe('/api/openapi.json', () => {
  test('returns a valid OpenAPI 3 document with only the allowed paths', async () => {
    const res = await GET(req())
    expect(res.status).toBe(200)
    const doc = await res.json() as { openapi: string; paths: Record<string, unknown>; servers: Array<{ url: string }> }
    expect(doc.openapi).toMatch(/^3\.0/)
    expect(Object.keys(doc.paths).sort()).toEqual([...ALLOWED_OPENAPI_PATHS].filter(p => (spec as any).paths[p]).sort())
    expect(doc.servers[0].url).toBe('https://app.test')
  })

  test('never lists admin, billing, token, credential or webhook routes', async () => {
    const doc = await (await GET(req())).json() as { paths: Record<string, unknown> }
    for (const path of Object.keys(doc.paths)) {
      expect(path).not.toMatch(/admin|billing|api-tokens|credentials|webhooks|integrations|members|settings/)
    }
  })

  test('every allowed path exists in the generated spec', () => {
    for (const path of ALLOWED_OPENAPI_PATHS) expect((spec as any).paths[path]).toBeDefined()
  })

  test('CORS is granted to chatgpt.com and openai.com only', async () => {
    expect((await GET(req('https://chatgpt.com'))).headers.get('access-control-allow-origin')).toBe('https://chatgpt.com')
    expect((await GET(req('https://openai.com'))).headers.get('access-control-allow-origin')).toBe('https://openai.com')
    expect((await GET(req('https://evil.example'))).headers.get('access-control-allow-origin')).toBeNull()
    expect((await GET(req())).headers.get('access-control-allow-origin')).toBeNull()
  })

  test('preflight answers 204 with CORS for the OpenAI origin', async () => {
    const res = await OPTIONS(req('https://chatgpt.com'))
    expect(res.status).toBe(204)
    expect(res.headers.get('access-control-allow-origin')).toBe('https://chatgpt.com')
    expect(res.headers.get('access-control-allow-headers')).toContain('Authorization')
  })

  test('buildFilteredSpec keeps the source components for bearer auth', () => {
    const out = buildFilteredSpec(spec as any, 'https://x.test')
    expect(out.components).toEqual((spec as any).components)
  })
})

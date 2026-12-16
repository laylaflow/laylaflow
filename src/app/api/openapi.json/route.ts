import { NextResponse } from 'next/server'
import spec from '@/app/api/v1/docs/openapi.generated.json'

/**
 * GET /api/openapi.json
 *
 * A filtered OpenAPI 3.0 document for ChatGPT Actions and similar tools. It
 * exposes only workflow building, execution, approval and template-catalog
 * endpoints. Admin, billing, token-management and credential routes are never
 * listed here. The document describes routes only and carries no tenant data;
 * every listed route still requires a bearer token.
 *
 * CORS is granted only to the OpenAI origins, so other sites cannot read it.
 */

export const ALLOWED_OPENAPI_PATHS = [
  '/api/v1/workflows',
  '/api/v1/workflows/{id}',
  '/api/v1/workflows/{id}/validate',
  '/api/v1/workflows/{id}/publish',
  '/api/v1/workflows/{id}/execute',
  '/api/v1/workflows/{id}/versions',
  '/api/v1/executions',
  '/api/v1/executions/{id}',
  '/api/v1/executions/{id}/cancel',
  '/api/v1/approvals',
  '/api/v1/approvals/{id}',
  '/api/v1/workflows/{id}/tests',
  '/api/v1/templates',
  '/api/v1/building-blocks',
  '/api/v1/data-stores',
  '/api/v1/data-stores/{id}',
  '/api/v1/data-stores/{id}/rows',
  '/api/v1/data-stores/{id}/import',
  '/api/v1/data-stores/{id}/export',
] as const

export const OPENAPI_CORS_ORIGINS = ['https://chatgpt.com', 'https://openai.com'] as const

type OpenApiDoc = {
  openapi: string
  info: Record<string, unknown>
  paths: Record<string, unknown>
  components?: Record<string, unknown>
  tags?: unknown[]
  servers?: unknown[]
}

function corsHeaders(origin: string | null): Record<string, string> {
  if (!origin || !(OPENAPI_CORS_ORIGINS as readonly string[]).includes(origin)) return { Vary: 'Origin' }
  return {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Methods': 'GET, OPTIONS',
    'Access-Control-Allow-Headers': 'Authorization, Content-Type',
    'Access-Control-Max-Age': '600',
    Vary: 'Origin',
  }
}

export function buildFilteredSpec(source: OpenApiDoc, origin: string): OpenApiDoc {
  const paths: Record<string, unknown> = {}
  for (const path of ALLOWED_OPENAPI_PATHS) {
    if (source.paths[path]) paths[path] = source.paths[path]
  }
  return {
    ...source,
    info: {
      ...source.info,
      title: 'LaylaFlow workflow API',
      description: 'Build, publish, run and approve LaylaFlow workflows. Authenticate with a bearer API token scoped to the workflows you selected.',
    },
    servers: [{ url: origin }],
    paths,
  }
}

export async function GET(request: Request) {
  const origin = new URL(request.url).origin
  const doc = buildFilteredSpec(spec as unknown as OpenApiDoc, origin)
  return NextResponse.json(doc, {
    headers: { ...corsHeaders(request.headers.get('origin')), 'Cache-Control': 'public, max-age=300' },
  })
}

export async function OPTIONS(request: Request) {
  return new NextResponse(null, { status: 204, headers: corsHeaders(request.headers.get('origin')) })
}

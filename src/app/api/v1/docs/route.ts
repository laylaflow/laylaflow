import { ok } from '@/lib/api-handler'
import spec from './openapi.generated.json'

/**
 * GET /api/v1/docs
 * Returns the generated OpenAPI inventory for implemented route handlers.
 * The generator runs in CI and rejects stale documentation.
 */
export async function GET() {
  return ok(spec)
}

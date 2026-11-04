/**
 * Safe `.single()` wrapper — returns `{ data: null, error: null }` when
 * PostgREST returns PGRST116 ("Results contain 0 rows") instead of throwing.
 *
 * Service-layer counterpart to the same helper in api-handler.ts.
 */
import { supabaseAdmin } from './db'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type SingleQuery = any

export async function safeSingle<T = Record<string, unknown>>(
  query: SingleQuery,
): Promise<{ data: T | null; error: Error | null }> {
  const result = await query.single()
  if (result.error && (result.error as Record<string, unknown>).code === 'PGRST116') {
    return { data: null, error: null }
  }
  return result as { data: T | null; error: Error | null }
}

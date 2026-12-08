import { describe, it, expect, afterEach } from 'bun:test'
import { readFileSync } from 'node:fs'
import { supabaseAdmin } from '@/lib/db'
import { installConnector } from '@/services/marketplace-service'

const realFrom = supabaseAdmin.from.bind(supabaseAdmin)
const realRpc = supabaseAdmin.rpc.bind(supabaseAdmin)
afterEach(() => { (supabaseAdmin as unknown as { from: unknown }).from = realFrom; (supabaseAdmin as unknown as { rpc: unknown }).rpc = realRpc })

function stub(rpcResult: () => Promise<{ error: { message: string } | null }>) {
  const calls: { name: string; args: unknown }[] = []
  const chain = (result: unknown) => {
    const c: Record<string, unknown> = {}
    for (const m of ['select', 'eq', 'insert']) c[m] = () => c
    c.maybeSingle = async () => ({ data: result, error: null })
    c.single = async () => ({ data: { id: 'conn-new' }, error: null })
    return c
  }
  ;(supabaseAdmin as unknown as { from: unknown }).from = (table: string) =>
    table === 'marketplace_listings' ? chain({ id: 'ml-1', key: 'acme', name: 'Acme', description: '', base_url: 'https://api.example.com', auth_type: 'api_key', operations: [] }) : chain(null)
  ;(supabaseAdmin as unknown as { rpc: unknown }).rpc = async (name: string, args: unknown) => { calls.push({ name, args }); return rpcResult() }
  return calls
}

describe('marketplace install count', () => {
  it('increments through the database function, once per install', async () => {
    const calls = stub(async () => ({ error: null }))
    const result = await installConnector({ listingId: 'ml-1', orgId: 'org-1', userId: 'u-1' })
    expect(result.success).toBe(true)
    expect(calls).toEqual([{ name: 'increment_install_count', args: { listing_id: 'ml-1' } }])
  })

  it('still reports the install as done when the count cannot be updated', async () => {
    stub(async () => ({ error: { message: 'function does not exist' } }))
    expect((await installConnector({ listingId: 'ml-1', orgId: 'org-1', userId: 'u-1' })).success).toBe(true)
    stub(async () => { throw new Error('network') })
    expect((await installConnector({ listingId: 'ml-1', orgId: 'org-1', userId: 'u-1' })).success).toBe(true)
  })

  it('the migration defines the function the code calls, for the service role only', () => {
    const sql = readFileSync('supabase/migrations/0106_marketplace_install_count.sql', 'utf8')
    expect(sql).toContain('function public.increment_install_count(listing_id text)')
    expect(sql).toContain('install_count = install_count + 1')
    expect(sql).toContain('revoke all on function public.increment_install_count(text) from public, anon, authenticated')
    expect(sql).toContain('grant execute on function public.increment_install_count(text) to service_role')
  })
})

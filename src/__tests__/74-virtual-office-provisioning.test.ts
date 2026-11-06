import { describe, expect, it } from 'bun:test'
import type { SupabaseClient } from '@supabase/supabase-js'
import { ensureVirtualOffice } from '@/lib/virtual-office'

// Columns that exist on public.virtual_offices (migration 0053). Selecting
// anything else makes PostgREST return an error, exactly like production.
const TABLE_COLUMNS = ['id', 'org_id', 'name', 'created_at', 'updated_at']

type Office = { id: string; org_id: string; name: string }
type Result = { data: Office | null; error: { message: string } | null }

function selectResult(columns: string, row: Office | null): Result {
  const unknown = columns.split(',').map(c => c.trim()).filter(c => !TABLE_COLUMNS.includes(c))
  if (unknown.length) return { data: null, error: { message: `column virtual_offices.${unknown[0]} does not exist` } }
  return { data: row, error: null }
}

function fakeClient(initial: Office | null, options: { upsertError?: string } = {}) {
  let office = initial
  const client = {
    from(table: string) {
      expect(table).toBe('virtual_offices')
      return {
        upsert(row: { org_id: string; name: string }) {
          return {
            select(columns: string) {
              return {
                async maybeSingle(): Promise<Result> {
                  if (options.upsertError) return { data: null, error: { message: options.upsertError } }
                  // ignoreDuplicates: an existing office yields no returned row.
                  if (office) return { data: null, error: null }
                  office = { id: 'office-1', org_id: row.org_id, name: row.name }
                  return selectResult(columns, office)
                },
              }
            },
          }
        },
        select(columns: string) {
          return {
            eq(_column: string, orgId: string) {
              return {
                async maybeSingle(): Promise<Result> {
                  return selectResult(columns, office && office.org_id === orgId ? office : null)
                },
              }
            },
          }
        },
      }
    },
  }
  return client as unknown as SupabaseClient
}

describe('ensureVirtualOffice', () => {
  it('creates the office on first use', async () => {
    const office = await ensureVirtualOffice(fakeClient(null), 'org-1')
    expect(office).toEqual({ id: 'office-1', org_id: 'org-1', name: 'Virtual Office' })
  })

  it('returns the existing office on later loads instead of failing', async () => {
    const existing = { id: 'office-9', org_id: 'org-1', name: 'Virtual Office' }
    const office = await ensureVirtualOffice(fakeClient(existing), 'org-1')
    expect(office).toEqual(existing)
  })

  it('is stable across repeated loads for the same organization', async () => {
    const client = fakeClient(null)
    const first = await ensureVirtualOffice(client, 'org-1')
    const second = await ensureVirtualOffice(client, 'org-1')
    const third = await ensureVirtualOffice(client, 'org-1')
    expect(second).toEqual(first)
    expect(third).toEqual(first)
  })

  it('propagates database errors', async () => {
    await expect(ensureVirtualOffice(fakeClient(null, { upsertError: 'boom' }), 'org-1')).rejects.toMatchObject({ message: 'boom' })
  })
})

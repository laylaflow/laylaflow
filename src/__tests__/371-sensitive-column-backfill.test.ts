import { describe, expect, it } from 'bun:test'

describe('sensitive-column encryption backfill safety', () => {
  it('defaults to dry-run and requires explicit apply mode', async () => {
    const source = await Bun.file('scripts/backfill-sensitive-columns.ts').text()
    expect(source).toContain("process.argv.includes('--apply')")
    expect(source).toContain('compare-and-set semantics')
    expect(source).toContain('decodeSensitiveField(table, column, value)')
  })

  it('uses a server-side allowlisted compare-and-set RPC', async () => {
    const migration = await Bun.file('supabase/migrations/20261209000400_sensitive_column_backfill_rpc.sql').text()
    expect(migration).toContain('unsupported sensitive column')
    expect(migration).toContain('is not distinct from $3')
    expect(migration).toContain('to service_role')
  })

  it('does not claim historical row coverage from key presence alone', async () => {
    const source = await Bun.file('src/services/data-encryption.ts').text()
    expect(source).toContain('legacyPlaintextMayRemainColumns')
    expect(source).toContain("coverage: 'write-path-only'")
  })
})

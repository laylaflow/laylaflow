#!/usr/bin/env bun
/**
 * Idempotently encrypt legacy plaintext values in wired sensitive JSONB columns.
 *
 * Default mode is dry-run. Pass --apply to persist. The database RPC uses
 * compare-and-set semantics so a concurrent application write is never
 * overwritten by a stale backfill read. Re-running is safe.
 */
import { supabaseAdmin } from '../src/lib/db'
import { SENSITIVE_COLUMNS, decodeSensitiveField, encodeSensitiveField, isEncrypted, isEncryptedWithCurrentDataKey } from '../src/services/data-encryption'

const BATCH_SIZE = 100
const APPLY = process.argv.includes('--apply')
const TARGETS = SENSITIVE_COLUMNS.filter(column => column.wired && !column.currentlyEncrypted)

type BackfillRow = { id: string; [key: string]: unknown }

function requireEncryptionKey(): void {
  if (!/^[0-9a-fA-F]{64}$/.test(process.env.DATA_ENCRYPTION_KEY || '')) {
    throw new Error('DATA_ENCRYPTION_KEY must be configured as a 32-byte hex string before backfill')
  }
}

async function backfillColumn(table: string, column: string) {
  let cursor: string | null = null
  const summary = { table, column, scanned: 0, alreadyCurrentKey: 0, previousKeyCandidates: 0, plaintextCandidates: 0, candidates: 0, updated: 0, skippedConcurrentChanges: 0 }

  while (true) {
    let query = supabaseAdmin.from(table)
      .select(`id,${column}`)
      .order('id', { ascending: true })
      .limit(BATCH_SIZE)
    if (cursor) query = query.gt('id', cursor)

    const { data, error } = await query
    if (error) throw new Error(`Could not read ${table}.${column} for backfill: ${error.message}`)
    const rows = (data || []) as unknown as BackfillRow[]
    if (rows.length === 0) break

    const pending: Array<{ id: string; expected: unknown; ciphertext: string }> = []
    for (const row of rows) {
      cursor = String(row.id)
      summary.scanned += 1
      const value = row[column]
      if (value === null || value === undefined) continue
      let plaintextValue: unknown = value
      if (isEncrypted(value)) {
        // Verify the tag/AAD and decrypt with the current + previous-key ring.
        // Old-key envelopes are candidates too: re-seal them with the current key.
        plaintextValue = decodeSensitiveField(table, column, value)
        if (isEncryptedWithCurrentDataKey(value)) {
          summary.alreadyCurrentKey += 1
          continue
        }
        summary.previousKeyCandidates += 1
      } else {
        summary.plaintextCandidates += 1
      }
      const ciphertext = encodeSensitiveField(table, column, plaintextValue)
      if (typeof ciphertext !== 'string' || !isEncryptedWithCurrentDataKey(ciphertext)) {
        throw new Error(`Encryption codec returned an invalid current-key envelope for ${table}.${column}`)
      }
      pending.push({ id: String(row.id), expected: value, ciphertext })
    }

    summary.candidates += pending.length
    if (APPLY && pending.length > 0) {
      const { data: result, error: writeError } = await supabaseAdmin.rpc('backfill_sensitive_column_batch', {
        p_table: table,
        p_column: column,
        p_rows: pending,
      })
      if (writeError) throw new Error(`Could not backfill ${table}.${column}: ${writeError.message}`)
      const row = Array.isArray(result) ? result[0] : result
      if (!row || !Number.isFinite(Number(row.updated_count)) || !Number.isFinite(Number(row.skipped_count))) {
        throw new Error(`Backfill RPC returned an invalid result for ${table}.${column}`)
      }
      summary.updated += Number(row.updated_count)
      summary.skippedConcurrentChanges += Number(row.skipped_count)
    }

    if (rows.length < BATCH_SIZE) break
  }

  return summary
}

async function main(): Promise<void> {
  requireEncryptionKey()
  const summaries = []
  for (const target of TARGETS) {
    summaries.push(await backfillColumn(target.table, target.column))
  }
  const totals = summaries.reduce((acc, item) => ({
    scanned: acc.scanned + item.scanned,
    candidates: acc.candidates + item.candidates,
    updated: acc.updated + item.updated,
    skippedConcurrentChanges: acc.skippedConcurrentChanges + item.skippedConcurrentChanges,
  }), { scanned: 0, candidates: 0, updated: 0, skippedConcurrentChanges: 0 })

  process.stdout.write(JSON.stringify({ mode: APPLY ? 'apply' : 'dry-run', batchSize: BATCH_SIZE, totals, columns: summaries }, null, 2) + '\n')
  if (!APPLY && totals.candidates > 0) {
    process.stdout.write('Dry-run only. Re-run with --apply after reviewing the counts and confirming a recent encrypted backup.\n')
  }
}

main().catch(error => {
  process.stderr.write(`Sensitive-column backfill failed: ${error instanceof Error ? error.message : 'unknown error'}\n`)
  process.exitCode = 1
})

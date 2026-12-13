/**
 * Data Store node — read and write the organization's persistent data stores
 * from inside a workflow: get, set, delete, list and increment. This is how
 * a workflow remembers state between runs (cursors, dedup lists, counters,
 * small lookup tables) without an external database.
 *
 * The store is resolved by name inside the SAME organization as the running
 * workflow (org comes from the execution context, never from node data), so
 * a node can never touch another tenant's store. `set` and `increment`
 * write data: the palette description points users at Human Approval when
 * the write matters.
 *
 * Strictly additive: a new module registered in node-executor-registry.ts.
 */

import { checkDataStoreWritable } from '@/lib/plan-limits'
import type { NodeExecutor, NodeExecutorInput, NodeExecutorOutput } from './node-executors/types'
import { matchRow } from '@/lib/data-store-query'
import {
  resolveStore,
  upsertStoreRow,
  incrementStoreRow,
  listStoreRows,
  listAllStoreRows,
  filterRowsByColumn,
  newRowKey,
  validateColumnName,
  deleteStoreRows,
  getStoreRow,
  deleteOldestStoreRow,
  createStoreIfMissing,
  validateStoreName,
  validateRowKey,
  validateRowValue,
  DATA_STORE_MAX_ROWS,
  DATA_STORE_DEFAULT_KEY_FIELD,
  getStoreKeyField,
} from './data-stores'
import { parseQueryConditions } from '@/lib/data-store-query'

// Standard names (shown in the canvas) plus the original names, which keep working for existing workflows.
const OPERATIONS = ['upsert_row', 'get_by_key', 'search_rows', 'increment_number', 'delete_row', 'get', 'set', 'delete', 'list', 'increment', 'add', 'update', 'find', 'query'] as const
// Each standard name runs the branch of the original name it replaces.
const OPERATION_ALIASES: Record<string, string> = {
  upsert_row: 'set',
  get_by_key: 'get',
  search_rows: 'query',
  increment_number: 'increment',
  delete_row: 'delete',
}
type Operation = 'get' | 'set' | 'delete' | 'list' | 'increment' | 'add' | 'update' | 'find' | 'query'

function isOperation(value: unknown): value is Operation {
  return typeof value === 'string' && (OPERATIONS as readonly string[]).includes(value)
}

function str(value: unknown): string {
  return typeof value === 'string' ? value : value === undefined || value === null ? '' : String(value)
}

export const dataStoreExecutor: NodeExecutor = {
  type: 'data_store',

  async execute(input: NodeExecutorInput): Promise<NodeExecutorOutput> {
    const startedAt = Date.now()
    const fail = (message: string, code?: string, retryable = false): NodeExecutorOutput => ({
      output: {},
      error: { message, code, retryable },
      durationMs: Date.now() - startedAt,
    })

    const orgId = typeof input.orgId === 'string' ? input.orgId : ''
    if (!orgId) return fail('A data store needs organization context to run', 'ORG_CONTEXT_REQUIRED')

    const data = input.node?.data ?? {}
    const requestedOperation = data.operation
    if (!isOperation(requestedOperation)) {
      return fail(`Choose an operation for this node: ${OPERATIONS.join(', ')}`, 'OPERATION_REQUIRED')
    }
    const operation = (OPERATION_ALIASES[requestedOperation] ?? requestedOperation) as Operation

    const storeName = str(data.storeName).trim()
    const nameCheck = validateStoreName(storeName)
    if (!nameCheck.ok) return fail(`Data store: ${nameCheck.reason}`, 'STORE_NAME_INVALID')
    let store = await resolveStore(orgId, { name: nameCheck.name })
    // A template that keeps its own log (e.g. "Replied comments") sets createIfMissing so it works on the first run.
    if (!store && data.createIfMissing === true) {
      const created = await createStoreIfMissing(orgId, nameCheck.name, 'Created automatically by a workflow step')
      if ('error' in created) return fail(`Data store "${storeName}" could not be created: ${created.error}`, 'STORE_CREATE_FAILED')
      store = created
    }
    if (!store) {
      return fail(`No data store named "${storeName}" exists in this organization. Create it under Data Stores first.`, 'STORE_NOT_FOUND')
    }

    const keyRaw = str(data.key)
    // A table with its own key field stores the identifier in each row under that name, so search and lookups read the business value.
    const keyField = await getStoreKeyField(store.id)
    const needsKey = !['list', 'add', 'find', 'query'].includes(operation)
    if (needsKey && !keyRaw.trim()) {
      return fail('A row key is required for this operation. Use {{ }} expressions to build it from earlier steps.', 'KEY_REQUIRED')
    }

    if (operation === 'get') {
      const keyCheck = validateRowKey(keyRaw)
      if (!keyCheck.ok) return fail(`Data store: ${keyCheck.reason}`, 'KEY_INVALID')
      let row: Awaited<ReturnType<typeof getStoreRow>>
      try { row = await getStoreRow(store.id, keyCheck.key) } catch { return fail('Failed to read the data store', 'STORE_READ_FAILED', true) }
      return {
        output: { found: Boolean(row), value: row?.value ?? null, key: keyCheck.key, store: store.name },
        durationMs: Date.now() - startedAt,
      }
    }

    if (operation === 'list') {
      const prefixRaw = str(data.prefix).trim()
      const limitRaw = Number(data.limit)
      const limit = Number.isSafeInteger(limitRaw) && limitRaw >= 1 ? Math.min(limitRaw, 500) : 100
      const rows = await listStoreRows(store.id, { prefix: prefixRaw || undefined, limit })
      return {
        output: {
          records: rows.map((row) => ({ key: row.key, value: row.value, updatedAt: row.updated_at })),
          count: rows.length,
          store: store.name,
        },
        durationMs: Date.now() - startedAt,
      }
    }

    const asFields = (value: unknown): Record<string, unknown> | null => {
      if (typeof value === 'string') {
        try { value = JSON.parse(value) } catch { return null }
      }
      return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null
    }

    if (operation === 'find') {
      const columnCheck = validateColumnName(data.column)
      if (!columnCheck.ok) return fail(`Data store: ${columnCheck.reason}`, 'COLUMN_INVALID')
      const limitRaw = Number(data.limit)
      const limit = Number.isSafeInteger(limitRaw) && limitRaw >= 1 ? Math.min(limitRaw, 500) : 100
      const matches = filterRowsByColumn(await listAllStoreRows(store.id), columnCheck.column, data.equals).slice(0, limit)
      const records = matches.map((row) => ({ key: row.key, value: row.value, updatedAt: row.updated_at }))
      return {
        output: { found: records.length > 0, first: records[0] ?? null, records, count: records.length, store: store.name },
        durationMs: Date.now() - startedAt,
      }
    }

    // query: multi-condition row matching (the ready-row pattern — pair it
    // with a Schedule Trigger, publish the due rows, then update their
    // status). The value token now() resolves to the current moment, so
    // "scheduled_at <= now()" needs no date plumbing in the workflow.
    if (operation === 'query') {
      const parsed = parseQueryConditions(data.conditions)
      if (!parsed.ok) return fail(`Data store: ${parsed.reason}`, 'CONDITIONS_INVALID')
      const limitRaw = Number(data.limit)
      const limit = Number.isSafeInteger(limitRaw) && limitRaw >= 1 ? Math.min(limitRaw, 500) : 100
      const rows = await listAllStoreRows(store.id)
      const matches = rows.filter((row) => {
        const value = row.value && typeof row.value === 'object' && !Array.isArray(row.value)
          ? row.value as Record<string, unknown>
          : {}
        return matchRow(value, parsed.conditions)
      }).slice(0, limit)
      const records = matches.map((row) => ({ key: row.key, value: row.value, updatedAt: row.updated_at }))
      return {
        output: { found: records.length > 0, first: records[0] ?? null, records, count: records.length, store: store.name },
        durationMs: Date.now() - startedAt,
      }
    }

    if (operation === 'add' || operation === 'update') {
      const fields = asFields(data.value)
      if (!fields) return fail('Fill in the columns to save as a JSON object, for example {"Name": "Ada", "Status": "New"}', 'VALUE_INVALID')
      const writable = await checkDataStoreWritable(orgId, store.id)
      if (!writable.allowed) return fail(writable.reason ?? 'This data store is read only on your plan', 'STORE_READ_ONLY')
      let key: string
      let merged: Record<string, unknown> = fields
      if (operation === 'add') {
        key = newRowKey()
      } else {
        const keyCheck = validateRowKey(keyRaw)
        if (!keyCheck.ok) return fail(`Data store: ${keyCheck.reason}`, 'KEY_INVALID')
        key = keyCheck.key
        const current = (await listAllStoreRows(store.id)).find((candidate) => candidate.key === key)
        if (!current) return fail(`No row with the key "${key}" exists in "${store.name}". Use Find rows first to get its key.`, 'ROW_NOT_FOUND')
        const existing = asFields(current.value)
        if (!existing) return fail(`The row "${key}" does not hold columns, so it cannot be updated field by field.`, 'ROW_NOT_OBJECT')
        merged = { ...existing, ...fields }
      }
      const valueCheck = validateRowValue(merged)
      if (!valueCheck.ok) return fail(`Data store: ${valueCheck.reason}`, 'VALUE_INVALID')
      const result = await upsertStoreRow(store.id, key, valueCheck.json)
      if (!result.ok) {
        return fail(result.error?.message || 'Failed to write the data store', result.error?.code ?? 'STORE_WRITE_FAILED', result.error?.code === 'STORE_READ_FAILED')
      }
      return {
        output: { key, row: result.row?.value ?? merged, created: operation === 'add', updatedAt: result.row?.updated_at ?? null, store: store.name },
        durationMs: Date.now() - startedAt,
      }
    }

    if (operation === 'delete') {
      const keyCheck = validateRowKey(keyRaw)
      if (!keyCheck.ok) return fail(`Data store: ${keyCheck.reason}`, 'KEY_INVALID')
      const deleted = await deleteStoreRows(store.id, [keyCheck.key])
      return {
        output: { deleted, key: keyCheck.key, store: store.name },
        durationMs: Date.now() - startedAt,
      }
    }

    // set / increment both write through upsertStoreRow's bounds.
    if (operation === 'set') {
      const keyCheck = validateRowKey(keyRaw)
      if (!keyCheck.ok) return fail(`Data store: ${keyCheck.reason}`, 'KEY_INVALID')
      const rawValue = data.value
      const value = keyField && keyField !== DATA_STORE_DEFAULT_KEY_FIELD && rawValue && typeof rawValue === 'object' && !Array.isArray(rawValue)
        ? { ...(rawValue as Record<string, unknown>), [keyField]: keyCheck.key }
        : rawValue
      const valueCheck = validateRowValue(value)
      if (!valueCheck.ok) return fail(`Data store: ${valueCheck.reason}`, 'VALUE_INVALID')
      const writable = await checkDataStoreWritable(orgId, store.id)
      if (!writable.allowed) return fail(writable.reason ?? 'This data store is read only on your plan', 'STORE_READ_ONLY')
      let result = await upsertStoreRow(store.id, keyCheck.key, valueCheck.json)
      // A log-style store (evictOldest) drops its longest-untouched row instead of stopping when full.
      if (!result.ok && result.error?.code === 'STORE_FULL' && data.evictOldest === true && await deleteOldestStoreRow(store.id)) {
        result = await upsertStoreRow(store.id, keyCheck.key, valueCheck.json)
      }
      if (!result.ok) {
        return fail(result.error?.message || 'Failed to write the data store', result.error?.code ?? 'STORE_WRITE_FAILED', result.error?.code === 'STORE_READ_FAILED')
      }
      return {
        output: { key: keyCheck.key, value: result.row?.value ?? null, updatedAt: result.row?.updated_at ?? null, store: store.name },
        durationMs: Date.now() - startedAt,
      }
    }

    // increment: one atomic database step (a missing row starts at 0), so runs adding at the same
    // moment never lose each other's updates.
    const keyCheck = validateRowKey(keyRaw)
    if (!keyCheck.ok) return fail(`Data store: ${keyCheck.reason}`, 'KEY_INVALID')
    const amountRaw = Number(data.amount)
    const amount = Number.isFinite(amountRaw) ? amountRaw : 1
    const writable = await checkDataStoreWritable(orgId, store.id)
    if (!writable.allowed) return fail(writable.reason ?? 'This data store is read only on your plan', 'STORE_READ_ONLY')
    const result = await incrementStoreRow(store.id, keyCheck.key, amount)
    if (!result.ok) return fail(result.error.message, result.error.code, false)
    return {
      output: { key: keyCheck.key, value: result.value, previous: result.previous, amount, store: store.name, maxRows: DATA_STORE_MAX_ROWS },
      durationMs: Date.now() - startedAt,
    }
  },
}

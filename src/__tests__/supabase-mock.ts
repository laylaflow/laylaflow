/**
 * Minimal fake for the subset of the Supabase query-builder chain this
 * codebase actually uses (`.from(table).select(...).eq(...).eq(...).single()`,
 * plus `.update()/.insert()/.delete()`), backed by an in-memory fixture
 * table instead of a real Postgres connection.
 *
 * This exists so tests can monkey-patch `supabaseAdmin.from` and then
 * import and exercise the REAL functions in src/lib/api-handler.ts and
 * src/services/*.ts (verifyOrgAccess, handleIncomingWebhook, etc.) against
 * controlled fixture data — instead of reimplementing that logic inline in
 * the test file, which was the AUDIT-008 finding this file addresses.
 *
 * It intentionally only supports what's needed to exercise the access-
 * control and lookup paths under test: `.select()`, `.eq(field, value)`
 * (including dotted paths like 'projects.org_id' for join filters),
 * `.single()`, and `.update()`. It does NOT attempt to be a general
 * PostgREST emulator.
 *
 * Pure addition (queue-diagnostics slice): minimal `.not(field, op, value)`
 * support for the `is` (null) and `neq` operators, because the read-only
 * queue diagnostics service filters `dead_letter_reason is not null`.
 */

function getPath(obj: Record<string, unknown>, path: string): unknown {
  return path.split('.').reduce<unknown>((acc, key) => {
    if (acc && typeof acc === 'object') return (acc as Record<string, unknown>)[key]
    return undefined
  }, obj)
}

export interface FakeRow {
  [key: string]: unknown
}

/**
 * Builds a fake `.from()` implementation over the given fixture rows
 * (a flat array shared across "tables" — filter by `table` first).
 */
export function createFakeSupabaseFrom(rowsByTable: Record<string, FakeRow[]>) {
  let generatedId = 0
  return function fakeFrom(table: string) {
    let rows = [...(rowsByTable[table] || [])]
    const eqFilters: Array<[string, unknown]> = []
    let pendingUpdate: Record<string, unknown> | null = null
    let deleted = false
    let insertedRows: FakeRow[] | null = null

    const builder = {
      select(_cols?: string) {
        return builder
      },
      eq(field: string, value: unknown) {
        eqFilters.push([field, value])
        return builder
      },
      update(patch: Record<string, unknown>) {
        pendingUpdate = patch
        return builder
      },
      insert(row: FakeRow | FakeRow[]) {
        const toInsert = Array.isArray(row) ? row : [row]
        rowsByTable[table] = [...(rowsByTable[table] || []), ...toInsert]
        rows = [...rowsByTable[table]]
        insertedRows = toInsert
        return builder
      },
      upsert(row: FakeRow | FakeRow[], options?: { onConflict?: string; ignoreDuplicates?: boolean }) {
        const incoming = Array.isArray(row) ? row : [row]
        const keys = (options?.onConflict || 'id').split(',').map(key => key.trim())
        const stored = rowsByTable[table] || []
        for (const item of incoming) {
          const existing = stored.find(candidate => keys.every(key => candidate[key] === item[key]))
          if (existing) {
            if (!options?.ignoreDuplicates) Object.assign(existing, item)
            continue
          }
          const added = { ...item, id: item.id ?? `fake-${++generatedId}` }
          stored.push(added)
        }
        rowsByTable[table] = stored
        rows = [...stored]
        return builder
      },
      delete() {
        deleted = true
        return builder
      },
      order() {
        return builder
      },
      range() {
        return builder
      },
      // .limit(n) is a no-op here: the mock's .single()/.maybeSingle()
      // already return the first matching row, and the array form
      // returns every match. Real Supabase uses .limit() for
      // performance; tests just need the call to not throw.
      limit() {
        return builder
      },
      in(field: string, values: unknown[]) {
        eqFilters.push([`__in__${field}`, values])
        return builder
      },
      is(field: string, value: unknown) {
        eqFilters.push([`__is__${field}`, value])
        return builder
      },
      gte(field: string, value: unknown) {
        eqFilters.push([`__gte__${field}`, value])
        return builder
      },
      neq(field: string, value: unknown) {
        eqFilters.push([`__not__neq__${field}`, value])
        return builder
      },
      gt(field: string, value: unknown) {
        eqFilters.push([`__gt__${field}`, value])
        return builder
      },
      not(field: string, op: string, value: unknown) {
        eqFilters.push([`__not__${op}__${field}`, value])
        return builder
      },
      matchRows(): FakeRow[] {
        return rows.filter(row =>
          eqFilters.every(([field, value]) => {
            if (field.startsWith('__is__')) {
              const realField = field.slice('__is__'.length)
              const actual = getPath(row, realField)
              return value === null ? actual === null || actual === undefined : actual === value
            }
            if (field.startsWith('__not__')) {
              // Shape: `__not__<op>__<field>`. Only `is` (null) and `neq` are
              // emulated; any other operator fails closed (matches nothing)
              // so an unsupported filter cannot silently pass tests.
              const rest = field.slice('__not__'.length)
              const sep = rest.indexOf('__')
              const op = rest.slice(0, sep)
              const realField = rest.slice(sep + 2)
              const actual = getPath(row, realField)
              if (op === 'is') {
                const isNull = actual === null || actual === undefined
                return isNull !== (value === null)
              }
              if (op === 'neq') return actual !== value
              return false
            }
            if (field.startsWith('__gte__')) {
              const realField = field.slice('__gte__'.length)
              const actual = getPath(row, realField)
              return typeof actual === 'string' && typeof value === 'string' ? actual >= value : false
            }
            if (field.startsWith('__gt__')) {
              const realField = field.slice('__gt__'.length)
              const actual = getPath(row, realField)
              return typeof actual === 'string' && typeof value === 'string' ? actual > value : false
            }
            if (field.startsWith('__in__')) {
              const realField = field.replace('__in__', '')
              return (value as unknown[]).includes(getPath(row, realField))
            }
            return getPath(row, field) === value
          }),
        )
      },
      applyPendingMutation(matches: FakeRow[]) {
        if (pendingUpdate) {
          for (const row of matches) Object.assign(row, pendingUpdate, { updated_at: new Date().toISOString() })
        }
        if (deleted) {
          rowsByTable[table] = (rowsByTable[table] || []).filter(r => !matches.includes(r))
        }
      },
      async single() {
        const matches = builder.matchRows()
        if (matches.length === 0) {
          return { data: null, error: { code: 'PGRST116', message: 'Results contain 0 rows' } }
        }
        builder.applyPendingMutation(matches)
        return { data: matches[0], error: null }
      },
      async maybeSingle() {
        const matches = builder.matchRows()
        if (matches.length === 0) return { data: null, error: null }
        builder.applyPendingMutation(matches)
        return { data: matches[0], error: null }
      },
      // Thenable so `await supabaseAdmin.from(t)...` also resolves for
      // call sites that don't chain `.single()` (inserts, bare updates,
      // list selects).
      then(resolve: (v: { data: FakeRow[]; error: null; count: number }) => void) {
        if (insertedRows !== null) {
          resolve({ data: insertedRows, error: null, count: insertedRows.length })
          return
        }
        const matches = builder.matchRows()
        builder.applyPendingMutation(matches)
        resolve({ data: matches, error: null, count: matches.length })
      },
    }

    return builder
  }
}

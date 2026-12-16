import { SignJWT, exportJWK, generateKeyPair } from 'jose'

// Test fixture for driving REAL route handlers that require a signed-in user.
// Nothing about authentication is faked: tokens are genuine RS256 JWTs and the
// handler verifies them against a JWKS endpoint served from a local socket. Only
// the database and the outbound provider fetch are replaced by the caller.

export type Row = Record<string, any>
export type Tables = Record<string, Row[]>

export async function startSessionAuth() {
  const { publicKey, privateKey } = await generateKeyPair('RS256')
  const jwk = { ...(await exportJWK(publicKey)), kid: 'test-key', alg: 'RS256', use: 'sig' }
  const server = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: () => Response.json({ keys: [jwk] }) })
  const origin = `http://127.0.0.1:${server.port}`
  const previousUrl = process.env.NEXT_PUBLIC_SUPABASE_URL
  process.env.NEXT_PUBLIC_SUPABASE_URL = origin
  return {
    origin,
    async mint(userId: string, email = `${userId}@example.com`) {
      return new SignJWT({ email })
        .setProtectedHeader({ alg: 'RS256', kid: 'test-key' })
        .setSubject(userId).setIssuer(`${origin}/auth/v1`).setAudience('authenticated')
        .setIssuedAt().setExpirationTime('10m').sign(privateKey)
    },
    stop() {
      server.stop(true)
      if (previousUrl === undefined) delete process.env.NEXT_PUBLIC_SUPABASE_URL
      else process.env.NEXT_PUBLIC_SUPABASE_URL = previousUrl
    },
  }
}

// `config->>endpointPath` (PostgREST JSON text path) reads the same key as `config.endpointPath`.
const getPath = (row: Row, path: string): unknown => path.split('->>').join('.').split('.').reduce<any>((acc, key) => (acc && typeof acc === 'object' ? acc[key] : undefined), row)

export interface FakeDbOptions {
  /** Return an error to simulate a failing table operation. */
  failure?: (table: string, op: string) => { code?: string; message: string } | null
  /** Called for every rpc; return the rpc result or undefined for the default. */
  rpc?: (name: string, args: Row) => { data: unknown; error: null | { message: string } } | undefined
}

/** In-memory stand-in for the PostgREST builder with persistent insert/update/upsert/delete. */
let fakeIdCounter = 0
export function createFakeDb(tables: Tables, options: FakeDbOptions = {}) {
  const rpcCalls: Array<{ name: string; args: Row }> = []
  const from = (table: string) => {
    const filters: Array<[string, unknown]> = []
    let op: 'select' | 'insert' | 'update' | 'upsert' | 'delete' = 'select'
    let payload: Row | Row[] | null = null
    let upsertKey: string | null = null
    let countRequested = false
    let rangeRequested = false
    let rangeStart = 0
    let rangeEnd = Number.POSITIVE_INFINITY
    const matches = () => (tables[table] || []).filter(row => filters.every(([field, value]) => {
      if (field.startsWith('__gt__')) {
        const realField = field.slice('__gt__'.length)
        return String(getPath(row, realField) ?? '') > String(value)
      }
      if (field.startsWith('__gte__')) {
        const realField = field.slice('__gte__'.length)
        return String(getPath(row, realField) ?? '') >= String(value)
      }
      if (field.startsWith('__in__')) {
        const realField = field.slice('__in__'.length)
        return Array.isArray(value) && value.includes(getPath(row, realField))
      }
      if (field.startsWith('__lte__')) {
        const realField = field.slice('__lte__'.length)
        return String(getPath(row, realField) ?? '') <= String(value)
      }
      if (field.startsWith('__not__')) {
        const rest = field.slice('__not__'.length)
        const sep = rest.indexOf('__')
        const operator = rest.slice(0, sep)
        const realField = rest.slice(sep + 2)
        const actual = getPath(row, realField)
        if (operator === 'is' && value === null) return actual !== null && actual !== undefined
        if (operator === 'neq') return actual !== value
        return false
      }
      return value === null ? getPath(row, field) == null : getPath(row, field) === value
    }))
    const run = (single: 'none' | 'maybe' | 'one') => {
      const failure = options.failure?.(table, op)
      if (failure) return Promise.resolve({ data: null, error: failure })
      let result: Row[] = []
      // Rows stored by the fake DB get the Postgres defaults the real stack
      // would generate: a primary key id and the standard timestamps.
      const withDefaults = (row: Row): Row => ({
        id: typeof row.id === 'string' && row.id ? row.id : `fake-${table}-${++fakeIdCounter}`,
        created_at: row.created_at ?? new Date().toISOString(),
        updated_at: row.updated_at ?? new Date().toISOString(),
        started_at: row.started_at ?? new Date().toISOString(),
        // virtual_office_state.paused is `not null default false` in the schema.
        ...(table === 'virtual_office_state' ? { paused: false } : {}),
        ...row,
      })
      if (op === 'insert') {
        const rows = (Array.isArray(payload) ? payload : [payload as Row]).map(withDefaults)
        tables[table] = [...(tables[table] || []), ...rows]
        result = rows
      } else if (op === 'upsert') {
        const rows = (Array.isArray(payload) ? payload : [payload as Row]).map(withDefaults)
        const keyParts = (upsertKey || '').split(',').map(part => part.trim()).filter(Boolean)
        result = []
        for (const row of rows) {
          const existing = keyParts.length
            ? (tables[table] || []).find(candidate => keyParts.every(part => candidate[part] === row[part]))
            : undefined
          if (existing) Object.assign(existing, row)
          else tables[table] = [...(tables[table] || []), row]
          result.push(row)
        }
      } else if (op === 'update') {
        result = matches()
        for (const row of result) Object.assign(row, payload)
      } else if (op === 'delete') {
        const doomed = new Set(matches())
        tables[table] = (tables[table] || []).filter(row => !doomed.has(row))
        result = [...doomed]
      } else {
        result = matches()
        if (op === 'select' && rangeRequested) result = result.slice(rangeStart, rangeEnd + 1)
      }
      if (single === 'none') return Promise.resolve({ data: result, error: null, ...(countRequested ? { count: result.length } : {}) })
      if (single === 'maybe') return Promise.resolve({ data: result[0] ?? null, error: null })
      return Promise.resolve(result.length ? { data: result[0], error: null } : { data: null, error: { code: 'PGRST116', message: 'no rows' } })
    }
    const builder: any = {
      select(_fields?: unknown, options?: { count?: string }) { if (options?.count) countRequested = true; return builder },
      eq(field: string, value: unknown) { filters.push([field, value]); return builder },
      is(field: string, value: unknown) { filters.push([field, value]); return builder },
      not(field: string, operator: string, value: unknown) { filters.push([`__not__${operator}__${field}`, value]); return builder },
      in(field: string, values: unknown[]) { filters.push([`__in__${field}`, values]); return builder }, order() { return builder }, limit() { return builder },
      range(start: number, end: number) { rangeRequested = true; rangeStart = start; rangeEnd = end; return builder },
      gt(field: string, value: unknown) { filters.push([`__gt__${field}`, value]); return builder },
      gte(field: string, value: unknown) { filters.push([`__gte__${field}`, value]); return builder },
      lte(field: string, value: unknown) { filters.push([`__lte__${field}`, value]); return builder },
      insert(row: Row | Row[]) { op = 'insert'; payload = row; return builder },
      update(row: Row) { op = 'update'; payload = row; return builder },
      upsert(row: Row, opts?: { onConflict?: string }) { op = 'upsert'; payload = row; upsertKey = opts?.onConflict ?? null; return builder },
      delete() { op = 'delete'; return builder },
      maybeSingle() { return run('maybe') },
      single() { return run('one') },
      then(resolve: (value: unknown) => unknown, reject?: (reason: unknown) => unknown) { return run('none').then(resolve, reject) },
    }
    return builder
  }
  const rpc = (name: string, args: Row) => {
    rpcCalls.push({ name, args })
    const handled = options.rpc?.(name, args)
    if (handled) return Promise.resolve(handled)
    // Settlement evidence is persisted before the final settlement; acknowledge it unless a test says otherwise.
    if (name === 'record_ai_run_pending_settlement') return Promise.resolve({ data: true, error: null })
    return Promise.resolve({ data: null, error: { message: `unexpected rpc ${name}` } })
  }
  return { from, rpc, rpcCalls }
}

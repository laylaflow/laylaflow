import { Client, type ClientConfig } from 'pg'
import { UnsafeUrlError, isPrivateAddress, resolvePublicAddresses } from '@/lib/url-safety'
import type { ConnectorContext, ConnectorDefinition, ConnectorResponse } from '../types'
import { parsePostgresConnectionString, postgresHostProblem } from './postgres-target'

/**
 * Postgres connector: the customer's own database, reached with a connection string
 * (postgresql://user:password@host:5432/dbname).
 *
 * The host is chosen by the customer, so the same rules as every other customer-chosen host apply:
 *  - public hosts only. The name is resolved here, every answer must be public, and the socket is
 *    opened to that exact IP (DNS pinning), so a name that later points at a private address cannot
 *    reach an internal service. TLS is always on and the certificate is checked against the
 *    original host name (sslMode "no-verify" is an explicit opt-out for providers with their own CA).
 *  - bounded work: connect timeout, statement timeout, row cap, size cap.
 *  - reads run in a READ ONLY transaction, so the database itself refuses a write inside a read.
 *  - one statement per call; values are always passed as parameters ($1, $2, ...), never spliced in.
 *  - the single write operation is limited to INSERT/UPDATE/DELETE, refuses an UPDATE/DELETE with no
 *    WHERE unless asked, and rolls back when it would touch more rows than max_rows_affected.
 */
const CONNECT_TIMEOUT_MS = 10_000
const STATEMENT_TIMEOUT_MS = 15_000
const QUERY_TIMEOUT_MS = 20_000
const MAX_SQL_LENGTH = 20_000
const MAX_PARAMS = 100
const DEFAULT_ROWS = 100
const MAX_ROWS = 1000
const MAX_RESULT_BYTES = 2_000_000
const DEFAULT_MAX_AFFECTED = 1000

export interface PostgresLike {
  connect(): Promise<unknown>
  query(config: { text: string; values?: unknown[] } | string): Promise<{ rows: Record<string, unknown>[]; rowCount: number | null; fields?: { name: string }[] }>
  end(): Promise<void>
  on?(event: string, listener: (...args: unknown[]) => void): unknown
}

type ClientFactory = (config: ClientConfig) => PostgresLike
let clientFactory: ClientFactory = config => new Client(config) as unknown as PostgresLike

/** Test seam: replace the driver so tests never open a socket. Pass null to restore. */
export function setPostgresClientFactoryForTest(factory: ClientFactory | null): void {
  clientFactory = factory ?? (config => new Client(config) as unknown as PostgresLike)
}

let resolveForTest: ((hostname: string) => Promise<Array<{ address: string }>>) | null = null
/** Test seam: replace the DNS lookup. */
export function setPostgresLookupForTest(fn: ((hostname: string) => Promise<Array<{ address: string }>>) | null): void {
  resolveForTest = fn
}

class PostgresInputError extends Error {}

function friendlyError(err: unknown): string {
  if (err instanceof PostgresInputError || err instanceof UnsafeUrlError) return err.message
  const e = err as { code?: string; message?: string; severity?: string }
  const code = String(e?.code || '')
  if (code === '28P01' || code === '28000') return 'The database refused the user name or password'
  if (code === '3D000') return 'That database does not exist on the server'
  if (code === '57014') return 'The query ran longer than the allowed time and was stopped'
  if (code === '25006') return 'This is a read-only step: the statement tried to change data. Use the Update Data step (with a Human Approval step before it) for that'
  if (['ENOTFOUND', 'ECONNREFUSED', 'ETIMEDOUT', 'ECONNRESET', 'EHOSTUNREACH', 'ENETUNREACH', 'EAI_AGAIN'].includes(code) || /timeout exceeded when trying to connect|Connection terminated/i.test(String(e?.message))) {
    return 'Could not connect to the database. Check the host and port, and that the server accepts connections from the internet'
  }
  if (/self.signed|certificate|CERT_|unable to verify|hostname/i.test(`${code} ${e?.message}`) && !/syntax/i.test(String(e?.message))) {
    return 'The database certificate could not be verified. If your provider uses its own certificate authority, set SSL mode to no-verify on the credential'
  }
  if (/does not support SSL|SSL/i.test(String(e?.message)) && !e?.severity) {
    return 'The database does not accept TLS connections, and LaylaFlow only connects over TLS'
  }
  // Errors raised by the server itself (syntax error, missing table...) are the user's own query feedback.
  if (e?.severity && typeof e.message === 'string') return e.message.slice(0, 500)
  return 'The database request failed'
}

async function connect(ctx: ConnectorContext): Promise<PostgresLike> {
  const auth = ctx.auth as Record<string, unknown>
  const target = parsePostgresConnectionString(auth.connectionString || auth.apiKey || auth.api_key)
  if (!target) throw new PostgresInputError('A connection string is required, for example postgresql://user:password@host:5432/database')
  const hostProblem = postgresHostProblem(auth.connectionString || auth.apiKey || auth.api_key)
  if (hostProblem) throw new PostgresInputError(hostProblem)
  const verify = String(auth.sslMode || 'verify') !== 'no-verify'
  const isIp = /^[\d.]+$/.test(target.host) || target.host.includes(':')
  const addresses = isIp
    ? [{ address: target.host }]
    : await resolvePublicAddresses(target.host, { lookupFn: resolveForTest ?? undefined })
  if (isIp && isPrivateAddress(target.host)) throw new PostgresInputError('The database host must be a public address')

  let lastError: unknown
  for (const { address } of addresses.slice(0, 3)) {
    const client = clientFactory({
      host: address,
      port: target.port,
      user: target.user,
      password: target.password,
      database: target.database,
      ssl: { rejectUnauthorized: verify, ...(isIp ? {} : { servername: target.host }) },
      connectionTimeoutMillis: CONNECT_TIMEOUT_MS,
      statement_timeout: STATEMENT_TIMEOUT_MS,
      query_timeout: QUERY_TIMEOUT_MS,
      application_name: 'laylaflow',
    })
    client.on?.('error', () => undefined)
    try {
      await client.connect()
      return client
    } catch (err) {
      lastError = err
      await client.end().catch(() => undefined)
    }
  }
  throw lastError
}

/** Remove comments and string contents so keyword and semicolon checks cannot be fooled by them. */
function stripSql(sql: string): string {
  return sql
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/--[^\n]*/g, ' ')
    .replace(/'(?:[^']|'')*'/g, "''")
    .replace(/\$([A-Za-z_]*)\$[\s\S]*?\$\1\$/g, "''")
    .replace(/"(?:[^"]|"")*"/g, '""')
}

function checkedSql(input: Record<string, unknown>): { sql: string; stripped: string } {
  const sql = String(input.sql ?? input.query ?? '').trim().replace(/;+\s*$/, '')
  if (!sql) throw new PostgresInputError('sql is required')
  if (sql.length > MAX_SQL_LENGTH) throw new PostgresInputError(`sql is too long (${MAX_SQL_LENGTH} characters maximum)`)
  const stripped = stripSql(sql)
  if (stripped.includes(';')) throw new PostgresInputError('Only one statement per step. Remove the extra ";" (put values in parameters, not in the text)')
  return { sql, stripped }
}

function paramList(input: Record<string, unknown>): unknown[] {
  let raw = input.params ?? input.values ?? []
  if (typeof raw === 'string') {
    const text = raw.trim()
    if (!text) raw = []
    else {
      try { raw = JSON.parse(text) } catch { throw new PostgresInputError('params must be a JSON array, for example ["a@b.com", 5]') }
    }
  }
  if (!Array.isArray(raw)) throw new PostgresInputError('params must be a list of values, matching $1, $2, ... in the SQL')
  if (raw.length > MAX_PARAMS) throw new PostgresInputError(`At most ${MAX_PARAMS} parameters`)
  return raw.map(value => (value === undefined ? null : value))
}

function clampRows(value: unknown, fallback: number, max: number): number {
  const n = Math.floor(Number(value))
  return Number.isFinite(n) && n >= 1 ? Math.min(n, max) : fallback
}

function boundRows(rows: Record<string, unknown>[]): { rows: Record<string, unknown>[]; truncatedBySize: boolean } {
  let size = 0
  const kept: Record<string, unknown>[] = []
  for (const row of rows) {
    size += JSON.stringify(row, (_k, v) => (typeof v === 'bigint' ? v.toString() : v)).length
    if (size > MAX_RESULT_BYTES) return { rows: kept, truncatedBySize: true }
    kept.push(row)
  }
  return { rows: kept, truncatedBySize: false }
}

async function withClient(
  ctx: ConnectorContext,
  mode: 'read' | 'write',
  work: (client: PostgresLike) => Promise<ConnectorResponse>,
): Promise<ConnectorResponse> {
  let client: PostgresLike | null = null
  try {
    client = await connect(ctx)
    await client.query(mode === 'read' ? 'BEGIN READ ONLY' : 'BEGIN')
    await client.query(`SET LOCAL statement_timeout = ${STATEMENT_TIMEOUT_MS}`)
    const result = await work(client)
    await client.query(result.error ? 'ROLLBACK' : 'COMMIT')
    return result
  } catch (err) {
    if (client) await client.query('ROLLBACK').catch(() => undefined)
    return { data: null, error: friendlyError(err) }
  } finally {
    if (client) await client.end().catch(() => undefined)
  }
}

const postgresConnector: ConnectorDefinition = {
  key: 'postgres',
  name: 'Postgres',
  async testConnection(ctx) {
    const result = await withClient(ctx, 'read', async client => {
      await client.query('SELECT 1')
      return { data: { ok: true } }
    })
    return !result.error
  },
  operations: {
    list_tables: {
      name: 'List Tables',
      description: 'List the tables and their columns in the database (system schemas are left out)',
      timeoutMs: 30_000,
      execute: ctx => withClient(ctx, 'read', async client => {
        const result = await client.query({
          text: `SELECT table_schema, table_name, column_name, data_type
                 FROM information_schema.columns
                 WHERE table_schema NOT IN ('pg_catalog', 'information_schema') AND table_schema NOT LIKE 'pg_toast%'
                 ORDER BY table_schema, table_name, ordinal_position
                 LIMIT 5000`,
          values: [],
        })
        const tables = new Map<string, { schema: string; table: string; columns: { name: string; type: string }[] }>()
        for (const row of result.rows) {
          const key = `${row.table_schema}.${row.table_name}`
          const entry = tables.get(key) ?? { schema: String(row.table_schema), table: String(row.table_name), columns: [] }
          entry.columns.push({ name: String(row.column_name), type: String(row.data_type) })
          tables.set(key, entry)
        }
        return { data: { tables: [...tables.values()] } }
      }),
    },
    fetch_rows: {
      name: 'Fetch Rows',
      description: 'Run a SELECT query and return the rows. Read only: the database refuses any change. Put values in params ($1, $2, ...), not in the SQL text.',
      timeoutMs: 30_000,
      execute: (ctx, input) => {
        let prepared: { sql: string; stripped: string }
        let values: unknown[]
        try {
          prepared = checkedSql(input)
          values = paramList(input)
        } catch (err) {
          return Promise.resolve({ data: null, error: friendlyError(err) })
        }
        if (!/^\s*\(?\s*(select|with)\b/i.test(prepared.stripped)) {
          return Promise.resolve({ data: null, error: 'Fetch Rows only runs SELECT queries. Use Update Data for INSERT, UPDATE or DELETE' })
        }
        const limit = clampRows(input.max_rows, DEFAULT_ROWS, MAX_ROWS)
        return withClient(ctx, 'read', async client => {
          // The newline keeps a trailing line comment in the user's SQL from swallowing the closing bracket.
          const result = await client.query({ text: `SELECT * FROM (\n${prepared.sql}\n) AS laylaflow_q LIMIT ${limit + 1}`, values })
          const overLimit = result.rows.length > limit
          const { rows, truncatedBySize } = boundRows(result.rows.slice(0, limit))
          return { data: { rows, rowCount: rows.length, truncated: overLimit || truncatedBySize, columns: (result.fields ?? []).map(f => f.name) } }
        })
      },
    },
    update_data: {
      name: 'Update Data',
      description: 'Run one INSERT, UPDATE or DELETE. Writes data: put a Human Approval step before this. An UPDATE or DELETE with no WHERE is refused unless allow_all_rows is true, and the change is rolled back when it would touch more than max_rows_affected rows.',
      timeoutMs: 30_000,
      execute: (ctx, input) => {
        let prepared: { sql: string; stripped: string }
        let values: unknown[]
        try {
          prepared = checkedSql(input)
          values = paramList(input)
        } catch (err) {
          return Promise.resolve({ data: null, error: friendlyError(err) })
        }
        const verb = /^\s*(insert|update|delete)\b/i.exec(prepared.stripped)?.[1]?.toLowerCase()
        if (!verb) return Promise.resolve({ data: null, error: 'Update Data only runs INSERT, UPDATE or DELETE. Use Fetch Rows to read' })
        if (verb !== 'insert' && !/\bwhere\b/i.test(prepared.stripped) && input.allow_all_rows !== true && input.allow_all_rows !== 'true') {
          return Promise.resolve({ data: null, error: `${verb.toUpperCase()} without a WHERE would change every row. Add a WHERE, or set allow_all_rows to true if that is what you mean` })
        }
        const maxAffected = clampRows(input.max_rows_affected, DEFAULT_MAX_AFFECTED, 100_000)
        return withClient(ctx, 'write', async client => {
          const result = await client.query({ text: prepared.sql, values })
          const affected = result.rowCount ?? 0
          if (affected > maxAffected) {
            return { data: null, error: `The statement would change ${affected} rows, more than max_rows_affected (${maxAffected}). Nothing was changed` }
          }
          const { rows } = boundRows(result.rows.slice(0, 100))
          return { data: { rowCount: affected, rows } }
        })
      },
    },
  },
}

export default postgresConnector

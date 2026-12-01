import mysql from 'mysql2/promise'
import { UnsafeUrlError, isPrivateAddress, resolvePublicAddresses } from '@/lib/url-safety'
import type { ConnectorContext, ConnectorDefinition, ConnectorResponse } from '../types'
import { mysqlHostProblem, parseMysqlConnectionString } from './postgres-target'
import { DatabaseInputError, boundRows, checkedSql, clampRows, paramList } from './shared'

/**
 * MySQL / MariaDB connector. Same guards as the Postgres connector (see README.md in this folder):
 * public hosts only with the address pinned after DNS resolution, TLS always on and checked against
 * the host name (sslMode "no-verify" is the explicit opt-out), bounded time and result size, reads in
 * a READ ONLY transaction, one statement per call with values as ? parameters, and a single narrow
 * write operation (INSERT/UPDATE/DELETE) meant to sit behind Human Approval.
 */
const CONNECT_TIMEOUT_MS = 10_000
const STATEMENT_TIMEOUT_MS = 15_000
const DEFAULT_ROWS = 100
const MAX_ROWS = 1000
const DEFAULT_MAX_AFFECTED = 1000

export interface MysqlLike {
  query(sql: string, values?: unknown[]): Promise<[unknown, unknown]>
  execute(sql: string, values?: unknown[]): Promise<[unknown, unknown]>
  end(): Promise<void>
  on?(event: string, listener: (...args: unknown[]) => void): unknown
}

type ConnectionFactory = (config: Record<string, unknown>) => Promise<MysqlLike>
const realFactory: ConnectionFactory = async config => (await mysql.createConnection(config as never)) as unknown as MysqlLike
let connectionFactory: ConnectionFactory = realFactory

/** Test seam: replace the driver so tests never open a socket. Pass null to restore. */
export function setMysqlConnectionFactoryForTest(factory: ConnectionFactory | null): void {
  connectionFactory = factory ?? realFactory
}
let resolveForTest: ((hostname: string) => Promise<Array<{ address: string }>>) | null = null
/** Test seam: replace the DNS lookup. */
export function setMysqlLookupForTest(fn: ((hostname: string) => Promise<Array<{ address: string }>>) | null): void {
  resolveForTest = fn
}

function friendlyError(err: unknown): string {
  if (err instanceof DatabaseInputError || err instanceof UnsafeUrlError) return err.message
  const e = err as { code?: string; errno?: number; message?: string; sqlMessage?: string }
  const code = String(e?.code || '')
  if (code === 'ER_ACCESS_DENIED_ERROR' || code === 'ER_ACCESS_DENIED_NO_PASSWORD_ERROR') return 'The database refused the user name or password'
  if (code === 'ER_BAD_DB_ERROR') return 'That database does not exist on the server'
  if (code === 'ER_QUERY_TIMEOUT' || code === 'ER_FILSORT_ABORT' || e?.errno === 3024) return 'The query ran longer than the allowed time and was stopped'
  if (code === 'ER_CANT_EXECUTE_IN_READ_ONLY_TRANSACTION') return 'This is a read-only step: the statement tried to change data. Use the Update Data step (with a Human Approval step before it) for that'
  if (['ENOTFOUND', 'ECONNREFUSED', 'ETIMEDOUT', 'ECONNRESET', 'EHOSTUNREACH', 'ENETUNREACH', 'EAI_AGAIN', 'PROTOCOL_CONNECTION_LOST'].includes(code)) {
    return 'Could not connect to the database. Check the host and port, and that the server accepts connections from the internet'
  }
  if (/self.signed|certificate|CERT_|unable to verify|hostname/i.test(`${code} ${e?.message}`)) {
    return 'The database certificate could not be verified. If your provider uses its own certificate authority, set SSL mode to no-verify on the credential'
  }
  if (/SSL|secure connection/i.test(String(e?.message))) return 'The database does not accept TLS connections, and LaylaFlow only connects over TLS'
  // Errors raised by the server itself (syntax error, missing table...) are the user's own query feedback.
  if (typeof e?.sqlMessage === 'string' && e.sqlMessage) return e.sqlMessage.slice(0, 500)
  return 'The database request failed'
}

async function connect(ctx: ConnectorContext): Promise<MysqlLike> {
  const auth = ctx.auth as Record<string, unknown>
  const raw = auth.connectionString || auth.apiKey || auth.api_key
  const target = parseMysqlConnectionString(raw)
  if (!target) throw new DatabaseInputError('A connection string is required, for example mysql://user:password@host:3306/database')
  const hostProblem = mysqlHostProblem(raw)
  if (hostProblem) throw new DatabaseInputError(hostProblem)
  const verify = String(auth.sslMode || 'verify') !== 'no-verify'
  const isIp = /^[\d.]+$/.test(target.host) || target.host.includes(':')
  if (isIp && isPrivateAddress(target.host)) throw new DatabaseInputError('The database host must be a public address')
  const addresses = isIp
    ? [{ address: target.host }]
    : await resolvePublicAddresses(target.host, { lookupFn: resolveForTest ?? undefined })

  let lastError: unknown
  for (const { address } of addresses.slice(0, 3)) {
    try {
      const connection = await connectionFactory({
        host: address,
        port: target.port,
        user: target.user,
        password: target.password,
        database: target.database,
        ssl: { rejectUnauthorized: verify, ...(isIp ? {} : { servername: target.host }) },
        connectTimeout: CONNECT_TIMEOUT_MS,
        multipleStatements: false,
        dateStrings: true,
        supportBigNumbers: true,
        bigNumberStrings: true,
      })
      connection.on?.('error', () => undefined)
      return connection
    } catch (err) {
      lastError = err
    }
  }
  throw lastError
}

async function withConnection(
  ctx: ConnectorContext,
  mode: 'read' | 'write',
  work: (connection: MysqlLike) => Promise<ConnectorResponse>,
): Promise<ConnectorResponse> {
  let connection: MysqlLike | null = null
  try {
    connection = await connect(ctx)
    // MySQL honours MAX_EXECUTION_TIME on SELECT; MariaDB uses max_statement_time. Either one is best effort.
    await connection.query(`SET SESSION MAX_EXECUTION_TIME = ${STATEMENT_TIMEOUT_MS}`).catch(() =>
      connection!.query(`SET SESSION max_statement_time = ${STATEMENT_TIMEOUT_MS / 1000}`).catch(() => undefined))
    await connection.query(mode === 'read' ? 'START TRANSACTION READ ONLY' : 'START TRANSACTION')
    const result = await work(connection)
    await connection.query(result.error ? 'ROLLBACK' : 'COMMIT')
    return result
  } catch (err) {
    if (connection) await connection.query('ROLLBACK').catch(() => undefined)
    return { data: null, error: friendlyError(err) }
  } finally {
    if (connection) await connection.end().catch(() => undefined)
  }
}

function asRows(value: unknown): Record<string, unknown>[] {
  return Array.isArray(value) ? value as Record<string, unknown>[] : []
}

const mysqlConnector: ConnectorDefinition = {
  key: 'mysql',
  name: 'MySQL',
  async testConnection(ctx) {
    const result = await withConnection(ctx, 'read', async connection => {
      await connection.query('SELECT 1')
      return { data: { ok: true } }
    })
    return !result.error
  },
  operations: {
    list_tables: {
      name: 'List Tables',
      description: 'List the tables and their columns in the connected database',
      timeoutMs: 30_000,
      execute: ctx => withConnection(ctx, 'read', async connection => {
        const [rows] = await connection.execute(
          `SELECT table_name AS table_name, column_name AS column_name, data_type AS data_type
           FROM information_schema.columns
           WHERE table_schema = DATABASE()
           ORDER BY table_name, ordinal_position
           LIMIT 5000`,
        )
        const tables = new Map<string, { table: string; columns: { name: string; type: string }[] }>()
        for (const row of asRows(rows)) {
          const name = String(row.table_name)
          const entry = tables.get(name) ?? { table: name, columns: [] }
          entry.columns.push({ name: String(row.column_name), type: String(row.data_type) })
          tables.set(name, entry)
        }
        return { data: { tables: [...tables.values()] } }
      }),
    },
    fetch_rows: {
      name: 'Fetch Rows',
      description: 'Run a SELECT query and return the rows. Read only: the database refuses any change. Put values in params (?), not in the SQL text.',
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
        return withConnection(ctx, 'read', async connection => {
          // The newline keeps a trailing line comment in the user's SQL from swallowing the closing bracket.
          const [result, fields] = await connection.execute(`SELECT * FROM (\n${prepared.sql}\n) AS laylaflow_q LIMIT ${limit + 1}`, values)
          const all = asRows(result)
          const { rows, truncatedBySize } = boundRows(all.slice(0, limit))
          return { data: { rows, rowCount: rows.length, truncated: all.length > limit || truncatedBySize, columns: (Array.isArray(fields) ? fields as { name: string }[] : []).map(f => f.name) } }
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
        return withConnection(ctx, 'write', async connection => {
          const [result] = await connection.execute(prepared.sql, values)
          const header = result as { affectedRows?: number; insertId?: number | string }
          const affected = Number(header?.affectedRows ?? 0)
          if (affected > maxAffected) {
            return { data: null, error: `The statement would change ${affected} rows, more than max_rows_affected (${maxAffected}). Nothing was changed` }
          }
          return { data: { rowCount: affected, insertId: header?.insertId != null ? String(header.insertId) : '' } }
        })
      },
    },
  },
}

export default mysqlConnector

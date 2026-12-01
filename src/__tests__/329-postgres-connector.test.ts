import { afterEach, describe, expect, it } from 'bun:test'
import postgresConnector, { setPostgresClientFactoryForTest, setPostgresLookupForTest, type PostgresLike } from '@/services/connectors/databases/postgres'
import { parsePostgresConnectionString, postgresHostProblem } from '@/services/connectors/databases/postgres-target'
import { validateConnectorHostFields } from '@/services/connectors/host-safety'
import { loadIntegrationManifest } from '@/services/connector-sdk'
import { isWriteOperationKey, isReadOperationKey } from '@/lib/write-operations'
import type { ConnectorContext } from '@/services/connectors/types'

const CONN = 'postgresql://app:p%40ss@db.example.com:5433/shop'
const ctx = (extra: Record<string, unknown> = {}) => ({ auth: { type: 'api_key', apiKey: CONN, ...extra }, env: {} } as unknown as ConnectorContext)

interface Recorded { configs: any[]; queries: { text: string; values?: unknown[] }[]; ended: number }
function fake(handler: (text: string, values?: unknown[]) => { rows?: Record<string, unknown>[]; rowCount?: number; fields?: { name: string }[] } | Error = () => ({ rows: [] })): Recorded {
  const rec: Recorded = { configs: [], queries: [], ended: 0 }
  setPostgresLookupForTest(async () => [{ address: '93.184.216.34' }])
  setPostgresClientFactoryForTest(config => {
    rec.configs.push(config)
    const client: PostgresLike = {
      connect: async () => undefined,
      async query(q) {
        const text = typeof q === 'string' ? q : q.text
        const values = typeof q === 'string' ? undefined : q.values
        rec.queries.push({ text, values })
        if (/^(BEGIN|COMMIT|ROLLBACK|SET LOCAL)/.test(text)) return { rows: [], rowCount: 0 }
        const out = handler(text, values)
        if (out instanceof Error) throw out
        return { rows: out.rows ?? [], rowCount: out.rowCount ?? out.rows?.length ?? 0, fields: out.fields }
      },
      end: async () => { rec.ended++ },
    }
    return client
  })
  return rec
}

describe('Postgres connector', () => {
  afterEach(() => { setPostgresClientFactoryForTest(null); setPostgresLookupForTest(null) })

  it('parses connection strings and refuses unsafe hosts when a credential is saved', () => {
    expect(parsePostgresConnectionString(CONN)).toEqual({ host: 'db.example.com', port: 5433, user: 'app', password: 'p@ss', database: 'shop' })
    expect(parsePostgresConnectionString('mysql://a:b@c.com/d')).toBeNull()
    expect(parsePostgresConnectionString('postgres://a:b@c.com')).toBeNull()
    for (const host of ['localhost', '127.0.0.1', '10.0.0.5', '169.254.169.254', 'db', 'x.internal', '[::1]']) {
      expect(postgresHostProblem(`postgres://a:b@${host}/d`)).not.toBeNull()
    }
    expect(postgresHostProblem(CONN)).toBeNull()
    expect(validateConnectorHostFields('postgres', { apiKey: 'postgres://a:b@10.0.0.5/d' })).not.toBeNull()
    expect(validateConnectorHostFields('postgres', { apiKey: CONN })).toBeNull()
  })

  it('classifies the operations so test runs never write and approvals are suggested', () => {
    expect(isReadOperationKey('fetch_rows')).toBe(true)
    expect(isReadOperationKey('list_tables')).toBe(true)
    expect(isWriteOperationKey('update_data')).toBe(true)
    const manifest = loadIntegrationManifest('postgres')
    expect(manifest?.operations.map(o => o.key).sort()).toEqual(['fetch_rows', 'list_tables', 'update_data'])
  })

  it('connects to the pinned public IP with TLS verified against the host name', async () => {
    const rec = fake(() => ({ rows: [{ id: 1 }], fields: [{ name: 'id' }] }))
    const result = await postgresConnector.operations.fetch_rows.execute(ctx(), { sql: 'SELECT id FROM t WHERE a = $1', params: '["x"]' })
    expect(result.error).toBeUndefined()
    expect(rec.configs[0].host).toBe('93.184.216.34')
    expect(rec.configs[0].port).toBe(5433)
    expect(rec.configs[0].ssl).toEqual({ rejectUnauthorized: true, servername: 'db.example.com' })
    expect(rec.configs[0].statement_timeout).toBeGreaterThan(0)
    expect(rec.ended).toBe(1)
    const texts = rec.queries.map(q => q.text)
    expect(texts[0]).toBe('BEGIN READ ONLY')
    expect(texts).toContain('COMMIT')
    const select = rec.queries.find(q => q.text.includes('laylaflow_q'))!
    expect(select.values).toEqual(['x'])
    expect(select.text).toContain('LIMIT 101')
    expect((result.data as any).rows).toEqual([{ id: 1 }])
  })

  it('refuses a name that resolves to a private address and never opens a socket', async () => {
    const rec = fake()
    setPostgresLookupForTest(async () => [{ address: '10.1.2.3' }])
    const result = await postgresConnector.operations.fetch_rows.execute(ctx(), { sql: 'SELECT 1' })
    expect(result.error).toContain('private')
    expect(rec.configs).toHaveLength(0)
  })

  it('no-verify is the only way to relax certificate checks', async () => {
    const rec = fake()
    await postgresConnector.operations.list_tables.execute(ctx({ sslMode: 'no-verify' }), {})
    expect(rec.configs[0].ssl.rejectUnauthorized).toBe(false)
  })

  it('fetch_rows only runs a single SELECT and caps rows', async () => {
    const rec = fake(() => ({ rows: Array.from({ length: 6 }, (_, i) => ({ i })) }))
    const bad = ['DELETE FROM t', 'SELECT 1; DROP TABLE t', 'UPDATE t SET a = 1']
    for (const sql of bad) expect((await postgresConnector.operations.fetch_rows.execute(ctx(), { sql })).error).toBeTruthy()
    expect(rec.configs).toHaveLength(0)
    // a semicolon inside a string literal or comment is not a second statement
    const ok = await postgresConnector.operations.fetch_rows.execute(ctx(), { sql: "SELECT ';' AS x -- note;", max_rows: 5 })
    expect(ok.error).toBeUndefined()
    expect((ok.data as any).rows).toHaveLength(5)
    expect((ok.data as any).truncated).toBe(true)
    const sqlSent = rec.queries.find(q => q.text.includes('laylaflow_q'))!.text
    expect(sqlSent).toContain('\n) AS laylaflow_q')
  })

  it('translates the database refusing a write inside a read', async () => {
    const err = Object.assign(new Error('cannot execute INSERT in a read-only transaction'), { code: '25006', severity: 'ERROR' })
    fake(() => err)
    const result = await postgresConnector.operations.fetch_rows.execute(ctx(), { sql: 'WITH x AS (INSERT INTO t VALUES (1) RETURNING *) SELECT * FROM x' })
    expect(result.error).toContain('read-only')
  })

  it('update_data allows only INSERT/UPDATE/DELETE and guards missing WHERE and row counts', async () => {
    const rec = fake(() => ({ rows: [], rowCount: 3 }))
    const run = (input: Record<string, unknown>) => postgresConnector.operations.update_data.execute(ctx(), input)
    expect((await run({ sql: 'DROP TABLE t' })).error).toContain('INSERT, UPDATE or DELETE')
    expect((await run({ sql: 'SELECT 1' })).error).toContain('INSERT, UPDATE or DELETE')
    expect((await run({ sql: 'UPDATE t SET a = 1' })).error).toContain('WHERE')
    expect((await run({ sql: 'DELETE FROM t' })).error).toContain('WHERE')
    expect((await run({ sql: "UPDATE t SET a = 1 WHERE b = 'x'; DROP TABLE t" })).error).toContain('one statement')
    expect(rec.configs).toHaveLength(0)

    const ok = await run({ sql: 'UPDATE t SET a = $1 WHERE id = $2', params: ['z', 7] })
    expect(ok.error).toBeUndefined()
    expect((ok.data as any).rowCount).toBe(3)
    expect(rec.queries[0].text).toBe('BEGIN')
    expect(rec.queries.map(q => q.text)).toContain('COMMIT')

    const tooMany = await run({ sql: 'DELETE FROM t WHERE a = 1', max_rows_affected: 2 })
    expect(tooMany.error).toContain('Nothing was changed')
    expect(rec.queries.map(q => q.text)).toContain('ROLLBACK')

    expect((await run({ sql: 'DELETE FROM t', allow_all_rows: true })).error).toBeUndefined()
    expect((await run({ sql: 'INSERT INTO t (a) VALUES ($1)', params: '["q"]' })).error).toBeUndefined()
  })

  it('never leaks the connection string or password in errors', async () => {
    fake(() => new Error('boom p@ss postgresql://app:p%40ss@db.example.com'))
    const result = await postgresConnector.operations.fetch_rows.execute(ctx(), { sql: 'SELECT 1' })
    expect(JSON.stringify(result)).not.toContain('p@ss')
    expect(JSON.stringify(result)).not.toContain('p%40ss')
  })

  it('maps connection failures to plain messages', async () => {
    setPostgresLookupForTest(async () => [{ address: '93.184.216.34' }])
    setPostgresClientFactoryForTest(() => ({
      connect: async () => { throw Object.assign(new Error('connect ECONNREFUSED 93.184.216.34:5433'), { code: 'ECONNREFUSED' }) },
      query: async () => ({ rows: [], rowCount: 0 }),
      end: async () => undefined,
    }))
    const result = await postgresConnector.operations.list_tables.execute(ctx(), {})
    expect(result.error).toContain('Could not connect')
    expect(result.error).not.toContain('93.184')
  })
})

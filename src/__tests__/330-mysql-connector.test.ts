import { afterEach, describe, expect, it } from 'bun:test'
import mysqlConnector, { setMysqlConnectionFactoryForTest, setMysqlLookupForTest, type MysqlLike } from '@/services/connectors/databases/mysql'
import { mysqlHostProblem, parseMysqlConnectionString } from '@/services/connectors/databases/postgres-target'
import { validateConnectorHostFields } from '@/services/connectors/host-safety'
import { loadIntegrationManifest } from '@/services/connector-sdk'
import type { ConnectorContext } from '@/services/connectors/types'

const CONN = 'mysql://app:p%40ss@db.example.com:3307/shop'
const ctx = (extra: Record<string, unknown> = {}) => ({ auth: { type: 'api_key', apiKey: CONN, ...extra }, env: {} } as unknown as ConnectorContext)

interface Rec { configs: any[]; calls: { kind: 'query' | 'execute'; sql: string; values?: unknown[] }[]; ended: number }
function fake(handler: (sql: string, values?: unknown[]) => [unknown, unknown] | Error = () => [[], []]): Rec {
  const rec: Rec = { configs: [], calls: [], ended: 0 }
  setMysqlLookupForTest(async () => [{ address: '93.184.216.34' }])
  setMysqlConnectionFactoryForTest(async config => {
    rec.configs.push(config)
    const run = (kind: 'query' | 'execute') => async (sql: string, values?: unknown[]): Promise<[unknown, unknown]> => {
      rec.calls.push({ kind, sql, values })
      if (/^(START TRANSACTION|COMMIT|ROLLBACK|SET SESSION)/.test(sql)) return [{}, []]
      const out = handler(sql, values)
      if (out instanceof Error) throw out
      return out
    }
    const connection: MysqlLike = { query: run('query'), execute: run('execute'), end: async () => { rec.ended++ } }
    return connection
  })
  return rec
}

describe('MySQL connector', () => {
  afterEach(() => { setMysqlConnectionFactoryForTest(null); setMysqlLookupForTest(null) })

  it('parses connection strings and refuses unsafe hosts at save time', () => {
    expect(parseMysqlConnectionString(CONN)).toEqual({ host: 'db.example.com', port: 3307, user: 'app', password: 'p@ss', database: 'shop' })
    expect(parseMysqlConnectionString('mysql://a:b@c.com/d')?.port).toBe(3306)
    expect(parseMysqlConnectionString('postgres://a:b@c.com/d')).toBeNull()
    for (const host of ['localhost', '127.0.0.1', '10.0.0.5', '169.254.169.254', 'db']) {
      expect(mysqlHostProblem(`mysql://a:b@${host}/d`)).not.toBeNull()
    }
    expect(validateConnectorHostFields('mysql', { apiKey: 'mysql://a:b@192.168.1.5/d' })).not.toBeNull()
    expect(validateConnectorHostFields('mysql', { apiKey: CONN })).toBeNull()
    expect(loadIntegrationManifest('mysql')?.operations.map(o => o.key).sort()).toEqual(['fetch_rows', 'list_tables', 'update_data'])
  })

  it('pins the resolved public IP, verifies TLS against the host name, and reads in a read-only transaction', async () => {
    const rec = fake(sql => (sql.includes('laylaflow_q') ? [[{ id: 1 }], [{ name: 'id' }]] : [[], []]))
    const result = await mysqlConnector.operations.fetch_rows.execute(ctx(), { sql: 'SELECT id FROM t WHERE a = ?', params: '["x"]' })
    expect(result.error).toBeUndefined()
    expect(rec.configs[0].host).toBe('93.184.216.34')
    expect(rec.configs[0].port).toBe(3307)
    expect(rec.configs[0].ssl).toEqual({ rejectUnauthorized: true, servername: 'db.example.com' })
    expect(rec.configs[0].multipleStatements).toBe(false)
    expect(rec.calls.map(c => c.sql)).toContain('START TRANSACTION READ ONLY')
    const select = rec.calls.find(c => c.sql.includes('laylaflow_q'))!
    expect(select.values).toEqual(['x'])
    expect(select.sql).toContain('LIMIT 101')
    expect((result.data as any).rows).toEqual([{ id: 1 }])
    expect(rec.ended).toBe(1)
  })

  it('refuses a name that resolves to a private address without opening a connection', async () => {
    const rec = fake()
    setMysqlLookupForTest(async () => [{ address: '172.16.0.9' }])
    const result = await mysqlConnector.operations.list_tables.execute(ctx(), {})
    expect(result.error).toContain('private')
    expect(rec.configs).toHaveLength(0)
  })

  it('fetch_rows runs one SELECT only and caps rows', async () => {
    const rec = fake(() => [Array.from({ length: 6 }, (_, i) => ({ i })), []])
    for (const sql of ['DELETE FROM t', 'SELECT 1; DROP TABLE t', 'UPDATE t SET a = 1']) {
      expect((await mysqlConnector.operations.fetch_rows.execute(ctx(), { sql })).error).toBeTruthy()
    }
    expect(rec.configs).toHaveLength(0)
    const ok = await mysqlConnector.operations.fetch_rows.execute(ctx(), { sql: "SELECT ';' AS x", max_rows: 5 })
    expect((ok.data as any).rows).toHaveLength(5)
    expect((ok.data as any).truncated).toBe(true)
  })

  it('update_data allows only INSERT/UPDATE/DELETE and guards missing WHERE and row counts', async () => {
    const rec = fake(() => [{ affectedRows: 3, insertId: 9 }, []])
    const run = (input: Record<string, unknown>) => mysqlConnector.operations.update_data.execute(ctx(), input)
    expect((await run({ sql: 'DROP TABLE t' })).error).toContain('INSERT, UPDATE or DELETE')
    expect((await run({ sql: 'UPDATE t SET a = 1' })).error).toContain('WHERE')
    expect((await run({ sql: 'DELETE FROM t' })).error).toContain('WHERE')
    expect((await run({ sql: 'UPDATE t SET a = 1 WHERE b = 2; DROP TABLE t' })).error).toContain('one statement')
    expect(rec.configs).toHaveLength(0)
    const ok = await run({ sql: 'UPDATE t SET a = ? WHERE id = ?', params: ['z', 7] })
    expect(ok.error).toBeUndefined()
    expect((ok.data as any).rowCount).toBe(3)
    expect(rec.calls.map(c => c.sql)).toContain('START TRANSACTION')
    expect(rec.calls.map(c => c.sql)).toContain('COMMIT')
    const tooMany = await run({ sql: 'DELETE FROM t WHERE a = 1', max_rows_affected: 2 })
    expect(tooMany.error).toContain('Nothing was changed')
    expect(rec.calls.map(c => c.sql)).toContain('ROLLBACK')
    expect((await run({ sql: 'DELETE FROM t', allow_all_rows: true })).error).toBeUndefined()
  })

  it('maps driver errors to plain messages and never leaks the password', async () => {
    fake(() => Object.assign(new Error('x p@ss mysql://app:p%40ss@db.example.com'), { code: 'ER_ACCESS_DENIED_ERROR' }))
    const denied = await mysqlConnector.operations.fetch_rows.execute(ctx(), { sql: 'SELECT 1' })
    expect(denied.error).toContain('user name or password')
    expect(JSON.stringify(denied)).not.toContain('p@ss')
    fake(() => Object.assign(new Error('read only'), { code: 'ER_CANT_EXECUTE_IN_READ_ONLY_TRANSACTION' }))
    expect((await mysqlConnector.operations.fetch_rows.execute(ctx(), { sql: 'WITH x AS (SELECT 1) SELECT * FROM x' })).error).toContain('read-only')
    setMysqlLookupForTest(async () => [{ address: '93.184.216.34' }])
    setMysqlConnectionFactoryForTest(async () => { throw Object.assign(new Error('connect ECONNREFUSED 93.184.216.34:3307'), { code: 'ECONNREFUSED' }) })
    const down = await mysqlConnector.operations.list_tables.execute(ctx(), {})
    expect(down.error).toContain('Could not connect')
    expect(down.error).not.toContain('93.184')
  })
})

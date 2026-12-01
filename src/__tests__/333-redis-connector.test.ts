import { afterEach, describe, expect, it } from 'bun:test'
import redisConnector, { setRedisClientFactoryForTest, setRedisLookupForTest, type RedisLike } from '@/services/connectors/databases/redis'
import { parseRedisConnectionString, redisHostProblem } from '@/services/connectors/databases/postgres-target'
import { validateConnectorHostFields } from '@/services/connectors/host-safety'
import { isReadOperationKey, isWriteOperationKey } from '@/lib/write-operations'
import { list } from '@/services/connector-sdk'
import type { ConnectorContext } from '@/services/connectors/types'

const CONN = 'rediss://default:p%40ss@cache.example.com:6380/2'
const ctx = (extra: Record<string, unknown> = {}) => ({ auth: { type: 'api_key', apiKey: CONN, ...extra }, env: {} } as unknown as ConnectorContext)

interface Rec { options: any[]; calls: string[]; quit: number }
function fake(overrides: Partial<RedisLike> = {}): Rec {
  const rec: Rec = { options: [], calls: [], quit: 0 }
  setRedisLookupForTest(async () => [{ address: '93.184.216.34' }])
  setRedisClientFactoryForTest(options => {
    rec.options.push(options)
    const log = (name: string, value: unknown) => async (...args: unknown[]) => { rec.calls.push(`${name} ${args.join(' ')}`.trim()); return value }
    const client = {
      connect: async () => undefined,
      quit: async () => { rec.quit++ },
      disconnect: () => undefined,
      type: log('type', 'string'), get: log('get', 'hello'), strlen: log('strlen', 5), pttl: log('pttl', 4500),
      hlen: log('hlen', 1), hscan: log('hscan', ['0', ['a', '1']]), llen: log('llen', 2), lrange: log('lrange', ['x', 'y']),
      scard: log('scard', 1), sscan: log('sscan', ['0', ['m']]), zcard: log('zcard', 1), zrange: log('zrange', ['one', '1.5']),
      scan: log('scan', ['0', ['user:1', 'user:2']]), set: log('set', 'OK'), del: log('del', 1),
      ...overrides,
    } as unknown as RedisLike
    return client
  })
  return rec
}

describe('Redis connector', () => {
  afterEach(() => { setRedisClientFactoryForTest(null); setRedisLookupForTest(null) })

  it('requires rediss (TLS) and a public host when a credential is saved', () => {
    expect(parseRedisConnectionString(CONN)).toEqual({ host: 'cache.example.com', port: 6380, user: 'default', password: 'p@ss', database: '2' })
    expect(parseRedisConnectionString('rediss://:secret@host.example.com')).toMatchObject({ user: '', password: 'secret', port: 6379, database: '' })
    expect(parseRedisConnectionString('redis://default:x@host.example.com')).toBeNull()
    expect(redisHostProblem('redis://default:x@host.example.com')).toContain('rediss')
    for (const host of ['localhost', '127.0.0.1', '10.0.0.5', 'redis']) expect(redisHostProblem(`rediss://u:p@${host}:6379`)).not.toBeNull()
    expect(validateConnectorHostFields('redis', { apiKey: 'rediss://u:p@192.168.0.2' })).not.toBeNull()
    expect(validateConnectorHostFields('redis', { apiKey: CONN })).toBeNull()
  })

  it('offers only fixed operations, classified as reads and writes', () => {
    const app = list().find(item => item.key === 'redis')!
    expect(app.operations.map(o => o.key).sort()).toEqual(['delete_key', 'get_value', 'list_keys', 'update_value'])
    expect(Object.keys(redisConnector.operations).sort()).toEqual(['delete_key', 'get_value', 'list_keys', 'update_value'])
    expect(isReadOperationKey('get_value') && isReadOperationKey('list_keys')).toBe(true)
    expect(isWriteOperationKey('update_value') && isWriteOperationKey('delete_key')).toBe(true)
  })

  it('connects to the pinned public IP over TLS checked against the host name', async () => {
    const rec = fake()
    const result = await redisConnector.operations.get_value.execute(ctx(), { key: 'greeting' })
    expect(result.error).toBeUndefined()
    expect(rec.options[0]).toMatchObject({ host: '93.184.216.34', port: 6380, username: 'default', password: 'p@ss', db: 2, lazyConnect: true, maxRetriesPerRequest: 0 })
    expect(rec.options[0].tls).toEqual({ rejectUnauthorized: true, servername: 'cache.example.com' })
    expect(rec.quit).toBe(1)
    expect((result.data as any)).toMatchObject({ exists: true, type: 'string', value: 'hello', ttlSeconds: 5 })
    const relaxed = fake()
    await redisConnector.operations.list_keys.execute(ctx({ sslMode: 'no-verify' }), {})
    expect(relaxed.options[0].tls.rejectUnauthorized).toBe(false)
  })

  it('refuses a name resolving to a private address without opening a connection', async () => {
    const rec = fake()
    setRedisLookupForTest(async () => [{ address: '192.168.1.10' }])
    const result = await redisConnector.operations.get_value.execute(ctx(), { key: 'a' })
    expect(result.error).toContain('private')
    expect(rec.options).toHaveLength(0)
  })

  it('reads each value type and reports missing keys', async () => {
    const run = async (type: string) => {
      fake({ type: async () => type })
      return (await redisConnector.operations.get_value.execute(ctx(), { key: 'k' })).data as any
    }
    expect((await run('hash')).value).toEqual({ a: '1' })
    expect((await run('list')).value).toEqual(['x', 'y'])
    expect((await run('set')).value).toEqual(['m'])
    expect((await run('zset')).value).toEqual([{ member: 'one', score: 1.5 }])
    expect((await run('stream')).note).toContain('cannot be read')
    expect(await run('none')).toMatchObject({ exists: false, value: null })
    fake({ strlen: async () => 5_000_000 })
    expect((await redisConnector.operations.get_value.execute(ctx(), { key: 'big' })).error).toContain('limit')
  })

  it('lists keys with SCAN and a bounded count, never KEYS', async () => {
    const rec = fake({ scan: async () => ['0', Array.from({ length: 10 }, (_, i) => `k${i}`)] })
    const result = await redisConnector.operations.list_keys.execute(ctx(), { pattern: 'k*', limit: 3 })
    expect((result.data as any).keys).toEqual(['k0', 'k1', 'k2'])
    expect((result.data as any).truncated).toBe(true)
    expect(rec.calls.some(c => c.startsWith('keys'))).toBe(false)
    expect((await redisConnector.operations.list_keys.execute(ctx(), { pattern: 'x'.repeat(201) })).error).toContain('pattern')
  })

  it('validates keys and values and sends only SET/DEL for writes', async () => {
    const rec = fake()
    const set = redisConnector.operations.update_value.execute
    expect((await set(ctx(), { key: '', value: 'a' })).error).toContain('key')
    expect((await set(ctx(), { key: 'a\nb', value: 'a' })).error).toContain('key')
    expect((await set(ctx(), { key: 'a' })).error).toContain('value')
    expect((await set(ctx(), { key: 'a', value: 'x', ttl_seconds: 0 })).error).toContain('ttl_seconds')
    expect((await set(ctx(), { key: 'a', value: 'x'.repeat(1_000_001) })).error).toContain('limit')
    expect(rec.options).toHaveLength(0)
    const ok = await set(ctx(), { key: 'a', value: { n: 1 }, ttl_seconds: 60, only_if_missing: true })
    expect(ok.data).toEqual({ key: 'a', set: true })
    expect(rec.calls.at(-1)).toBe('set a {"n":1} EX 60 NX')
    const deleted = await redisConnector.operations.delete_key.execute(ctx(), { key: 'a' })
    expect(deleted.data).toEqual({ key: 'a', deleted: true })
    expect(rec.calls.at(-1)).toBe('del a')
  })

  it('maps errors to plain messages and never leaks the password or address', async () => {
    fake({ type: async () => { throw new Error('WRONGPASS invalid username-password pair p@ss') } })
    const wrong = await redisConnector.operations.get_value.execute(ctx(), { key: 'a' })
    expect(wrong.error).toContain('user name or password')
    expect(JSON.stringify(wrong)).not.toContain('p@ss')
    setRedisLookupForTest(async () => [{ address: '93.184.216.34' }])
    setRedisClientFactoryForTest(() => ({ connect: async () => { throw new Error('connect ECONNREFUSED 93.184.216.34:6380') }, disconnect: () => undefined } as unknown as RedisLike))
    const down = await redisConnector.operations.list_keys.execute(ctx(), {})
    expect(down.error).toContain('Could not connect')
    expect(down.error).not.toContain('93.184')
  })
})

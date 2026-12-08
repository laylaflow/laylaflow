import Redis, { type RedisOptions } from 'ioredis'
import { UnsafeUrlError, isPrivateAddress, resolvePublicAddresses } from '@/lib/url-safety'
import type { ConnectorContext, ConnectorDefinition, ConnectorResponse } from '../types'
import { parseRedisConnectionString, redisHostProblem } from './postgres-target'
import { DatabaseInputError } from './shared'

/**
 * Redis connector. Same host rules as the SQL connectors (see README.md in this folder): public hosts
 * only with the address pinned after DNS resolution, TLS always on (rediss://) and checked against the
 * host name (sslMode "no-verify" is the explicit opt-out), bounded time and result size.
 *
 * Redis has no read-only transaction, so instead of free-form commands this connector offers a fixed set
 * of operations. EVAL, CONFIG, FLUSHALL, KEYS and the other dangerous commands cannot be sent at all.
 * The two write operations (set and delete one key) are meant to sit behind Human Approval.
 */
const CONNECT_TIMEOUT_MS = 10_000
const COMMAND_TIMEOUT_MS = 10_000
const MAX_VALUE_BYTES = 1_000_000
const MAX_ITEMS = 200
const DEFAULT_KEYS = 50
const MAX_KEYS = 500
const MAX_SCAN_ROUNDS = 40
const MAX_TTL_SECONDS = 31_536_000

/** The slice of ioredis this connector uses, so tests can supply a fake. */
export interface RedisLike {
  connect(): Promise<unknown>
  quit(): Promise<unknown>
  disconnect(): void
  on?(event: string, listener: (...args: unknown[]) => void): unknown
  type(key: string): Promise<string>
  get(key: string): Promise<string | null>
  strlen(key: string): Promise<number>
  pttl(key: string): Promise<number>
  hlen(key: string): Promise<number>
  hscan(key: string, cursor: string, ...args: unknown[]): Promise<[string, string[]]>
  llen(key: string): Promise<number>
  lrange(key: string, start: number, stop: number): Promise<string[]>
  scard(key: string): Promise<number>
  sscan(key: string, cursor: string, ...args: unknown[]): Promise<[string, string[]]>
  zcard(key: string): Promise<number>
  zrange(key: string, start: number, stop: number, withScores: 'WITHSCORES'): Promise<string[]>
  scan(cursor: string, ...args: unknown[]): Promise<[string, string[]]>
  set(key: string, value: string, ...args: unknown[]): Promise<'OK' | null>
  del(key: string): Promise<number>
}

type ClientFactory = (options: RedisOptions) => RedisLike
const realFactory: ClientFactory = options => new Redis(options) as unknown as RedisLike
let clientFactory: ClientFactory = realFactory

/** Test seam: replace the driver so tests never open a socket. Pass null to restore. */
export function setRedisClientFactoryForTest(factory: ClientFactory | null): void {
  clientFactory = factory ?? realFactory
}
let resolveForTest: ((hostname: string) => Promise<Array<{ address: string }>>) | null = null
/** Test seam: replace the DNS lookup. */
export function setRedisLookupForTest(fn: ((hostname: string) => Promise<Array<{ address: string }>>) | null): void {
  resolveForTest = fn
}

function friendlyError(err: unknown): string {
  if (err instanceof DatabaseInputError || err instanceof UnsafeUrlError) return err.message
  const e = err as { code?: string; message?: string }
  const text = `${e?.code ?? ''} ${e?.message ?? ''}`
  if (/WRONGPASS|NOAUTH|invalid password|AUTH/i.test(text)) return 'Redis refused the user name or password'
  if (/NOPERM/i.test(text)) return 'This Redis user is not allowed to run that command'
  if (/WRONGTYPE/i.test(text)) return 'That key holds a different kind of value than this step expects'
  if (/READONLY/i.test(text)) return 'This Redis server is a read-only replica'
  if (/self.signed|certificate|CERT_|unable to verify|hostname/i.test(text)) return 'The Redis certificate could not be verified. If your provider uses its own certificate authority, set SSL mode to no-verify on the credential'
  if (/ECONNREFUSED|ENOTFOUND|ETIMEDOUT|ECONNRESET|EHOSTUNREACH|ENETUNREACH|EAI_AGAIN|timed out|Connection is closed|Command timed out|ERR_SSL|wrong version number/i.test(text)) {
    return 'Could not connect to Redis. Check the host and port, that the server accepts TLS connections from the internet, and that the address starts with rediss://'
  }
  return 'The Redis request failed'
}

async function connect(ctx: ConnectorContext): Promise<RedisLike> {
  const auth = ctx.auth as Record<string, unknown>
  const raw = auth.connectionString || auth.apiKey || auth.api_key
  const target = parseRedisConnectionString(raw)
  if (!target) throw new DatabaseInputError('A connection string is required, for example rediss://default:password@host:6379 (rediss with two s, because TLS is required)')
  const hostProblem = redisHostProblem(raw)
  if (hostProblem) throw new DatabaseInputError(hostProblem)
  const db = target.database ? Number(target.database) : 0
  if (!Number.isInteger(db) || db < 0 || db > 255) throw new DatabaseInputError('The database in the connection string must be a number such as /0')
  const verify = String(auth.sslMode || 'verify') !== 'no-verify'
  const isIp = /^[\d.]+$/.test(target.host) || target.host.includes(':')
  if (isIp && isPrivateAddress(target.host)) throw new DatabaseInputError('The Redis host must be a public address')
  const addresses = isIp
    ? [{ address: target.host }]
    : await resolvePublicAddresses(target.host, { lookupFn: resolveForTest ?? undefined })

  let lastError: unknown
  for (const { address } of addresses.slice(0, 3)) {
    const client = clientFactory({
      host: address,
      port: target.port,
      username: target.user || undefined,
      password: target.password || undefined,
      db,
      tls: { rejectUnauthorized: verify, ...(isIp ? {} : { servername: target.host }) },
      connectTimeout: CONNECT_TIMEOUT_MS,
      commandTimeout: COMMAND_TIMEOUT_MS,
      maxRetriesPerRequest: 0,
      enableOfflineQueue: false,
      retryStrategy: () => null,
      lazyConnect: true,
      connectionName: 'laylaflow',
    })
    client.on?.('error', () => undefined)
    try {
      await client.connect()
      return client
    } catch (err) {
      lastError = err
      client.disconnect()
    }
  }
  throw lastError
}

async function withClient(ctx: ConnectorContext, work: (client: RedisLike) => Promise<ConnectorResponse>): Promise<ConnectorResponse> {
  let client: RedisLike | null = null
  try {
    client = await connect(ctx)
    return await work(client)
  } catch (err) {
    return { data: null, error: friendlyError(err) }
  } finally {
    if (client) {
      try { await client.quit() } catch { client.disconnect() }
    }
  }
}

function keyName(input: Record<string, unknown>): string {
  const key = String(input.key ?? '')
  if (!key || key.length > 512 || /[\u0000-\u001f\u007f]/.test(key)) throw new DatabaseInputError('key is required (1-512 characters, no control characters)')
  return key
}

function guarded(run: () => Promise<ConnectorResponse>): Promise<ConnectorResponse> {
  return run().catch(err => ({ data: null, error: friendlyError(err) }))
}

function pairsToObject(flat: string[]): Record<string, string> {
  const out: Record<string, string> = {}
  for (let i = 0; i + 1 < flat.length; i += 2) out[flat[i]] = flat[i + 1]
  return out
}

const redisConnector: ConnectorDefinition = {
  key: 'redis',
  name: 'Redis',
  async testConnection(ctx) {
    const result = await withClient(ctx, async client => {
      await client.scan('0', 'COUNT', 1)
      return { data: { ok: true } }
    })
    return !result.error
  },
  operations: {
    get_value: {
      name: 'Get Value',
      description: 'Read one key. Works for text values, hashes, lists, sets and sorted sets (up to 200 items of a collection).',
      execute: (ctx, input) => guarded(async () => {
        const key = keyName(input)
        return withClient(ctx, async client => {
          const type = await client.type(key)
          if (type === 'none') return { data: { exists: false, key, type: 'none', value: null } }
          const ttlMs = await client.pttl(key)
          const ttlSeconds = ttlMs >= 0 ? Math.ceil(ttlMs / 1000) : null
          const base = { exists: true, key, type, ttlSeconds }
          if (type === 'string') {
            const length = await client.strlen(key)
            if (length > MAX_VALUE_BYTES) return { data: null, error: `That value is ${length} bytes, over the ${MAX_VALUE_BYTES} byte limit` }
            return { data: { ...base, value: await client.get(key) } }
          }
          if (type === 'hash') {
            const size = await client.hlen(key)
            const [, flat] = await client.hscan(key, '0', 'COUNT', MAX_ITEMS)
            const value = pairsToObject(flat)
            return { data: { ...base, value, size, truncated: Object.keys(value).length < size } }
          }
          if (type === 'list') {
            const size = await client.llen(key)
            return { data: { ...base, value: await client.lrange(key, 0, MAX_ITEMS - 1), size, truncated: size > MAX_ITEMS } }
          }
          if (type === 'set') {
            const size = await client.scard(key)
            const [, members] = await client.sscan(key, '0', 'COUNT', MAX_ITEMS)
            const value = members.slice(0, MAX_ITEMS)
            return { data: { ...base, value, size, truncated: value.length < size } }
          }
          if (type === 'zset') {
            const size = await client.zcard(key)
            const flat = await client.zrange(key, 0, MAX_ITEMS - 1, 'WITHSCORES')
            const value: { member: string; score: number }[] = []
            for (let i = 0; i + 1 < flat.length; i += 2) value.push({ member: flat[i], score: Number(flat[i + 1]) })
            return { data: { ...base, value, size, truncated: size > MAX_ITEMS } }
          }
          return { data: { ...base, value: null, note: `Values of type ${type} cannot be read here` } }
        })
      }),
    },
    list_keys: {
      name: 'List Keys',
      description: 'List key names matching a pattern (for example user:*). Uses SCAN, so it never blocks the server.',
      execute: (ctx, input) => guarded(async () => {
        const pattern = String(input.pattern ?? '*').trim() || '*'
        if (pattern.length > 200 || /[\u0000-\u001f\u007f]/.test(pattern)) throw new DatabaseInputError('pattern must be at most 200 characters')
        const limit = Math.min(Math.max(Math.floor(Number(input.limit)) || DEFAULT_KEYS, 1), MAX_KEYS)
        return withClient(ctx, async client => {
          const found = new Set<string>()
          let cursor = '0'
          let rounds = 0
          do {
            const [next, batch] = await client.scan(cursor, 'MATCH', pattern, 'COUNT', 200)
            for (const key of batch) found.add(key)
            cursor = next
            rounds++
          } while (cursor !== '0' && found.size < limit && rounds < MAX_SCAN_ROUNDS)
          const keys = [...found].slice(0, limit)
          return { data: { keys, count: keys.length, truncated: cursor !== '0' || found.size > limit } }
        })
      }),
    },
    update_value: {
      name: 'Set Value',
      description: 'Set one text key, replacing any value it holds. Optionally expire it after a number of seconds, or only set it when it does not exist yet. Writes data — put a Human Approval step before this.',
      execute: (ctx, input) => guarded(async () => {
        const key = keyName(input)
        const raw = input.value
        const value = typeof raw === 'string' ? raw : raw === undefined || raw === null ? '' : JSON.stringify(raw)
        if (raw === undefined || raw === null) throw new DatabaseInputError('value is required')
        if (Buffer.byteLength(value) > MAX_VALUE_BYTES) throw new DatabaseInputError(`value is over the ${MAX_VALUE_BYTES} byte limit`)
        const args: unknown[] = []
        if (input.ttl_seconds !== undefined && input.ttl_seconds !== '') {
          const ttl = Number(input.ttl_seconds)
          if (!Number.isInteger(ttl) || ttl < 1 || ttl > MAX_TTL_SECONDS) throw new DatabaseInputError(`ttl_seconds must be a whole number from 1 to ${MAX_TTL_SECONDS}`)
          args.push('EX', ttl)
        }
        if (input.only_if_missing === true || input.only_if_missing === 'true') args.push('NX')
        return withClient(ctx, async client => {
          const reply = await client.set(key, value, ...args)
          return { data: { key, set: reply === 'OK' } }
        })
      }),
    },
    delete_key: {
      name: 'Delete Key',
      description: 'Delete one key. Writes data — put a Human Approval step before this.',
      execute: (ctx, input) => guarded(async () => {
        const key = keyName(input)
        return withClient(ctx, async client => ({ data: { key, deleted: (await client.del(key)) > 0 } }))
      }),
    },
  },
}

export default redisConnector

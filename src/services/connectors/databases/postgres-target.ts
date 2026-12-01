import { isPrivateAddress } from '@/lib/url-safety'

// Pure connection-string helpers, kept apart from the pg driver so host-safety.ts can use them cheaply.
export interface DatabaseTarget {
  host: string
  port: number
  user: string
  password: string
  database: string
}

export type PostgresTarget = DatabaseTarget

/** Parse scheme://user:pass@host:port/db for the given schemes. Returns null for anything else. */
export function parseDatabaseConnectionString(raw: unknown, schemes: string[], defaultPort: number, opts: { requireUser?: boolean; requireDatabase?: boolean } = {}): DatabaseTarget | null {
  const value = String(raw ?? '').trim()
  if (!value || value.length > 2000) return null
  let url: URL
  try {
    url = new URL(value)
  } catch {
    return null
  }
  if (!schemes.includes(url.protocol)) return null
  const host = url.hostname.replace(/^\[|\]$/g, '').toLowerCase()
  if (!host) return null
  const port = url.port ? Number(url.port) : defaultPort
  if (!Number.isInteger(port) || port < 1 || port > 65535) return null
  let user = ''
  let password = ''
  let database = ''
  try {
    user = decodeURIComponent(url.username)
    password = decodeURIComponent(url.password)
    database = decodeURIComponent(url.pathname.replace(/^\//, ''))
  } catch {
    return null
  }
  if ((opts.requireUser !== false && !user) || (opts.requireDatabase !== false && !database)) return null
  return { host, port, user, password, database }
}

/** Quick, DNS-free check used when a credential is saved: refuses localhost and private IP literals. */
export function databaseHostProblem(target: DatabaseTarget | null, example: string): string | null {
  if (!target) return `connectionString must look like ${example}`
  const host = target.host
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal') || !host.includes('.') && !host.includes(':')) {
    return 'The database host must be a public address (localhost and internal names are not allowed)'
  }
  if (/^[\d.]+$/.test(host) || host.includes(':')) {
    if (isPrivateAddress(host)) return 'The database host must be a public address (private and local IP addresses are not allowed)'
  }
  return null
}

export function parsePostgresConnectionString(raw: unknown): DatabaseTarget | null {
  return parseDatabaseConnectionString(raw, ['postgres:', 'postgresql:'], 5432)
}

export function postgresHostProblem(raw: unknown): string | null {
  return databaseHostProblem(parsePostgresConnectionString(raw), 'postgresql://user:password@host:5432/database')
}

export function parseMysqlConnectionString(raw: unknown): DatabaseTarget | null {
  return parseDatabaseConnectionString(raw, ['mysql:', 'mariadb:'], 3306)
}

export function mysqlHostProblem(raw: unknown): string | null {
  return databaseHostProblem(parseMysqlConnectionString(raw), 'mysql://user:password@host:3306/database')
}

/** rediss://[user:]password@host:6379[/db]. Plain redis:// is refused: LaylaFlow only connects over TLS. */
export function parseRedisConnectionString(raw: unknown): DatabaseTarget | null {
  return parseDatabaseConnectionString(raw, ['rediss:'], 6379, { requireUser: false, requireDatabase: false })
}

export function redisHostProblem(raw: unknown): string | null {
  return databaseHostProblem(parseRedisConnectionString(raw), 'rediss://default:password@host:6379 (rediss with two s, because TLS is required)')
}

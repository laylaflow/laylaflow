import { isPrivateAddress } from '@/lib/url-safety'

// Pure connection-string helpers, kept apart from the pg driver so host-safety.ts can use them cheaply.
export interface PostgresTarget {
  host: string
  port: number
  user: string
  password: string
  database: string
}

/** Parse postgres://user:pass@host:port/db. Returns null for anything else. */
export function parsePostgresConnectionString(raw: unknown): PostgresTarget | null {
  const value = String(raw ?? '').trim()
  if (!value || value.length > 2000) return null
  let url: URL
  try {
    url = new URL(value)
  } catch {
    return null
  }
  if (url.protocol !== 'postgres:' && url.protocol !== 'postgresql:') return null
  const host = url.hostname.replace(/^\[|\]$/g, '').toLowerCase()
  if (!host) return null
  const port = url.port ? Number(url.port) : 5432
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
  if (!user || !database) return null
  return { host, port, user, password, database }
}

/** Quick, DNS-free check used when a credential is saved: refuses localhost and private IP literals. */
export function postgresHostProblem(raw: unknown): string | null {
  const target = parsePostgresConnectionString(raw)
  if (!target) return 'connectionString must look like postgresql://user:password@host:5432/database'
  const host = target.host
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal') || !host.includes('.') && !host.includes(':')) {
    return 'The database host must be a public address (localhost and internal names are not allowed)'
  }
  if (/^[\d.]+$/.test(host) || host.includes(':')) {
    if (isPrivateAddress(host)) return 'The database host must be a public address (private and local IP addresses are not allowed)'
  }
  return null
}

interface EnvSpec {
  key: string
  required: boolean
  description: string
}

const envSpecs: EnvSpec[] = [
  { key: 'NEXT_PUBLIC_SUPABASE_URL', required: true, description: 'Supabase project URL' },
  { key: 'NEXT_PUBLIC_SUPABASE_ANON_KEY', required: true, description: 'Supabase anon/public key' },
  { key: 'SUPABASE_SERVICE_ROLE_KEY', required: true, description: 'Supabase service role key' },
  { key: 'CREDENTIAL_ENCRYPTION_KEY', required: true, description: '32-byte hex key for AES-256-GCM credential encryption' },
  { key: 'DATA_ENCRYPTION_KEY', required: process.env.NODE_ENV === 'production', description: 'Independent 32-byte hex key for AES-256-GCM sensitive-column encryption' },
  { key: 'SUPABASE_JWT_SECRET', required: false, description: 'Local Supabase HS256 fallback only; hosted projects use JWKS' },
  { key: 'REDIS_URL', required: process.env.NODE_ENV === 'production', description: 'Redis URL for durable BullMQ queues and distributed rate limiting' },
  { key: 'NEXT_PUBLIC_APP_URL', required: process.env.NODE_ENV === 'production', description: 'Canonical public application URL' },
  { key: 'R2_ENDPOINT', required: false, description: 'S3-compatible Cloudflare R2 endpoint for 24-hour social media hosting' },
  { key: 'R2_ACCESS_KEY', required: false, description: 'Server-only Cloudflare R2 access key' },
  { key: 'R2_SECRET_KEY', required: false, description: 'Server-only Cloudflare R2 secret key' },
  { key: 'R2_PUBLIC_BASE_URL', required: false, description: 'HTTPS public media domain for staged social media files' },
  { key: 'R2_BUCKET_NAME', required: false, description: 'R2 temporary media bucket (defaults to laylaflow-ephemeral-media)' },
  { key: 'TRUSTED_PROXY_HOPS', required: false, description: 'Number of trusted reverse proxies in front of the app (default 1). Controls which X-Forwarded-For entry is believed' },
  { key: 'RATE_LIMIT_PER_MIN', required: false, description: 'Rate limit per user per minute (default: 100)' },
] as const

let _validated = false

export function validateEnv(): { valid: boolean; missing: string[] } {
  if (_validated) return { valid: true, missing: [] }

  const missing: string[] = []
  for (const spec of envSpecs) {
    if (spec.required && !process.env[spec.key]) {
      missing.push(spec.key)
    }
  }

  const r2Keys = ['R2_ENDPOINT', 'R2_ACCESS_KEY', 'R2_SECRET_KEY', 'R2_PUBLIC_BASE_URL']
  const r2Configured = r2Keys.some(key => Boolean(process.env[key]))
  if (r2Configured) {
    for (const key of r2Keys) if (!process.env[key]) missing.push(key)
  }

  const credentialKey = process.env.CREDENTIAL_ENCRYPTION_KEY || ''
  if (!/^[0-9a-fA-F]{64}$/.test(credentialKey)) missing.push('CREDENTIAL_ENCRYPTION_KEY(64 hex characters)')

  const dataKey = process.env.DATA_ENCRYPTION_KEY || ''
  if ((process.env.NODE_ENV === 'production' || dataKey.length > 0) && !/^[0-9a-fA-F]{64}$/.test(dataKey)) {
    missing.push('DATA_ENCRYPTION_KEY(64 hex characters)')
  }

  for (const keyName of ['CREDENTIAL_ENCRYPTION_PREVIOUS_KEYS', 'DATA_ENCRYPTION_PREVIOUS_KEYS']) {
    const values = (process.env[keyName] || '').split(/[,;]/).map(value => value.trim()).filter(Boolean)
    if (values.some(value => !/^[0-9a-fA-F]{64}$/.test(value))) {
      missing.push(`${keyName}(comma- or semicolon-separated 64-character hex keys)`)
    }
  }

  if (process.env.NODE_ENV === 'production' && !/^https:\/\/[^\s]+$/.test(process.env.NEXT_PUBLIC_APP_URL || '')) {
    missing.push('NEXT_PUBLIC_APP_URL(https URL)')
  }
  if (missing.length === 0) _validated = true

  return { valid: missing.length === 0, missing }
}

/**
 * Validate required env vars and throw if any are missing.
 * Call this once at application startup (e.g. instrumentation.ts).
 */
export function requireValidEnv(): void {
  const { valid, missing } = validateEnv()
  if (!valid) {
    throw new Error(
      `Missing required environment variables: ${missing.join(', ')}\n` +
      `Set these in your .env.local or deployment environment before starting the server.`,
    )
  }
}

/**
 * Plain-words problem with REDIS_URL, or null when it is fine (or unset).
 * Only the worker refuses to start on it: the web server can still serve pages and report the
 * problem through /api/v1/health, so one bad queue setting never takes the whole site down.
 * The value is never echoed because it can hold a password.
 */
export function redisUrlProblem(): string | null {
  const redisUrl = process.env.REDIS_URL
  if (!redisUrl) return null
  try {
    if (['redis:', 'rediss:'].includes(new URL(redisUrl).protocol)) return null
  } catch { /* falls through to the message below */ }
  return 'REDIS_URL is not a valid address. It must look like redis://default:PASSWORD@HOST:PORT (rediss:// for TLS).'
}

/** Test-only: forget a cached successful validation so a test can change the environment. */
export function _resetEnvValidationForTesting(): void {
  _validated = false
}

export { envSpecs }
export type { EnvSpec }

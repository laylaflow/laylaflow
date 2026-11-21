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
  { key: 'JWT_SECRET', required: false, description: 'Not currently used: tokens are verified only against the Supabase JWKS endpoint' },
  { key: 'REDIS_URL', required: process.env.NODE_ENV === 'production', description: 'Redis URL for durable BullMQ queues and distributed rate limiting' },
  { key: 'NEXT_PUBLIC_APP_URL', required: process.env.NODE_ENV === 'production', description: 'Canonical public application URL' },
  { key: 'TRUSTED_PROXY_HOPS', required: false, description: 'Number of trusted reverse proxies in front of the app (default 1). Controls which X-Forwarded-For entry is believed' },
  { key: 'RATE_LIMIT_PER_MIN', required: false, description: 'Rate limit per user per minute (default: 100)' },
] as const

/**
 * Bridge renamed deployment variables without breaking existing Railway or
 * self-hosted environments. LaylaFlow-prefixed values take precedence when
 * both names are present; legacy values remain accepted as a fallback.
 */
const environmentAliases = {
  FLOWPILOT_WORKFLOW_GENERATION_MODEL: 'LAYLAFLOW_WORKFLOW_GENERATION_MODEL',
  FLOWPILOT_AI_OPENAI_PRICING_REGION: 'LAYLAFLOW_AI_OPENAI_PRICING_REGION',
  FLOWPILOT_AI_OPENAI_PRICING_TIER: 'LAYLAFLOW_AI_OPENAI_PRICING_TIER',
  FLOWPILOT_AI_OPENAI_PRICING_RATE_TYPE: 'LAYLAFLOW_AI_OPENAI_PRICING_RATE_TYPE',
  FLOWPILOT_AI_ANTHROPIC_PRICING_REGION: 'LAYLAFLOW_AI_ANTHROPIC_PRICING_REGION',
  FLOWPILOT_AI_ANTHROPIC_PRICING_TIER: 'LAYLAFLOW_AI_ANTHROPIC_PRICING_TIER',
  FLOWPILOT_AI_ANTHROPIC_PRICING_RATE_TYPE: 'LAYLAFLOW_AI_ANTHROPIC_PRICING_RATE_TYPE',
  FLOWPILOT_AI_GEMINI_PRICING_REGION: 'LAYLAFLOW_AI_GEMINI_PRICING_REGION',
  FLOWPILOT_AI_GEMINI_PRICING_TIER: 'LAYLAFLOW_AI_GEMINI_PRICING_TIER',
  FLOWPILOT_AI_GEMINI_PRICING_RATE_TYPE: 'LAYLAFLOW_AI_GEMINI_PRICING_RATE_TYPE',
  FLOWPILOT_LOCAL_AI_BASE_URL: 'LAYLAFLOW_LOCAL_AI_BASE_URL',
  FLOWPILOT_PURE_NODE_CONCURRENCY: 'LAYLAFLOW_PURE_NODE_CONCURRENCY',
  FLOWPILOT_RUN_BROWSER_E2E: 'LAYLAFLOW_RUN_BROWSER_E2E',
  FLOWPILOT_JS_SANDBOX_MAX_CODE_BYTES: 'LAYLAFLOW_JS_SANDBOX_MAX_CODE_BYTES',
  FLOWPILOT_JS_SANDBOX_TIMEOUT_MS: 'LAYLAFLOW_JS_SANDBOX_TIMEOUT_MS',
  FLOWPILOT_JS_SANDBOX_MEMORY_LIMIT_BYTES: 'LAYLAFLOW_JS_SANDBOX_MEMORY_LIMIT_BYTES',
  FLOWPILOT_JS_SANDBOX_MAX_OUTPUT_BYTES: 'LAYLAFLOW_JS_SANDBOX_MAX_OUTPUT_BYTES',
} as const

export function applyEnvironmentAliases(): void {
  // Explicitly documented settings are kept here for discoverability. The
  // prefix bridge below also handles provider-specific/dynamic settings such
  // as AI pricing dimensions without requiring a code change for each provider.
  const aliases = new Map<string, string>(Object.entries(environmentAliases))
  for (const key of Object.keys(process.env)) {
    if (key.startsWith('FLOWPILOT_')) {
      const suffix = key.slice('FLOWPILOT_'.length)
      aliases.set(key, `LAYLAFLOW_${suffix}`)
    } else if (key.startsWith('LAYLAFLOW_')) {
      const suffix = key.slice('LAYLAFLOW_'.length)
      aliases.set(`FLOWPILOT_${suffix}`, key)
    }
  }

  for (const [legacyKey, currentKey] of aliases) {
    const currentValue = process.env[currentKey]
    const legacyValue = process.env[legacyKey]
    if (currentValue !== undefined) {
      process.env[legacyKey] = currentValue
    } else if (legacyValue !== undefined) {
      process.env[currentKey] = legacyValue
    }
  }
}

// Apply at import time and again at server instrumentation startup.
applyEnvironmentAliases()

let _validated = false

export function validateEnv(): { valid: boolean; missing: string[] } {
  if (_validated) return { valid: true, missing: [] }

  const missing: string[] = []
  for (const spec of envSpecs) {
    if (spec.required && !process.env[spec.key]) {
      missing.push(spec.key)
    }
  }

  if (missing.length === 0) {
    const key = process.env.CREDENTIAL_ENCRYPTION_KEY || ''
    if (!/^[0-9a-fA-F]{64}$/.test(key)) missing.push('CREDENTIAL_ENCRYPTION_KEY(64 hex characters)')
    if (process.env.NODE_ENV === 'production' && !/^https:\/\/[^\s]+$/.test(process.env.NEXT_PUBLIC_APP_URL || '')) {
      missing.push('NEXT_PUBLIC_APP_URL(https URL)')
    }
    if (missing.length === 0) _validated = true
  }

  return { valid: missing.length === 0, missing }
}

/**
 * Validate required env vars and throw if any are missing.
 * Call this once at application startup (e.g. instrumentation.ts).
 */
export function requireValidEnv(): void {
  applyEnvironmentAliases()
  const { valid, missing } = validateEnv()
  if (!valid) {
    throw new Error(
      `Missing required environment variables: ${missing.join(', ')}\n` +
      `Set these in your .env.local or deployment environment before starting the server.`,
    )
  }
}

export { envSpecs }
export type { EnvSpec }

import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { validateEnv, _resetEnvValidationForTesting } from '@/lib/env'

const KEYS = ['NEXT_PUBLIC_SUPABASE_URL', 'NEXT_PUBLIC_SUPABASE_ANON_KEY', 'SUPABASE_SERVICE_ROLE_KEY', 'CREDENTIAL_ENCRYPTION_KEY', 'REDIS_URL', 'NEXT_PUBLIC_APP_URL'] as const
const saved: Record<string, string | undefined> = {}

beforeEach(() => {
  _resetEnvValidationForTesting()
  for (const key of KEYS) saved[key] = process.env[key]
  process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://x.supabase.co'
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = 'anon'
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'svc'
  process.env.CREDENTIAL_ENCRYPTION_KEY = 'ab'.repeat(32)
  process.env.NEXT_PUBLIC_APP_URL = 'https://app.example.com'
})
afterEach(() => {
  _resetEnvValidationForTesting()
  for (const key of KEYS) { if (saved[key] === undefined) delete process.env[key]; else process.env[key] = saved[key] }
})

describe('REDIS_URL validation', () => {
  test('a redis:// URL is accepted', () => {
    process.env.REDIS_URL = 'redis://default:secret@redis.railway.internal:6379'
    expect(validateEnv().valid).toBe(true)
  })
  test('a rediss:// (TLS) URL is accepted', () => {
    process.env.REDIS_URL = 'rediss://default:secret@host.example.com:6380'
    expect(validateEnv().valid).toBe(true)
  })
  test('a value with no scheme is rejected with a plain explanation', () => {
    process.env.REDIS_URL = 'default:secret@redis.railway.internal:6379'
    const result = validateEnv()
    expect(result.valid).toBe(false)
    expect(result.missing.join(' ')).toContain('REDIS_URL(must look like redis://')
  })
  test('an unresolved template or an http URL is rejected', () => {
    for (const bad of ['${{Redis.REDIS_URL}}', 'http://example.com', 'not a url']) {
      process.env.REDIS_URL = bad
      expect(validateEnv().valid).toBe(false)
    }
  })
  test('the error never prints the URL value (it can hold a password)', () => {
    process.env.REDIS_URL = 'default:supersecretpassword@host:6379'
    expect(JSON.stringify(validateEnv())).not.toContain('supersecretpassword')
  })
})

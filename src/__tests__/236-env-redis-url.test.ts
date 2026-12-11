const writableEnv = process.env as Record<string, string | undefined>
import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { validateEnv, redisUrlProblem, _resetEnvValidationForTesting } from '@/lib/env'

const KEYS = ['NEXT_PUBLIC_SUPABASE_URL', 'NEXT_PUBLIC_SUPABASE_ANON_KEY', 'SUPABASE_SERVICE_ROLE_KEY', 'CREDENTIAL_ENCRYPTION_KEY', 'DATA_ENCRYPTION_KEY', 'REDIS_URL', 'NEXT_PUBLIC_APP_URL'] as const
const saved: Record<string, string | undefined> = {}

beforeEach(() => {
  _resetEnvValidationForTesting()
  for (const key of KEYS) saved[key] = process.env[key]
  process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://x.supabase.co'
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = 'anon'
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'svc'
  process.env.CREDENTIAL_ENCRYPTION_KEY = 'ab'.repeat(32)
  process.env.DATA_ENCRYPTION_KEY = 'cd'.repeat(32)
  process.env.NEXT_PUBLIC_APP_URL = 'https://app.example.com'
})
afterEach(() => {
  _resetEnvValidationForTesting()
  for (const key of KEYS) { if (saved[key] === undefined) delete process.env[key]; else process.env[key] = saved[key] }
})

describe('REDIS_URL check', () => {
  test('valid redis:// and rediss:// URLs, or no URL, have no problem', () => {
    for (const ok of ['redis://default:secret@redis.railway.internal:6379', 'rediss://default:secret@host.example.com:6380']) {
      process.env.REDIS_URL = ok
      expect(redisUrlProblem()).toBeNull()
    }
    delete process.env.REDIS_URL
    expect(redisUrlProblem()).toBeNull()
  })
  test('a value with no scheme, an unresolved template, or an http URL is a problem', () => {
    for (const bad of ['default:secret@redis.railway.internal:6379', '${{Redis.REDIS_URL}}', 'http://example.com', 'not a url']) {
      process.env.REDIS_URL = bad
      expect(redisUrlProblem()).toContain('redis://default:PASSWORD@HOST:PORT')
    }
  })
  test('the message never contains the value (it can hold a password)', () => {
    process.env.REDIS_URL = 'default:supersecretpassword@host:6379'
    expect(redisUrlProblem()).not.toContain('supersecretpassword')
  })
  test('a bad REDIS_URL does NOT stop the web server: startup validation still passes', () => {
    process.env.REDIS_URL = 'default:secret@host:6379'
    expect(validateEnv().valid).toBe(true)
  })
  test('the worker, and only the worker, refuses to start on it', () => {
    expect(readFileSync('src/worker.ts', 'utf8')).toContain('redisUrlProblem()')
    expect(readFileSync('src/instrumentation.ts', 'utf8')).not.toContain('redisUrlProblem')
  })
})


describe('production encryption configuration', () => {
  test('requires a valid independent DATA_ENCRYPTION_KEY in production', () => {
    const previousNodeEnv = writableEnv.NODE_ENV
    try {
      writableEnv.NODE_ENV = 'production'
      delete process.env.DATA_ENCRYPTION_KEY
      _resetEnvValidationForTesting()
      expect(validateEnv().missing).toContain('DATA_ENCRYPTION_KEY(64 hex characters)')
      process.env.DATA_ENCRYPTION_KEY = 'z'.repeat(64)
      _resetEnvValidationForTesting()
      expect(validateEnv().missing).toContain('DATA_ENCRYPTION_KEY(64 hex characters)')
      process.env.DATA_ENCRYPTION_KEY = 'ef'.repeat(32)
      _resetEnvValidationForTesting()
      expect(validateEnv().valid).toBe(true)
    } finally {
      if (previousNodeEnv === undefined) delete writableEnv.NODE_ENV
      else writableEnv.NODE_ENV = previousNodeEnv
      _resetEnvValidationForTesting()
    }
  })
})

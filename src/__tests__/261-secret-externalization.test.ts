import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'

describe('secret externalization', () => {
  test('local Supabase signing secret is supplied by environment, not committed config', () => {
    const config = readFileSync('supabase/config.toml', 'utf8')
    const env = readFileSync('.env.example', 'utf8')
    expect(config).toContain('jwt_secret = "env(SUPABASE_LOCAL_JWT_SECRET)"')
    expect(config).not.toContain('laylaflow-local-stack-jwt-secret')
    expect(env).toContain('SUPABASE_LOCAL_JWT_SECRET=')
    expect(env).toContain('SUPABASE_JWT_SECRET=')
  })

  test('CI generates ephemeral encryption, local JWT and provider test keys', () => {
    const ci = readFileSync('.github/workflows/ci.yml', 'utf8')
    expect(ci).toContain('openssl rand -hex 32')
    expect(ci).toContain('SUPABASE_LOCAL_JWT_SECRET=$(openssl rand -hex 32)')
    expect(ci).not.toContain('0123456789abcdef0123456789abcdef')
    expect(ci).not.toContain('fedcba9876543210fedcba9876543210')
    expect(ci).not.toContain('phase1-local-instrumented-key')
  })

  test('runtime env validation no longer advertises the unused JWT_SECRET name', () => {
    const env = readFileSync('src/lib/env.ts', 'utf8')
    expect(env).not.toContain("key: 'JWT_SECRET'")
    expect(env).toContain("key: 'SUPABASE_JWT_SECRET'")
  })
})

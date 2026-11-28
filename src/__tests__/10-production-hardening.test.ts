import { describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import path from 'node:path'
import { isTokenExpiringSoon } from '@/services/credential-vault'

const ROOT = process.cwd()

describe('production hardening contracts', () => {
  test('token expiry uses epoch milliseconds consistently', () => {
    expect(isTokenExpiringSoon(Date.now() + 10 * 60 * 1000, 300)).toBe(false)
    expect(isTokenExpiringSoon(Date.now() + 60 * 1000, 300)).toBe(true)
  })

  test('server-only RPC grants are restricted', () => {
    const sql = fs.readFileSync(path.join(ROOT, 'supabase/migrations/0009_security_and_atomic_workflows.sql'), 'utf8')
    expect(sql).toContain('revoke all on function public.consume_oauth_state')
    expect(sql).toContain('grant execute on function public.consume_oauth_state(text) to service_role')
    expect(sql).toContain('grant execute on function public.try_acquire_credential_refresh_lock(text, uuid, integer) to service_role')
  })

  test('production Caddy has no arbitrary localhost port proxy', () => {
    const caddy = fs.readFileSync(path.join(ROOT, 'Caddyfile'), 'utf8')
    expect(caddy).not.toContain('XTransformPort')
    expect(caddy).not.toMatch(/reverse_proxy\s+localhost:\{query\./)
  })
})

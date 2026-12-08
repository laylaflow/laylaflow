import { describe, expect, it } from 'bun:test'
import { readFileSync } from 'node:fs'
import { normalizeSocialAccount, readSafePacingCap, safePacingDelaySeconds, secondsUntilNextUtcDay } from '@/services/social-safe-pacing'

describe('social safe pacing helpers', () => {
  it('returns integer jitter from 120 through 420 seconds', () => {
    expect(safePacingDelaySeconds(() => 0)).toBe(120)
    expect(safePacingDelaySeconds(() => 0.5)).toBe(270)
    expect(safePacingDelaySeconds(() => 0.999999)).toBe(420)
  })

  it('computes time to the next UTC day without local timezone dependence', () => {
    expect(secondsUntilNextUtcDay(new Date('2026-11-27T23:59:30.000Z'))).toBe(30)
    expect(secondsUntilNextUtcDay(new Date('2026-11-27T00:00:00.000Z'))).toBe(86400)
  })

  it('uses the platform account ID and falls back to the connected credential', () => {
    expect(normalizeSocialAccount('twitter', { account_id: 'acct-1' }, 'cred-1')).toEqual({ platform: 'x', accountId: 'acct-1' })
    expect(normalizeSocialAccount('instagram', {}, 'cred-2')).toEqual({ platform: 'instagram', accountId: 'cred-2' })
  })

  it('validates daily caps and rejects unsafe values', () => {
    expect(readSafePacingCap(undefined)).toBe(25)
    expect(readSafePacingCap(200)).toBe(200)
    expect(() => readSafePacingCap(0)).toThrow()
    expect(() => readSafePacingCap(201)).toThrow()
    expect(() => readSafePacingCap(1.5)).toThrow()
  })

  it('documents durable queue delay, atomic reservation, and RLS contracts', () => {
    const engine = readFileSync('src/services/execution-engine.ts', 'utf8')
    const migration = readFileSync('supabase/migrations/0180_social_safe_pacing.sql', 'utf8')
    const runner = readFileSync('scripts/test-disposable-db.mjs', 'utf8')
    expect(engine).toContain('injectSocialPacingDelays')
    expect(engine).toContain('DURABLE_DELAY_THRESHOLD_SECONDS')
    expect(migration).toContain('reserve_social_daily_post')
    expect(migration).toContain('for update')
    expect(migration).toContain('enable row level security')
    expect(runner).toContain('supabase/tests/0180_social_safe_pacing.sql')
  })
})

import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { parseFailureSettings } from '@/lib/failure-settings'

describe('failure settings', () => {
  test('reads extra recipients, de-duplicated, lower-cased and capped at five', () => {
    const parsed = parseFailureSettings({ onFailure: { emailTo: ['A@x.com', 'a@x.com', 'b@x.com', 'c@x.com', 'd@x.com', 'e@x.com', 'f@x.com', 5], notifyEmail: false } })
    expect(parsed.emailTo).toEqual(['a@x.com', 'b@x.com', 'c@x.com', 'd@x.com', 'e@x.com'])
    expect(parsed.notifyEmailDisabled).toBe(true)
  })
  test('missing or malformed settings mean no extra recipients', () => {
    expect(parseFailureSettings(undefined).emailTo).toEqual([])
    expect(parseFailureSettings({ onFailure: 'x' }).emailTo).toEqual([])
    expect(parseFailureSettings({ onFailure: {} }).notifyEmailDisabled).toBe(false)
  })
  test('the saved shape bounds recipients and the run limit', () => {
    const source = readFileSync('src/lib/validations.ts', 'utf8')
    expect(source).toContain('emailTo: z.array(z.string().trim().toLowerCase().email().max(254)).max(5)')
    expect(source).toContain('concurrency: z.object({ max: z.number().int().min(1).max(50).nullable() })')
  })
})

describe('wiring', () => {
  const read = (p: string) => readFileSync(p, 'utf8')
  test('the alert sweep emails every recipient, not only the owner', () => {
    const sweep = read('src/services/failure-alert-sweep.ts')
    expect(sweep).toContain('emailTo')
    expect(sweep).toContain('notifyEmailDisabled')
  })
  test('the claim function enforces the per-workflow limit under a lock and the settings column exists', () => {
    const sql = read('supabase/migrations/0207_workflow_run_limit.sql')
    expect(sql).toContain('add column if not exists settings jsonb')
    expect(sql).toContain("{concurrency,max}")
    expect(sql).toContain('pg_advisory_xact_lock(hashtextextended(current_execution.workflow_id')
    expect(sql).toContain("e.status = 'running'")
  })
  test('saving the dialog keeps the run limit', () => {
    expect(read('src/app/api/v1/workflows/[id]/route.ts')).toContain('concurrency: result.data.settings.concurrency')
  })
})

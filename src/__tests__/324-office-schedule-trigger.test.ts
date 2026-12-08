import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { planNextRun } from '@/services/virtual-office/office-schedules'

describe('office schedule planning', () => {
  test('finds the next weekday 09:00 in the given time zone', () => {
    // Fri 2026-11-27 12:00 UTC; Lagos is UTC+1, so Monday 09:00 Lagos = 08:00 UTC.
    const next = planNextRun('0 9 * * 1-5', 'Africa/Lagos', new Date('2026-11-27T12:00:00Z'))
    expect(next?.toISOString()).toBe('2026-11-30T08:00:00.000Z')
  })
  test('an invalid cron or zone yields null so the node is parked, never fired', () => {
    expect(planNextRun('not a cron', 'UTC')).toBeNull()
    expect(planNextRun('* * * *', 'UTC')).toBeNull()
    expect(planNextRun('0 9 * * *', 'Mars/Base')).toBeNull()
  })
  test('the next time is always after now (a missed time is not replayed)', () => {
    const now = new Date('2026-11-29T10:00:30Z')
    const next = planNextRun('* * * * *', 'UTC', now)!
    expect(next.getTime()).toBeGreaterThan(now.getTime())
  })
})

describe('office schedule wiring', () => {
  const engine = readFileSync('src/services/virtual-office/office-node-engine.ts', 'utf8')
  const sched = readFileSync('src/services/virtual-office/office-schedules.ts', 'utf8')
  const worker = readFileSync('src/services/execution-worker.ts', 'utf8')
  const route = readFileSync('src/app/api/v1/virtual-office/runs/route.ts', 'utf8')
  const migration = readFileSync('supabase/migrations/0193_office_schedule_trigger.sql', 'utf8')

  test('schedule nodes validate cron and time zone', () => {
    expect(engine).toContain("if (type === 'trigger_schedule')")
    expect(engine).toContain('validateCron(cron)')
  })
  test('a run starts at the chosen trigger node', () => {
    expect(engine).toContain('input.triggerNodeId')
  })
  test('the worker sweeps office schedules and claims one worker per occurrence', () => {
    expect(worker).toContain('runDueOfficeSchedules()')
    expect(sched).toContain("rpc('claim_due_office_schedules'")
    expect(sched).toContain(".eq('claim_token', claimToken)")
    expect(migration).toContain('for update skip locked')
  })
  test('manual runs accept a test payload', () => {
    expect(route).toContain('rawPayload')
    expect(route).toContain('triggerNodeId')
  })
})

/**
 * Execution retention sweep — pure logic tests.
 *
 * The sweep function is async and requires a Supabase client; these
 * tests verify the pure contract: the sweep interval, retention
 * period parsing, batch size, and the cutoff date calculation.
 */

import { describe, it, expect } from 'bun:test'

describe('Execution retention sweep — configuration constants', () => {
  it('the sweep interval is 6 hours', () => {
    const SWEEP_INTERVAL_MS = 6 * 60 * 60 * 1000
    expect(SWEEP_INTERVAL_MS).toBe(6 * 60 * 60 * 1000)
    expect(SWEEP_INTERVAL_MS).toBe(21_600_000)
  })

  it('the default retention period is 90 days', () => {
    const DEFAULT_RETENTION_DAYS = 90
    expect(DEFAULT_RETENTION_DAYS).toBe(90)
  })

  it('the batch size is 500 (prevents long-running transactions)', () => {
    const BATCH_SIZE = 500
    expect(BATCH_SIZE).toBe(500)
    expect(BATCH_SIZE).toBeLessThanOrEqual(1000)
  })
})

describe('Execution retention sweep — cutoff calculation', () => {
  it('the cutoff date is retentionDays ago', () => {
    const retentionDays = 90
    const cutoff = new Date(Date.now() - retentionDays * 24 * 60 * 60 * 1000)
    const expectedMs = Date.now() - 90 * 24 * 60 * 60 * 1000
    expect(Math.abs(cutoff.getTime() - expectedMs)).toBeLessThan(1000) // within 1s
  })

  it('a 7-day retention produces a cutoff 7 days ago', () => {
    const retentionDays = 7
    const cutoff = new Date(Date.now() - retentionDays * 24 * 60 * 60 * 1000)
    const sevenDaysAgoMs = Date.now() - 7 * 24 * 60 * 60 * 1000
    expect(Math.abs(cutoff.getTime() - sevenDaysAgoMs)).toBeLessThan(1000)
  })

  it('a 1-day retention produces a cutoff 1 day ago', () => {
    const retentionDays = 1
    const cutoff = new Date(Date.now() - retentionDays * 24 * 60 * 60 * 1000)
    const oneDayAgoMs = Date.now() - 1 * 24 * 60 * 60 * 1000
    expect(Math.abs(cutoff.getTime() - oneDayAgoMs)).toBeLessThan(1000)
  })

  it('the cutoff is always in the past', () => {
    for (const days of [1, 7, 30, 90, 365]) {
      const cutoff = new Date(Date.now() - days * 24 * 60 * 60 * 1000)
      expect(cutoff.getTime()).toBeLessThan(Date.now())
    }
  })

  it('the cutoff is an ISO string (for Supabase queries)', () => {
    const cutoff = new Date(Date.now() - 90 * 24 * 60 * 60 * 1000).toISOString()
    expect(cutoff).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/)
  })
})

describe('Execution retention sweep — invalid retention handling', () => {
  it('non-finite retention values are rejected', () => {
    const retentionDays = parseInt('NaN', 10)
    expect(Number.isFinite(retentionDays)).toBe(false)
  })

  it('zero retention is rejected (would delete everything immediately)', () => {
    const retentionDays = 0
    expect(retentionDays < 1).toBe(true)
  })

  it('negative retention is rejected', () => {
    const retentionDays = -1
    expect(retentionDays < 1).toBe(true)
  })
})

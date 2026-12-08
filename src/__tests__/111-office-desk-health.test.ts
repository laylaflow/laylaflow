/**
 * Office desk workflow health — pure logic.
 *
 * Confirms computeDeskWorkflowHealth correctly summarizes the existing
 * workflows + executions arrays into a per-desk health chip. The component
 * (office-desk-health.tsx) is a thin presentation layer; the contract
 * lives here.
 */
import { describe, it, expect } from 'bun:test'
import { computeDeskWorkflowHealth } from '@/lib/office-desk-health'
import type { Execution, WorkflowSummary } from '@/lib/types'

function workflow(id: string, overrides: Partial<WorkflowSummary> = {}): WorkflowSummary {
  return {
    id,
    name: id,
    description: '',
    projectId: 'p1',
    isActive: true,
    isValid: true,
    version: 1,
    publishedVersion: null,
    updatedAt: '2026-01-01T00:00:00Z',
    ...overrides,
  }
}

function execution(workflowId: string, status: Execution['status'], startedAt: string, durationMs: number | null = null): Execution {
  return {
    id: `exec-${workflowId}-${startedAt}`,
    workflowId,
    triggeredBy: 'manual',
    triggerData: {},
    status,
    context: {},
    currentNodeId: null,
    startedAt,
    finishedAt: durationMs !== null ? new Date(new Date(startedAt).getTime() + durationMs).toISOString() : null,
    durationMs,
    createdAt: startedAt,
  }
}

describe('computeDeskWorkflowHealth', () => {
  it('returns unassigned when the workflow id is null', () => {
    const health = computeDeskWorkflowHealth(null, [workflow('w1')], [])
    expect(health.status).toBe('unassigned')
    expect(health.workflowId).toBeNull()
    expect(health.recentRuns).toEqual([])
  })

  it('returns inactive when the workflow is not active and has no executions', () => {
    const health = computeDeskWorkflowHealth('w1', [workflow('w1', { isActive: false })], [])
    expect(health.status).toBe('inactive')
  })

  it('returns active when the workflow is active and has no executions', () => {
    const health = computeDeskWorkflowHealth('w1', [workflow('w1', { isActive: true })], [])
    expect(health.status).toBe('active')
  })

  it('returns invalid when the workflow is invalid, even if it is active', () => {
    const health = computeDeskWorkflowHealth('w1', [workflow('w1', { isActive: true, isValid: false })], [])
    expect(health.status).toBe('invalid')
  })

  it('returns running when at least one execution is in flight', () => {
    const execs = [
      execution('w1', 'running', '2026-01-01T10:00:00Z'),
      execution('w1', 'completed', '2026-01-01T09:00:00Z', 1000),
    ]
    const health = computeDeskWorkflowHealth('w1', [workflow('w1')], execs)
    expect(health.status).toBe('running')
    expect(health.inFlight).toBe(1)
    expect(health.summary).toContain('1 in flight')
  })

  it('returns failed when recent terminal runs include failures', () => {
    const execs = [
      execution('w1', 'failed', '2026-01-01T10:00:00Z'),
      execution('w1', 'completed', '2026-01-01T09:00:00Z', 500),
      execution('w1', 'failed', '2026-01-01T08:00:00Z'),
    ]
    const health = computeDeskWorkflowHealth('w1', [workflow('w1')], execs)
    expect(health.status).toBe('failed')
    expect(health.failed).toBe(2)
    // sorted newest-first, then reversed to oldest → newest:
    // 08:00 fail, 09:00 ok, 10:00 fail
    expect(health.recentRuns).toEqual(['fail', 'ok', 'fail'])
  })

  it('limits the sparkline to 7 most recent terminal runs', () => {
    // Generate 12 runs across 12 distinct days so the timestamp math stays
    // valid even when the index goes past the start of the day.
    const execs = Array.from({ length: 12 }, (_, i) => {
      const day = i + 1 // 1..12
      const ts = `2026-01-${String(day).padStart(2, '0')}T10:00:00Z`
      return execution('w1', i % 3 === 0 ? 'failed' : 'completed', ts, 1000)
    })
    const health = computeDeskWorkflowHealth('w1', [workflow('w1')], execs)
    expect(health.recentRuns).toHaveLength(7)
  })

  it('filters executions to the assigned workflow only', () => {
    const execs = [
      execution('w2', 'failed', '2026-01-01T10:00:00Z'),
      execution('w1', 'completed', '2026-01-01T09:00:00Z', 1000),
    ]
    const health = computeDeskWorkflowHealth('w1', [workflow('w1'), workflow('w2')], execs)
    expect(health.recentRuns).toEqual(['ok'])
    expect(health.failed).toBe(0)
  })

  it('treats cancelled as other, not ok and not fail', () => {
    const execs = [
      execution('w1', 'cancelled', '2026-01-01T10:00:00Z'),
      execution('w1', 'completed', '2026-01-01T09:00:00Z', 1000),
    ]
    const health = computeDeskWorkflowHealth('w1', [workflow('w1')], execs)
    expect(health.recentRuns).toEqual(['ok', 'other'])
    expect(health.failed).toBe(0)
  })

  it('aggregates successful duration for the tooltip', () => {
    const execs = [
      execution('w1', 'completed', '2026-01-01T09:00:00Z', 1500),
      execution('w1', 'completed', '2026-01-01T10:00:00Z', 2500),
    ]
    const health = computeDeskWorkflowHealth('w1', [workflow('w1')], execs)
    expect(health.totalSuccessfulDurationMs).toBe(4000)
  })

  it('does not crash when the assigned workflow is not in the workflows list', () => {
    // A desk might have a stale assigned workflow that was deleted. The
    // health should still surface the executions, just with no isActive
    // hint.
    const execs = [execution('w1', 'completed', '2026-01-01T09:00:00Z', 1000)]
    const health = computeDeskWorkflowHealth('w1', [], execs)
    expect(health.recentRuns).toEqual(['ok'])
    expect(['active', 'inactive']).toContain(health.status)
  })
})

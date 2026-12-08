/**
 * Office desk activity — pure logic.
 *
 * Confirms computeDeskActivity returns the right recent events per desk,
 * scoped to that desk's assigned workflow only. The presentation
 * component (office-desk-activity.tsx) is a thin wrapper; the contract
 * lives here.
 */
import { describe, it, expect } from 'bun:test'
import { computeDeskActivity } from '@/lib/office-desk-activity'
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

function execution(
  workflowId: string,
  status: Execution['status'],
  startedAt: string,
  finishedAt: string | null = null,
  durationMs: number | null = null,
): Execution {
  return {
    id: `exec-${workflowId}-${startedAt}`,
    workflowId,
    triggeredBy: 'manual',
    triggerData: {},
    status,
    context: {},
    currentNodeId: null,
    startedAt,
    finishedAt,
    durationMs,
    createdAt: startedAt,
  }
}

describe('computeDeskActivity', () => {
  it('returns no events when no workflow is assigned', () => {
    expect(computeDeskActivity(null, [workflow('w1')], [])).toEqual([])
  })

  it('returns a workflow_saved event when the workflow has no executions', () => {
    const events = computeDeskActivity('w1', [workflow('w1', { updatedAt: '2026-02-01T10:00:00Z' })], [])
    expect(events).toHaveLength(1)
    expect(events[0].kind).toBe('workflow_saved')
    expect(events[0].at).toBe('2026-02-01T10:00:00Z')
  })

  it('returns the most recent terminal run as a single event', () => {
    const execs = [
      execution('w1', 'completed', '2026-02-01T09:00:00Z', '2026-02-01T09:00:01Z', 1000),
      execution('w1', 'completed', '2026-02-01T10:00:00Z', '2026-02-01T10:00:01Z', 1000),
    ]
    const events = computeDeskActivity('w1', [workflow('w1')], execs, 2)
    expect(events).toHaveLength(2)
    // newest first
    expect(events[0].at).toBe('2026-02-01T10:00:01Z')
    expect(events[0].summary).toBe('Run succeeded')
    expect(events[0].tone).toBe('ok')
  })

  it('prioritizes in-flight runs over older terminal runs', () => {
    const execs = [
      execution('w1', 'completed', '2026-02-01T08:00:00Z', '2026-02-01T08:00:01Z', 1000),
      execution('w1', 'running', '2026-02-01T10:00:00Z'),
    ]
    const events = computeDeskActivity('w1', [workflow('w1')], execs, 2)
    expect(events).toHaveLength(2)
    // The running one is the newest at the top.
    expect(events[0].summary).toBe('Run in progress')
    expect(events[0].tone).toBe('info')
    expect(events[1].summary).toBe('Run succeeded')
  })

  it('filters executions to the assigned workflow only', () => {
    const execs = [
      execution('w2', 'failed', '2026-02-01T11:00:00Z', '2026-02-01T11:00:01Z', 1000),
      execution('w1', 'completed', '2026-02-01T10:00:00Z', '2026-02-01T10:00:01Z', 1000),
    ]
    const events = computeDeskActivity('w1', [workflow('w1'), workflow('w2')], execs, 2)
    expect(events).toHaveLength(1)
    expect(events[0].summary).toBe('Run succeeded')
  })

  it('classifies failed and timed-out runs with the fail tone', () => {
    const execs = [
      execution('w1', 'failed', '2026-02-01T09:00:00Z', '2026-02-01T09:00:01Z', 1000),
      execution('w1', 'timeout', '2026-02-01T10:00:00Z', '2026-02-01T10:00:01Z', 1000),
    ]
    const events = computeDeskActivity('w1', [workflow('w1')], execs, 2)
    expect(events).toHaveLength(2)
    expect(events.every(e => e.tone === 'fail')).toBe(true)
    expect(events[0].summary).toBe('Run timed out')
    expect(events[1].summary).toBe('Run failed')
  })

  it('classifies cancelled runs with the info tone (not ok, not fail)', () => {
    const execs = [execution('w1', 'cancelled', '2026-02-01T10:00:00Z', '2026-02-01T10:00:01Z', 1000)]
    const events = computeDeskActivity('w1', [workflow('w1')], execs, 2)
    expect(events[0].tone).toBe('info')
    expect(events[0].summary).toBe('Run cancelled')
  })

  it('respects maxEvents', () => {
    const execs = Array.from({ length: 8 }, (_, i) => {
      const day = i + 1
      return execution('w1', 'completed', `2026-02-${String(day).padStart(2, '0')}T10:00:00Z`, `2026-02-${String(day).padStart(2, '0')}T10:00:01Z`, 1000)
    })
    expect(computeDeskActivity('w1', [workflow('w1')], execs, 2)).toHaveLength(2)
    expect(computeDeskActivity('w1', [workflow('w1')], execs, 5)).toHaveLength(5)
    expect(computeDeskActivity('w1', [workflow('w1')], execs, 1)).toHaveLength(1)
  })

  it('returns events sorted newest-first', () => {
    const execs = [
      execution('w1', 'completed', '2026-02-01T08:00:00Z', '2026-02-01T08:00:01Z', 1000),
      execution('w1', 'completed', '2026-02-01T10:00:00Z', '2026-02-01T10:00:01Z', 1000),
      execution('w1', 'completed', '2026-02-01T09:00:00Z', '2026-02-01T09:00:01Z', 1000),
    ]
    const events = computeDeskActivity('w1', [workflow('w1')], execs, 3)
    const timestamps = events.map(e => e.at)
    expect(timestamps).toEqual([
      '2026-02-01T10:00:01Z',
      '2026-02-01T09:00:01Z',
      '2026-02-01T08:00:01Z',
    ])
  })

  it('does not crash when the assigned workflow is not in the workflows list', () => {
    const execs = [execution('w1', 'completed', '2026-02-01T10:00:00Z', '2026-02-01T10:00:01Z', 1000)]
    const events = computeDeskActivity('w1', [], execs, 2)
    expect(events).toHaveLength(1)
    expect(events[0].summary).toBe('Run succeeded')
  })

  it('shows a waiting run as waiting for approval', () => {
    const execs = [execution('w1', 'waiting', '2026-02-01T10:00:00Z')]
    const events = computeDeskActivity('w1', [workflow('w1')], execs, 2)
    expect(events[0].summary).toBe('Run waiting for approval')
  })

  it('falls back to workflow_saved only when there are no executions at all', () => {
    // If we have even one execution, no workflow_saved event should appear.
    const execs = [execution('w1', 'completed', '2026-02-01T10:00:00Z', '2026-02-01T10:00:01Z', 1000)]
    const events = computeDeskActivity('w1', [workflow('w1', { updatedAt: '2026-03-01T00:00:00Z' })], execs, 2)
    expect(events.some(e => e.kind === 'workflow_saved')).toBe(false)
  })
})

/**
 * ExecutionStatusBadge — status picking logic.
 *
 * Confirms the on-canvas overlay picks the most informative status for a node
 * from its execution entries: in-flight states override terminal ones, and
 * the latest entry wins when no in-flight state is present.
 */
import { describe, it, expect } from 'bun:test'

// Mirror of the pickStatus function in execution-status-badge.tsx. Kept here
// as a pure function so the test does not need to render the component.
type NodeExecStatus = 'pending' | 'running' | 'waiting' | 'success' | 'error' | 'skipped' | 'timeout'

function pickStatus(entries: { status: NodeExecStatus }[] | undefined): NodeExecStatus | null {
  if (!entries || entries.length === 0) return null
  const inFlight = entries.find(e => e.status === 'running' || e.status === 'waiting' || e.status === 'pending')
  if (inFlight) return inFlight.status
  return entries[entries.length - 1].status
}

describe('ExecutionStatusBadge pickStatus', () => {
  it('returns null for empty entries', () => {
    expect(pickStatus(undefined)).toBeNull()
    expect(pickStatus([])).toBeNull()
  })

  it('returns the in-flight state when present, even if terminal states are also there', () => {
    const entries = [
      { status: 'success' as const },
      { status: 'running' as const },
    ]
    expect(pickStatus(entries)).toBe('running')
  })

  it('returns waiting over earlier success', () => {
    const entries = [
      { status: 'success' as const },
      { status: 'waiting' as const },
    ]
    expect(pickStatus(entries)).toBe('waiting')
  })

  it('returns the latest terminal state when no in-flight is present', () => {
    const entries = [
      { status: 'success' as const },
      { status: 'error' as const },
    ]
    expect(pickStatus(entries)).toBe('error')
  })

  it('returns skipped when the latest entry is skipped', () => {
    const entries = [{ status: 'skipped' as const }]
    expect(pickStatus(entries)).toBe('skipped')
  })

  it('returns timeout when the latest entry is timeout', () => {
    const entries = [{ status: 'timeout' as const }]
    expect(pickStatus(entries)).toBe('timeout')
  })
})

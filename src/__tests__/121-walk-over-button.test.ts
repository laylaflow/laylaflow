/**
 * Walk-Over Button — pure handler logic.
 *
 * The component is a thin React wrapper; the contract lives in
 * computeWalkOverAction, which is pure and synchronous. These tests
 * lock in the toast message + shouldNavigate flag + workflowId for
 * each of the three cases: no assignment, self desk, other person's
 * desk. No DOM rendering required — no @testing-library/react needed.
 */
import { describe, it, expect } from 'bun:test'
import { computeWalkOverAction } from '@/components/virtual-office/walk-over-button'

describe('computeWalkOverAction', () => {
  it('returns a "no workflow assigned" toast with shouldNavigate=false when no assignment', () => {
    const action = computeWalkOverAction(null, 'Alice', false)
    expect(action.shouldNavigate).toBe(false)
    expect(action.workflowId).toBeNull()
    expect(action.toast.message).toBe('No workflow assigned')
    expect(action.toast.description).toContain('Alice')
    expect(action.toast.description).toContain('has not assigned')
  })

  it('returns a "Joining X\'s workflow" toast with shouldNavigate=true for someone else\'s desk', () => {
    const action = computeWalkOverAction('wf-1', 'Alice', false)
    expect(action.shouldNavigate).toBe(true)
    expect(action.workflowId).toBe('wf-1')
    expect(action.toast.message).toContain("Joining Alice's workflow")
    expect(action.toast.description).toContain('cursor will sync')
  })

  it('returns an "Opened your workflow canvas" toast with shouldNavigate=true for own desk', () => {
    const action = computeWalkOverAction('wf-1', 'Me', true)
    expect(action.shouldNavigate).toBe(true)
    expect(action.workflowId).toBe('wf-1')
    expect(action.toast.message).toContain('Opened your workflow canvas')
    // The actual description starts with "Anyone else" (capital A).
    expect(action.toast.description!.toLowerCase()).toContain('anyone else who opens this workflow')
  })

  it('uses the ownerName in the "no assignment" toast description', () => {
    const action = computeWalkOverAction(null, 'Bob', false)
    expect(action.toast.description).toContain('Bob')
  })

  it('uses the ownerName in the "joining" toast message', () => {
    const action = computeWalkOverAction('wf-2', 'Charlie', false)
    expect(action.toast.message).toContain("Charlie's workflow")
  })

  it('does not crash when ownerName is empty', () => {
    expect(() => computeWalkOverAction('wf-1', '', false)).not.toThrow()
    expect(() => computeWalkOverAction(null, '', false)).not.toThrow()
  })

  it('handles very long owner names without truncating the workflow id', () => {
    const longName = 'A'.repeat(200)
    const action = computeWalkOverAction('wf-1', longName, false)
    expect(action.workflowId).toBe('wf-1')
    expect(action.toast.message).toContain(longName)
  })

  it('the isSelf flag controls which toast variant is returned', () => {
    const self = computeWalkOverAction('wf-1', 'Me', true)
    const other = computeWalkOverAction('wf-1', 'Me', false)
    expect(self.toast.message).not.toBe(other.toast.message)
    expect(self.toast.description).not.toBe(other.toast.description)
  })

  it('isSelf=true does not change the workflow id used for navigation', () => {
    const self = computeWalkOverAction('wf-1', 'Me', true)
    const other = computeWalkOverAction('wf-1', 'Me', false)
    expect(self.workflowId).toBe(other.workflowId)
    expect(self.shouldNavigate).toBe(other.shouldNavigate)
  })

  it('returns shouldNavigate=false consistently when no assignment, regardless of isSelf', () => {
    const selfNoAssign = computeWalkOverAction(null, 'Me', true)
    const otherNoAssign = computeWalkOverAction(null, 'Alice', false)
    expect(selfNoAssign.shouldNavigate).toBe(false)
    expect(otherNoAssign.shouldNavigate).toBe(false)
  })
})

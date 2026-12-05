import { describe, expect, it } from 'bun:test'
import { executionGate, needsSaveBeforeRun, runBlocker } from '@/lib/workflow-run-gate'

describe('runBlocker (editor Run button)', () => {
  it('allows an active, valid workflow', () => {
    expect(runBlocker({ isActive: true, isValid: true })).toBeNull()
  })

  it('allows a valid but inactive workflow, because Run is a manual test run', () => {
    expect(runBlocker({ isActive: false, isValid: true })).toBeNull()
  })

  it('blocks an invalid workflow whether or not it is active', () => {
    expect(runBlocker({ isActive: false, isValid: false })).toBe('invalid')
    expect(runBlocker({ isActive: true, isValid: false })).toBe('invalid')
  })

  it('does not block when the workflow is not in the list yet', () => {
    expect(runBlocker(undefined)).toBeNull()
  })
})

describe('executionGate (server-side)', () => {
  const INACTIVE = 'Workflow is inactive and cannot be executed'
  const INVALID = 'Workflow is invalid and cannot be executed'

  it('does nothing when the caller does not enforce the gate (test runs)', () => {
    expect(executionGate({ requireActive: false, isActive: false, isValid: false })).toBeNull()
  })

  it('lets an active, valid workflow run for any trigger', () => {
    expect(executionGate({ requireActive: true, isActive: true, isValid: true })).toBeNull()
  })

  it('refuses an inactive workflow for webhooks, schedules, API tokens and MCP (allowInactive unset)', () => {
    expect(executionGate({ requireActive: true, isActive: false, isValid: true })).toEqual({ status: 409, message: INACTIVE })
  })

  it('lets an interactive manual run execute an inactive but valid workflow', () => {
    expect(executionGate({ requireActive: true, allowInactive: true, isActive: false, isValid: true })).toBeNull()
  })

  it('never runs an invalid workflow, even for an interactive manual run', () => {
    expect(executionGate({ requireActive: true, allowInactive: true, isActive: false, isValid: false })).toEqual({ status: 400, message: INVALID })
    expect(executionGate({ requireActive: true, allowInactive: true, isActive: true, isValid: false })).toEqual({ status: 400, message: INVALID })
  })

  it('serves an active workflow even when the draft is invalid — production runs the published snapshot', () => {
    // Draft / publish model: the published snapshot was validated when it was
    // promoted, so a later draft edit that fails validation can never
    // silence a live webhook, schedule or API token.
    expect(executionGate({ requireActive: true, isActive: true, isValid: false })).toBeNull()
  })

  it('keeps the established precedence: inactive and invalid without allowInactive is reported as inactive', () => {
    expect(executionGate({ requireActive: true, isActive: false, isValid: false })).toEqual({ status: 409, message: INACTIVE })
  })

  it('keeps messages the MCP run tool matches on ("inactive" / "invalid")', () => {
    const matcher = /not active|inactive|invalid|not valid|Invalid trigger data/i
    expect(matcher.test(executionGate({ requireActive: true, isActive: false, isValid: true })!.message)).toBe(true)
    // Manual runs execute the draft, so an invalid draft is denied with the
    // established message; production runs of an invalid draft never reach
    // that denial (they serve the published snapshot).
    expect(matcher.test(executionGate({ requireActive: true, allowInactive: true, isActive: true, isValid: false })!.message)).toBe(true)
  })
})

describe('needsSaveBeforeRun', () => {
  const valid = { isActive: false, isValid: true }
  const invalid = { isActive: false, isValid: false }

  it('always saves unsaved edits', () => {
    expect(needsSaveBeforeRun({ isDirty: true, workflow: valid, revalidated: false })).toBe(true)
    expect(needsSaveBeforeRun({ isDirty: true, workflow: invalid, revalidated: true })).toBe(true)
  })

  it('does not save a clean, valid workflow', () => {
    expect(needsSaveBeforeRun({ isDirty: false, workflow: valid, revalidated: false })).toBe(false)
  })

  it('saves a clean workflow that is reported invalid once, so a freshly installed template gets validated', () => {
    expect(needsSaveBeforeRun({ isDirty: false, workflow: invalid, revalidated: false })).toBe(true)
  })

  it('does not keep re-saving a workflow that stayed invalid after being re-checked', () => {
    expect(needsSaveBeforeRun({ isDirty: false, workflow: invalid, revalidated: true })).toBe(false)
  })

  it('does not save when the workflow is unknown and clean', () => {
    expect(needsSaveBeforeRun({ isDirty: false, workflow: undefined, revalidated: false })).toBe(false)
  })
})

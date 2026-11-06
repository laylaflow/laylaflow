import { describe, expect, it } from 'bun:test'
import { needsSaveBeforeRun, runBlocker } from '@/lib/workflow-run-gate'

describe('runBlocker', () => {
  it('allows an active, valid workflow', () => {
    expect(runBlocker({ isActive: true, isValid: true })).toBeNull()
  })

  it('reports invalid before inactive, matching what the user must fix first', () => {
    expect(runBlocker({ isActive: false, isValid: false })).toBe('invalid')
    expect(runBlocker({ isActive: true, isValid: false })).toBe('invalid')
  })

  it('reports a valid but inactive workflow as inactive', () => {
    expect(runBlocker({ isActive: false, isValid: true })).toBe('inactive')
  })

  it('does not block when the workflow is not in the list yet', () => {
    expect(runBlocker(undefined)).toBeNull()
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

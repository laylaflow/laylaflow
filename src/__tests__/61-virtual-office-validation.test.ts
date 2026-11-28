import { describe, expect, it } from 'bun:test'
import { VirtualOfficeDeskUpdateSchema } from '@/lib/virtual-office'

describe('virtual office desk updates', () => {
  const valid = { expectedRevision: 1, positionX: 3, positionY: 2, assignedWorkflowId: null }

  it('accepts a valid versioned grid update', () => {
    expect(VirtualOfficeDeskUpdateSchema.safeParse(valid).success).toBe(true)
  })

  it('rejects positions outside the supported grid', () => {
    expect(VirtualOfficeDeskUpdateSchema.safeParse({ ...valid, positionX: 12 }).success).toBe(false)
    expect(VirtualOfficeDeskUpdateSchema.safeParse({ ...valid, positionY: 100 }).success).toBe(false)
    expect(VirtualOfficeDeskUpdateSchema.safeParse({ ...valid, positionX: 1.5 }).success).toBe(false)
  })

  it('requires a positive expected revision', () => {
    expect(VirtualOfficeDeskUpdateSchema.safeParse({ ...valid, expectedRevision: 0 }).success).toBe(false)
  })

  it('rejects an empty workflow ID', () => {
    expect(VirtualOfficeDeskUpdateSchema.safeParse({ ...valid, assignedWorkflowId: '' }).success).toBe(false)
  })
})

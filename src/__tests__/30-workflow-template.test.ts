import { describe, expect, it } from 'bun:test'
import { resolveWorkflowTemplates } from '@/services/workflow-template'

describe('workflow template resolution', () => {
  const context = {
    triggerData: { body: { email: 'person@example.com', details: { id: 42 } } },
    previous: { result: { count: 3 } },
  }

  it('supports trigger aliases and preserves typed object values for exact placeholders', () => {
    const result = resolveWorkflowTemplates({
      to: '{{trigger.body.email}}',
      nested: '{{trigger.body.details}}',
      count: '{{previous.result.count}}',
    }, context)
    expect(result.to).toBe('person@example.com')
    expect(result.nested as unknown).toEqual({ id: 42 })
    expect(result.count as unknown).toBe(3)
  })

  it('serializes object values correctly inside larger strings', () => {
    expect(resolveWorkflowTemplates('payload={{trigger.body.details}}', context)).toBe('payload={"id":42}')
  })

  it('does not resolve credential fields or sensitive paths', () => {
    const result = resolveWorkflowTemplates({ credentialId: '{{trigger.body.email}}', message: '{{trigger.body.email}} {{trigger.body.password}}' }, context)
    expect(result.credentialId).toBe('{{trigger.body.email}}')
    expect(result.message).toBe('person@example.com ')
  })
})

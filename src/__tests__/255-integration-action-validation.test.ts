import { describe, expect, it } from 'bun:test'
import { missingRequiredInputs, runnableOperations } from '@/lib/integration-action-validation'

describe('App Action validation', () => {
  const fields = [
    { name: 'message', label: 'Message', required: true },
    { name: 'link', label: 'Link' },
    { name: 'post_id', label: 'Post ID', required: true },
  ]

  it('reports required fields that are empty, blank or missing', () => {
    expect(missingRequiredInputs(fields, {})).toEqual(['message', 'post_id'])
    expect(missingRequiredInputs(fields, { message: '   ', post_id: '1' })).toEqual(['message'])
    expect(missingRequiredInputs(fields, undefined)).toEqual(['message', 'post_id'])
  })

  it('counts mapped values and zero or false as filled', () => {
    expect(missingRequiredInputs(fields, { message: '{{ trigger.text }}', post_id: 0 })).toEqual([])
    expect(missingRequiredInputs([{ name: 'flag', label: 'Flag', required: true }], { flag: false })).toEqual([])
  })

  it('hides operations the runtime cannot run but keeps an already chosen one', () => {
    const ops = [{ key: 'a' }, { key: 'b', runtimeAvailable: false }, { key: 'c', runtimeAvailable: true }]
    expect(runnableOperations(ops, '').map(op => op.key)).toEqual(['a', 'c'])
    expect(runnableOperations(ops, 'b').map(op => op.key)).toEqual(['a', 'b', 'c'])
  })
})

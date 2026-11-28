import { describe, expect, it } from 'bun:test'
import { validateWorkflowDAG } from '@/services/dag-validator'
import type { WorkflowDefinition } from '@/lib/types'

describe('manual trigger DAG semantics', () => {
  it('accepts a manual trigger connected to executable nodes', () => {
    const result = validateWorkflowDAG({
      nodes: [
        { id: 'start', type: 'manual_trigger', position: { x: 0, y: 0 }, data: { label: 'Manual Start' } },
        { id: 'set', type: 'set_variable', position: { x: 200, y: 0 }, data: { variableName: 'result', value: 'ok' } },
      ],
      edges: [{ id: 'start-set', source: 'start', target: 'set' }],
      variables: [],
    })
    expect(result.isValid).toBe(true)
    expect(result.errors).toEqual([])
  })

  it('rejects plaintext secrets in generic HTTP headers', () => {
    const definition: WorkflowDefinition = {
      nodes: [
        { id: 'start', type: 'manual_trigger', position: { x: 0, y: 0 }, data: {} },
        { id: 'request', type: 'http_request', position: { x: 100, y: 0 }, data: { url: 'https://api.example.com/data', headers: { Authorization: 'Bearer placeholder' } } },
      ],
      edges: [{ id: 'e1', source: 'start', target: 'request' }],
      variables: [],
    }
    expect(validateWorkflowDAG(definition).isValid).toBe(false)
    expect(validateWorkflowDAG(definition).errors.some(error => error.includes('sensitive headers'))).toBe(true)
  })

  it('never downgrades plaintext HTTP credentials to draft warnings', () => {
    const definition: WorkflowDefinition = {
      nodes: [
        { id: 'start', type: 'manual_trigger', position: { x: 0, y: 0 }, data: {} },
        { id: 'request', type: 'http_request', position: { x: 100, y: 0 }, data: { url: 'https://api.example.com/data', headers: { Authorization: 'Bearer secret' } } },
      ],
      edges: [{ id: 'e1', source: 'start', target: 'request' }],
      variables: [],
    }
    const result = validateWorkflowDAG(definition, { allowIncompleteConfig: true })
    expect(result.isValid).toBe(false)
    expect(result.errors.some(error => error.includes('sensitive headers'))).toBe(true)
    expect(result.warnings.some(warning => warning.includes('sensitive headers'))).toBe(false)
  })

  it('allows incomplete configuration only for unsaved AI drafts', () => {
    const draft: WorkflowDefinition = {
      nodes: [
        { id: 'start', type: 'manual_trigger', position: { x: 0, y: 0 }, data: {} },
        { id: 'connector', type: 'custom_connector', position: { x: 100, y: 0 }, data: { connectorId: '', operation: '' } },
      ],
      edges: [{ id: 'e1', source: 'start', target: 'connector' }],
      variables: [],
    }
    expect(validateWorkflowDAG(draft).isValid).toBe(false)
    const draftValidation = validateWorkflowDAG(draft, { allowIncompleteConfig: true })
    expect(draftValidation.isValid).toBe(true)
    expect(draftValidation.warnings.some(warning => warning.includes('requires a connector and operation'))).toBe(true)
  })

  it('blocks legacy loop nodes instead of allowing a workflow that cannot execute', () => {
    const result = validateWorkflowDAG({
      nodes: [
        { id: 'start', type: 'manual_trigger', position: { x: 0, y: 0 }, data: {} },
        { id: 'loop', type: 'loop', position: { x: 100, y: 0 }, data: { items: 'triggerData.body.items' } },
      ],
      edges: [{ id: 'e1', source: 'start', target: 'loop' }],
      variables: [],
    })
    expect(result.isValid).toBe(false)
    expect(result.errors.some(error => error.includes('not supported by this runtime'))).toBe(true)
  })

  it('requires router edges to use configured route handles', () => {
    const result = validateWorkflowDAG({
      nodes: [
        { id: 'start', type: 'manual_trigger', position: { x: 0, y: 0 }, data: {} },
        { id: 'router', type: 'router', position: { x: 100, y: 0 }, data: { routes: 'primary,secondary', expression: "'primary'" } },
        { id: 'next', type: 'set_variable', position: { x: 200, y: 0 }, data: {} },
      ],
      edges: [
        { id: 'e1', source: 'start', target: 'router' },
        { id: 'e2', source: 'router', target: 'next', sourceHandle: 'unknown' },
      ],
      variables: [],
    })
    expect(result.isValid).toBe(false)
    expect(result.errors.some(error => error.includes('configured route handle'))).toBe(true)
  })

  it('requires condition branches to specify true/false handles', () => {
    const result = validateWorkflowDAG({
      nodes: [
        { id: 'start', type: 'manual_trigger', position: { x: 0, y: 0 }, data: {} },
        { id: 'condition', type: 'condition', position: { x: 100, y: 0 }, data: { condition: 'true' } },
        { id: 'next', type: 'set_variable', position: { x: 200, y: 0 }, data: { variableName: 'result', value: 'ok' } },
      ],
      edges: [
        { id: 'e1', source: 'start', target: 'condition' },
        { id: 'e2', source: 'condition', target: 'next' },
      ],
      variables: [],
    })
    expect(result.isValid).toBe(false)
    expect(result.errors.some(error => error.includes('sourceHandle'))).toBe(true)
  })
})

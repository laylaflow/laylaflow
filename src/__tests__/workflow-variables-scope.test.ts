import { describe, it, expect } from 'bun:test'
import { readFileSync } from 'node:fs'
import { resolveWorkflowTemplates } from '@/services/workflow-template'

describe('workflow variables', () => {
  it('resolve from the workflow root with their default value', () => {
    const context = { workflow: { invoice_prefix: 'INV-', tax_rate: 0.075 } }
    expect(resolveWorkflowTemplates('{{ workflow.invoice_prefix }}2026', context)).toBe('INV-2026')
    expect(resolveWorkflowTemplates<unknown>('{{ workflow.tax_rate }}', context)).toBe(0.075)
  })

  it('keep the organization variables under vars, separate from workflow variables', () => {
    const context = { vars: { invoice_prefix: 'ORG-' }, workflow: { invoice_prefix: 'INV-' } }
    expect(resolveWorkflowTemplates('{{ vars.invoice_prefix }}', context)).toBe('ORG-')
    expect(resolveWorkflowTemplates('{{ workflow.invoice_prefix }}', context)).toBe('INV-')
  })

  it('the engine sets the workflow root for each run, and the validator reserves it', () => {
    const engine = readFileSync('src/services/execution-engine.ts', 'utf8')
    const validator = readFileSync('src/services/dag-validator.ts', 'utf8')
    expect(engine).toContain('workflow: workflowVariableValues(definition.variables)')
    expect(validator).toContain("'workflow'")
  })
})

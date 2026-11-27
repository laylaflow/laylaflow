import { describe, expect, it } from 'bun:test'
import { list } from '@/services/connector-sdk'
import { appChoices } from '@/lib/node-picker'
import { WorkflowDefinitionSchema } from '@/lib/validations'
import { validateWorkflowDAG } from '@/services/dag-validator'
import { validateEventTriggerConfig } from '@/services/event-triggers'
import { isEventTriggerIntegration } from '@/services/event-triggers/types'
import type { Integration } from '@/lib/types'

// Every module the app directory can add must be saveable, reloadable and validate without losing settings.
const integrations = list().filter(manifest => manifest.operations.some(op => op.runtimeAvailable !== false) || manifest.triggers.length > 0) as unknown as Integration[]

describe('nodes created from the app directory survive save and reopen', () => {
  it('every action node passes the workflow schema and keeps its settings through JSON', () => {
    const failures: string[] = []
    let checked = 0
    for (const integration of integrations) {
      for (const choice of appChoices(integration, 'next')) {
        const nodeData = { ...choice.dataPatch }
        const definition = {
          nodes: [
            { id: 'start', type: 'manual_trigger', position: { x: 0, y: 0 }, data: { label: 'Start' } },
            { id: 'step', type: choice.type, position: { x: 200, y: 0 }, data: nodeData },
          ],
          edges: [{ id: 'e1', source: 'start', target: 'step' }],
        }
        const reopened = JSON.parse(JSON.stringify(definition))
        const parsed = WorkflowDefinitionSchema.safeParse(reopened)
        checked += 1
        if (!parsed.success) { failures.push(`${integration.key}.${String(nodeData.operation)}: schema`); continue }
        const step = (parsed.data as { nodes: Array<{ id: string; data: Record<string, unknown> }> }).nodes.find(n => n.id === 'step')!
        if (step.data.integration !== nodeData.integration || step.data.operation !== nodeData.operation) failures.push(`${integration.key}.${String(nodeData.operation)}: settings changed`)
        const dag = validateWorkflowDAG(reopened, { allowIncompleteConfig: true })
        if (dag.errors.length > 0) failures.push(`${integration.key}.${String(nodeData.operation)}: ${dag.errors[0]}`)
      }
    }
    expect(checked).toBeGreaterThan(100)
    expect(failures).toEqual([])
  })

  it('every trigger choice is a registered event trigger with a default config the editor can complete', () => {
    const failures: string[] = []
    for (const integration of integrations) {
      for (const choice of appChoices(integration, 'trigger')) {
        const key = String(choice.dataPatch.integration)
        if (!isEventTriggerIntegration(key)) { failures.push(`${key}: not a registered trigger`); continue }
        const warnings = validateEventTriggerConfig(key, choice.dataPatch.config)
        // An unfilled required setting is expected right after adding the step; a crash or unknown shape is not.
        if (!Array.isArray(warnings)) failures.push(`${key}: config check did not return a list`)
        if (typeof choice.dataPatch.event !== 'string' || !choice.dataPatch.event) failures.push(`${key}: no event`)
      }
    }
    expect(failures).toEqual([])
  })
})

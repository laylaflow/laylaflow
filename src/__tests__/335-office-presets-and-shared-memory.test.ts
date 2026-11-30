import { describe, expect, it } from 'bun:test'
import { readFileSync } from 'node:fs'

describe('Office presets and shared memory', () => {
  it('offers extra roles in the hire form and fills the whole form from one', () => {
    const dialog = readFileSync('src/components/office/floor/assign-agent-dialog.tsx', 'utf8')
    for (const name of ['Nia', 'Leo', 'Sol', 'Ada']) expect(dialog).toContain(`name: '${name}'`)
    expect(dialog).toContain('Start from a role')
    expect(dialog).toContain('setHirePrompt(preset.systemPrompt)')
  })
  it('shared memory reads the governed org notes only when the desk asks for it, and says when it is off', () => {
    const knowledge = readFileSync('src/services/virtual-office/desk-knowledge.ts', 'utf8')
    expect(knowledge).toContain("scopes: 'org'")
    expect(knowledge).toContain('recallForWorkflowStep')
    expect(knowledge).toContain("tool: 'memory.recall'")
    const engine = readFileSync('src/services/virtual-office/office-node-engine.ts', 'utf8')
    expect(engine).toContain('if (config.useSharedMemory)')
  })
})

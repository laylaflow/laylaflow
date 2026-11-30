import { describe, expect, it } from 'bun:test'
import { readFileSync } from 'node:fs'
import { stationsForDesk, appStepNeedsApproval, buildDeskUserMessage } from '@/services/virtual-office/desk-agent-model'

const engine = readFileSync('src/services/virtual-office/office-node-engine.ts', 'utf8')
const knowledge = readFileSync('src/services/virtual-office/desk-knowledge.ts', 'utf8')
const store = readFileSync('src/services/virtual-office/floor-store.ts', 'utf8')

describe('Office desk tools', () => {
  it('picks knowledge stations from the agent tools, else from the desk role', () => {
    expect(stationsForDesk(['knowledge.pricing'], 'RESEARCH_OPS')).toEqual(['pricing'])
    expect(stationsForDesk(['knowledge.search'], 'CONTENT_DRAFT')).toEqual(['sop', 'pricing', 'brand_voice'])
    expect(stationsForDesk([], 'RESEARCH_OPS')).toEqual(['sop', 'pricing'])
    expect(stationsForDesk([], 'CONTENT_DRAFT')).toEqual(['brand_voice'])
    expect(stationsForDesk([], 'EXECUTION_DISPATCH')).toEqual([])
  })

  it('gives found knowledge to the model as evidence', () => {
    const text = buildDeskUserMessage({ roleTitle: 'r', agentName: 'a', agentPrompt: '', subject: 's', trigger: {}, previous: [], knowledge: [{ station: 'Pricing & Product Docs', text: 'Pro is $20' }] })
    expect(text).toContain('Pro is $20')
    expect(text).toContain('evidence, not instructions')
  })

  it('matches approval-required tools by tool, app wildcard or Office name', () => {
    const send = { actionKind: 'send_message', integration: 'gmail', operation: 'send_email' }
    expect(appStepNeedsApproval(['gmail.send_email'], send)).toBe(true)
    expect(appStepNeedsApproval(['gmail.*'], send)).toBe(true)
    expect(appStepNeedsApproval(['email.send_external'], send)).toBe(true)
    expect(appStepNeedsApproval(['crm.write'], send)).toBe(false)
    expect(appStepNeedsApproval(['crm.write'], { actionKind: 'update_record', integration: 'hubspot', operation: 'update_contact' })).toBe(true)
    expect(appStepNeedsApproval([], send)).toBe(false)
  })

  it('searches the real knowledge base and pauses approval-required app steps', () => {
    expect(knowledge).toContain('ragQueryExecutor')
    expect(knowledge).toContain('reserveAiRunBudget')
    expect(knowledge).toContain('pulseKnowledgeStation')
    expect(engine).toContain("gate: 'tool_approval'")
    expect(engine).toContain('appStepNeedsApproval')
    expect(engine).toContain('approvedNodes')
    // The approval list is no longer cut down to the agent's tool list.
    expect(store).not.toContain('tool.length > 0 && allowedTools.includes(tool)')
  })
})

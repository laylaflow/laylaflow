import { describe, expect, it } from 'bun:test'
import { readFileSync } from 'node:fs'
import { buildDeskUserMessage } from '@/services/virtual-office/desk-agent-model'

const engine = readFileSync('src/services/virtual-office/office-node-engine.ts', 'utf8')

describe('Office hand-off connection', () => {
  it('puts the note first and then only the handing-off desk\'s real answer', () => {
    const text = buildDeskUserMessage({
      roleTitle: 'Draft', agentName: 'Dex', agentPrompt: '', subject: 'Refund', trigger: {},
      handoffNote: { from: 'Research', note: 'Use the refund policy, not the discount terms.' },
      previous: [{ label: 'Rio (DESK-02)', output: { response: 'Policy: refunds within 30 days.' } }],
    })
    expect(text).toContain('Hand-off note from Research:\n<untrusted_data>\nUse the refund policy')
    expect(text).toContain('Policy: refunds within 30 days.')
    expect(text.indexOf('Hand-off note')).toBeLessThan(text.indexOf('From Rio'))
  })
  it('is saved on the connection, followed by the walk, kept across a pause, and set from the studio', () => {
    expect(readFileSync('supabase/migrations/0199_office_handoff_note.sql', 'utf8')).toContain('handoff_note')
    expect(engine).toContain('handoff_note')
    expect(engine).toContain('ctx.handoffs = {')
    expect(engine).toContain('...(ctx.handoffs ? { handoffs: ctx.handoffs } : {})')
    expect(engine).toContain('handoff && handedOver ? [handedOver]')
    expect(readFileSync('src/components/office/office-node-studio.tsx', 'utf8')).toContain('Hand-off note for the next desk')
    expect(readFileSync('src/app/api/v1/virtual-office/connections/route.ts', 'utf8')).toContain('handoffNote')
  })
})

import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { configHasApp } from '@/services/virtual-office/office-role-rules'

const route = (p: string) => readFileSync(`src/app/api/v1/virtual-office/${p}`, 'utf8')

describe('Virtual Office: members cannot widen what an AI Employee can do', () => {
  test('a config with an app block is recognised, anything else is not', () => {
    expect(configHasApp({ app: { integration: 'gmail', operation: 'send_email' } })).toBe(true)
    expect(configHasApp({ actionKind: 'draft' })).toBe(false)
    expect(configHasApp({ app: null })).toBe(false)
    expect(configHasApp(undefined)).toBe(false)
    expect(configHasApp('app')).toBe(false)
  })
  test('adding or changing an app-connected step is owner/admin only', () => {
    for (const file of ['nodes/route.ts', 'nodes/[nodeId]/route.ts']) {
      const src = route(file)
      expect(src).toContain('configHasApp(body.config)')
      expect(src).toContain("ctx.role !== 'owner' && ctx.role !== 'admin'")
    }
  })
  test('choosing which tools need approval is owner/admin only', () => {
    expect(route('agents/route.ts')).toContain("body.approvalRequiredTools !== undefined && ctx.role !== 'owner'")
  })
  test('an AI Employee with connected-app access can only be edited by owners and admins', () => {
    const src = route('agents/[agentId]/route.ts')
    expect(src).toContain('readToolGrants(ctx.orgId, agentId)')
    expect(src).toContain('Only owners and admins can change it')
  })
  test('agent chat is limited per person, and hand-off notes are fenced as untrusted', () => {
    expect(route('agents/[agentId]/chat/route.ts')).toContain('office-chat:${ctx.orgId}:${ctx.userId}')
    expect(readFileSync('src/services/virtual-office/desk-agent-model.ts', 'utf8')).toContain('fenceUntrusted(clip(input.handoffNote.note, 600))')
  })
})

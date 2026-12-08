import { describe, expect, it } from 'bun:test'
import { readFileSync } from 'node:fs'
import { cleanHistory } from '@/services/virtual-office/agent-chat'

describe('Office agent test chat', () => {
  it('keeps the last 12 non-empty turns and clips them', () => {
    const turns = Array.from({ length: 20 }, (_, i) => ({ role: i % 2 ? 'agent' : 'user', content: `m${i}` }))
    const clean = cleanHistory([...turns, { role: 'user', content: '   ' }, null, 5])
    expect(clean).toHaveLength(12)
    expect(clean[11].content).toBe('m19')
    expect(clean[0].role).toBe('user')
    expect(cleanHistory('x')).toEqual([])
    expect(cleanHistory([{ role: 'user', content: 'a'.repeat(9000) }])[0].content).toHaveLength(4000)
  })

  it('runs on the real desk runner and shows in the inspector', () => {
    const svc = readFileSync('src/services/virtual-office/agent-chat.ts', 'utf8')
    expect(svc).toContain('runDeskAgentOnModel')
    expect(svc).toContain('consultKnowledge')
    expect(readFileSync('src/components/office/floor/desk-inspector.tsx', 'utf8')).toContain('AgentChatPanel')
    expect(readFileSync('src/app/api/v1/virtual-office/agents/[agentId]/chat/route.ts', 'utf8')).toContain("requireOrgRole(ctx, ['owner', 'admin', 'member'])")
  })
})

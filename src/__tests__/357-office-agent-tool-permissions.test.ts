import { describe, expect, it } from 'bun:test'
import { readFileSync } from 'node:fs'
import { levelForToolName, MAX_TOOL_GRANTS_PER_AGENT, parseToolGrants, runsWithoutApproval, toolsUnavailableReason } from '@/services/virtual-office/agent-tool-rules'

const route = readFileSync('src/app/api/v1/virtual-office/agents/[agentId]/tools/route.ts', 'utf8')
const service = readFileSync('src/services/virtual-office/agent-tool-grants.ts', 'utf8')
const migration = readFileSync('supabase/migrations/0217_office_agent_tool_grants.sql', 'utf8')

describe('an AI Employee only uses the apps its owner allowed', () => {
  it('lets Look and Prepare run on their own and never lets Commit skip approval', () => {
    expect(runsWithoutApproval('look')).toBe(true)
    expect(runsWithoutApproval('prepare')).toBe(true)
    expect(runsWithoutApproval('commit')).toBe(false)
  })

  it('treats a proposal tool as Commit and any other lent tool as Look', () => {
    expect(levelForToolName('propose_action_github_ab12cd34')).toBe('commit')
    expect(levelForToolName('read_airtable_ab12cd34')).toBe('look')
  })

  it('accepts a clean list of grants and refuses anything malformed', () => {
    expect(parseToolGrants([])).toEqual([])
    expect(parseToolGrants([{ credentialId: 'cred_1', allowProposals: false }])).toEqual([{ credentialId: 'cred_1', allowProposals: false }])
    expect(parseToolGrants('cred_1')).toBeNull()
    expect(parseToolGrants([{ credentialId: 'cred_1' }])).toBeNull()
    expect(parseToolGrants([{ credentialId: 'bad id!', allowProposals: false }])).toBeNull()
    expect(parseToolGrants([{ credentialId: 'a', allowProposals: false }, { credentialId: 'a', allowProposals: true }])).toBeNull()
    const tooMany = Array.from({ length: MAX_TOOL_GRANTS_PER_AGENT + 1 }, (_, i) => ({ credentialId: `c${i}`, allowProposals: false }))
    expect(parseToolGrants(tooMany)).toBeNull()
  })

  it('says plainly when a model cannot use tools', () => {
    expect(toolsUnavailableReason('gpt-4o')).toBeNull()
    expect(toolsUnavailableReason('claude-sonnet-5-5')).toBeNull()
    expect(toolsUnavailableReason('gemini-3.5-flash-lite')).toContain('OpenAI and Claude')
    expect(toolsUnavailableReason('glm-4.6')).toContain('supported model')
  })

  it('keeps the grants private to the server and checks ownership before saving', () => {
    expect(migration).toContain('enable row level security')
    expect(migration).toContain('revoke all on public.office_agent_tool_grants from anon, authenticated')
    expect(migration).toContain('references public.credentials(id) on delete cascade')
    expect(service).toContain("eq('projects.org_id', orgId)")
    expect(service).toContain("eq('is_valid', true)")
    expect(route).toContain("ctx.role !== 'owner' && ctx.role !== 'admin'")
  })
})

const runner = readFileSync('src/services/virtual-office/desk-agent-runner.ts', 'utf8')
const deskTools = readFileSync('src/services/virtual-office/desk-tools.ts', 'utf8')
const loopSource = readFileSync('src/services/workflow-tools.ts', 'utf8')
const engineSource = readFileSync('src/services/virtual-office/office-node-engine.ts', 'utf8')
const chatSource = readFileSync('src/services/virtual-office/agent-chat.ts', 'utf8')

describe('a desk uses its granted apps only in pipeline runs, as the person who granted them', () => {
  it('gives tools to pipeline runs and never to chat', () => {
    expect(engineSource).toContain('useTools: true')
    expect(chatSource).not.toContain('useTools')
    expect(runner).toContain("input.useTools ? await prepareDeskTools(")
  })

  it('stops a desk with a plain reason instead of answering as if it had looked', () => {
    expect(runner).toContain("tools.kind === 'refused'")
    expect(deskTools).toContain('toolsUnavailableReason(modelName)')
    expect(deskTools).toContain('apps come from different projects')
    expect(deskTools).toContain('.eq(\'org_id\', orgId)')
  })

  it('checks the acting person is still an owner or admin before any tool exists', () => {
    expect(loopSource).toContain('input.actorUserId ? await confirmToolActor(orgId, input.actorUserId)')
    expect(loopSource).toContain(".in('role', ['owner', 'admin'])")
  })

  it('never lends the platform AI key to a tool run and reuses the governed loop', () => {
    expect(runner).toContain('runWorkflowToolLoop(')
    expect(runner).toContain("tools.kind === 'ready'")
    expect(runner).toContain('credentialVault?.api_key')
  })
})

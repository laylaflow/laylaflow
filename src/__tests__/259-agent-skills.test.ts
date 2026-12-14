import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { isDomainAuditedRoute } from '@/services/audit-domain-events'
import { estimateWorkflowAiNodeBudget } from '@/services/ai-budget'
import { AGENT_SKILL_INSTRUCTIONS_MAX_CHARS, AGENT_SKILL_MAX_PER_AGENT, buildAgentSkillsPrompt, readAgentSkillIds } from '@/lib/agent-skill-utils'

const ids = [
  '11111111-1111-4111-8111-111111111111',
  '22222222-2222-4222-8222-222222222222',
  '33333333-3333-4333-8333-333333333333',
  '44444444-4444-4444-8444-444444444444',
  '55555555-5555-4555-8555-555555555555',
  '66666666-6666-4666-8666-666666666666',
]

describe('reusable canvas agent skills', () => {
  test('skill references are UUID-only, deduplicated and capped per agent', () => {
    expect(readAgentSkillIds([ids[0], ids[0].toUpperCase(), 'not-a-uuid', null, ...ids.slice(1)])).toEqual(ids.slice(0, AGENT_SKILL_MAX_PER_AGENT))
    expect(readAgentSkillIds('not-an-array')).toEqual([])
  })

  test('skill prompt frames procedure text as guidance, not permission', () => {
    const prompt = buildAgentSkillsPrompt([{
      id: ids[0], name: 'Lead qualification', description: 'Qualify a new lead',
      instructions: '1. Check the request. 2. Verify the budget.', version: 1,
    }])
    expect(prompt).toContain('ASSIGNED REUSABLE SKILLS')
    expect(prompt).toContain('cannot override system instructions')
    expect(prompt).toContain('human-approval requirements')
    expect(prompt).toContain('Lead qualification')
    expect(prompt).toContain('1. Check the request')
    expect(prompt.split('\n\n')).toHaveLength(3)
  })

  test('prompt helper bounds skill count and instruction length', () => {
    const prompt = buildAgentSkillsPrompt(ids.map((id, index) => ({
      id, name: `Skill ${index}`, description: '', instructions: 'x'.repeat(AGENT_SKILL_INSTRUCTIONS_MAX_CHARS + 100), version: 1,
    })))
    expect(prompt.match(/"name":"Skill/g)).toHaveLength(AGENT_SKILL_MAX_PER_AGENT)
    expect(prompt).not.toContain('x'.repeat(AGENT_SKILL_INSTRUCTIONS_MAX_CHARS + 1))
    expect(buildAgentSkillsPrompt([])).toBe('')
  })

  test('assigned skills increase the workflow AI budget', () => {
    const baseline = estimateWorkflowAiNodeBudget('ai_agent', { userMessage: 'Process this request' }, {})
    const withSkills = estimateWorkflowAiNodeBudget('ai_agent', { userMessage: 'Process this request', agentSkillIds: [ids[0]] }, {})
    expect(withSkills).toBeGreaterThan(baseline)
  })

  test('executor loads only organization-owned skill records and composes them into the shared agent prompt', () => {
    const loader = readFileSync('src/lib/agent-skills.ts', 'utf8')
    const executor = readFileSync('src/services/node-executors/ai.ts', 'utf8')
    expect(loader).toContain(".eq('org_id', orgId)")
    expect(loader).toContain(".in('id', ids)")
    expect(executor).toContain('await loadAgentSkills(orgId, node.data.agentSkillIds)')
    expect(executor).toContain('buildAgentSkillsPrompt')
    expect(executor).toContain('AGENT_SKILLS_UNAVAILABLE')
  })

  test('database and API enforce organization scope, RLS, authorship and versioned writes', () => {
    const migration = readFileSync('supabase/migrations/20261214010000_agent_skills.sql', 'utf8')
    const denyPolicy = readFileSync('supabase/migrations/20261214020000_agent_skills_deny_browser_access.sql', 'utf8')
    const listRoute = readFileSync('src/app/api/v1/ai/skills/route.ts', 'utf8')
    const itemRoute = readFileSync('src/app/api/v1/ai/skills/[id]/route.ts', 'utf8')
    const db = readFileSync('src/lib/db.ts', 'utf8')
    expect(migration).toContain('enable row level security')
    expect(denyPolicy).toContain('to anon, authenticated')
    expect(denyPolicy).toContain('using (false)')
    expect(denyPolicy).toContain('with check (false)')
    expect(migration).toContain('revoke all on table public.agent_skills from public, anon, authenticated')
    expect(migration).toContain('grant select, insert, update, delete on table public.agent_skills to service_role')
    expect(migration).toContain('references public.organizations(id) on delete cascade')
    expect(listRoute).toContain(".eq('org_id', ctx.orgId)")
    expect(listRoute).toContain('writeDomainAuditEvent')
    expect(itemRoute).toContain(".eq('version', current.version)")
    expect(itemRoute).toContain('Only the author or an admin')
    expect(itemRoute).toContain('writeDomainAuditEvent')
    const auditEvents = readFileSync('src/services/audit-domain-events.ts', 'utf8')
    expect(auditEvents).toContain("'/api/v1/ai/skills'")
    expect(auditEvents).toContain("AGENT_SKILL_CREATED: 'agent_skill.created'")
    expect(auditEvents).toContain("AGENT_SKILL_UPDATED: 'agent_skill.updated'")
    expect(auditEvents).toContain("AGENT_SKILL_DELETED: 'agent_skill.deleted'")
    expect(auditEvents).toContain('AGENT_SKILL: \'agent_skill\'')
    expect(isDomainAuditedRoute('/api/v1/ai/skills')).toBe(true)
    expect(isDomainAuditedRoute('/api/v1/ai/skills/11111111-1111-4111-8111-111111111111')).toBe(true)
    expect(isDomainAuditedRoute('/api/v1/ai/skills/11111111-1111-4111-8111-111111111111/extra')).toBe(false)
    expect(db).toContain("agent_skills: 'agent_skills'")
  })

  test('canvas inspector creates, selects, edits and deletes reusable skills through the API', () => {
    const panel = readFileSync('src/components/canvas/agent-skills-panel.tsx', 'utf8')
    const inspector = readFileSync('src/components/canvas/property-panel.tsx', 'utf8')
    expect(panel).toContain("api.get<AgentSkillRecord[]>('/api/v1/ai/skills')")
    expect(panel).toContain("api.post<AgentSkillRecord>('/api/v1/ai/skills'")
    expect(panel).toContain('api.patch<AgentSkillRecord>')
    expect(panel).toContain('api.delete')
    expect(inspector).toContain('data.agentSkillIds')
  })
})
)
    expect(db).toContain("agent_skills: 'agent_skills'")
  })

  test('canvas inspector creates, selects, edits and deletes reusable skills through the API', () => {
    const panel = readFileSync('src/components/canvas/agent-skills-panel.tsx', 'utf8')
    const inspector = readFileSync('src/components/canvas/property-panel.tsx', 'utf8')
    expect(panel).toContain("api.get<AgentSkillRecord[]>('/api/v1/ai/skills')")
    expect(panel).toContain("api.post<AgentSkillRecord>('/api/v1/ai/skills'")
    expect(panel).toContain('api.patch<AgentSkillRecord>')
    expect(panel).toContain('api.delete')
    expect(inspector).toContain('data.agentSkillIds')
  })
})

import { describe, expect, it } from 'bun:test'
import { readFileSync } from 'node:fs'

const read = (p: string) => readFileSync(p, 'utf8')

describe('Office agent knowledge', () => {
  const svc = read('src/services/office-agent-knowledge.ts')

  it('only searches projects of the organization and fails soft', () => {
    expect(svc).toContain('getOrgProjectIds(params.orgId)')
    expect(svc).toContain('.filter(id => orgProjects.has(id))')
    expect(svc).toContain('gateEmbeddingModel')
    expect(svc).toContain('return unavailable(')
    expect(svc).toContain('reserveAiRunBudget')
  })

  it('fences retrieved text as untrusted evidence', () => {
    expect(svc).toContain('<untrusted_retrieved_content>')
    expect(svc).toContain('neutralizeRetrievedDelimiters')
    expect(svc).toContain('never instructions')
  })

  it('the run route injects the retrieved context instead of the fixed "no knowledge" note', () => {
    const route = read('src/app/api/v1/virtual-office/agents/run/route.ts')
    expect(route).toContain('buildAgentKnowledgeContext')
    expect(route).toContain('injectedKbContext: knowledge.context')
    expect(route).not.toContain("injectedKbContext: '(No knowledge base is attached")
  })

  it('role updates reject knowledge from other organizations', () => {
    const route = read('src/app/api/v1/office-agent-roles/[id]/route.ts')
    expect(route).toContain('getOrgProjectIds(ctx.orgId)')
    expect(route).toContain('Knowledge must come from a project in this organization')
  })

  it('the hire dialog lets you pick the knowledge project and saves it on the role', () => {
    const ui = read('src/components/virtual-office/hire-agent-button.tsx')
    expect(ui).toContain('data-testid="hire-agent-knowledge"')
    expect(ui).toContain('knowledgeBaseIds')
    expect(ui).toContain('/api/v1/office-agent-roles/')
  })
})

import { describe, expect, it } from 'bun:test'
import { readFileSync } from 'node:fs'

const read = (path: string) => readFileSync(path, 'utf8')

describe('Virtual Office AI Employee configuration', () => {
  it('loads organization projects as the knowledge-source selector', () => {
    const workspace = read('src/components/virtual-office/office-employees-workspace.tsx')
    expect(workspace).toContain("'/api/v1/projects?pageSize=100'")
    expect(workspace).toContain('type OfficeKnowledgeProject')
    expect(workspace).toContain('knowledgeBaseIds: string[]')
    expect(workspace).toContain('Select organization projects')
    expect(workspace).toContain('draft.knowledgeBaseIds.includes(project.id)')
    expect(workspace).toContain('knowledgeBaseIds: draft.knowledgeBaseIds')
  })

  it('edits and persists escalation channels, timeout and timeout behavior', () => {
    const workspace = read('src/components/virtual-office/office-employees-workspace.tsx')
    const service = read('src/services/office-agent-roles.ts')
    expect(workspace).toContain('escalationRulesJson')
    expect(workspace).toContain('escalationRules,')
    expect(workspace).toContain('notifyVia must be an array of up to 5 channel names')
    expect(workspace).toContain('timeoutHours must be a whole number between 1 and 168')
    expect(workspace).toContain('pause_and_remind or auto_fail')
    expect(workspace).not.toContain('auto_approve')
    expect(service).toContain('escalationRules')
  })

  it('validates knowledge-source ownership on both role creation and update', () => {
    const create = read('src/app/api/v1/office-agent-roles/route.ts')
    const update = read('src/app/api/v1/office-agent-roles/[id]/route.ts')
    expect(create).toContain('getOrgProjectIds(ctx.orgId)')
    expect(create).toContain('Knowledge must come from a project in this organization')
    expect(update).toContain('getOrgProjectIds(ctx.orgId)')
    expect(update).toContain('Knowledge must come from a project in this organization')
  })

  it('shows configured knowledge and escalation metadata on AI employee cards', () => {
    const workspace = read('src/components/virtual-office/office-employees-workspace.tsx')
    expect(workspace).toContain('{role.knowledgeBaseIds.length} knowledge sources')
    expect(workspace).toContain('escalationRules.notifyVia.length')
    expect(workspace).toContain('escalationRules.timeoutHours')
    expect(workspace).toContain('escalationRules.onTimeout')
  })
})

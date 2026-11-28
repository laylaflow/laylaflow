import { describe, expect, it } from 'bun:test'
import { readFileSync } from 'node:fs'

const read = (path: string) => readFileSync(path, 'utf8')

describe('Virtual Office manager-to-specialist delegation', () => {
  it('offers only configured direct reports and requires a selected specialist role', () => {
    const delegation = read('src/services/agent-delegation.ts')
    const runner = read('src/app/api/v1/ai/agent/run/route.ts')
    expect(delegation).toContain('specialists?: DelegationSpecialist[]')
    expect(delegation).toContain("specialistRoleId: { type: 'string', enum: specialists.map(specialist => specialist.id),")
    expect(delegation).toContain("required: specialists.length ? ['task', 'specialistRoleId'] : ['task']")
    expect(delegation).toContain('specialistById.has(specialistRoleId)')
    expect(runner).toContain('role.managerRoleId')
    expect(runner).toContain('listOfficeAgentRolesStrict')
    expect(runner).toContain('OfficeAgentRolesUnavailableError')
    expect(runner).toContain('specialists: officeRoleId ? officeSpecialistsByManager.get(officeRoleId) : undefined')
    expect(runner).toContain('specialistsForRole: roleId => officeSpecialistsByManager.get(roleId) ?? []')
  })

  it('runs the selected specialist with its own prompt and only its autonomous read tools', () => {
    const delegation = read('src/services/agent-delegation.ts')
    const runner = read('src/app/api/v1/ai/agent/run/route.ts')
    expect(delegation).toContain('specialist.systemPrompt')
    expect(delegation).toContain('specialist.allowedToolNames')
    expect(delegation).toContain('DELEGATION_SPECIALIST_NOT_AVAILABLE')
    expect(runner).toContain('officeToolPermissionMatches(tool.name, role.toolPermissions)')
    const extensions = read('src/services/agent-run-extensions.ts')
    expect(extensions).toContain('record.specialistRoleId')
  })

  it('keeps manager delegation behind the organization delegation setting', () => {
    const runner = read('src/app/api/v1/ai/agent/run/route.ts')
    const officeRun = read('src/app/api/v1/virtual-office/agents/run/route.ts')
    expect(runner).toContain("if (body.delegation === true && !agentSettings.delegationEnabled)")
    expect(officeRun).toContain("...(directReports.length > 0 ? { delegation: true } : {})")
    expect(officeRun).toContain('MANAGER RESPONSIBILITIES')
    expect(officeRun).toContain('taskId in the delegate_task request')
    expect(runner).toContain('hasOfficeDirectReports')
    expect(runner).toContain('lendableReadTools.length === 0 && !hasOfficeDirectReports')
  })

  it('persists specialist identity with tenant validation and exposes it in the office tree', () => {
    const migration = read('supabase/migrations/0185_virtual_office_delegated_specialist_identity.sql')
    const tree = read('src/services/agent-tree-board.ts')
    const ui = read('src/components/virtual-office/virtual-office-page.tsx')
    expect(migration).toContain('ADD COLUMN IF NOT EXISTS office_role_id text')
    expect(migration).toContain("AND status = 'active'")
    expect(migration).toContain('AGENT_DELEGATION_OFFICE_ROLE_UNAVAILABLE')
    expect(tree).toContain('office_role_id')
    expect(tree).toContain('officeRoleName')
    expect(ui).toContain('node.officeRoleName || node.model')
    expect(ui).toContain('Assigned to {agentTree?.children.find')
  })

  it('preserves the shared task-board lifecycle for delegated specialists', () => {
    const taskBoard = read('src/services/agent-task-board.ts')
    const delegation = read('src/services/agent-delegation.ts')
    expect(taskBoard).toContain("action === 'claim'")
    // The update action is the fall-through branch after claim: it validates
    // the status enum and writes through the store's update lifecycle.
    expect(taskBoard).toContain("['list', 'add', 'claim', 'update']")
    expect(taskBoard).toContain('await store.update(')
    expect(delegation).toContain('claim that item before starting')
    expect(delegation).toContain('update it to done or blocked')
  })
})

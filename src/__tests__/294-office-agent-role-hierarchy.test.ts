import { describe, expect, it } from 'bun:test'
import { readFileSync } from 'node:fs'

const read = (path: string) => readFileSync(path, 'utf8')

describe('Virtual Office AI employee reporting hierarchy', () => {
  it('adds nullable department and manager references without rewriting existing role data', () => {
    const migration = read('supabase/migrations/0184_office_agent_role_hierarchy.sql')
    expect(migration).toContain('ADD COLUMN IF NOT EXISTS department_id text')
    expect(migration).toContain('ADD COLUMN IF NOT EXISTS manager_role_id text')
    expect(migration).toContain('FOREIGN KEY (org_id, department_id)')
    expect(migration).toContain('FOREIGN KEY (org_id, manager_role_id)')
    expect(migration).toContain('ON DELETE RESTRICT')
  })

  it('serializes hierarchy writes and rejects cross-organization, inactive and cyclic links', () => {
    const migration = read('supabase/migrations/0184_office_agent_role_hierarchy.sql')
    expect(migration).toContain('pg_advisory_xact_lock(hashtextextended(NEW.org_id, 0))')
    expect(migration).toContain("status = 'active'")
    expect(migration).toContain('WITH RECURSIVE manager_chain')
    expect(migration).toContain('OFFICE_ROLE_HIERARCHY_CYCLE')
    expect(migration).toContain('OFFICE_ROLE_HAS_ACTIVE_REPORTS')
    expect(migration).toContain('OFFICE_DEPARTMENT_HAS_ACTIVE_AI_EMPLOYEES')
    const departmentRoute = read('src/app/api/v1/virtual-office/departments/[departmentId]/route.ts')
    expect(departmentRoute).toContain('Reassign active AI employees before archiving this department')
  })

  it('persists hierarchy fields in the role service and maps database constraint failures to a typed error', () => {
    const service = read('src/services/office-agent-roles.ts')
    expect(service).toContain('department_id, manager_role_id')
    expect(service).toContain('departmentId: z.string().max(200).nullable().optional()')
    expect(service).toContain('managerRoleId: z.string().max(200).nullable().optional()')
    expect(service).toContain('department_id: data.departmentId ?? null')
    expect(service).toContain('manager_role_id: data.managerRoleId ?? null')
    expect(service).toContain('class OfficeAgentRoleError extends Error')
    expect(service).toContain('{{department_name}}')
    expect(service).toContain('{{manager_name}}')
    expect(service).toContain("error.code === '23503' || error.code === '23514'")
    expect(service).toContain('ROLE_HAS_REPORTS')
    expect(service).toContain('OFFICE_ROLE_HAS_ACTIVE_REPORTS')
  })

  it('returns a client validation error for invalid reporting relationships', () => {
    const createRoute = read('src/app/api/v1/office-agent-roles/route.ts')
    const updateRoute = read('src/app/api/v1/office-agent-roles/[id]/route.ts')
    expect(createRoute).toContain('error instanceof OfficeAgentRoleError')
    expect(createRoute).toContain('return badRequest(error.message)')
    expect(updateRoute).toContain('error instanceof OfficeAgentRoleError')
    expect(updateRoute).toContain('return badRequest(error.message)')
    expect(updateRoute).toContain('error instanceof OfficeAgentRoleError')
    expect(updateRoute).toContain('status: 409')
    expect(updateRoute).toContain("error.code === 'ROLE_HAS_REPORTS'")
  })

  it('exposes department and manager selectors and displays the reporting line in the real employee workspace', () => {
    const workspace = read('src/components/virtual-office/office-employees-workspace.tsx')
    expect(workspace).toContain("'/api/v1/virtual-office/departments'")
    expect(workspace).toContain('managerRoleId: role.managerRoleId ||')
    expect(workspace).toContain('departmentId: role.departmentId ||')
    expect(workspace).toContain('Reports to')
    expect(workspace).toContain('selectableManagers.map')
    expect(workspace).toContain('descendantRoleIds')
    const runtime = read('src/services/virtual-office-runtime.ts')
    expect(runtime).toContain('departmentName: departmentResult.data?.name')
    expect(runtime).toContain('managerName: managerRole?.name')
    expect(runtime).toContain('OFFICE_AGENT_MANAGER_UNAVAILABLE')
  })
})

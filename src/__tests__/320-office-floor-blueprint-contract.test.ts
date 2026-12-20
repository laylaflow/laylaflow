import { describe, expect, test } from 'bun:test'
import { readFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'

// Contract test for the rebuilt Virtual Office: the 2D Architectural
// Blueprint (no 3D anywhere), the five pre-built rooms and desks, the
// Office Workspace navigation and status bar, and the API surface.

const ROOT = process.cwd()

function read(path: string): string {
  return readFileSync(join(ROOT, path), 'utf8')
}

const readLayout = () => read('src/services/virtual-office/floor-layout.ts')
const readTypes = () => read('src/lib/office-types.ts')

describe('office floor layout — the pre-built blueprint', () => {
  const layout = readLayout()

  test('five rooms are seeded with architectural names', () => {
    expect(layout).toContain("key: 'reception'")
    expect(layout).toContain("name: 'Reception & Intake'")
    expect(layout).toContain("key: 'executive'")
    expect(layout).toContain("name: 'Executive & Approval Office'")
    expect(layout).toContain("key: 'bullpen'")
    expect(layout).toContain("name: 'Operations & Research Bullpen'")
    expect(layout).toContain("key: 'comms'")
    expect(layout).toContain("name: 'Comms & Execution Office'")
    expect(layout).toContain("key: 'archive'")
    expect(layout).toContain("name: 'Shared Archive & Memory Wing'")
  })

  test('five pre-built desks with the exact role slots and tiers', () => {
    expect(layout).toContain("deskCode: 'DESK-01'")
    expect(layout).toContain("roleSlot: 'FRONT_DESK_TRIAGE'")
    expect(layout).toContain("roleTitle: 'Front Desk Triage'")
    expect(layout).toContain("deskCode: 'DESK-02'")
    expect(layout).toContain("roleTitle: 'Lead & Ops Researcher'")
    expect(layout).toContain("deskCode: 'DESK-03'")
    expect(layout).toContain("roleTitle: 'Content & Draft Specialist'")
    expect(layout).toContain("deskCode: 'DESK-04'")
    expect(layout).toContain("roleTitle: 'Execution & Dispatch'")
    expect(layout).toContain("autonomyTier: 'SUPERVISED'")
    expect(layout).toContain("deskCode: 'DESK-05'")
    expect(layout).toContain("roleTitle: 'Executive / Owner Desk'")
    expect(layout).toContain("autonomyTier: 'HUMAN_AUTHORITY'")
  })

  test('central operations hallway exists with its centre line', () => {
    expect(layout).toContain('OFFICE_HALLWAY')
    expect(layout).toContain('OFFICE_HALLWAY_CENTER_Y')
    expect(layout).toContain('Central Operations Hallway')
  })

  test('three shared archive knowledge stations', () => {
    expect(layout).toContain("'Company SOPs'")
    expect(layout).toContain("'Pricing & Product Docs'")
    expect(layout).toContain("'Brand Voice'")
  })

  test('task packets walk the hallway DESK-01 → 02 → 03 → 04 → 05 → 04', () => {
    expect(layout).toContain('OFFICE_PACKET_ROUTE')
    expect(layout).toContain("['DESK-01', 'DESK-02', 'DESK-03', 'DESK-04', 'DESK-05', 'DESK-04']")
    expect(layout).toContain('buildPacketPath')
  })

  test('desk clamping keeps desks inside rooms during Arrange Desks', () => {
    expect(layout).toContain('clampDeskToRoom')
    expect(layout).toContain('nextDeskCode')
  })
})

describe('no 3D — flat top-down blueprint only', () => {
  const blueprint = read('src/components/office/floor/floor-blueprint.tsx')
  const tile = read('src/components/office/floor/desk-tile.tsx')
  const page = read('src/components/office/office-page.tsx')

  test('floor components contain no perspective, rotateX or isometric transforms', () => {
    for (const [name, source] of [['floor-blueprint', blueprint], ['desk-tile', tile], ['office-page', page]] as const) {
      // Strip comments first: the files may mention the banned transforms in
      // documentation ("there is no 3D here"); only code may not use them.
      const code = source
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/^\s*\/\/.*$/gm, '')
      expect(code, name).not.toMatch(/perspective/i)
      expect(code, name).not.toMatch(/rotateX/i)
      expect(code, name).not.toMatch(/rotateY/i)
      expect(code, name).not.toMatch(/rotate3d/i)
      expect(code, name).not.toMatch(/preserve-3d/i)
      expect(code, name).not.toMatch(/isometric/i)
      void name
    }
  })

  test('the blueprint renders a top-down SVG plan with an HTML desk overlay', () => {
    expect(blueprint).toContain('viewBox=')
    expect(blueprint).toContain('blueprint-grid')
    expect(blueprint).toContain('CENTRAL OPERATIONS HALLWAY')
    expect(blueprint).toContain('animateMotion')
    expect(blueprint).toContain('DeskTile')
  })

  test('the migration builds the same five tables the services read', () => {
    const migration = read('supabase/migrations/0184_virtual_office_floor.sql')
    for (const table of [
      'virtual_office_departments',
      'virtual_office_rooms',
      'virtual_office_desks',
      'virtual_office_agents',
      'virtual_office_runs',
      'virtual_office_desk_events',
      'virtual_office_knowledge_stations',
      'virtual_office_state',
    ]) {
      expect(migration).toContain(`create table if not exists public.${table}`)
      expect(migration).toContain(`enable row level security`)
    }
    // Desks carry the pre-built architecture: role slots, tiers, seated ids.
    expect(migration).toContain("autonomy_tier text not null default 'AUTO' check (autonomy_tier in ('AUTO', 'SUPERVISED', 'EXECUTIVE'))")
    expect(migration).toContain("status text not null default 'OPEN_SEAT' check (status in ('OPEN_SEAT', 'IDLE', 'WORKING', 'WAITING_APPROVAL', 'ERROR'))")
    expect(migration).toContain('desk_code text not null check (desk_code')
  })

  test('db table registry includes the office tables', () => {
    const db = read('src/lib/db.ts')
    for (const table of [
      'virtual_office_departments',
      'virtual_office_rooms',
      'virtual_office_desks',
      'virtual_office_agents',
      'virtual_office_runs',
      'virtual_office_desk_events',
      'virtual_office_knowledge_stations',
      'virtual_office_state',
    ]) {
      expect(db).toContain(`${table}: '${table}'`)
    }
  })

  test('office api routes exist on disk and are registered for api tokens', () => {
    for (const route of [
      'src/app/api/v1/virtual-office/route.ts',
      'src/app/api/v1/virtual-office/desks/route.ts',
      'src/app/api/v1/virtual-office/desks/[deskId]/route.ts',
      'src/app/api/v1/virtual-office/agents/route.ts',
      'src/app/api/v1/virtual-office/agents/[agentId]/route.ts',
      'src/app/api/v1/virtual-office/runs/route.ts',
      'src/app/api/v1/virtual-office/approvals/[runId]/route.ts',
      'src/app/api/v1/virtual-office/controls/route.ts',
      'src/app/api/v1/virtual-office/activity/route.ts',
      'src/app/api/v1/virtual-office/departments/route.ts',
    ]) {
      expect(existsSync(join(ROOT, route))).toBe(true)
    }
    const scopes = read('src/lib/api-token-scopes.ts')
    expect(scopes).toContain("'office:read' | 'office:write'")
    expect(scopes).toContain("['/api/v1/virtual-office', 'office']")
  })

  test('snapshot payload carries the degraded-read issue for the UI banner', () => {
    const route = read('src/app/api/v1/virtual-office/route.ts')
    expect(route).toContain('agentDesksIssue')
    expect(route).toContain('loadOfficeSnapshot')
    const types = readTypes()
    expect(types).toContain("floorIssue: 'table_missing' | 'schema_outdated' | 'unknown' | null")
    expect(types).toContain('classifyFloorLoadError')
    expect(types).toContain("if (issue === 'table_missing')")
    expect(types).toContain('0184_virtual_office_floor.sql')
    expect(types).toContain("if (issue === 'schema_outdated')")
  })
})

describe('office workspace page — navigation, status bar and views', () => {
  const page = read('src/components/office/office-page.tsx')

  test('all seven workspace views are present', () => {
    for (const view of [
      "'floor'",
      "'dual'",
      "'studio'",
      "'triggers'",
      "'integrations'",
      "'employees'",
      "'activity'",
    ]) {
      expect(page).toContain(view)
    }
    expect(page).toContain('Office Floor')
    expect(page).toContain('Dual-View Engine')
    expect(page).toContain('Office Node Studio')
    expect(page).toContain('Triggers')
    expect(page).toContain('HTTP & Integrations')
    expect(page).toContain('AI Employees')
    expect(page).toContain('Office Activity')
  })

  test('top status bar shows the office counters and controls', () => {
    expect(page).toContain('Running now')
    expect(page).toContain('Waiting for approval')
    expect(page).toContain('Failed (24h)')
    expect(page).toContain('Runs (24h)')
    expect(page).toContain('AI agents working')
    expect(page).toContain('Max runs per workflow')
    expect(page).toContain('Pause office')
    expect(page).toContain('+ Hire Agent')
    expect(page).toContain('Manage departments')
    expect(page).toContain('Arrange Desks')
    expect(page).toContain('+ Add Desk')
    expect(page).toContain('All departments')
  })

  test('the page is wired into the app shell and sidebar', () => {
    const shell = read('src/components/layout/app-shell.tsx')
    expect(shell).toContain("import('@/components/office/office-page')")
    expect(shell).toContain("case 'office': return <OfficePage />")
    const sidebar = read('src/components/layout/sidebar.tsx')
    expect(sidebar).toContain("{ page: 'office', label: 'Virtual Office', icon: Building2 }")
    // Office sits in the Workspace group between Dashboard and Projects.
    expect(sidebar.indexOf("page: 'dashboard'")).toBeLessThan(sidebar.indexOf("page: 'office'"))
    expect(sidebar.indexOf("page: 'office'")).toBeLessThan(sidebar.indexOf("page: 'project'"))
    const types = read('src/lib/types.ts')
    // The union grew (product docs, marketplace pages) between these two;
    // the contract is that both pages still exist.
    expect(types).toMatch(/'dashboard'/)
    expect(types).toMatch(/'office'/)
  })

  test('node studio maps every pipeline step to a desk role', () => {
    const studio = read('src/components/office/office-node-studio.tsx')
    expect(studio).toContain('OFFICE_PIPELINE')
    expect(studio).toContain('OPEN_SEAT')
    expect(studio).toContain('Guardrail:')
    expect(studio).toContain('assign an AI Employee to this desk before runs can pass')
    const types = readTypes()
    expect(types).toContain("stage: 'triage'")
    expect(types).toContain("stage: 'approval'")
    expect(types).toContain("stage: 'dispatch'")
  })

  test('executive desk renders approval cards with the three decisions', () => {
    const tile = read('src/components/office/floor/desk-tile.tsx')
    expect(tile).toContain('Approve')
    expect(tile).toContain('Edit &amp; approve')
    expect(tile).toContain('Reject')
    expect(tile).toContain('edit_approve')
  })
})

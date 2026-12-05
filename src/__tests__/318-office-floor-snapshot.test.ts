import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { NextRequest } from 'next/server'
import { supabaseAdmin } from '@/lib/db'
import { createFakeDb, startSessionAuth, type Row, type Tables } from './session-route-fixture'
import * as SNAPSHOT_ROUTE from '@/app/api/v1/virtual-office/route'

// The office floor must be PRE-BUILT: the first snapshot load seeds five
// rooms, five desks and three Shared Archive stations before any AI Employee
// exists, and the read degrades gracefully when the office tables are missing
// or the database schema is behind the deployment.

const original = {
  from: (supabaseAdmin as any).from,
  rpc: (supabaseAdmin as any).rpc,
}
const tables: Tables = {}
const auth = { current: null as Awaited<ReturnType<typeof startSessionAuth>> | null }

// Per-test failure injection: return an error for a table/operation pair.
let failure: ((table: string, op: string) => { code?: string; message: string } | null) | null = null

beforeAll(async () => {
  auth.current = await startSessionAuth()
  const fake = createFakeDb(tables, {
    failure: (table, op) => failure?.(table, op) ?? null,
  })
  ;(supabaseAdmin as any).rpc = fake.rpc
  ;(supabaseAdmin as any).from = fake.from
})
afterAll(() => {
  auth.current?.stop()
  ;(supabaseAdmin as any).from = original.from
  ;(supabaseAdmin as any).rpc = original.rpc
})

let counter = 0
async function signIn(role: 'owner' | 'admin' | 'member' = 'owner', orgId = 'org-a') {
  const userId = `office-user-${++counter}`
  tables.profiles.push({ id: userId, org_id: orgId, email: `${userId}@example.com` })
  tables.organization_members.push({
    id: `member-${counter}`,
    org_id: orgId,
    user_id: userId,
    email: `${userId}@example.com`,
    role,
    status: 'active',
  })
  return auth.current!.mint(userId)
}

beforeEach(() => {
  for (const key of Object.keys(tables)) delete tables[key]
  Object.assign(tables, { profiles: [], organization_members: [] })
  failure = null
})

function getSnapshot(token: string) {
  const req = new NextRequest('http://localhost/api/v1/virtual-office', {
    headers: { authorization: `Bearer ${token}` },
  })
  return SNAPSHOT_ROUTE.GET(req, { params: Promise.resolve({}) } as never) as Promise<Response>
}

describe('virtual office snapshot — the pre-built floor', () => {
  test('first load seeds 4 departments, 5 rooms, 5 desks and 3 archive stations', async () => {
    const token = await signIn()
    const response = await getSnapshot(token)
    expect(response.status).toBe(200)
    const body = await response.json()
    expect(body.success).toBe(true)

    const data = body.data
    expect(data.departments).toHaveLength(4)
    expect(data.departments.map((d: Row) => d.key).sort()).toEqual(['comms', 'executive', 'operations', 'reception'])

    expect(data.rooms).toHaveLength(5)
    const roomKeys = data.rooms.map((r: Row) => r.key).sort()
    expect(roomKeys).toEqual(['archive', 'bullpen', 'comms', 'executive', 'reception'])
    // Reception sits top-left, archive spans the bottom banner, hallway is present.
    const reception = data.rooms.find((r: Row) => r.key === 'reception')
    expect(reception.bounds.x).toBe(20)
    expect(reception.bounds.y).toBe(20)
    const archive = data.rooms.find((r: Row) => r.key === 'archive')
    expect(archive.bounds.y).toBe(700)
    expect(archive.bounds.width).toBe(1140)
    expect(data.hallway.width).toBe(1140)

    expect(data.desks).toHaveLength(5)
    const byCode = new Map<string, Row>(data.desks.map((d: Row) => [d.deskCode, d]))
    expect(byCode.get('DESK-01')!.roleTitle).toBe('Front Desk Triage')
    expect(byCode.get('DESK-01')!.autonomyTier).toBe('AUTO')
    expect(byCode.get('DESK-02')!.roleTitle).toBe('Lead & Ops Researcher')
    expect(byCode.get('DESK-03')!.roleTitle).toBe('Content & Draft Specialist')
    expect(byCode.get('DESK-04')!.roleTitle).toBe('Execution & Dispatch')
    expect(byCode.get('DESK-04')!.autonomyTier).toBe('SUPERVISED')
    expect(byCode.get('DESK-05')!.roleTitle).toBe('Executive / Owner Desk')
    expect(byCode.get('DESK-05')!.autonomyTier).toBe('HUMAN_AUTHORITY')

    // Desks exist BEFORE any agent: all AI seats open, the executive desk
    // pre-seated with the workspace owner.
    for (const desk of data.desks as Row[]) {
      expect(desk.assignedAgentId).toBeNull()
    }
    expect(byCode.get('DESK-01')!.status).toBe('OPEN_SEAT')
    expect(byCode.get('DESK-05')!.status).toBe('IDLE')
    expect(byCode.get('DESK-05')!.assignedHumanId).toBeString()

    expect(data.knowledgeStations).toHaveLength(3)
    expect(data.knowledgeStations.map((s: Row) => s.key).sort()).toEqual(['brand_voice', 'pricing', 'sop'])
    expect(data.controls).toEqual({ paused: false, maxRunsPerWorkflow: 50, pausedReason: null, pausedByBreaker: false })
    expect(data.floorIssue).toBeNull()
    expect(data.agentDesksIssue).toBeNull()
  })

  test('reload is idempotent — no duplicate rooms or desks', async () => {
    const token = await signIn()
    await getSnapshot(token)
    const response = await getSnapshot(token)
    const body = await response.json()
    expect(body.data.rooms).toHaveLength(5)
    expect(body.data.desks).toHaveLength(5)
    expect(tables.virtual_office_rooms.filter(row => row.key === 'reception')).toHaveLength(1)
    expect(tables.virtual_office_desks.filter(row => row.desk_code === 'DESK-05')).toHaveLength(1)
  })

  test('guardrail warnings list open pipeline desks with their roles', async () => {
    const token = await signIn()
    const response = await getSnapshot(token)
    const body = await response.json()
    const warnings = body.data.guardrailWarnings
    expect(warnings).toHaveLength(4)
    const codes = warnings.map((w: Row) => w.deskCode).sort()
    expect(codes).toEqual(['DESK-01', 'DESK-02', 'DESK-03', 'DESK-04'])
    expect(warnings[0].message).toContain('open seat')
    expect(warnings[0].message).toContain('Assign an AI Employee')
  })
})

describe('virtual office snapshot — degraded reads', () => {
  test('missing office tables report table_missing with the fix in the message', async () => {
    const token = await signIn('owner', 'org-missing')
    failure = table => (table.startsWith('virtual_office_') ? { code: 'PGRST205', message: "Could not find the table 'public.virtual_office_departments' in the schema cache" } : null)
    const response = await getSnapshot(token)
    expect(response.status).toBe(200)
    const body = await response.json()
    expect(body.data.floorIssue).toBe('table_missing')
    expect(body.data.agentDesksIssue).toBe('table_missing')
    expect(body.data.rooms).toHaveLength(0)
    expect(body.data.desks).toHaveLength(0)
    // The banner copy the UI shows must name the migration file.
    const { floorIssueMessage } = await import('@/lib/office-types')
    const message = floorIssueMessage('table_missing')
    expect(message).toContain('0184_virtual_office_floor.sql')
    expect(message).toContain('migrations')
  })

  test('schema_outdated retries desks with base columns and still returns the floor', async () => {
    const token = await signIn('owner', 'org-behind')
    // The full desks projection fails with 42703 once (the DB predates the
    // assigned_human_id column), then the base retry succeeds.
    let desksFullReads = 0
    failure = (table, op) => {
      if (table === 'virtual_office_desks' && op === 'select') {
        desksFullReads += 1
        if (desksFullReads === 1) return { code: '42703', message: 'column virtual_office_desks.assigned_human_id does not exist' }
      }
      return null
    }
    const response = await getSnapshot(token)
    expect(response.status).toBe(200)
    const body = await response.json()
    // The seed inserted desks fine (insert op); the read retried on base columns.
    expect(body.data.floorIssue === 'schema_outdated' || body.data.floorIssue === null).toBe(true)
    expect(body.data.desks.length).toBeGreaterThan(0)
  })

  test('classification helper maps Postgres codes to issue kinds', async () => {
    const { classifyFloorLoadError } = await import('@/lib/office-types')
    expect(classifyFloorLoadError({ code: '42P01' })).toBe('table_missing')
    expect(classifyFloorLoadError({ code: 'PGRST205' })).toBe('table_missing')
    expect(classifyFloorLoadError({ message: 'Could not find the table. Did you move it?' })).toBe('table_missing')
    expect(classifyFloorLoadError({ code: '42703' })).toBe('schema_outdated')
    expect(classifyFloorLoadError({ code: 'PGRST204' })).toBe('schema_outdated')
    expect(classifyFloorLoadError({ message: 'column desks.parent_run_id does not exist' })).toBe('schema_outdated')
    expect(classifyFloorLoadError({ code: 'PGRST301', message: 'network' })).toBe('unknown')
  })
})

import { describe, expect, test } from 'bun:test'
import {
  CELL_H, CELL_W, FLOOR_MARGIN, WALL_HEIGHT, agentDeskState, cellOrigin, computeRooms, floorRows, floorSize,
  humanDeskState, initials, shorten, summarizeRuns,
} from '@/lib/office-floor-plan'

const dept = (id: string, color = '#22c55e', status = 'active') => ({ id, name: id.toUpperCase(), color, status })

describe('office floor plan layout', () => {
  test('cells sit below the wall and inside the margin', () => {
    expect(cellOrigin(0, 0)).toEqual({ x: FLOOR_MARGIN, y: WALL_HEIGHT + FLOOR_MARGIN })
    expect(cellOrigin(2, 3)).toEqual({ x: FLOOR_MARGIN + 2 * CELL_W, y: WALL_HEIGHT + FLOOR_MARGIN + 3 * CELL_H })
  })

  test('the floor always shows a few empty rows and never exceeds the grid', () => {
    expect(floorRows([])).toBe(4)
    expect(floorRows([{ id: 'a', positionX: 0, positionY: 0 }])).toBe(4)
    expect(floorRows([{ id: 'a', positionX: 0, positionY: 7 }])).toBe(9)
    expect(floorRows([{ id: 'a', positionX: 0, positionY: 99 }])).toBe(100)
    expect(floorSize(4).width).toBe(FLOOR_MARGIN * 2 + 12 * CELL_W)
  })

  test('a room is the bounding box of its department desks', () => {
    const rooms = computeRooms([
      { id: '1', positionX: 1, positionY: 1, departmentId: 'hr' },
      { id: '2', positionX: 3, positionY: 2, departmentId: 'hr' },
      { id: '3', positionX: 8, positionY: 0, departmentId: null },
    ], [dept('hr')])
    expect(rooms).toHaveLength(1)
    expect(rooms[0]).toMatchObject({ departmentId: 'hr', deskCount: 2, width: 3 * CELL_W - 10, height: 2 * CELL_H - 10 })
  })

  test('archived or unknown departments never draw a room, and bad colours fall back', () => {
    const desks = [{ id: '1', positionX: 0, positionY: 0, departmentId: 'old' }, { id: '2', positionX: 1, positionY: 0, departmentId: 'ghost' }, { id: '3', positionX: 2, positionY: 0, departmentId: 'bad' }]
    const rooms = computeRooms(desks, [dept('old', '#22c55e', 'archived'), dept('bad', 'red; x')])
    expect(rooms.map(room => room.departmentId)).toEqual(['bad'])
    expect(rooms[0].color).toBe('#8b5cf6')
  })

  test('larger rooms draw first so small rooms stay on top', () => {
    const rooms = computeRooms([
      { id: '1', positionX: 0, positionY: 0, departmentId: 'big' }, { id: '2', positionX: 5, positionY: 4, departmentId: 'big' },
      { id: '3', positionX: 2, positionY: 2, departmentId: 'small' },
    ], [dept('big'), dept('small')])
    expect(rooms.map(room => room.departmentId)).toEqual(['big', 'small'])
  })
})

describe('desk states, labels and live numbers', () => {
  test('states follow presence and agent status', () => {
    expect(humanDeskState('online')).toBe('online')
    expect(humanDeskState('busy')).toBe('busy')
    expect(humanDeskState('offline')).toBe('idle')
    expect(agentDeskState('active')).toBe('working')
    expect(agentDeskState('failed')).toBe('failed')
    expect(agentDeskState('completed')).toBe('done')
    expect(agentDeskState('anything-else')).toBe('idle')
  })

  test('initials and shortening are safe for odd names', () => {
    expect(initials('monkfatai@gmail.com')).toBe('MG')
    expect(initials('Ada Lovelace Byron')).toBe('AL')
    expect(initials('   ')).toBe('?')
    expect(shorten('A very long member name', 10)).toBe('A very lo…')
    expect(shorten('Short', 10)).toBe('Short')
  })

  test('flow numbers count what is happening now and in the last 24 hours', () => {
    const now = new Date('2026-11-28T12:00:00Z')
    const runs = [
      { status: 'running', created_at: '2026-11-28T11:59:00Z' },
      { status: 'queued', created_at: '2026-11-28T11:58:00Z' },
      { status: 'waiting_approval', created_at: '2026-11-27T01:00:00Z' },
      { status: 'failed', created_at: '2026-11-28T08:00:00Z', finished_at: '2026-11-28T08:01:00Z' },
      { status: 'outcome_unknown', created_at: '2026-11-28T09:00:00Z' },
      { status: 'failed', created_at: '2026-11-25T08:00:00Z', finished_at: '2026-11-25T08:01:00Z' },
      { status: 'completed', created_at: '2026-11-28T10:00:00Z', finished_at: '2026-11-28T10:02:00Z' },
    ]
    expect(summarizeRuns(runs, now)).toEqual({ running: 2, waitingApproval: 1, failedToday: 2, runsToday: 5 })
  })
})

describe('floor width', () => {
  test('crops to the used columns but keeps a sensible minimum', async () => {
    const { floorColumns } = await import('@/lib/office-floor-plan')
    expect(floorColumns([])).toBe(8)
    expect(floorColumns([{ id: 'a', positionX: 3, positionY: 0 }])).toBe(8)
    expect(floorColumns([{ id: 'a', positionX: 9, positionY: 0 }])).toBe(11)
    expect(floorColumns([{ id: 'a', positionX: 11, positionY: 0 }])).toBe(12)
  })
})

describe('live activity on the floor', () => {
  const workflows = [{ id: 'w1', name: 'Onboarding', definition: { nodes: [
    { id: 'n1', type: 'webhook_trigger', label: 'Hook', config: {} },
    { id: 'n2', type: 'assignment', label: 'Review contract', config: { assignedToUserId: 'u2' } },
    { id: 'n3', type: 'approval', label: 'Sign off', config: {} },
    { id: 'n4', type: 'http_request', label: 'Call CRM', config: {} },
    { id: 'n5', type: 'transform', label: 'Shape', config: {} },
  ] } }]
  const desks = [{ id: 'd1', userId: 'u1' }, { id: 'd2', userId: 'u2' }]

  test('a person step lands on that person desk and outside steps land at stations', async () => {
    const { liveActivity } = await import('@/lib/office-floor-plan')
    const result = liveActivity([
      { id: 'r1', workflow_id: 'w1', status: 'running', current_node_id: 'n2' },
      { id: 'r2', workflow_id: 'w1', status: 'waiting_approval', current_node_id: 'n3' },
      { id: 'r3', workflow_id: 'w1', status: 'running', current_node_id: 'n4' },
      { id: 'r4', workflow_id: 'w1', status: 'queued', current_node_id: 'n1' },
    ], workflows, desks)
    expect(result.byDesk.get('d2')).toEqual([{ runId: 'r1', workflow: 'Onboarding', step: 'Review contract' }])
    expect(result.byDesk.has('d1')).toBe(false)
    expect(result.byStation).toEqual({ triggers: 1, approvals: 1, integrations: 1, studio: 0 })
  })

  test('finished runs, unknown steps and unseated assignees are ignored', async () => {
    const { liveActivity } = await import('@/lib/office-floor-plan')
    const result = liveActivity([
      { id: 'r1', workflow_id: 'w1', status: 'completed', current_node_id: 'n2' },
      { id: 'r2', workflow_id: 'w1', status: 'running', current_node_id: 'gone' },
      { id: 'r3', workflow_id: 'missing', status: 'running', current_node_id: 'n2' },
      { id: 'r4', workflow_id: 'w1', status: 'running', current_node_id: 'n5' },
      { id: 'r5', workflow_id: 'w1', status: 'running', current_node_id: null },
    ], workflows, [{ id: 'd1', userId: 'u1' }])
    expect(result.byDesk.size).toBe(0)
    expect(result.byStation).toEqual({ triggers: 0, approvals: 0, integrations: 0, studio: 0 })
  })
})

describe('floor wiring', () => {
  test('the page feeds live runs and workflows into the floor', async () => {
    const { readFileSync } = await import('node:fs')
    const page = readFileSync('src/components/virtual-office/virtual-office-page.tsx', 'utf8')
    const floor = readFileSync('src/components/virtual-office/office-floor-plan.tsx', 'utf8')
    expect(page).toContain('liveActivity(liveRuns, officeWorkflows, desks)')
    expect(page).toContain('activity={floorActivity}')
    expect(floor).toContain('activity?.byDesk.get(desk.id)')
    expect(floor).toContain('activity.byStation')
  })
})

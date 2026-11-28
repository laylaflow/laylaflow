/**
 * The 3D headquarters floor — real rooms and real desk tasks.
 *
 * The office view claimed to be a headquarters but drew departments as
 * floating pills at fixed slots, unanchored to anything, and desks that
 * only counted tasks instead of naming them. The floor now shares one
 * room rule with the top-down plan (a room is the bounding box of its
 * department's desks, in the scene's own pixel space), every nameplate
 * speaks the desk's live task from real run data, and an agent that is
 * fanning work out to specialists says so loudly.
 */
import { describe, it, expect } from 'bun:test'
import { readFileSync } from 'node:fs'
import { agentDeskTask, computeRooms, deskTaskSummary, formatTokens, roomBoxes, type PlanDepartment } from '@/lib/office-floor-plan'

const dept = (id: string, color: string, status?: string): PlanDepartment => ({ id, name: `Dept ${id}`, color, status })

describe('rooms in a scene\'s own pixel space', () => {
  const desks = [
    { id: 'a', positionX: 0, positionY: 0, departmentId: 'm' },
    { id: 'b', positionX: 1, positionY: 0, departmentId: 'm' },
    { id: 'c', positionX: 0, positionY: 1, departmentId: 'm' },
    { id: 'd', positionX: 3, positionY: 2, departmentId: 's' },
  ]

  it('boxes wrap exactly the desks of their department, inflated by the pad', () => {
    const rooms = roomBoxes(desks, [dept('m', '#22c55e'), dept('s', '#f59e0b')], { cellWidth: 190, cellHeight: 175, originX: 70, originY: 250 }, 16)
    const marketing = rooms.find(room => room.departmentId === 'm')!
    // Two columns × two rows of desk cells, minus the pad on each side.
    expect(marketing.x).toBe(70 + 16)
    expect(marketing.y).toBe(250 + 16)
    expect(marketing.width).toBe(2 * 190 - 32)
    expect(marketing.height).toBe(2 * 175 - 32)
    expect(marketing.deskCount).toBe(3)
  })

  it('the top-down plan keeps its exact old geometry through the shared rule', () => {
    const rooms = computeRooms([{ id: 'a', positionX: 0, positionY: 0, departmentId: 'm' }], [dept('m', '#22c55e')])
    expect(rooms[0].x).toBe(24 + 5)
    expect(rooms[0].y).toBe(104 + 24 + 5)
    expect(rooms[0].width).toBe(112 - 10)
    expect(rooms[0].height).toBe(118 - 10)
  })

  it('archived departments and unassigned desks get no room; colors survive validation', () => {
    const rooms = roomBoxes([
      { id: 'a', positionX: 0, positionY: 0, departmentId: 'old' },
      { id: 'b', positionX: 2, positionY: 0, departmentId: null },
      { id: 'c', positionX: 1, positionY: 1, departmentId: 'bad' },
    ], [dept('old', '#22c55e', 'archived'), dept('bad', 'not-a-color')])
    expect(rooms).toHaveLength(1)
    expect(rooms[0].color).toBe('#8b5cf6')
  })

  it('larger rooms come first so smaller ones draw on top', () => {
    const rooms = roomBoxes(desks, [dept('m', '#22c55e'), dept('s', '#f59e0b')])
    expect(rooms[0].departmentId).toBe('m')
  })
})

describe('the live line under a desk nameplate', () => {
  it('a human desk shows the step it is on, and +N when more is queued', () => {
    expect(deskTaskSummary([])).toBeNull()
    expect(deskTaskSummary([{ runId: 'r1', workflow: 'Content engine', step: 'Approve post draft' }])).toBe('Approve post draft')
    expect(deskTaskSummary([
      { runId: 'r1', workflow: 'w', step: 'Review' },
      { runId: 'r2', workflow: 'w', step: 'Sign' },
    ])).toBe('Review +1')
  })

  it('long steps truncate so the plate never breaks the desk', () => {
    expect(deskTaskSummary([{ runId: 'r1', workflow: 'w', step: 'Review the quarterly marketing performance report' }])!.length).toBeLessThanOrEqual(20)
  })

  it('an agent desk speaks delegation while fanning out, its real spend while working alone', () => {
    expect(agentDeskTask('active', 3, 12, 3400)).toBe('Delegating · 3 specialists')
    expect(agentDeskTask('active', 0, 12, 3400)).toBe('Working · 12 calls · 3.4k tok')
    expect(agentDeskTask('failed', 0, 4, 900)).toBe('Needs attention · 4 calls')
    expect(agentDeskTask('completed', 2, 8, 1200000)).toBe('Completed · 1.2M tok')
    expect(agentDeskTask('idle', 0, 0, 0)).toBe('Idle')
  })

  it('token counts stay compact', () => {
    expect(formatTokens(940)).toBe('940')
    expect(formatTokens(1200)).toBe('1.2k')
    expect(formatTokens(1200000)).toBe('1.2M')
    expect(formatTokens(-5)).toBe('0')
  })
})

describe('the 3D scene wires the shared floor rules', () => {
  const scene = readFileSync('src/components/virtual-office/virtual-office-3d.tsx', 'utf8')
  const css = readFileSync('src/components/virtual-office/virtual-office-3d.css', 'utf8')

  it('rooms are computed with the scene\'s own desk metrics and rendered under the desks', () => {
    expect(scene).toContain('roomBoxes(placed, departments')
    expect(scene).toContain('cellWidth: 190, cellHeight: 175, originX: 70, originY: 250')
    expect(scene).toContain('data-testid="office-3d-room"')
    expect(scene).toContain('vo3d-rooms')
  })

  it('the floating department labels are gone — replaced by real rooms', () => {
    expect(scene).not.toContain('vo3d-department-labels')
    expect(css).not.toContain('.vo3d-department{')
  })

  it('nameplates read the shared task lines, never invented strings', () => {
    expect(scene).toContain('deskTaskSummary(tasks) ?? state.label')
    expect(scene).toContain('agentDeskTask(desk.status')
  })

  it('delegation is loud on the desk that fans work out', () => {
    expect(scene).toContain("'is-delegating'")
    expect(scene).toContain('vo3d-delegation-ring')
    expect(css).toContain('@keyframes vo3d-delegate')
    expect(css).toContain('.vo3d-working-pulse,.vo3d-delegation-ring{animation:none!important}')
  })

  it('the scene contract with the page stays intact', () => {
    expect(scene).toContain('export interface Office3DHumanDesk')
    expect(scene).toContain('export interface Office3DAgentDesk')
    expect(scene).toContain('data-testid="virtual-office-3d"')
    expect(scene).toContain('aria-pressed={selectedDeskId === desk.id}')
    expect(scene).toContain('role="region"')
  })
})

// ===== Virtual Office — the pre-built 2D Architectural Blueprint =====
//
// Single source of truth for the office floor: canvas size, the central
// operations hallway, the five rooms, the five pre-built desk slots and the
// three Shared Archive knowledge stations. The server seeds these into the
// database on an office's first load, so the floor is fully furnished before
// any AI Employee is hired; the client renders straight from the snapshot.
//
// This module is intentionally dependency-free (no Supabase, no node APIs)
// so both server and client can import it.

import type {
  OfficeAutonomyTier,
  OfficeDesk,
  OfficeBounds,
  OfficeDoorway,
} from '@/lib/office-types'

// ─── Canvas ──────────────────────────────────────────────

/** The whole blueprint canvas, in blueprint px (top-down, flat, no tilt). */
export const OFFICE_CANVAS: Readonly<OfficeBounds> = Object.freeze({ x: 0, y: 0, width: 1180, height: 860 })

/** The Central Operations Hallway every doorway opens into. */
export const OFFICE_HALLWAY: Readonly<OfficeBounds> = Object.freeze({ x: 20, y: 340, width: 1140, height: 90 })

/** Centre line of the hallway — task packets travel along this y. */
export const OFFICE_HALLWAY_CENTER_Y = OFFICE_HALLWAY.y + Math.round(OFFICE_HALLWAY.height / 2)

/** Desk tile size in blueprint px. Tall enough that the open-seat body
 *  (helper line + Assign Agent button) and the footer stack with zero text
 *  collision — the open-seat column never squeezes against the footer. */
export const DESK_TILE_WIDTH = 150
export const DESK_TILE_HEIGHT = 124

/** Knowledge station tile size in blueprint px. */
export const STATION_TILE_WIDTH = 190
export const STATION_TILE_HEIGHT = 56

// ─── Departments (seeded) ────────────────────────────────

export interface OfficeDepartmentSeed {
  key: string
  name: string
  color: string
  position: number
}

export const OFFICE_DEPARTMENT_SEEDS: readonly OfficeDepartmentSeed[] = Object.freeze([
  { key: 'reception', name: 'Reception & Intake', color: '#0f766e', position: 1 },
  { key: 'operations', name: 'Operations & Research', color: '#7c3aed', position: 2 },
  { key: 'comms', name: 'Comms & Execution', color: '#b45309', position: 3 },
  { key: 'executive', name: 'Executive & Approval', color: '#1e293b', position: 4 },
])

// ─── Rooms (seeded — the five architectural rooms) ───────

export interface OfficeRoomSeed {
  key: string
  name: string
  departmentKey: string
  bounds: OfficeBounds
  doorways: OfficeDoorway[]
  position: number
}

export const OFFICE_ROOM_SEEDS: readonly OfficeRoomSeed[] = Object.freeze([
  {
    key: 'reception',
    name: 'Reception & Intake',
    departmentKey: 'reception',
    bounds: { x: 20, y: 20, width: 560, height: 300 },
    // Opens south into the Central Operations Hallway.
    doorways: [{ side: 'bottom', offset: 230, width: 96 }],
    position: 1,
  },
  {
    key: 'executive',
    name: 'Executive & Approval Office',
    departmentKey: 'executive',
    bounds: { x: 600, y: 20, width: 560, height: 300 },
    doorways: [{ side: 'bottom', offset: 250, width: 96 }],
    position: 2,
  },
  {
    key: 'bullpen',
    name: 'Operations & Research Bullpen',
    departmentKey: 'operations',
    bounds: { x: 20, y: 450, width: 680, height: 230 },
    // Opens north into the hallway; also a doorway south into the archive wing.
    doorways: [
      { side: 'top', offset: 250, width: 96 },
      { side: 'bottom', offset: 300, width: 90 },
    ],
    position: 3,
  },
  {
    key: 'comms',
    name: 'Comms & Execution Office',
    departmentKey: 'comms',
    bounds: { x: 720, y: 450, width: 440, height: 230 },
    doorways: [
      { side: 'top', offset: 180, width: 96 },
      { side: 'bottom', offset: 230, width: 90 },
    ],
    position: 3,
  },
  {
    key: 'archive',
    name: 'Shared Archive & Memory Wing',
    departmentKey: 'operations',
    bounds: { x: 20, y: 700, width: 1140, height: 140 },
    doorways: [{ side: 'top', offset: 520, width: 110 }],
    position: 5,
  },
])

// ─── Pre-built desks (seeded — the floor is furnished from day one) ──

export interface OfficeDeskSeed {
  deskCode: string
  roleSlot: OfficeDesk['roleSlot']
  roleTitle: string
  departmentKey: string
  roomKey: string
  posX: number
  posY: number
  autonomyTier: OfficeAutonomyTier
  /** Short description shown on the desk nameplate. */
  blurb: string
}

export const OFFICE_DESK_SEEDS: readonly OfficeDeskSeed[] = Object.freeze([
  {
    deskCode: 'DESK-01',
    roleSlot: 'FRONT_DESK_TRIAGE',
    roleTitle: 'Front Desk Triage',
    departmentKey: 'reception',
    roomKey: 'reception',
    posX: 70,
    posY: 84,
    autonomyTier: 'AUTO',
    blurb: 'Monitors webhooks and emails, filters spam, classifies intent & urgency.',
  },
  {
    deskCode: 'DESK-02',
    roleSlot: 'RESEARCH_OPS',
    roleTitle: 'Lead & Ops Researcher',
    departmentKey: 'operations',
    roomKey: 'bullpen',
    posX: 70,
    posY: 500,
    autonomyTier: 'AUTO',
    blurb: 'Enriches sender and CRM context; queries the Shared Archive.',
  },
  {
    deskCode: 'DESK-03',
    roleSlot: 'CONTENT_DRAFT',
    roleTitle: 'Content & Draft Specialist',
    departmentKey: 'operations',
    roomKey: 'bullpen',
    posX: 330,
    posY: 500,
    autonomyTier: 'AUTO',
    blurb: 'Writes tailored replies and quotes from SOPs. Draft only — never sends.',
  },
  {
    deskCode: 'DESK-04',
    roleSlot: 'EXECUTION_DISPATCH',
    roleTitle: 'Execution & Dispatch',
    departmentKey: 'comms',
    roomKey: 'comms',
    posX: 800,
    posY: 500,
    autonomyTier: 'SUPERVISED',
    blurb: 'Dispatches approved emails, CRM writes and billing updates. Guardrail: executive sign-off.',
  },
  {
    deskCode: 'DESK-05',
    roleSlot: 'EXECUTIVE_APPROVAL',
    roleTitle: 'Executive / Owner Desk',
    departmentKey: 'executive',
    roomKey: 'executive',
    posX: 760,
    posY: 84,
    autonomyTier: 'HUMAN_AUTHORITY',
    blurb: 'Human authority. Every supervised dispatch pauses here for Approve / Edit & Approve / Reject.',
  },
])

// ─── Shared Archive knowledge stations (seeded) ──────────

export interface OfficeKnowledgeStationSeed {
  key: string
  name: string
  posX: number
  posY: number
}

export const OFFICE_KNOWLEDGE_STATION_SEEDS: readonly OfficeKnowledgeStationSeed[] = Object.freeze([
  { key: 'sop', name: 'Company SOPs', posX: 90, posY: 730 },
  { key: 'pricing', name: 'Pricing & Product Docs', posX: 430, posY: 730 },
  { key: 'brand_voice', name: 'Brand Voice', posX: 830, posY: 730 },
])

// ─── Blueprint geometry helpers ──────────────────────────

export function deskTileCenter(desk: { posX: number; posY: number }): { cx: number; cy: number } {
  return { cx: desk.posX + Math.round(DESK_TILE_WIDTH / 2), cy: desk.posY + Math.round(DESK_TILE_HEIGHT / 2) }
}

/**
 * Clamp a desk tile inside a room's bounds (with a small wall padding).
 * Used by Arrange Desks so a desk can never be dropped through a wall.
 */
export function clampDeskToRoom(posX: number, posY: number, room: OfficeBounds): { posX: number; posY: number } {
  const pad = 8
  const maxX = room.x + room.width - DESK_TILE_WIDTH - pad
  const maxY = room.y + room.height - DESK_TILE_HEIGHT - pad
  return {
    posX: Math.min(Math.max(posX, room.x + pad), Math.max(maxX, room.x + pad)),
    posY: Math.min(Math.max(posY, room.y + pad), Math.max(maxY, room.y + pad)),
  }
}

/** Which room contains a blueprint point? (The archive spans the bottom banner.) */
export function roomAtPoint(rooms: Array<{ id: string; bounds: OfficeBounds }>, x: number, y: number): string | null {
  for (const room of rooms) {
    const { x: rx, y: ry, width, height } = room.bounds
    if (x >= rx && x < rx + width && y >= ry && y < ry + height) return room.id
  }
  return null
}

/**
 * The task-packet route along the Central Operations Hallway for one run:
 * DESK-01 → DESK-02 → DESK-03 → DESK-04 (approval spur up to DESK-05 and
 * back) → done. Returns a flat SVG polyline path (L commands only).
 */
export function buildPacketPath(
  desksByCode: Map<string, { posX: number; posY: number }>,
  stageDeskCodes: readonly string[],
): string {
  const codes = stageDeskCodes.filter(code => desksByCode.has(code))
  if (!codes.length) return ''
  const first = deskTileCenter(desksByCode.get(codes[0])!)
  const parts: string[] = [`M ${first.cx} ${first.cy}`]
  // Enter the hallway centre line first, then hop desk to desk.
  parts.push(`L ${first.cx} ${OFFICE_HALLWAY_CENTER_Y}`)
  for (let i = 1; i < codes.length; i++) {
    const from = deskTileCenter(desksByCode.get(codes[i - 1])!)
    const to = deskTileCenter(desksByCode.get(codes[i])!)
    parts.push(`L ${from.cx} ${OFFICE_HALLWAY_CENTER_Y}`)
    parts.push(`L ${to.cx} ${OFFICE_HALLWAY_CENTER_Y}`)
    parts.push(`L ${to.cx} ${to.cy}`)
  }
  return parts.join(' ')
}

/** Desk codes visited by a full run (used for the packet animation). */
export const OFFICE_PACKET_ROUTE: readonly string[] = ['DESK-01', 'DESK-02', 'DESK-03', 'DESK-04', 'DESK-05', 'DESK-04']

/** Most desks one office can have, the five pre-built ones included. Keeps the floor usable and the lists small. */
export const MAX_DESKS_PER_OFFICE = 25

/** The next free desk code (DESK-06, DESK-07, …) when adding extra desks. */
export function nextDeskCode(existingCodes: readonly string[]): string {
  const numbers = existingCodes
    .map(code => /^DESK-(\d{2,4})$/.exec(code)?.[1])
    .filter((n): n is string => Boolean(n))
    .map(Number)
  const next = (numbers.length ? Math.max(...numbers) : 0) + 1
  return `DESK-${String(next).padStart(2, '0')}`
}

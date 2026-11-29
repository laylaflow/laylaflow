'use client'

// ===== Virtual Office — the 2D Architectural Blueprint floor =====
//
// A crisp, flat, top-down blueprint: double-line architectural walls, labeled
// rooms, doorways opening into the Central Operations Hallway, the three
// Shared Archive knowledge stations, live task packets walking the hallway,
// and the desk tiles (HTML overlay for crisp text and easy interaction).
//
// There is deliberately no 3D here: no perspective, no rotateX, no isometric
// tilt — only a top-down architectural plan.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { cn } from '@/lib/utils'
import type { ApprovalDecision, AIEmployee, OfficeBounds, OfficeDesk, OfficeDeskEvent, OfficeDepartment, OfficeKnowledgeStation, OfficeRoom, OfficeRun, RunStepTrace } from '@/lib/office-types'
import {
  DESK_TILE_HEIGHT,
  DESK_TILE_WIDTH,
  clampDeskToRoom,
  roomAtPoint,
} from '@/services/virtual-office/floor-layout'
import { DeskTile } from './desk-tile'

interface FloorBlueprintProps {
  canvas: OfficeBounds
  hallway: OfficeBounds
  rooms: OfficeRoom[]
  desks: OfficeDesk[]
  agentsById: Map<string, AIEmployee>
  departments: OfficeDepartment[]
  stations: OfficeKnowledgeStation[]
  pendingApprovals: OfficeRun[]
  activeRunStage: string | null
  packetPath: string
  ownerName?: string
  arrangeMode: boolean
  departmentFilter: string
  selectedDeskId: string | null
  onSelectDesk: (deskId: string | null) => void
  onDeskMove: (deskId: string, posX: number, posY: number, roomId?: string) => Promise<boolean>
  onAssign: (deskId: string) => void
  onUnseat: (deskId: string) => void
  onDecide: (runId: string, decision: ApprovalDecision, editedSummary?: string) => Promise<boolean>
  decidingRunId: string | null
  activity?: OfficeDeskEvent[]
  loadSteps?: (deskCode: string) => Promise<RunStepTrace[]>
  compact?: boolean
}

const STAGE_DESK_CODES: Record<string, string> = {
  triage: 'DESK-01',
  research: 'DESK-02',
  draft: 'DESK-03',
  approval: 'DESK-05',
  dispatch: 'DESK-04',
}

const WALL = '#334155'
const WALL_INNER = '#94a3b8'

export function FloorBlueprint({
  canvas,
  hallway,
  rooms,
  desks,
  agentsById,
  departments,
  stations,
  pendingApprovals,
  activeRunStage,
  packetPath,
  ownerName,
  arrangeMode,
  departmentFilter,
  selectedDeskId,
  onSelectDesk,
  onDeskMove,
  onAssign,
  onUnseat,
  onDecide,
  decidingRunId,
  compact = false,
  activity = [],
  loadSteps,
}: FloorBlueprintProps) {
  const wrapRef = useRef<HTMLDivElement>(null)
  const dragState = useRef<{ deskId: string; startClientX: number; startClientY: number; startPosX: number; startPosY: number } | null>(null)
  const [dragPositions, setDragPositions] = useState<Record<string, { posX: number; posY: number }>>({})
  const [draggingDeskId, setDraggingDeskId] = useState<string | null>(null)
  const [hoverRoomId, setHoverRoomId] = useState<string | null>(null)

  const departmentById = useMemo(() => new Map(departments.map(d => [d.id, d])), [departments])
  const roomById = useMemo(() => new Map(rooms.map(room => [room.id, room])), [rooms])

  // Drop transient drag positions when the persisted desks change and no drag is active.
  const desksSignature = useMemo(() => desks.map(d => `${d.id}:${d.posX}:${d.posY}`).join('|'), [desks])
  useEffect(() => {
    if (!draggingDeskId) setDragPositions({})
  }, [desksSignature, draggingDeskId])

  const blueprintFromClient = useCallback((clientX: number, clientY: number) => {
    const rect = wrapRef.current?.getBoundingClientRect()
    if (!rect || rect.width === 0 || rect.height === 0) return { x: 0, y: 0 }
    return {
      x: ((clientX - rect.left) / rect.width) * canvas.width,
      y: ((clientY - rect.top) / rect.height) * canvas.height,
    }
  }, [canvas.width, canvas.height])

  const deskPosition = useCallback((desk: OfficeDesk) => {
    const dragged = dragPositions[desk.id]
    return dragged ? dragged : { posX: desk.posX, posY: desk.posY }
  }, [dragPositions])

  const beginDrag = useCallback((desk: OfficeDesk, e: React.PointerEvent<HTMLDivElement>) => {
    if (!arrangeMode || desk.autonomyTier === 'HUMAN_AUTHORITY') return
    e.preventDefault()
    ;(e.target as HTMLElement).setPointerCapture?.(e.pointerId)
    dragState.current = {
      deskId: desk.id,
      startClientX: e.clientX,
      startClientY: e.clientY,
      startPosX: deskPosition(desk).posX,
      startPosY: deskPosition(desk).posY,
    }
    setDraggingDeskId(desk.id)
    onSelectDesk(desk.id)
  }, [arrangeMode, deskPosition, onSelectDesk])

  useEffect(() => {
    if (!draggingDeskId || !dragState.current) return
    const handleMove = (e: PointerEvent) => {
      const drag = dragState.current
      if (!drag) return
      const point = blueprintFromClient(e.clientX, e.clientY)
      const rawX = drag.startPosX + (point.x - blueprintFromClient(drag.startClientX, drag.startClientY).x)
      const rawY = drag.startPosY + (point.y - blueprintFromClient(drag.startClientX, drag.startClientY).y)
      // Prefer the room currently under the tile's top-left corner; fall back
      // to the desk's own room so the tile can never leave the floor.
      const dropRoomId = roomAtPoint(rooms.map(room => ({ id: room.id, bounds: room.bounds })), point.x, point.y)
      const targetRoom = (dropRoomId && roomById.get(dropRoomId)) || roomById.get(desks.find(d => d.id === drag.deskId)?.roomId || '')
      const clamped = targetRoom
        ? clampDeskToRoom(Math.round(rawX), Math.round(rawY), targetRoom.bounds)
        : { posX: Math.round(rawX), posY: Math.round(rawY) }
      setDragPositions(prev => ({ ...prev, [drag.deskId]: clamped }))
      setHoverRoomId(targetRoom?.id ?? null)
    }
    const finishDrag = () => {
      const drag = dragState.current
      if (!drag) return
      const target = dragPositions[drag.deskId]
      const desk = desks.find(d => d.id === drag.deskId)
      dragState.current = null
      setDraggingDeskId(null)
      setHoverRoomId(null)
      if (target && desk) {
        const targetRoomId = roomAtPoint(rooms.map(room => ({ id: room.id, bounds: room.bounds })), target.posX, target.posY) || desk.roomId
        void onDeskMove(desk.id, target.posX, target.posY, targetRoomId)
      }
    }
    window.addEventListener('pointermove', handleMove)
    window.addEventListener('pointerup', finishDrag)
    window.addEventListener('pointercancel', finishDrag)
    return () => {
      window.removeEventListener('pointermove', handleMove)
      window.removeEventListener('pointerup', finishDrag)
      window.removeEventListener('pointercancel', finishDrag)
    }
  }, [draggingDeskId, blueprintFromClient, rooms, roomById, desks, dragPositions, onDeskMove])

  // Keyboard arrangement: arrows nudge the selected desk 8 blueprint px.
  const nudgeSelected = useCallback((dx: number, dy: number) => {
    if (!arrangeMode || !selectedDeskId) return
    const desk = desks.find(d => d.id === selectedDeskId)
    if (!desk || desk.autonomyTier === 'HUMAN_AUTHORITY') return
    const current = deskPosition(desk)
    const room = roomById.get(desk.roomId)
    const clamped = room
      ? clampDeskToRoom(current.posX + dx, current.posY + dy, room.bounds)
      : current
    setDragPositions(prev => ({ ...prev, [desk.id]: clamped }))
  }, [arrangeMode, selectedDeskId, desks, deskPosition, roomById])

  const commitNudge = useCallback(() => {
    if (!selectedDeskId) return
    const moved = dragPositions[selectedDeskId]
    const desk = desks.find(d => d.id === selectedDeskId)
    if (!moved || !desk) return
    void onDeskMove(desk.id, moved.posX, moved.posY)
    setDragPositions(prev => {
      const next = { ...prev }
      delete next[selectedDeskId]
      return next
    })
  }, [selectedDeskId, dragPositions, desks, onDeskMove])

  const matchesFilter = useCallback((departmentId: string) => departmentFilter === 'all' || departmentFilter === departmentId, [departmentFilter])

  // ── Blueprint wall drawing ────────────────────────────
  const doorwayShapes = useMemo(() => {
    const shapes: Array<{ rect: OfficeBounds; side: string }> = []
    for (const room of rooms) {
      for (const doorway of room.doorways) {
        const { x, y, width, height } = room.bounds
        const half = doorway.width / 2
        if (doorway.side === 'top') shapes.push({ rect: { x: x + doorway.offset - half, y: y - 3, width: doorway.width, height: 10 }, side: doorway.side })
        if (doorway.side === 'bottom') shapes.push({ rect: { x: x + doorway.offset - half, y: y + height - 7, width: doorway.width, height: 10 }, side: doorway.side })
        if (doorway.side === 'left') shapes.push({ rect: { x: x - 3, y: y + doorway.offset - half, width: 10, height: doorway.width }, side: doorway.side })
        if (doorway.side === 'right') shapes.push({ rect: { x: x + width - 7, y: y + doorway.offset - half, width: 10, height: doorway.width }, side: doorway.side })
      }
    }
    return shapes
  }, [rooms])

  const nowPulse = useMemo(() => Date.now(), [])
  const stationPulsing = useCallback((station: OfficeKnowledgeStation) => {
    if (!station.lastQueriedAt) return false
    return nowPulse - Date.parse(station.lastQueriedAt) < 120_000
  }, [nowPulse])

  return (
    <div className="w-full overflow-x-auto" data-testid="floor-blueprint-scroll">
      <div
        ref={wrapRef}
        className="relative mx-auto w-full min-w-[960px] select-none rounded-xl border border-slate-200 bg-[#fbfdff]"
        style={{ aspectRatio: `${canvas.width} / ${canvas.height}` }}
        data-testid="floor-blueprint"
        onKeyDown={e => {
          if (!arrangeMode || !selectedDeskId) return
          const step = e.shiftKey ? 24 : 8
          if (e.key === 'ArrowUp') { e.preventDefault(); nudgeSelected(0, -step) }
          if (e.key === 'ArrowDown') { e.preventDefault(); nudgeSelected(0, step) }
          if (e.key === 'ArrowLeft') { e.preventDefault(); nudgeSelected(-step, 0) }
          if (e.key === 'ArrowRight') { e.preventDefault(); nudgeSelected(step, 0) }
        }}
        onBlur={e => { if (!e.currentTarget.contains(e.relatedTarget as Node)) commitNudge() }}
        tabIndex={arrangeMode ? 0 : -1}
        aria-label="Office floor blueprint"
      >
        {/* ── SVG architecture layer ── */}
        <svg
          viewBox={`0 0 ${canvas.width} ${canvas.height}`}
          preserveAspectRatio="xMidYMid meet"
          className="absolute inset-0 h-full w-full"
          aria-hidden="true"
        >
          <defs>
            <pattern id="blueprint-grid" width="40" height="40" patternUnits="userSpaceOnUse">
              <path d="M 40 0 L 0 0 0 40" fill="none" stroke="#dbe4ef" strokeWidth="1" />
            </pattern>
            <pattern id="hallway-hatch" width="14" height="14" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
              <rect width="14" height="14" fill="#eef4fb" />
              <line x1="0" y1="0" x2="0" y2="14" stroke="#c7d6ea" strokeWidth="3" />
            </pattern>
            <marker id="packet-head" markerWidth="8" markerHeight="8" refX="4" refY="4" orient="auto">
              <circle cx="4" cy="4" r="3" fill="#7c3aed" />
            </marker>
          </defs>

          {/* Grid + outer walls */}
          <rect x="0" y="0" width={canvas.width} height={canvas.height} fill="url(#blueprint-grid)" />
          <rect x="8" y="8" width={canvas.width - 16} height={canvas.height - 16} fill="none" stroke={WALL} strokeWidth="4" />
          <rect x="16" y="16" width={canvas.width - 32} height={canvas.height - 32} fill="none" stroke={WALL_INNER} strokeWidth="1" />

          {/* Central Operations Hallway */}
          <rect x={hallway.x} y={hallway.y} width={hallway.width} height={hallway.height} fill="url(#hallway-hatch)" />
          <text x={hallway.x + hallway.width / 2} y={hallway.y + hallway.height / 2 + 5} textAnchor="middle" className="fill-slate-500" fontSize="16" fontWeight="700" letterSpacing="4">
            CENTRAL OPERATIONS HALLWAY
          </text>
          <text x={hallway.x + hallway.width / 2} y={hallway.y + hallway.height / 2 + 26} textAnchor="middle" className="fill-slate-400" fontSize="10" letterSpacing="2">
            ALL TASK PACKETS TRAVEL THROUGH THIS HALLWAY
          </text>

          {/* Rooms: double-line architectural walls */}
          {rooms.map(room => {
            const { x, y, width, height } = room.bounds
            const department = departmentById.get(room.departmentId)
            const dimmed = !matchesFilter(room.departmentId)
            return (
              <g key={room.id} opacity={dimmed ? 0.35 : 1}>
                <rect x={x} y={y} width={width} height={height} fill={compact ? '#f6f9fd' : '#ffffff'} stroke={WALL} strokeWidth="4" />
                <rect x={x + 6} y={y + 6} width={width - 12} height={height - 12} fill="none" stroke={WALL_INNER} strokeWidth="1" />
                <circle cx={x + 20} cy={y + 22} r="6" fill={department?.color || '#64748b'} />
                <text x={x + 34} y={y + 27} fontSize={compact ? 14 : 15} fontWeight="700" className="fill-slate-800">
                  {room.name}
                </text>
              </g>
            )
          })}

          {/* Doorways: white gaps through the walls + door leafs */}
          {doorwayShapes.map((shape, index) => {
            const horizontal = shape.side === 'top' || shape.side === 'bottom'
            return (
              <g key={index}>
                <rect x={shape.rect.x} y={shape.rect.y} width={shape.rect.width} height={shape.rect.height} fill="#ffffff" stroke="none" />
                <line
                  x1={horizontal ? shape.rect.x : shape.rect.x + shape.rect.width / 2}
                  y1={horizontal ? shape.rect.y + shape.rect.height / 2 : shape.rect.y}
                  x2={horizontal ? shape.rect.x + shape.rect.width : shape.rect.x + shape.rect.width / 2}
                  y2={horizontal ? shape.rect.y + shape.rect.height / 2 : shape.rect.y + shape.rect.height}
                  stroke={WALL_INNER}
                  strokeWidth="2"
                  strokeDasharray="4 3"
                />
              </g>
            )
          })}

          {/* Shared Archive knowledge stations */}
          {stations.map(station => {
            const pulsing = stationPulsing(station)
            const dimmed = !matchesFilter(roomAtPoint(rooms.map(r => ({ id: r.id, bounds: r.bounds })), station.posX + 10, station.posY + 10) || '')
            return (
              <g key={station.id} opacity={dimmed ? 0.35 : 1}>
                {pulsing && (
                  <circle cx={station.posX + 14} cy={station.posY + 14} r="10" fill="#10b981" opacity="0.5">
                    <animate attributeName="r" values="8;16;8" dur="1.6s" repeatCount="indefinite" />
                    <animate attributeName="opacity" values="0.55;0.05;0.55" dur="1.6s" repeatCount="indefinite" />
                  </circle>
                )}
                <rect
                  x={station.posX}
                  y={station.posY}
                  width="190"
                  height="52"
                  rx="8"
                  fill={pulsing ? '#ecfdf5' : '#f8fafc'}
                  stroke={pulsing ? '#10b981' : WALL_INNER}
                  strokeWidth="1.5"
                />
                <text x={station.posX + 14} y={station.posY + 31} fontSize="12" fontWeight="600" className="fill-slate-700">
                  {station.name}
                </text>
                <text x={station.posX + 14} y={station.posY + 45} fontSize="9" className="fill-slate-400">
                  {pulsing ? 'Queried just now — pulsing' : 'Shared Archive station'}
                </text>
              </g>
            )
          })}

          {/* Task packet path along the hallway */}
          {packetPath && (
            <>
              <path id="office-packet-path" d={packetPath} fill="none" stroke="#7c3aed" strokeOpacity="0.35" strokeWidth="2" strokeDasharray="6 6" />
              {activeRunStage && (
                <circle r="7" fill="#7c3aed" stroke="#ffffff" strokeWidth="2">
                  <animateMotion dur="14s" repeatCount="indefinite" rotate="0">
                    <mpath href="#office-packet-path" />
                  </animateMotion>
                </circle>
              )}
            </>
          )}
        </svg>

        {/* ── HTML desk layer ── */}
        {desks.map(desk => {
          const position = deskPosition(desk)
          const room = roomById.get(desk.roomId)
          const dimmed = !matchesFilter(desk.departmentId)
          const stageCode = activeRunStage ? STAGE_DESK_CODES[activeRunStage] : null
          const agent = desk.assignedAgentId ? agentsById.get(desk.assignedAgentId) ?? null : null
          const isDragging = draggingDeskId === desk.id
          return (
            <div
              key={desk.id}
              data-desk-wrapper={desk.deskCode}
              className={cn(
                'absolute',
                dimmed && 'pointer-events-none opacity-35',
                isDragging && 'z-30 cursor-grabbing',
                arrangeMode && desk.autonomyTier !== 'HUMAN_AUTHORITY' && 'cursor-grab',
              )}
              style={{
                left: `${(position.posX / canvas.width) * 100}%`,
                top: `${(position.posY / canvas.height) * 100}%`,
                width: `${(DESK_TILE_WIDTH / canvas.width) * 100}%`,
                height: `${(DESK_TILE_HEIGHT / canvas.height) * 100}%`,
              }}
              onPointerDown={e => beginDrag(desk, e)}
              aria-hidden={dimmed}
            >
              <DeskTile
                desk={desk}
                agent={agent}
                ownerName={ownerName}
                isExecutive={desk.autonomyTier === 'HUMAN_AUTHORITY'}
                pendingApprovals={desk.deskCode === 'DESK-05' ? pendingApprovals : []}
                isRunStage={stageCode === desk.deskCode}
                selected={selectedDeskId === desk.id}
                onSelect={onSelectDesk}
                onAssign={onAssign}
                onUnseat={onUnseat}
                onDecide={onDecide}
                deciding={decidingRunId}
                activity={activity}
                loadSteps={loadSteps}
              />
              {/* Room highlight ring while dragging over a different room */}
              {isDragging && hoverRoomId && room && hoverRoomId !== room.id && (
                <div className="pointer-events-none absolute inset-0 rounded-lg border-2 border-violet-500/70" />
              )}
            </div>
          )
        })}

        {/* Arrange-mode hint */}
        {arrangeMode && (
          <div className="pointer-events-none absolute left-1/2 top-2 z-40 -translate-x-1/2 rounded-full bg-violet-600 px-3 py-1 text-[11px] font-semibold text-white shadow">
            Arrange Desks — drag a desk, or use arrow keys on the selected desk (Shift = larger steps)
          </div>
        )}
      </div>
    </div>
  )
}

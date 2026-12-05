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
import { ShieldAlert } from 'lucide-react'
import { cn } from '@/lib/utils'
import type { ApprovalDecision, AIEmployee, OfficeBounds, OfficeDesk, OfficeDeskEvent, OfficeDepartment, OfficeKnowledgeStation, OfficeRoom, OfficeRun, RunStepTrace } from '@/lib/office-types'
import {
  DESK_TILE_HEIGHT,
  DESK_TILE_WIDTH,
  buildPacketPath,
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
  onRenameDesk?: (deskId: string, roleTitle: string) => Promise<string | null>
  onChangeAgentModel?: (agentId: string, model: string) => Promise<string | null>
  onRemoveDesk?: (deskId: string) => Promise<string | null>
  onDecide: (runId: string, decision: ApprovalDecision, editedSummary?: string, lesson?: string) => Promise<boolean>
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

/** The hallway leg the packet travels for the active run stage, ending at the
 *  desk that is currently working. The approval leg walks the full pipeline
 *  and stops at the executive desk; dispatch is the return trip 05 → 04. */
const STAGE_ROUTE: Record<string, readonly string[]> = {
  triage: ['DESK-01'],
  research: ['DESK-01', 'DESK-02'],
  draft: ['DESK-01', 'DESK-02', 'DESK-03'],
  approval: ['DESK-01', 'DESK-02', 'DESK-03', 'DESK-04', 'DESK-05'],
  dispatch: ['DESK-05', 'DESK-04'],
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
  onRenameDesk,
  onChangeAgentModel,
  onRemoveDesk,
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

  // The segment path for the active stage: a glowing packet travels it once
  // (fill="freeze") and rests at the desk that is currently working. The key
  // on activeRunStage restarts the motion every time the stage advances.
  const stagePath = useMemo(() => {
    if (!activeRunStage) return ''
    const route = STAGE_ROUTE[activeRunStage]
    if (!route) return ''
    const deskMap = new Map(desks.map(desk => [desk.deskCode, { posX: desk.posX, posY: desk.posY } as const]))
    return buildPacketPath(deskMap, route)
  }, [activeRunStage, desks])

  // SMIL resolves a default begin="0s" against the SVG document timeline, so
  // an <animateMotion> mounted long after page load is already past its
  // active interval and fill="freeze" snaps the packet straight to its final
  // desk — the walk never plays. The elements therefore declare
  // begin="indefinite" and are started explicitly on every stage leg change.
  useEffect(() => {
    if (!activeRunStage || !stagePath) return
    const motions = wrapRef.current?.querySelectorAll<SVGAnimateMotionElement>('animateMotion')
    motions?.forEach(motion => {
      try {
        motion.beginElement()
      } catch {
        // beginElement can throw if the element is not yet connected; the
        // next stage change retries.
      }
    })
  }, [activeRunStage, stagePath])

  const showSignOffBadge = activeRunStage === 'approval' || pendingApprovals.length > 0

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
            <filter id="packet-glow" x="-150%" y="-150%" width="400%" height="400%">
              <feGaussianBlur stdDeviation="4" />
            </filter>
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
              {activeRunStage && stagePath && (
                <>
                  {/* The leg currently being walked, drawn brighter than the resting route */}
                  <path id="office-packet-stage-path" d={stagePath} fill="none" stroke="#7c3aed" strokeOpacity="0.55" strokeWidth="3" strokeDasharray="6 6">
                    <animate attributeName="stroke-opacity" values="0.25;0.6;0.25" dur="1.6s" repeatCount="indefinite" />
                  </path>
                  <g key={activeRunStage}>
                    {/* Glow halo travelling with the packet */}
                    <circle r="9" fill="#7c3aed" opacity="0.35" filter="url(#packet-glow)">
                      <animate attributeName="r" values="7;12;7" dur="1.4s" repeatCount="indefinite" />
                      <animateMotion begin="indefinite" dur="3.2s" repeatCount="1" fill="freeze" rotate="0">
                        <mpath href="#office-packet-stage-path" />
                      </animateMotion>
                    </circle>
                    {/* Packet core — travels the stage leg once, then rests at the active desk */}
                    <circle r="5.5" fill="#7c3aed" stroke="#ffffff" strokeWidth="2">
                      <animate attributeName="fill" values="#7c3aed;#8b5cf6;#7c3aed" dur="1.2s" repeatCount="indefinite" />
                      <animateMotion begin="indefinite" dur="3.2s" repeatCount="1" fill="freeze" rotate="0">
                        <mpath href="#office-packet-stage-path" />
                      </animateMotion>
                    </circle>
                  </g>
                </>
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
                onRenameDesk={onRenameDesk}
                onChangeAgentModel={onChangeAgentModel}
                onRemoveDesk={onRemoveDesk}
                onDecide={onDecide}
                deciding={decidingRunId}
                activity={activity}
                loadSteps={loadSteps}
              />
              {/* Room highlight ring while dragging over a different room */}
              {isDragging && hoverRoomId && room && hoverRoomId !== room.id && (
                <div className="pointer-events-none absolute inset-0 rounded-lg border-2 border-violet-500/70" />
              )}
              {/* Executive sign-off: a pulsing amber badge while a packet waits
                  at DESK-05 for the owner's Approve / Edit & Approve / Reject. */}
              {desk.deskCode === 'DESK-05' && showSignOffBadge && (
                <div
                  className="pointer-events-none absolute -top-3 left-1/2 z-20 flex -translate-x-1/2 animate-pulse items-center gap-1 whitespace-nowrap rounded-full border border-amber-500 bg-amber-400 px-2 py-0.5 shadow-lg shadow-amber-500/40"
                  data-testid="sign-off-required-badge"
                >
                  <ShieldAlert className="h-3 w-3 text-slate-900" />
                  <span className="text-[9px] font-bold uppercase tracking-wide text-slate-900">Sign-off Required</span>
                </div>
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

'use client'

import type { KeyboardEvent } from 'react'
import {
  CELL_H, CELL_HEADER, CELL_W, FLOOR_MARGIN, STATE_COLOR, STATE_LABEL, WALL_HEIGHT,
  agentDeskState, cellOrigin, computeRooms, floorColumns, floorRows, floorSize, humanDeskState, initials, shorten,
  type DeskState, type LiveActivity, type PlanDepartment,
} from '@/lib/office-floor-plan'

export interface FloorHumanDesk {
  id: string
  memberName: string
  role: string
  positionX: number
  positionY: number
  assignedWorkflowId: string | null
  presence: string
  departmentId?: string | null
  departmentName?: string | null
  departmentColor?: string | null
}

export interface FloorAgentDesk {
  id: string
  model: string
  provider: string
  positionX: number
  positionY: number
  status: string
  toolCalls: number
  departmentId?: string | null
  departmentName?: string | null
  departmentColor?: string | null
}

interface OfficeFloorPlanProps {
  desks: FloorHumanDesk[]
  agentDesks: FloorAgentDesk[]
  departments: PlanDepartment[]
  activity?: LiveActivity | null
  onSelectHuman: (desk: FloorHumanDesk) => void
  onSelectAgent: (desk: FloorAgentDesk) => void
  onOpenStation?: (station: 'triggers' | 'approvals' | 'integrations' | 'studio') => void
  selectedDeskId: string | null
}

function handleDeskKey(event: KeyboardEvent<SVGGElement>, action: () => void) {
  if (event.key === 'Enter' || event.key === ' ') {
    event.preventDefault()
    action()
  }
}

function Monitor({ x, y, state }: { x: number; y: number; state: DeskState }) {
  const color = STATE_COLOR[state]
  const lit = state === 'working' || state === 'online' || state === 'busy'
  return (
    <g aria-hidden>
      <rect x={x - 14} y={y} width="28" height="18" rx="2.5" fill="#0b1220" stroke="#475569" />
      <rect x={x - 11.5} y={y + 2.5} width="23" height="13" rx="1.5" fill={lit ? color : '#1e293b'} opacity={lit ? 0.35 : 1} />
      {state === 'working' && <rect x={x - 11.5} y={y + 2.5} width="23" height="13" rx="1.5" fill={color} opacity=".25"><animate attributeName="opacity" values=".15;.5;.15" dur="2s" repeatCount="indefinite" /></rect>}
      <rect x={x - 3} y={y + 18} width="6" height="4" fill="#475569" />
    </g>
  )
}

function Chair({ x, y }: { x: number; y: number }) {
  return <ellipse cx={x} cy={y} rx="11" ry="8" fill="#1e293b" stroke="#334155" aria-hidden />
}

const STATIONS = [
  { id: 'triggers' as const, label: 'Mailroom', sub: 'Triggers and webhooks', color: '#38bdf8', col: 0 },
  { id: 'approvals' as const, label: 'Approvals office', sub: 'Waiting for a decision', color: '#fbbf24', col: 3 },
  { id: 'integrations' as const, label: 'Integrations', sub: 'Connected apps', color: '#34d399', col: 6 },
  { id: 'studio' as const, label: 'Workflow studio', sub: 'Design the flows', color: '#a78bfa', col: 9 },
]

export function OfficeFloorPlan({ desks, agentDesks, departments, activity, onSelectHuman, onSelectAgent, onOpenStation, selectedDeskId }: OfficeFloorPlanProps) {
  const placed = [...desks, ...agentDesks]
  const rows = floorRows(placed)
  const columns = floorColumns(placed)
  const { width, height } = floorSize(rows, columns)
  const stationWidth = (columns * CELL_W - 3 * 12) / 4
  const rooms = computeRooms(placed, departments)
  const stationBadge = (id: string): number | null => {
    if (!activity) return null
    return activity.byStation[id as keyof LiveActivity['byStation']] ?? null
  }

  return (
    <div data-testid="office-floor-plan" className="overflow-hidden rounded-2xl border border-white/10 bg-[#0d1424]">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/10 px-4 py-2.5 text-[10px] text-slate-400">
        <span className="font-semibold uppercase tracking-[.2em] text-slate-300">Office floor</span>
        <span className="flex flex-wrap items-center gap-3">
          {(['working', 'online', 'busy', 'idle', 'failed'] as DeskState[]).map(state => (
            <span key={state} className="flex items-center gap-1"><i className="h-1.5 w-1.5 rounded-full" style={{ background: STATE_COLOR[state] }} />{STATE_LABEL[state]}</span>
          ))}
        </span>
      </div>
      <div className="overflow-x-auto overscroll-x-contain" role="region" aria-label="Scrollable office floor plan">
        <svg viewBox={`0 0 ${width} ${height}`} role="group" aria-label="Office floor plan" className="block h-auto w-full min-w-[640px]">
          <defs>
            <pattern id="floorTiles" width={CELL_W / 2} height={CELL_H / 2} patternUnits="userSpaceOnUse">
              <rect width={CELL_W / 2} height={CELL_H / 2} fill="#111a2e" />
              <path d={`M ${CELL_W / 2} 0 L 0 0 0 ${CELL_H / 2}`} fill="none" stroke="#1b2740" strokeWidth="1" />
            </pattern>
          </defs>
          <rect width={width} height={height} fill="url(#floorTiles)" />
          <rect x="0" y="0" width={width} height={WALL_HEIGHT} fill="#0a1020" />
          <line x1="0" y1={WALL_HEIGHT} x2={width} y2={WALL_HEIGHT} stroke="#334155" strokeWidth="3" />

          {STATIONS.map(station => {
            const x = FLOOR_MARGIN + (station.col / 3) * (stationWidth + 12)
            const w = stationWidth
            const badge = stationBadge(station.id)
            const act = () => onOpenStation?.(station.id)
            return (
              <g key={station.id} role="button" tabIndex={0} aria-label={`Open ${station.label}`} onClick={act} onKeyDown={event => handleDeskKey(event, act)} className="cursor-pointer outline-none focus-visible:opacity-80">
                <rect x={x} y={14} width={w} height={WALL_HEIGHT - 34} rx="10" fill={station.color} fillOpacity=".08" stroke={station.color} strokeOpacity=".45" />
                <rect x={x + 12} y={28} width="26" height="20" rx="3" fill="#0b1220" stroke={station.color} strokeOpacity=".7" />
                <rect x={x + 16} y={32} width="18" height="3" fill={station.color} opacity=".7" />
                <rect x={x + 16} y={38} width="12" height="3" fill={station.color} opacity=".4" />
                <text x={x + 48} y={38} fill="#e2e8f0" fontSize="16" fontWeight="700">{station.label}</text>
                <text x={x + 48} y={56} fill="#94a3b8" fontSize="12">{station.sub}</text>
                {badge !== null && badge > 0 && (
                  <g><circle cx={x + w - 18} cy={30} r="11" fill={station.color} /><text x={x + w - 18} y={34} textAnchor="middle" fill="#0b1220" fontSize="11" fontWeight="700">{badge > 99 ? '99+' : badge}</text></g>
                )}
              </g>
            )
          })}

          {Array.from({ length: columns * rows }, (_, index) => {
            const col = index % columns
            const row = Math.floor(index / columns)
            const o = cellOrigin(col, row)
            return <rect key={index} x={o.x + 2} y={o.y + 2} width={CELL_W - 4} height={CELL_H - 4} rx="6" fill="none" stroke="#1e293b" strokeOpacity=".5" strokeDasharray="2 5" aria-hidden />
          })}

          {rooms.map(room => (
            <g key={room.departmentId} aria-hidden>
              <rect x={room.x} y={room.y} width={room.width} height={room.height} rx="12" fill={room.color} fillOpacity=".07" stroke={room.color} strokeOpacity=".55" strokeWidth="1.5" />
              <rect x={room.x} y={room.y} width={Math.min(room.width, 20 + room.name.length * 8.5)} height="20" rx="10" fill={room.color} fillOpacity=".9" />
              <text x={room.x + 9} y={room.y + 14} fill="#0b1220" fontSize="12" fontWeight="700">{shorten(room.name, Math.max(6, Math.floor(room.width / 8)))}</text>
            </g>
          ))}

          {desks.map(desk => {
            const origin = cellOrigin(desk.positionX, desk.positionY)
            const cx = origin.x + CELL_W / 2
            const top = origin.y + CELL_HEADER
            const state = humanDeskState(desk.presence)
            const selected = selectedDeskId === desk.id
            const work = activity?.byDesk.get(desk.id) ?? []
            return (
              <g key={desk.id} role="button" tabIndex={0} aria-pressed={selected} aria-label={`Open ${desk.memberName}'s workstation, ${desk.role}, ${STATE_LABEL[state]}${work.length ? `, ${work.length} live task${work.length === 1 ? '' : 's'}` : ''}`} onClick={() => onSelectHuman(desk)} onKeyDown={event => handleDeskKey(event, () => onSelectHuman(desk))} className="cursor-pointer outline-none focus-visible:opacity-90">
                <rect x={origin.x + 4} y={origin.y + 4} width={CELL_W - 8} height={CELL_H - 8} rx="8" fill="transparent" stroke={selected ? '#67e8f9' : 'transparent'} strokeWidth="2" />
                <rect x={cx - 38} y={top + 8} width="76" height="34" rx="5" fill="#7c6a4d" stroke="#a8946d" />
                <Monitor x={cx} y={top + 12} state={state} />
                <Chair x={cx} y={top + 54} />
                <circle cx={cx} cy={top + 54} r="8" fill={STATE_COLOR[state]} fillOpacity=".25" stroke={STATE_COLOR[state]} />
                <text x={cx} y={top + 57.5} textAnchor="middle" fill="#f8fafc" fontSize="10" fontWeight="700">{initials(desk.memberName)}</text>
                <text x={cx} y={top + 72} textAnchor="middle" fill="#f1f5f9" fontSize="12.5" fontWeight="600">{shorten(desk.memberName, 14)}</text>
                <text x={cx} y={top + 86} textAnchor="middle" fill="#94a3b8" fontSize="10.5">{shorten(desk.role, 18)}</text>
                {work.length > 0 && (
                  <g>
                    <rect x={cx - 38} y={top + 8} width="76" height="34" rx="5" fill="none" stroke="#fbbf24" strokeWidth="2"><animate attributeName="stroke-opacity" values="1;.3;1" dur="1.8s" repeatCount="indefinite" /></rect>
                    <rect x={cx + 14} y={top - 6} width={Math.max(22, 14 + String(work.length).length * 8)} height="16" rx="8" fill="#fbbf24" />
                    <text x={cx + 14 + Math.max(22, 14 + String(work.length).length * 8) / 2} y={top + 5.5} textAnchor="middle" fill="#0b1220" fontSize="10" fontWeight="700">{work.length}</text>
                    <title>{work.map(item => `${item.workflow}: ${item.step}`).join('\n')}</title>
                  </g>
                )}
              </g>
            )
          })}

          {agentDesks.map(desk => {
            const origin = cellOrigin(desk.positionX, desk.positionY)
            const cx = origin.x + CELL_W / 2
            const top = origin.y + CELL_HEADER
            const state = agentDeskState(desk.status)
            const color = STATE_COLOR[state]
            const selected = selectedDeskId === desk.id
            return (
              <g key={desk.id} role="button" tabIndex={0} aria-pressed={selected} aria-label={`Open AI agent workstation ${desk.model || 'Agent'}, status ${desk.status}`} onClick={() => onSelectAgent(desk)} onKeyDown={event => handleDeskKey(event, () => onSelectAgent(desk))} className="cursor-pointer outline-none focus-visible:opacity-90">
                <rect x={origin.x + 4} y={origin.y + 4} width={CELL_W - 8} height={CELL_H - 8} rx="8" fill="transparent" stroke={selected ? '#67e8f9' : 'transparent'} strokeWidth="2" />
                <rect x={cx - 38} y={top + 8} width="76" height="34" rx="5" fill="#1e2a44" stroke={color} strokeOpacity=".8" />
                <Monitor x={cx} y={top + 12} state={state} />
                <rect x={cx - 11} y={top + 44} width="22" height="18" rx="5" fill="#0b1220" stroke={color} strokeWidth="1.5" />
                <circle cx={cx - 4} cy={top + 52} r="1.8" fill={color} />
                <circle cx={cx + 4} cy={top + 52} r="1.8" fill={color} />
                {state === 'working' && <circle cx={cx + 20} cy={top + 46} r="4" fill={color}><animate attributeName="opacity" values="1;.25;1" dur="1.6s" repeatCount="indefinite" /></circle>}
                <text x={cx} y={top + 72} textAnchor="middle" fill="#f1f5f9" fontSize="12.5" fontWeight="600">{shorten(desk.model || 'AI agent', 14)}</text>
                <text x={cx} y={top + 86} textAnchor="middle" fill={color} fontSize="10.5">AI · {STATE_LABEL[state]}</text>
              </g>
            )
          })}

          {placed.length === 0 && (
            <text x={width / 2} y={WALL_HEIGHT + 90} textAnchor="middle" fill="#94a3b8" fontSize="15">The floor is empty. Hire an AI employee or seat a team member to furnish it.</text>
          )}
        </svg>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-white/10 px-4 py-2 text-[10px] text-slate-400">
        <span>{desks.length} team desks · {agentDesks.length} AI desks · {rooms.length} {rooms.length === 1 ? 'department room' : 'department rooms'}</span>
        <span>Select a desk to open its workspace</span>
      </div>
    </div>
  )
}

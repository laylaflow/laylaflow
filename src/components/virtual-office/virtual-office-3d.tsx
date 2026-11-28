'use client'

import { useMemo, useState } from 'react'
import type { CSSProperties } from 'react'
import { Activity, Bot, Minus, Monitor, Plus, RotateCcw, Users, Wifi } from 'lucide-react'
import { agentDeskTask, deskTaskSummary, roomBoxes, type LiveActivity, type PlanDepartment } from '@/lib/office-floor-plan'
import './virtual-office-3d.css'

export interface Office3DHumanDesk {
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

export interface Office3DAgentDesk {
  id: string
  agentRunId?: string
  /** Parent agent run id for delegated specialists (drives the live delegation lines). */
  parentRunId?: string | null
  model: string
  provider: string
  positionX: number
  positionY: number
  status: string
  toolCalls: number
  totalTokens?: number
  childCount?: number
  departmentId?: string | null
  departmentName?: string | null
  departmentColor?: string | null
}

interface VirtualOffice3DProps {
  desks: Office3DHumanDesk[]
  agentDesks: Office3DAgentDesk[]
  departments: PlanDepartment[]
  activity?: LiveActivity | null
  onSelectHuman: (desk: Office3DHumanDesk) => void
  onSelectAgent: (desk: Office3DAgentDesk) => void
  onOpenStation?: (station: 'triggers' | 'approvals' | 'integrations' | 'studio') => void
  selectedDeskId: string | null
}

const STATIONS = [
  { id: 'triggers' as const, name: 'Automation mailroom', detail: 'Triggers & webhooks', icon: '↗', color: '#67e8f9' },
  { id: 'approvals' as const, name: 'Review suite', detail: 'Human approvals', icon: '✓', color: '#fbbf24' },
  { id: 'integrations' as const, name: 'Integration lab', detail: 'Connected apps', icon: '⌘', color: '#6ee7b7' },
  { id: 'studio' as const, name: 'Workflow studio', detail: 'Build & operate flows', icon: '◇', color: '#c4b5fd' },
]

function initials(name: string) {
  return name.trim().split(/\s+/).filter(Boolean).map(part => part[0]).join('').slice(0, 2).toUpperCase() || 'AI'
}

function safeColor(value?: string | null) {
  return value && /^#[0-9a-f]{6}$/i.test(value) ? value : '#8b7cf6'
}

function statusForAgent(status: string) {
  if (status === 'active') return { label: 'Working', color: '#34d399', mode: 'working' }
  if (status === 'failed') return { label: 'Needs attention', color: '#fb7185', mode: 'failed' }
  if (status === 'completed') return { label: 'Completed', color: '#60a5fa', mode: 'completed' }
  return { label: 'Idle', color: '#94a3b8', mode: 'idle' }
}

function statusForHuman(status: string) {
  if (status === 'online') return { label: 'Online', color: '#34d399', mode: 'online' }
  if (status === 'busy') return { label: 'Busy', color: '#fbbf24', mode: 'working' }
  return { label: 'Away', color: '#94a3b8', mode: 'idle' }
}

export function VirtualOffice3D({
  desks, agentDesks, departments, activity, onSelectHuman, onSelectAgent, onOpenStation, selectedDeskId,
}: VirtualOffice3DProps) {
  const [zoom, setZoom] = useState(0.82)
  const [camera, setCamera] = useState(-4)
  const placed = useMemo(() => [...desks, ...agentDesks], [desks, agentDesks])
  const columns = Math.max(5, Math.min(12, placed.reduce((max, desk) => Math.max(max, desk.positionX + 2), 5)))
  const rows = Math.max(3, Math.min(12, placed.reduce((max, desk) => Math.max(max, desk.positionY + 2), 3)))
  const worldWidth = 360 + columns * 190
  const worldHeight = 300 + rows * 175
  const departmentById = useMemo(() => new Map(departments.map(department => [department.id, department])), [departments])
  const workingAgents = agentDesks.filter(desk => desk.status === 'active').length
  // Live delegation lines: manager desk → specialist desk for delegated
  // sub-agent runs, drawn as glowing animated links with token progress.
  const delegationLines = useMemo(() => {
    const byRunId = new Map(agentDesks.map(desk => [desk.agentRunId || desk.id, desk] as const))
    const lines: Array<{ key: string; x1: number; y1: number; x2: number; y2: number; active: boolean; tokens?: number; model: string }> = []
    for (const desk of agentDesks) {
      if (!desk.parentRunId) continue
      const parent = byRunId.get(desk.parentRunId)
      if (!parent) continue
      lines.push({
        key: `${desk.id}:${parent.id}`,
        x1: 70 + parent.positionX * 190 + 60,
        y1: 250 + parent.positionY * 175 + 40,
        x2: 70 + desk.positionX * 190 + 60,
        y2: 250 + desk.positionY * 175 + 40,
        active: desk.status === 'active' || parent.status === 'active',
        tokens: desk.totalTokens,
        model: desk.model || 'specialist',
      })
    }
    return lines
  }, [agentDesks])
  // Real rooms: a department's floor zone is the bounding box of its desks, in this scene's
  // own pixel space (desks sit at 70 + x*190, 250 + y*175) — the same room rule as the 2D plan.
  const rooms = useMemo(
    () => roomBoxes(placed, departments, { cellWidth: 190, cellHeight: 175, originX: 70, originY: 250 }, 16),
    [placed, departments]
  )

  return (
    <section data-testid="virtual-office-3d" className="vo3d-shell">
      <div className="vo3d-toolbar">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <span className="vo3d-live-dot" />
            <p className="text-[10px] font-semibold uppercase tracking-[.2em] text-cyan-200">LaylaFlow headquarters · live 3D</p>
          </div>
          <h3 className="mt-1 text-base font-semibold text-white">The office is at work</h3>
          <p className="mt-1 text-[11px] text-slate-400">Every workstation reflects a real team member or agent run.</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <div className="vo3d-stat"><Bot size={13} /> <strong>{agentDesks.length}</strong><span>AI desks</span></div>
          <div className="vo3d-stat"><Activity size={13} /> <strong>{workingAgents}</strong><span>working</span></div>
          <div className="vo3d-stat"><Users size={13} /> <strong>{desks.length}</strong><span>team</span></div>
          <div className="flex items-center gap-1 rounded-lg border border-white/10 bg-slate-950/70 p-1">
            <button type="button" aria-label="Zoom out" onClick={() => setZoom(value => Math.max(.55, Number((value - .08).toFixed(2))))} className="vo3d-tool-button"><Minus size={14} /></button>
            <span className="min-w-10 text-center text-[10px] tabular-nums text-slate-300">{Math.round(zoom * 100)}%</span>
            <button type="button" aria-label="Zoom in" onClick={() => setZoom(value => Math.min(1.18, Number((value + .08).toFixed(2))))} className="vo3d-tool-button"><Plus size={14} /></button>
            <button type="button" aria-label="Rotate camera" onClick={() => setCamera(value => value >= 8 ? -8 : value + 4)} className="vo3d-tool-button"><RotateCcw size={14} /></button>
          </div>
        </div>
      </div>

      <div className="vo3d-viewport" role="region" aria-label="Interactive three-dimensional LaylaFlow office">
        <div className="vo3d-scene" style={{ width: worldWidth, height: worldHeight, transform: `perspective(1500px) rotateX(13deg) rotateY(${camera}deg) rotateZ(-2deg) scale(${zoom})` }}>
          <div className="vo3d-floor" style={{ width: worldWidth - 80, height: worldHeight - 120 }} />
          <div className="vo3d-back-wall" style={{ width: worldWidth - 80 }}>
            <div className="vo3d-brand"><span className="vo3d-brand-mark">L</span><div><strong>LAYLAFLOW</strong><small>Autonomous operations headquarters</small></div></div>
            <div className="vo3d-window-row"><span /><span /><span /><span /></div>
          </div>

          <div className="vo3d-stations">
            {STATIONS.map(station => (
              <button key={station.id} type="button" onClick={() => onOpenStation?.(station.id)} className="vo3d-station" style={{ '--station-color': station.color } as CSSProperties}>
                <span className="vo3d-station-icon">{station.icon}</span>
                <span><strong>{station.name}</strong><small>{station.detail}</small></span>
                <span className="vo3d-station-light" />
              </button>
            ))}
          </div>

          {/* Department rooms — real floor zones under the desks, not floating labels. */}
          <div className="vo3d-rooms" aria-hidden="true">
            {rooms.map(room => (
              <div key={room.departmentId} data-testid="office-3d-room" className="vo3d-room" style={{ left: room.x, top: room.y, width: room.width, height: room.height, '--department-color': room.color } as CSSProperties}>
                <span className="vo3d-room-plate">{room.name}<span className="vo3d-room-count">{room.deskCount} desk{room.deskCount === 1 ? '' : 's'}</span></span>
              </div>
            ))}
          </div>

          {/* Live delegation lines: lead agent desk to each specialist desk. */}
          {delegationLines.length > 0 && (
            <svg className="vo3d-delegation-svg" width={worldWidth} height={worldHeight} aria-hidden="true">
              {delegationLines.map(line => (
                <g key={line.key}>
                  <line x1={line.x1} y1={line.y1} x2={line.x2} y2={line.y2}
                    className={`vo3d-delegation-line ${line.active ? 'is-active' : 'is-idle'}`} />
                  <circle cx={line.x1} cy={line.y1} r={3.5} className={`vo3d-delegation-node ${line.active ? 'is-active' : 'is-idle'}`} />
                  <circle cx={line.x2} cy={line.y2} r={3.5} className={`vo3d-delegation-node ${line.active ? 'is-active' : 'is-idle'}`} />
                </g>
              ))}
            </svg>
          )}
          {delegationLines.filter(line => line.active && typeof line.tokens === 'number' && line.tokens > 0).map(line => (
            <span key={`chip-${line.key}`} className="vo3d-delegation-chip"
              style={{ left: (line.x1 + line.x2) / 2 - 46, top: (line.y1 + line.y2) / 2 - 10 }}>
              {line.model.slice(0, 18)} · {line.tokens!.toLocaleString()} tok
            </span>
          ))}

          <div className="vo3d-workstations">
            {desks.map(desk => {
              const state = statusForHuman(desk.presence)
              const department = desk.departmentId ? departmentById.get(desk.departmentId) : null
              const tasks = activity?.byDesk.get(desk.id) ?? []
              const color = safeColor(desk.departmentColor || department?.color)
              return (
                <button key={desk.id} type="button" data-testid="office-3d-human-desk" data-desk-id={desk.id}
                  aria-label={`Open ${desk.memberName}'s 3D workstation, ${state.label}`}
                  aria-pressed={selectedDeskId === desk.id}
                  onClick={() => onSelectHuman(desk)}
                  className={`vo3d-workstation ${selectedDeskId === desk.id ? 'is-selected' : ''}`}
                  style={{ left: 70 + desk.positionX * 190, top: 250 + desk.positionY * 175, '--desk-color': color, '--status-color': state.color } as CSSProperties}>
                  <span className="vo3d-desk-shadow" />
                  <span className="vo3d-desk-top"><span className="vo3d-desk-inlay" /></span>
                  <span className="vo3d-desk-leg leg-a" /><span className="vo3d-desk-leg leg-b" /><span className="vo3d-desk-leg leg-c" />
                  <span className="vo3d-monitor"><span className="vo3d-screen"><i /><i /><i /></span><span className="vo3d-monitor-neck" /><span className="vo3d-monitor-foot" /></span>
                  <span className="vo3d-keyboard" />
                  <span className="vo3d-chair"><i /></span>
                  <span className={`vo3d-person ${state.mode}`}><i className="person-head">{initials(desk.memberName)}</i><i className="person-body" /><i className="person-arm arm-left" /><i className="person-arm arm-right" /></span>
                  <span className="vo3d-nameplate"><strong>{desk.memberName}</strong><small>{desk.role}</small><em className="vo3d-task" style={{ color: state.color }}>{deskTaskSummary(tasks) ?? state.label}</em></span>
                  <span className="vo3d-status-beacon" />
                </button>
              )
            })}

            {agentDesks.map(desk => {
              const state = statusForAgent(desk.status)
              const department = desk.departmentId ? departmentById.get(desk.departmentId) : null
              const color = safeColor(desk.departmentColor || department?.color)
              return (
                <button key={desk.id} type="button" data-testid="office-3d-agent-desk" data-desk-id={desk.id} data-status={desk.status}
                  aria-label={`Open 3D AI workstation ${desk.model || 'AI employee'}, ${state.label}`}
                  aria-pressed={selectedDeskId === desk.id}
                  onClick={() => onSelectAgent(desk)}
                  className={`vo3d-workstation vo3d-agent-workstation ${state.mode} ${(desk.status === 'active' && (desk.childCount ?? 0) > 0) ? 'is-delegating' : ''} ${selectedDeskId === desk.id ? 'is-selected' : ''}`}
                  style={{ left: 70 + desk.positionX * 190, top: 250 + desk.positionY * 175, '--desk-color': color, '--status-color': state.color } as CSSProperties}>
                  <span className="vo3d-desk-shadow" />
                  <span className="vo3d-desk-top"><span className="vo3d-desk-inlay" /></span>
                  <span className="vo3d-desk-leg leg-a" /><span className="vo3d-desk-leg leg-b" /><span className="vo3d-desk-leg leg-c" />
                  <span className="vo3d-monitor"><span className="vo3d-screen"><i /><i /><i /></span><span className="vo3d-monitor-neck" /><span className="vo3d-monitor-foot" /></span>
                  <span className="vo3d-keyboard" />
                  <span className="vo3d-mug" />
                  <span className="vo3d-chair"><i /></span>
                  <span className={`vo3d-person vo3d-robot ${state.mode}`}><i className="person-head"><b /><b /></i><i className="person-body" /><i className="person-arm arm-left" /><i className="person-arm arm-right" /><i className="robot-antenna" /></span>
                  <span className="vo3d-nameplate"><strong>{desk.model || 'AI specialist'}</strong><small>{desk.provider || 'LaylaFlow AI'} · {department?.name || 'Headquarters'}</small><em className="vo3d-task" style={{ color: state.color }}>{agentDeskTask(desk.status, desk.childCount ?? 0, desk.toolCalls, desk.totalTokens ?? 0)}</em></span>
                  <span className="vo3d-status-beacon" />
                  {desk.status === 'active' && <span className="vo3d-working-pulse" />}
                  {(desk.status === 'active' && (desk.childCount ?? 0) > 0) && <span className="vo3d-delegation-ring" />}
                </button>
              )
            })}
          </div>

          {placed.length === 0 && <div className="vo3d-empty"><Monitor size={28} /><strong>Your headquarters is ready</strong><span>Hire an AI employee or invite a teammate to furnish the office.</span></div>}
          <div className="vo3d-floor-label">LAYLAFLOW · OPERATIONS FLOOR</div>
        </div>
      </div>

      <div className="vo3d-footer">
        <span><i className="status-green" /> Active agent</span>
        <span><i className="status-amber" /> Busy / review</span>
        <span><i className="status-blue" /> Completed</span>
        <span><Wifi size={12} /> Live state from LaylaFlow</span>
        <span className="ml-auto">{placed.length} occupied workstations · {departments.filter(item => item.status !== 'archived').length} departments</span>
      </div>
    </section>
  )
}

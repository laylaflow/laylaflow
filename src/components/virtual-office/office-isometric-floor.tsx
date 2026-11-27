'use client'

import type { KeyboardEvent } from 'react'

export interface IsometricHumanDesk {
  id: string
  memberName: string
  role: string
  positionX: number
  positionY: number
  assignedWorkflowId: string | null
  presence: string
  departmentName?: string | null
  departmentColor?: string | null
}

export interface IsometricAgentDesk {
  id: string
  model: string
  provider: string
  positionX: number
  positionY: number
  status: string
  toolCalls: number
  departmentName?: string | null
  departmentColor?: string | null
}

interface OfficeIsometricFloorProps {
  desks: IsometricHumanDesk[]
  agentDesks: IsometricAgentDesk[]
  onSelectHuman: (desk: IsometricHumanDesk) => void
  onSelectAgent: (desk: IsometricAgentDesk) => void
  selectedDeskId: string | null
}

const TILE_WIDTH = 58
const TILE_HEIGHT = 30
const FLOOR_COLUMNS = 12
const MAX_FLOOR_ROWS = 20

function point(x: number, y: number, rows: number): [number, number] {
  const offsetX = 480 + (rows - FLOOR_COLUMNS) * TILE_WIDTH / 4
  return [offsetX + (x - y) * TILE_WIDTH / 2, 90 + (x + y) * TILE_HEIGHT / 2]
}

function polygon(points: Array<[number, number]>): string {
  return points.map(([x, y]) => `${x},${y}`).join(' ')
}

function handleDeskKey(event: KeyboardEvent<SVGGElement>, action: () => void) {
  if (event.key === 'Enter' || event.key === ' ') {
    event.preventDefault()
    action()
  }
}

export function OfficeIsometricFloor({ desks, agentDesks, onSelectHuman, onSelectAgent, selectedDeskId }: OfficeIsometricFloorProps) {
  const rows = Math.min(MAX_FLOOR_ROWS, Math.max(5, ...desks.map(desk => desk.positionY + 2), ...agentDesks.map(desk => desk.positionY + 2)))
  const floor = [point(0, 0, rows), point(FLOOR_COLUMNS, 0, rows), point(FLOOR_COLUMNS, rows, rows), point(0, rows, rows)]
  const backLeft = point(0, 0, rows)
  const backRight = point(FLOOR_COLUMNS, 0, rows)
  const frontLeft = point(0, rows, rows)
  const frontRight = point(FLOOR_COLUMNS, rows, rows)
  const collabLabel = point(1.8, 1.1, rows)
  const operationsLabel = point(5.8, 1.1, rows)
  const studioLabel = point(10, 1.1, rows)
  const huddleLabel = point(6, rows - .9, rows)
  const sceneHeight = Math.max(460, 160 + (FLOOR_COLUMNS + rows) * TILE_HEIGHT / 2 + 100)

  return (
    <div data-testid="office-isometric-floor" className="relative overflow-hidden rounded-[28px] border border-violet-200/15 bg-[radial-gradient(ellipse_at_50%_0%,rgba(99,102,241,.22),transparent_58%),linear-gradient(145deg,#15162b,#101827_60%,#111c2b)] p-3 shadow-[0_28px_80px_rgba(0,0,0,.35)] sm:p-5">
      <div className="absolute left-5 top-5 z-10">
        <p className="text-[9px] font-semibold uppercase tracking-[.24em] text-violet-300">LaylaFlow headquarters</p>
        <p className="mt-1 text-xs text-slate-300">Interactive isometric floor · select a workstation</p>
      </div>
      <div className="pointer-events-none absolute right-5 top-5 z-10 hidden items-center gap-3 text-[9px] text-slate-400 sm:flex">
        <span className="flex items-center gap-1"><i className="h-1.5 w-1.5 rounded-full bg-emerald-400" /> Online / active</span>
        <span className="flex items-center gap-1"><i className="h-1.5 w-1.5 rounded-full bg-slate-500" /> Idle</span>
      </div>
      <div className="mt-12 overflow-x-auto overscroll-x-contain rounded-xl" role="region" aria-label="Scrollable virtual office floor"><svg viewBox={`0 0 960 ${sceneHeight}`} role="group" aria-label="Interactive isometric LaylaFlow virtual office floor" className="block h-auto min-w-[720px] w-full sm:min-w-0">
        <defs>
          <linearGradient id="officeFloorTop" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stopColor="#293451"/><stop offset="100%" stopColor="#151d31"/></linearGradient>
          <linearGradient id="officeGlass" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stopColor="#93c5fd" stopOpacity=".36"/><stop offset="100%" stopColor="#60a5fa" stopOpacity=".06"/></linearGradient>
          <filter id="officeShadow" x="-50%" y="-50%" width="200%" height="200%"><feGaussianBlur stdDeviation="7"/></filter>
        </defs>

        <ellipse cx={480} cy={90 + (FLOOR_COLUMNS + rows) * TILE_HEIGHT / 4 + 28} rx={Math.min(420, 260 + rows * 6)} ry={Math.min(145, 70 + rows * 3)} fill="#050816" opacity=".48" filter="url(#officeShadow)" />
        <polygon points={polygon(floor)} fill="url(#officeFloorTop)" stroke="#8190ba" strokeOpacity=".45" strokeWidth="2" />
        <polygon points={polygon([frontLeft, frontRight, [frontRight[0], frontRight[1] + 25], [frontLeft[0], frontLeft[1] + 25]])} fill="#10182a" stroke="#566487" strokeOpacity=".55" />
        <polygon points={polygon([backLeft, backRight, [backRight[0], backRight[1] + 16], [backLeft[0], backLeft[1] + 16]])} fill="#293653" opacity=".9" />

        {Array.from({ length: FLOOR_COLUMNS + 1 }, (_, x) => <line key={`col-${x}`} x1={point(x, 0, rows)[0]} y1={point(x, 0, rows)[1]} x2={point(x, rows, rows)[0]} y2={point(x, rows, rows)[1]} stroke="#94a3b8" strokeOpacity=".13" />)}
        {Array.from({ length: rows + 1 }, (_, y) => <line key={`row-${y}`} x1={point(0, y, rows)[0]} y1={point(0, y, rows)[1]} x2={point(FLOOR_COLUMNS, y, rows)[0]} y2={point(FLOOR_COLUMNS, y, rows)[1]} stroke="#94a3b8" strokeOpacity=".13" />)}

        <g aria-hidden>
          <polygon points={polygon([point(0.4, 0.4, rows), point(3.2, 0.4, rows), point(3.2, 1.8, rows), point(0.4, 1.8, rows)])} fill="#8b5cf6" fillOpacity=".08" stroke="#a78bfa" strokeOpacity=".35" />
          <polygon points={polygon([point(4.1, 0.4, rows), point(7.5, 0.4, rows), point(7.5, 1.8, rows), point(4.1, 1.8, rows)])} fill="#38bdf8" fillOpacity=".07" stroke="#7dd3fc" strokeOpacity=".3" />
          <polygon points={polygon([point(8.4, 0.4, rows), point(11.6, 0.4, rows), point(11.6, 1.8, rows), point(8.4, 1.8, rows)])} fill="#34d399" fillOpacity=".06" stroke="#6ee7b7" strokeOpacity=".3" />
          <text x={collabLabel[0]} y={collabLabel[1] + 7} fill="#c4b5fd" fontSize="10" letterSpacing="2" textAnchor="middle">COLLABORATION</text>
          <text x={operationsLabel[0]} y={operationsLabel[1] + 7} fill="#7dd3fc" fontSize="10" letterSpacing="2" textAnchor="middle">OPERATIONS</text>
          <text x={studioLabel[0]} y={studioLabel[1] + 7} fill="#6ee7b7" fontSize="10" letterSpacing="2" textAnchor="middle">STUDIO</text>
        </g>

        <g aria-hidden>
          <polygon points="260,148 352,101 352,160 260,207" fill="url(#officeGlass)" stroke="#93c5fd" strokeOpacity=".5" />
          <polygon points="352,101 380,115 380,174 352,160" fill="#3b82f6" fillOpacity=".12" stroke="#93c5fd" strokeOpacity=".4" />
          <polygon points="570,155 652,113 652,172 570,214" fill="url(#officeGlass)" stroke="#93c5fd" strokeOpacity=".4" />
          <polygon points="652,113 680,127 680,186 652,172" fill="#3b82f6" fillOpacity=".12" stroke="#93c5fd" strokeOpacity=".35" />
        </g>

        {desks.map(desk => {
          const [x, y] = point(desk.positionX + .5, desk.positionY + .5, rows)
          const presenceTone = desk.presence === 'online' ? '#34d399' : desk.presence === 'busy' ? '#fbbf24' : '#64748b'
          return (
            <g key={desk.id} role="button" tabIndex={0} aria-pressed={selectedDeskId === desk.id} aria-label={`Open ${desk.memberName}'s workstation, ${desk.role}, ${desk.presence}`} onClick={() => onSelectHuman(desk)} onKeyDown={event => handleDeskKey(event, () => onSelectHuman(desk))} className="cursor-pointer outline-none focus-visible:opacity-90">
              <ellipse cx={x} cy={y + 12} rx="36" ry="14" fill="#050816" opacity=".55" />
              <polygon points={polygon([[x - 34,y - 4],[x,y - 22],[x + 34,y - 4],[x,y + 14]])} fill="#665b9b" stroke="#c4b5fd" strokeOpacity=".7" />
              {selectedDeskId === desk.id && <polygon points={polygon([[x - 39,y - 5],[x,y - 27],[x + 39,y - 5],[x,y + 19]])} fill="none" stroke="#67e8f9" strokeWidth="2.5" strokeLinejoin="round" /> }
              <polygon points={polygon([[x - 34,y - 4],[x,y + 14],[x,y + 23],[x - 34,y + 5]])} fill="#433b70" />
              <polygon points={polygon([[x,y + 14],[x + 34,y - 4],[x + 34,y + 5],[x,y + 23]])} fill="#514784" />
              <polygon points={polygon([[x - 11,y - 19],[x + 9,y - 29],[x + 9,y - 8],[x - 11,y + 2]])} fill="#0b1426" stroke="#a5b4fc" strokeOpacity=".8" />
              <polygon points={polygon([[x - 11,y - 19],[x + 9,y - 29],[x + 9,y - 8],[x - 11,y + 2]])} fill="#8b5cf6" fillOpacity=".24" />
              <circle cx={x} cy={y - 35} r="9" fill="#f1d0b7" stroke="#fff" strokeOpacity=".5" />
              <path d={`M ${x - 13} ${y - 22} Q ${x} ${y - 36} ${x + 13} ${y - 22} L ${x + 10} ${y - 8} L ${x - 10} ${y - 8} Z`} fill="#8b5cf6" stroke="#c4b5fd" strokeOpacity=".6" />
              <circle cx={x + 23} cy={y - 31} r="4" fill={presenceTone} stroke="#0f172a" strokeWidth="2" />
              <text x={x} y={y + 38} textAnchor="middle" fill="#f8fafc" fontSize="10" fontWeight="600">{desk.memberName.slice(0, 17)}</text>
              <text x={x} y={y + 49} textAnchor="middle" fill="#94a3b8" fontSize="8">{desk.role}</text>
              {desk.departmentName && <text x={x} y={y + 60} textAnchor="middle" fill={desk.departmentColor || '#a78bfa'} fontSize="7">{desk.departmentName.slice(0, 18)}</text>}
            </g>
          )
        })}

        {agentDesks.map(desk => {
          const [x, y] = point(desk.positionX + .5, desk.positionY + .5, rows)
          const active = desk.status === 'active'
          const failed = desk.status === 'failed'
          const tone = active ? '#34d399' : failed ? '#fb7185' : '#94a3b8'
          const statusLabel = active ? 'WORKING' : failed ? 'FAILED' : desk.status === 'completed' ? 'COMPLETED' : String(desk.status).toUpperCase()
          return (
            <g key={desk.id} role="button" tabIndex={0} aria-pressed={selectedDeskId === desk.id} aria-label={`Open AI agent workstation ${desk.model || 'Agent'}, status ${desk.status}`} onClick={() => onSelectAgent(desk)} onKeyDown={event => handleDeskKey(event, () => onSelectAgent(desk))} className="cursor-pointer outline-none focus-visible:opacity-90">
              <ellipse cx={x} cy={y + 12} rx="34" ry="13" fill="#050816" opacity=".6" />
              <polygon points={polygon([[x - 32,y - 3],[x,y - 20],[x + 32,y - 3],[x,y + 14]])} fill="#33466a" stroke={tone} strokeOpacity=".9" />
              {selectedDeskId === desk.id && <polygon points={polygon([[x - 37,y - 4],[x,y - 25],[x + 37,y - 4],[x,y + 19]])} fill="none" stroke="#67e8f9" strokeWidth="2.5" strokeLinejoin="round" /> }
              <polygon points={polygon([[x - 32,y - 3],[x,y + 14],[x,y + 22],[x - 32,y + 5]])} fill="#1e2d49" />
              <polygon points={polygon([[x,y + 14],[x + 32,y - 3],[x + 32,y + 5],[x,y + 22]])} fill="#273958" />
              <rect x={x - 10} y={y - 30} width="20" height="17" rx="3" fill="#0b1426" stroke={tone} strokeWidth="1.5" />
              <circle cx={x - 4} cy={y - 23} r="1.7" fill={tone} />
              <circle cx={x + 4} cy={y - 23} r="1.7" fill={tone} />
              <path d={`M ${x - 5} ${y - 18} Q ${x} ${y - 14} ${x + 5} ${y - 18}`} fill="none" stroke={tone} strokeWidth="1.3" />
              {active && <circle cx={x + 21} cy={y - 28} r="5" fill={tone} opacity=".9"><animate attributeName="r" values="4;7;4" dur="1.8s" repeatCount="indefinite" /></circle>}
              <text x={x} y={y + 36} textAnchor="middle" fill="#f8fafc" fontSize="9" fontWeight="600">{(desk.model || 'AI Agent').slice(0, 16)}</text>
              <text x={x} y={y + 47} textAnchor="middle" fill={tone} fontSize="8">{statusLabel}</text>
              {desk.departmentName && <text x={x} y={y + 58} textAnchor="middle" fill={desk.departmentColor || '#a78bfa'} fontSize="7">{desk.departmentName.slice(0, 18)}</text>}
            </g>
          )
        })}
        <g aria-hidden>
          <polygon points={polygon([point(4.5, rows - 1.6, rows), point(7.5, rows - 1.6, rows), point(7.5, rows - .4, rows), point(4.5, rows - .4, rows)])} fill="#0ea5e9" fillOpacity=".08" stroke="#7dd3fc" strokeOpacity=".45" strokeDasharray="4 4" />
          <text x={huddleLabel[0]} y={huddleLabel[1] + 4} textAnchor="middle" fill="#7dd3fc" fontSize="9" letterSpacing="2">TEAM HUDDLE</text>
        </g>
      </svg></div>
      <div className="absolute bottom-4 left-5 right-5 flex flex-wrap items-center justify-between gap-2 text-[10px] text-slate-400">
        <span>{desks.length} team workstations · {agentDesks.length} AI workstations</span>
        <span className="text-violet-300">Select a desk to inspect its live workspace</span>
      </div>
    </div>
  )
}

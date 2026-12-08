'use client'

import { useState } from 'react'
import { useAppStore } from '@/lib/store'
import { AppPage } from '@/lib/types'
import { cn } from '@/lib/utils'
import { ScrollArea } from '@/components/ui/scroll-area'
import {
  Building2,
  ChevronLeft,
  ChevronRight,
  FolderKanban,
  KeySquare,
  LayoutDashboard,
  PanelLeft,
  Plug,
  Server,
  Settings,
  Network,
  Zap,
  Shapes,
  Bot,
} from 'lucide-react'

interface CanvasNavItem {
  page: AppPage
  label: string
  icon: React.ElementType
  privileged?: boolean
}

interface CanvasNavGroup {
  items: CanvasNavItem[]
}

const CANVAS_GROUPS: CanvasNavGroup[] = [
  {
    items: [
      { page: 'canvas', label: 'Canvas', icon: Network },
      { page: 'dashboard', label: 'Dashboard', icon: LayoutDashboard },
      { page: 'office', label: 'Virtual Office', icon: Building2 },
      { page: 'project', label: 'Projects', icon: FolderKanban },
    ],
  },
  {
    items: [
      { page: 'agent-playground', label: 'AI Agent', icon: Bot },
      { page: 'automation-hub', label: 'Actions', icon: Shapes },
      { page: 'webhooks', label: 'Triggers', icon: Zap },
      { page: 'integrations', label: 'Integrations', icon: Plug },
    ],
  },
  {
    items: [
      { page: 'mcp-servers', label: 'MCP Servers', icon: Server, privileged: true },
      { page: 'api-tokens', label: 'API Tokens', icon: KeySquare, privileged: true },
      { page: 'org-settings', label: 'Settings', icon: Settings },
    ],
  },
]

interface CanvasSidebarProps {
  dashboardSidebarVisible: boolean
  onToggleDashboardSidebar: () => void
}

export function CanvasSidebar({ dashboardSidebarVisible, onToggleDashboardSidebar }: CanvasSidebarProps) {
  const [collapsed, setCollapsed] = useState(false)
  const currentPage = useAppStore(state => state.currentPage)
  const navigate = useAppStore(state => state.navigate)
  const user = useAppStore(state => state.user)
  const isPrivileged = user?.role === 'owner' || user?.role === 'admin'
  const visibleGroups = CANVAS_GROUPS.map(group => ({
    ...group,
    items: group.items.filter(item => !item.privileged || isPrivileged),
  })).filter(group => group.items.length > 0)

  const toggleCanvasSidebar = () => setCollapsed(value => !value)

  return (
    <aside
      className={cn(
        'relative z-20 flex h-full shrink-0 flex-col overflow-hidden bg-gradient-to-b from-[#0f1b33] via-[#0d182e] to-[#0a1326] text-white transition-[width] duration-200',
        collapsed ? 'w-[72px]' : 'w-[196px]'
      )}
      aria-label="Canvas workspace navigation"
      data-testid="canvas-sidebar"
      data-sidebar-state={collapsed ? 'collapsed' : 'expanded'}
    >
      {/* Logo: the LaylaFlow mark with the name under it. */}
      <div className={cn('relative shrink-0 px-5 pb-5 pt-6', collapsed && 'flex justify-center px-2')}>
        <div className={cn('flex flex-col gap-2', collapsed && 'items-center')}>
          <LogoMark />
          {!collapsed && <span className="text-[24px] font-bold leading-none tracking-tight">LaylaFlow</span>}
        </div>
        <div className={cn('absolute right-2 top-2 flex items-center gap-0.5', collapsed && 'static mt-3 flex-col')}>
          <button type="button" onClick={onToggleDashboardSidebar} aria-label={dashboardSidebarVisible ? 'Hide dashboard sidebar' : 'Show dashboard sidebar'} aria-expanded={dashboardSidebarVisible} title={dashboardSidebarVisible ? 'Hide dashboard sidebar' : 'Show dashboard sidebar'} className={cn('flex h-7 w-7 items-center justify-center rounded-md transition-colors', dashboardSidebarVisible ? 'bg-blue-500/25 text-blue-200' : 'text-slate-500 hover:bg-white/[0.08] hover:text-white')}>
            <PanelLeft className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
          <button type="button" onClick={toggleCanvasSidebar} aria-label={collapsed ? 'Expand Canvas sidebar' : 'Collapse Canvas sidebar'} title={collapsed ? 'Expand Canvas sidebar' : 'Collapse Canvas sidebar'} className="flex h-7 w-7 items-center justify-center rounded-md text-slate-500 transition-colors hover:bg-white/[0.08] hover:text-white">
            {collapsed ? <ChevronRight className="h-3.5 w-3.5" /> : <ChevronLeft className="h-3.5 w-3.5" />}
          </button>
        </div>
      </div>
      <div className="mx-5 border-b border-white/[0.1]" />

      <ScrollArea className="min-h-0 flex-1 overflow-hidden px-3 pb-3 pt-5">
        <nav className="flex flex-col" aria-label="Canvas features">
          {visibleGroups.map((group, index) => (
            <section key={group.items[0]?.page ?? index} className="flex flex-col gap-1.5">
              {group.items.map(item => {
                const Icon = item.icon
                const active = currentPage === item.page
                return (
                  <button
                    key={item.page}
                    type="button"
                    onClick={() => navigate(item.page)}
                    aria-current={active ? 'page' : undefined}
                    aria-label={item.page === 'dashboard' ? 'Return to dashboard' : item.label}
                    title={collapsed ? item.label : undefined}
                    className={cn(
                      'flex h-11 w-full items-center gap-3 rounded-xl px-3 text-[15px] font-medium transition-colors',
                      collapsed && 'justify-center px-0',
                      active
                        ? 'bg-gradient-to-r from-[#1b6fd8] to-[#2a86ee] text-white shadow-[0_8px_20px_-8px_rgba(37,128,235,0.7)]'
                        : 'text-slate-200 hover:bg-white/[0.07] hover:text-white'
                    )}
                  >
                    <Icon className="h-[19px] w-[19px] shrink-0 text-white/90" aria-hidden="true" />
                    {!collapsed && <span className="min-w-0 flex-1 truncate text-left">{item.label}</span>}
                  </button>
                )
              })}
              {index < visibleGroups.length - 1 && <div className="mx-2 my-3 border-b border-white/[0.1]" />}
            </section>
          ))}
        </nav>
      </ScrollArea>

      {/* Bottom: the promise, over a soft wave. */}
      {!collapsed && (
        <div className="relative h-[190px] shrink-0 overflow-hidden" data-testid="canvas-sidebar-promo">
          <WaveArt />
          <div className="relative px-6 pt-8">
            <Zap className="mb-2 h-6 w-6 fill-amber-400 text-amber-400" aria-hidden="true" />
            <p className="text-[17px] font-semibold leading-[1.3] text-white">AI that asks<br />before it acts</p>
          </div>
        </div>
      )}
    </aside>
  )
}

/** The LaylaFlow mark: two slanted strokes in a blue-to-cyan gradient. */
function LogoMark() {
  return (
    <svg width="44" height="40" viewBox="0 0 44 40" aria-hidden="true" data-testid="laylaflow-mark">
      <defs>
        <linearGradient id="ll-a" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor="#38bdf8" /><stop offset="1" stopColor="#2563eb" /></linearGradient>
        <linearGradient id="ll-b" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stopColor="#2563eb" /><stop offset="1" stopColor="#22d3ee" /></linearGradient>
      </defs>
      <path d="M10 2 h7 l-7 26 h12 l-2 7 H1 Z" fill="url(#ll-a)" />
      <path d="M27 2 h7 l-7 26 h12 l-2 7 H18 Z" fill="url(#ll-b)" opacity="0.95" />
    </svg>
  )
}

/** Flowing lines along the bottom of the nav. */
function WaveArt() {
  return (
    <svg className="pointer-events-none absolute inset-0 h-full w-full" viewBox="0 0 196 190" preserveAspectRatio="none" aria-hidden="true">
      <defs>
        <linearGradient id="wave-fill" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stopColor="#1d4ed8" stopOpacity="0.55" /><stop offset="1" stopColor="#06b6d4" stopOpacity="0.35" /></linearGradient>
        <linearGradient id="wave-line" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stopColor="#6366f1" /><stop offset="0.5" stopColor="#38bdf8" /><stop offset="1" stopColor="#22d3ee" /></linearGradient>
        <radialGradient id="wave-glow" cx="0.15" cy="0.25" r="0.8"><stop offset="0" stopColor="#1e3a8a" stopOpacity="0.55" /><stop offset="1" stopColor="#0a1326" stopOpacity="0" /></radialGradient>
      </defs>
      <rect width="196" height="190" fill="url(#wave-glow)" />
      <path d="M0 160 C 50 120, 90 175, 140 140 S 196 120, 196 120 V190 H0 Z" fill="url(#wave-fill)" />
      {Array.from({ length: 9 }).map((_, i) => (
        <path key={i} d={`M0 ${150 + i * 4} C 50 ${112 + i * 5}, 95 ${170 + i * 3}, 140 ${134 + i * 4} S 196 ${112 + i * 4}, 196 ${112 + i * 4}`} fill="none" stroke="url(#wave-line)" strokeWidth="0.8" strokeOpacity={0.75 - i * 0.06} />
      ))}
    </svg>
  )
}

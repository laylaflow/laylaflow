'use client'

import { useState } from 'react'
import { useAppStore } from '@/lib/store'
import { AppPage } from '@/lib/types'
import { cn } from '@/lib/utils'
import { ScrollArea } from '@/components/ui/scroll-area'
import {
  ArrowLeft,
  BookOpen,
  Braces,
  ChevronLeft,
  ChevronRight,
  Database,
  KeyRound,
  KeySquare,
  MessageSquare,
  PlayCircle,
  Plug,
  Workflow,
  PanelLeft,
} from 'lucide-react'

interface CanvasNavItem {
  page: AppPage
  label: string
  icon: React.ElementType
  privileged?: boolean
}

const CANVAS_NAV: CanvasNavItem[] = [
  { page: 'canvas', label: 'Workflow Canvas', icon: Workflow },
  { page: 'mcp-servers', label: 'MCP Servers', icon: Plug, privileged: true },
  { page: 'knowledge-base', label: 'Knowledge Base', icon: BookOpen },
  { page: 'data-stores', label: 'Data Stores', icon: Database },
  { page: 'variables', label: 'Variables', icon: Braces },
  { page: 'execution-history', label: 'Executions', icon: PlayCircle },
  { page: 'conversations', label: 'Conversations', icon: MessageSquare },
  { page: 'credentials', label: 'Credentials', icon: KeyRound },
  { page: 'api-tokens', label: 'API Tokens', icon: KeySquare, privileged: true },
]

const ICON_STYLES: Record<string, string> = {
  canvas: 'bg-sky-400/15 text-sky-300',
  'mcp-servers': 'bg-indigo-400/15 text-indigo-300',
  'knowledge-base': 'bg-cyan-400/15 text-cyan-300',
  'data-stores': 'bg-blue-400/15 text-blue-300',
  variables: 'bg-teal-400/15 text-teal-300',
  'execution-history': 'bg-amber-400/15 text-amber-300',
  conversations: 'bg-emerald-400/15 text-emerald-300',
  credentials: 'bg-orange-400/15 text-orange-300',
  'api-tokens': 'bg-violet-400/15 text-violet-300',
}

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
  const visibleItems = CANVAS_NAV.filter(item => !item.privileged || isPrivileged)

  const toggleCanvasSidebar = () => setCollapsed(value => !value)

  return (
    <aside
      className={cn(
        'relative z-20 flex h-full shrink-0 flex-col overflow-hidden border-r border-slate-800 bg-[#111827] text-white shadow-xl transition-[width] duration-200',
        collapsed ? 'w-[68px]' : 'w-[248px]'
      )}
      aria-label="Canvas workspace navigation"
      data-testid="canvas-sidebar"
      data-sidebar-state={collapsed ? 'collapsed' : 'expanded'}
    >
      <div className={cn('flex h-16 shrink-0 items-center border-b border-white/10 px-3', collapsed ? 'justify-center' : 'justify-between')}>
        <div className="flex min-w-0 items-center gap-2.5">
          <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-sky-500/15 text-sky-300 ring-1 ring-inset ring-sky-400/20">
            <Workflow className="h-5 w-5" aria-hidden="true" />
          </span>
          {!collapsed && (
            <div className="min-w-0">
              <p className="truncate text-sm font-semibold tracking-wide">Canvas</p>
              <p className="truncate text-[10px] text-slate-400">Workflow workspace</p>
            </div>
          )}
          {!collapsed && (
            <button type="button" onClick={onToggleDashboardSidebar} aria-label={dashboardSidebarVisible ? 'Hide dashboard sidebar' : 'Show dashboard sidebar'} aria-expanded={dashboardSidebarVisible} title={dashboardSidebarVisible ? 'Hide dashboard sidebar' : 'Show dashboard sidebar'} className={cn('ml-auto flex h-8 w-8 shrink-0 items-center justify-center rounded-lg transition-colors', dashboardSidebarVisible ? 'bg-sky-500/20 text-sky-200' : 'text-slate-400 hover:bg-white/[0.08] hover:text-white')}>
              <PanelLeft className="h-4 w-4" aria-hidden="true" />
            </button>
          )}
          {collapsed && (
            <button type="button" onClick={onToggleDashboardSidebar} aria-label={dashboardSidebarVisible ? 'Hide dashboard sidebar' : 'Show dashboard sidebar'} aria-expanded={dashboardSidebarVisible} title={dashboardSidebarVisible ? 'Hide dashboard sidebar' : 'Show dashboard sidebar'} className={cn('absolute right-1 top-[4.5rem] z-30 flex h-8 w-8 items-center justify-center rounded-lg', dashboardSidebarVisible ? 'bg-sky-500/20 text-sky-200' : 'text-slate-400 hover:bg-white/[0.08] hover:text-white')}>
              <PanelLeft className="h-4 w-4" aria-hidden="true" />
            </button>
          )}
        </div>
      </div>

      <div className={cn('shrink-0 border-b border-white/10 p-2', collapsed && 'flex justify-center')}>
        <button
          type="button"
          onClick={() => navigate('dashboard')}
          className={cn(
            'flex min-h-9 w-full items-center gap-2.5 rounded-lg px-2.5 text-xs font-medium text-slate-300 transition-colors hover:bg-white/[0.08] hover:text-white',
            collapsed && 'w-10 justify-center px-0'
          )}
          aria-label="Return to dashboard"
          title={collapsed ? 'Return to dashboard' : undefined}
        >
          <ArrowLeft className="h-4 w-4 shrink-0" aria-hidden="true" />
          {!collapsed && <span>Return to Dashboard</span>}
        </button>
      </div>

      <div className="px-3 pb-1 pt-4">
        {!collapsed && <p className="text-[9px] font-semibold uppercase tracking-[0.16em] text-slate-500">Workspace tools</p>}
      </div>

      <ScrollArea className="min-h-0 flex-1 overflow-hidden px-2 pb-3">
        <nav className="flex flex-col gap-1" aria-label="Canvas features">
          {visibleItems.map(item => {
            const Icon = item.icon
            const active = currentPage === item.page
            return (
              <button
                key={item.page}
                type="button"
                onClick={() => navigate(item.page)}
                aria-current={active ? 'page' : undefined}
                title={collapsed ? item.label : undefined}
                className={cn(
                  'flex min-h-10 w-full items-center gap-2.5 rounded-xl px-2 text-xs font-medium transition-colors',
                  collapsed && 'justify-center px-0',
                  active ? 'bg-[#29234B] text-white shadow-sm' : 'text-slate-300 hover:bg-white/[0.07] hover:text-white'
                )}
              >
                <span className={cn('flex h-7 w-7 shrink-0 items-center justify-center rounded-lg ring-1 ring-inset ring-white/5', ICON_STYLES[item.page] || 'bg-slate-500/15 text-slate-300')}>
                  <Icon className="h-4 w-4" aria-hidden="true" />
                </span>
                {!collapsed && <span className="min-w-0 flex-1 truncate text-left">{item.label}</span>}
              </button>
            )
          })}
        </nav>
      </ScrollArea>

      <div className="shrink-0 border-t border-white/10 p-2">
        <button
          type="button"
          onClick={toggleCanvasSidebar}
          className={cn(
            'flex min-h-9 w-full items-center gap-2 rounded-lg px-2.5 text-xs text-slate-400 transition-colors hover:bg-white/[0.07] hover:text-white',
            collapsed && 'justify-center px-0'
          )}
          aria-label={collapsed ? 'Expand Canvas sidebar' : 'Collapse Canvas sidebar'}
          title={collapsed ? 'Expand Canvas sidebar' : 'Collapse Canvas sidebar'}
        >
          {collapsed ? <ChevronRight className="h-4 w-4" /> : <ChevronLeft className="h-4 w-4" />}
          {!collapsed && <span>Collapse sidebar</span>}
        </button>
      </div>
    </aside>
  )
}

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
  Building2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Database,
  FolderKanban,
  KeyRound,
  KeySquare,
  LayoutDashboard,
  MessageSquare,
  PanelLeft,
  PlayCircle,
  Plug,
  Settings,
  Sparkles,
  Workflow,
  Zap,
  Webhook,
  Bot,
} from 'lucide-react'

interface CanvasNavItem {
  page: AppPage
  label: string
  icon: React.ElementType
  privileged?: boolean
}

interface CanvasNavGroup {
  label: string
  items: CanvasNavItem[]
}

const CANVAS_GROUPS: CanvasNavGroup[] = [
  {
    label: 'Workspace',
    items: [
      { page: 'canvas', label: 'Canvas', icon: Workflow },
      { page: 'dashboard', label: 'Dashboard', icon: LayoutDashboard },
      { page: 'office', label: 'Virtual Office', icon: Building2 },
      { page: 'project', label: 'Projects', icon: FolderKanban },
    ],
  },
  {
    label: 'Build',
    items: [
      { page: 'agent-playground', label: 'AI Agent', icon: Bot },
      { page: 'automation-hub', label: 'Actions', icon: Zap },
      { page: 'webhooks', label: 'Triggers', icon: Webhook },
      { page: 'integrations', label: 'Integrations', icon: Plug },
    ],
  },
  {
    label: 'Connections',
    items: [
      { page: 'mcp-servers', label: 'MCP Servers', icon: Plug, privileged: true },
      { page: 'api-tokens', label: 'API Tokens', icon: KeySquare, privileged: true },
      { page: 'credentials', label: 'Credentials', icon: KeyRound },
    ],
  },
  {
    label: 'Resources',
    items: [
      { page: 'knowledge-base', label: 'Knowledge Base', icon: BookOpen },
      { page: 'data-stores', label: 'Data Stores', icon: Database },
      { page: 'variables', label: 'Variables', icon: Braces },
      { page: 'execution-history', label: 'Executions', icon: PlayCircle },
      { page: 'conversations', label: 'Conversations', icon: MessageSquare },
    ],
  },
  {
    label: 'Preferences',
    items: [{ page: 'org-settings', label: 'Settings', icon: Settings }],
  },
]

const ICON_STYLES: Record<string, string> = {
  canvas: 'text-sky-300',
  dashboard: 'text-slate-300',
  office: 'text-slate-300',
  project: 'text-slate-300',
  'agent-playground': 'text-slate-300',
  'automation-hub': 'text-slate-300',
  webhooks: 'text-slate-300',
  integrations: 'text-slate-300',
  'mcp-servers': 'text-slate-300',
  'api-tokens': 'text-slate-300',
  credentials: 'text-slate-300',
  'knowledge-base': 'text-slate-300',
  'data-stores': 'text-slate-300',
  variables: 'text-slate-300',
  'execution-history': 'text-slate-300',
  conversations: 'text-slate-300',
  'org-settings': 'text-slate-300',
}

interface CanvasSidebarProps {
  dashboardSidebarVisible: boolean
  onToggleDashboardSidebar: () => void
}

export function CanvasSidebar({ dashboardSidebarVisible, onToggleDashboardSidebar }: CanvasSidebarProps) {
  const [collapsed, setCollapsed] = useState(false)
  const [openGroups, setOpenGroups] = useState<Record<string, boolean>>({})
  const currentPage = useAppStore(state => state.currentPage)
  const navigate = useAppStore(state => state.navigate)
  const user = useAppStore(state => state.user)
  const isPrivileged = user?.role === 'owner' || user?.role === 'admin'
  const visibleGroups = CANVAS_GROUPS.map(group => ({
    ...group,
    items: group.items.filter(item => !item.privileged || isPrivileged),
  })).filter(group => group.items.length > 0)

  const toggleCanvasSidebar = () => setCollapsed(value => !value)
  const toggleGroup = (label: string) => setOpenGroups(current => ({ ...current, [label]: !(current[label] ?? true) }))

  return (
    <aside
      className={cn(
        'relative z-20 flex h-full shrink-0 flex-col overflow-hidden border-r border-slate-800/80 bg-[#111a2e] text-white transition-[width] duration-200',
        collapsed ? 'w-[68px]' : 'w-[184px]'
      )}
      aria-label="Canvas workspace navigation"
      data-testid="canvas-sidebar"
      data-sidebar-state={collapsed ? 'collapsed' : 'expanded'}
    >
      <div className={cn('flex h-[122px] shrink-0 flex-col justify-center border-b border-white/10 px-4', collapsed && 'items-center px-2')}>
        <div className="flex items-center gap-2.5">
          <span className="relative flex h-9 w-9 shrink-0 items-center justify-center">
            <span className="absolute left-[7px] top-[3px] h-7 w-2.5 -skew-x-[18deg] rounded-sm bg-gradient-to-b from-cyan-300 to-blue-500" />
            <span className="absolute left-[19px] top-[3px] h-7 w-2.5 -skew-x-[18deg] rounded-sm bg-gradient-to-b from-blue-500 to-indigo-600" />
          </span>
          {!collapsed && <span className="text-[19px] font-semibold tracking-tight">LaylaFlow</span>}
          {!collapsed && (
            <button type="button" onClick={onToggleDashboardSidebar} aria-label={dashboardSidebarVisible ? 'Hide dashboard sidebar' : 'Show dashboard sidebar'} aria-expanded={dashboardSidebarVisible} title={dashboardSidebarVisible ? 'Hide dashboard sidebar' : 'Show dashboard sidebar'} className={cn('ml-auto flex h-7 w-7 shrink-0 items-center justify-center rounded-md transition-colors', dashboardSidebarVisible ? 'bg-blue-500/25 text-blue-200' : 'text-slate-400 hover:bg-white/[0.08] hover:text-white')}>
              <PanelLeft className="h-4 w-4" aria-hidden="true" />
            </button>
          )}
        </div>
        {collapsed && (
          <button type="button" onClick={onToggleDashboardSidebar} aria-label={dashboardSidebarVisible ? 'Hide dashboard sidebar' : 'Show dashboard sidebar'} aria-expanded={dashboardSidebarVisible} title={dashboardSidebarVisible ? 'Hide dashboard sidebar' : 'Show dashboard sidebar'} className="absolute right-1 top-[4.5rem] z-30 flex h-7 w-7 items-center justify-center rounded-md text-slate-300 hover:bg-white/[0.08]">
            <PanelLeft className="h-4 w-4" aria-hidden="true" />
          </button>
        )}
      </div>

      <ScrollArea className="min-h-0 flex-1 overflow-hidden px-2 pb-3 pt-3">
        <nav className="flex flex-col gap-3" aria-label="Canvas features">
          {visibleGroups.map(group => {
            const groupOpen = openGroups[group.label] ?? true
            const holdsActivePage = group.items.some(item => item.page === currentPage)
            return (
              <section key={group.label} className="flex flex-col gap-1">
                {!collapsed && (
                  <button
                    type="button"
                    onClick={() => toggleGroup(group.label)}
                    aria-expanded={groupOpen || holdsActivePage}
                    className="flex h-6 items-center justify-between px-2 text-left text-[9px] font-semibold uppercase tracking-[0.15em] text-slate-500 hover:text-slate-300"
                  >
                    {group.label}
                    <ChevronDown className={cn('h-3 w-3 transition-transform', !groupOpen && !holdsActivePage && '-rotate-90')} />
                  </button>
                )}
                {(groupOpen || holdsActivePage || collapsed) && group.items.map(item => {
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
                        'flex min-h-10 w-full items-center gap-2.5 rounded-lg px-2.5 text-[12px] font-medium transition-colors',
                        collapsed && 'justify-center px-0',
                        active ? 'bg-[#1763b7] text-white shadow-[0_4px_14px_rgba(23,99,183,0.28)]' : 'text-slate-300 hover:bg-white/[0.07] hover:text-white'
                      )}
                    >
                      <Icon className={cn('h-[17px] w-[17px] shrink-0', active ? 'text-white' : ICON_STYLES[item.page])} aria-hidden="true" />
                      {!collapsed && <span className="min-w-0 flex-1 truncate text-left">{item.label}</span>}
                    </button>
                  )
                })}
                {group.label !== 'Preferences' && !collapsed && <div className="mx-2 mt-1 border-b border-white/[0.08]" />}
              </section>
            )
          })}
        </nav>
      </ScrollArea>

      {!collapsed && (
        <div className="shrink-0 border-t border-white/10 px-4 py-5">
          <div className="mb-2 flex items-center gap-2 text-amber-300">
            <Zap className="h-4 w-4 fill-current" />
            <Sparkles className="h-3.5 w-3.5 text-cyan-300" />
          </div>
          <p className="text-[12px] font-medium leading-[1.45] text-slate-200">AI that asks before it acts</p>
        </div>
      )}

      <div className={cn('shrink-0 border-t border-white/10 p-2', collapsed && 'flex justify-center')}>
        <button
          type="button"
          onClick={toggleCanvasSidebar}
          className={cn('flex min-h-9 w-full items-center gap-2 rounded-lg px-2.5 text-xs text-slate-400 transition-colors hover:bg-white/[0.07] hover:text-white', collapsed && 'justify-center px-0')}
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

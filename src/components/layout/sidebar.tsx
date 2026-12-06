'use client'

import Image from 'next/image'
import { useState } from 'react'
import { useAppStore } from '@/lib/store'
import { AppPage } from '@/lib/types'
import { cn } from '@/lib/utils'
import { 
  LayoutDashboard, Workflow, PlayCircle, Puzzle, Database, KeyRound, BookOpen, 
  Settings, User, ChevronLeft, ChevronRight, ChevronDown, FolderOpen, Rocket, MessageSquare, ShieldCheck, Bot, KeySquare, Gauge, Plug, Brain, Route, ShieldHalf, GitBranch, Activity, ScanSearch, Building2
} from 'lucide-react'
import { Inbox, Braces } from 'lucide-react'
import { usePlatformOperator } from '@/lib/use-platform-operator'
import { motion, AnimatePresence } from 'framer-motion'
import { toast } from 'sonner'
import { Separator } from '@/components/ui/separator'
import { Badge } from '@/components/ui/badge'
import { pendingBadgeLabel } from '@/lib/mcp-tool-rows'
import { usePendingMcpRuns } from '@/lib/use-pending-mcp-runs'
import { usePendingMemorySuggestions } from '@/lib/use-pending-memory-suggestions'
import { usePendingMcpRequests } from '@/lib/use-pending-mcp-requests'
import { ScrollArea } from '@/components/ui/scroll-area'
import { useI18n } from '@/lib/i18n/provider'

interface NavItem {
  page: AppPage
  label: string
  icon: React.ElementType
  badge?: string | number
  badgeColor?: string
}

interface NavSection {
  id: string
  label: string
  items: NavItem[]
}

// localStorage key for the collapse state of the four nav groups.
const COLLAPSED_GROUPS_KEY = 'laylaflow.sidebar.collapsedGroups'

// The sidebar is organised into four collapsible groups so the ~20 destinations
// stay scannable instead of one long flat list. Every destination appears in
// exactly one group.
const WORKSPACE_NAV: NavItem[] = [
  { page: 'dashboard', label: 'Dashboard', icon: LayoutDashboard },
  { page: 'office', label: 'Virtual Office', icon: Building2 },
  { page: 'project', label: 'Projects', icon: FolderOpen },
]

const BUILD_NAV: NavItem[] = [
  { page: 'canvas', label: 'Canvas', icon: Workflow },
  { page: 'automation-hub', label: 'Automation Platform', icon: Rocket },
  { page: 'integrations', label: 'Integrations', icon: Puzzle },
  { page: 'mcp-servers', label: 'MCP Servers', icon: Plug },
  { page: 'knowledge-base', label: 'Knowledge Base', icon: BookOpen },
  { page: 'data-stores', label: 'Data Stores', icon: Database },
  { page: 'variables', label: 'Variables', icon: Braces },
  { page: 'git-sync', label: 'Git Sync', icon: GitBranch },
]

const AI_GOVERNANCE_NAV: NavItem[] = [
  { page: 'agent-playground', label: 'AI Agent', icon: Bot },
  { page: 'ai-operations', label: 'AI Operations', icon: Activity },
  { page: 'approval-inbox', label: 'Approvals', icon: ShieldCheck },
  { page: 'agent-memory', label: 'Agent Memory', icon: Brain },
  { page: 'ai-model-policy', label: 'Model Policy', icon: Route },
  { page: 'agent-tool-policy', label: 'Agent Tool Policy', icon: ShieldHalf },
  { page: 'ai-governance', label: 'AI Governance', icon: Gauge },
  { page: 'workflow-governance', label: 'Workflow Governance', icon: ScanSearch },
]

const SETTINGS_NAV: NavItem[] = [
  { page: 'execution-history', label: 'Executions', icon: PlayCircle },
  { page: 'conversations', label: 'Conversations', icon: MessageSquare },
  { page: 'credentials', label: 'Credentials', icon: KeyRound },
  { page: 'api-tokens', label: 'API Tokens', icon: KeySquare },
  { page: 'org-settings', label: 'Organization', icon: Settings },
  { page: 'profile', label: 'Profile', icon: User },
]

// Each destination has a stable brand colour so users can scan the sidebar by icon.
const NAV_ICON_STYLES: Partial<Record<AppPage, string>> = {
  dashboard: 'bg-violet-500/15 text-violet-300 ring-violet-400/20',
  canvas: 'bg-sky-500/15 text-sky-300 ring-sky-400/20',
  office: 'bg-teal-500/15 text-teal-300 ring-teal-400/20',
  'execution-history': 'bg-amber-500/15 text-amber-300 ring-amber-400/20',
  'ai-operations': 'bg-cyan-500/15 text-cyan-300 ring-cyan-400/20',
  'approval-inbox': 'bg-rose-500/15 text-rose-300 ring-rose-400/20',
  'agent-playground': 'bg-fuchsia-500/15 text-fuchsia-300 ring-fuchsia-400/20',
  'api-tokens': 'bg-orange-500/15 text-orange-300 ring-orange-400/20',
  'mcp-servers': 'bg-indigo-500/15 text-indigo-300 ring-indigo-400/20',
  'ai-governance': 'bg-purple-500/15 text-purple-300 ring-purple-400/20',
  'workflow-governance': 'bg-lime-500/15 text-lime-300 ring-lime-400/20',
  'agent-memory': 'bg-pink-500/15 text-pink-300 ring-pink-400/20',
  'ai-model-policy': 'bg-blue-500/15 text-blue-300 ring-blue-400/20',
  'agent-tool-policy': 'bg-red-500/15 text-red-300 ring-red-400/20',
  project: 'bg-sky-500/15 text-sky-300 ring-sky-400/20',
  'automation-hub': 'bg-orange-500/15 text-orange-300 ring-orange-400/20',
  conversations: 'bg-emerald-500/15 text-emerald-300 ring-emerald-400/20',
  integrations: 'bg-violet-500/15 text-violet-300 ring-violet-400/20',
  credentials: 'bg-amber-500/15 text-amber-300 ring-amber-400/20',
  'knowledge-base': 'bg-cyan-500/15 text-cyan-300 ring-cyan-400/20',
  'data-stores': 'bg-blue-500/15 text-blue-300 ring-blue-400/20',
  variables: 'bg-teal-500/15 text-teal-300 ring-teal-400/20',
  'git-sync': 'bg-slate-500/15 text-slate-300 ring-slate-400/20',
  'org-settings': 'bg-slate-500/15 text-slate-300 ring-slate-400/20',
  profile: 'bg-teal-500/15 text-teal-300 ring-teal-400/20',
}

const ALL_NAV_SECTIONS = [
  { id: 'workspace', label: 'Workspace', items: WORKSPACE_NAV },
  { id: 'build', label: 'Build', items: BUILD_NAV },
  { id: 'ai-governance', label: 'AI & Governance', items: AI_GOVERNANCE_NAV },
  { id: 'settings', label: 'Settings', items: SETTINGS_NAV },
]

function NavItemButton({ item, collapsed }: { key?: React.Key; item: NavItem; collapsed: boolean }) {
  const { t } = useI18n()
  const label = t(`nav.${item.page}`, undefined, item.label)
  const currentPage = useAppStore(s => s.currentPage)
  const navigate = useAppStore(s => s.navigate)
  const setSidebarOpen = useAppStore(s => s.setSidebarOpen)
  const selectedWorkflowId = useAppStore(s => s.selectedWorkflowId)
  const user = useAppStore(s => s.user)
  const stats = useAppStore(s => s.stats)
  const integrations = useAppStore(s => s.integrations)
  const isReviewer = user?.role === 'owner' || user?.role === 'admin'
  // Only the MCP Servers item asks, and only for people who can review. Re-checked when the page changes.
  const pendingMcp = usePendingMcpRequests(item.page === 'mcp-servers' && isReviewer, currentPage)
  const pendingMemory = usePendingMemorySuggestions(item.page === 'agent-memory' && Boolean(user), currentPage)
  const pendingRuns = usePendingMcpRuns(item.page === 'approval-inbox' && isReviewer, currentPage)
  if ((item.page === 'git-sync' || item.page === 'approval-inbox' || item.page === 'api-tokens' || item.page === 'mcp-servers' || item.page === 'ai-governance' || item.page === 'agent-tool-policy' || item.page === 'ai-model-policy') && user?.role !== 'owner' && user?.role !== 'admin') return null
  const dynamicBadge = item.page === 'execution-history' ? (stats.totalExecutions || undefined) : item.page === 'integrations' ? (integrations.length || undefined) : item.badge
  const pendingLabel = item.page === 'mcp-servers' ? pendingBadgeLabel(pendingMcp.count) : item.page === 'approval-inbox' ? pendingBadgeLabel(pendingRuns.count) : item.page === 'agent-memory' ? pendingBadgeLabel(pendingMemory) : undefined
  const isActive = currentPage === item.page
  const Icon = item.icon

  const handleClick = async () => {
    if (item.page === 'canvas' && !selectedWorkflowId) {
      // The canvas edits one workflow. With none selected, open the latest one, or start a new one.
      const state = useAppStore.getState()
      if (state.workflows.length > 0) {
        state.selectWorkflow(state.workflows[0].id)
      } else {
        const projectId = await state.ensureProject()
        if (!projectId) {
          toast.error('Could not create your workspace. Check your connection and try again.')
          return
        }
        const loaded = useAppStore.getState().workflows
        if (loaded.length > 0) {
          state.selectWorkflow(loaded[0].id)
        } else {
          const name = window.prompt('Name your first workflow', 'New Workflow')?.trim()
          if (!name) return
          const workflow = await state.createWorkflow(projectId, name)
          if (!workflow) return
        }
      }
    }
    navigate(item.page)
    // On narrow viewports, dismiss the drawer after selecting a destination.
    if (typeof window !== 'undefined' && window.matchMedia('(max-width: 1023px)').matches) {
      setSidebarOpen(false)
    }
  }

  return (
    <button
      key={item.page}
      onClick={handleClick}
      className={cn(
        'flex min-h-9 items-center gap-2.5 rounded-xl text-xs font-medium transition-all duration-150 w-full',
        collapsed ? 'justify-center px-1.5 py-0.5' : 'px-2.5 py-0.5',
        isActive
          ? 'bg-[#29234B] text-white shadow-sm shadow-black/10'
          : 'text-slate-300 hover:bg-white/[0.07] hover:text-white',
      )}
      title={collapsed ? label : undefined}
    >
      <span className={cn('flex h-7 w-7 shrink-0 items-center justify-center rounded-lg ring-1 ring-inset', NAV_ICON_STYLES[item.page] || 'bg-slate-500/15 text-slate-300 ring-slate-400/20')}>
        <Icon className="h-4 w-4" aria-hidden="true" />
      </span>
      {!collapsed && (
        <>
          <span className="flex-1 text-left truncate">{label}</span>
          {pendingLabel !== undefined && (
            <Badge className="h-5 min-w-[20px] text-[10px] px-1.5 border-0 text-white bg-amber-500" title={item.page === 'agent-memory' ? `${pendingMemory} memory suggestion${pendingMemory === 1 ? '' : 's'} waiting for approval` : item.page === 'mcp-servers' ? `${pendingMcp.count} MCP tool request${pendingMcp.count === 1 ? '' : 's'} waiting for review` : `${pendingRuns.count} MCP run${pendingRuns.count === 1 ? '' : 's'} waiting for approval`} aria-label={item.page === 'agent-memory' ? `${pendingMemory} memory suggestions waiting for approval` : item.page === 'mcp-servers' ? `${pendingMcp.count} MCP tool requests waiting for review` : `${pendingRuns.count} MCP runs waiting for approval`}>
              {pendingLabel}
            </Badge>
          )}
          {dynamicBadge !== undefined && (
            <Badge className={cn('h-5 min-w-[20px] text-[10px] px-1.5 border-0 text-white', item.badgeColor)}>
              {dynamicBadge}
            </Badge>
          )}
        </>
      )}
    </button>
  )
}

export function Sidebar() {
  const { t } = useI18n()
  const sidebarOpen = useAppStore(s => s.sidebarOpen)
  const toggleSidebar = useAppStore(s => s.toggleSidebar)
  const setSidebarOpen = useAppStore(s => s.setSidebarOpen)
  const currentPage = useAppStore(s => s.currentPage)
  const org = useAppStore(s => s.org)
  const user = useAppStore(s => s.user)
  const isOperator = usePlatformOperator(Boolean(user))
  // Collapsed groups persist across reloads. A group is always rendered open
  // while it holds the active page, so the current destination never hides.
  const [collapsedGroups, setCollapsedGroups] = useState<string[]>(() => {
    if (typeof window === 'undefined') return []
    try {
      const stored = window.localStorage.getItem(COLLAPSED_GROUPS_KEY)
      const parsed: unknown = stored ? JSON.parse(stored) : []
      return Array.isArray(parsed) ? parsed.filter(x => typeof x === 'string') : []
    } catch {
      return []
    }
  })

  const toggleGroup = (id: string) => {
    setCollapsedGroups(prev => {
      const next = prev.includes(id) ? prev.filter(g => g !== id) : [...prev, id]
      try {
        window.localStorage.setItem(COLLAPSED_GROUPS_KEY, JSON.stringify(next))
      } catch {
        // Private mode or full storage — the collapse state simply does not persist.
      }
      return next
    })
  }

  return (
    <motion.aside
      initial={false}
      animate={{ width: sidebarOpen ? 260 : 68 }}
      transition={{ duration: 0.2, ease: 'easeInOut' }}
      className={cn(
        'fixed left-0 top-0 bottom-0 z-40 flex flex-none flex-col overflow-hidden border-r border-slate-800 bg-[#111827] shadow-[0_8px_30px_-18px_rgba(15,23,42,0.55)] transition-transform duration-200 lg:translate-x-0',
        sidebarOpen ? 'translate-x-0' : '-translate-x-full'
      )}
      aria-label="Primary navigation"
      data-sidebar-state={sidebarOpen ? 'expanded' : 'collapsed'}
    >
      {/* Brand logo */}
      <div className={cn('flex items-center h-16 px-4 border-b border-slate-200 bg-white shrink-0', sidebarOpen ? 'justify-start' : 'justify-center')}>
        {sidebarOpen ? (
          <Image
            src="/brand/laylaflow-logo.svg"
            alt="LaylaFlow"
            width={176}
            height={42}
            priority
            className="h-9 w-[176px] object-contain object-left shrink-0"
          />
        ) : (
          <Image
            src="/brand/laylaflow-mark.svg"
            alt="LaylaFlow"
            width={32}
            height={32}
            priority
            className="h-8 w-8 object-contain shrink-0"
          />
        )}
        {/* Mobile close button */}
        <button
          onClick={() => setSidebarOpen(false)}
          className="ml-auto lg:hidden p-2 rounded-lg hover:bg-slate-100 transition-colors"
          aria-label="Close sidebar"
        >
          <ChevronLeft className="h-4 w-4 text-slate-500" />
        </button>
      </div>

      <ScrollArea className="min-h-0 flex-1 overflow-hidden py-2 px-2">
        <div className="flex flex-col gap-2">
          {ALL_NAV_SECTIONS.map((section, idx) => {
            // The group holding the active page always renders open so the
            // current destination never disappears from view.
            const holdsActivePage = section.items.some(item => item.page === currentPage)
            const groupOpen = !collapsedGroups.includes(section.id) || holdsActivePage
            const itemsId = `nav-group-${section.id}`
            return (
              <div key={section.id} className="space-y-1">
                {sidebarOpen ? (
                  <button
                    type="button"
                    onClick={() => toggleGroup(section.id)}
                    aria-expanded={groupOpen}
                    aria-controls={itemsId}
                    className="flex w-full items-center justify-between rounded-lg px-2.5 pt-0.5 pb-1 text-[9px] font-semibold uppercase tracking-[0.16em] text-slate-400 hover:bg-white/[0.05] hover:text-slate-200 transition-colors"
                    title={groupOpen ? `Collapse ${section.label}` : `Expand ${section.label}`}
                  >
                    <span>{t(`nav.section.${section.id}`, undefined, section.label)}</span>
                    <ChevronDown className={cn('h-3 w-3 transition-transform duration-150', groupOpen ? 'rotate-0' : '-rotate-90')} aria-hidden="true" />
                  </button>
                ) : (
                  idx > 0 && <Separator className="bg-white/10" />
                )}
                {groupOpen && (
                  <div id={itemsId} className="flex flex-col gap-0.5">
                    {section.items.map(item => (
                      <NavItemButton key={item.page} item={item} collapsed={!sidebarOpen} />
                    ))}
                  </div>
                )}
                {idx < ALL_NAV_SECTIONS.length - 1 && sidebarOpen && (
                  <Separator className="mt-1.5 bg-white/10" />
                )}
              </div>
            )
          })}
          {isOperator && (
            <div className="space-y-1" data-testid="operator-nav">
              {sidebarOpen && <Separator className="bg-white/10" />}
              <NavItemButton item={{ page: 'operator-app-requests', label: 'App requests', icon: Inbox }} collapsed={!sidebarOpen} />
            </div>
          )}
        </div>
      </ScrollArea>

      {/* User section at bottom */}
      <div className="border-t border-slate-800 p-3 shrink-0">
        {sidebarOpen && user && org ? (
          <div className="flex items-center gap-3 px-2 py-1">
            <div className="h-8 w-8 rounded-full bg-gradient-to-br from-teal-400 via-blue-500 to-violet-500 text-white flex items-center justify-center text-sm font-semibold shrink-0">
              {user.displayName?.charAt(0)?.toUpperCase() || 'U'}
            </div>
            <div className="flex-1 min-w-0">
              <p className="text-sm font-medium text-white truncate">{user.displayName || user.email}</p>
              <p className="text-xs text-slate-400 truncate">{org.name}</p>
            </div>
          </div>
        ) : (
          <div className="flex justify-center">
            <div className="h-8 w-8 rounded-full bg-gradient-to-br from-teal-400 via-blue-500 to-violet-500 text-white flex items-center justify-center text-sm font-semibold">
              {user?.displayName?.charAt(0)?.toUpperCase() || 'U'}
            </div>
          </div>
        )}
      </div>

      {/* Collapse toggle */}
      <button
        onClick={toggleSidebar}
        className="absolute -right-3 top-20 h-6 w-6 rounded-full bg-[#1F2937] border border-slate-700 flex items-center justify-center shadow-sm hover:bg-slate-700 transition-colors z-50"
      >
        {sidebarOpen ? (
          <ChevronLeft className="h-3.5 w-3.5 text-slate-300" />
        ) : (
          <ChevronRight className="h-3.5 w-3.5 text-slate-500" />
        )}
      </button>
    </motion.aside>
  )
}
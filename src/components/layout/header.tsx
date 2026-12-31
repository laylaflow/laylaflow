'use client'

import { toast } from 'sonner'
import { useAppStore } from '@/lib/store'
import { maskEmail } from '@/lib/utils'
import { Bell, Search, Plus, ArrowLeft, Menu, Sparkles } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Badge } from '@/components/ui/badge'
import { 
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, 
  DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger 
} from '@/components/ui/dropdown-menu'
import { Avatar, AvatarFallback } from '@/components/ui/avatar'
import { LocaleSwitcher } from '@/components/layout/locale-switcher'
import { OPEN_JARVIS_EVENT } from '@/lib/jarvis-handoff'
import { useI18n } from '@/lib/i18n/provider'
import {
  Tooltip, TooltipContent, TooltipTrigger
} from '@/components/ui/tooltip'

const PAGE_TITLES: Record<string, string> = {
  'dashboard': 'Dashboard',
  'execution-history': 'Execution History',
  'execution-detail': 'Execution Detail',
  'approval-inbox': 'Approval Inbox',
  'webhooks': 'Webhook Triggers',
  'agent-playground': 'AI Agent Playground',
  'integrations': 'Integration Marketplace',
  'credentials': 'Credentials',
  'connector-health': 'Connector Health',
  'knowledge-base': 'Knowledge Base',
  'org-settings': 'Organization Settings',
  'upgrade': 'Upgrade',
  'operator-app-requests': 'App Requests',
  'billing': 'Billing',
  'profile': 'Profile Settings',
  'project': 'Project',
}

export function Header() {
  const currentPage = useAppStore(s => s.currentPage)
  const navigate = useAppStore(s => s.navigate)
  const goBack = useAppStore(s => s.goBack)
  const { t } = useI18n()
  const user = useAppStore(s => s.user)
  const org = useAppStore(s => s.org)
  const logout = useAppStore(s => s.logout)
  const toggleSidebar = useAppStore(s => s.toggleSidebar)
  const previousPages = useAppStore(s => s.previousPages)
  const selectedProjectId = useAppStore(s => s.selectedProjectId)
  const createWorkflow = useAppStore(s => s.createWorkflow)
  const executions = useAppStore(s => s.executions)

  const handleLogout = async () => {
    await logout()
  }

  const pageTitle = PAGE_TITLES[currentPage] || 'LaylaFlow'
  const hasBack = previousPages.length > 0 && !['dashboard'].includes(currentPage)

  return (
    <header className="h-16 bg-white border-b border-slate-200 flex items-center px-4 lg:px-6 gap-4 shrink-0 sticky top-0 z-30">
      {/* Mobile sidebar toggle */}
      <Button
        variant="ghost"
        size="icon"
        className="lg:hidden shrink-0"
        onClick={toggleSidebar}
      >
        <Menu className="h-5 w-5" />
      </Button>

      {/* Back button */}
      {hasBack && (
        <Tooltip>
          <TooltipTrigger asChild>
            <Button variant="ghost" size="icon" onClick={goBack} className="shrink-0">
              <ArrowLeft className="h-4 w-4" />
            </Button>
          </TooltipTrigger>
          <TooltipContent>Go back</TooltipContent>
        </Tooltip>
      )}

      {/* Page title */}
      <h1 className="text-lg font-semibold text-slate-900 hidden sm:block">{pageTitle}</h1>

      {/* Search */}
      <div className="flex-1 max-w-md ml-auto">
        <div className="relative">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400" />
          <Input
            placeholder="Search workflows, executions..."
            className="pl-9 h-9 bg-slate-50 border-slate-200 text-sm"
          />
        </div>
      </div>

      {/* Quick actions */}
      {/* View-only members cannot create anything, so the button is not offered to them. */}
      {user?.role !== 'viewer' && (
      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            size="sm"
            className="bg-gradient-to-r from-violet-600 to-indigo-600 hover:from-violet-500 hover:to-indigo-500 text-white shrink-0 hidden sm:flex"
            onClick={async () => {
              const projectId = selectedProjectId ?? await useAppStore.getState().ensureProject()
              if (!projectId) { toast.error('Could not create your workspace. Try again.'); return }
              const name = window.prompt('Workflow name', 'New Workflow')?.trim()
              if (!name) return
              const workflow = await createWorkflow(projectId, name)
              if (!workflow) return
              navigate('canvas')
            }}
          >
            <Plus className="h-4 w-4 mr-1.5" />
            New Workflow
          </Button>
        </TooltipTrigger>
        <TooltipContent>Create new workflow</TooltipContent>
      </Tooltip>
      )}

      {/* LayPilot answers questions and proposes actions; view-only members cannot use it. */}
      {user?.role !== 'viewer' && (
        <Button variant="ghost" size="sm" className="shrink-0 gap-1.5 text-violet-700 hover:bg-violet-50" data-testid="open-jarvis" onClick={() => window.dispatchEvent(new Event(OPEN_JARVIS_EVENT))}>
          <Sparkles className="h-4 w-4" aria-hidden="true" />
          <span className="hidden md:inline">{t('jarvis.open')}</span>
        </Button>
      )}

      <LocaleSwitcher />

      {/* Notifications */}
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant="ghost" size="icon" className="shrink-0 relative">
            <Bell className="h-5 w-5 text-slate-500" />
            {executions.some((execution) => execution.status === 'failed' || execution.status === 'timeout') && <span className="absolute top-1.5 right-1.5 h-2 w-2 bg-rose-500 rounded-full" />}
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-72">
          <DropdownMenuLabel>Recent execution activity</DropdownMenuLabel>
          <DropdownMenuSeparator />
          {executions.length === 0 ? <DropdownMenuItem disabled>No recent executions.</DropdownMenuItem> : executions.slice(0, 5).map((execution) => (
            <DropdownMenuItem key={execution.id} onClick={() => navigate('execution-detail', { executionId: execution.id })}>
              <div className="flex flex-col gap-1"><span className="text-sm font-medium capitalize">Execution {execution.status}</span><span className="text-xs text-slate-500">{execution.id}</span></div>
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>

      {/* User menu */}
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant="ghost" className="shrink-0 gap-2 px-2">
            <Avatar className="h-8 w-8">
              <AvatarFallback className="bg-violet-100 text-violet-700 text-sm font-semibold">
                {user?.displayName?.charAt(0)?.toUpperCase() || 'U'}
              </AvatarFallback>
            </Avatar>
            <span className="hidden md:block text-sm font-medium text-slate-700 max-w-[120px] truncate">
              {/* Privacy: mask raw email accounts so the identity stays readable
                  without leaking the personal address on shared screens. */}
              {maskEmail(user?.displayName) || maskEmail(user?.email) || 'Account'}
            </span>
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-56">
          <DropdownMenuLabel>
            <div className="flex flex-col">
              <span className="font-medium">{user?.displayName || 'User'}</span>
              <span className="text-xs text-slate-500 font-normal">{user?.email}</span>
              <Badge variant="outline" className="w-fit mt-1 text-xs border-violet-200 text-violet-700">
                {org?.name} · {user?.role}
              </Badge>
            </div>
          </DropdownMenuLabel>
          <DropdownMenuSeparator />
          <DropdownMenuItem onClick={() => navigate('profile')}>
            Profile Settings
          </DropdownMenuItem>
          <DropdownMenuItem onClick={() => navigate('org-settings')}>
            Organization Settings
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem onClick={handleLogout} className="text-rose-600 focus:text-rose-600">
            Log out
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </header>
  )
}
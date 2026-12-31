'use client'

import { EmailVerificationBanner } from '@/components/layout/email-verification-banner'
import { ViewOnlyBanner } from '@/components/layout/view-only-banner'
import { useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import { readPendingConnect, clearPendingConnect } from '@/lib/connect-return'
import { useAppStore } from '@/lib/store'
import { AppPage } from '@/lib/types'
import dynamic from 'next/dynamic'
import { Sidebar } from './sidebar'
import { WorkspaceErrorBoundary } from '@/components/ui/workspace-error-boundary'
import { CanvasSidebar } from '@/components/canvas/canvas-sidebar'
import { Header } from './header'
import { cn } from '@/lib/utils'
import { motion, AnimatePresence } from 'framer-motion'
import { Loader2 } from 'lucide-react'

const JarvisDrawer = dynamic(() => import('@/components/jarvis/jarvis-drawer').then(m => m.JarvisDrawer), { ssr: false })
const DocsChatbotWidget = dynamic(() => import('./docs-chatbot-widget').then(m => m.DocsChatbotWidget), { ssr: false })
const LoginPage = dynamic(() => import('@/components/auth/login-page'), { ssr: false })
const RegisterPage = dynamic(() => import('@/components/auth/register-page'), { ssr: false })
const ForgotPasswordPage = dynamic(() => import('@/components/auth/forgot-password-page'), { ssr: false })
const DashboardPage = dynamic(() => import('@/components/dashboard/dashboard-page'), { ssr: false })
const OfficePage = dynamic(() => import('@/components/office/office-page'), { ssr: false })
const CanvasEditor = dynamic(() => import('@/components/canvas/canvas-editor'), { ssr: false })
const ExecutionHistoryPage = dynamic(() => import('@/components/executions/execution-history-page'), { ssr: false })
const AiOperationsPage = dynamic(() => import('@/components/ai-ops/ai-operations-page'), { ssr: false })
const ExecutionDetailPage = dynamic(() => import('@/components/executions/execution-detail-page'), { ssr: false })
const ApprovalInboxPage = dynamic(() => import('@/components/approvals/approval-inbox-page'), { ssr: false })
const WebhooksPage = dynamic(() => import('@/components/webhooks/webhooks-page'), { ssr: false })
const AgentPlaygroundPage = dynamic(() => import('@/components/agents/agent-playground-page'), { ssr: false })
const ApiTokensPage = dynamic(() => import('@/components/settings/api-tokens-page'), { ssr: false })
const McpServersPage = dynamic(() => import('@/components/settings/mcp-servers-page'), { ssr: false })
const AiModelPolicyPage = dynamic(() => import('@/components/settings/ai-model-policy-page'), { ssr: false })
const AgentToolPolicyPage = dynamic(() => import('@/components/settings/agent-tool-policy-page'), { ssr: false })
const AgentMemoryPage = dynamic(() => import('@/components/settings/agent-memory-page'), { ssr: false })
const AiGovernancePage = dynamic(() => import('@/components/settings/ai-governance-page'), { ssr: false })
const WorkflowGovernancePage = dynamic(() => import('@/components/governance/governance-page'), { ssr: false })
const AppRequestsPage = dynamic(() => import('@/components/operator/app-requests-page'), { ssr: false })
const IntegrationsPage = dynamic(() => import('@/components/integrations/integrations-page'), { ssr: false })
const ConnectorHealthPage = dynamic(() => import('@/components/integrations/connector-health-page'), { ssr: false })
const CredentialsPage = dynamic(() => import('@/components/integrations/credentials-page'), { ssr: false })
const OrgSettingsPage = dynamic(() => import('@/components/settings/org-settings-page'), { ssr: false })
const UpgradePage = dynamic(() => import('@/components/settings/upgrade-page'), { ssr: false })
const BillingPage = dynamic(() => import('@/components/settings/billing-page'), { ssr: false })
const ProfilePage = dynamic(() => import('@/components/settings/profile-page'), { ssr: false })
const ProjectPage = dynamic(() => import('@/components/settings/project-page'), { ssr: false })
const KnowledgeBasePage = dynamic(() => import('@/components/settings/knowledge-base-page'), { ssr: false })
const AutomationHubPage = dynamic(() => import('@/components/automation/automation-hub-page'), { ssr: false })
const DataStoresPage = dynamic(() => import('@/components/data-stores/data-stores-page'), { ssr: false })
const VariablesPage = dynamic(() => import('@/components/settings/variables-page'), { ssr: false })
const GitSyncPage = dynamic(() => import('@/components/settings/git-sync-page'), { ssr: false })
const ConversationsPage = dynamic(() => import('@/components/conversations/conversations-page'), { ssr: false })
const ProductDocsManagementPage = dynamic(() => import('@/components/operator/product-docs-management-page'), { ssr: false })
const ProductDocsPortal = dynamic(() => import('@/components/docs/product-docs-portal').then(m => m.ProductDocsPortal), { ssr: false })
const MarketplaceStorefront = dynamic(() => import('@/components/marketplace/storefront'), { ssr: false })
const MarketplaceStudio = dynamic(() => import('@/components/marketplace/studio'), { ssr: false })

const AUTH_PAGES: AppPage[] = ['login', 'register', 'forgot-password']

function workspaceNameForPage(page: AppPage): string {
  if (page === 'office') return 'Virtual Office'
  if (page === 'canvas') return 'Workflow Canvas'
  return 'Workspace'
}
const CANVAS_WORKSPACE_PAGES: AppPage[] = [
  'canvas',
  'mcp-servers',
  'knowledge-base',
  'data-stores',
  'variables',
  'execution-history',
  'conversations',
  'credentials',
  'api-tokens',
  'agent-playground',
  'automation-hub',
  'webhooks',
  'integrations',
  'connector-health',
  'org-settings',
]

function PageRenderer() {
  const currentPage = useAppStore(s => s.currentPage)

  switch (currentPage) {
    case 'login': return <LoginPage />
    case 'register': return <RegisterPage />
    case 'forgot-password': return <ForgotPasswordPage />
    case 'product-docs': return <ProductDocsPortal />
    case 'product-docs-management': return <ProductDocsManagementPage />
    case 'marketplace': return <WorkspaceErrorBoundary workspaceName="Marketplace" resetKey={currentPage}><MarketplaceStorefront /></WorkspaceErrorBoundary>
    case 'marketplace-studio': return <WorkspaceErrorBoundary workspaceName="Creator Studio" resetKey={currentPage}><MarketplaceStudio /></WorkspaceErrorBoundary>
    case 'dashboard': return <WorkspaceErrorBoundary workspaceName="Dashboard" resetKey={currentPage}><DashboardPage /></WorkspaceErrorBoundary>
    case 'office': return <OfficePage />
    case 'canvas': return <CanvasEditor />
    case 'execution-history': return <ExecutionHistoryPage />
    case 'ai-operations': return <AiOperationsPage />
    case 'execution-detail': return <ExecutionDetailPage />
    case 'approval-inbox': return <ApprovalInboxPage />
    case 'webhooks': return <WebhooksPage />
    case 'agent-playground': return <AgentPlaygroundPage />
    case 'api-tokens': return <ApiTokensPage />
    case 'mcp-servers': return <McpServersPage />
    case 'ai-governance': return <AiGovernancePage />
    case 'workflow-governance': return <WorkflowGovernancePage />
    case 'agent-memory': return <AgentMemoryPage />
    case 'ai-model-policy': return <AiModelPolicyPage />
    case 'agent-tool-policy': return <AgentToolPolicyPage />
    case 'integrations': return <IntegrationsPage />
    case 'operator-app-requests': return <AppRequestsPage />
    case 'connector-health': return <WorkspaceErrorBoundary workspaceName="Connector Health" resetKey={currentPage}><ConnectorHealthPage /></WorkspaceErrorBoundary>
    case 'credentials': return <CredentialsPage />
    case 'org-settings': return <OrgSettingsPage />
    case 'upgrade': return <UpgradePage />
    case 'billing': return <BillingPage />
    case 'profile': return <ProfilePage />
    case 'project': return <ProjectPage />
    case 'knowledge-base': return <KnowledgeBasePage />
    case 'automation-hub': return <AutomationHubPage />
    case 'data-stores': return <DataStoresPage />
    case 'variables': return <VariablesPage />
    case 'git-sync': return <GitSyncPage />
    case 'conversations': return <ConversationsPage />
    default: return <WorkspaceErrorBoundary workspaceName="Dashboard" resetKey={currentPage}><DashboardPage /></WorkspaceErrorBoundary>
  }
}

/** Back from an MCP server's OAuth sign-in: open the MCP Servers page, which shows the result. */
function McpOAuthReturn() {
  const isAuthenticated = useAppStore(st => st.isAuthenticated)
  const navigate = useAppStore(st => st.navigate)
  useEffect(() => {
    if (isAuthenticated && typeof window !== 'undefined' && new URLSearchParams(window.location.search).has('mcp_oauth')) navigate('mcp-servers')
  }, [isAuthenticated, navigate])
  return null
}

/** Open the authenticated, single-use approval for a manual social hand-off. */
function ManualHandoffReturn() {
  const isAuthenticated = useAppStore(st => st.isAuthenticated)
  const navigate = useAppStore(st => st.navigate)
  useEffect(() => {
    if (!isAuthenticated || typeof window === 'undefined') return
    const handoffId = new URLSearchParams(window.location.search).get('handoff')
    if (!handoffId || !/^apr-[0-9a-f-]{36}$/i.test(handoffId)) return
    navigate('approval-inbox', { handoffId })
    window.history.replaceState({}, '', window.location.pathname)
  }, [isAuthenticated, navigate])
  return null
}

/** Back from a provider's OAuth sign-in: open Credentials, where the new connection appears. */
function OAuthReturn() {
  const isAuthenticated = useAppStore(st => st.isAuthenticated)
  const navigate = useAppStore(st => st.navigate)
  useEffect(() => {
    if (!isAuthenticated || typeof window === 'undefined') return
    const q = new URLSearchParams(window.location.search)
    const reconnectCredentialId = q.get('reconnectCredentialId')
    if (reconnectCredentialId) {
      navigate('credentials', {
        reconnectCredentialId,
        reconnectProjectId: q.get('reconnectProjectId') || '',
        reconnectIntegrationId: q.get('reconnectIntegrationId') || '',
      })
      window.history.replaceState({}, '', window.location.pathname)
      return
    }
    // A sign-in started from a step on the canvas returns to that workflow instead (see ConnectResume).
    if ((q.get('oauth') === 'success' || q.get('oauth') === 'error') && !readPendingConnect()) {
      const projectId = q.get('project_id') || useAppStore.getState().selectedProjectId
      if (q.get('oauth') === 'success' && projectId) void useAppStore.getState().fetchCredentials(projectId)
      if (q.get('reconnected') === '1') toast.success('Account reconnected. Token health alerts have been reset.')
      navigate('credentials')
    }
  }, [isAuthenticated, navigate])
  return null
}

/** Back from a provider's sign-in that was started from a canvas step: reopen that workflow and attach the new connection to the step. */
function ConnectResume() {
  const isAuthenticated = useAppStore(st => st.isAuthenticated)
  const projectCount = useAppStore(st => st.projects.length)
  const done = useRef(false)
  useEffect(() => {
    if (done.current || !isAuthenticated || projectCount === 0 || typeof window === 'undefined') return
    const q = new URLSearchParams(window.location.search)
    const outcome = q.get('oauth')
    if (outcome !== 'success' && outcome !== 'error') return
    const pending = readPendingConnect()
    if (!pending) return
    done.current = true
    void (async () => {
      const store = useAppStore.getState()
      try {
        if (store.selectedProjectId !== pending.projectId) {
          if (!store.projects.some(p => p.id === pending.projectId)) { store.navigate('credentials'); return }
          store.selectProject(pending.projectId)
        }
        await Promise.all([useAppStore.getState().fetchWorkflows(pending.projectId), useAppStore.getState().fetchCredentials(pending.projectId)])
        useAppStore.getState().selectWorkflow(pending.workflowId)
        await useAppStore.getState().fetchWorkflowDefinition(pending.workflowId)
        const after = useAppStore.getState()
        const credentialId = q.get('credential_id')
        const hasNode = after.workflowDefinition.nodes.some(n => n.id === pending.nodeId)
        if (outcome === 'success' && credentialId && hasNode) {
          after.updateNodeData(pending.nodeId, { credentialId })
          await useAppStore.getState().saveWorkflow()
          after.setSelectedNode(pending.nodeId)
          toast.success('Connected. The step now uses your new connection.')
          if (q.get('subscription_failed')) toast.warning('Lead notifications are not switched on yet', { description: 'Facebook did not accept the lead subscription for some Pages. Leads will still arrive on the regular check; reconnect to retry.' })
        } else if (outcome === 'error') {
          toast.error('The connection was not completed', { description: q.get('message') ?? 'Try connecting again from the step.' })
        } else {
          toast.message('Connected', { description: 'Pick the connection in the step to use it.' })
        }
        after.navigate('canvas')
      } finally {
        clearPendingConnect()
        window.history.replaceState({}, '', window.location.pathname)
      }
    })()
  }, [isAuthenticated, projectCount])
  return null
}

/** Back from Paystack after paying: open the Billing page, which confirms the new plan. */
function BillingReturn() {
  const isAuthenticated = useAppStore(st => st.isAuthenticated)
  const navigate = useAppStore(st => st.navigate)
  useEffect(() => {
    if (isAuthenticated && typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('billing') === 'return') navigate('billing')
  }, [isAuthenticated, navigate])
  return null
}

function SessionInitializer() {
  const isInitialized = useAppStore(s => s.isInitialized)
  const restoreSession = useAppStore(s => s.restoreSession)

  useEffect(() => {
    if (!isInitialized) {
      restoreSession()
    }
  }, [isInitialized, restoreSession])

  return null
}

function LoadingScreen() {
  return (
    <div className="flex h-screen w-screen items-center justify-center bg-slate-50">
      <div className="flex flex-col items-center gap-3">
        <div className="flex h-10 w-10 items-center justify-center rounded-2xl bg-gradient-to-br from-violet-600 to-indigo-600 shadow-lg shadow-violet-600/25">
          <Zap className="size-5 text-white" />
        </div>
        <div className="flex items-center gap-2 text-sm text-slate-500">
          <Loader2 className="size-4 animate-spin" />
          Loading...
        </div>
      </div>
    </div>
  )
}

function Zap(props: React.SVGProps<SVGSVGElement>) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      width="24"
      height="24"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      {...props}
    >
      <path d="M4 14a1 1 0 0 1-.78-1.63l9.9-10.2a.5.5 0 0 1 .86.46l-1.92 6.02A1 1 0 0 0 13 10h7a1 1 0 0 1 .78 1.63l-9.9 10.2a.5.5 0 0 1-.86-.46l1.92-6.02A1 1 0 0 0 11 14z" />
    </svg>
  )
}

export default function AppShell() {
  const isAuthenticated = useAppStore(s => s.isAuthenticated)
  const isInitialized = useAppStore(s => s.isInitialized)
  const currentPage = useAppStore(s => s.currentPage)
  const previousPages = useAppStore(s => s.previousPages)
  const sidebarOpen = useAppStore(s => s.sidebarOpen)
  const [dashboardSidebarVisible, setDashboardSidebarVisible] = useState(false)

  // Keep the desktop navigation expanded by default, but start mobile users
  // with the drawer closed so it never obscures the first dashboard view.
  useEffect(() => {
    if (typeof window !== 'undefined' && window.matchMedia('(max-width: 1023px)').matches) {
      useAppStore.getState().setSidebarOpen(false)
    }
  }, [])

  const isAuth = AUTH_PAGES.includes(currentPage)
  const previousPage = previousPages[previousPages.length - 1]?.page
  const isCanvasWorkspace = CANVAS_WORKSPACE_PAGES.includes(currentPage) || (currentPage === 'execution-detail' && previousPage === 'execution-history')

  useEffect(() => {
    if (!isCanvasWorkspace) setDashboardSidebarVisible(false)
  }, [isCanvasWorkspace])

  // Show loading screen while session is being restored
  if (!isInitialized) {
    return (
      <>
        <SessionInitializer />
        <LoadingScreen />
      </>
    )
  }

  // Unauthenticated visitors requesting protected workspace pages stay on sign-in.
  // Auth routes are rendered separately below, whether or not a session exists.
  if (!isAuthenticated && !isAuth) {
    return (
      <div className="min-h-screen bg-slate-50">
        <LoginPage />
      </div>
    )
  }

  // Auth pages intentionally remain outside the signed-in application shell.
  if (isAuth) {
    return (
      <div className="min-h-screen bg-slate-50">
        <AnimatePresence mode="wait">
          <motion.div
            key={currentPage}
            initial={{ opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -8 }}
            transition={{ duration: 0.2 }}
            className="min-h-screen"
          >
            <WorkspaceErrorBoundary workspaceName={workspaceNameForPage(currentPage)} resetKey={currentPage}><PageRenderer /></WorkspaceErrorBoundary>
          </motion.div>
        </AnimatePresence>
      </div>
    )
  }


  return (
    <div className="min-h-screen bg-slate-50 flex">
      <McpOAuthReturn />
      <ManualHandoffReturn />
      <BillingReturn />
      <OAuthReturn />
      <ConnectResume />
      {!isCanvasWorkspace && <Sidebar />}
      {/* Mobile backdrop when sidebar is open */}
      {sidebarOpen && (
        <div
          className="fixed inset-0 z-30 bg-black/40 lg:hidden"
          onClick={() => useAppStore.getState().setSidebarOpen(false)}
        />
      )}
      <div
        className={cn(
          'min-h-screen min-w-0 w-full flex-1 flex flex-col overflow-x-hidden transition-[margin] duration-200',
          sidebarOpen ? 'ml-0 lg:ml-[260px]' : 'ml-0 lg:ml-[68px]'
        )}
      >
        <Header />
        <EmailVerificationBanner />
        <ViewOnlyBanner />
        <main className="min-h-0 min-w-0 w-full flex-1 overflow-x-hidden px-5 py-6 lg:px-8 lg:py-7">
          <AnimatePresence mode="wait">
            <motion.div
              key={currentPage}
              initial={{ opacity: 0, y: 8 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -8 }}
              transition={{ duration: 0.2 }}
            >
              {isCanvasWorkspace ? <WorkspaceErrorBoundary workspaceName="Dashboard" resetKey={currentPage}><DashboardPage /></WorkspaceErrorBoundary> : <WorkspaceErrorBoundary workspaceName={workspaceNameForPage(currentPage)} resetKey={currentPage}><PageRenderer /></WorkspaceErrorBoundary>}
            </motion.div>
          </AnimatePresence>
        </main>
      </div>
      {isCanvasWorkspace && (
        <div className="fixed inset-0 z-50 flex h-screen w-screen overflow-hidden bg-white" data-testid="canvas-overlay">
          <CanvasSidebar dashboardSidebarVisible={dashboardSidebarVisible} onToggleDashboardSidebar={() => {
            setDashboardSidebarVisible(visible => {
              const next = !visible
              if (next) useAppStore.getState().setSidebarOpen(true)
              return next
            })
          }} />
          <div className="h-full min-w-0 flex-1 overflow-hidden">
            <AnimatePresence mode="wait">
              <motion.div key={currentPage} initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: 0.15 }} className="h-full w-full overflow-hidden">
                <WorkspaceErrorBoundary workspaceName={workspaceNameForPage(currentPage)} resetKey={currentPage}><PageRenderer /></WorkspaceErrorBoundary>
              </motion.div>
            </AnimatePresence>
          </div>
          {dashboardSidebarVisible && <div className="fixed inset-y-0 left-0 z-[70]" data-testid="dashboard-sidebar-overlay"><Sidebar /></div>}
        </div>
      )}
      <DocsChatbotWidget />
      <JarvisDrawer />
    </div>
  )
}

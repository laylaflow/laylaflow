import { create } from 'zustand'
import { AppPage, WorkflowDefinition, Execution, WorkflowSummary, ProjectSummary, DashboardStats, KnowledgeBaseItem, Credential, Integration, OrgMember, Organization } from './types'
import { NodeExecution } from './types'
import { api, ApiClientError, fetchWithTimeout, setTokens, clearTokens } from './api-client'
import { isPortHandle } from './sub-nodes'
import { addRouterRoute, nextRouterCaseRoute, parseRouterRoutes, removeRouterRoute } from './router-branches'
import { toast } from 'sonner'

/** Server-provided message from a failed API call, or a fallback. */
function actionErrorMessage(error: unknown, fallback: string): string {
  return error instanceof Error && error.message ? error.message : fallback
}

// ─── Types ──────────────────────────────────────────────

interface UserState {
  id: string
  email: string
  displayName: string
  avatarUrl: string
  role: string
  orgId: string
  /** false when the sign-in email is not confirmed yet; null when unknown. */
  emailVerified: boolean | null
}

interface AppState {
  // Loading / initialisation
  isInitialized: boolean
  isLoading: boolean
  initError: string | null

  // Auth
  isAuthenticated: boolean
  user: UserState | null
  org: Organization | null
  members: OrgMember[]
  /** true when signed in; { mfaTicket } when a two-factor code is still needed; false on a failed sign-in. */
  login: (email: string, password: string) => Promise<boolean | { mfaTicket: string }>
  /** Adopt a session the browser just earned (after the two-factor step) and load the app. */
  completeSignIn: (accessToken: string) => Promise<void>
  register: (email: string, password: string, orgName: string) => Promise<boolean>
  logout: () => Promise<void>
  restoreSession: () => Promise<void>

  // Navigation (stays client-side, no backend needed)
  currentPage: AppPage
  currentPageParams: Record<string, string>
  navigate: (page: AppPage, params?: Record<string, string>) => void
  previousPages: { page: AppPage; params: Record<string, string> }[]
  goBack: () => void

  // Projects
  projects: ProjectSummary[]
  selectedProjectId: string | null
  selectProject: (id: string) => void
  fetchProjects: () => Promise<void>
  createProject: (name: string, description?: string) => Promise<ProjectSummary | null>
  /** The selected project's id, or a freshly created default workspace when the account has none. */
  ensureProject: () => Promise<string | null>
  updateProject: (id: string, updates: { name?: string; description?: string }) => Promise<boolean>
  deleteProject: (id: string) => Promise<boolean>

  // Workflows
  workflows: WorkflowSummary[]
  selectedWorkflowId: string | null
  selectWorkflow: (id: string) => void
  fetchWorkflows: (projectId?: string) => Promise<void>
  createWorkflow: (projectId: string, name: string, description?: string) => Promise<WorkflowSummary | null>
  updateWorkflow: (id: string, updates: { name?: string; description?: string; isActive?: boolean }) => Promise<boolean>
  /** Promote the saved draft to what production serves (POST /publish). */
  publishWorkflow: (id: string, proofs?: { confirmPublish?: boolean; mfaCode?: string }) => Promise<boolean>

  // Canvas (editor state stays local — only save hits the API)
  workflowDefinition: WorkflowDefinition
  selectedNodeId: string | null
  /** The connection currently opened in the edge inspector panel (click-to-inspect). */
  selectedEdgeId: string | null
  isDirty: boolean
  /** Version of the selected workflow as last loaded or saved here; sent with each save to detect concurrent edits. */
  workflowBaseVersion: number | null
  /** Set when a save was refused because someone else saved first. */
  saveConflict: { currentVersion: number } | null
  /** Resolve a save conflict: take their version (dropping local edits) or save over it. */
  resolveSaveConflict: (choice: 'reload' | 'overwrite') => Promise<void>
  isSaving: boolean
  setSelectedNode: (id: string | null) => void
  setSelectedEdge: (id: string | null) => void
  updateNodeData: (nodeId: string, data: Record<string, unknown>) => void
  addRouterRoute: (nodeId: string) => void
  removeRouterRoute: (nodeId: string, route: string) => void
  setRouterDefaultRoute: (nodeId: string, route: string) => void
  addNode: (node: WorkflowDefinition['nodes'][0]) => void
  removeNode: (nodeId: string) => void
  addEdge: (edge: WorkflowDefinition['edges'][0]) => void
  removeEdge: (edgeId: string) => void
  setEdgeControlOffset: (edgeId: string, offset: { x: number; y: number }) => void
  /** Swap an edge for a changed copy with the same id (used when a connection end is moved). */
  replaceEdge: (edgeId: string, edge: WorkflowDefinition['edges'][0]) => void
  setWorkflowDefinition: (def: WorkflowDefinition) => void
  applyWorkflowDraft: (def: WorkflowDefinition) => void
  saveWorkflow: () => Promise<boolean>
  fetchWorkflowDefinition: (workflowId: string) => Promise<void>

  // Executions
  executions: Execution[]
  selectedExecutionId: string | null
  nodeExecutions: Record<string, NodeExecution[]>
  selectExecution: (id: string) => void
  runWorkflow: (workflowId: string, triggerData?: Record<string, unknown>, options?: { testModels?: boolean; variableOverrides?: Record<string, unknown> }) => Promise<boolean>
  fetchExecutions: (workflowId?: string) => Promise<void>
  fetchExecutionById: (executionId: string) => Promise<void>
  fetchNodeExecutions: (executionId: string) => Promise<void>
  /** Select a run and poll its status and node records until it reaches a terminal state. */
  trackExecution: (executionId: string) => void
  workflowVersions: Record<string, Array<{ version: number; createdAt: string; createdBy: string | null; definition: WorkflowDefinition }>>
  fetchWorkflowVersions: (workflowId: string) => Promise<void>

  // Stats
  stats: DashboardStats
  fetchStats: () => Promise<void>

  // Integrations (still loaded from the connector-sdk manifest — not user data)
  integrations: Integration[]
  /** 'error' keeps the failure visible so the app directory can offer a retry. */
  integrationsStatus: 'idle' | 'loading' | 'ready' | 'error'
  fetchIntegrations: () => Promise<void>

  // Credentials
  credentials: Credential[]
  fetchCredentials: (projectId?: string) => Promise<void>
  addCredential: (params: { projectId: string; integrationId: string; name: string; authType: string; data: Record<string, unknown> }) => Promise<boolean>
  removeCredential: (id: string) => Promise<boolean>
  testCredential: (id: string) => Promise<boolean>

  // Knowledge Base
  knowledgeBaseItems: KnowledgeBaseItem[]
  fetchKnowledgeBase: (projectId?: string) => Promise<void>
  /** Resolves to true, or to the message to show when the upload was refused or failed. */
  uploadDocument: (projectId: string, name: string, content: string, tags?: string[], fileBase64?: string, credentialId?: string) => Promise<true | string>
  removeDocument: (id: string) => Promise<boolean>

  // Sidebar
  sidebarOpen: boolean
  toggleSidebar: () => void
  setSidebarOpen: (open: boolean) => void

  // Canvas bottom panel
  canvasBottomPanelOpen: boolean
  toggleCanvasBottomPanel: () => void
}

// ─── Helpers ────────────────────────────────────────────

/** Map a raw Supabase workflow row to WorkflowSummary */
function mapWorkflowRow(w: Record<string, unknown>): WorkflowSummary {
  return {
    id: w.id as string,
    name: w.name as string,
    description: (w.description as string) || '',
    projectId: w.project_id as string,
    isActive: Boolean(w.is_active),
    isValid: Boolean(w.is_valid),
    version: (w.version as number) || 1,
    publishedVersion: (w.published_version as number | null | undefined) ?? null,
    updatedAt: w.updated_at as string,
  }
}

function mapExecutionRow(e: Record<string, unknown>): Execution {
  return {
    id: e.id as string,
    workflowId: e.workflow_id as string,
    triggeredBy: (e.triggered_by as string) || 'manual',
    triggerData: (e.trigger_data as Record<string, unknown>) || {},
    status: (e.status as Execution['status']) || 'pending',
    context: (e.context as Record<string, unknown>) || {},
    currentNodeId: e.current_node_id as string | null,
    waitKind: (e.wait_kind as string | null) ?? null,
    startedAt: e.started_at as string | null,
    finishedAt: e.finished_at as string | null,
    durationMs: e.duration_ms as number | null,
    createdAt: e.created_at as string,
    replayOf: e.replay_of == null ? null : String(e.replay_of),
  }
}

function mapCredentialRow(c: Record<string, unknown>): Credential {
  return {
    id: c.id as string,
    projectId: c.project_id as string,
    integrationId: c.integration_id as string,
    name: c.name as string,
    authType: c.auth_type as Credential['authType'],
    isValid: Boolean(c.is_valid),
    lastTestedAt: c.last_tested_at as string | null,
    lastError: c.last_error as string | null,
    createdAt: c.created_at as string,
    tokenExpiresAt: c.token_expires_at as string | null,
    expiryAlertSent7d: Boolean(c.expiry_alert_sent_7d),
    expiryAlertSent24h: Boolean(c.expiry_alert_sent_24h),
    lastTokenRefreshAt: c.last_token_refresh_at as string | null,
    tokenRefreshError: c.token_refresh_error as string | null,
  }
}

function mapKbRow(kb: Record<string, unknown>): KnowledgeBaseItem {
  return {
    id: kb.id as string,
    projectId: kb.project_id as string,
    source: (kb.source as string) || '',
    sourcePath: (kb.source_path as string) || '',
    chunkIndex: (kb.chunk_index as number) || 0,
    chunkCount: (kb.chunk_count as number) || 0,
    content: (kb.content as string) || '',
    tags: Array.isArray((kb.metadata as Record<string, unknown> | undefined)?.tags) ? ((kb.metadata as Record<string, unknown>).tags as unknown[]).filter((tag): tag is string => typeof tag === 'string') : [],
    status: (kb.status as KnowledgeBaseItem['status']) || 'processing',
    createdAt: kb.created_at as string,
  }
}

// ─── Empty Defaults ─────────────────────────────────────

const EMPTY_WORKFLOW_DEF: WorkflowDefinition = { nodes: [], edges: [], variables: [] }
const EMPTY_STATS: DashboardStats = {
  totalWorkflows: 0, totalExecutions: 0, successRate: 100,
  failuresToday: 0, activeWorkflows: 0, totalIntegrations: 0, executionVolume: [],
}

// ─── Store ──────────────────────────────────────────────

import { isTerminalExecution } from '@/lib/run-flow'
const livePollers = new Set<string>()
const LIVE_POLL_MS = 1000
const LIVE_POLL_MAX_MS = 10 * 60_000

export const useAppStore = create<AppState>((set, get) => ({
  // Loading / init
  isInitialized: false,
  isLoading: false,
  initError: null,

  // Auth — starts unauthenticated
  isAuthenticated: false,
  user: null,
  org: null,
  members: [],

  login: async (email, password) => {
    set({ isLoading: true })
    try {
      const res = await fetchWithTimeout('/api/auth', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, password }),
      })
      const json = await res.json()
      if (!res.ok || !json.success) {
        set({ isLoading: false })
        return false
      }

      if (json.data?.mfaRequired && typeof json.data.ticket === 'string') {
        set({ isLoading: false })
        return { mfaTicket: json.data.ticket as string }
      }

      const { session, user: _authUser } = json.data
      setTokens(session.access_token)

      // Do not report a successful sign-in until the authenticated workspace
      // has actually been hydrated. restoreSession handles profile/org loading.
      await get().restoreSession()
      const authenticated = get().isAuthenticated
      set({ isLoading: false })
      return authenticated
    } catch {
      set({ isLoading: false })
      return false
    }
  },

  completeSignIn: async (accessToken) => {
    setTokens(accessToken)
    await get().restoreSession()
  },

  register: async (email, password, orgName) => {
    set({ isLoading: true })
    try {
      const res = await fetchWithTimeout('/api/auth', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'register', email, password, orgName }),
      })
      const json = await res.json()
      if (!res.ok || !json.success) {
        set({ isLoading: false })
        return false
      }

      const { session } = json.data
      if (session?.access_token) {
        setTokens(session.access_token)
        await get().restoreSession()
        set({ isLoading: false })
        return get().isAuthenticated
      }
      // Supabase may require email confirmation. Do not navigate into the
      // authenticated shell without a real session; keep the user on auth.
      set({ isLoading: false, isInitialized: true, isAuthenticated: false, currentPage: 'login' })
      return true
    } catch {
      set({ isLoading: false })
      return false
    }
  },

  logout: async () => {
    const accessToken = (await import('./api-client')).getAccessToken()
    let logoutResponse: Response | null = null
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        logoutResponse = await fetchWithTimeout('/api/auth', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}),
          },
          credentials: 'include',
          body: JSON.stringify({ action: 'logout' }),
        })
        if (logoutResponse.ok) break
      } catch {
        // One bounded retry handles transient proxy or provider failures.
      }
      if (attempt === 0) await new Promise(resolve => setTimeout(resolve, 200))
    }
    if (!logoutResponse?.ok) {
      toast.error('Secure sign-out could not be confirmed. Please try again.')
      return
    }
    clearTokens()
    set({
      isAuthenticated: false,
      user: null,
      org: null,
      members: [],
      projects: [],
      workflows: [],
      executions: [],
      nodeExecutions: {},
      stats: EMPTY_STATS,
      credentials: [],
      knowledgeBaseItems: [],
      currentPage: 'login',
      isInitialized: true,
    })
  },

  restoreSession: async () => {
    let token = (await import('./api-client')).getAccessToken()
    if (!token) {
      try {
        const refreshRes = await api.post<{ session?: { access_token?: string }}>('/api/auth', { action: 'refresh' })
        if (refreshRes.success && refreshRes.data?.session?.access_token) {
          setTokens(refreshRes.data.session.access_token)
          token = refreshRes.data.session.access_token
        }
      } catch {
        // No active server session. The store remains unauthenticated.
      }
    }
    if (!token) {
      set({ isInitialized: true, isAuthenticated: false })
      return
    }

    set({ isLoading: true, initError: null })
    try {
      // Fetch profile
      const profileRes = await api.get('/api/v1/profile')
      if (!profileRes.success) throw new Error('Failed to fetch profile')
      const profile = profileRes.data as Record<string, unknown>

      // Build user state
      const user: UserState = {
        id: profile.id as string,
        email: (profile.email as string) || '',
        displayName: (profile.display_name as string) || profile.email as string,
        avatarUrl: (profile.avatar_url as string) || '',
        role: (profile.role as string) || 'member',
        orgId: (profile.org_id as string) || '',
        emailVerified: typeof profile.email_verified === 'boolean' ? profile.email_verified : null,
      }

      // The organization and member list are secondary. A failure loading either must not sign a
      // user with a valid profile out of the app, so each falls back to empty.
      let org: Organization | null = null
      try {
        const orgRes = await api.get(`/api/v1/organizations/${user.orgId}`)
        org = orgRes.success ? (orgRes.data as Organization) : null
      } catch { /* leave org null */ }

      let members: OrgMember[] = []
      try {
        const membersRes = await api.get<{ data: OrgMember[] }>('/api/v1/organizations/members?pageSize=100')
        members = (membersRes.success && membersRes.data ? membersRes.data.data : []) as OrgMember[]
      } catch { /* leave members empty */ }

      // The app starts on the login page. A restored session must leave it,
      // otherwise reloading while signed in shows the login form again.
      const startsOnAuthPage = ['login', 'register', 'forgot-password'].includes(get().currentPage)
      set({
        isAuthenticated: true,
        user,
        org,
        members,
        isInitialized: true,
        isLoading: false,
        initError: null,
        ...(startsOnAuthPage ? { currentPage: 'dashboard' as const, currentPageParams: {} } : {}),
      })

      // Fire-and-forget data loading
      get().fetchProjects()
      get().fetchStats()
      get().fetchIntegrations()
    } catch (err) {
      clearTokens()
      set({
        isInitialized: true,
        isAuthenticated: false,
        user: null,
        isLoading: false,
        initError: err instanceof Error ? err.message : 'Session restore failed',
      })
    }
  },

  // Navigation (unchanged — pure client-side)
  currentPage: 'login',
  currentPageParams: {},
  previousPages: [],
  navigate: (page, params = {}) => {
    const { currentPage, currentPageParams, previousPages } = get()
    set({
      previousPages: [...previousPages.slice(-10), { page: currentPage, params: currentPageParams }],
      currentPage: page,
      currentPageParams: params,
    })
  },
  goBack: () => {
    const { previousPages } = get()
    if (previousPages.length > 0) {
      const last = previousPages[previousPages.length - 1]
      set({
        previousPages: previousPages.slice(0, -1),
        currentPage: last.page,
        currentPageParams: last.params,
      })
    }
  },

  // Projects
  projects: [],
  selectedProjectId: null,
  selectProject: (id) => {
    const project = get().projects.find((p) => p.id === id)
    if (!project) return
    set({ selectedProjectId: id, selectedWorkflowId: null, workflowDefinition: EMPTY_WORKFLOW_DEF })
    get().fetchWorkflows(id)
    get().fetchCredentials(id)
    get().fetchKnowledgeBase(id)
  },
  fetchProjects: async () => {
    try {
      const res = await api.get<{ data: ProjectSummary[] }>('/api/v1/projects?pageSize=100')
      if (res.success && res.data) {
        const projects = res.data.data || []
        const currentId = get().selectedProjectId
        const selectedProjectId = currentId && projects.some((p) => p.id === currentId)
          ? currentId
          : projects[0]?.id ?? null
        set({ projects, selectedProjectId })
        if (selectedProjectId) {
          await Promise.all([get().fetchWorkflows(selectedProjectId), get().fetchCredentials(selectedProjectId), get().fetchKnowledgeBase(selectedProjectId)])
        } else {
          set({ workflows: [], credentials: [], knowledgeBaseItems: [], selectedWorkflowId: null, workflowDefinition: EMPTY_WORKFLOW_DEF })
        }
      }
    } catch {
      set({ initError: 'Failed to load projects' })
    }
  },

  createProject: async (name, description = '') => {
    try {
      const res = await api.post<ProjectSummary>('/api/v1/projects', { name, description })
      if (!res.success || !res.data) return null
      const project = res.data
      set((state) => ({ projects: [project, ...state.projects], selectedProjectId: project.id, workflows: [], credentials: [], knowledgeBaseItems: [], selectedWorkflowId: null, workflowDefinition: EMPTY_WORKFLOW_DEF }))
      return project
    } catch {
      return null
    }
  },

  ensureProject: async () => {
    // The first load may still be in flight, so look at the server before deciding the account has no project.
    if (get().projects.length === 0) await get().fetchProjects()
    const existing = get().selectedProjectId ?? get().projects[0]?.id ?? null
    if (existing) {
      if (get().selectedProjectId !== existing) get().selectProject(existing)
      return existing
    }
    const project = await get().createProject('My Workspace', 'Created automatically so you can start building right away.')
    return project?.id ?? null
  },

  updateProject: async (id, updates) => {
    try {
      const res = await api.put<ProjectSummary>(`/api/v1/projects/${id}`, updates)
      if (!res.success || !res.data) return false
      set((state) => ({ projects: state.projects.map((p) => p.id === id ? { ...p, ...res.data } : p) }))
      return true
    } catch {
      return false
    }
  },

  deleteProject: async (id) => {
    try {
      const res = await api.delete(`/api/v1/projects/${id}`)
      if (!res.success) return false
      const remaining = get().projects.filter((p) => p.id !== id)
      const nextId = remaining[0]?.id ?? null
      set({ projects: remaining, selectedProjectId: nextId, workflows: [], credentials: [], knowledgeBaseItems: [], selectedWorkflowId: null, workflowDefinition: EMPTY_WORKFLOW_DEF })
      if (nextId) {
        await Promise.all([get().fetchWorkflows(nextId), get().fetchCredentials(nextId), get().fetchKnowledgeBase(nextId)])
      }
      return true
    } catch {
      return false
    }
  },

  // Workflows
  workflows: [],
  selectedWorkflowId: null,
  selectWorkflow: (id) => {
    const workflow = get().workflows.find((item) => item.id === id)
    if (!workflow) return
    set({ selectedWorkflowId: id, workflowBaseVersion: null, saveConflict: null })
    get().fetchWorkflowDefinition(id)
    get().fetchExecutions(id)
    get().fetchWorkflowVersions(id)
  },
  fetchWorkflows: async (projectId) => {
    try {
      const pid = projectId || get().selectedProjectId
      const query = pid ? `?projectId=${pid}` : ''
      const res = await api.get<{ data: Record<string, unknown>[] }>(`/api/v1/workflows${query}`)
      if (res.success && res.data) {
        set({ workflows: (res.data.data || []).map(mapWorkflowRow) })
      }
    } catch { /* non-critical */ }
  },
  createWorkflow: async (projectId, name, description = '') => {
    try {
      const res = await api.post<Record<string, unknown>>('/api/v1/workflows', { projectId, name, description })
      if (!res.success || !res.data) return null
      const workflow = mapWorkflowRow(res.data)
      set((state) => ({ workflows: [workflow, ...state.workflows], selectedWorkflowId: workflow.id, workflowDefinition: EMPTY_WORKFLOW_DEF, isDirty: false }))
      return workflow
    } catch {
      return null
    }
  },
  updateWorkflow: async (id, updates) => {
    try {
      const res = await api.put<Record<string, unknown>>(`/api/v1/workflows/${id}`, updates)
      if (!res.success || !res.data) {
        toast.error('Could not update the workflow', { description: res.success ? undefined : res.error })
        return false
      }
      const workflow = mapWorkflowRow(res.data)
      const savedVersion = typeof res.data.version === 'number' ? res.data.version : null
      set((state) => ({
        workflows: state.workflows.map((item) => item.id === id ? { ...item, ...workflow } : item),
        workflowBaseVersion: savedVersion !== null && state.selectedWorkflowId === id ? savedVersion : state.workflowBaseVersion,
      }))
      return true
    } catch (error) {
      toast.error('Could not update the workflow', { description: actionErrorMessage(error, 'Please try again.') })
      return false
    }
  },

  publishWorkflow: async (id, proofs) => {
    try {
      const res = await api.post<Record<string, unknown>>(`/api/v1/workflows/${id}/publish`, proofs ?? {})
      if (!res.success || !res.data) {
        toast.error('Could not publish the workflow', { description: res.success ? undefined : res.error })
        return false
      }
      const workflow = mapWorkflowRow(res.data)
      set((state) => ({ workflows: state.workflows.map((item) => item.id === id ? { ...item, ...workflow } : item) }))
      return true
    } catch (error) {
      toast.error('Could not publish the workflow', { description: actionErrorMessage(error, 'Please try again.') })
      return false
    }
  },


  // Canvas — editor state stays local, only save() hits the API
  workflowDefinition: EMPTY_WORKFLOW_DEF,
  selectedNodeId: null,
  selectedEdgeId: null,
  isDirty: false,
  workflowBaseVersion: null,
  saveConflict: null,
  isSaving: false,
  setSelectedNode: (id) => set({ selectedNodeId: id }),
  setSelectedEdge: (id) => set({ selectedEdgeId: id }),
  updateNodeData: (nodeId, data) => {
    const { workflowDefinition } = get()
    const nodes = workflowDefinition.nodes.map(n =>
      n.id === nodeId ? { ...n, data: { ...n.data, ...data } } : n
    )
    set({ workflowDefinition: { ...workflowDefinition, nodes }, isDirty: true })
  },
  addRouterRoute: (nodeId) => {
    const { workflowDefinition } = get()
    const node = workflowDefinition.nodes.find((item) => item.id === nodeId && item.type === 'router')
    if (!node) return
    const routes = parseRouterRoutes(node.data.routes)
    const storedFallback = String(node.data.defaultRoute || routes[0])
    const fallbackRoute = routes.includes(storedFallback) ? storedFallback : routes[0]
    const newRoute = nextRouterCaseRoute(routes, fallbackRoute)
    const nextRoutes = addRouterRoute(routes, newRoute, fallbackRoute)
    const nodes = workflowDefinition.nodes.map((item) =>
      item.id === nodeId
        ? { ...item, data: { ...item.data, routes: nextRoutes.join(','), defaultRoute: fallbackRoute } }
        : item
    )
    set({ workflowDefinition: { ...workflowDefinition, nodes }, isDirty: true })
  },
  removeRouterRoute: (nodeId, route) => {
    const { workflowDefinition, selectedEdgeId } = get()
    const node = workflowDefinition.nodes.find((item) => item.id === nodeId && item.type === 'router')
    if (!node) return
    const routes = parseRouterRoutes(node.data.routes)
    const storedFallback = String(node.data.defaultRoute || routes[0])
    const fallbackRoute = routes.includes(storedFallback) ? storedFallback : routes[0]
    const nextRoutes = removeRouterRoute(routes, route, fallbackRoute)
    if (nextRoutes.length === routes.length) return
    const removedEdges = workflowDefinition.edges.filter(
      (edge) => edge.source === nodeId && edge.sourceHandle === route
    )
    const removedEdgeIds = new Set(removedEdges.map((edge) => edge.id))
    const nodes = workflowDefinition.nodes.map((item) =>
      item.id === nodeId
        ? { ...item, data: { ...item.data, routes: nextRoutes.join(','), defaultRoute: fallbackRoute } }
        : item
    )
    set({
      workflowDefinition: {
        ...workflowDefinition,
        nodes,
        edges: workflowDefinition.edges.filter((edge) => !removedEdgeIds.has(edge.id)),
      },
      isDirty: true,
      selectedEdgeId: selectedEdgeId && removedEdgeIds.has(selectedEdgeId) ? null : selectedEdgeId,
    })
  },
  setRouterDefaultRoute: (nodeId, route) => {
    const { workflowDefinition } = get()
    const node = workflowDefinition.nodes.find((item) => item.id === nodeId && item.type === 'router')
    if (!node) return
    const routes = parseRouterRoutes(node.data.routes)
    if (!routes.includes(route)) return
    get().updateNodeData(nodeId, { defaultRoute: route })
  },
  addNode: (node) => {
    const { workflowDefinition } = get()
    set({
      workflowDefinition: { ...workflowDefinition, nodes: [...workflowDefinition.nodes, node] },
      isDirty: true,
    })
  },
  removeNode: (nodeId) => {
    const { workflowDefinition, selectedNodeId } = get()
    // Sub-nodes plugged into the deleted step (a Chat Model, Memory or Tool) would hang
    // there parentless — unreachable and blocking validation — so they go with it.
    const attachedSubIds = new Set(
      workflowDefinition.edges
        .filter(e => e.target === nodeId && isPortHandle(e.targetHandle))
        .map(e => e.source),
    )
    const removedIds = new Set([nodeId, ...attachedSubIds])
    const removedEdgeIds = new Set(
      workflowDefinition.edges.filter(e => removedIds.has(e.source) || removedIds.has(e.target)).map(e => e.id),
    )
    set({
      workflowDefinition: {
        ...workflowDefinition,
        nodes: workflowDefinition.nodes.filter(n => !removedIds.has(n.id)),
        edges: workflowDefinition.edges.filter(e => !removedIds.has(e.source) && !removedIds.has(e.target)),
      },
      isDirty: true,
      selectedNodeId: selectedNodeId === nodeId || (selectedNodeId && attachedSubIds.has(selectedNodeId)) ? null : selectedNodeId,
      selectedEdgeId: get().selectedEdgeId && removedEdgeIds.has(get().selectedEdgeId!) ? null : get().selectedEdgeId,
    })
  },
  addEdge: (edge) => {
    const { workflowDefinition } = get()
    set({
      workflowDefinition: { ...workflowDefinition, edges: [...workflowDefinition.edges, edge] },
      isDirty: true,
    })
  },
  removeEdge: (edgeId) => {
    const { workflowDefinition, selectedEdgeId } = get()
    set({
      workflowDefinition: { ...workflowDefinition, edges: workflowDefinition.edges.filter(e => e.id !== edgeId) },
      isDirty: true,
      selectedEdgeId: selectedEdgeId === edgeId ? null : selectedEdgeId,
    })
  },
  setEdgeControlOffset: (edgeId, offset) => {
    const { workflowDefinition } = get()
    set({
      workflowDefinition: { ...workflowDefinition, edges: workflowDefinition.edges.map(e => (e.id === edgeId ? { ...e, controlOffset: offset } : e)) },
      isDirty: true,
    })
  },
  replaceEdge: (edgeId, edge) => {
    const { workflowDefinition } = get()
    set({
      workflowDefinition: { ...workflowDefinition, edges: workflowDefinition.edges.map(e => (e.id === edgeId ? edge : e)) },
      isDirty: true,
    })
  },
  setWorkflowDefinition: (def) => set({ workflowDefinition: def, isDirty: false }),
  applyWorkflowDraft: (def) => set({ workflowDefinition: def, selectedNodeId: null, isDirty: true }),

  saveWorkflow: async () => {
    const { selectedWorkflowId, workflowDefinition } = get()
    if (!selectedWorkflowId) return false
    // Keep the exact immutable draft reference submitted to the API. If the
    // user edits the canvas while the request is in flight, those newer edits
    // must remain dirty after the older snapshot has been saved.
    const submittedDefinition = workflowDefinition
    set({ isSaving: true })
    try {
      const baseVersion = get().workflowBaseVersion
      const res = await api.put<Record<string, unknown>>(`/api/v1/workflows/${selectedWorkflowId}`, {
        definition: submittedDefinition,
        ...(baseVersion !== null ? { baseVersion } : {}),
      })
      if (!res.success) {
        set({ isSaving: false })
        toast.error('Could not save the workflow', { description: res.error })
        return false
      }
      // The server re-validates every save. Mirror its verdict into the
      // workflow list so Run/Activate decisions use current validity.
      const savedRow = res.data && res.data.id === selectedWorkflowId ? mapWorkflowRow(res.data) : null
      set((state) => ({
        isSaving: false,
        saveConflict: null,
        workflowBaseVersion: typeof res.data?.version === 'number' ? res.data.version : state.workflowBaseVersion,
        isDirty: state.selectedWorkflowId === selectedWorkflowId &&
          state.workflowDefinition === submittedDefinition ? false : state.isDirty,
        workflows: savedRow
          ? state.workflows.map((item) => item.id === selectedWorkflowId ? { ...item, ...savedRow } : item)
          : state.workflows,
      }))
      if (savedRow && !savedRow.isValid) {
        const errors = res.data?.validation_errors
        const firstError = Array.isArray(errors) && typeof errors[0] === 'string' ? errors[0] : undefined
        toast.warning('Saved, but this workflow has validation errors', {
          description: firstError ?? 'Fix the errors before activating or running it.',
        })
      }
      return true
    } catch (error) {
      // A failed save must never clear the dirty indicator.
      set({ isSaving: false })
      if (error instanceof ApiClientError && error.status === 409 && error.body.code === 'VERSION_CONFLICT') {
        set({ saveConflict: { currentVersion: Number(error.body.currentVersion ?? 0) } })
        return false
      }
      toast.error('Could not save the workflow', { description: actionErrorMessage(error, 'Please try again.') })
      return false
    }
  },

  resolveSaveConflict: async (choice) => {
    const { selectedWorkflowId, saveConflict } = get()
    if (!selectedWorkflowId || !saveConflict) return
    if (choice === 'reload') {
      await get().fetchWorkflowDefinition(selectedWorkflowId)
      toast.success('Loaded the latest version')
      return
    }
    // Save over it: adopt the stored version as the base, then save again.
    set({ workflowBaseVersion: saveConflict.currentVersion, saveConflict: null })
    await get().saveWorkflow()
  },

  fetchWorkflowDefinition: async (workflowId) => {
    try {
      const res = await api.get<Record<string, unknown>>(`/api/v1/workflows/${workflowId}`)
      if (res.success && res.data) {
        const raw = res.data as Record<string, unknown>
        const def = raw.definition as WorkflowDefinition || EMPTY_WORKFLOW_DEF
        set({ workflowDefinition: def, isDirty: false, workflowBaseVersion: Number(raw.version ?? 0), saveConflict: null })
      }
    } catch { /* non-critical */ }
  },

  // Executions
  executions: [],
  selectedExecutionId: null,
  nodeExecutions: {},
  workflowVersions: {},
  fetchWorkflowVersions: async (workflowId) => {
    try {
      const res = await api.get<{ data: Record<string, unknown>[] }>(`/api/v1/workflows/${workflowId}/versions?pageSize=100`)
      if (res.success && res.data) {
        const versions = (res.data.data || []).map((row) => ({
          version: Number(row.version),
          createdAt: String(row.created_at || ''),
          createdBy: row.created_by ? String(row.created_by) : null,
          definition: (row.definition as WorkflowDefinition) || EMPTY_WORKFLOW_DEF,
        }))
        set((state) => ({ workflowVersions: { ...state.workflowVersions, [workflowId]: versions } }))
      }
    } catch { /* non-critical */ }
  },
  selectExecution: (id) => set({ selectedExecutionId: id }),

  fetchExecutions: async (workflowId) => {
    try {
      const query = workflowId ? `?workflowId=${workflowId}` : ''
      const res = await api.get<{ data: Record<string, unknown>[] }>(`/api/v1/executions${query}`)
      if (res.success && res.data) {
        set({ executions: (res.data.data || []).map(mapExecutionRow) })
      }
    } catch { /* non-critical */ }
  },

  fetchExecutionById: async (executionId) => {
    try {
      const res = await api.get<Record<string, unknown>>(`/api/v1/executions/${encodeURIComponent(executionId)}`)
      if (res.success && res.data) {
        const refreshed = mapExecutionRow(res.data)
        set((state) => {
          const existingIndex = state.executions.findIndex((item) => item.id === executionId)
          if (existingIndex < 0) return { executions: [...state.executions, refreshed] }
          const executions = [...state.executions]
          executions[existingIndex] = { ...executions[existingIndex], ...refreshed, workflow: executions[existingIndex].workflow }
          return { executions }
        })
      }
    } catch { /* transient refresh failures are retried by the detail page */ }
  },

  fetchNodeExecutions: async (executionId) => {
    try {
      // The logs endpoint is paginated. Load every recorded node checkpoint so
      // long workflows do not silently truncate the replay timeline at 200 steps.
      const rows: Record<string, unknown>[] = []
      const pageSize = 200
      let offset = 0
      let hasMore = true
      while (hasMore) {
        const res = await api.get<{ data: Record<string, unknown>[]; pagination?: { hasMore: boolean } }>(
          `/api/v1/executions/${encodeURIComponent(executionId)}/logs?limit=${pageSize}&offset=${offset}`,
        )
        if (!res.success || !res.data) return
        const page = res.data.data || []
        rows.push(...page)
        hasMore = Boolean(res.data.pagination?.hasMore)
        if (!hasMore || page.length === 0) break
        offset += page.length
        if (offset > 100000) throw new Error('Execution node history exceeds the supported pagination range')
      }
      {
        const mapped: NodeExecution[] = rows.map((row) => ({
          id: String(row.id || ''),
          executionId: String(row.execution_id || executionId),
          nodeId: String(row.node_id || ''),
          nodeType: String(row.node_type || 'action') as NodeExecution['nodeType'],
          integrationId: row.integration_id == null ? null : String(row.integration_id),
          status: String(row.status || 'pending') as NodeExecution['status'],
          input: (row.input && typeof row.input === 'object' ? row.input : {}) as Record<string, unknown>,
          output: (row.output && typeof row.output === 'object' ? row.output : {}) as Record<string, unknown>,
          error: (row.error && typeof row.error === 'object' ? row.error : null) as NodeExecution['error'],
          startedAt: row.started_at == null ? null : String(row.started_at),
          finishedAt: row.finished_at == null ? null : String(row.finished_at),
          durationMs: row.duration_ms == null ? null : Number(row.duration_ms),
          retryCount: Number(row.retry_count || 0),
          maxRetries: Number(row.max_retries || 0),
        }))
        set((state) => ({ nodeExecutions: { ...state.nodeExecutions, [executionId]: mapped } }))
      }
    } catch { /* transient refresh failures are retried by the detail page */ }
  },

  trackExecution: (executionId) => {
    set({ selectedExecutionId: executionId })
    if (livePollers.has(executionId)) return
    livePollers.add(executionId)
    const startedAt = Date.now()
    const tick = async () => {
      await Promise.all([get().fetchExecutionById(executionId), get().fetchNodeExecutions(executionId)])
      const status = get().executions.find(item => item.id === executionId)?.status
      if (isTerminalExecution(status) || Date.now() - startedAt > LIVE_POLL_MAX_MS) {
        livePollers.delete(executionId)
        void get().fetchExecutions()
        return
      }
      setTimeout(() => { void tick() }, LIVE_POLL_MS)
    }
    void tick()
  },

  runWorkflow: async (workflowId, triggerData = {}, options) => {
    try {
      const res = await api.post<{ executionId: string }>(`/api/v1/workflows/${workflowId}/execute`, {
        triggerType: 'manual',
        triggerData,
        ...(options?.testModels ? { testModels: true } : {}),
        ...(options?.variableOverrides ? { variableOverrides: options.variableOverrides } : {}),
      })
      if (res.success && res.data) {
        // Poll for status after a short delay
        const execId = res.data.executionId
        // Add a pending execution to the list optimistically
        const newExec: Execution = {
          id: execId,
          workflowId,
          triggeredBy: 'manual',
          triggerData,
          status: 'pending',
          context: {},
          currentNodeId: null,
          startedAt: new Date().toISOString(),
          finishedAt: null,
          durationMs: null,
          createdAt: new Date().toISOString(),
        }
        set((state) => ({ executions: [newExec, ...state.executions] }))

        // Follow the run live: select it and poll its node records until it ends.
        get().trackExecution(execId)
        return true
      }
      toast.error('Could not start the run', { description: res.success ? undefined : res.error })
      return false
    } catch (error) {
      toast.error('Could not start the run', { description: actionErrorMessage(error, 'Please try again.') })
      return false
    }
  },

  // Stats
  stats: EMPTY_STATS,
  fetchStats: async () => {
    try {
      const res = await api.get<DashboardStats>('/api/v1/stats')
      if (res.success && res.data) {
        set({ stats: res.data as DashboardStats })
      }
    } catch { /* non-critical */ }
  },

  // Integrations (loaded from the connector-sdk manifest)
  integrations: [],
  integrationsStatus: 'idle',
  fetchIntegrations: async () => {
    set({ integrationsStatus: 'loading' })
    try {
      const res = await api.get<Integration[]>('/api/v1/integrations')
      if (res.success && res.data) {
        set({ integrations: res.data, integrationsStatus: 'ready' })
      } else {
        set({ integrationsStatus: 'error' })
      }
    } catch (error) {
      console.error('Failed to load the app catalogue', error)
      set({ integrationsStatus: 'error' })
    }
  },

  // Credentials
  credentials: [],
  fetchCredentials: async (projectId) => {
    try {
      const pid = projectId || get().selectedProjectId
      const query = pid ? `?projectId=${pid}` : ''
      const res = await api.get<{ data: Record<string, unknown>[] }>(`/api/v1/credentials${query}${query ? '&' : '?'}pageSize=100`)
      if (res.success && res.data) {
        set({ credentials: (res.data.data || []).map(mapCredentialRow) })
      }
    } catch { /* non-critical */ }
  },
  addCredential: async (params) => {
    try {
      const res = await api.post<Record<string, unknown>>('/api/v1/credentials', {
        projectId: params.projectId,
        integrationId: params.integrationId,
        name: params.name,
        authType: params.authType,
        data: params.data,
      })
      if (res.success && res.data) {
        const newCred = mapCredentialRow(res.data as Record<string, unknown>)
        set((state) => ({ credentials: [newCred, ...state.credentials] }))
        return true
      }
      return false
    } catch {
      return false
    }
  },
  removeCredential: async (id) => {
    try {
      const res = await api.delete(`/api/v1/credentials/${id}`)
      if (res.success) {
        set((state) => ({ credentials: state.credentials.filter(c => c.id !== id) }))
        return true
      }
      return false
    } catch {
      return false
    }
  },
  testCredential: async (id) => {
    try {
      const res = await api.post<{ valid: boolean; error?: string }>(`/api/v1/credentials/${id}/test`)
      if (res.success && res.data?.valid) {
        set((state) => ({
          credentials: state.credentials.map(c => c.id === id ? { ...c, isValid: true, lastTestedAt: new Date().toISOString(), lastError: null } : c),
        }))
        return true
      }
      if (res.success && res.data && !res.data.valid) {
        set((state) => ({ credentials: state.credentials.map(c => c.id === id ? { ...c, isValid: false, lastTestedAt: new Date().toISOString(), lastError: res.data?.error || 'Credential test failed' } : c) }))
      }
      return false
    } catch {
      return false
    }
  },

  // Knowledge Base
  knowledgeBaseItems: [],
  fetchKnowledgeBase: async (projectId) => {
    try {
      const pid = projectId || get().selectedProjectId
      const query = pid ? `?projectId=${pid}` : ''
      const res = await api.get<{ data: Record<string, unknown>[] }>(`/api/v1/knowledge-base${query}${query ? '&' : '?'}pageSize=100`)
      if (res.success && res.data) {
        set({ knowledgeBaseItems: (res.data.data || []).map(mapKbRow) })
      }
    } catch { /* non-critical */ }
  },
  uploadDocument: async (projectId, name, content, tags = [], fileBase64, credentialId) => {
    try {
      const res = await api.post<Record<string, unknown>>('/api/v1/knowledge-base', {
        projectId,
        source: 'upload',
        sourcePath: name,
        ...(fileBase64 !== undefined ? { fileBase64 } : { content }),
        tags,
        ...(credentialId ? { credentialId } : {}),
      })
      if (res.success && res.data) {
        const rows = Array.isArray(res.data) ? res.data : [res.data]
        const newItems = rows.map((row) => mapKbRow(row as Record<string, unknown>))
        set((state) => ({ knowledgeBaseItems: [...newItems, ...state.knowledgeBaseItems] }))
        return newItems.length > 0 ? true : 'Upload failed'
      }
      return 'Upload failed'
    } catch (error) {
      // A refused upload (duplicate, unreadable or oversized file) comes back as an error that carries the reason.
      return error instanceof ApiClientError && error.message ? error.message : 'Upload failed'
    }
  },
  removeDocument: async (id) => {
    try {
      const res = await api.delete(`/api/v1/knowledge-base/${id}`)
      if (res.success) {
        set((state) => ({ knowledgeBaseItems: state.knowledgeBaseItems.filter(kb => kb.id !== id) }))
        return true
      }
      return false
    } catch {
      return false
    }
  },

  // Sidebar
  sidebarOpen: true,
  toggleSidebar: () => set({ sidebarOpen: !get().sidebarOpen }),
  setSidebarOpen: (open: boolean) => set({ sidebarOpen: open }),

  // Canvas bottom panel
  canvasBottomPanelOpen: false,
  toggleCanvasBottomPanel: () => set({ canvasBottomPanelOpen: !get().canvasBottomPanelOpen }),
}))

// ─── Session expiry listener ───────────────────────────
if (typeof window !== 'undefined') {
  window.addEventListener('auth:session-expired', () => {
    useAppStore.getState().logout()
  })
}

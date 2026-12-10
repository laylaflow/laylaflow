'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  ReactFlow,
  ReactFlowProvider,
  ViewportPortal,
  useViewport,
  Background,
  useNodesState,
  useEdgesState,
  useReactFlow,
  type Connection,
  type Edge,
  type EdgeChange,
  type Node,
  type NodeChange,
  type OnConnectEnd,
  type OnNodeDrag,
  BackgroundVariant,
  SelectionMode,
} from '@xyflow/react'
import '@xyflow/react/dist/style.css'
import { useAppStore } from '@/lib/store'
import { type WorkflowNode, type WorkflowEdge, type NodeType } from '@/lib/types'
import { CanvasConnectionLine } from './connection-line'
import { MobileToolsMenu } from './mobile-tools-menu'
import { ExplainDialog, GeneratePromptDialog, ReplaceDraftDialog, RestoreVersionDialog, type ExplainResult, type DraftReview } from './topbar-dialogs'
import { PublishChecklistDialog } from './publish-checklist-dialog'
import { publishChecklistRequestPayload, type ReviewResponse } from '@/services/publish-checklist-view'
import { useIsMobile } from '@/hooks/use-mobile'
import { Sheet, SheetContent, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import { flowEdgeTypes, INSERT_ON_EDGE_EVENT, type InsertOnEdgeDetail } from './flow-edge'
import { TIDY_REQUEST_EVENT } from '@/lib/auto-layout'
import { ADD_NEXT_EVENT, ADD_SUBNODE_EVENT, OPEN_NODE_PROPERTIES_EVENT, type AddNextDetail, type AddSubNodeDetail } from './custom-nodes'
import { SUB_CARD_SIZE } from '@/lib/card-design'
import { isPortHandle, portsFor } from '@/lib/sub-nodes'
import { computeAlignment, ALIGN_THRESHOLD_PX, type AlignmentGuide } from '@/lib/canvas-alignment'
import { findFreeNodePosition, offersNextStepOnDrop, preserveFlowNodeState, propertyPanelNodeId, reconnectedEdge, resolveCanvasDropConfig, validateCanvasConnection } from '@/lib/canvas-graph'
import { needsSaveBeforeRun, runBlocker } from '@/lib/workflow-run-gate'
import { autoLayoutWorkflow, createCanvasClipboard, createCanvasHistory, instantiateCanvasClipboard, parseCanvasClipboard, pasteWarnings, recordCanvasHistory, takeCanvasRedo, takeCanvasUndo, type CanvasClipboard } from '@/lib/canvas-editing'
import { toast } from 'sonner'
// Official LaylaFlow canvas node cards (reference design). The previous renderer is
// untouched — revert this one line to `./custom-nodes` to restore it instantly.
import { nodeTypes } from './official-node-card'
import { AnnotationsLayer, useAnnotationActions } from './annotations-layer'
import { hiddenNodeIds } from '@/lib/annotations'
import { ScheduleChip } from './schedule-chip'
import { LastRunStory } from './last-run-story'
import { AI_TIERS, AI_TIER_LABELS, type AiTier } from '@/lib/ai-tier-constants'
import { SnippetsPanel } from './snippets-panel'
import { NodePicker } from './node-picker'
import { OPEN_DOCTOR_EVENT, OPEN_IMPORT_EVENT, OPEN_NODE_PICKER_EVENT, OPEN_SIMPLE_WIZARD_EVENT, TOGGLE_REVIEW_EVENT } from '@/lib/canvas-events'
import { TOGGLE_SKETCH_EVENT } from './mobile-tools-menu'
import { OPEN_TEMPLATES_EVENT } from './welcome-modal'
import { ConnectAppPrompt, type ConnectPromptTarget } from './connect-app-prompt'
import { validCredentialsFor } from '@/lib/connect-return'
import { PropertyPanel } from './property-panel'
import { WorkspaceErrorBoundary } from '@/components/ui/workspace-error-boundary'
import { WorkflowTestRunner } from './workflow-test-runner'
import { TablePanel } from './table-panel'
import { CommandPalette, type PaletteCommand } from './command-palette'
import { BlastRadiusOverlay } from './blast-radius-overlay'
import { BlastRadiusToolbar, SimulateFailureButton } from './blast-radius-toolbar'
import { SketchLauncher } from './sketch-launcher'
import { CoEditingOverlay } from './co-editing-overlay'
import { SaveConflictDialog } from './save-conflict-dialog'
import { TypedEdgesOverlay } from './typed-edges-overlay'
import { ReviewOverlay } from './review-overlay'
import { ReviewToolbar } from './review-toolbar'
import { InlineNodeEditor } from './inline-node-editor'
import { canDisableStep, isStepDisabled, nextDisabledState, setStepsDisabled } from '@/lib/disabled-steps'
import { CanvasContextMenu, type CanvasContextMenuState } from './canvas-context-menu'
import { useInlineExpansionStore } from '@/lib/inline-expansion-store'
import { NextNodeSuggestions } from './next-node-suggestions'
import { TemplatesLauncher } from './templates-launcher'
import { CostEstimateWidget } from './cost-estimate-widget'
import { EdgeSchemaPreviewOverlay } from './edge-schema-preview'
import { OnboardingTourOverlay } from './onboarding-tour-overlay'
import { DoctorLauncher } from './doctor-launcher'
import { WelcomeModal } from './welcome-modal'
import { CircuitBreakerOverlay } from './circuit-breaker-overlay'
import { RecentChangesButton } from './recent-changes-button'
import { NodeCommentsOverlay } from './node-comments-overlay'
import { ImportLauncher } from './import-launcher'
import { SimpleWorkflowWizard } from './simple-workflow-wizard'
import { AiChatMode } from './ai-chat-mode'
import { OPEN_AI_CHAT_EVENT } from '@/lib/canvas-events'
import { FailureSettingsDialog } from './failure-settings-dialog'
import { NODE_CATEGORIES, getNodeTypeConfig } from '@/lib/node-config'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Switch } from '@/components/ui/switch'
import { ScrollArea } from '@/components/ui/scroll-area'
import {
  ResizablePanelGroup,
  ResizablePanel,
  ResizableHandle,
} from '@/components/ui/resizable'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import {
  Save,
  Play,
  Share2,
  History,
  Settings2,
  Plus,
  ChevronRight,
  ChevronUp,
  ChevronDown,
  Check,
  Terminal,
  Sparkles,
  MessageSquare,
  BookOpen,
  Undo2,
  Redo2,
  Copy,
  ClipboardPaste,
  WandSparkles,
  StickyNote,
  Group,
  Library,
  Search,
  ArrowLeft,
  CheckCircle2,
  Rocket,
  LayoutGrid,
  Upload,
  GitCompare,
  Stethoscope,
  Zap,
  Bot,
  Database,
  Globe,
  Webhook,
  Brain,
  ShieldCheck,
  Plug,
  Send,
  Hand,
  Magnet,
  ZoomIn,
} from 'lucide-react'
import { cn } from '@/lib/utils'
import { CanvasMiniMap, CanvasTelemetry, useCanvasGrid, ZoomBar } from './canvas-chrome'
import { formatDistanceToNow } from 'date-fns'
import { api } from '@/lib/api-client'
import { useCanvasSocket } from '@/hooks/use-canvas-socket'
import type { WorkflowDefinition } from '@/lib/types'
import { createLeadGenerationApprovalWorkflow } from '@/lib/canvas-leadgen-template'

// Convert store WorkflowNode to React Flow Node
function toFlowNode(node: WorkflowNode): Node {
  return {
    id: node.id,
    type: node.type as NodeType,
    position: node.position,
    data: { ...node.data },
  }
}

// Convert store WorkflowEdge to React Flow Edge
function toFlowEdge(edge: WorkflowEdge): Edge {
  return {
    id: edge.id,
    source: edge.source,
    target: edge.target,
    sourceHandle: edge.sourceHandle,
    targetHandle: edge.targetHandle,
    label: edge.label,
    type: isPortHandle(edge.targetHandle) ? 'attach' : 'flow',
  }
}

function ExecutionLogPanel() {
  const executions = useAppStore(s => s.executions)
  const workflowId = useAppStore(s => s.selectedWorkflowId)
  const selectedExecutionId = useAppStore(s => s.selectedExecutionId)
  const selectExecution = useAppStore(s => s.selectExecution)
  const fetchNodeExecutions = useAppStore(s => s.fetchNodeExecutions)

  const workflowExecs = useMemo(
    () => executions
      .filter(e => e.workflowId === workflowId)
      .slice(0, 10),
    [executions, workflowId]
  )

  // When the user picks an execution, surface its per-node status on the canvas
  // by fetching node executions into the store. The badge component on each
  // node reads from this store and renders automatically.
  const handleSelectExecution = useCallback((executionId: string) => {
    if (selectedExecutionId === executionId) {
      // Clicking the same row again clears the overlay.
      selectExecution('')
      return
    }
    selectExecution(executionId)
    void fetchNodeExecutions(executionId)
  }, [selectedExecutionId, selectExecution, fetchNodeExecutions])

  const statusColor: Record<string, string> = {
    completed: 'text-emerald-600 bg-emerald-50',
    running: 'text-amber-600 bg-amber-50',
    failed: 'text-rose-600 bg-rose-50',
    timeout: 'text-rose-600 bg-rose-50',
    pending: 'text-slate-500 bg-slate-50',
    cancelled: 'text-slate-500 bg-slate-50',
    waiting: 'text-amber-600 bg-amber-50',
  }

  return (
    <div className="flex flex-col h-full bg-slate-50/50">
      <div className="flex items-center justify-between px-4 py-2 border-b border-slate-200 bg-white">
        <div className="flex items-center gap-2">
          <Terminal className="w-3.5 h-3.5 text-slate-500" />
          <span className="text-xs font-semibold text-slate-700">Execution Logs</span>
        </div>
        <span className="text-[10px] text-slate-400">
          {workflowExecs.length} recent · click a row to overlay status on the canvas
        </span>
      </div>
      <ScrollArea className="flex-1">
        {workflowExecs.length === 0 ? (
          <div className="flex items-center justify-center py-6">
            <p className="text-xs text-slate-400">No executions yet. Run the workflow to see logs.</p>
          </div>
        ) : (
          <div className="divide-y divide-slate-100">
            {workflowExecs.map(exec => {
              const isSelected = selectedExecutionId === exec.id
              return (
                <button
                  key={exec.id}
                  type="button"
                  onClick={() => handleSelectExecution(exec.id)}
                  className={cn(
                    'flex w-full items-center gap-3 px-4 py-2 text-left transition-colors',
                    isSelected ? 'bg-emerald-50 hover:bg-emerald-100' : 'hover:bg-slate-50',
                  )}
                  aria-pressed={isSelected}
                  title={isSelected ? 'Click again to clear the on-canvas overlay' : 'Overlay this execution\'s per-node status on the canvas'}
                >
                  <div className={cn(
                    'w-1.5 h-1.5 rounded-full shrink-0',
                    exec.status === 'completed' ? 'bg-emerald-500' :
                    exec.status === 'running' ? 'bg-amber-500 animate-pulse' :
                    exec.status === 'failed' || exec.status === 'timeout' ? 'bg-rose-500' :
                    'bg-slate-400'
                  )} />
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-2">
                      <span className="text-[10px] text-slate-500 font-mono">
                        {exec.triggeredBy}
                      </span>
                      <span className={cn(
                        'text-[10px] px-1.5 py-0.5 rounded-full font-medium capitalize',
                        statusColor[exec.status] || 'text-slate-500 bg-slate-50'
                      )}>
                        {exec.status}
                      </span>
                    </div>
                    <p className="text-[10px] text-slate-400 mt-0.5">
                      {exec.startedAt
                        ? formatDistanceToNow(new Date(exec.startedAt), { addSuffix: true })
                        : 'Unknown'}
                      {exec.durationMs ? ` · ${exec.durationMs}ms` : ''}
                    </p>
                  </div>
                </button>
              )
            })}
          </div>
        )}
      </ScrollArea>
    </div>
  )
}

function TopBar({ isMobile = false, panEnabled, setPanEnabled, snapToGridEnabled, setSnapToGridEnabled }: { isMobile?: boolean; panEnabled: boolean; setPanEnabled: (value: boolean) => void; snapToGridEnabled: boolean; setSnapToGridEnabled: (value: boolean) => void }) {
  const { zoomTo } = useReactFlow()
  const { zoom } = useViewport()
  const navigate = useAppStore(s => s.navigate)
  const isDirty = useAppStore(s => s.isDirty)
  const saveWorkflow = useAppStore(s => s.saveWorkflow)
  const runWorkflow = useAppStore(s => s.runWorkflow)
  const selectedWorkflowId = useAppStore(s => s.selectedWorkflowId)
  const workflows = useAppStore(s => s.workflows)
  const workflowVersions = useAppStore(s => s.workflowVersions)
  const fetchWorkflowVersions = useAppStore(s => s.fetchWorkflowVersions)
  const updateWorkflow = useAppStore(s => s.updateWorkflow)
  const publishWorkflow = useAppStore(s => s.publishWorkflow)
  const selectedProjectId = useAppStore(s => s.selectedProjectId)
  const applyWorkflowDraft = useAppStore(s => s.applyWorkflowDraft)

  const [justSaved, setJustSaved] = useState(false)
  const [isGenerating, setIsGenerating] = useState(false)
  const [isExplaining, setIsExplaining] = useState(false)
  const workflowName = workflows.find((item) => item.id === selectedWorkflowId)?.name ?? 'Untitled Workflow'
  const [editingName, setEditingName] = useState(workflowName)
  useEffect(() => { setEditingName(workflowName) }, [workflowName])
  useEffect(() => { if (selectedWorkflowId) void fetchWorkflowVersions(selectedWorkflowId) }, [selectedWorkflowId, fetchWorkflowVersions])

  const handleSave = useCallback(async () => {
    try {
      const ok = await saveWorkflow()
      if (ok) {
        setJustSaved(true)
        setTimeout(() => setJustSaved(false), 2000)
      }
    } catch { /* saveWorkflow handles its own errors internally */ }
  }, [saveWorkflow])

  const currentWorkflow = workflows.find((item) => item.id === selectedWorkflowId)
  const isActive = currentWorkflow?.isActive ?? false
  // Draft / publish model: the canvas edits the draft; production serves the
  // published snapshot. When the two disagree — or nothing was ever
  // published — say so and offer the publish action.
  const draftOutOfSync = currentWorkflow != null && currentWorkflow.publishedVersion !== null && currentWorkflow.version !== currentWorkflow.publishedVersion
  const neverPublished = currentWorkflow != null && currentWorkflow.publishedVersion === null
  const needsPublish = draftOutOfSync || neverPublished
  const [isTogglingActive, setIsTogglingActive] = useState(false)
  // Publish checklist (Play 3): intercepts the publish moment — activating,
  // or promoting draft changes on a live workflow — with the deterministic
  // review the server already provides. Cancelling persists nothing;
  // confirming continues into the gated publish path.
  const [checklistOpen, setChecklistOpen] = useState(false)
  const [checklistReview, setChecklistReview] = useState<ReviewResponse | null>(null)
  const [checklistLoading, setChecklistLoading] = useState(false)
  const [checklistError, setChecklistError] = useState('')

  // Unsaved edits must reach the server before the server decides whether the
  // workflow is valid, active or runnable. A failed save aborts the action and
  // has already told the user why.
  const revalidatedWorkflows = useRef(new Set<string>())
  const ensureSaved = useCallback(async () => {
    const state = useAppStore.getState()
    const id = state.selectedWorkflowId
    const workflow = state.workflows.find((item) => item.id === id)
    const needsSave = needsSaveBeforeRun({
      isDirty: state.isDirty,
      workflow,
      revalidated: id ? revalidatedWorkflows.current.has(id) : true,
    })
    if (!needsSave) return true
    if (id) revalidatedWorkflows.current.add(id)
    return saveWorkflow()
  }, [saveWorkflow])

  // Shared: load the deterministic review, then open the checklist. The
  // publish endpoint re-checks everything behind the gate; this only
  // surfaces it before the user commits.
  const openPublishChecklist = useCallback(async () => {
    if (!selectedWorkflowId) return
    setChecklistError('')
    setChecklistReview(null)
    setChecklistLoading(true)
    setChecklistOpen(true)
    try {
      const built = publishChecklistRequestPayload({
        projectId: selectedProjectId || '',
        workflowId: selectedWorkflowId,
        definition: useAppStore.getState().workflowDefinition,
      })
      if (!built.ok) {
        setChecklistError(built.error)
        return
      }
      const response = await api.post<ReviewResponse>('/api/v1/ai/workflows/review', built.payload)
      if (!response.success) {
        setChecklistError(response.error || 'The publish review could not be loaded.')
        return
      }
      if (!response.data) {
        setChecklistError('The publish review returned no result.')
        return
      }
      setChecklistReview(response.data)
    } catch (error) {
      setChecklistError(error instanceof Error ? error.message : 'The publish review could not be loaded.')
    } finally {
      setChecklistLoading(false)
    }
  }, [selectedWorkflowId, selectedProjectId])

  const handleActiveChange = useCallback(async (nextActive: boolean) => {
    if (!selectedWorkflowId || isTogglingActive) return
    setIsTogglingActive(true)
    try {
      if (!(await ensureSaved())) return
      // Going live IS a publish: the server promotes the saved draft. The
      // checklist surfaces the deterministic review first.
      if (nextActive) {
        await openPublishChecklist()
        return
      }
      const ok = await updateWorkflow(selectedWorkflowId, { isActive: false })
      if (ok) toast.success('Workflow deactivated')
    } finally {
      setIsTogglingActive(false)
    }
  }, [selectedWorkflowId, isTogglingActive, ensureSaved, updateWorkflow, openPublishChecklist])

  // The Publish button (draft differs from the published snapshot, or
  // nothing published yet) funnels into the same review-then-publish flow.
  const handlePublishClick = useCallback(async () => {
    if (!selectedWorkflowId || isTogglingActive) return
    setIsTogglingActive(true)
    try {
      if (!(await ensureSaved())) return
      await openPublishChecklist()
    } finally {
      setIsTogglingActive(false)
    }
  }, [selectedWorkflowId, isTogglingActive, ensureSaved, openPublishChecklist])

  const handleChecklistConfirm = useCallback(async () => {
    if (!selectedWorkflowId) return
    setChecklistOpen(false)
    setIsTogglingActive(true)
    try {
      const ok = await publishWorkflow(selectedWorkflowId)
      if (ok) toast.success('Workflow published', {
        description: 'Webhooks, schedules and API runs now serve this version. Draft edits stay local until the next publish.',
      })
    } finally {
      setIsTogglingActive(false)
    }
  }, [selectedWorkflowId, publishWorkflow])

  const defaultModelTier = useAppStore(state => state.workflowDefinition.defaultModelTier)
  const setDefaultModelTier = useCallback((tier: AiTier | undefined) => {
    const { workflowDefinition } = useAppStore.getState()
    const { defaultModelTier: _previous, ...rest } = workflowDefinition
    useAppStore.setState({ workflowDefinition: tier ? { ...rest, defaultModelTier: tier } : rest, isDirty: true })
  }, [])

  const handleRun = useCallback(async (testModels = false) => {
    if (!selectedWorkflowId) {
      toast.error('Select or create a workflow first')
      return
    }
    if (!(await ensureSaved())) return
    const blocker = runBlocker(useAppStore.getState().workflows.find((item) => item.id === selectedWorkflowId))
    if (blocker === 'invalid') {
      toast.error('This workflow has configuration errors', {
        description: 'Connect every node to a trigger and complete required settings, then run it again.',
      })
      return
    }
    const started = await runWorkflow(selectedWorkflowId, {}, testModels ? { testModels: true } : undefined)
    if (!started) return
    // Run is a manual test run and works whether or not the workflow is
    // active. Activation only controls webhooks, schedules and API/MCP runs.
    const stillInactive = !useAppStore.getState().workflows.find((item) => item.id === selectedWorkflowId)?.isActive
    toast.success(testModels ? 'Test run started on cheaper models' : 'Run started', {
      description: stillInactive
        ? 'Follow it in the Executions panel. Activate the workflow so webhooks and schedules can trigger it.'
        : 'Follow its progress in the Executions panel.',
      ...(stillInactive ? { action: { label: 'Activate', onClick: () => { void handleActiveChange(true) } } } : {}),
    })
  }, [selectedWorkflowId, ensureSaved, handleActiveChange, runWorkflow])

  const [explainResult, setExplainResult] = useState<ExplainResult | null>(null)
  const [promptOpen, setPromptOpen] = useState(false)
  const [draftReview, setDraftReview] = useState<DraftReview | null>(null)
  const pendingDraft = useRef<WorkflowDefinition | null>(null)
  const [chatOpen, setChatOpen] = useState(false)
  // The welcome screen offers "Describe it in words"; it asks the editor to open the chat.
  useEffect(() => {
    const open = () => { if (selectedProjectId && selectedWorkflowId) setChatOpen(true) }
    window.addEventListener(OPEN_AI_CHAT_EVENT, open)
    return () => window.removeEventListener(OPEN_AI_CHAT_EVENT, open)
  }, [selectedProjectId, selectedWorkflowId])
  const [restoreVersion, setRestoreVersion] = useState<number | null>(null)
  const [failureSettingsOpen, setFailureSettingsOpen] = useState(false)

  const handleExplain = async () => {
    if (!selectedProjectId || !selectedWorkflowId) return
    setIsExplaining(true)
    try {
      const response = await api.post<{ explanation: string; validation: { isValid: boolean; warnings: string[] } }>(
        '/api/v1/ai/workflows/explain',
        { projectId: selectedProjectId, workflowId: selectedWorkflowId },
      )
      if (!response.success || !response.data) {
        toast.error(!response.success ? response.error : 'AI explanation returned no result.')
        return
      }
      setExplainResult({ explanation: response.data.explanation, warnings: response.data.validation.warnings || [] })
    } catch {
      toast.error('Could not explain this workflow', { description: 'Check that AI workflow explanation is configured and try again.' })
    } finally {
      setIsExplaining(false)
    }
  }

  const handleGenerate = () => setPromptOpen(true)

  const submitGenerate = async (description: string) => {
    setIsGenerating(true)
    try {
      const response = await api.post<{ definition: WorkflowDefinition; reviewRequired: Array<{ label: string; type: string }>; configurationWarnings: string[]; saved: boolean; executed: boolean }>(
        '/api/v1/ai/workflows/generate',
        { projectId: selectedProjectId, workflowId: selectedWorkflowId, description },
      )
      if (!response.success || !response.data) {
        toast.error(!response.success ? response.error : 'AI workflow generation returned no draft.')
        return
      }
      pendingDraft.current = response.data.definition
      setPromptOpen(false)
      setDraftReview({
        sideEffects: (response.data.reviewRequired || []).map(item => `${item.label} (${item.type})`),
        configWarnings: response.data.configurationWarnings || [],
      })
    } catch {
      toast.error('Could not generate a workflow draft', { description: 'Check that AI workflow generation is configured and try again.' })
    } finally {
      setIsGenerating(false)
    }
  }

  const handleShare = async () => {
    if (!selectedWorkflowId) return
    const url = `${window.location.origin}/app?workflow=${encodeURIComponent(selectedWorkflowId)}`
    try {
      await navigator.clipboard.writeText(url)
      toast.success('Workflow link copied')
    } catch {
      toast.message('Copy this workflow link', { description: url, duration: 15000 })
    }
  }

  return (
    <header className="h-16 flex items-center justify-between gap-3 px-4 border-b border-slate-200/80 bg-white shrink-0 z-10" data-testid="canvas-top-bar">
      {/* Left: back to the workflow list, then Workflows › name (the name can be edited in place). */}
      <div className="flex min-w-0 flex-1 items-center gap-2 md:flex-none">
        <button
          type="button"
          className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-slate-100 text-slate-600 transition-colors hover:bg-slate-200 hover:text-slate-900"
          aria-label="Back to workflows"
          title="Back to workflows"
          data-testid="canvas-back"
          onClick={() => navigate('project', selectedProjectId ? { projectId: selectedProjectId } : undefined)}
        >
          <ArrowLeft className="h-4 w-4" />
        </button>
        <nav aria-label="Breadcrumb" className="flex min-w-0 items-center gap-1.5 pl-1 text-[15px]" data-testid="canvas-breadcrumb">
          <button type="button" className="hidden shrink-0 text-slate-500 hover:text-slate-800 md:inline" onClick={() => navigate('project', selectedProjectId ? { projectId: selectedProjectId } : undefined)}>Production Automation</button>
          <ChevronRight className="hidden h-4 w-4 shrink-0 text-slate-400 md:block" />
          <Input
            value={editingName}
            aria-label="Workflow name"
            onChange={e => setEditingName(e.target.value)}
            onBlur={async () => { if (selectedWorkflowId && editingName.trim() && editingName.trim() !== workflowName) await updateWorkflow(selectedWorkflowId, { name: editingName.trim() }) }}
            className="h-8 w-full min-w-0 md:w-64 px-1.5 text-[15px] font-semibold text-slate-900 border-transparent shadow-none hover:border-slate-200 focus-visible:border-violet-300 focus-visible:ring-violet-500/20 bg-transparent"
          />
        </nav>
      </div>

      <div className="hidden min-w-0 flex-1 items-center justify-center gap-2 xl:flex" data-testid="reference-canvas-controls">
        <span className="rounded border border-[#145B48] bg-[#0D241F] px-2 py-1 font-mono text-[9px] font-semibold tracking-[.1em] text-[#34D399]">● SIMULATION: ACTIVE</span>
        <button type="button" aria-pressed={panEnabled} onClick={() => setPanEnabled(!panEnabled)} className={cn("flex h-8 items-center gap-1.5 rounded border px-2.5 font-mono text-[10px]", panEnabled ? "border-[#334155] bg-[#172333] text-[#DCE5F2]" : "border-[#263144] text-[#8291A6]")}><Hand className="h-3.5 w-3.5" />Pan</button>
        <button type="button" onClick={() => { void zoomTo(1, { duration: 150 }) }} className="h-8 rounded border border-[#263144] bg-[#0D1017] px-2.5 font-mono text-[10px] text-[#C5D0DF]" title="Reset zoom to 100%"><ZoomIn className="h-3.5 w-3.5" />Zoom {Math.round(zoom * 100)}%</button>
        <button type="button" aria-pressed={snapToGridEnabled} onClick={() => setSnapToGridEnabled(!snapToGridEnabled)} className={cn("flex h-8 items-center gap-1.5 rounded border px-2.5 font-mono text-[10px]", snapToGridEnabled ? "border-[#334155] bg-[#172333] text-[#DCE5F2]" : "border-[#263144] text-[#8291A6]")}><Magnet className="h-3.5 w-3.5" />Snap-to-Grid</button>
        <span className="mx-1 h-5 w-px bg-[#263144]" />
        <button type="button" aria-label="Undo" title="Undo" onClick={() => window.dispatchEvent(new Event('laylaflow:canvas-undo'))} className="grid h-8 w-8 place-items-center rounded border border-[#263144] text-[#A9B6C9] hover:bg-[#172333]"><Undo2 className="h-4 w-4" /></button>
        <button type="button" aria-label="Redo" title="Redo" onClick={() => window.dispatchEvent(new Event('laylaflow:canvas-redo'))} className="grid h-8 w-8 place-items-center rounded border border-[#263144] text-[#A9B6C9] hover:bg-[#172333]"><Redo2 className="h-4 w-4" /></button>
      </div>

      {/* Right: execute and publish actions. */}
      <div className="flex shrink-0 items-center gap-2 md:gap-2.5">
        {/* How this workflow runs: manual, or the schedule from its Schedule step. */}
        <div data-testid="canvas-schedule-chip"><ScheduleChip /></div>
        <label
          data-testid="canvas-active-toggle"
          className="hidden lg:flex items-center gap-1.5 text-xs text-slate-500"
          title="Active workflows respond to webhooks and schedules with their published version. You can still run an inactive workflow manually."
        >
          <Switch
            checked={isActive}
            onCheckedChange={(checked) => { void handleActiveChange(checked) }}
            disabled={!selectedWorkflowId || isTogglingActive}
            aria-label="Workflow active"
          />
          {isActive ? 'Active' : 'Inactive'}
        </label>

        <div className="hidden md:flex items-center gap-1.5 px-1" data-testid="save-status-wrap">
          {isDirty
            ? <span className="h-2.5 w-2.5 rounded-full bg-amber-400" aria-hidden />
            : <CheckCircle2 className="h-5 w-5 fill-emerald-500 text-white" aria-hidden />}
          <span className="text-[13px] text-slate-600" data-testid="save-status">
            {isDirty ? 'Unsaved changes' : justSaved ? 'Saved just now' : needsPublish && !neverPublished ? 'Saved · not published' : 'Saved'}
          </span>
        </div>

        <Button
          variant="outline"
          size="sm"
          className="h-10 w-10 p-0 rounded-xl border-slate-200 text-slate-600 shadow-sm hover:border-slate-300"
          title={isDirty ? 'Save (Ctrl/Cmd+S)' : 'Saved'}
          aria-label="Save"
          data-testid="save-workflow"
          onClick={handleSave}
        >
          {justSaved ? <Check className="h-4 w-4 text-emerald-500" /> : <Save className="h-4 w-4" />}
        </Button>

        {/* The three AI helpers sit on the bar as buttons, not in a menu. */}
        <div className="hidden md:flex items-center gap-0.5 rounded-xl border border-violet-200 bg-white p-0.5 shadow-sm" role="toolbar" aria-label="AI helpers" data-testid="canvas-ai-menu">
          <button type="button" className={AI_BUTTON} disabled={isGenerating || !selectedProjectId || !selectedWorkflowId} onClick={handleGenerate} title="AI Draft: describe a workflow and get a draft" data-testid="ai-draft">
            <Sparkles className="h-4 w-4" /><span className="hidden min-[1900px]:inline">{isGenerating ? 'Generating…' : 'AI Draft'}</span>
          </button>
          <button type="button" className={AI_BUTTON} disabled={!selectedProjectId || !selectedWorkflowId} onClick={() => setChatOpen(true)} title="AI Chat: refine a workflow in chat before it reaches the canvas" data-testid="open-ai-chat">
            <MessageSquare className="h-4 w-4" /><span className="hidden min-[1900px]:inline">AI Chat</span>
          </button>
          <button type="button" className={AI_BUTTON} disabled={isExplaining || !selectedProjectId || !selectedWorkflowId || isDirty} onClick={() => { void handleExplain() }} title={isDirty ? 'Explain: save changes first' : 'Explain: plain-language summary of the saved workflow'} data-testid="ai-explain">
            <BookOpen className="h-4 w-4" /><span className="hidden min-[1900px]:inline">{isExplaining ? 'Explaining…' : 'Explain'}</span>
          </button>
        </div>

        <div className="inline-flex rounded-xl shadow-sm">
          <Button
            size="sm"
            variant="outline"
            className="h-10 rounded-xl rounded-r-none border-slate-200 px-4 text-[14px] font-semibold gap-2 text-slate-900 hover:border-slate-300"
            data-testid="test-run"
            onClick={() => { void handleRun() }}
          >
            <Play className="h-4 w-4 fill-current" /> EXECUTE FLOW
          </Button>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button size="sm" aria-label="More ways to run" variant="outline" className="h-10 w-8 p-0 rounded-xl rounded-l-none border-l-0 border-slate-200 text-slate-600 hover:border-slate-300">
                <ChevronDown className="h-3.5 w-3.5" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-72">
              <DropdownMenuItem onClick={() => { void handleRun() }}>
                <div><p className="text-sm">Run</p><p className="text-xs text-slate-500">Uses the models set on each step.</p></div>
              </DropdownMenuItem>
              <DropdownMenuItem onClick={() => { void handleRun(true) }}>
                <div><p className="text-sm">Test with cheaper models</p><p className="text-xs text-slate-500">AI steps use each provider's Fast model. Results may be weaker than a real run.</p></div>
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuLabel className="text-xs text-slate-500">AI steps without their own model tier</DropdownMenuLabel>
              <DropdownMenuRadioGroup value={defaultModelTier ?? 'step'} onValueChange={value => setDefaultModelTier(value === 'step' ? undefined : value as AiTier)}>
                <DropdownMenuRadioItem value="step" className="text-xs">Use the model set on each step</DropdownMenuRadioItem>
                {AI_TIERS.map(tier => <DropdownMenuRadioItem key={tier} value={tier} className="text-xs">{AI_TIER_LABELS[tier].label}</DropdownMenuRadioItem>)}
              </DropdownMenuRadioGroup>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>

        <Button
          size="sm"
          data-testid="publish-workflow"
          className="h-10 rounded-xl px-5 text-[14px] font-semibold gap-2 text-white border-0 bg-gradient-to-r from-violet-600 to-indigo-600 shadow-[0_6px_16px_-6px_rgba(109,40,217,0.6)] hover:from-violet-700 hover:to-indigo-700 disabled:from-violet-300 disabled:to-indigo-300 disabled:opacity-100 disabled:shadow-none"
          disabled={!needsPublish || isTogglingActive || isDirty || !selectedWorkflowId}
          title={!needsPublish ? 'The published version is up to date' : isDirty ? 'Save changes before publishing' : neverPublished ? 'Publish this workflow to make it respond to triggers' : 'Promote the saved draft — webhooks and schedules keep the published version until you publish'}
          onClick={() => { void handlePublishClick() }}
        >
          <Rocket className="h-4 w-4" />
          {needsPublish ? 'Publish' : 'Published'}
        </Button>

        {isMobile && (
          <MobileToolsMenu
            isActive={isActive}
            activeBusy={isTogglingActive}
            onActiveChange={checked => { void handleActiveChange(checked) }}
            canExplain={!!selectedProjectId && !!selectedWorkflowId && !isDirty}
            explaining={isExplaining}
            onExplain={handleExplain}
            canGenerate={!!selectedProjectId && !!selectedWorkflowId}
            generating={isGenerating}
            onGenerate={handleGenerate}
            onShare={handleShare}
          />
        )}

        {/* Every action sits on the bar itself, one button each; Versions opens the list of saved versions. */}
        <div className="hidden md:flex items-center gap-0.5 rounded-xl border border-slate-200 bg-white p-0.5 shadow-sm" role="toolbar" aria-label="Workflow actions" data-testid="canvas-actions">
          <button type="button" className={BAR_BUTTON} onClick={handleShare} title="Share" aria-label="Share" data-testid="action-share"><Share2 className="h-4 w-4" /></button>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button type="button" className={BAR_BUTTON} title="Versions" aria-label="Versions" data-testid="action-versions"><History className="h-4 w-4" /></button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-64">
              {(selectedWorkflowId ? (workflowVersions[selectedWorkflowId] || []) : []).length === 0 ? (
                <DropdownMenuItem disabled className="text-xs">No saved versions yet</DropdownMenuItem>
              ) : (selectedWorkflowId ? (workflowVersions[selectedWorkflowId] || []) : []).slice(0, 10).map((version) => (
                <DropdownMenuItem key={version.version} className="text-xs" onSelect={() => setRestoreVersion(version.version)}>
                  <span className="flex-1">Version {version.version}</span>
                  <span className="text-slate-400 ml-2">{version.createdAt ? formatDistanceToNow(new Date(version.createdAt), { addSuffix: true }) : ''}</span>
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
          <button type="button" className={BAR_BUTTON} disabled={!selectedWorkflowId} onClick={() => setFailureSettingsOpen(true)} title="Failure settings" aria-label="Failure settings" data-testid="action-failure-settings"><Settings2 className="h-4 w-4" /></button>
          <span className="mx-0.5 h-5 w-px bg-slate-200" aria-hidden />
          <button type="button" className={BAR_BUTTON} disabled={!selectedWorkflowId} onClick={() => window.dispatchEvent(new Event(OPEN_TEMPLATES_EVENT))} title="Templates" aria-label="Templates" data-testid="action-templates"><LayoutGrid className="h-4 w-4" /></button>
          <button type="button" className={BAR_BUTTON} disabled={!selectedWorkflowId} onClick={() => window.dispatchEvent(new Event(OPEN_IMPORT_EVENT))} title="Import" aria-label="Import" data-testid="action-import"><Upload className="h-4 w-4" /></button>
          <button type="button" className={BAR_BUTTON} disabled={!selectedWorkflowId} onClick={() => window.dispatchEvent(new Event(OPEN_SIMPLE_WIZARD_EVENT))} title="Simple wizard" aria-label="Simple wizard" data-testid="action-wizard"><WandSparkles className="h-4 w-4" /></button>
          <span className="mx-0.5 h-5 w-px bg-slate-200" aria-hidden />
          <button type="button" className={BAR_BUTTON} disabled={!selectedWorkflowId} onClick={() => window.dispatchEvent(new Event(TOGGLE_REVIEW_EVENT))} title="Review changes" aria-label="Review changes" data-testid="action-review"><GitCompare className="h-4 w-4" /></button>
          <button type="button" className={BAR_BUTTON} disabled={!selectedWorkflowId} onClick={() => window.dispatchEvent(new Event(OPEN_DOCTOR_EVENT))} title="Doctor" aria-label="Doctor" data-testid="action-doctor"><Stethoscope className="h-4 w-4" /></button>
        </div>
      </div>

      <ExplainDialog result={explainResult} onClose={() => setExplainResult(null)} />
      <FailureSettingsDialog
        open={failureSettingsOpen}
        onClose={() => setFailureSettingsOpen(false)}
        workflowId={selectedWorkflowId}
        workflowName={workflowName}
      />
      <AiChatMode
        open={chatOpen}
        onClose={() => setChatOpen(false)}
        projectId={selectedProjectId}
        workflowId={selectedWorkflowId}
        onDraft={(definition, review) => { pendingDraft.current = definition; setDraftReview(review); setChatOpen(false) }}
      />
      <GeneratePromptDialog open={promptOpen} busy={isGenerating} onClose={() => setPromptOpen(false)} onSubmit={description => { void submitGenerate(description) }} />
      <ReplaceDraftDialog
        review={draftReview}
        onCancel={() => { pendingDraft.current = null; setDraftReview(null) }}
        onConfirm={() => {
          if (pendingDraft.current) applyWorkflowDraft(pendingDraft.current)
          pendingDraft.current = null
          setDraftReview(null)
        }}
      />
      <RestoreVersionDialog
        version={restoreVersion}
        dirty={isDirty}
        onCancel={() => setRestoreVersion(null)}
        onConfirm={() => {
          const target = (selectedWorkflowId ? workflowVersions[selectedWorkflowId] || [] : []).find(item => item.version === restoreVersion)
          if (target) {
            applyWorkflowDraft(structuredClone(target.definition))
            toast.success(`Version ${target.version} loaded`, { description: 'Press Save to keep it.' })
          }
          setRestoreVersion(null)
        }}
      />
      <PublishChecklistDialog
        open={checklistOpen}
        review={checklistReview}
        loading={checklistLoading}
        error={checklistError}
        onCancel={() => setChecklistOpen(false)}
        onConfirm={() => { void handleChecklistConfirm() }}
      />
    </header>
  )
}

/** The thin lines drawn while a dragged step lines up with another one. */
function AlignmentGuides({ guides }: { guides: AlignmentGuide[] }) {
  if (guides.length === 0) return null
  return (
    <ViewportPortal>
      <svg width={1} height={1} style={{ position: 'absolute', left: 0, top: 0, overflow: 'visible', pointerEvents: 'none' }} data-testid="alignment-guides">
        {guides.map(guide => guide.orientation === 'vertical'
          ? <line key={`v${guide.position}`} x1={guide.position} x2={guide.position} y1={guide.start - 12} y2={guide.end + 12} stroke="#d946ef" strokeWidth={1} strokeDasharray="4 3" />
          : <line key={`h${guide.position}`} y1={guide.position} y2={guide.position} x1={guide.start - 12} x2={guide.end + 12} stroke="#d946ef" strokeWidth={1} strokeDasharray="4 3" />)}
      </svg>
    </ViewportPortal>
  )
}

/** One icon button of the canvas toolbar. */
/** A button on the top bar's action group. */
const AI_BUTTON = 'inline-flex h-9 items-center justify-center gap-1.5 rounded-lg px-2.5 text-[13px] font-semibold text-violet-700 transition-colors hover:bg-violet-50 disabled:pointer-events-none disabled:opacity-40'
const BAR_BUTTON = 'inline-flex h-9 w-9 items-center justify-center rounded-lg text-slate-600 transition-colors hover:bg-slate-100 hover:text-slate-900 disabled:pointer-events-none disabled:opacity-40'
const TOOL = 'flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-slate-600 transition-colors hover:bg-slate-100 hover:text-slate-900 disabled:pointer-events-none disabled:opacity-35'

function CanvasArea({ panEnabled, setPanEnabled, snapToGridEnabled, setSnapToGridEnabled }: { panEnabled: boolean; setPanEnabled: (value: boolean | ((current: boolean) => boolean)) => void; snapToGridEnabled: boolean; setSnapToGridEnabled: (value: boolean | ((current: boolean) => boolean)) => void }) {
  const workflowDefinition = useAppStore(s => s.workflowDefinition)
  const setSelectedNode = useAppStore(s => s.setSelectedNode)
  const removeNode = useAppStore(s => s.removeNode)
  const addNode = useAppStore(s => s.addNode)
  const addEdge = useAppStore(s => s.addEdge)
  const removeEdge = useAppStore(s => s.removeEdge)

  const { screenToFlowPosition, fitView, setCenter, getNodes, getZoom } = useReactFlow()

  // Touch screens have no middle or right button, so one finger pans the canvas and two fingers pinch to zoom.
  const [touchDevice, setTouchDevice] = useState(false)
  const [grid, setGrid] = useCanvasGrid()
  useEffect(() => {
    const query = window.matchMedia('(pointer: coarse)')
    const update = () => setTouchDevice(query.matches)
    update()
    query.addEventListener('change', update)
    return () => query.removeEventListener('change', update)
  }, [])
  const [paletteOpen, setPaletteOpen] = useState(false)
  // The "add a step" picker. `pickerConnected` is true when the step will hang off an existing step (a port's "+", a dropped connector, a connection).
  const [pickerOpen, setPickerOpen] = useState(false)
  const [pickerConnected, setPickerConnected] = useState(false)
  // Set when a step for an app with no connection yet was just added, to offer connecting it.
  const [connectTarget, setConnectTarget] = useState<ConnectPromptTarget | null>(null)
  // Simple Workflow Wizard: opens from the ⋮ menu in the top bar.
  const [wizardOpen, setWizardOpen] = useState(false)
  useEffect(() => {
    const show = () => setWizardOpen(true)
    window.addEventListener(OPEN_SIMPLE_WIZARD_EVENT, show)
    return () => window.removeEventListener(OPEN_SIMPLE_WIZARD_EVENT, show)
  }, [])
  const selectedWorkflowIdForTools = useAppStore(s => s.selectedWorkflowId)
  const workflowBaseVersion = useAppStore(s => s.workflowBaseVersion)
  const seededWorkflowId = useRef<string | null>(null)

  // The reference lead-generation graph is the starting canvas for a newly
  // loaded, truly empty workflow. Wait for the server version to arrive first:
  // this prevents an initial empty store frame from overwriting a saved graph.
  useEffect(() => {
    const workflowId = selectedWorkflowIdForTools
    if (!workflowId || workflowBaseVersion === null || seededWorkflowId.current === workflowId) return
    seededWorkflowId.current = workflowId
    const current = useAppStore.getState().workflowDefinition
    if (current.nodes.length !== 0 || current.edges.length !== 0) return
    useAppStore.getState().applyWorkflowDraft(createLeadGenerationApprovalWorkflow())
  }, [selectedWorkflowIdForTools, workflowBaseVersion, workflowDefinition.nodes.length, workflowDefinition.edges.length])

  // Inline approval controls resolve a real pending approval when the current
  // execution is selected. Unbound demo nodes only stage a draft decision.
  useEffect(() => {
    const onApprovalDecision = async (event: Event) => {
      const detail = (event as CustomEvent<{ nodeId?: string; decision?: 'approved' | 'rejected' }>).detail
      if (!detail?.nodeId || !['approved', 'rejected'].includes(String(detail.decision))) return
      const state = useAppStore.getState()
      const node = state.workflowDefinition.nodes.find(item => item.id === detail.nodeId)
      if (!node || node.type !== 'human_approval') return
      const decision = detail.decision as 'approved' | 'rejected'
      try {
        const response = await api.get<Array<{
          id: string
          node_id: string
          execution?: { id: string; currentNodeId: string | null; workflowName: string }
        }>>('/api/v1/approvals?status=pending')
        if (!response.success) throw new Error(response.error)
        const workflowName = state.workflows.find(item => item.id === state.selectedWorkflowId)?.name
        const matches = (response.data ?? []).filter(item =>
          item.node_id === node.id &&
          item.execution?.currentNodeId === node.id &&
          (state.selectedExecutionId
            ? item.execution.id === state.selectedExecutionId
            : item.execution.workflowName === workflowName)
        )
        if (matches.length > 1) {
          toast.error('Select the exact execution before resolving this approval', {
            description: 'Open Execution Logs and select the run waiting at this approval gate.',
          })
          return
        }
        if (matches.length === 1) {
          const approval = matches[0]
          const resolved = await api.patch(`/api/v1/approvals/${encodeURIComponent(approval.id)}`, {
            status: decision,
            responseData: {},
          })
          if (!resolved.success) throw new Error(resolved.error)
          toast.success(decision === 'approved' ? 'Approval recorded' : 'Approval rejected', {
            description: 'The workflow execution is being resumed.',
          })
          void useAppStore.getState().fetchExecutionById(approval.execution!.id)
          return
        }
        useAppStore.getState().updateNodeData(node.id, { approvalDecision: decision, status: decision })
        toast.info('Decision staged in workflow draft', {
          description: 'No pending live approval was found for this node and execution. This draft change does not execute the downstream action.',
        })
      } catch (error) {
        toast.error('Could not resolve approval', {
          description: error instanceof Error ? error.message : 'The approval request failed.',
        })
      }
    }
    window.addEventListener('laylaflow:approval-decision', onApprovalDecision)
    return () => window.removeEventListener('laylaflow:approval-decision', onApprovalDecision)
  }, [])
  // Set when the palette was opened from a "+" on an output port: the chosen node is then placed after it and connected.
  // Keep the whole workflow in view when the canvas area changes size (a panel opens, the window resizes),
  // until the person pans or zooms themselves. Fit to view hands control back to auto-fit.
  const viewMovedByUser = useRef(false)
  useEffect(() => {
    const pane = document.querySelector('.react-flow')
    if (!pane || typeof ResizeObserver === 'undefined') return
    let timer: ReturnType<typeof setTimeout> | undefined
    let lastWidth = pane.clientWidth
    let lastHeight = pane.clientHeight
    const observer = new ResizeObserver(() => {
      if (Math.abs(pane.clientWidth - lastWidth) < 24 && Math.abs(pane.clientHeight - lastHeight) < 24) return
      lastWidth = pane.clientWidth
      lastHeight = pane.clientHeight
      if (viewMovedByUser.current) return
      clearTimeout(timer)
      timer = setTimeout(() => { void fitView({ padding: 0.18, maxZoom: 1, minZoom: 0.05, duration: 200 }) }, 150)
    })
    observer.observe(pane)
    return () => { clearTimeout(timer); observer.disconnect() }
  }, [fitView])
  const addAfterRef = useRef<AddNextDetail | InsertOnEdgeDetail | { at: { x: number; y: number } } | null>(null)
  const openPalette = useCallback((open: boolean | ((previous: boolean) => boolean)) => {
    setPaletteOpen(previous => {
      const next = typeof open === 'function' ? open(previous) : open
      // The palette closes just before it runs the chosen command, so clear after that command has read it.
      if (!next) setTimeout(() => { addAfterRef.current = null }, 0)
      return next
    })
  }, [])
  const openAddPicker = useCallback((connected: boolean) => {
    setPickerConnected(connected)
    setPickerOpen(true)
  }, [])
  const onPickerOpenChange = useCallback((open: boolean) => {
    setPickerOpen(open)
    // The picked step reads where it goes before the picker finishes closing, so clear after that.
    if (!open) setTimeout(() => { addAfterRef.current = null }, 0)
  }, [])
  useEffect(() => {
    const onAddNext = (event: Event) => {
      addAfterRef.current = (event as CustomEvent<AddNextDetail>).detail
      openAddPicker(true)
    }
    const onInsert = (event: Event) => {
      addAfterRef.current = (event as CustomEvent<InsertOnEdgeDetail>).detail
      openAddPicker(true)
    }
    const onOpenPicker = () => { addAfterRef.current = null; openAddPicker(false) }
    window.addEventListener(OPEN_NODE_PICKER_EVENT, onOpenPicker)
    // A card asked for its settings (the AI Agent's Add Tool when every Tool port is in use): select it.
    const onOpenProperties = (event: Event) => { const nodeId = (event as CustomEvent<{ nodeId: string }>).detail?.nodeId; if (nodeId) setSelectedNode(nodeId) }
    window.addEventListener(OPEN_NODE_PROPERTIES_EVENT, onOpenProperties)
    // "+" under a step's port: add a sub-node, copy the step's current model into it, and plug it in. Nothing runs
    // differently until the person edits the sub-node, because it starts with the values the step already had.
    const onAddSubNode = (event: Event) => {
      const { nodeId, handle } = (event as CustomEvent<AddSubNodeDetail>).detail
      const definition = useAppStore.getState().workflowDefinition
      const parent = definition.nodes.find(node => node.id === nodeId)
      const ports = portsFor(parent?.type ?? '')
      const port = ports.find(item => item.handle === handle)
      const config = port ? getNodeTypeConfig(port.accepts) : undefined
      if (!parent || !port || !config) return
      // A Chat Model starts with the values the step already had; Memory and Tool start with their safe defaults.
      // A second Tool on the same port sits to the right of the first.
      const inherited = port.accepts === 'chat_model' ? Object.fromEntries((['provider', 'model', 'credentialId', 'temperature', 'maxTokens'] as const).filter(key => parent.data[key] !== undefined && parent.data[key] !== '').map(key => [key, parent.data[key]])) : {}
      // Sit under the port's own spot so two sub-nodes on one step do not overlap.
      const slot = ports.indexOf(port)
      const alreadyThere = definition.edges.filter(edge => edge.target === nodeId && edge.targetHandle === handle).length
      const sub: WorkflowNode = {
        id: `node-${crypto.randomUUID()}`, type: port.accepts,
        position: findFreeNodePosition(definition.nodes, { x: parent.position.x - 40 + slot * (SUB_CARD_SIZE.width + 16) + alreadyThere * (SUB_CARD_SIZE.width + 16), y: parent.position.y + 170 }),
        data: { ...structuredClone(config.defaultData), ...inherited },
      }
      const connection: Connection = { source: sub.id, target: nodeId, sourceHandle: 'attach', targetHandle: handle }
      const reason = validateCanvasConnection(connection, { ...definition, nodes: [...definition.nodes, sub] })
      if (reason) { toast.error(`${port.label} not added`, { description: reason }); return }
      addNode(sub)
      addEdge({ id: `e-${crypto.randomUUID()}`, source: sub.id, target: nodeId, sourceHandle: 'attach', targetHandle: handle })
      setSelectedNode(sub.id)
    }
    window.addEventListener(ADD_NEXT_EVENT, onAddNext)
    window.addEventListener(INSERT_ON_EDGE_EVENT, onInsert)
    window.addEventListener(ADD_SUBNODE_EVENT, onAddSubNode)
    return () => {
      window.removeEventListener(ADD_SUBNODE_EVENT, onAddSubNode)
      window.removeEventListener(ADD_NEXT_EVENT, onAddNext)
      window.removeEventListener(INSERT_ON_EDGE_EVENT, onInsert)
      window.removeEventListener(OPEN_NODE_PICKER_EVENT, onOpenPicker)
      window.removeEventListener(OPEN_NODE_PROPERTIES_EVENT, onOpenProperties)
    }
  }, [openAddPicker])

  const [nodes, setNodes, onNodesChange] = useNodesState(workflowDefinition.nodes.map(toFlowNode))
  const [edges, setEdges, onEdgesChange] = useEdgesState(workflowDefinition.edges.map(toFlowEdge))
  // Live alignment: while ONE step is dragged it snaps to line up with the other steps
  // (edges and centres) and the lines it lined up with are drawn. Dragging several steps
  // together moves them as they are, and the lines disappear on drop.
  const [alignGuides, setAlignGuides] = useState<AlignmentGuide[]>([])
  const nodesRef = useRef<Node[]>([])
  useEffect(() => { nodesRef.current = nodes }, [nodes])
  const handleNodesChange = useCallback((changes: NodeChange<Node>[]) => {
    const moves = changes.filter(change => change.type === 'position' && change.position)
    if (moves.length === 0) { if (changes.some(change => change.type === 'position')) setAlignGuides([]); onNodesChange(changes); return }
    const dragging = moves.filter(change => change.type === 'position' && change.dragging)
    if (dragging.length !== 1 || moves.length !== 1) {
      setAlignGuides([])
      onNodesChange(changes)
      return
    }
    const move = dragging[0] as Extract<NodeChange<Node>, { type: 'position' }>
    const current = nodesRef.current.find(node => node.id === move.id)
    if (!current || !move.position) { onNodesChange(changes); return }
    const toRect = (node: Node, position = node.position) => ({ x: position.x, y: position.y, width: node.measured?.width ?? node.width ?? 200, height: node.measured?.height ?? node.height ?? 80 })
    const others = nodesRef.current.filter(node => node.id !== move.id && !node.hidden).map(node => toRect(node))
    const zoom = Math.max(0.2, getZoom())
    const { dx, dy, guides } = computeAlignment(toRect(current, move.position), others, ALIGN_THRESHOLD_PX / zoom)
    setAlignGuides(guides)
    if (dx === 0 && dy === 0) { onNodesChange(changes); return }
    onNodesChange(changes.map(change => change === move ? { ...move, position: { x: move.position!.x + dx, y: move.position!.y + dy } } : change))
  }, [onNodesChange, getZoom])
  const selectedWorkflowId = useAppStore(s => s.selectedWorkflowId)
  const applyRemoteNodePosition = useCallback((nodeId: string, position: { x: number; y: number }, committed: boolean) => {
    setNodes(current => current.map(node => node.id === nodeId ? { ...node, position } : node))
    if (committed) {
      const current = useAppStore.getState().workflowDefinition
      const updatedNodes = current.nodes.map(node => node.id === nodeId ? { ...node, position } : node)
      useAppStore.setState({ workflowDefinition: { ...current, nodes: updatedNodes }, isDirty: true })
    }
  }, [setNodes])
  const applyRemoteSave = useCallback((version: number) => {
    const state = useAppStore.getState()
    if (state.workflowBaseVersion !== null && version <= state.workflowBaseVersion) return
    if (!state.selectedWorkflowId) return
    if (state.isDirty) {
      toast.info('A teammate saved this workflow', {
        description: 'You have unsaved changes. When you save, you will be asked which version to keep.',
      })
      return
    }
    void state.fetchWorkflowDefinition(state.selectedWorkflowId).then(() => {
      toast.info('A teammate saved this workflow — your canvas is now up to date')
    })
  }, [])
  const { broadcastWorkflowNodePosition, broadcastWorkflowSaved } = useCanvasSocket({
    room: selectedWorkflowId,
    workflowId: selectedWorkflowId,
    onWorkflowNodePosition: applyRemoteNodePosition,
    onWorkflowSaved: applyRemoteSave,
  })
  // Tell teammates when *our* save succeeds so their canvas can catch up.
  useEffect(() => {
    return useAppStore.subscribe((state, previous) => {
      if (previous.isSaving && !state.isSaving && state.selectedWorkflowId &&
          state.workflowBaseVersion !== null && state.workflowBaseVersion !== previous.workflowBaseVersion) {
        broadcastWorkflowSaved(state.selectedWorkflowId, state.workflowBaseVersion)
      }
    })
  }, [broadcastWorkflowSaved])
  const history = useRef(createCanvasHistory())
  const previousDefinition = useRef(workflowDefinition)
  const restoringHistory = useRef(false)
  const clipboard = useRef<CanvasClipboard | null>(null)
  const historyWorkflowId = useRef(selectedWorkflowId)
  const [historyAvailability, setHistoryAvailability] = useState({ canUndo: false, canRedo: false, canPaste: false })

  // Subscribe to the external workflow store so history changes are recorded
  // at the source of truth. State updates happen in the subscription callback,
  // not synchronously inside an effect.
  useEffect(() => {
    let awaitingWorkflowSwitchDefinition = false
    const unsubscribe = useAppStore.subscribe((state, previousState) => {
      if (historyWorkflowId.current !== state.selectedWorkflowId) {
        historyWorkflowId.current = state.selectedWorkflowId
        history.current.undo = []
        history.current.redo = []
        clipboard.current = null
        previousDefinition.current = state.workflowDefinition
        awaitingWorkflowSwitchDefinition = state.workflowDefinition === previousState.workflowDefinition
        restoringHistory.current = false
        setHistoryAvailability({ canUndo: false, canRedo: false, canPaste: false })
        return
      }
      if (state.workflowDefinition === previousDefinition.current) return
      if (awaitingWorkflowSwitchDefinition) {
        // Some workflow selectors update the ID and definition in separate
        // store writes. Treat the first definition write as the new baseline.
        awaitingWorkflowSwitchDefinition = false
        previousDefinition.current = state.workflowDefinition
        setHistoryAvailability({ canUndo: false, canRedo: false, canPaste: false })
        return
      }
      if (!restoringHistory.current) {
        recordCanvasHistory(history.current, previousDefinition.current)
      }
      previousDefinition.current = state.workflowDefinition
      restoringHistory.current = false
      setHistoryAvailability({
        canUndo: history.current.undo.length > 0,
        canRedo: history.current.redo.length > 0,
        canPaste: Boolean(clipboard.current?.nodes.length),
      })
    })
    return unsubscribe
  }, [])

  const restoreDefinition = useCallback((definition: WorkflowDefinition) => {
    restoringHistory.current = true
    previousDefinition.current = definition
    useAppStore.getState().applyWorkflowDraft(structuredClone(definition))
    setSelectedNode(null)
    setHistoryAvailability({ canUndo: history.current.undo.length > 0, canRedo: history.current.redo.length > 0, canPaste: Boolean(clipboard.current?.nodes.length) })
  }, [setSelectedNode])

  const undo = useCallback(() => {
    const current = useAppStore.getState().workflowDefinition
    const previous = takeCanvasUndo(history.current, current)
    if (!previous) return
    restoreDefinition(previous)
  }, [restoreDefinition])

  const redo = useCallback(() => {
    const current = useAppStore.getState().workflowDefinition
    const next = takeCanvasRedo(history.current, current)
    if (!next) return
    restoreDefinition(next)
  }, [restoreDefinition])

  useEffect(() => {
    const onUndo = () => undo()
    const onRedo = () => redo()
    window.addEventListener('laylaflow:canvas-undo', onUndo)
    window.addEventListener('laylaflow:canvas-redo', onRedo)
    return () => {
      window.removeEventListener('laylaflow:canvas-undo', onUndo)
      window.removeEventListener('laylaflow:canvas-redo', onRedo)
    }
  }, [undo, redo])

  const copyNodeIds = useCallback((selectedIds: string[]) => {
    if (!selectedIds.length) return
    const definition = useAppStore.getState().workflowDefinition
    clipboard.current = createCanvasClipboard(definition, selectedIds, useAppStore.getState().selectedWorkflowId ?? undefined)
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      void navigator.clipboard.writeText(JSON.stringify(clipboard.current)).catch(() => {
        // The in-memory clipboard remains available when browser permissions deny access.
      })
    }
    setHistoryAvailability({ canUndo: history.current.undo.length > 0, canRedo: history.current.redo.length > 0, canPaste: Boolean(clipboard.current?.nodes.length) })
    toast.success(`${selectedIds.length} node${selectedIds.length === 1 ? '' : 's'} copied`)
  }, [])

  const copySelection = useCallback(() => {
    copyNodeIds(nodes.filter(node => node.selected).map(node => node.id))
  }, [nodes, copyNodeIds])

  const pasteSelection = useCallback(async () => {
    let copied = clipboard.current
    // Support copying between browser tabs/windows when the clipboard contains a
    // LaylaFlow graph. Invalid or unrelated clipboard text is ignored safely.
    if (typeof navigator !== 'undefined' && navigator.clipboard?.readText) {
      try {
        const external = parseCanvasClipboard(await navigator.clipboard.readText())
        if (external) copied = external
      } catch {
        // Permission denial falls back to the current canvas in-memory clipboard.
      }
    }
    if (!copied?.nodes.length) return
    const cloned = instantiateCanvasClipboard(copied)
    const current = useAppStore.getState().workflowDefinition
    const pastedNodes = cloned.nodes
    const pastedEdges = cloned.edges
    const next = { ...current, nodes: [...current.nodes, ...pastedNodes], edges: [...current.edges, ...pastedEdges] }
    useAppStore.getState().applyWorkflowDraft(next)
    setNodes(existing => existing.map(node => ({ ...node, selected: false })).concat(pastedNodes.map(toFlowNode).map(node => ({ ...node, selected: true }))))
    setHistoryAvailability({ canUndo: true, canRedo: false, canPaste: true })
    toast.success(`${pastedNodes.length} node${pastedNodes.length === 1 ? '' : 's'} pasted`)
    const warnings = pasteWarnings(copied, current, useAppStore.getState().selectedWorkflowId)
    if (warnings.missingReferences.length) {
      toast.warning('Some pasted steps read from steps that are not in this workflow', {
        description: `${warnings.missingReferences.slice(0, 3).join(', ')}${warnings.missingReferences.length > 3 ? ` and ${warnings.missingReferences.length - 3} more` : ''}. Update those expressions.`,
        duration: 9000,
      })
    }
    if (warnings.connectionSteps) {
      toast.warning(`${warnings.connectionSteps} pasted step${warnings.connectionSteps === 1 ? ' uses' : 's use'} a saved connection from another workflow`, { description: 'Open each one and check the connection is the one you want here.', duration: 9000 })
    }
  }, [setNodes])

  const duplicateNode = useCallback((nodeId: string) => {
    const current = useAppStore.getState().workflowDefinition
    if (!current.nodes.some(node => node.id === nodeId)) return
    const cloned = instantiateCanvasClipboard(createCanvasClipboard(current, [nodeId], useAppStore.getState().selectedWorkflowId ?? undefined))
    useAppStore.getState().applyWorkflowDraft({ ...current, nodes: [...current.nodes, ...cloned.nodes], edges: [...current.edges, ...cloned.edges] })
    setNodes(existing => existing.map(node => ({ ...node, selected: false })).concat(cloned.nodes.map(toFlowNode).map(node => ({ ...node, selected: true }))))
    setHistoryAvailability({ canUndo: true, canRedo: false, canPaste: Boolean(clipboard.current?.nodes.length) })
    toast.success('Step duplicated')
  }, [setNodes])

  const renameNode = useCallback((nodeId: string, label: string) => {
    useAppStore.getState().updateNodeData(nodeId, { label })
  }, [])

  const { addNote, addGroup, addNoteNextTo, addNoteAt } = useAnnotationActions()
  const [snippetsOpen, setSnippetsOpen] = useState(false)

  const layout = useCallback((quiet = false) => {
    const current = useAppStore.getState().workflowDefinition
    const sizes = Object.fromEntries(getNodes().map(node => [node.id, { width: node.measured?.width, height: node.measured?.height }]))
    useAppStore.getState().applyWorkflowDraft(autoLayoutWorkflow(current, sizes))
    window.requestAnimationFrame(() => void fitView({ padding: 0.25, maxZoom: 1, minZoom: 0.05, duration: 250 }))
    if (!quiet) toast.success('Workflow layout organized')
  }, [fitView, getNodes])

  // A whole new workflow (template, import, sketch) asks for Tidy once its cards are on screen, so the layout uses
  // the real card sizes of the current canvas style. Waits until every step has been measured, for at most ~1s.
  useEffect(() => {
    let frame = 0
    const onTidy = () => {
      window.cancelAnimationFrame(frame)
      let tries = 0
      const attempt = () => {
        const expected = useAppStore.getState().workflowDefinition.nodes.map(node => node.id)
        const shown = new Map(getNodes().map(node => [node.id, node]))
        const ready = expected.every(id => shown.get(id)?.measured?.width)
        if (ready || ++tries > 60) { if (expected.length) layout(true); return }
        frame = window.requestAnimationFrame(attempt)
      }
      frame = window.requestAnimationFrame(attempt)
    }
    window.addEventListener(TIDY_REQUEST_EVENT, onTidy)
    return () => { window.removeEventListener(TIDY_REQUEST_EVENT, onTidy); window.cancelAnimationFrame(frame) }
  }, [getNodes, layout])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null
      const editing = !!target && (target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName))
      // ⌘K / Ctrl+K toggles the command palette from anywhere, including inputs,
      // because that is the muscle-memory shortcut users expect from Figma / VS Code.
      const mod = event.ctrlKey || event.metaKey
      if (mod && event.key.toLowerCase() === 'k') {
        event.preventDefault()
        setPaletteOpen(open => !open)
        return
      }
      if (editing) return
      if (mod && event.key.toLowerCase() === 'z' && !event.shiftKey) { event.preventDefault(); undo() }
      else if ((mod && event.key.toLowerCase() === 'y') || (mod && event.shiftKey && event.key.toLowerCase() === 'z')) { event.preventDefault(); redo() }
      else if (mod && event.key.toLowerCase() === 'c') { event.preventDefault(); copySelection() }
      else if (mod && event.key.toLowerCase() === 'v') { event.preventDefault(); void pasteSelection() }
      else if (event.key === '/' && !document.querySelector('[role="dialog"]')) {
        // "/" opens the step library — but only when nothing else is open or being typed in.
        event.preventDefault()
        openAddPicker(false)
      }
      else if (!mod && !event.altKey && !event.shiftKey && event.key.toLowerCase() === 'd') {
        // D turns the selected steps off or on, as in n8n. Steps that can never be disabled are ignored.
        const state = nextDisabledState(getNodes().filter(node => node.selected).map(node => ({ id: node.id, type: String(node.type ?? ''), data: node.data })))
        if (!state) return
        event.preventDefault()
        useAppStore.getState().applyWorkflowDraft(setStepsDisabled(useAppStore.getState().workflowDefinition, state.ids, state.disabled))
        toast.success(state.disabled ? 'Disabled. Press D to enable.' : 'Enabled', { action: { label: 'Undo', onClick: undo } })
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [undo, redo, copySelection, pasteSelection, getNodes, openAddPicker])

  // Sync from store → React Flow (when nodes/edges change externally)
  // Keep React Flow's own per-node state (selection, measured size) across
  // store changes. Replacing the nodes wholesale cleared a multi-selection as
  // soon as the nodes were moved or edited.
  useEffect(() => {
    setNodes(current => preserveFlowNodeState(current, workflowDefinition.nodes.map(toFlowNode)))
  }, [workflowDefinition.nodes, setNodes])

  useEffect(() => {
    setEdges(workflowDefinition.edges.map(toFlowEdge))
  }, [workflowDefinition.edges, setEdges])

  // Folded groups hide their member steps from the canvas; the annotations layer draws
  // bridge lines to the collapsed pill instead. The workflow itself never changes, so a
  // fold is purely visual — expanding restores the steps exactly.
  const hiddenNodes = hiddenNodeIds(workflowDefinition)
  const visibleNodes = hiddenNodes.size > 0 ? nodes.filter(node => !hiddenNodes.has(node.id)) : nodes

  const onNodeClick = useCallback(
    (_: React.MouseEvent, node: Node) => {
      setSelectedNode(node.id)
    },
    [setSelectedNode]
  )

  // Strictly additive: the existing right sidebar still works unchanged;
  // this adds an alternative in-context path. The inline editor itself
  // reads from a dedicated store and mounts the existing PropertyPanel, so
  // there is zero UI duplication.
  const expandInline = useInlineExpansionStore(s => s.expand)
  const onNodeDoubleClick = useCallback(
    (_: React.MouseEvent, node: Node) => {
      setSelectedNode(node.id)
      expandInline(node.id)
    },
    [setSelectedNode, expandInline]
  )

  const [contextMenu, setContextMenu] = useState<CanvasContextMenuState | null>(null)
  const onPaneClick = useCallback(() => {
    setSelectedNode(null)
    setContextMenu(null)
  }, [setSelectedNode])

  // Right-click menu on steps and connections. The step under the cursor becomes the selection so the
  // actions and the properties panel always refer to the same step.
  const onNodeContextMenu = useCallback((event: React.MouseEvent, node: Node) => {
    event.preventDefault()
    // Right-clicking a step that is part of a multi-selection keeps the selection and acts on all of it.
    const inSelection = Boolean(node.selected) && getNodes().filter(item => item.selected).length > 1
    if (!inSelection) setNodes(existing => existing.map(item => (item.selected === (item.id === node.id) ? item : { ...item, selected: item.id === node.id })))
    if (!inSelection) setSelectedNode(node.id)
    const picked = inSelection ? getNodes().filter(item => item.selected) : [node]
    const asStep = (item: Node) => ({ id: item.id, type: String(item.type ?? ''), data: item.data })
    const state = nextDisabledState(picked.map(asStep))
    const nodeType = String(node.type ?? '')
    setContextMenu({
      kind: 'node', id: node.id, ids: picked.map(item => item.id), label: String((node.data as { label?: unknown } | undefined)?.label ?? ''), x: event.clientX, y: event.clientY,
      canDisable: inSelection ? state !== null : canDisableStep(nodeType),
      disabled: inSelection ? state !== null && !state.disabled : isStepDisabled({ type: nodeType, data: node.data as Record<string, unknown> }),
    })
  }, [getNodes, setNodes, setSelectedNode])
  const onEdgeContextMenu = useCallback((event: React.MouseEvent, edge: { id: string }) => {
    event.preventDefault()
    setContextMenu({ kind: 'edge', id: edge.id, x: event.clientX, y: event.clientY })
  }, [])
  // React Flow swallows the pane's own contextmenu because right-drag pans the canvas. So the wrapper listens
  // instead, and a press that moved is a pan, not a request for the menu.
  const rightPress = useRef<{ x: number; y: number } | null>(null)
  const leftPress = useRef<{ x: number; y: number } | null>(null)
  const onCanvasMouseDownCapture = useCallback((event: React.MouseEvent) => {
    rightPress.current = event.button === 2 ? { x: event.clientX, y: event.clientY } : null
    leftPress.current = event.button === 0 ? { x: event.clientX, y: event.clientY } : null
  }, [])
  const onCanvasContextMenu = useCallback((event: React.MouseEvent) => {
    const target = event.target as HTMLElement
    if (!target.classList?.contains('react-flow__pane')) return
    event.preventDefault()
    const pressed = rightPress.current
    rightPress.current = null
    if (pressed && Math.hypot(event.clientX - pressed.x, event.clientY - pressed.y) > 5) return
    setContextMenu({ kind: 'pane', x: event.clientX, y: event.clientY, canPaste: Boolean(clipboard.current?.nodes.length) })
  }, [])

  // Double-click on the empty pane opens the same "add a step" picker as the right-click
  // menu, and the step lands where the person double-clicked. Node double-click keeps its
  // inline editor, and a double-click that dragged the view is navigation, not a request to add.
  const onCanvasDoubleClick = useCallback((event: React.MouseEvent) => {
    const target = event.target as HTMLElement
    if (!target.classList?.contains('react-flow__pane')) return
    const pressed = leftPress.current
    leftPress.current = null
    if (!pressed || Math.hypot(event.clientX - pressed.x, event.clientY - pressed.y) > 5) return
    addAfterRef.current = { at: screenToFlowPosition({ x: event.clientX, y: event.clientY }) }
    openAddPicker(false)
  }, [screenToFlowPosition, openAddPicker])

  // The property panel edits one node. Follow React Flow's real selection so
  // box-select and Ctrl/Cmd-click (which never fire onNodeClick for every node)
  // cannot leave the panel showing a different node than the one highlighted.
  const onSelectionChange = useCallback(({ nodes: selected }: { nodes: Node[] }) => {
    setSelectedNode(propertyPanelNodeId(selected.map(node => node.id)))
  }, [setSelectedNode])

  const onNodesDelete = useCallback(
    (deleted: Node[]) => {
      deleted.forEach(node => removeNode(node.id))
    },
    [removeNode]
  )

  const onConnect = useCallback(
    (connection: Connection) => {
      const reason = validateCanvasConnection(connection, useAppStore.getState().workflowDefinition)
      if (reason) {
        toast.error('Connection not added', { description: reason })
        return
      }
      const edge: WorkflowEdge = {
        id: `e-${crypto.randomUUID()}`,
        source: connection.source,
        target: connection.target,
        sourceHandle: connection.sourceHandle || undefined,
        targetHandle: connection.targetHandle || undefined,
      }
      addEdge(edge)
    },
    [addEdge]
  )

  // Let go of a connection on empty canvas: offer the same "pick the next step" menu as the "+" on a port, placed where it was dropped.
  // Moving the end of an existing connector also ends a connection drag: letting that end go on empty canvas
  // removes the connection, while a drop on a step keeps it (a valid drop re-attaches, a refused move stays).
  const reconnectingRef = useRef(false)
  const pulledEdgeRef = useRef<string | null>(null)
  const onConnectEnd = useCallback<OnConnectEnd>((event, state) => {
    if (reconnectingRef.current) {
      // Pull-off-to-remove: the end landed on nothing (no node, no valid target) and
      // not on a step body or a port — the connector is let go, so remove it. A drop
      // on a step keeps it: a valid drop re-attaches via onReconnect, a refused move
      // leaves the line where it was.
      const landedOnNothing = !(state?.toNode || state?.isValid)
      const droppedOnStepOrPort = (event.target as Element | null)?.closest?.('.react-flow__node, .react-flow__handle')
      if (landedOnNothing && !droppedOnStepOrPort) {
        const pulledEdgeId = pulledEdgeRef.current
        if (pulledEdgeId) {
          useAppStore.getState().removeEdge(pulledEdgeId)
          toast.success('Connection removed', { action: { label: 'Undo', onClick: undo } })
        }
      }
      return
    }
    if (!offersNextStepOnDrop(state) || !state.fromNode || !state.fromHandle?.id) return
    // Dropped on the body of a step (not on a port): not an empty-canvas drop, so no menu.
    if ((event.target as Element | null)?.closest?.('.react-flow__node')) return
    const point = 'changedTouches' in event ? event.changedTouches[0] : event
    addAfterRef.current = { nodeId: state.fromNode.id, handleId: state.fromHandle.id, at: screenToFlowPosition({ x: point.clientX, y: point.clientY - 20 }) }
    openAddPicker(true)
  }, [screenToFlowPosition, openAddPicker, undo])

  const onReconnectStart = useCallback((_event: React.MouseEvent<Element, MouseEvent>, edge: Edge) => {
    reconnectingRef.current = true
    pulledEdgeRef.current = edge.id
  }, [])
  // The connection-end event can arrive just after this one, so the flag is cleared on the next turn.
  const onReconnectEnd = useCallback(() => { setTimeout(() => { reconnectingRef.current = false }, 0) }, [])

  // Drag either end of an existing connection onto another step to move it. A refused move leaves it where it was.
  const onReconnect = useCallback((oldEdge: Edge, connection: Connection) => {
    const result = reconnectedEdge(useAppStore.getState().workflowDefinition, oldEdge.id, connection)
    if ('reason' in result) { toast.error('Connection not moved', { description: result.reason }); return }
    useAppStore.getState().replaceEdge(oldEdge.id, result.edge)
  }, [])

  // Live check while dragging: lets the connection line and ports show green or red before the drop.
  const isValidConnection = useCallback(
    (connection: Connection | Edge) =>
      validateCanvasConnection(
        { source: connection.source, target: connection.target, sourceHandle: connection.sourceHandle, targetHandle: connection.targetHandle },
        useAppStore.getState().workflowDefinition,
      ) === null,
    [],
  )

  // React Flow keeps transient edge state locally. Mirror removals into the
  // persisted workflow draft so deleted connections do not reappear on reload.
  const handleEdgesChange = useCallback((changes: EdgeChange<Edge>[]) => {
    onEdgesChange(changes)
    for (const change of changes) {
      if (change.type === 'remove') removeEdge(change.id)
    }
  }, [onEdgesChange, removeEdge])

  const onNodeDrag = useCallback<OnNodeDrag>(
    (_event, node) => {
      if (!selectedWorkflowId) return
      const moving = nodes.filter(candidate => candidate.selected || candidate.id === node.id)
      for (const candidate of moving) {
        broadcastWorkflowNodePosition(
          selectedWorkflowId,
          candidate.id,
          candidate.id === node.id ? (nodesRef.current.find(n => n.id === node.id)?.position ?? node.position) : candidate.position,
          false,
        )
      }
    },
    [nodes, selectedWorkflowId, broadcastWorkflowNodePosition]
  )

  const onNodeDragStop = useCallback<OnNodeDrag>(
    (_, node) => {
      const moving = nodes.filter(candidate => candidate.selected || candidate.id === node.id)
      const positions = new Map(moving.map(candidate => [candidate.id, candidate.position]))
      // The position after live alignment lives in our node state, not in the drag event.
      positions.set(node.id, nodesRef.current.find(n => n.id === node.id)?.position ?? node.position)
      const store = useAppStore.getState()
      const updatedNodes = store.workflowDefinition.nodes.map(current => {
        const position = positions.get(current.id)
        return position ? { ...current, position: { ...position } } : current
      })
      useAppStore.setState({
        workflowDefinition: { ...store.workflowDefinition, nodes: updatedNodes },
        isDirty: true,
      })
      if (selectedWorkflowId) {
        for (const [nodeId, position] of positions) {
          broadcastWorkflowNodePosition(selectedWorkflowId, nodeId, position, true)
        }
      }
    },
    [nodes, selectedWorkflowId, broadcastWorkflowNodePosition]
  )

  // Commands surfaced in the ⌘K palette. Built once per render with stable
  // callbacks; the palette itself is memoised on this list.
  // Adds a step (from the picker or the command palette). Where it goes depends on how the picker was opened:
  // after a port's "+", on a connection, or in the middle of the view.
  const placeNode = useCallback((type: string, dataPatch: Record<string, unknown> = {}): string | undefined => {
    const config = resolveCanvasDropConfig(JSON.stringify({ type }))
    if (!config) {
      toast.error('Node could not be added', { description: 'Choose a supported node from the LaylaFlow node library.' })
      return
    }
    const pane = document.querySelector('.react-flow')?.getBoundingClientRect()
    const centre = pane
      ? { x: pane.left + pane.width / 2, y: pane.top + pane.height / 2 }
      : { x: window.innerWidth / 2, y: window.innerHeight / 2 }
    const definition = useAppStore.getState().workflowDefinition
    const existing = definition.nodes
    const pending = addAfterRef.current
    const after = pending && 'nodeId' in pending ? pending : null
    const splitEdge = pending && 'edgeId' in pending ? definition.edges.find(edge => edge.id === pending.edgeId) : undefined
    const origin = after ? existing.find(node => node.id === after.nodeId) : undefined
    // Added from the empty-canvas right-click menu: right where the person clicked.
    const placeAt = pending && 'at' in pending && !('nodeId' in pending) && !('edgeId' in pending) ? pending.at : undefined
    const splitFrom = splitEdge ? existing.find(node => node.id === splitEdge.source) : undefined
    const splitTo = splitEdge ? existing.find(node => node.id === splitEdge.target) : undefined
    const newNode: WorkflowNode = {
      id: `node-${crypto.randomUUID()}`,
      type: config.type,
      // From a "+" port: just right of the source node. On a connection: between its two nodes.
      // Otherwise the centre of the view. Always moved to the nearest free spot so it never covers another node.
      position: findFreeNodePosition(
        existing,
        splitFrom && splitTo
          ? { x: (splitFrom.position.x + splitTo.position.x) / 2, y: (splitFrom.position.y + splitTo.position.y) / 2 + 110 }
          : after?.at
            ? after.at
          : origin
            ? { x: origin.position.x + 300, y: origin.position.y + (after?.handleId === 'false' ? 110 : 0) }
            : placeAt ?? screenToFlowPosition({ x: centre.x - 80, y: centre.y - 30 }),
      ),
      data: { ...structuredClone(config.defaultData), ...dataPatch },
    }
    addNode(newNode)
    if (after && origin) {
      const connection: Connection = { source: after.nodeId, target: newNode.id, sourceHandle: after.handleId, targetHandle: 'target-1' }
      const reason = validateCanvasConnection(connection, useAppStore.getState().workflowDefinition)
      if (reason) toast.error('Node added, but not connected', { description: reason })
      else addEdge({ id: `e-${crypto.randomUUID()}`, source: after.nodeId, target: newNode.id, sourceHandle: after.handleId, targetHandle: 'target-1' })
    }
    if (splitEdge) {
      // Rewire source -> new -> target, but only if both new links are allowed; otherwise keep the original connection.
      const first: Connection = { source: splitEdge.source, target: newNode.id, sourceHandle: splitEdge.sourceHandle ?? null, targetHandle: 'target-1' }
      const second: Connection = { source: newNode.id, target: splitEdge.target, sourceHandle: 'source-1', targetHandle: splitEdge.targetHandle ?? null }
      const current = useAppStore.getState().workflowDefinition
      const reason = validateCanvasConnection(first, current) ?? validateCanvasConnection(second, current)
      if (reason) toast.error('Node added, but the connection was kept as it was', { description: reason })
      else {
        removeEdge(splitEdge.id)
        addEdge({ id: `e-${crypto.randomUUID()}`, source: splitEdge.source, target: newNode.id, sourceHandle: splitEdge.sourceHandle, targetHandle: 'target-1', label: splitEdge.label })
        addEdge({ id: `e-${crypto.randomUUID()}`, source: newNode.id, target: splitEdge.target, sourceHandle: 'source-1', targetHandle: splitEdge.targetHandle })
      }
    }
    addAfterRef.current = null
    setSelectedNode(newNode.id)
    return newNode.id
  }, [addNode, addEdge, removeEdge, screenToFlowPosition, setSelectedNode])

  // A step for an app: attach the project's only valid connection, or offer to connect the app when there is none.
  const onPickStep = useCallback((type: string, dataPatch: Record<string, unknown>) => {
    const nodeId = placeNode(type, dataPatch)
    const integrationKey = typeof dataPatch.integration === 'string' ? dataPatch.integration : ''
    if (!nodeId || !integrationKey) return
    const state = useAppStore.getState()
    const existing = validCredentialsFor(state.credentials, state.selectedProjectId, integrationKey)
    if (existing.length === 1) state.updateNodeData(nodeId, { credentialId: existing[0].id })
    else if (existing.length === 0) setConnectTarget({ nodeId, integrationKey })
  }, [placeNode])

  const paletteCommands: PaletteCommand[] = useMemo(() => {
    const addNodeCommands: PaletteCommand[] = NODE_CATEGORIES.flatMap(category =>
      category.nodeTypes
        .filter(nt => !nt.hidden)
        .map(nt => ({
          id: `add-${nt.type}`,
          label: `Add: ${nt.label}`,
          hint: nt.description,
          group: 'Add Node',
          keywords: `${category.label} ${nt.type}`,
          perform: () => { placeNode(nt.type) },
        }))
    )

    const jumpCommands: PaletteCommand[] = workflowDefinition.nodes.map(node => ({
      id: `jump-${node.id}`,
      label: `Go to: ${String(node.data?.label ?? node.type)}`,
      hint: node.id,
      group: 'Jump to Node',
      keywords: node.type,
      perform: () => {
        setSelectedNode(node.id)
        setCenter(node.position.x + 80, node.position.y + 30, { zoom: 1.2, duration: 250 })
      },
    }))

    const editorCommands: PaletteCommand[] = [
      { id: 'ed-undo', label: 'Undo', group: 'Edit', shortcut: '⌘Z', perform: undo },
      { id: 'ed-redo', label: 'Redo', group: 'Edit', shortcut: '⌘⇧Z', perform: redo },
      { id: 'ed-copy', label: 'Copy selection', group: 'Edit', shortcut: '⌘C', perform: copySelection },
      { id: 'ed-paste', label: 'Paste', group: 'Edit', shortcut: '⌘V', perform: () => { void pasteSelection() } },
      { id: 'ed-layout', label: 'Auto-layout workflow', group: 'Edit', perform: () => layout() },
      { id: 'ed-snippets', label: 'Snippets: save selection or insert', group: 'Edit', perform: () => setSnippetsOpen(true) },
      { id: 'ed-note', label: 'Add sticky note', group: 'Edit', perform: addNote },
      { id: 'ed-group', label: 'Group selected steps in a frame', group: 'Edit', perform: addGroup },
      { id: 'ed-fit', label: 'Fit workflow to view', group: 'Edit', perform: () => { viewMovedByUser.current = false; void fitView({ padding: 0.25, maxZoom: 1, minZoom: 0.05, duration: 250 }) } },
    ]

    const viewCommands: PaletteCommand[] = [
      { id: 'view-toggle-bottom', label: 'Toggle execution logs (bottom panel)', group: 'View', perform: () => useAppStore.getState().toggleCanvasBottomPanel() },
    ]

    return [...editorCommands, ...addNodeCommands, ...jumpCommands, ...viewCommands]
  }, [
    addEdge,
    removeEdge,
    addNode,
    copySelection,
    fitView,
    layout,
    addNote,
    addGroup,
    pasteSelection,
    redo,
    screenToFlowPosition,
    setCenter,
    setSelectedNode,
    undo,
    workflowDefinition.nodes,
    placeNode,
  ])

  const onDragOver = useCallback((event: React.DragEvent) => {
    event.preventDefault()
    event.dataTransfer.dropEffect = 'move'
  }, [])

  const onDrop = useCallback(
    (event: React.DragEvent) => {
      event.preventDefault()

      const dataStr = event.dataTransfer.getData('application/reactflow')
      const config = resolveCanvasDropConfig(dataStr)
      if (!config) {
        toast.error('Node could not be added', { description: 'Choose a supported node from the LaylaFlow node library.' })
        return
      }

      const position = screenToFlowPosition({
        x: event.clientX,
        y: event.clientY,
      })

      const newNode: WorkflowNode = {
        id: `node-${crypto.randomUUID()}`,
        type: config.type,
        position,
        data: structuredClone(config.defaultData),
      }

      addNode(newNode)
    },
    [addNode, screenToFlowPosition]
  )



  return (
    <div className="flex-1 h-full relative" onMouseDownCapture={onCanvasMouseDownCapture} onContextMenu={onCanvasContextMenu} onDoubleClick={onCanvasDoubleClick}>
      <aside className="lf-tool-dock absolute left-3 top-[72px] z-30 flex max-h-[calc(100%-96px)]" aria-label="Workflow tool palette">
        <nav className="lf-category-rail flex w-[54px] shrink-0 flex-col items-center gap-1 rounded-l-lg border border-r-0 border-[#202A39] bg-[#0B0F16]/95 p-1.5">
          {[
            { label: 'Triggers', icon: Zap, colour: '#F59E0B', type: 'trigger' },
            { label: 'AI Agents', icon: Bot, colour: '#8B5CF6', type: 'ai_agent' },
            { label: 'Logic', icon: GitCompare, colour: '#06B6D4', type: 'condition' },
            { label: 'Databases', icon: Database, colour: '#06B6D4', type: 'data_store' },
            { label: 'Actions', icon: Play, colour: '#10B981', type: 'action' },
            { label: 'Integrations', icon: Plug, colour: '#10B981', type: 'integration_action' },
          ].map(item => {
            const Icon = item.icon
            return <button key={item.label} type="button" title={item.label} aria-label={item.label}
              onClick={() => window.dispatchEvent(new Event(OPEN_NODE_PICKER_EVENT))}
              className="lf-rail-button flex w-full flex-col items-center gap-1 rounded-md px-1 py-2 font-mono text-[7px] tracking-[.04em] text-[#8291A6] hover:bg-[#182232] hover:text-white">
              <Icon className="h-[17px] w-[17px]" style={{ color: item.colour }} />
              <span>{item.label}</span>
            </button>
          })}
        </nav>
        <div className="lf-palette-panel min-w-[112px] overflow-y-auto rounded-r-lg border border-[#202A39] bg-[#0D1017]/95 p-2 shadow-[0_14px_35px_rgba(0,0,0,.38)]">
          <div className="mb-2 border-b border-[#202A39] pb-2 font-mono text-[8px] font-semibold tracking-[.16em] text-[#7F8DA2]">TOOL PALETTE</div>
          {[
            { label: 'SCRAPER', type: 'http_request', icon: Globe, colour: '#F59E0B' },
            { label: 'WEBHOOK', type: 'webhook_trigger', icon: Webhook, colour: '#F59E0B' },
            { label: 'AI SCORER', type: 'ai_agent', icon: Brain, colour: '#8B5CF6' },
            { label: 'APPROVAL GATE', type: 'human_approval', icon: ShieldCheck, colour: '#F59E0B' },
            { label: 'ROUTER', type: 'router', icon: GitCompare, colour: '#06B6D4' },
            { label: 'CRM', type: 'data_store', icon: Database, colour: '#10B981' },
            { label: 'NOTIFY', type: 'slack_message', icon: Send, colour: '#10B981' },
          ].map(item => {
            const Icon = item.icon
            return <button key={item.label} type="button" draggable
              onClick={() => window.dispatchEvent(new Event(OPEN_NODE_PICKER_EVENT))}
              onDragStart={event => { event.dataTransfer.setData('application/reactflow', JSON.stringify({ type: item.type })); event.dataTransfer.effectAllowed = 'move' }}
              className="lf-palette-tool mb-1.5 flex min-h-[43px] w-full items-center gap-2 rounded-md border border-[#293548] bg-[#111925] px-2 text-left hover:border-[#536780] hover:bg-[#182232]">
              <Icon className="h-4 w-4 shrink-0" style={{ color: item.colour }} />
              <span className="font-mono text-[8px] font-semibold tracking-[.08em] text-[#C5D0DF]">{item.label}</span>
            </button>
          })}
        </div>
      </aside>
      {/* Bottom-left, beside the zoom boxes: what one run costs and the story of the most recent run. */}
      <div className="pointer-events-none absolute bottom-4 left-[276px] z-20 hidden items-center gap-2 md:flex [&>*]:pointer-events-auto">
          <CostEstimateWidget />
          <LastRunStory />
      </div>
      {/* Canvas toolbar: one slim white bar of icon buttons, each named on hover. */}
      <div data-testid="canvas-toolbar" role="toolbar" aria-label="Canvas tools" className="absolute top-4 left-4 z-20 flex max-w-[calc(100%-2rem)] items-center gap-0.5 overflow-x-auto rounded-xl border border-slate-200 bg-white p-1 shadow-[0_4px_14px_-6px_rgba(15,23,42,0.18)]">
        <button type="button" data-testid="library-rail" className="flex h-8 items-center gap-1 rounded-lg bg-violet-600 px-2.5 text-xs font-semibold text-white transition-colors hover:bg-violet-700" title="Add a step: every step type and app, searchable" aria-label="Add a step" onClick={() => window.dispatchEvent(new Event(OPEN_NODE_PICKER_EVENT))}><Plus className="h-4 w-4" />Step</button>
        <span className="mx-1 h-5 w-px bg-slate-200" />
        <button type="button" className={cn(TOOL, panEnabled && 'bg-[#172333] text-[#E5ECF5]')} title={panEnabled ? 'Pan mode enabled' : 'Pan mode disabled'} aria-pressed={panEnabled} onClick={() => setPanEnabled(value => !value)}><Hand className="h-4 w-4" /><span className="sr-only">Pan</span></button>
        <button type="button" className={cn(TOOL, snapToGridEnabled && 'bg-[#172333] text-[#E5ECF5]')} title={snapToGridEnabled ? 'Snap-to-Grid enabled' : 'Snap-to-Grid disabled'} aria-pressed={snapToGridEnabled} onClick={() => setSnapToGridEnabled(value => !value)}><Magnet className="h-4 w-4" /><span className="sr-only">Snap-to-Grid</span></button>
        <span className="mx-1 h-5 w-px bg-slate-200" />
        <button type="button" className={TOOL} title="Undo (Ctrl/Cmd+Z)" aria-label="Undo" disabled={!historyAvailability.canUndo} onClick={undo}><Undo2 className="h-4 w-4" /></button>
        <button type="button" className={TOOL} title="Redo (Ctrl/Cmd+Shift+Z)" aria-label="Redo" disabled={!historyAvailability.canRedo} onClick={redo}><Redo2 className="h-4 w-4" /></button>
        <span className="mx-1 h-5 w-px bg-slate-200" />
        <button type="button" className={TOOL} title="Copy the selected steps (Ctrl/Cmd+C)" aria-label="Copy" onClick={copySelection}><Copy className="h-4 w-4" /></button>
        <button type="button" className={TOOL} title="Paste copied steps (Ctrl/Cmd+V)" aria-label="Paste" disabled={!historyAvailability.canPaste} onClick={pasteSelection}><ClipboardPaste className="h-4 w-4" /></button>
        <span className="mx-1 h-5 w-px bg-slate-200" />
        <button type="button" className={TOOL} title="Auto-layout: arrange the steps neatly" aria-label="Auto-layout" onClick={() => layout()}><WandSparkles className="h-4 w-4" /></button>
        <button type="button" className={TOOL} title="Add a sticky note" aria-label="Note" onClick={addNote}><StickyNote className="h-4 w-4" /></button>
        <button type="button" className={TOOL} title="Group: frame the selected steps, or add an empty group" aria-label="Group" onClick={addGroup}><Group className="h-4 w-4" /></button>
        <button type="button" className={TOOL} title="Snippets: save the selected steps for reuse, or insert one" aria-label="Snippets" onClick={() => setSnippetsOpen(true)}><Library className="h-4 w-4" /></button>
        <span className="mx-1 h-5 w-px bg-slate-200" />
        <button type="button" className={TOOL} title="Search and commands (Ctrl/Cmd+K)" aria-label="Search" onClick={() => setPaletteOpen(true)}><Search className="h-4 w-4" /></button>
        <span className="mx-1 h-5 w-px bg-slate-200" />
        <button type="button" className={TOOL} title={selectedWorkflowIdForTools ? 'Sketch: build a workflow from a plain-language description' : 'Select a workflow first'} aria-label="Sketch" disabled={!selectedWorkflowIdForTools} onClick={() => window.dispatchEvent(new Event(TOGGLE_SKETCH_EVENT))}><Sparkles className="h-4 w-4" /></button>
        <SimulateFailureButton className={TOOL} />
      </div>
      <SnippetsPanel open={snippetsOpen} onOpenChange={setSnippetsOpen} />
      <CommandPalette open={paletteOpen} onOpenChange={openPalette} commands={paletteCommands} />
      <NodePicker open={pickerOpen} onOpenChange={onPickerOpenChange} connected={pickerConnected} onPick={onPickStep} />
      <ConnectAppPrompt target={connectTarget} onClose={() => setConnectTarget(null)} />
      <BlastRadiusToolbar />
      <BlastRadiusOverlay />
      <SketchLauncher />
      <CoEditingOverlay />
      <SaveConflictDialog />
      <TypedEdgesOverlay />
      <ReviewToolbar />
      <ReviewOverlay />
      <NextNodeSuggestions />
      <TemplatesLauncher />
      <EdgeSchemaPreviewOverlay />
      <OnboardingTourOverlay />
      <DoctorLauncher />
      <WelcomeModal />
      <CircuitBreakerOverlay />
      <RecentChangesButton />
      <NodeCommentsOverlay />
      <ImportLauncher />
      <SimpleWorkflowWizard open={wizardOpen} onClose={() => setWizardOpen(false)} />
      <InlineNodeEditor />
      <CanvasContextMenu
        menu={contextMenu}
        onClose={() => setContextMenu(null)}
        onEdit={nodeId => { setSelectedNode(nodeId); expandInline(nodeId) }}
        onRename={renameNode}
        onDuplicate={duplicateNode}
        onCopy={nodeId => copyNodeIds([nodeId])}
        onAddNote={addNoteNextTo}
        onPaneAddStep={at => { addAfterRef.current = { at }; openAddPicker(false) }}
        onPaneAddNote={addNoteAt}
        onPanePaste={() => { void pasteSelection() }}
        onPaneFitView={() => { viewMovedByUser.current = false; void fitView({ padding: 0.25, maxZoom: 1, minZoom: 0.05, duration: 250 }) }}
        toFlowPosition={point => screenToFlowPosition(point)}
        onToggleDisabled={(nodeId, disabled) => {
          useAppStore.getState().updateNodeData(nodeId, { disabled })
          toast.success(disabled ? 'Step disabled. It is skipped when the workflow runs.' : 'Step enabled', { action: { label: 'Undo', onClick: undo } })
        }}
        onBulk={(action, ids) => {
          if (action === 'copy') { copyNodeIds(ids); return }
          if (action === 'delete') {
            ids.forEach(id => removeNode(id))
            toast.success(`${ids.length} steps deleted`, { action: { label: 'Undo', onClick: undo } })
            return
          }
          if (action === 'duplicate') {
            const current = useAppStore.getState().workflowDefinition
            const cloned = instantiateCanvasClipboard(createCanvasClipboard(current, ids, useAppStore.getState().selectedWorkflowId ?? undefined))
            useAppStore.getState().applyWorkflowDraft({ ...current, nodes: [...current.nodes, ...cloned.nodes], edges: [...current.edges, ...cloned.edges] })
            setNodes(existing => existing.map(node => ({ ...node, selected: false })).concat(cloned.nodes.map(toFlowNode).map(node => ({ ...node, selected: true }))))
            toast.success(`${ids.length} steps duplicated`)
            return
          }
          const disabled = action === 'disable'
          useAppStore.getState().applyWorkflowDraft(setStepsDisabled(useAppStore.getState().workflowDefinition, ids, disabled))
          toast.success(disabled ? 'Steps disabled. They are skipped when the workflow runs.' : 'Steps enabled', { action: { label: 'Undo', onClick: undo } })
        }}
        onDeleteNode={nodeId => {
          removeNode(nodeId)
          toast.success('Step deleted', { action: { label: 'Undo', onClick: undo } })
        }}
        onDeleteEdge={edgeId => {
          useAppStore.getState().removeEdge(edgeId)
          toast.success('Connection deleted', { action: { label: 'Undo', onClick: undo } })
        }}
      />
      {/* A blank workflow: put the way to start in the middle of the canvas, where people look first. */}
      {workflowDefinition.nodes.length === 0 && (
        <div className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center">
          <button
            type="button"
            data-testid="add-first-step"
            onClick={() => window.dispatchEvent(new Event(OPEN_NODE_PICKER_EVENT))}
            className="pointer-events-auto flex flex-col items-center gap-2 rounded-2xl border-2 border-dashed border-slate-300 bg-white/90 px-10 py-8 text-slate-500 shadow-sm transition-colors hover:border-emerald-500 hover:text-emerald-600 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500/40"
          >
            <span className="flex h-12 w-12 items-center justify-center rounded-full border border-current"><Plus className="h-6 w-6" /></span>
            <span className="text-sm font-semibold">Add your first step</span>
            <span className="text-xs text-slate-400">Pick what starts this workflow</span>
          </button>
        </div>
      )}
      {/* Once there is something on the canvas, the rail is the quiet, always-visible door to the step library. */}
      <ReactFlow
        nodes={visibleNodes}
        edges={edges}
        onNodesChange={handleNodesChange}
        onEdgesChange={handleEdgesChange}
        selectionOnDrag={false}
        selectionMode={SelectionMode.Partial}
        multiSelectionKeyCode={['Control', 'Meta']}
        selectionKeyCode="Shift"
        // Dragging the empty background with any mouse button moves the whole workflow; hold Shift and drag to box-select steps.
        panOnDrag={panEnabled}
        onNodeClick={onNodeClick}
        onNodeDoubleClick={onNodeDoubleClick}
        onNodeContextMenu={onNodeContextMenu}
        onEdgeContextMenu={onEdgeContextMenu}
        onPaneClick={onPaneClick}
        onSelectionChange={onSelectionChange}
        onNodesDelete={onNodesDelete}
        onConnect={onConnect}
        onConnectEnd={onConnectEnd}
        onReconnect={onReconnect}
        onReconnectStart={onReconnectStart}
        onReconnectEnd={onReconnectEnd}
        reconnectRadius={14}
        isValidConnection={isValidConnection}
        connectionLineComponent={CanvasConnectionLine}
        connectionRadius={32}
        onNodeDrag={onNodeDrag}
        onNodeDragStop={onNodeDragStop}
        onDragOver={onDragOver}
        onDrop={onDrop}
        nodeTypes={nodeTypes}
        deleteKeyCode={['Backspace', 'Delete']}
        fitView
        fitViewOptions={{ padding: 0.18, maxZoom: 1, minZoom: 0.05 }}
        minZoom={0.05}
        onMoveStart={event => { if (event) viewMovedByUser.current = true }}
        maxZoom={2}
        snapToGrid={snapToGridEnabled}
        snapGrid={[12, 12]}
        edgeTypes={flowEdgeTypes}
        defaultEdgeOptions={{ type: 'flow' }}
        proOptions={{ hideAttribution: true }}
        className="bg-[#07090D] text-[#DCE5F2]"
      >
        {grid && <Background variant={BackgroundVariant.Dots} gap={12} size={0.8} color="#161B26" />}
        <CanvasTelemetry />
        <AnnotationsLayer />
        <AlignmentGuides guides={alignGuides} />
        <ZoomBar grid={grid} onGridChange={setGrid} minZoom={0.05} maxZoom={2} />
        {!touchDevice && <CanvasMiniMap />}
      </ReactFlow>
    </div>
  )
}

export default function CanvasEditor() {
  return (
    <ReactFlowProvider>
      <CanvasEditorInner />
    </ReactFlowProvider>
  )
}

function CanvasEditorInner() {
  const isMobile = useIsMobile()
  const [panEnabled, setPanEnabled] = useState(true)
  const [snapToGridEnabled, setSnapToGridEnabled] = useState(true)
  const selectedNodeId = useAppStore(s => s.selectedNodeId)
  const setSelectedNode = useAppStore(s => s.setSelectedNode)
  // The settings panel opens when a step is selected and closes when the selection is cleared, so the canvas has
  // the full width the rest of the time.
  const rightOpen = !!selectedNodeId
  const bottomOpen = useAppStore(s => s.canvasBottomPanelOpen)
  const toggleBottom = useAppStore(s => s.toggleCanvasBottomPanel)
  const hasUnsavedChanges = useAppStore(s => s.isDirty)

  // Warn before a tab close or reload throws away unsaved canvas edits.
  useEffect(() => {
    if (!hasUnsavedChanges) return
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault()
      event.returnValue = ''
    }
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [hasUnsavedChanges])

  return (
    <div className="h-screen w-full min-w-0 flex flex-col overflow-hidden bg-[#07090D] text-[#DCE5F2]">
      {/* Top bar */}
      <TopBar isMobile={isMobile} panEnabled={panEnabled} setPanEnabled={setPanEnabled} snapToGridEnabled={snapToGridEnabled} setSnapToGridEnabled={setSnapToGridEnabled} />

      {isMobile ? (
        <div className="relative flex-1 overflow-hidden">
          <CanvasArea panEnabled={panEnabled} setPanEnabled={setPanEnabled} snapToGridEnabled={snapToGridEnabled} setSnapToGridEnabled={setSnapToGridEnabled} />

          {/* Properties: slide-up sheet that only exists while a node is selected. */}
          <Sheet open={!!selectedNodeId} onOpenChange={open => { if (!open) setSelectedNode(null) }}>
            <SheetContent side="bottom" className="h-[70vh] gap-0 rounded-t-2xl p-0">
              <SheetHeader className="sr-only"><SheetTitle>Node properties</SheetTitle></SheetHeader>
              <WorkspaceErrorBoundary workspaceName="Node Inspector" resetKey={selectedNodeId}><PropertyPanel className="h-full" /></WorkspaceErrorBoundary>
            </SheetContent>
          </Sheet>
        </div>
      ) : (
      /* Main content area */
      <div className="flex-1 flex flex-col overflow-hidden relative">
        <ResizablePanelGroup direction="horizontal" className="flex-1">
          {/* Center column: Canvas + Bottom panel */}
          <ResizablePanel defaultSize={rightOpen ? 74 : 100} minSize={40}>
            <ResizablePanelGroup direction="vertical">
              {/* Canvas */}
              <ResizablePanel defaultSize={bottomOpen ? 72 : 100} minSize={30}>
                <CanvasArea panEnabled={panEnabled} setPanEnabled={setPanEnabled} snapToGridEnabled={snapToGridEnabled} setSnapToGridEnabled={setSnapToGridEnabled} />
              </ResizablePanel>

              {/* Bottom panel */}
              {bottomOpen && (
                <>
                  <ResizableHandle className="!bg-[#1E2533]" />
                  <ResizablePanel
                    defaultSize={28}
                    minSize={15}
                    maxSize={70}
                  >
                    <Tabs defaultValue="logs" className="flex h-full min-h-0 flex-col gap-0">
                      <TabsList className="h-9 w-full justify-start rounded-none border-b bg-white px-3">
                        <TabsTrigger value="logs" className="text-xs">Execution logs</TabsTrigger>
                        <TabsTrigger value="tests" className="text-xs">Test runner</TabsTrigger>
                        <TabsTrigger value="table" className="text-xs" data-testid="canvas-table-tab">Table</TabsTrigger>
                      </TabsList>
                      <TabsContent value="logs" className="mt-0 min-h-0 flex-1"><ExecutionLogPanel /></TabsContent>
                      <TabsContent value="tests" className="mt-0 min-h-0 flex-1"><WorkflowTestRunner /></TabsContent>
                      <TabsContent value="table" className="mt-0 min-h-0 flex-1"><TablePanel /></TabsContent>
                    </Tabs>
                  </ResizablePanel>
                </>
              )}
            </ResizablePanelGroup>
          </ResizablePanel>

          {/* Right sidebar - Property Panel */}
          {rightOpen && (
            <>
              <ResizableHandle withHandle className="!bg-[#1E2533]" />
              <ResizablePanel
                defaultSize={26}
                minSize={18}
                maxSize={36}
                className="border-l border-[#1E2533] bg-[#0D1017]"
                data-testid="property-panel-column"
              >
                <WorkspaceErrorBoundary workspaceName="Node Inspector" resetKey={selectedNodeId}><PropertyPanel className="h-full" /></WorkspaceErrorBoundary>
              </ResizablePanel>
            </>
          )}
        </ResizablePanelGroup>

        {/* Bottom panel toggle */}
        <button
          onClick={toggleBottom}
          className="absolute bottom-0 left-1/2 -translate-x-1/2 z-10 flex items-center gap-1 px-3 py-1 bg-white border border-slate-200 border-b-0 rounded-t-lg text-[11px] font-medium text-slate-500 hover:text-slate-800 hover:bg-slate-50 transition-colors shadow-sm"
          style={{ bottom: bottomOpen ? undefined : 0 }}
        >
          {bottomOpen ? (
            <><ChevronDown className="w-3 h-3" /> Logs &amp; Table</>
          ) : (
            <><ChevronUp className="w-3 h-3" /> Logs &amp; Table</>
          )}
        </button>

      </div>
      )}
    </div>
  )
}

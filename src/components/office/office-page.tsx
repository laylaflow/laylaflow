'use client'

// ===== Virtual Office — Office Workspace page =====
//
// Rebuilt from scratch on the LaylaFlow layer: a flat 2D Architectural
// Blueprint floor plan (no 3D) with five pre-built rooms, five pre-built
// desks, the Central Operations Hallway, live task packets, the executive
// approval desk, and the full Office Workspace navigation (Office Floor,
// Dual-View Engine, Office Node Studio, Triggers, HTTP & Integrations,
// AI Employees, Office Activity) under the office status bar.

import { DEFAULT_DESK_MODEL } from '@/services/virtual-office/desk-model-options'
import { DeskModelSelect } from './floor/desk-model-select'
import { useCallback, useState } from 'react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Switch } from '@/components/ui/switch'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { useAppStore } from '@/lib/store'
import { cn } from '@/lib/utils'
import type { OfficeDepartment, OfficeViewMode } from '@/lib/office-types'
import { floorIssueMessage } from '@/lib/office-types'
import { AssignAgentDialog } from './floor/assign-agent-dialog'
import { FloorBlueprint } from './floor/floor-blueprint'
import { useOfficeFloor } from './floor/use-office-floor'
import { OfficeNodeStudio } from './office-node-studio'
import { ActivityTab, EmployeesTab, IntegrationsTab, TriggersTab } from './office-tabs'
import { WorkflowTriggerDeliveriesTab } from './workflow-trigger-deliveries-tab'
import { SpendTab } from './office-spend-tab'
import { TasksTab } from './office-tasks-tab'
import {
  AlertTriangle,
  Activity,
  Bot,
  Building2,
  ClipboardList,
  Gauge,
  Hourglass,
  Inbox,
  LayoutGrid,
  Loader2,
  Pause,
  Play,
  Plus,
  RefreshCw,
  SplitSquareHorizontal,
  UserPlus,
  Webhook,
  Zap,
} from 'lucide-react'

type OfficeView = 'floor' | 'dual' | 'studio' | 'triggers' | 'integrations' | 'employees' | 'activity' | 'tasks' | 'deliveries' | 'spend'

const VIEW_TABS: Array<{ value: OfficeView; label: string; icon: React.ElementType }> = [
  { value: 'floor', label: 'Office Floor', icon: LayoutGrid },
  { value: 'dual', label: 'Dual-View Engine', icon: SplitSquareHorizontal },
  { value: 'studio', label: 'Office Node Studio', icon: ClipboardList },
  { value: 'triggers', label: 'Triggers', icon: Webhook },
  { value: 'integrations', label: 'HTTP & Integrations', icon: Zap },
  { value: 'employees', label: 'AI Employees', icon: Bot },
  { value: 'activity', label: 'Office Activity', icon: Activity },
  { value: 'tasks', label: 'Tasks', icon: ClipboardList },
  { value: 'deliveries', label: 'Trigger Deliveries', icon: Inbox },
  { value: 'spend', label: 'Office Spend', icon: Gauge },
]

export default function OfficePage() {
  const user = useAppStore(s => s.user)
  const {
    snapshot, loading, refreshing, error, notice, clearNotice, floorIssue, floorIssueText, live,
    desksByCode, agentsById, pendingApprovals, activeRun, packetPath, openSeats,
    refresh, assignAgent, unseatDesk, renameDesk, removeDesk, moveDesk, addDesk, hireAgent, changeAgentModel, resumeRun, offboardAgent,
    startRun, decideApproval, updateControls, createDepartment, clearError,
    createNode, updateNode, deleteNode, connectNodes, deleteConnection,
    sendSampleWebhook, loadDeskSteps,
  } = useOfficeFloor()

  const [view, setView] = useState<OfficeView>('floor')
  const [arrangeMode, setArrangeMode] = useState(false)
  const [departmentFilter, setDepartmentFilter] = useState<string>('all')
  const [selectedDeskId, setSelectedDeskId] = useState<string | null>(null)
  const [assignDeskId, setAssignDeskId] = useState<string | null>(null)
  const [decidingRunId, setDecidingRunId] = useState<string | null>(null)
  const [hireDialogOpen, setHireDialogOpen] = useState(false)
  const [hireForDeskCode, setHireForDeskCode] = useState<string | undefined>(undefined)
  const [departmentsDialogOpen, setDepartmentsDialogOpen] = useState(false)
  const [newDepartmentName, setNewDepartmentName] = useState('')
  const [newDepartmentColor, setNewDepartmentColor] = useState('#64748b')
  const [addDeskOpen, setAddDeskOpen] = useState(false)
  const [addDeskRole, setAddDeskRole] = useState('')
  const [addDeskRoom, setAddDeskRoom] = useState('')
  const [addDeskTier, setAddDeskTier] = useState<'AUTO' | 'SUPERVISED'>('AUTO')
  const [testRunOpen, setTestRunOpen] = useState(false)
  const [testRunSubject, setTestRunSubject] = useState('Website contact form — enterprise pricing question')
  const [controlsSaving, setControlsSaving] = useState(false)
  const [runStarting, setRunStarting] = useState(false)

  const canManage = user?.role === 'owner' || user?.role === 'admin' || user?.role === 'member'

  // Assign dialog context: the desk being seated.
  const assignDesk = assignDeskId ? snapshot.desks.find(desk => desk.id === assignDeskId) || null : null

  const handleDecide = useCallback(async (runId: string, decision: 'approve' | 'edit_approve' | 'reject', editedSummary?: string, lesson?: string) => {
    setDecidingRunId(runId)
    const done = await decideApproval(runId, decision, editedSummary, lesson)
    setDecidingRunId(null)
    return done
  }, [decideApproval])

  const handleStartRun = useCallback(async (subject: string, triggerKind: 'manual_test' | 'webhook' = 'manual_test') => {
    setRunStarting(true)
    const done = await startRun(subject, triggerKind)
    setRunStarting(false)
    return done
  }, [startRun])

  const openAssignForDesk = useCallback((deskId: string) => {
    const desk = snapshot.desks.find(candidate => candidate.id === deskId)
    if (!desk || desk.autonomyTier === 'HUMAN_AUTHORITY') return
    setAssignDeskId(deskId)
  }, [snapshot.desks])

  const handleTogglePause = useCallback(async (paused: boolean) => {
    setControlsSaving(true)
    await updateControls({ paused })
    setControlsSaving(false)
  }, [updateControls])

  const handleAddDesk = useCallback(async () => {
    if (!addDeskRole.trim() || !addDeskRoom) return
    const done = await addDesk(addDeskRole.trim(), addDeskRoom, addDeskTier)
    if (done) {
      setAddDeskOpen(false)
      setAddDeskRole('')
    }
  }, [addDeskRole, addDeskRoom, addDeskTier, addDesk])

  const handleCreateDepartment = useCallback(async () => {
    if (!newDepartmentName.trim()) return
    const done = await createDepartment(newDepartmentName.trim(), newDepartmentColor)
    if (done) setNewDepartmentName('')
  }, [newDepartmentName, newDepartmentColor, createDepartment])

  // Spec-exact floor canvas mode: blueprint / arrange / workflow / dual.
  const floorViewMode: OfficeViewMode = view === 'floor'
    ? (arrangeMode ? 'arrange' : 'blueprint')
    : view === 'studio' ? 'workflow' : view === 'dual' ? 'dual' : 'blueprint'

  const floorDisabled = Boolean(floorIssue) || loading

  if (loading) {
    return (
      <div className="flex min-h-[60vh] flex-col items-center justify-center gap-3" aria-busy="true">
        <Loader2 className="h-8 w-8 animate-spin text-violet-600" />
        <p className="text-sm text-slate-500">Building your office floor…</p>
      </div>
    )
  }

  return (
    <div className="mx-auto flex w-full max-w-[1400px] flex-col gap-5" data-testid="office-page" data-viewmode={floorViewMode}>
      {/* ── Title row ── */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-violet-600 text-white shadow-lg shadow-violet-600/25">
            <Building2 className="h-5 w-5" />
          </span>
          <div>
            <h1 className="text-xl font-bold text-slate-900">Virtual Office</h1>
            <p className="text-xs text-slate-500">Flat 2D architectural headquarters — desks are pre-built; hire AI Employees and seat them.</p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" variant="outline" onClick={() => void refresh()} disabled={refreshing} aria-label="Refresh office">
            <RefreshCw className={cn('h-4 w-4', refreshing && 'animate-spin')} />
            Refresh
          </Button>
          <Button size="sm" onClick={() => { setHireForDeskCode(undefined); setHireDialogOpen(true) }}>
            <UserPlus className="h-4 w-4" />
            + Hire Agent
          </Button>
        </div>
      </div>

      {/* ── Top status bar ── */}
      <Card className="border-slate-200" data-testid="office-status-bar">
        <CardContent className="flex flex-wrap items-center gap-x-6 gap-y-3 p-3.5">
          <StatusChip label="Running now" value={snapshot.counters.runningNow} icon={Play} tone="violet" />
          <StatusChip label="Waiting for approval" value={snapshot.counters.waitingForApproval} icon={Hourglass} tone="amber" />
          <StatusChip label="Failed (24h)" value={snapshot.counters.failed24h} icon={AlertTriangle} tone="red" />
          <StatusChip label="Runs (24h)" value={snapshot.counters.runs24h} icon={Activity} tone="slate" />
          <StatusChip label="AI agents working" value={snapshot.counters.agentsWorking} icon={Bot} tone="emerald" />
          <div className="flex min-w-0 items-center gap-2" title="Max runs per workflow (24h)">
            <Gauge className="h-4 w-4 text-slate-400" />
            <Label className="shrink-0 text-xs font-medium text-slate-500">Max runs per workflow</Label>
            <Input
              type="number"
              min={1}
              max={10000}
              value={snapshot.controls.maxRunsPerWorkflow}
              className="h-8 w-20"
              aria-label="Max runs per workflow"
              onBlur={e => {
                const next = Math.round(Number(e.target.value))
                if (Number.isFinite(next) && next !== snapshot.controls.maxRunsPerWorkflow && canManage) {
                  void updateControls({ maxRunsPerWorkflow: next })
                }
              }}
              disabled={!canManage}
            />
          </div>
          <div className="ml-auto flex items-center gap-2">
            <span
              className="inline-flex items-center gap-1.5 rounded-full border border-slate-200 bg-white px-2.5 py-1"
              title={live ? 'Live floor updates via Supabase Realtime' : 'Polling every 12s — realtime unavailable in this environment'}
              data-testid="office-live-indicator"
            >
              <span className={cn('h-2 w-2 rounded-full', live ? 'animate-pulse bg-emerald-500' : 'bg-slate-300')} aria-hidden="true" />
              <span className="text-xs font-medium text-slate-600">{live ? 'Live' : 'Polling'}</span>
            </span>
            <Switch
              id="pause-office"
              checked={snapshot.controls.paused}
              disabled={!canManage || controlsSaving}
              onCheckedChange={checked => void handleTogglePause(checked)}
              aria-label="Pause office"
            />
            <label htmlFor="pause-office" className="flex cursor-pointer items-center gap-1.5 text-sm font-medium text-slate-700">
              {snapshot.controls.paused ? <Pause className="h-4 w-4 text-amber-500" /> : <Play className="h-4 w-4 text-emerald-500" />}
              {snapshot.controls.paused ? 'Office paused' : 'Pause office'}
            </label>
          </div>
        </CardContent>
      </Card>

      {/* ── Circuit breaker banner: shown when the office paused itself after an error burst ── */}
      {snapshot.controls.paused && snapshot.controls.pausedByBreaker && snapshot.controls.pausedReason && (
        <div className="rounded-xl border border-amber-300 bg-amber-50 p-4 text-sm text-amber-900" role="alert" data-testid="office-breaker-banner">
          {snapshot.controls.pausedReason}
        </div>
      )}

      {/* ── Degraded floor banner ── */}
      {floorIssue && (
        <div className="rounded-xl border border-amber-300 bg-amber-50 p-4" role="alert" data-testid="office-floor-issue">
          <div className="flex items-start gap-3">
            <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-amber-600" />
            <div className="min-w-0 flex-1">
              <p className="text-sm font-semibold text-amber-900">The office floor could not be fully loaded</p>
              <p className="mt-1 text-sm text-amber-800">{floorIssueText || floorIssueMessage(floorIssue)}</p>
            </div>
            <Button size="sm" variant="outline" onClick={() => void refresh()} disabled={refreshing}>
              <RefreshCw className={cn('h-4 w-4', refreshing && 'animate-spin')} />
              Retry
            </Button>
          </div>
        </div>
      )}

      {/* ── Notice: something worked, with a next step (two-person approval) ── */}
      {notice && (
        <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-4" role="status" data-testid="office-notice">
          <div className="flex items-start gap-3">
            <p className="min-w-0 flex-1 text-sm text-emerald-900">{notice}</p>
            <Button size="sm" variant="outline" onClick={clearNotice}>Dismiss</Button>
          </div>
        </div>
      )}

      {/* ── Runtime error banner ── */}
      {error && !floorIssue && (
        <div className="rounded-xl border border-red-200 bg-red-50 p-4" role="alert">
          <div className="flex items-start gap-3">
            <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-red-600" />
            <p className="min-w-0 flex-1 text-sm text-red-800">{error}</p>
            <Button size="sm" variant="outline" onClick={clearError}>Dismiss</Button>
          </div>
        </div>
      )}

      {/* ── Guardrail warnings ── */}
      {snapshot.guardrailWarnings.length > 0 && (
        <div className="rounded-xl border border-amber-200 bg-amber-50/70 p-4" data-testid="office-guardrails">
          <p className="flex items-center gap-2 text-sm font-semibold text-amber-900">
            <AlertTriangle className="h-4 w-4" />
            {snapshot.guardrailWarnings.length} desk{snapshot.guardrailWarnings.length === 1 ? '' : 's'} on the run pipeline {snapshot.guardrailWarnings.length === 1 ? 'is' : 'are'} still open seats
          </p>
          <div className="mt-2 flex flex-wrap gap-2">
            {snapshot.guardrailWarnings.map(warning => (
              <button
                key={warning.deskCode}
                type="button"
                className="inline-flex items-center gap-1.5 rounded-full border border-amber-300 bg-white px-3 py-1 text-xs font-medium text-amber-900 hover:border-amber-400"
                onClick={() => {
                  const desk = desksByCode.get(warning.deskCode)
                  if (desk) { setSelectedDeskId(desk.id); setView('floor'); openAssignForDesk(desk.id) }
                }}
              >
                <UserPlus className="h-3 w-3" />
                {warning.deskCode} · {warning.roleTitle} — assign an agent
              </button>
            ))}
          </div>
        </div>
      )}

      {/* ── View tabs + floor controls ── */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Tabs value={view} onValueChange={value => setView(value as OfficeView)}>
          <TabsList className="flex h-auto flex-wrap">
            {VIEW_TABS.map(tab => (
              <TabsTrigger key={tab.value} value={tab.value} className="gap-1.5 px-3 py-1.5">
                <tab.icon className="h-3.5 w-3.5" />
                <span className="hidden md:inline">{tab.label}</span>
              </TabsTrigger>
            ))}
          </TabsList>
        </Tabs>

        <div className="flex flex-wrap items-center gap-2">
          {(view === 'floor' || view === 'dual') && (
            <Select value={departmentFilter} onValueChange={setDepartmentFilter}>
              <SelectTrigger className="h-8 w-[190px]" aria-label="Department filter">
                <SelectValue placeholder="All departments" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All departments</SelectItem>
                {snapshot.departments.map(department => (
                  <SelectItem key={department.id} value={department.id}>{department.name}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}
          {view === 'floor' && (
            <>
              <Button
                size="sm"
                variant={arrangeMode ? 'default' : 'outline'}
                onClick={() => { setArrangeMode(prev => !prev); setSelectedDeskId(null) }}
                disabled={floorDisabled}
              >
                <LayoutGrid className="h-4 w-4" />
                {arrangeMode ? 'Done arranging' : 'Arrange Desks'}
              </Button>
              <Button size="sm" variant="outline" onClick={() => { setAddDeskRoom(snapshot.rooms[0]?.id || ''); setAddDeskOpen(true) }} disabled={floorDisabled || !canManage}>
                <Plus className="h-4 w-4" />
                + Add Desk
              </Button>
            </>
          )}
          <Button size="sm" variant="outline" onClick={() => setDepartmentsDialogOpen(true)} disabled={!canManage}>
            <Building2 className="h-4 w-4" />
            Manage departments
          </Button>
          <Button size="sm" onClick={() => setTestRunOpen(true)} disabled={Boolean(activeRun) || snapshot.controls.paused}>
            {runStarting ? <Loader2 className="h-4 w-4 animate-spin" /> : <Play className="h-4 w-4" />}
            Test run
          </Button>
        </div>
      </div>

      {/* ── Views ── */}
      {view === 'floor' && (
        <FloorBlueprint
          canvas={snapshot.canvas}
          hallway={snapshot.hallway}
          rooms={snapshot.rooms}
          desks={snapshot.desks}
          agentsById={agentsById}
          departments={snapshot.departments}
          stations={snapshot.knowledgeStations}
          pendingApprovals={pendingApprovals}
          activeRunStage={activeRun?.currentStage || null}
          packetPath={packetPath}
          ownerName={user?.displayName}
          arrangeMode={arrangeMode}
          departmentFilter={departmentFilter}
          selectedDeskId={selectedDeskId}
          onSelectDesk={setSelectedDeskId}
          onDeskMove={moveDesk}
          onAssign={openAssignForDesk}
          onUnseat={deskId => unseatDesk(deskId)}
          onRenameDesk={renameDesk}
          onChangeAgentModel={changeAgentModel}
          onRemoveDesk={removeDesk}
          onDecide={handleDecide}
          decidingRunId={decidingRunId}
          activity={snapshot.activity}
          loadSteps={loadDeskSteps}
        />
      )}

      {/* Dual-View Engine: the floor and the Node Studio sit side by side
          (sticky floor on desktop) instead of stacking into one long scroll. */}
      {view === 'dual' && (
        <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,46fr)_minmax(0,54fr)]" data-testid="dual-view-engine">
          <div className="min-w-0 lg:sticky lg:top-2">
            <FloorBlueprint
              canvas={snapshot.canvas}
              hallway={snapshot.hallway}
              rooms={snapshot.rooms}
              desks={snapshot.desks}
              agentsById={agentsById}
              departments={snapshot.departments}
              stations={snapshot.knowledgeStations}
              pendingApprovals={pendingApprovals}
              activeRunStage={activeRun?.currentStage || null}
              packetPath={packetPath}
              ownerName={user?.displayName}
              arrangeMode={false}
              departmentFilter={departmentFilter}
              selectedDeskId={selectedDeskId}
              onSelectDesk={setSelectedDeskId}
              onDeskMove={moveDesk}
              onAssign={openAssignForDesk}
              onUnseat={deskId => unseatDesk(deskId)}
              onRenameDesk={renameDesk}
          onChangeAgentModel={changeAgentModel}
              onRemoveDesk={removeDesk}
              onDecide={handleDecide}
              decidingRunId={decidingRunId}
              activity={snapshot.activity}
              loadSteps={loadDeskSteps}
              compact
            />
          </div>
          <div className="min-w-0 rounded-xl border border-slate-200 bg-white p-4" data-testid="dual-view-studio">
            <p className="mb-3 text-sm font-semibold text-slate-700">Office Node Studio — synced with the floor (click a step to find its desk)</p>
            <OfficeNodeStudio
              desksByCode={desksByCode}
              agentsById={agentsById}
              activeRun={activeRun}
              pendingApprovals={pendingApprovals}
              stoppedRuns={snapshot.runs}
              onResumeRun={resumeRun}
              selectedDeskId={selectedDeskId}
              onSelectDesk={setSelectedDeskId}
              onStartRun={subject => handleStartRun(subject)}
              onDecide={(runId, decision) => handleDecide(runId, decision)}
              decidingRunId={decidingRunId}
              nodes={snapshot.nodes}
              connections={snapshot.connections}
              onCreateNode={createNode}
              onUpdateNode={updateNode}
              onDeleteNode={deleteNode}
              onConnectNodes={connectNodes}
              onDeleteConnection={deleteConnection}
              onSendSampleWebhook={sendSampleWebhook}
              compact
            />
          </div>
        </div>
      )}

      {view === 'studio' && (
        <OfficeNodeStudio
          desksByCode={desksByCode}
          agentsById={agentsById}
          activeRun={activeRun}
          pendingApprovals={pendingApprovals}
          stoppedRuns={snapshot.runs}
          onResumeRun={resumeRun}
          selectedDeskId={selectedDeskId}
          onSelectDesk={deskId => { setSelectedDeskId(deskId) }}
          onStartRun={subject => handleStartRun(subject)}
          onDecide={(runId, decision) => handleDecide(runId, decision)}
          decidingRunId={decidingRunId}
          nodes={snapshot.nodes}
          connections={snapshot.connections}
          onCreateNode={createNode}
          onUpdateNode={updateNode}
          onDeleteNode={deleteNode}
          onConnectNodes={connectNodes}
          onDeleteConnection={deleteConnection}
          onSendSampleWebhook={sendSampleWebhook}
        />
      )}

      {view === 'triggers' && (
        <TriggersTab onStartRun={subject => handleStartRun(subject, 'webhook')} runStarting={runStarting} />
      )}

      {view === 'integrations' && <IntegrationsTab />}

      {view === 'employees' && (
        <EmployeesTab
          agents={snapshot.agents}
          desks={snapshot.desks}
          onHire={() => { setHireForDeskCode(undefined); setHireDialogOpen(true) }}
          onOffboard={agentId => offboardAgent(agentId)}
          onSeat={agent => {
            // Seat from the employees tab: open the picker on the desk's current seat flow.
            const target = openSeats.find(desk => desk.roleTitle === agent.roleTitle) || openSeats[0]
            if (target) {
              void assignAgent(target.id, agent.id)
            } else {
              setHireDialogOpen(false)
              setView('floor')
            }
          }}
          onUnseat={agent => agent.assignedDeskId ? unseatDesk(agent.assignedDeskId) : Promise.resolve(false)}
          canOffboard={user?.role === 'owner' || user?.role === 'admin'}
          hireStarting={false}
        />
      )}

      {view === 'tasks' && <TasksTab agents={snapshot.agents} canEdit={user?.role === 'owner' || user?.role === 'admin' || user?.role === 'member'} />}

      {view === 'activity' && <ActivityTab activity={snapshot.activity} />}

      {view === 'deliveries' && <WorkflowTriggerDeliveriesTab canReplay={user?.role === 'owner' || user?.role === 'admin'} />}

      {view === 'spend' && <SpendTab />}

      {/* ── Empty-state explanation when there are literally no desks ── */}
      {!floorIssue && snapshot.desks.length === 0 && (
        <Card>
          <CardContent className="p-8 text-center">
            <Building2 className="mx-auto h-10 w-10 text-slate-300" />
            <p className="mt-3 text-sm font-semibold text-slate-700">The floor is empty</p>
            <p className="mt-1 text-sm text-slate-500">
              Desks are pre-built automatically on first load. If nothing appears, the Supabase migration 0184_virtual_office_floor.sql has not been applied yet.
            </p>
            <Button className="mt-4" variant="outline" onClick={() => void refresh()}>
              <RefreshCw className="h-4 w-4" />
              Try building the floor again
            </Button>
          </CardContent>
        </Card>
      )}

      {/* ── Floor legend ── */}
      {(view === 'floor' || view === 'dual') && (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-xs text-slate-500">
          <span className="font-semibold text-slate-600">Legend:</span>
          <LegendDot className="border-emerald-500 bg-white" label="Working" />
          <LegendDot className="border-amber-500 bg-white" label="Awaiting sign-off" />
          <LegendDot className="border-slate-300 bg-white border-dashed" label="Open seat" />
          <LegendDot className="border-slate-800 bg-slate-900" label="Executive desk (human authority)" />
          <span>DESK-01 → 02 → 03 → 04 pause → 05 approval → 04 dispatch</span>
        </div>
      )}

      {/* ── Assign dialog ── */}
      <AssignAgentDialog
        desk={assignDesk}
        agents={snapshot.agents}
        open={Boolean(assignDesk)}
        onOpenChange={open => { if (!open) setAssignDeskId(null) }}
        onAssign={agentId => (assignDesk ? assignAgent(assignDesk.id, agentId) : Promise.resolve(false))}
        onHireAndSeat={input => {
          setHireForDeskCode(assignDesk?.deskCode)
          return hireAgent({ ...input, roleTitle: input.roleTitle, deskCode: assignDesk?.deskCode })
        }}
      />

      {/* ── Hire Agent dialog (top bar) ── */}
      <HireAgentDialog
        open={hireDialogOpen && !assignDesk}
        onOpenChange={setHireDialogOpen}
        desks={snapshot.desks}
        onHire={input => hireAgent({ ...input, deskCode: input.deskCode || hireForDeskCode })}
      />

      {/* ── Manage departments ── */}
      <Dialog open={departmentsDialogOpen} onOpenChange={setDepartmentsDialogOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Manage departments</DialogTitle>
            <DialogDescription>Department filter groups for the floor. The four defaults ship with the office; add your own.</DialogDescription>
          </DialogHeader>
          <div className="max-h-56 space-y-1.5 overflow-y-auto pr-1" style={{ scrollbarWidth: 'thin' }}>
            {snapshot.departments.map((department: OfficeDepartment) => (
              <div key={department.id} className="flex items-center gap-2 rounded-lg border border-slate-200 px-3 py-2">
                <span className="h-3 w-3 rounded-full" style={{ backgroundColor: department.color }} />
                <span className="flex-1 text-sm text-slate-700">{department.name}</span>
                <Badge variant="outline" className="text-[10px] text-slate-400">
                  {snapshot.desks.filter(desk => desk.departmentId === department.id).length} desks
                </Badge>
              </div>
            ))}
          </div>
          <div className="grid gap-2 sm:grid-cols-[1fr_auto]">
            <Input value={newDepartmentName} onChange={e => setNewDepartmentName(e.target.value)} placeholder="New department name" aria-label="New department name" />
            <input
              type="color"
              value={newDepartmentColor}
              onChange={e => setNewDepartmentColor(e.target.value)}
              className="h-9 w-12 cursor-pointer rounded border border-slate-300"
              aria-label="Department color"
            />
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setDepartmentsDialogOpen(false)}>Close</Button>
            <Button onClick={() => void handleCreateDepartment()} disabled={!newDepartmentName.trim()}>
              <Plus className="h-4 w-4" />
              Add department
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* ── Add Desk ── */}
      <Dialog open={addDeskOpen} onOpenChange={setAddDeskOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Add a desk</DialogTitle>
            <DialogDescription>Build an extra workstation into a room for a department that outgrew the default five desks.</DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            <div className="grid gap-1">
              <Label htmlFor="add-desk-role">Role title</Label>
              <Input id="add-desk-role" value={addDeskRole} onChange={e => setAddDeskRole(e.target.value)} placeholder="e.g. Billing & Invoicing Specialist" />
            </div>
            <div className="grid gap-1">
              <Label htmlFor="add-desk-room">Room</Label>
              <Select value={addDeskRoom} onValueChange={setAddDeskRoom}>
                <SelectTrigger id="add-desk-room" aria-label="Room"><SelectValue placeholder="Pick a room" /></SelectTrigger>
                <SelectContent>
                  {snapshot.rooms.map(room => (
                    <SelectItem key={room.id} value={room.id}>{room.name}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="grid gap-1">
              <Label htmlFor="add-desk-tier">Autonomy tier</Label>
              <Select value={addDeskTier} onValueChange={value => setAddDeskTier(value as 'AUTO' | 'SUPERVISED')}>
                <SelectTrigger id="add-desk-tier" aria-label="Autonomy tier"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="AUTO">AUTO — runs unattended</SelectItem>
                  <SelectItem value="SUPERVISED">SUPERVISED — pauses for executive sign-off</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setAddDeskOpen(false)}>Cancel</Button>
            <Button onClick={() => void handleAddDesk()} disabled={!addDeskRole.trim() || !addDeskRoom}>
              <Plus className="h-4 w-4" />
              Build desk
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* ── Test run ── */}
      <Dialog open={testRunOpen} onOpenChange={setTestRunOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Fire a test run</DialogTitle>
            <DialogDescription>
              The packet walks the Central Operations Hallway: DESK-01 triage → DESK-02 research → DESK-03 draft → pauses at DESK-04 pending approval at DESK-05.
            </DialogDescription>
          </DialogHeader>
          <div className="grid gap-1">
            <Label htmlFor="test-run-subject">Intake subject</Label>
            <Input id="test-run-subject" value={testRunSubject} onChange={e => setTestRunSubject(e.target.value)} />
          </div>
          {snapshot.guardrailWarnings.length > 0 && (
            <p className="rounded-lg bg-amber-50 p-3 text-xs text-amber-800">
              Heads up: {snapshot.guardrailWarnings.map(warning => warning.deskCode).join(', ')} {snapshot.guardrailWarnings.length === 1 ? 'is' : 'are'} open seats — the run will be stopped by the guardrail.
            </p>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => setTestRunOpen(false)}>Cancel</Button>
            <Button
              disabled={runStarting || !testRunSubject.trim() || snapshot.controls.paused}
              onClick={async () => {
                const done = await handleStartRun(testRunSubject.trim())
                if (done) setTestRunOpen(false)
              }}
            >
              {runStarting ? <Loader2 className="h-4 w-4 animate-spin" /> : <Play className="h-4 w-4" />}
              Fire run
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}

// ─── Small presentational helpers ────────────────────────

function StatusChip({ label, value, icon: Icon, tone }: { label: string; value: number; icon: React.ElementType; tone: 'violet' | 'amber' | 'red' | 'slate' | 'emerald' }) {
  const toneClass = {
    violet: 'text-violet-700 bg-violet-50',
    amber: 'text-amber-700 bg-amber-50',
    red: 'text-red-700 bg-red-50',
    slate: 'text-slate-700 bg-slate-100',
    emerald: 'text-emerald-700 bg-emerald-50',
  }[tone]
  return (
    <div className="flex min-w-0 items-center gap-2" title={label}>
      <span className={cn('flex h-7 w-7 items-center justify-center rounded-full', toneClass)}>
        <Icon className="h-3.5 w-3.5" />
      </span>
      <div className="leading-tight">
        <p className="text-sm font-bold text-slate-800">{value}</p>
        <p className="text-[11px] text-slate-500">{label}</p>
      </div>
    </div>
  )
}

function LegendDot({ className, label }: { className: string; label: string }) {
  return (
    <span className="inline-flex items-center gap-1.5">
      <span className={cn('inline-block h-3 w-4 rounded border-2', className)} />
      {label}
    </span>
  )
}

// ─── Hire Agent dialog (top-bar variant with desk choice) ──

function HireAgentDialog({
  open,
  onOpenChange,
  desks,
  onHire,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  desks: import('@/lib/office-types').OfficeDesk[]
  onHire: (input: { name: string; roleTitle: string; model?: string; systemPrompt?: string; deskCode?: string; approvalRequiredTools?: string[] }) => Promise<boolean>
}) {
  const [name, setName] = useState('')
  const [role, setRole] = useState('')
  const [model, setModel] = useState<string>(DEFAULT_DESK_MODEL)
  const [systemPrompt, setSystemPrompt] = useState('')
  const [deskCode, setDeskCode] = useState<string>('none')
  const [approvalTools, setApprovalTools] = useState('')
  const [saving, setSaving] = useState(false)
  const [formError, setFormError] = useState('')

  const roleDeskOptions = desks.filter(desk => desk.autonomyTier !== 'HUMAN_AUTHORITY')

  const submit = async () => {
    if (!name.trim() || !role.trim()) {
      setFormError('Name and role are required.')
      return
    }
    setSaving(true)
    setFormError('')
    const done = await onHire({
      name: name.trim(),
      roleTitle: role.trim(),
      model: model.trim() || undefined,
      systemPrompt: systemPrompt.trim() || undefined,
      deskCode: deskCode === 'none' ? undefined : deskCode,
      approvalRequiredTools: approvalTools.trim()
        ? approvalTools.split(',').map(tool => tool.trim()).filter(Boolean)
        : undefined,
    })
    setSaving(false)
    if (done) {
      setName('')
      setRole('')
      setSystemPrompt('')
      setDeskCode('none')
      onOpenChange(false)
    } else {
      setFormError('Hire failed — check the name is unique and try again.')
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Hire an AI Employee</DialogTitle>
          <DialogDescription>
            The desks are already on the floor. Optionally seat the new hire straight into an open role desk.
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          <div className="grid gap-1 sm:grid-cols-2">
            <div className="grid gap-1">
              <Label htmlFor="hireagent-name">Name</Label>
              <Input id="hireagent-name" value={name} onChange={e => setName(e.target.value)} placeholder="e.g. Riley at the front desk" />
            </div>
            <div className="grid gap-1">
              <Label htmlFor="hireagent-role">Role</Label>
              <Input id="hireagent-role" value={role} onChange={e => setRole(e.target.value)} placeholder="e.g. Front Desk Triage" />
            </div>
          </div>
          <div className="grid gap-1">
            <Label htmlFor="hireagent-model">Model</Label>
            <DeskModelSelect id="hireagent-model" value={model} onChange={setModel} />
          </div>
          <div className="grid gap-1">
            <Label htmlFor="hireagent-approval-tools">Tools requiring approval (optional)</Label>
            <Input
              id="hireagent-approval-tools"
              value={approvalTools}
              onChange={e => setApprovalTools(e.target.value)}
              placeholder="Comma-separated tool names the executive must sign off, e.g. email.send_external"
            />
            <p className="text-[11px] text-slate-400">Shown in the Desk Inspector as the tool approval matrix.</p>
          </div>
          <div className="grid gap-1">
            <Label htmlFor="hireagent-prompt">System prompt (optional)</Label>
            <textarea
              id="hireagent-prompt"
              value={systemPrompt}
              onChange={e => setSystemPrompt(e.target.value)}
              rows={3}
              className="flex min-h-[60px] w-full rounded-md border border-input bg-transparent px-3 py-2 text-sm shadow-sm placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
              placeholder="How this employee works at their desk…"
            />
          </div>
          <div className="grid gap-1">
            <Label htmlFor="hireagent-desk">Seat at desk (optional)</Label>
            <Select value={deskCode} onValueChange={setDeskCode}>
              <SelectTrigger id="hireagent-desk" aria-label="Seat at desk"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="none">Leave floating (no desk)</SelectItem>
                {roleDeskOptions.map(desk => (
                  <SelectItem key={desk.id} value={desk.deskCode} disabled={Boolean(desk.assignedAgentId)}>
                    {desk.deskCode} · {desk.roleTitle}{desk.assignedAgentId ? ' (occupied)' : ' (open)'}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          {formError && <p className="text-sm text-red-600">{formError}</p>}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button onClick={() => void submit()} disabled={saving}>
            {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <UserPlus className="h-4 w-4" />}
            Hire
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

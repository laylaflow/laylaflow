'use client'

// ===== Virtual Office — desk inspector dialog =====
//
// Opened from a desk tile's "Inspect" control: shows the desk nameplate, the
// seated AI Employee's configuration (system prompt + tool approval matrix),
// the desk's recent run step traces (fetched on first open and on desk change
// through the caller-provided loader) and the desk's recent events. Flat 2D,
// slate palette with a violet accent.

import { useEffect, useMemo, useRef, useState } from 'react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Separator } from '@/components/ui/separator'
import { cn } from '@/lib/utils'
import { useAppStore } from '@/lib/store'
import { isMissingDeskAiKeyMessage } from '@/services/virtual-office/desk-ai-key-message'
import type { AIEmployee, OfficeDesk, OfficeDeskEvent, RunStepTrace } from '@/lib/office-types'
import { AgentChatPanel } from './agent-chat-panel'
import { DeskModelSelect } from './desk-model-select'
import { AgentLimitsEditor } from './agent-limits-editor'
import { AgentToolsEditor } from './agent-tools-editor'
import { AgentHistoryPanel } from './agent-history-panel'
import { DeskInboxPanel } from './desk-inbox-panel'
import { Input } from '@/components/ui/input'
import { Check, Loader2, ShieldAlert, Trash2, UserRound } from 'lucide-react'

export interface DeskInspectorDialogProps {
  desk: OfficeDesk | null
  agent: AIEmployee | null
  /** Recent desk events already loaded by the caller; filtered here to the inspected desk. */
  activity: OfficeDeskEvent[]
  /** Caller-provided API loader returning the desk's recent run step traces. */
  loadSteps: (deskCode: string) => Promise<RunStepTrace[]>
  open: boolean
  onOpenChange: (open: boolean) => void
  /** Rename the desk's role title. Resolves with the server's reason when refused, null when done. */
  onRename?: (deskId: string, roleTitle: string) => Promise<string | null>
  /** Remove an added desk. Resolves with the reason when refused (seated, mid-run, still used by a step), null when done. */
  onRemove?: (deskId: string) => Promise<string | null>
  /** Change the seated employee's model. Resolves with the reason when refused, null when done. */
  onChangeModel?: (agentId: string, model: string) => Promise<string | null>
}

/** The five pre-built desks run the fixed pipeline and cannot be removed. */
const PREBUILT_DESK_CODES = new Set(['DESK-01', 'DESK-02', 'DESK-03', 'DESK-04', 'DESK-05'])

// Desk status badge — dot colors per lifecycle stage.
const DESK_STATUS_DOT: Record<OfficeDesk['status'], string> = {
  OPEN_SEAT: 'bg-amber-500',
  IDLE: 'bg-slate-400',
  WORKING: 'bg-emerald-500',
  WAITING_APPROVAL: 'bg-amber-500',
  ERROR: 'bg-red-500',
}

const DESK_STATUS_LABEL: Record<OfficeDesk['status'], string> = {
  OPEN_SEAT: 'Open seat',
  IDLE: 'Idle',
  WORKING: 'Working',
  WAITING_APPROVAL: 'Waiting approval',
  ERROR: 'Error',
}

// Autonomy tier badges — HUMAN_AUTHORITY renders as "HUMAN AUTHORITY".
const AUTONOMY_LABEL: Record<OfficeDesk['autonomyTier'], string> = {
  AUTO: 'AUTO',
  SUPERVISED: 'SUPERVISED',
  HUMAN_AUTHORITY: 'HUMAN AUTHORITY',
}

const AUTONOMY_BADGE: Record<OfficeDesk['autonomyTier'], string> = {
  AUTO: 'border-slate-200 bg-slate-100 text-slate-600',
  SUPERVISED: 'border-violet-200 bg-violet-50 text-violet-700',
  HUMAN_AUTHORITY: 'border-amber-300 bg-amber-50 text-amber-800',
}

// Run step badges — node type + execution status.
const NODE_TYPE_BADGE: Record<RunStepTrace['nodeType'], string> = {
  trigger_webhook: 'border-violet-200 bg-violet-50 text-violet-700',
  trigger_schedule: 'border-amber-200 bg-amber-50 text-amber-700',
  trigger_event: 'border-rose-200 bg-rose-50 text-rose-700',
  agent: 'border-violet-600 bg-violet-600 text-white',
  http: 'border-slate-200 bg-slate-100 text-slate-700',
  action: 'border-slate-200 bg-slate-200 text-slate-600',
}

const STEP_STATUS_BADGE: Record<RunStepTrace['status'], string> = {
  PENDING: 'border-slate-200 bg-slate-100 text-slate-600',
  RUNNING: 'border-violet-200 bg-violet-100 text-violet-700',
  PAUSED_APPROVAL: 'border-amber-300 bg-amber-100 text-amber-700',
  COMPLETED: 'border-emerald-200 bg-emerald-100 text-emerald-700',
  FAILED: 'border-red-200 bg-red-100 text-red-700',
}

const STEP_STATUS_DOT: Record<RunStepTrace['status'], string> = {
  PENDING: 'bg-slate-400',
  RUNNING: 'bg-violet-500',
  PAUSED_APPROVAL: 'bg-amber-500',
  COMPLETED: 'bg-emerald-500',
  FAILED: 'bg-red-500',
}

/** Up-to-two-letter initials for the avatar circle. */
function initialsOf(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean)
  if (parts.length === 0) return '?'
  if (parts.length === 1) return parts[0].charAt(0).toUpperCase()
  return (parts[0].charAt(0) + parts[1].charAt(0)).toUpperCase()
}

/** Locale clock time for run steps; falls back to the raw string when unparsable. */
function formatTime(iso: string): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return iso
  return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })
}

/** Locale date + time for desk events; falls back to the raw string when unparsable. */
function formatDateTime(iso: string): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return iso
  return date.toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })
}

export function DeskInspectorDialog({ desk, agent, activity, loadSteps, open, onOpenChange, onRename, onRemove, onChangeModel }: DeskInspectorDialogProps) {
  const navigateTo = useAppStore((state) => state.navigate)
  const memberRole = useAppStore((state) => state.user?.role)
  const [modelDraft, setModelDraft] = useState<string | null>(null)
  const [modelSaving, setModelSaving] = useState(false)
  const [modelError, setModelError] = useState('')
  const saveModel = async () => {
    if (!agent || !onChangeModel || modelDraft === null) return
    setModelSaving(true)
    setModelError('')
    const reason = await onChangeModel(agent.id, modelDraft)
    setModelSaving(false)
    if (reason) setModelError(reason)
    else setModelDraft(null)
  }
  const [titleDraft, setTitleDraft] = useState('')
  const [manageBusy, setManageBusy] = useState(false)
  const [confirmRemove, setConfirmRemove] = useState(false)
  const [manageError, setManageError] = useState<string | null>(null)
  const draftSource = desk ? `${desk.id}:${desk.roleTitle}` : ''
  useEffect(() => {
    setTitleDraft(desk?.roleTitle ?? '')
    setConfirmRemove(false)
    setManageError(null)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draftSource, open])
  const [steps, setSteps] = useState<RunStepTrace[]>([])
  const [stepsForDesk, setStepsForDesk] = useState<string | null>(null)
  const [stepsLoading, setStepsLoading] = useState(false)
  const [stepsError, setStepsError] = useState(false)
  // Desk codes whose steps are already loaded / currently being fetched, so
  // the dialog loads once per desk on first open and again on desk change.
  const fetchedDeskRef = useRef<string | null>(null)
  const inFlightDeskRef = useRef<string | null>(null)

  const deskCode = desk?.deskCode ?? null

  useEffect(() => {
    const code = deskCode
    if (!open || !code) return
    if (fetchedDeskRef.current === code || inFlightDeskRef.current === code) return
    let cancelled = false
    inFlightDeskRef.current = code
    setSteps([])
    setStepsError(false)
    setStepsForDesk(null)
    setStepsLoading(true)
    void (async () => {
      try {
        const result = await loadSteps(code)
        if (cancelled) return
        setSteps(Array.isArray(result) ? result : [])
        setStepsForDesk(code)
        fetchedDeskRef.current = code
      } catch {
        if (cancelled) return
        setSteps([])
        setStepsForDesk(code)
        setStepsError(true)
        fetchedDeskRef.current = code
      } finally {
        if (inFlightDeskRef.current === code) inFlightDeskRef.current = null
        if (!cancelled) setStepsLoading(false)
      }
    })()
    return () => {
      cancelled = true
    }
  }, [open, deskCode, loadSteps])

  // The caller passes the whole activity feed; keep only this desk's latest 5 events.
  const deskEvents = useMemo(
    () => (desk ? activity.filter(event => event.deskId === desk.id).slice(0, 5) : []),
    [activity, desk],
  )

  if (!desk) return null

  const stepsReady = stepsForDesk === desk.deskCode
  const showStepsLoading = stepsLoading || !stepsReady

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        data-testid="desk-inspector"
        className="max-h-[85vh] gap-4 overflow-y-auto sm:max-w-2xl"
        style={{ scrollbarWidth: 'thin' }}
      >
        <DialogHeader>
          <DialogTitle>Desk inspector — {desk.deskCode}</DialogTitle>
          <DialogDescription>
            {desk.roleTitle}: seat configuration, tool approvals and recent run activity at this desk.
          </DialogDescription>
        </DialogHeader>

        {/* a. Desk nameplate */}
        <section aria-label="Desk nameplate" className="space-y-1.5">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="rounded bg-slate-900 px-1.5 py-0.5 font-mono text-[11px] font-bold tracking-wider text-white">
              {desk.deskCode}
            </span>
            <span className="text-sm font-semibold text-slate-800">{desk.roleTitle}</span>
            <Badge variant="outline" className="border-slate-200 bg-slate-50 font-mono text-[10px] text-slate-600">
              {desk.roleSlot}
            </Badge>
            <Badge variant="outline" className={cn('text-[10px]', AUTONOMY_BADGE[desk.autonomyTier])}>
              {AUTONOMY_LABEL[desk.autonomyTier]}
            </Badge>
            <Badge variant="outline" className="border-slate-200 bg-white text-[10px] text-slate-600">
              <span className={cn('h-1.5 w-1.5 rounded-full', DESK_STATUS_DOT[desk.status])} />
              {DESK_STATUS_LABEL[desk.status]}
            </Badge>
          </div>
          <p className="text-xs text-slate-500">Blueprint position ({desk.posX}, {desk.posY})</p>
        </section>

        {(onRename || onRemove) && (
          <section aria-label="Manage desk" className="space-y-2" data-testid="desk-manage">
            {onRename && (
              <div className="flex items-center gap-2">
                <Input
                  value={titleDraft}
                  onChange={event => setTitleDraft(event.target.value)}
                  maxLength={160}
                  aria-label="Desk role title"
                  className="h-8 text-xs"
                />
                <Button
                  size="sm"
                  variant="outline"
                  disabled={manageBusy || !titleDraft.trim() || titleDraft.trim() === desk.roleTitle}
                  onClick={async () => { setManageBusy(true); setManageError(null); const reason = await onRename(desk.id, titleDraft); setManageBusy(false); if (reason) setManageError(reason) }}
                >
                  Rename
                </Button>
              </div>
            )}
            {onRemove && !PREBUILT_DESK_CODES.has(desk.deskCode) && desk.autonomyTier !== 'HUMAN_AUTHORITY' && (
              confirmRemove ? (
                <div className="flex flex-wrap items-center gap-2 rounded-md border border-red-200 bg-red-50 p-2 text-xs text-red-800">
                  <span className="min-w-0 flex-1">Remove {desk.deskCode} from the floor? This cannot be undone.</span>
                  <Button size="sm" variant="outline" disabled={manageBusy} onClick={() => setConfirmRemove(false)}>Keep it</Button>
                  <Button
                    size="sm"
                    disabled={manageBusy}
                    className="bg-red-600 text-white hover:bg-red-700"
                    onClick={async () => {
                      setManageBusy(true)
                      setManageError(null)
                      const reason = await onRemove(desk.id)
                      setManageBusy(false)
                      if (reason) { setManageError(reason); setConfirmRemove(false) }
                      else onOpenChange(false)
                    }}
                  >
                    Remove desk
                  </Button>
                </div>
              ) : (
                <Button size="sm" variant="outline" className="text-red-700" onClick={() => setConfirmRemove(true)}>
                  <Trash2 className="mr-1 h-3.5 w-3.5" /> Remove this desk
                </Button>
              )
            )}
            {manageError && <p className="text-xs text-red-600" role="alert" data-testid="desk-manage-error">{manageError}</p>}
          </section>
        )}

        <Separator />

        {/* b. Seated employee (or open seat / seated human) */}
        <Card className="gap-2 py-3">
          <CardHeader className="px-3">
            <CardTitle className="text-sm">Seated employee</CardTitle>
            <CardDescription className="text-xs">Who sits at this desk and how they are configured.</CardDescription>
          </CardHeader>
          <CardContent className="px-3">
            {agent ? (
              <div className="space-y-3">
                <div className="flex items-center gap-3">
                  <span
                    className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-violet-100 text-xs font-bold text-violet-700"
                    title={agent.name}
                  >
                    {initialsOf(agent.name)}
                  </span>
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-semibold text-slate-800" title={agent.name}>{agent.name}</p>
                    <p className="truncate text-xs text-slate-500">{agent.roleTitle}</p>
                  </div>
                  <Badge variant="outline" className="shrink-0 border-slate-200 bg-slate-50 font-mono text-[10px] text-slate-600">
                    {agent.model}
                  </Badge>
                </div>

                {onChangeModel && (
                  <div data-testid="agent-model-editor">
                    <p className="text-[10px] font-semibold tracking-wider text-slate-500">MODEL</p>
                    <div className="mt-1 flex items-start gap-2">
                      <div className="min-w-0 flex-1">
                        <DeskModelSelect value={modelDraft ?? agent.model} onChange={setModelDraft} disabled={modelSaving} />
                      </div>
                      <Button type="button" size="sm" className="h-9" disabled={modelSaving || modelDraft === null || modelDraft === agent.model} onClick={() => void saveModel()} data-testid="agent-model-save">
                        {modelSaving ? <Loader2 className="h-4 w-4 animate-spin" /> : 'Save'}
                      </Button>
                    </div>
                    {modelError && <p className="mt-1 text-xs text-red-600">{modelError}</p>}
                  </div>
                )}

                {onChangeModel && <AgentLimitsEditor agentId={agent.id} />}
                {onChangeModel && <AgentToolsEditor agentId={agent.id} model={agent.model} />}
                <DeskInboxPanel deskId={desk.id} role={memberRole} />

                <div>
                  <p className="text-[10px] font-semibold tracking-wider text-slate-500">SYSTEM PROMPT</p>
                  <pre className="mt-1 max-h-40 overflow-y-auto whitespace-pre-wrap rounded-md border border-slate-200 bg-slate-50 p-2 font-mono text-[11px] leading-relaxed text-slate-700" style={{ scrollbarWidth: 'thin' }}>
                    {agent.systemPrompt || '(no system prompt set)'}
                  </pre>
                </div>

                <div>
                  <p className="text-[10px] font-semibold tracking-wider text-slate-500">TOOL APPROVAL MATRIX</p>
                  {agent.allowedTools.length === 0 ? (
                    <p className="mt-1 rounded-md border border-dashed border-slate-300 p-2 text-center text-xs text-slate-500">
                      No tools granted to this employee.
                    </p>
                  ) : (
                    <ul className="mt-1 max-h-48 space-y-1 overflow-y-auto pr-1" style={{ scrollbarWidth: 'thin' }}>
                      {agent.allowedTools.map(tool => {
                        const requiresApproval = agent.approvalRequiredTools.includes(tool)
                        const toolDescription = agent.tools.find(entry => entry.name === tool)?.description
                        return (
                          <li key={tool} className="flex items-center justify-between gap-2 rounded-md border border-slate-200 px-2 py-1">
                            <span className="truncate font-mono text-[11px] text-slate-700" title={toolDescription || tool}>{tool}</span>
                            {requiresApproval ? (
                              <span className="inline-flex shrink-0 items-center gap-1">
                                <ShieldAlert className="h-3 w-3 text-amber-600" />
                                <Badge className="bg-amber-100 text-[10px] text-amber-700">requires approval</Badge>
                              </span>
                            ) : (
                              <span className="inline-flex shrink-0 items-center gap-1">
                                <Check className="h-3 w-3 text-emerald-600" />
                                <Badge variant="outline" className="border-slate-200 bg-slate-50 text-[10px] text-slate-600">auto</Badge>
                              </span>
                            )}
                          </li>
                        )
                      })}
                    </ul>
                  )}
                </div>

                <Separator />
                <AgentChatPanel key={agent.id} agent={agent} />

                <Separator />
                <AgentHistoryPanel key={`history-${agent.id}`} agent={agent} />
              </div>
            ) : desk.assignedHumanId ? (
              <div className="flex items-center gap-3 rounded-md border border-amber-200 bg-amber-50 p-3">
                <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-amber-100 text-amber-800">
                  <UserRound className="h-4 w-4" />
                </span>
                <div>
                  <p className="text-sm font-semibold text-amber-900">Seated human — the workspace owner</p>
                  <p className="text-xs text-amber-700">This desk is operated directly by the owner, not an AI Employee.</p>
                </div>
              </div>
            ) : (
              <p className="rounded-md border border-dashed border-slate-300 p-4 text-center text-sm text-slate-500">
                Open seat — nobody is at this desk
              </p>
            )}
          </CardContent>
        </Card>

        {/* c. Run step logs */}
        <Card className="gap-2 py-3">
          <CardHeader className="px-3">
            <CardTitle className="text-sm">Run step logs</CardTitle>
            <CardDescription className="text-xs">Recent node executions recorded at this desk.</CardDescription>
          </CardHeader>
          <CardContent className="px-3">
            {showStepsLoading ? (
              <div className="flex items-center justify-center gap-2 rounded-md border border-dashed border-slate-300 p-4 text-xs text-slate-500">
                <Loader2 className="h-4 w-4 animate-spin text-violet-600" />
                Loading run steps…
              </div>
            ) : stepsError ? (
              <p className="rounded-md border border-dashed border-red-300 bg-red-50 p-3 text-center text-xs text-red-600">
                Run steps could not be loaded for this desk.
              </p>
            ) : steps.length === 0 ? (
              <p className="rounded-md border border-dashed border-slate-300 p-4 text-center text-xs text-slate-500">
                No run steps recorded at this desk yet.
              </p>
            ) : (
              <ul className="max-h-48 space-y-1.5 overflow-y-auto pr-1" style={{ scrollbarWidth: 'thin' }}>
                {steps.map(step => (
                  <li key={step.stepId} className="rounded-md border border-slate-200 px-2 py-1.5">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <Badge variant="outline" className={cn('font-mono text-[10px]', NODE_TYPE_BADGE[step.nodeType])}>
                        {step.nodeType}
                      </Badge>
                      <Badge variant="outline" className={cn('text-[10px]', STEP_STATUS_BADGE[step.status])}>
                        <span className={cn('h-1.5 w-1.5 rounded-full', STEP_STATUS_DOT[step.status])} />
                        {step.status}
                      </Badge>
                      <span className="ml-auto font-mono text-[10px] text-slate-400">{formatTime(step.startedAt)}</span>
                    </div>
                    {step.error && (
                      <p className="mt-1 truncate text-[10px] text-red-600" title={step.error}>{step.error}</p>
                    )}
                    {isMissingDeskAiKeyMessage(step.error) && (
                      <Button type="button" size="sm" variant="outline" className="mt-1 h-6 text-[10px]" onClick={() => { onOpenChange(false); navigateTo('integrations') }} data-testid="connect-ai-key">Connect AI key</Button>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </CardContent>
        </Card>

        {/* d. Recent desk events */}
        <Card className="gap-2 py-3">
          <CardHeader className="px-3">
            <CardTitle className="text-sm">Recent desk events</CardTitle>
            <CardDescription className="text-xs">Latest events recorded at this desk.</CardDescription>
          </CardHeader>
          <CardContent className="px-3">
            {deskEvents.length === 0 ? (
              <p className="rounded-md border border-dashed border-slate-300 p-4 text-center text-xs text-slate-500">
                No desk events recorded yet.
              </p>
            ) : (
              <ul className="max-h-48 space-y-1.5 overflow-y-auto pr-1" style={{ scrollbarWidth: 'thin' }}>
                {deskEvents.map(event => (
                  <li key={event.id} className="rounded-md border border-slate-200 px-2 py-1.5">
                    <p className="text-xs leading-snug text-slate-700">{event.message}</p>
                    <p className="mt-0.5 font-mono text-[10px] text-slate-400">{formatDateTime(event.createdAt)}</p>
                  </li>
                ))}
              </ul>
            )}
          </CardContent>
        </Card>

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>Close</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

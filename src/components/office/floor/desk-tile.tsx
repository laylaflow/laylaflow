'use client'

// ===== Virtual Office — desk tile =====
//
// One tile per physical desk on the 2D blueprint. Positioning and dragging
// live in floor-blueprint; this component is the desk's face: open seat
// (dashed outline + assign button), seated AI employee (avatar, name, role,
// model, status ring), the supervised guardrail lock, and the executive
// desk with its pending approval cards.

import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Textarea } from '@/components/ui/textarea'
import { DeskInspectorDialog } from './desk-inspector'
import { cn, isEmailLike } from '@/lib/utils'
import type { ApprovalDecision, AIEmployee, OfficeDesk, OfficeDeskEvent, OfficeRun, RunStepTrace } from '@/lib/office-types'
import { Bot, Check, Crown, Info, Lock, Loader2, Pencil, ShieldAlert, UserPlus, X } from 'lucide-react'

interface DeskTileProps {
  desk: OfficeDesk
  agent: AIEmployee | null
  ownerName?: string
  isExecutive: boolean
  pendingApprovals: OfficeRun[]
  isRunStage: boolean
  selected: boolean
  onSelect: (deskId: string) => void
  onAssign: (deskId: string) => void
  onUnseat: (deskId: string) => void
  onRenameDesk?: (deskId: string, roleTitle: string) => Promise<string | null>
  onChangeAgentModel?: (agentId: string, model: string) => Promise<string | null>
  onRemoveDesk?: (deskId: string) => Promise<string | null>
  onDecide: (runId: string, decision: ApprovalDecision, editedSummary?: string, lesson?: string) => Promise<boolean>
  deciding: string | null
  /** Recent desk events for the inspector dialog (optional; empty until wired by the owner). */
  activity?: OfficeDeskEvent[]
  /** Caller-provided run step loader for the inspector (optional; absent = empty steps state). */
  loadSteps?: (deskCode: string) => Promise<RunStepTrace[]>
}

// Fallbacks so the inspector opens even before the owner wires real data.
const NO_DESK_EVENTS: OfficeDeskEvent[] = []
const noopLoadSteps = async () => []

const STATUS_RING: Record<OfficeDesk['status'], string> = {
  OPEN_SEAT: 'border-dashed border-slate-300',
  IDLE: 'border-solid border-slate-300',
  WORKING: 'border-solid border-emerald-500 shadow-[0_0_0_3px_rgba(16,185,129,0.18)]',
  WAITING_APPROVAL: 'border-solid border-amber-500 shadow-[0_0_0_3px_rgba(245,158,11,0.20)]',
  ERROR: 'border-solid border-red-500 shadow-[0_0_0_3px_rgba(239,68,68,0.18)]',
}

const STATUS_CHIP: Record<OfficeDesk['status'], { label: string; className: string }> = {
  OPEN_SEAT: { label: 'Open seat', className: 'bg-slate-100 text-slate-500' },
  IDLE: { label: 'Idle', className: 'bg-slate-100 text-slate-600' },
  WORKING: { label: 'Working', className: 'bg-emerald-100 text-emerald-700' },
  WAITING_APPROVAL: { label: 'Awaiting sign-off', className: 'bg-amber-100 text-amber-700' },
  ERROR: { label: 'Error', className: 'bg-red-100 text-red-700' },
}

function stopPointer(e: React.SyntheticEvent) {
  e.stopPropagation()
}

export function DeskTile({
  desk,
  agent,
  ownerName,
  isExecutive,
  pendingApprovals,
  isRunStage,
  selected,
  onSelect,
  onAssign,
  onUnseat,
  onRenameDesk,
  onChangeAgentModel,
  onRemoveDesk,
  onDecide,
  deciding,
  activity,
  loadSteps,
}: DeskTileProps) {
  const [editDialogFor, setEditDialogFor] = useState<OfficeRun | null>(null)
  const [editedSummary, setEditedSummary] = useState('')
  // What desks should remember from a correction. Optional, and it only becomes a note an owner or admin approves.
  const [lesson, setLesson] = useState('')
  const [rejectFor, setRejectFor] = useState<OfficeRun | null>(null)
  const [inspectorOpen, setInspectorOpen] = useState(false)
  const statusChip = STATUS_CHIP[desk.status]
  const isWorkingLike = desk.status === 'WORKING' || desk.status === 'WAITING_APPROVAL'
  // Privacy: the owner's account may be an email address — never render raw
  // emails on the floor. Emails collapse to the neutral "Workspace Owner".
  const ownerLabel = ownerName && !isEmailLike(ownerName) ? ownerName : 'Workspace Owner'
  const ownerInitial = isEmailLike(ownerName) ? 'O' : (ownerName || 'O').charAt(0).toUpperCase()

  return (
    <div
      role="button"
      tabIndex={0}
      aria-label={`Desk ${desk.deskCode}, ${desk.roleTitle}, ${statusChip.label}`}
      data-desk-code={desk.deskCode}
      onClick={() => onSelect(desk.id)}
      onKeyDown={e => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault()
          onSelect(desk.id)
        }
        stopPointer(e)
      }}
      onPointerDown={stopPointer}
      onMouseDown={stopPointer}
      onTouchStart={stopPointer}
      className={cn(
        'group relative flex h-full w-full flex-col overflow-hidden rounded-lg border-2 bg-white/95 p-1.5 text-left transition-shadow focus:outline-none focus-visible:ring-2 focus-visible:ring-violet-500',
        isExecutive ? 'border-slate-800 bg-slate-900/95 text-white' : STATUS_RING[desk.status],
        isExecutive && desk.status === 'WAITING_APPROVAL' && 'border-amber-400 shadow-[0_0_0_3px_rgba(245,158,11,0.25)]',
        selected && 'ring-2 ring-violet-500 ring-offset-1',
        isRunStage && 'animate-pulse',
      )}
    >
      {/* Nameplate row */}
      <div className="flex items-center justify-between gap-1">
        <span className={cn('shrink-0 whitespace-nowrap rounded px-1 py-0.5 text-[9px] font-bold tracking-wider', isExecutive ? 'bg-white/15 text-white' : 'bg-slate-900/80 text-white')}>
          {desk.deskCode}
        </span>
        <div className="flex items-center gap-1">
          {desk.autonomyTier === 'SUPERVISED' && (
            <span title="Supervised: pauses for executive sign-off before external dispatch">
              <ShieldAlert className="h-3 w-3 text-amber-500" />
            </span>
          )}
          {desk.autonomyTier === 'HUMAN_AUTHORITY' && (
            <span title="Human authority — the workspace owner">
              <Crown className="h-3 w-3 text-amber-300" />
            </span>
          )}
          <span className={cn('whitespace-nowrap rounded px-1 py-0.5 text-[9px] font-medium', statusChip.className, isExecutive && 'bg-white/15 text-amber-200')}>
            {statusChip.label}
          </span>
        </div>
      </div>

      {/* Role nameplate */}
      <p className={cn('mt-1 truncate text-[10px] font-semibold leading-tight', isExecutive ? 'text-amber-200' : 'text-slate-700')} title={desk.roleTitle}>
        {desk.roleTitle}
      </p>

      {/* Body */}
      {desk.assignedAgentId && agent ? (
        <div className="mt-1 flex min-h-0 flex-1 items-center gap-1.5">
          <span className={cn('flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-[10px] font-bold', isExecutive ? 'bg-white/20 text-white' : 'bg-violet-100 text-violet-700')}>
            {agent.name.charAt(0).toUpperCase()}
          </span>
          <div className="min-w-0 flex-1">
            <p className={cn('truncate text-[10px] font-semibold leading-tight', isExecutive ? 'text-white' : 'text-slate-800')} title={agent.name}>
              {agent.name}
            </p>
            <p className={cn('truncate text-[9px] leading-tight', isExecutive ? 'text-slate-300' : 'text-slate-500')}>
              <Bot className="mr-0.5 inline h-2.5 w-2.5" />
              {agent.model}
            </p>
          </div>
          {!isExecutive && !isWorkingLike && (
            <div className="flex flex-col gap-0.5 opacity-0 transition-opacity group-hover:opacity-100 focus-within:opacity-100">
              <button
                type="button"
                aria-label={`Reassign ${desk.deskCode}`}
                title="Reassign — seat a different AI Employee"
                onClick={e => { e.stopPropagation(); onAssign(desk.id) }}
                className="rounded bg-slate-100 p-0.5 text-slate-600 hover:bg-violet-100 hover:text-violet-700"
              >
                <UserPlus className="h-3 w-3" />
              </button>
              <button
                type="button"
                aria-label={`Unseat from ${desk.deskCode}`}
                title="Unseat — desk stays on the floor as an open seat"
                onClick={e => { e.stopPropagation(); onUnseat(desk.id) }}
                className="rounded bg-slate-100 p-0.5 text-slate-600 hover:bg-red-100 hover:text-red-700"
              >
                <X className="h-3 w-3" />
              </button>
            </div>
          )}
        </div>
      ) : isExecutive ? (
        <div className="mt-1 flex min-h-0 flex-1 items-center gap-1.5">
          <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-amber-300/20 text-[10px] font-bold text-amber-200">
            {ownerInitial}
          </span>
          <p className="min-w-0 truncate text-[10px] font-semibold text-white" title={ownerLabel}>
            {ownerLabel}
          </p>
        </div>
      ) : (
        // Open seat: the helper line and the assign button are both shrink-0
        // items on a non-squeezing column, so the text can never collide with
        // the button or the Inspect footer at any rendered blueprint size.
        <div className="mt-1 flex min-h-0 flex-1 flex-col items-stretch justify-center gap-1 overflow-hidden">
          <span className="shrink-0 truncate text-[9px] leading-tight text-slate-400">Nobody seated yet</span>
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="h-6 shrink-0 gap-1 border-dashed px-1.5 text-[10px]"
            onClick={e => { e.stopPropagation(); onAssign(desk.id) }}
            onPointerDown={stopPointer}
          >
            <UserPlus className="h-3 w-3 shrink-0" />
            Assign Agent
          </Button>
        </div>
      )}

      {/* Executive desk: pending approval cards */}
      {isExecutive && pendingApprovals.length > 0 && (
        <div className="mt-1 min-h-0 flex-1 space-y-1 overflow-y-auto rounded bg-white/10 p-1" style={{ scrollbarWidth: 'thin' }}>
          {pendingApprovals.slice(0, 4).map(run => (
            <div key={run.id} className="rounded border border-amber-300/40 bg-slate-800/80 p-1">
              <p className="truncate text-[9px] font-semibold text-amber-200" title={run.subject}>
                {run.workflowName ? `${run.workflowName}: ` : ''}{run.subject}
              </p>
              <p className="line-clamp-2 text-[8px] leading-snug text-slate-300" title={run.draftSummary}>
                {run.draftSummary}
              </p>
              <div className="mt-1 flex gap-1">
                <Button
                  type="button"
                  size="sm"
                  className="h-5 flex-1 gap-0.5 bg-emerald-600 px-1 text-[9px] text-white hover:bg-emerald-500"
                  disabled={deciding === run.id}
                  onClick={e => { e.stopPropagation(); void onDecide(run.id, 'approve') }}
                  onPointerDown={stopPointer}
                >
                  {deciding === run.id ? <Loader2 className="h-2.5 w-2.5 animate-spin" /> : <Check className="h-2.5 w-2.5" />}
                  Approve
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className="h-5 flex-1 gap-0.5 border-white/30 bg-transparent px-1 text-[9px] text-white hover:bg-white/10"
                  disabled={deciding === run.id}
                  onClick={e => { e.stopPropagation(); setEditDialogFor(run); setEditedSummary(run.draftSummary); setLesson('') }}
                  onPointerDown={stopPointer}
                >
                  <Pencil className="h-2.5 w-2.5" />
                  Edit
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className="h-5 flex-1 gap-0.5 border-red-400/50 bg-transparent px-1 text-[9px] text-red-300 hover:bg-red-500/20"
                  disabled={deciding === run.id}
                  onClick={e => { e.stopPropagation(); setRejectFor(run); setLesson('') }}
                  onPointerDown={stopPointer}
                >
                  <X className="h-2.5 w-2.5" />
                  Reject
                </Button>
              </div>
            </div>
          ))}
          {pendingApprovals.length > 4 && (
            <p className="text-center text-[8px] text-slate-400">+{pendingApprovals.length - 4} more waiting</p>
          )}
        </div>
      )}

      {/* Desk footer: open the inspector dialog */}
      <div className="mt-0.5 flex shrink-0 items-center justify-end">
        <Button
          type="button"
          size="sm"
          variant="outline"
          className={cn(
            'h-5 gap-1 px-1.5 text-[9px] font-semibold',
            isExecutive
              ? 'border-white/25 bg-transparent text-slate-200 hover:bg-white/10 hover:text-white'
              : 'border-slate-200 bg-white text-slate-600 hover:border-violet-300 hover:bg-violet-50 hover:text-violet-700',
          )}
          aria-label={`Inspect ${desk.deskCode}`}
          title="Inspect — desk details, seated employee and run logs"
          onClick={e => { e.stopPropagation(); setInspectorOpen(true) }}
          onPointerDown={stopPointer}
          onKeyDown={e => {
            // Keep Enter/Space from also selecting the desk tile underneath.
            if (e.key === 'Enter' || e.key === ' ') e.stopPropagation()
          }}
        >
          <Info className="h-2.5 w-2.5" />
          Inspect
        </Button>
      </div>

      {/* Desk inspector dialog (portaled; opened from the footer control) */}
      <DeskInspectorDialog
        desk={desk}
        agent={agent}
        activity={activity ?? NO_DESK_EVENTS}
        loadSteps={loadSteps ?? noopLoadSteps}
        open={inspectorOpen}
        onOpenChange={setInspectorOpen}
        onRename={onRenameDesk}
        onChangeModel={onChangeAgentModel}
        onRemove={onRemoveDesk}
      />

      {/* Edit & approve dialog */}
      <Dialog open={Boolean(editDialogFor)} onOpenChange={open => { if (!open) setEditDialogFor(null) }}>
        <DialogContent className="sm:max-w-lg" onClick={stopPointer}>
          <DialogHeader>
            <DialogTitle>Edit &amp; approve</DialogTitle>
            <DialogDescription>
              Adjust the draft before dispatch. DESK-04 sends the edited version.
            </DialogDescription>
          </DialogHeader>
          <Textarea
            value={editedSummary}
            onChange={e => setEditedSummary(e.target.value)}
            rows={7}
            aria-label="Draft summary"
            onClick={stopPointer}
          />
          <Textarea
            value={lesson}
            onChange={e => setLesson(e.target.value)}
            rows={2}
            maxLength={500}
            placeholder="What should desks remember from this? (optional)"
            aria-label="What desks should remember"
            onClick={stopPointer}
          />
          <DialogFooter>
            <Button variant="outline" onClick={() => setEditDialogFor(null)}>Cancel</Button>
            <Button
              disabled={deciding === editDialogFor?.id || !editedSummary.trim()}
              onClick={async e => {
                e.stopPropagation()
                if (!editDialogFor) return
                const done = await onDecide(editDialogFor.id, 'edit_approve', editedSummary, lesson)
                if (done) setEditDialogFor(null)
              }}
            >
              {deciding === editDialogFor?.id ? <Loader2 className="h-4 w-4 animate-spin" /> : <Check className="h-4 w-4" />}
              Approve edited
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Reject dialog: a reason is optional, and becomes a note for review */}
      <Dialog open={Boolean(rejectFor)} onOpenChange={open => { if (!open) setRejectFor(null) }}>
        <DialogContent className="sm:max-w-md" onClick={stopPointer}>
          <DialogHeader>
            <DialogTitle>Reject this draft</DialogTitle>
            <DialogDescription>
              Nothing is sent. You can tell desks what to do differently next time. An owner or admin approves the note before any desk uses it.
            </DialogDescription>
          </DialogHeader>
          <Textarea
            value={lesson}
            onChange={e => setLesson(e.target.value)}
            rows={3}
            maxLength={500}
            placeholder="What should desks remember from this? (optional)"
            aria-label="What desks should remember"
            onClick={stopPointer}
          />
          <DialogFooter>
            <Button variant="outline" onClick={() => setRejectFor(null)}>Cancel</Button>
            <Button
              variant="destructive"
              disabled={deciding === rejectFor?.id}
              onClick={async e => {
                e.stopPropagation()
                if (!rejectFor) return
                const done = await onDecide(rejectFor.id, 'reject', undefined, lesson)
                if (done) setRejectFor(null)
              }}
            >
              {deciding === rejectFor?.id ? <Loader2 className="h-4 w-4 animate-spin" /> : <X className="h-4 w-4" />}
              Reject
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Guardrail lock badge for supervised desks waiting on sign-off */}
      {desk.status === 'WAITING_APPROVAL' && desk.autonomyTier === 'SUPERVISED' && (
        <div className="pointer-events-none absolute right-1 top-1" title="Guardrail: waiting for executive sign-off">
          <Lock className="h-3 w-3 text-amber-500" />
        </div>
      )}
    </div>
  )
}

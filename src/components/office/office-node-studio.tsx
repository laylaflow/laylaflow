'use client'

// ===== Virtual Office — Office Node Studio =====
//
// The workflow graph for the office pipeline: every step targets a desk
// role. Step 1 routes to the Front Desk Triage desk, Step 2 to Research,
// Step 3 to Drafting, Step 4 pauses at the Executive Approval desk and
// Step 5 executes at Execution & Dispatch. A desk that is currently an
// OPEN_SEAT raises a guardrail warning right on its step.

import { useState } from 'react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { cn } from '@/lib/utils'
import type { OfficeAgent, OfficeDesk, OfficeRun } from '@/lib/office-types'
import { OFFICE_PIPELINE } from '@/lib/office-types'
import { AlertTriangle, ArrowRight, Bot, Check, Loader2, Play, ShieldAlert, X } from 'lucide-react'

interface OfficeNodeStudioProps {
  desksByCode: Map<string, OfficeDesk>
  agentsById: Map<string, OfficeAgent>
  activeRun: OfficeRun | null
  pendingApprovals: OfficeRun[]
  selectedDeskId: string | null
  onSelectDesk: (deskId: string) => void
  onStartRun: (subject: string) => Promise<boolean>
  onDecide: (runId: string, decision: 'approve' | 'reject') => Promise<boolean>
  decidingRunId: string | null
  compact?: boolean
}

const STATUS_BADGE: Record<OfficeDesk['status'], { label: string; className: string }> = {
  OPEN_SEAT: { label: 'Open seat', className: 'bg-amber-100 text-amber-800' },
  IDLE: { label: 'Idle', className: 'bg-slate-100 text-slate-600' },
  WORKING: { label: 'Working', className: 'bg-emerald-100 text-emerald-700' },
  WAITING_APPROVAL: { label: 'Awaiting sign-off', className: 'bg-amber-100 text-amber-700' },
  ERROR: { label: 'Error', className: 'bg-red-100 text-red-700' },
}

export function OfficeNodeStudio({
  desksByCode,
  agentsById,
  activeRun,
  pendingApprovals,
  selectedDeskId,
  onSelectDesk,
  onStartRun,
  onDecide,
  decidingRunId,
  compact = false,
}: OfficeNodeStudioProps) {
  const [subject, setSubject] = useState('Website contact form — enterprise pricing question')
  const [starting, setStarting] = useState(false)

  const startRun = async () => {
    setStarting(true)
    await onStartRun(subject.trim() || 'Intake request')
    setStarting(false)
  }

  return (
    <div className="space-y-4" data-testid="office-node-studio">
      {/* Test run launcher */}
      <Card className="border-slate-200">
        <CardContent className="flex flex-col gap-2 p-4 sm:flex-row sm:items-end">
          <div className="flex-1">
            <label htmlFor="studio-subject" className="text-sm font-medium text-slate-700">Intake subject</label>
            <Input
              id="studio-subject"
              value={subject}
              onChange={e => setSubject(e.target.value)}
              placeholder="What just arrived at the front desk?"
              className="mt-1"
            />
          </div>
          <Button onClick={() => void startRun()} disabled={starting || Boolean(activeRun)}>
            {starting ? <Loader2 className="h-4 w-4 animate-spin" /> : <Play className="h-4 w-4" />}
            {activeRun ? 'A run is in flight' : 'Fire test run'}
          </Button>
        </CardContent>
      </Card>

      {/* Pipeline steps targeting desk roles */}
      <ol className="space-y-3">
        {OFFICE_PIPELINE.map((step, index) => {
          const desk = desksByCode.get(step.deskCode)
          const agent = desk?.assignedAgentId ? agentsById.get(desk.assignedAgentId) ?? null : null
          const isActiveStage = activeRun?.currentStage === step.stage
          const isDone = activeRun
            ? OFFICE_PIPELINE.findIndex(s => s.stage === activeRun.currentStage) > index || activeRun.currentStage === 'done'
            : false
          const selected = Boolean(desk && selectedDeskId === desk.id)
          const statusBadge = desk ? STATUS_BADGE[desk.status] : null

          return (
            <li key={step.stage}>
              <Card
                className={cn(
                  'cursor-pointer border transition-all',
                  selected ? 'border-violet-400 ring-1 ring-violet-300' : 'border-slate-200 hover:border-slate-300',
                  isActiveStage && 'border-violet-500 shadow-[0_0_0_3px_rgba(124,58,237,0.12)]',
                )}
                onClick={() => desk && onSelectDesk(desk.id)}
              >
                <CardContent className={cn('p-4', compact && 'p-3')}>
                  <div className="flex flex-wrap items-center gap-2">
                    <span className={cn(
                      'flex h-7 w-7 items-center justify-center rounded-full text-xs font-bold',
                      isDone ? 'bg-emerald-100 text-emerald-700' : isActiveStage ? 'bg-violet-600 text-white' : 'bg-slate-100 text-slate-600',
                    )}>
                      {isDone ? <Check className="h-3.5 w-3.5" /> : index + 1}
                    </span>
                    <div className="min-w-0 flex-1">
                      <p className="text-sm font-semibold text-slate-800">{step.label}</p>
                      <p className="truncate text-xs text-slate-500">{step.description}</p>
                    </div>
                    {desk && statusBadge && (
                      <Badge className={cn('border-0', statusBadge.className)}>{desk.deskCode} · {statusBadge.label}</Badge>
                    )}
                  </div>

                  <div className="mt-2 flex flex-wrap items-center gap-2 pl-9">
                    {agent ? (
                      <span className="inline-flex items-center gap-1.5 rounded-full bg-violet-50 px-2.5 py-1 text-xs font-medium text-violet-700">
                        <Bot className="h-3.5 w-3.5" />
                        {agent.name} · {agent.model}
                        {desk?.autonomyTier === 'SUPERVISED' && <ShieldAlert className="h-3.5 w-3.5 text-amber-500" aria-label="Supervised tier" />}
                        {desk?.autonomyTier === 'EXECUTIVE' && <span className="text-amber-600" aria-label="Human authority">👑</span>}
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1.5 rounded-full bg-amber-50 px-2.5 py-1 text-xs font-medium text-amber-800">
                        <AlertTriangle className="h-3.5 w-3.5" />
                        Guardrail: {step.deskCode} is an OPEN_SEAT — assign an AI Employee to this desk before runs can pass
                      </span>
                    )}
                    {isActiveStage && (
                      <span className="inline-flex items-center gap-1 rounded-full bg-violet-600 px-2.5 py-1 text-[11px] font-semibold text-white">
                        <ArrowRight className="h-3 w-3" />
                        Packet at this desk
                      </span>
                    )}
                  </div>

                  {/* Approval cards inside step 4 */}
                  {step.stage === 'approval' && pendingApprovals.length > 0 && (
                    <div className="mt-3 space-y-2 pl-9">
                      {pendingApprovals.map(run => (
                        <div key={run.id} className="rounded-lg border border-amber-200 bg-amber-50/60 p-3">
                          <p className="text-xs font-semibold text-amber-900">{run.workflowName ? `${run.workflowName}: ` : ''}{run.subject}</p>
                          <p className="mt-1 line-clamp-3 text-xs text-slate-600">{run.draftSummary}</p>
                          <div className="mt-2 flex gap-2">
                            <Button size="sm" className="h-7 bg-emerald-600 hover:bg-emerald-500" disabled={decidingRunId === run.id}
                              onClick={e => { e.stopPropagation(); void onDecide(run.id, 'approve') }}>
                              {decidingRunId === run.id ? <Loader2 className="h-3 w-3 animate-spin" /> : <Check className="h-3 w-3" />}
                              Approve
                            </Button>
                            <Button size="sm" variant="outline" className="h-7 border-red-300 text-red-700 hover:bg-red-50" disabled={decidingRunId === run.id}
                              onClick={e => { e.stopPropagation(); void onDecide(run.id, 'reject') }}>
                              <X className="h-3 w-3" />
                              Reject
                            </Button>
                            <p className="self-center text-[11px] text-slate-400">Edit &amp; approve from the desk in the Executive &amp; Approval Office.</p>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </CardContent>
              </Card>
            </li>
          )
        })}
      </ol>
    </div>
  )
}

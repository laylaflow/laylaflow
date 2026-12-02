'use client'

// ===== Virtual Office — seat an AI Employee at a desk =====
//
// Quick picker opened from an empty desk's "+ Assign Agent" button (or the
// guardrail banner's yellow pills): one-click pre-built hires matched to the
// desk's role slot, an existing unassigned employee, or the manual hire form.

import { DEFAULT_DESK_MODEL } from '@/services/virtual-office/desk-model-options'
import { DeskModelSelect } from './desk-model-select'
import { useMemo, useState } from 'react'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { Loader2, Plus, UserRound, Zap } from 'lucide-react'
import type { AIEmployee, OfficeDesk } from '@/lib/office-types'

interface AssignAgentDialogProps {
  desk: OfficeDesk | null
  agents: AIEmployee[]
  open: boolean
  onOpenChange: (open: boolean) => void
  onAssign: (agentId: string) => Promise<boolean>
  onHireAndSeat: (input: { name: string; roleTitle: string; model?: string; systemPrompt?: string; approvalRequiredTools?: string[] }) => Promise<boolean>
}

// ─── One-click pre-built hires (the 10-second onboarding path) ───
//
// Each preset carries a ready system prompt so a brand-new workspace can fill
// every open seat without configuring anything. Keyed by the desk role slot.

interface QuickHirePreset {
  name: string
  headline: string
  roleTitle: string
  model: string
  systemPrompt: string
  approvalRequiredTools?: string[]
}

const QUICK_HIRE_PRESETS: Record<string, QuickHirePreset> = {
  FRONT_DESK_TRIAGE: {
    name: 'Maya',
    headline: 'Triage Bot',
    roleTitle: 'Front Desk Triage',
    model: DEFAULT_DESK_MODEL,
    systemPrompt:
      'You are Maya, the front-desk triage assistant. Every inbound webhook or email lands on your desk. ' +
      'Filter out spam and newsletters, classify the sender intent (sales, support, billing, partnership) and urgency ' +
      '(low, normal, high, urgent), and write a one-line handoff summary for the research desk. Never send anything ' +
      'external — triage only.',
  },
  RESEARCH_OPS: {
    name: 'Rio',
    headline: 'Research Analyst',
    roleTitle: 'Lead & Ops Researcher',
    model: DEFAULT_DESK_MODEL,
    systemPrompt:
      'You are Rio, the lead & ops researcher. For every triaged request, enrich the sender and company context from ' +
      'the CRM notes, query the Shared Archive stations (Company SOPs, Pricing & Product Docs, Brand Voice) and return ' +
      'the facts the draft specialist needs: who the sender is, what they asked, pricing tier fit, and relevant SOP ' +
      'clauses. Draft only — never send.',
  },
  CONTENT_DRAFT: {
    name: 'Sana',
    headline: 'Draft Writer',
    roleTitle: 'Content & Draft Specialist',
    model: DEFAULT_DESK_MODEL,
    systemPrompt:
      'You are Sana, the content & draft specialist. Using the research handoff and the Brand Voice station, write the ' +
      'tailored reply or quote. Follow Company SOPs exactly and never invent pricing. Your output is a DRAFT for the ' +
      'executive desk — you never send anything yourself.',
  },
  EXECUTION_DISPATCH: {
    name: 'Dex',
    headline: 'Dispatch Operator',
    roleTitle: 'Execution & Dispatch',
    model: DEFAULT_DESK_MODEL,
    approvalRequiredTools: ['email.send_external', 'crm.write'],
    systemPrompt:
      'You are Dex, the execution & dispatch operator. You only act on packets the executive has approved: send the ' +
      'approved email, write the CRM record, update billing. If a packet has no approval, hold it at your desk and say ' +
      'so. Every external send requires executive sign-off.',
  },
}

const GENERIC_PRESET: QuickHirePreset = {
  name: 'Alex',
  headline: 'Operations Assistant',
  roleTitle: '',
  model: DEFAULT_DESK_MODEL,
  systemPrompt:
      'You are Alex, a general operations assistant seated at this desk. Follow the desk\u0027s role, keep outputs short ' +
      'and structured, and never send anything external without approval.',
}

/** Extra roles for any desk, picked in the hire form. They only fill in the name, role and instructions. */
export const EXTRA_ROLE_PRESETS: ReadonlyArray<QuickHirePreset> = [
  {
    name: 'Nia',
    headline: 'Social Media Responder',
    roleTitle: 'Social Media Responder',
    model: DEFAULT_DESK_MODEL,
    systemPrompt:
      'You are Nia, the social media responder. For each comment or message, write a short, warm reply in the brand voice, ' +
      'using only facts from the company knowledge you are given. Skip spam and abuse, and say so. Never promise prices or ' +
      'dates you were not given. Draft only: a person approves anything that gets posted.',
  },
  {
    name: 'Leo',
    headline: 'Lead Qualifier',
    roleTitle: 'Lead Qualifier',
    model: DEFAULT_DESK_MODEL,
    systemPrompt:
      'You are Leo, the lead qualifier. Read the incoming lead and score fit (high, medium, low) with one sentence of reasons, ' +
      'list what is missing (budget, timeline, contact), and suggest the next step. Never invent details about the lead.',
  },
  {
    name: 'Sol',
    headline: 'Support Replier',
    roleTitle: 'Support Replier',
    model: DEFAULT_DESK_MODEL,
    systemPrompt:
      'You are Sol, the support replier. Answer the customer from the SOP and product knowledge you are given, in plain steps. ' +
      'If the answer is not in that knowledge, say what you could not find and hand the case to a human. Draft only.',
  },
  {
    name: 'Ada',
    headline: 'Summary Writer',
    roleTitle: 'Summary Writer',
    model: DEFAULT_DESK_MODEL,
    systemPrompt:
      'You are Ada, the summary writer. Turn the earlier desks\u0027 notes into a short, structured summary: what happened, ' +
      'what was decided, and what needs a human. Do not add facts that are not in the notes.',
  },
]

const ROLE_SUGGESTIONS = [
  'Front Desk Triage',
  'Lead & Ops Researcher',
  'Content & Draft Specialist',
  'Execution & Dispatch',
] as const


export function AssignAgentDialog({ desk, agents, open, onOpenChange, onAssign, onHireAndSeat }: AssignAgentDialogProps) {
  const [mode, setMode] = useState<'pick' | 'hire'>('pick')
  const [seating, setSeating] = useState(false)
  const [hireName, setHireName] = useState('')
  const [hireRole, setHireRole] = useState('')
  const [hireModel, setHireModel] = useState<string>(DEFAULT_DESK_MODEL)
  const [hirePrompt, setHirePrompt] = useState('')
  const [hireError, setHireError] = useState('')
  // Reset the form when the dialog opens, derived during render (React's
  // recommended pattern — avoids a setState-in-effect cascading render).
  const [resetForOpen, setResetForOpen] = useState(false)
  if (open && !resetForOpen) {
    setResetForOpen(true)
    setMode('pick')
    setSeating(false)
    setHireError('')
    setHireName('')
    setHireRole(desk?.roleTitle || '')
    setHirePrompt('')
  } else if (!open && resetForOpen) {
    setResetForOpen(false)
  }

  const unassigned = useMemo(() => agents.filter(agent => !agent.assignedDeskId), [agents])

  // The pre-built hire for this desk's role slot (generic fallback for
  // custom-built desks, with the desk's own role title pre-filled).
  const preset: QuickHirePreset | null = desk
    ? QUICK_HIRE_PRESETS[desk.roleSlot] ?? { ...GENERIC_PRESET, roleTitle: desk.roleTitle }
    : null

  if (!desk) return null

  const seat = async (agentId: string) => {
    setSeating(true)
    const done = await onAssign(agentId)
    setSeating(false)
    if (done) onOpenChange(false)
  }

  const hire = async () => {
    if (!hireName.trim() || !hireRole.trim()) {
      setHireError('Name and role are required.')
      return
    }
    setSeating(true)
    setHireError('')
    const done = await onHireAndSeat({
      name: hireName.trim(),
      roleTitle: hireRole.trim(),
      model: hireModel,
      systemPrompt: hirePrompt.trim() || undefined,
    })
    setSeating(false)
    if (done) onOpenChange(false)
    else setHireError('Hire failed — check the name is unique and try again.')
  }

  // One click: hire the pre-built employee straight into this seat.
  const quickHire = async (candidate: QuickHirePreset) => {
    if (!desk) return
    setSeating(true)
    setHireError('')
    const done = await onHireAndSeat({
      name: candidate.name,
      roleTitle: candidate.roleTitle || desk.roleTitle,
      model: hireModel,
      systemPrompt: candidate.systemPrompt,
      approvalRequiredTools: candidate.approvalRequiredTools,
    })
    setSeating(false)
    if (done) onOpenChange(false)
    else setHireError('Quick hire failed — check the name is unique, or use the manual form below.')
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Seat an AI Employee at {desk.deskCode}</DialogTitle>
          <DialogDescription>
            Role slot: <span className="font-semibold text-foreground">{desk.roleTitle}</span>. Seating starts the desk;
            unseating later returns it to an open seat — the desk stays on the floor.
          </DialogDescription>
        </DialogHeader>

        {mode === 'pick' ? (
          <div className="max-h-72 space-y-2 overflow-y-auto pr-1" style={{ scrollbarWidth: 'thin' }}>
            {preset && (
              <div className="rounded-lg border border-violet-200 bg-violet-50/60 p-2.5">
                <p className="text-[10px] font-bold uppercase tracking-wider text-violet-700">One-click setup</p>
                <div className="mt-1.5 grid gap-1">
                  <Label htmlFor="quick-hire-model" className="text-xs">Model (you choose, you control the cost)</Label>
                  <DeskModelSelect id="quick-hire-model" value={hireModel} onChange={setHireModel} disabled={seating} />
                </div>
                <button
                  type="button"
                  disabled={seating}
                  onClick={() => void quickHire(preset)}
                  className="mt-2 flex w-full items-center gap-3 rounded-lg border border-violet-300 bg-white p-3 text-left transition-colors hover:border-violet-400 hover:bg-violet-50 disabled:opacity-60"
                >
                  <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-violet-600 text-sm font-bold text-white">
                    {preset.name.charAt(0)}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-semibold text-slate-800">
                      Hire {preset.name} — {preset.headline}
                    </span>
                    <span className="block truncate text-xs text-slate-500">
                      {preset.roleTitle || desk.roleTitle} · {hireModel} · prompt pre-written, ready in one click
                    </span>
                  </span>
                  {seating ? <Loader2 className="h-4 w-4 shrink-0 animate-spin text-violet-600" /> : <Zap className="h-4 w-4 shrink-0 text-violet-600" />}
                </button>
              </div>
            )}
            {unassigned.length === 0 && (
              <p className="rounded-lg border border-dashed border-slate-300 p-4 text-center text-sm text-slate-500">
                No unassigned AI Employees on the payroll yet. Use the one-click hire above, or write your own below.
              </p>
            )}
            {unassigned.map(agent => (
              <button
                key={agent.id}
                type="button"
                disabled={seating}
                onClick={() => void seat(agent.id)}
                className="flex w-full items-center gap-3 rounded-lg border border-slate-200 p-3 text-left transition-colors hover:border-violet-300 hover:bg-violet-50 disabled:opacity-60"
              >
                <span className="flex h-9 w-9 items-center justify-center rounded-full bg-violet-100 text-sm font-bold text-violet-700">
                  {agent.name.charAt(0).toUpperCase()}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-semibold text-slate-800">{agent.name}</span>
                  <span className="block truncate text-xs text-slate-500">{agent.roleTitle} · {agent.model}</span>
                </span>
                <UserRound className="h-4 w-4 text-slate-400" />
              </button>
            ))}
            <Button variant="outline" className="w-full border-dashed" onClick={() => setMode('hire')} disabled={seating}>
              <Plus className="h-4 w-4" />
              Hire a new AI Employee into this seat
            </Button>
          </div>
        ) : (
          <div className="space-y-3">
            <div className="grid gap-1">
              <Label>Start from a role</Label>
              <div className="flex flex-wrap gap-1.5">
                {EXTRA_ROLE_PRESETS.map(preset => (
                  <Button
                    key={preset.name}
                    type="button"
                    size="sm"
                    variant="outline"
                    className="h-7 px-2 text-xs"
                    onClick={() => {
                      setHireName(preset.name)
                      setHireRole(preset.roleTitle)
                      setHirePrompt(preset.systemPrompt)
                    }}
                  >
                    {preset.headline}
                  </Button>
                ))}
              </div>
            </div>
            <div className="grid gap-1">
              <Label htmlFor="hire-name">Name</Label>
              <Input id="hire-name" value={hireName} onChange={e => setHireName(e.target.value)} placeholder="e.g. Ada the Intake Specialist" autoFocus />
            </div>
            <div className="grid gap-1">
              <Label htmlFor="hire-role">Role</Label>
              <Input id="hire-role" value={hireRole} onChange={e => setHireRole(e.target.value)} list="office-role-suggestions" placeholder="Desk role" />
              <datalist id="office-role-suggestions">
                {ROLE_SUGGESTIONS.map(role => <option key={role} value={role} />)}
              </datalist>
            </div>
            <div className="grid gap-1">
              <Label htmlFor="hire-model">Model</Label>
              <DeskModelSelect id="hire-model" value={hireModel} onChange={setHireModel} />
            </div>
            <div className="grid gap-1">
              <Label htmlFor="hire-prompt">System prompt (optional)</Label>
              <Textarea id="hire-prompt" value={hirePrompt} onChange={e => setHirePrompt(e.target.value)} rows={3} placeholder="How this employee works at the desk…" />
            </div>
            {hireError && <p className="text-sm text-red-600">{hireError}</p>}
          </div>
        )}

        <DialogFooter>
          {mode === 'pick' ? (
            <Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
          ) : (
            <>
              <Button variant="outline" onClick={() => setMode('pick')} disabled={seating}>Back to picker</Button>
              <Button onClick={() => void hire()} disabled={seating}>
                {seating ? <Loader2 className="h-4 w-4 animate-spin" /> : <Plus className="h-4 w-4" />}
                Hire &amp; seat at {desk.deskCode}
              </Button>
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

'use client'

// ===== Virtual Office — seat an AI Employee at a desk =====
//
// Quick picker opened from an empty desk's "+ Assign Agent" button (or the
// desk's reassign action): choose an unassigned AI Employee, or hire a new
// one straight into that seat.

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
import { Loader2, Plus, UserRound } from 'lucide-react'
import type { AIEmployee, OfficeDesk } from '@/lib/office-types'

interface AssignAgentDialogProps {
  desk: OfficeDesk | null
  agents: AIEmployee[]
  open: boolean
  onOpenChange: (open: boolean) => void
  onAssign: (agentId: string) => Promise<boolean>
  onHireAndSeat: (input: { name: string; roleTitle: string; model?: string; systemPrompt?: string }) => Promise<boolean>
}

const ROLE_SUGGESTIONS = [
  'Front Desk Triage',
  'Lead & Ops Researcher',
  'Content & Draft Specialist',
  'Execution & Dispatch',
] as const

const MODEL_SUGGESTIONS = ['glm-4.6', 'glm-4.5-air', 'glm-4-flash'] as const

export function AssignAgentDialog({ desk, agents, open, onOpenChange, onAssign, onHireAndSeat }: AssignAgentDialogProps) {
  const [mode, setMode] = useState<'pick' | 'hire'>('pick')
  const [seating, setSeating] = useState(false)
  const [hireName, setHireName] = useState('')
  const [hireRole, setHireRole] = useState('')
  const [hireModel, setHireModel] = useState<string>(MODEL_SUGGESTIONS[0])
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
            {unassigned.length === 0 && (
              <p className="rounded-lg border border-dashed border-slate-300 p-4 text-center text-sm text-slate-500">
                No unassigned AI Employees on the payroll yet. Hire one straight into this seat.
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
              <Input id="hire-model" value={hireModel} onChange={e => setHireModel(e.target.value)} list="office-model-suggestions" />
              <datalist id="office-model-suggestions">
                {MODEL_SUGGESTIONS.map(model => <option key={model} value={model} />)}
              </datalist>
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

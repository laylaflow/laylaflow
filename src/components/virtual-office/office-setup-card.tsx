'use client'

import { useCallback, useEffect, useState } from 'react'
import { toast } from 'sonner'
import { api } from '@/lib/api-client'

interface Pack { key: string; name: string; description: string }

interface Props {
  canManage: boolean
  workflowCount: number
  deskCount: number
  onOpenStudio: () => void
  onOpenEmployees: () => void
}

/** First-run "furnish your office" checklist. Hides itself once every step is done. */
export function OfficeSetupCard({ canManage, workflowCount, deskCount, onOpenStudio, onOpenEmployees }: Props) {
  const [roleCount, setRoleCount] = useState<number | null>(null)
  const [packs, setPacks] = useState<Pack[]>([])
  const [installing, setInstalling] = useState<string | null>(null)
  const [dismissed, setDismissed] = useState(false)

  const load = useCallback(async () => {
    const [roles, packList] = await Promise.all([
      api.get<unknown[]>('/api/v1/office-agent-roles'),
      api.get<{ packs: Pack[] }>('/api/v1/virtual-office/packs'),
    ])
    if (roles.success && Array.isArray(roles.data)) setRoleCount(roles.data.length)
    if (packList.success && packList.data) setPacks(packList.data.packs)
  }, [])

  useEffect(() => {
    try { if (window.localStorage.getItem('office-setup-dismissed') === '1') setDismissed(true) } catch { /* storage unavailable */ }
    void load().catch(() => {})
  }, [load])

  const install = async (key: string) => {
    if (installing) return
    setInstalling(key)
    const result = await api.post<{ installed: string[] }>(`/api/v1/virtual-office/packs/${encodeURIComponent(key)}/install`, {})
    setInstalling(null)
    if (result.success && result.data) {
      toast.success(`Hired ${result.data.installed.length} AI employee${result.data.installed.length === 1 ? '' : 's'}`)
      void load()
    } else {
      toast.error(!result.success ? result.error : 'Could not install the starter team')
    }
  }

  if (!canManage || dismissed || roleCount === null) return null
  const steps = [
    { key: 'team', done: roleCount > 0, label: 'Hire your first AI employees', hint: 'Pick a starter team below, or hire one yourself.' },
    { key: 'flow', done: workflowCount > 0, label: 'Build a workflow', hint: 'Give your office its first job: a trigger, a few steps, an approval.' },
    { key: 'people', done: deskCount > 1, label: 'Invite a teammate', hint: 'Each member gets their own desk on the floor.' },
  ]
  if (steps.every(step => step.done)) return null
  const dismiss = () => {
    setDismissed(true)
    try { window.localStorage.setItem('office-setup-dismissed', '1') } catch { /* storage unavailable */ }
  }

  return (
    <section data-testid="office-setup-card" aria-label="Furnish your office" className="mb-4 rounded-xl border border-violet-300/20 bg-violet-300/5 px-4 py-3">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h2 className="text-sm font-semibold text-slate-100">Furnish your office</h2>
          <p className="text-[10px] text-slate-400">{steps.filter(step => step.done).length} of {steps.length} done</p>
        </div>
        <button type="button" onClick={dismiss} className="text-[10px] text-slate-400 hover:text-slate-200">Hide</button>
      </div>
      <ol className="mt-2 space-y-1.5">
        {steps.map(step => (
          <li key={step.key} className="flex items-start gap-2 text-[11px]">
            <span aria-hidden className={step.done ? 'text-emerald-300' : 'text-slate-500'}>{step.done ? '✓' : '○'}</span>
            <span className={step.done ? 'text-slate-500 line-through' : 'text-slate-200'}>
              {step.label}
              {!step.done && <span className="block text-[10px] text-slate-500 no-underline">{step.hint}</span>}
            </span>
          </li>
        ))}
      </ol>
      {roleCount === 0 && packs.length > 0 && (
        <div className="mt-3 grid gap-2 sm:grid-cols-3">
          {packs.map(pack => (
            <div key={pack.key} className="rounded-lg border border-white/10 bg-black/20 p-3">
              <p className="text-[11px] font-semibold text-slate-100">{pack.name}</p>
              <p className="mt-1 text-[10px] text-slate-400">{pack.description}</p>
              <button type="button" disabled={installing !== null} onClick={() => void install(pack.key)} className="mt-2 rounded-md bg-violet-500 px-2.5 py-1 text-[10px] font-semibold text-white disabled:opacity-50">
                {installing === pack.key ? 'Hiring…' : 'Hire this team'}
              </button>
            </div>
          ))}
        </div>
      )}
      <div className="mt-3 flex flex-wrap gap-3 text-[10px] font-semibold text-violet-300">
        {roleCount > 0 && <button type="button" onClick={onOpenEmployees}>Manage AI employees →</button>}
        {workflowCount === 0 && <button type="button" onClick={onOpenStudio}>Open the workflow studio →</button>}
      </div>
    </section>
  )
}

'use client'

// An employee's monthly spending limit and the cheaper fallback model it switches to at the limit.

import { useEffect, useState } from 'react'
import { Loader2 } from 'lucide-react'
import { api } from '@/lib/api-client'
import { describeApiFailure } from '@/lib/api-failure'
import { Button } from '@/components/ui/button'
import { DeskModelSelect } from './desk-model-select'

interface LimitsView {
  monthlyBudgetUsd: number | null
  fallbackModel: string | null
  spentUsd: number
  calls: number
  fallbackAllowancePercent: number
}

export function AgentLimitsEditor({ agentId }: { agentId: string }) {
  const [view, setView] = useState<LimitsView | null>(null)
  const [budget, setBudget] = useState('')
  const [fallback, setFallback] = useState('')
  const [saving, setSaving] = useState(false)
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')

  function load(next: LimitsView) {
    setView(next)
    setBudget(next.monthlyBudgetUsd === null ? '' : String(next.monthlyBudgetUsd))
    setFallback(next.fallbackModel ?? '')
  }

  useEffect(() => {
    let live = true
    setView(null)
    setError('')
    setMessage('')
    api.get<LimitsView>(`/api/v1/virtual-office/agents/${agentId}/limits`)
      .then(response => { if (live && response.success !== false && response.data) load(response.data) })
      .catch(failure => { if (live) setError(describeApiFailure(failure, 'The spending limit could not be loaded.').message) })
    return () => { live = false }
  }, [agentId])

  async function save() {
    const trimmed = budget.trim()
    const amount = trimmed === '' ? null : Number(trimmed)
    if (amount !== null && (!Number.isFinite(amount) || amount < 0)) { setError('Enter the monthly limit in dollars, for example 5, or leave it empty for no limit.'); return }
    setSaving(true)
    setError('')
    setMessage('')
    try {
      const response = await api.put<LimitsView>(`/api/v1/virtual-office/agents/${agentId}/limits`, { monthlyBudgetUsd: amount, fallbackModel: fallback === '' ? null : fallback })
      if (response.success !== false && response.data) { load(response.data); setMessage('Saved.') }
    } catch (failure) {
      setError(describeApiFailure(failure, 'The spending limit could not be saved.').message)
    } finally {
      setSaving(false)
    }
  }

  const dirty = view !== null && (budget.trim() !== (view.monthlyBudgetUsd === null ? '' : String(view.monthlyBudgetUsd)) || fallback !== (view.fallbackModel ?? ''))

  return (
    <div data-testid="agent-limits-editor">
      <p className="text-[10px] font-semibold tracking-wider text-slate-500">MONTHLY SPENDING LIMIT</p>
      <div className="mt-1 grid gap-2">
        <div className="flex items-center gap-2">
          <span className="text-sm text-slate-500">$</span>
          <input
            inputMode="decimal"
            value={budget}
            onChange={event => setBudget(event.target.value)}
            placeholder="No limit"
            disabled={saving || view === null}
            data-testid="agent-limit-budget"
            className="h-9 w-28 rounded-md border border-input bg-background px-2 text-sm"
          />
          <span className="text-xs text-slate-500">per month</span>
        </div>
        <div className="grid gap-1">
          <label className="text-xs text-slate-600">When the limit is reached, switch to this cheaper model</label>
          <DeskModelSelect value={fallback} onChange={setFallback} disabled={saving || view === null} emptyLabel="No fallback (stop at the limit)" />
        </div>
        {view && (
          <p className="text-xs text-slate-500" data-testid="agent-spend-line">
            Spent this month: ${view.spentUsd.toFixed(2)}{view.monthlyBudgetUsd !== null ? ` of $${view.monthlyBudgetUsd.toFixed(2)}` : ''} ({view.calls} {view.calls === 1 ? 'call' : 'calls'}).
            {view.monthlyBudgetUsd !== null && fallback !== '' && ` At the limit it uses the fallback model for up to ${view.fallbackAllowancePercent}% more, then stops until next month.`}
            {view.monthlyBudgetUsd !== null && fallback === '' && ' With no fallback it stops at the limit until next month.'}
          </p>
        )}
        <div className="flex items-center gap-2">
          <Button type="button" size="sm" className="h-8" disabled={saving || !dirty} onClick={() => void save()} data-testid="agent-limit-save">
            {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : 'Save limit'}
          </Button>
          {message && <span className="text-xs text-emerald-700">{message}</span>}
        </div>
        {error && <p className="text-xs text-red-600">{error}</p>}
      </div>
    </div>
  )
}

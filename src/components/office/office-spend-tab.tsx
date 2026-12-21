'use client'

// Office Spend: what each AI Employee, and the desk it sits at, has cost this month against its limit.

import { useEffect, useState } from 'react'
import { Loader2 } from 'lucide-react'
import { api } from '@/lib/api-client'
import { describeApiFailure } from '@/lib/api-failure'
import { Badge } from '@/components/ui/badge'
import { Card, CardContent } from '@/components/ui/card'
import { cn } from '@/lib/utils'
import type { SpendReport, SpendState } from '@/services/virtual-office/office-spend-rules'

const STATE_STYLE: Record<SpendState, { label: string; badge: string; bar: string }> = {
  no_limit: { label: 'No limit', badge: 'bg-slate-100 text-slate-600', bar: 'bg-slate-400' },
  ok: { label: 'Within limit', badge: 'bg-emerald-100 text-emerald-700', bar: 'bg-emerald-500' },
  near: { label: 'Near limit', badge: 'bg-amber-100 text-amber-800', bar: 'bg-amber-500' },
  over: { label: 'Over limit', badge: 'bg-red-100 text-red-700', bar: 'bg-red-500' },
}

const usd = (value: number) => `$${value.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 4 })}`
const monthLabel = (monthStart: string) => new Date(`${monthStart}T00:00:00Z`).toLocaleDateString(undefined, { month: 'short', timeZone: 'UTC' })

export function SpendTab() {
  const [report, setReport] = useState<SpendReport | null>(null)
  const [error, setError] = useState('')

  useEffect(() => {
    let live = true
    api.get<SpendReport>('/api/v1/virtual-office/spend')
      .then(response => { if (live && response.success !== false && response.data) setReport(response.data) })
      .catch(failure => { if (live) setError(describeApiFailure(failure, 'Office spend could not be loaded.').message) })
    return () => { live = false }
  }, [])

  if (error) return <p className="rounded-lg border border-red-200 bg-red-50 p-4 text-sm text-red-700" data-testid="office-spend-error">{error}</p>
  if (!report) return <div className="flex items-center gap-2 p-6 text-sm text-slate-500" data-testid="office-spend-loading"><Loader2 className="h-4 w-4 animate-spin" />Loading spend</div>

  const peak = Math.max(0.0001, ...report.agents.flatMap(agent => agent.history.map(month => month.spentUsd)))
  return (
    <div className="space-y-4" data-testid="office-spend">
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        {[
          { label: 'Spent this month', value: usd(report.totals.spentUsd) },
          { label: 'AI calls this month', value: String(report.totals.calls) },
          { label: 'Monthly limits set', value: usd(report.totals.budgetedUsd) },
          { label: 'Near or over limit', value: String(report.totals.employeesNearLimit + report.totals.employeesOverLimit) },
        ].map(item => (
          <Card key={item.label} className="border-slate-200"><CardContent className="p-3">
            <p className="text-[11px] uppercase tracking-wide text-slate-400">{item.label}</p>
            <p className="mt-1 text-lg font-semibold text-slate-800">{item.value}</p>
          </CardContent></Card>
        ))}
      </div>

      {report.agents.length === 0 ? (
        <p className="rounded-lg border border-dashed border-slate-300 p-6 text-center text-sm text-slate-500" data-testid="office-spend-empty">
          No AI Employees yet. Seat an employee at a desk and its spend will show here.
        </p>
      ) : report.agents.map(agent => {
        const style = STATE_STYLE[agent.state]
        const width = agent.percentUsed === null ? 0 : Math.min(100, agent.percentUsed)
        return (
          <Card key={agent.agentId} className="border-slate-200" data-testid={`office-spend-agent-${agent.agentId}`}>
            <CardContent className="space-y-3 p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="min-w-0">
                  <p className="truncate text-sm font-semibold text-slate-800">{agent.name} <span className="font-normal text-slate-500">· {agent.role}</span></p>
                  <p className="text-[11px] text-slate-400">
                    {agent.deskCode ? agent.deskCode : agent.status === 'ACTIVE' ? 'Not seated at a desk' : 'Left the office'} · {agent.model}
                  </p>
                </div>
                <Badge className={cn('border-0', style.badge)}>{style.label}</Badge>
              </div>
              <div>
                <div className="flex justify-between text-xs text-slate-600">
                  <span>{usd(agent.spentUsd)} spent · {agent.calls} calls</span>
                  <span>{agent.budgetUsd === null ? 'No monthly limit' : `${usd(agent.budgetUsd)} limit${agent.percentUsed === null ? '' : ` · ${agent.percentUsed}%`}`}</span>
                </div>
                <div className="mt-1 h-2 overflow-hidden rounded-full bg-slate-100" role="progressbar" aria-valuenow={Math.round(width)} aria-valuemin={0} aria-valuemax={100} aria-label={`${agent.name} share of monthly limit used`}>
                  <div className={cn('h-full rounded-full', style.bar)} style={{ width: `${width}%` }} />
                </div>
              </div>
              <div className="flex items-end gap-1.5" aria-label={`${agent.name} spend over the last months`}>
                {agent.history.map(month => (
                  <div key={month.monthStart} className="flex flex-1 flex-col items-center gap-1" title={`${monthLabel(month.monthStart)}: ${usd(month.spentUsd)}, ${month.calls} calls`}>
                    <div className="flex h-10 w-full items-end"><div className="w-full rounded-sm bg-violet-300" style={{ height: `${Math.max(month.spentUsd > 0 ? 6 : 0, (month.spentUsd / peak) * 100)}%` }} /></div>
                    <span className="text-[10px] text-slate-400">{monthLabel(month.monthStart)}</span>
                  </div>
                ))}
              </div>
            </CardContent>
          </Card>
        )
      })}
      <p className="text-[11px] text-slate-400">Spend is counted per AI Employee per calendar month (UTC) from calls the AI provider priced. Limits are set in the desk settings.</p>
    </div>
  )
}

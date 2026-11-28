'use client'

/**
 * Run evaluation card — "AI you can approve" (Play 3).
 *
 * Strictly additive: a card on the execution detail page that renders the
 * GET /api/v1/executions/[id]/eval report. The card decides nothing about
 * risk or cost itself — every check, tier and number comes from the eval
 * service through the route, which reads the canonical classifier, the
 * guardrail facts the executors wrote, and the ai_budget_reservations
 * ledger. Checks the run's evidence cannot support are shown as skipped,
 * never silently passed.
 */

import { useCallback, useEffect, useState } from 'react'
import { CheckCircle2, XCircle, MinusCircle, ShieldCheck, Loader2, RefreshCw } from 'lucide-react'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { api } from '@/lib/api-client'
import { cn } from '@/lib/utils'

interface RunEvalReport {
  execution: {
    id: string
    workflowId: string
    status: string
    triggeredBy: string
    workflowVersion: number | null
    durationMs: number | null
    startedAt: string | null
    finishedAt: string | null
  }
  definitionSource: 'execution_snapshot' | 'current_definition' | 'unavailable'
  nodes: Array<{
    nodeExecutionId: string
    nodeId: string
    nodeType: string
    label: string
    status: string
    durationMs: number | null
    retryCount: number
    maxRetries: number
    errorMessage: string | null
    errorCode: string | null
    sideEffect: { effect: string; riskTier: string; requiresApproval: boolean; financial: boolean; destructive: boolean; summary: string } | null
    sideEffectApproximate: boolean
    approvalGuarded: boolean | null
    ai: { provider: string | null; model: string | null; reservedTokens: number; actualTokens: number | null; estimatedCostMicrousd: number | null; costStatus: string } | null
    guardrail: { schemaEnforced: boolean; selfHealAttempts: number; selfHealed: boolean } | null
  }>
  aiCost: {
    runsTotal: number
    runsPriced: number
    runsUnpricedModel: number
    runsUsageIncomplete: number
    runsUnfinalized: number
    reservedTokensTotal: number
    actualTokensTotal: number | null
    pricedCostMicrousd: number
    unpricedModels: string[]
  }
  checks: Array<{ id: string; label: string; pass: boolean | null; detail: string }>
  summary: {
    checksPassed: number
    checksFailed: number
    checksSkipped: number
    highestRiskTier: string
    pricedAiCostMicrousd: number
    verdict: 'clean' | 'attention' | 'failed'
  }
}

const VERDICT_STYLES: Record<RunEvalReport['summary']['verdict'], { badge: string; label: string }> = {
  clean: { badge: 'border-emerald-200 bg-emerald-50 text-emerald-800', label: 'Clean run' },
  attention: { badge: 'border-amber-200 bg-amber-50 text-amber-800', label: 'Needs attention' },
  failed: { badge: 'border-rose-200 bg-rose-50 text-rose-800', label: 'Failed run' },
}

const RISK_BADGE: Record<string, string> = {
  none: 'border-slate-200 bg-slate-50 text-slate-600',
  low: 'border-sky-200 bg-sky-50 text-sky-700',
  medium: 'border-amber-200 bg-amber-50 text-amber-700',
  high: 'border-orange-200 bg-orange-50 text-orange-700',
  critical: 'border-rose-200 bg-rose-50 text-rose-700',
}

function formatMicrousd(microusd: number): string {
  return `$${(microusd / 1_000_000).toFixed(microusd >= 1_000_000 ? 2 : 4)}`
}

function formatTokens(tokens: number): string {
  return tokens >= 1000 ? `${(tokens / 1000).toFixed(1)}k` : String(tokens)
}

export function RunEvalCard({ executionId }: { executionId: string }) {
  const [report, setReport] = useState<RunEvalReport | null>(null)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)

  const load = useCallback(async () => {
    setLoading(true)
    setError('')
    try {
      const response = await api.get<RunEvalReport>(`/api/v1/executions/${encodeURIComponent(executionId)}/eval`)
      if (!response.success) throw new Error(response.error || 'Could not load the run evaluation')
      setReport(response.data || null)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load the run evaluation')
    } finally {
      setLoading(false)
    }
  }, [executionId])

  useEffect(() => {
    setReport(null)
    setError('')
    void load()
  }, [load])

  const summary = report?.summary
  const verdictStyle = summary ? VERDICT_STYLES[summary.verdict] : null

  return (
    <Card className="mb-6 border-teal-200 bg-teal-50/40" data-testid="run-eval-card">
      <CardHeader className="pb-2">
        <CardTitle className="flex items-center justify-between text-base text-teal-950">
          <span className="flex items-center gap-2">
            <ShieldCheck className="h-4 w-4" /> Run evaluation
          </span>
          <Button variant="ghost" size="sm" onClick={() => { void load() }} disabled={loading} aria-label="Reload run evaluation">
            {loading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />}
          </Button>
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-4 text-sm">
        {error && <p role="alert" className="text-rose-700">{error}</p>}
        {loading && !report && (
          <p className="flex items-center gap-2 text-xs text-slate-500"><Loader2 className="h-3.5 w-3.5 animate-spin" /> Evaluating the run…</p>
        )}
        {report && summary && verdictStyle && (
          <>
            <div className="flex flex-wrap items-center gap-2">
              <Badge variant="outline" className={cn('text-xs', verdictStyle.badge)}>{verdictStyle.label}</Badge>
              <Badge variant="outline" className={cn('text-xs', RISK_BADGE[summary.highestRiskTier] || RISK_BADGE.none)}>
                Highest risk touched: {summary.highestRiskTier}
              </Badge>
              {summary.pricedAiCostMicrousd > 0 && (
                <Badge variant="outline" className="border-slate-200 bg-white text-xs text-slate-700">
                  AI cost (priced): {formatMicrousd(summary.pricedAiCostMicrousd)}
                </Badge>
              )}
              <span className="text-xs text-slate-500">
                {summary.checksPassed} passed{summary.checksFailed ? `, ${summary.checksFailed} failed` : ''}{summary.checksSkipped ? `, ${summary.checksSkipped} skipped` : ''}
                {' · '}
                {report.definitionSource === 'execution_snapshot' ? 'judged against the executed snapshot' : report.definitionSource === 'current_definition' ? 'snapshot missing — judged against the current definition' : 'definition unavailable — outcome and cost only'}
              </span>
            </div>

            <ul className="space-y-1.5">
              {report.checks.map(check => (
                <li key={check.id} className="flex items-start gap-2 rounded-lg border border-teal-100 bg-white px-3 py-2">
                  {check.pass === true && <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600" />}
                  {check.pass === false && <XCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-600" />}
                  {check.pass === null && <MinusCircle className="mt-0.5 h-4 w-4 shrink-0 text-slate-400" />}
                  <div className="min-w-0">
                    <p className={cn('font-medium', check.pass === false ? 'text-rose-900' : check.pass === null ? 'text-slate-500' : 'text-slate-900')}>{check.label}</p>
                    <p className="text-xs text-slate-600">{check.detail}</p>
                  </div>
                </li>
              ))}
            </ul>

            {report.aiCost.runsTotal > 0 && (
              <div className="rounded-lg border border-teal-100 bg-white px-3 py-2 text-xs text-slate-700">
                <p className="font-semibold text-slate-900">AI cost attribution for this run</p>
                <p>
                  {report.aiCost.runsTotal} reservation(s): {report.aiCost.runsPriced} priced · {report.aiCost.runsUnpricedModel} unknown-model · {report.aiCost.runsUsageIncomplete} incomplete usage{report.aiCost.runsUnfinalized ? ` · ${report.aiCost.runsUnfinalized} unfinalized` : ''}
                </p>
                <p>
                  Tokens: {formatTokens(report.aiCost.reservedTokensTotal)} reserved{report.aiCost.actualTokensTotal !== null ? ` · ${formatTokens(report.aiCost.actualTokensTotal)} actual` : ' · actual unknown'}
                  {report.aiCost.pricedCostMicrousd > 0 ? ` · priced spend ${formatMicrousd(report.aiCost.pricedCostMicrousd)}` : ''}
                </p>
                {report.aiCost.unpricedModels.length > 0 && (
                  <p className="text-amber-700">Unpriced models stay NULL, never guessed: {report.aiCost.unpricedModels.join(', ')}</p>
                )}
              </div>
            )}

            {report.nodes.some(node => node.sideEffect) && (
              <div className="overflow-x-auto rounded-lg border border-teal-100 bg-white">
                <table className="w-full text-xs">
                  <thead>
                    <tr className="border-b border-teal-100 text-left text-slate-500">
                      <th className="px-3 py-2 font-medium">Node</th>
                      <th className="px-3 py-2 font-medium">Side effect</th>
                      <th className="px-3 py-2 font-medium">Risk</th>
                      <th className="px-3 py-2 font-medium">AI cost</th>
                      <th className="px-3 py-2 font-medium">Status</th>
                    </tr>
                  </thead>
                  <tbody>
                    {report.nodes.map(node => (
                      <tr key={node.nodeExecutionId} className="border-b border-slate-50 last:border-0">
                        <td className="max-w-48 truncate px-3 py-2 font-medium text-slate-800" title={node.nodeId}>{node.label}</td>
                        <td className="max-w-64 px-3 py-2 text-slate-600" title={node.sideEffect?.summary || ''}>
                          {node.sideEffect ? node.sideEffect.effect.replace('external_', '') : '—'}{node.sideEffectApproximate ? ' (approx.)' : ''}
                          {node.approvalGuarded === false && node.sideEffect?.requiresApproval && <span className="ml-1 font-semibold text-rose-600">unapproved</span>}
                        </td>
                        <td className="px-3 py-2">
                          {node.sideEffect && <Badge variant="outline" className={cn('text-[10px]', RISK_BADGE[node.sideEffect.riskTier] || RISK_BADGE.none)}>{node.sideEffect.riskTier}</Badge>}
                        </td>
                        <td className="px-3 py-2 text-slate-600">
                          {node.ai
                            ? `${node.ai.estimatedCostMicrousd !== null && node.ai.costStatus === 'priced' ? formatMicrousd(node.ai.estimatedCostMicrousd) : node.ai.costStatus} · ${formatTokens(node.ai.reservedTokens)} tok${node.ai.model ? ` · ${node.ai.model}` : ''}`
                            : node.guardrail
                              ? `guardrail: ${node.guardrail.schemaEnforced ? 'schema enforced' : 'off'}${node.guardrail.selfHealed ? `, ${node.guardrail.selfHealAttempts} attempts` : ''}`
                              : '—'}
                        </td>
                        <td className="px-3 py-2">
                          <span className={cn('font-medium', node.status === 'success' ? 'text-emerald-700' : node.status === 'error' || node.status === 'timeout' ? 'text-rose-700' : 'text-slate-500')}>
                            {node.status}
                          </span>
                          {node.errorMessage && <span className="block max-w-48 truncate text-[10px] text-rose-600" title={node.errorMessage}>{node.errorMessage}</span>}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            <p className="text-xs text-slate-500">
              Evidence report only — it does not rerun anything and cannot grant what the publish gate demands. Risk classes come from the same canonical classifier the draft review, portfolio scan and publish gate use.
            </p>
          </>
        )}
      </CardContent>
    </Card>
  )
}

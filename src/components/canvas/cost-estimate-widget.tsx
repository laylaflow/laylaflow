'use client'

/**
 * Workflow Cost Estimate widget — floating chip on the canvas toolbar.
 *
 * Differentiator vs Zapier / Make / n8n / Workato / Tray / ActivePieces /
 * Retool: Zapier's "Tasks" pricing is famously unpredictable. None of
 * the 7 competitors show a per-run cost total on the editor before you
 * save. FlowPilot already shows per-node AI cost chips (Commit ed24d82);
 * this widget sums them into a single "$/run: $X.XXXX" total so users
 * see the worst-case cost of running the whole workflow at a glance.
 *
 * Strictly additive: a sibling overlay that reads workflowDefinition
 * from the existing app store and computes the estimate via the pure
 * function in src/lib/workflow-cost-estimate.ts. Reuses estimateAiNodeCost
 * + aiNodeCostFromData from Commit 2's src/lib/canvas-cost.ts — no
 * duplication of the catalog or the math.
 *
 * The widget is read-only; it doesn't accept clicks. Hovering reveals
 * a tooltip with the per-node breakdown so users can see which node is
 * contributing what to the total.
 */

import { useMemo } from 'react'
import { DollarSign, AlertTriangle, CircleSlash } from 'lucide-react'
import { useAppStore } from '@/lib/store'
import { computeWorkflowCostEstimate } from '@/lib/workflow-cost-estimate'
import { formatUsd } from '@/lib/canvas-cost'

export function CostEstimateWidget() {
  const workflowDefinition = useAppStore(s => s.workflowDefinition)

  // Recompute only when the workflow definition changes.
  const estimate = useMemo(
    () => computeWorkflowCostEstimate(workflowDefinition),
    [workflowDefinition],
  )

  // Hide when there are no AI nodes at all — keeps the toolbar clean.
  if (estimate.aiNodeCount === 0) return null

  const tone = estimate.hasUnpriced
    ? 'amber'
    : estimate.hasIncomplete
      ? 'slate'
      : 'emerald'
  const toneClasses = {
    amber: 'border-amber-200 bg-amber-50 text-amber-700',
    slate: 'border-slate-200 bg-slate-50 text-slate-600',
    emerald: 'border-emerald-200 bg-emerald-50 text-emerald-700',
  }[tone]

  // Tooltip: per-node breakdown, capped at 6 entries.
  const tooltipLines: string[] = []
  tooltipLines.push(`Worst-case AI cost per run, computed from the ${estimate.aiNodeCount} AI node${estimate.aiNodeCount === 1 ? '' : 's'} on this canvas.`)
  if (estimate.nodes.length > 0) {
    tooltipLines.push('')
    for (const node of estimate.nodes.slice(0, 6)) {
      const cost = node.result.maxCostUsd !== null
        ? formatUsd(node.result.maxCostUsd)
        : node.result.costStatus === 'unpriced_model' ? 'unpriced' : '—'
      tooltipLines.push(`  ${node.label} (${node.type}): ${cost}`)
    }
    if (estimate.nodes.length > 6) {
      tooltipLines.push(`  +${estimate.nodes.length - 6} more`)
    }
  }
  if (estimate.hasUnpriced) {
    tooltipLines.push('')
    tooltipLines.push('Some AI nodes use models not in the FlowPilot pricing catalog.')
  }
  const tooltip = tooltipLines.join('\n')

  return (
    <div
      data-testid="cost-estimate-widget"
      data-tone={tone}
      title={tooltip}
      className={`absolute bottom-3 left-3 z-20 hidden md:flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs shadow-sm ${toneClasses}`}
    >
      {tone === 'emerald' && <DollarSign className="h-3.5 w-3.5" />}
      {tone === 'amber' && <AlertTriangle className="h-3.5 w-3.5" />}
      {tone === 'slate' && <CircleSlash className="h-3.5 w-3.5" />}
      <span className="font-medium">
        {estimate.displayTotal}
        <span className="text-[10px] text-slate-500 font-normal ml-0.5">/run</span>
      </span>
      <span className="hidden lg:inline text-[10px] opacity-70 border-l border-current/20 pl-1.5 ml-0.5">
        {estimate.displayDetail}
      </span>
    </div>
  )
}

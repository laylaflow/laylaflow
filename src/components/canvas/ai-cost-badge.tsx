'use client'

/**
 * On-canvas badge showing the worst-case $/run cost of an AI node.
 *
 * Differentiator vs n8n / Make / Zapier / Workato / Tray / ActivePieces /
 * Retool: none of them surface AI cost on the editor surface. This badge
 * reads the node's configured model + maxTokens and renders the same
 * integer-micro-USD estimate the execution engine will record post-run, so
 * users see the cost *before* they execute.
 *
 * Visual states:
 * - priced: green pill with the worst-case USD amount (e.g. "$0.012").
 * - unpriced_model: amber pill saying "unpriced", tooltip explains the model
 *   is not in the catalog and the run will be recorded as unpriced.
 * - usage_incomplete: slate pill saying "—", tooltip explains we could not
 *   compute a number from the current configuration.
 */

import { useMemo } from 'react'
import { aiNodeCostFromData, estimateAiNodeCost } from '@/lib/canvas-cost'
import { cn } from '@/lib/utils'

export interface AiCostBadgeProps {
  /** Canvas node type, e.g. "ai_agent" / "openai_completion" / "rag_query". */
  nodeType: string
  /** The node's `data` object from the workflow definition. */
  data: Record<string, unknown> | undefined
  /** Optional className override. */
  className?: string
}

export function AiCostBadge({ nodeType, data, className }: AiCostBadgeProps) {
  const result = useMemo(() => {
    const input = aiNodeCostFromData(nodeType, data)
    if (!input) return null
    return estimateAiNodeCost(input)
  }, [nodeType, data])

  if (!result) return null

  const tooltip = (() => {
    switch (result.costStatus) {
      case 'priced':
        return `Worst-case AI cost per run, assuming maxTokens output. Actual runs may cost less. Catalog: ${result.pricingVersion}`
      case 'unpriced_model':
        return `This model is not in the LaylaFlow pricing catalog. Runs will be recorded as unpriced.`
      case 'usage_incomplete':
        return `Cannot estimate cost from the current node configuration. Set a model and maxTokens.`
    }
  })()

  return (
    <span
      title={tooltip}
      className={cn(
        'inline-flex items-center gap-0.5 rounded-full border px-1.5 py-px text-[9px] font-medium leading-tight',
        result.costStatus === 'priced' &&
          'border-emerald-200 bg-emerald-50 text-emerald-700',
        result.costStatus === 'unpriced_model' &&
          'border-amber-200 bg-amber-50 text-amber-700',
        result.costStatus === 'usage_incomplete' &&
          'border-slate-200 bg-slate-50 text-slate-500',
        className,
      )}
    >
      {result.costStatus === 'priced' && <span aria-hidden>≤</span>}
      {result.display}
    </span>
  )
}

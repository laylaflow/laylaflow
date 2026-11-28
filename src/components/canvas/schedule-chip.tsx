'use client'

/**
 * Schedule chip in the canvas top bar — "the schedule belongs in the top bar".
 *
 * Shows how the workflow runs, at a glance:
 *  - "Manual" when there is no schedule trigger;
 *  - a human summary of the cron ("Every 15 min · UTC") when there is one;
 *  - "Schedule off" when the trigger is disabled, "Invalid schedule" when the
 *    cron does not parse.
 *
 * Editing stays in the one place it lives today: clicking the chip selects the
 * schedule trigger step and opens its inline editor (the same path as
 * double-clicking the step). No second cron editor is introduced here.
 */

import { memo, useCallback } from 'react'
import { Clock } from 'lucide-react'
import { useAppStore } from '@/lib/store'
import { useInlineExpansionStore } from '@/lib/inline-expansion-store'
import { validateCron } from '@/services/cron'
import { cn } from '@/lib/utils'

/**
 * Human summary for the 5-field cron expressions LaylaFlow supports.
 * Covers the everyday shapes; anything else falls back to the raw
 * expression so the chip never invents a schedule it cannot prove.
 */
export function describeScheduleCron(expr: string): string {
  const parts = expr.trim().split(/\s+/)
  if (parts.length !== 5 || !validateCron(expr)) return expr
  const [minute, hour, , , weekday] = parts
  const everyMinute = minute === '*'
  const stepMinutes = /^\*\/(\d+)$/.exec(minute)
  if (everyMinute && hour === '*') return 'Every minute'
  if (stepMinutes && hour === '*' && stepMinutes[1] !== '1') return `Every ${stepMinutes[1]} min`
  if (minute === '0' && hour === '*') return 'Hourly'
  if (hour === '*') return `Hourly at :${minute.padStart(2, '0')}`
  const at = `${hour.padStart(2, '0')}:${minute.padStart(2, '0')}`
  if (weekday === '*') return `Daily at ${at}`
  if (weekday === '1-5') return `Weekdays at ${at}`
  if (weekday === '0,6' || weekday === '6,0') return `Weekends at ${at}`
  return expr
}

export const ScheduleChip = memo(function ScheduleChip() {
  const nodes = useAppStore(s => s.workflowDefinition.nodes)
  const selectedWorkflowId = useAppStore(s => s.selectedWorkflowId)
  const setSelectedNode = useAppStore(s => s.setSelectedNode)
  const expand = useInlineExpansionStore(s => s.expand)

  const scheduleNode = nodes.find(node => node.type === 'schedule_trigger')
  const cron = scheduleNode ? String(scheduleNode.data.cron || '') : ''
  const timezone = scheduleNode ? String(scheduleNode.data.timezone || 'UTC') : 'UTC'
  const enabled = scheduleNode ? scheduleNode.data.enabled !== false : false

  const open = useCallback(() => {
    if (!scheduleNode || !selectedWorkflowId) return
    setSelectedNode(scheduleNode.id)
    expand(scheduleNode.id)
  }, [scheduleNode, selectedWorkflowId, setSelectedNode, expand])

  // No workflow open yet: no claim to make about how it runs.
  if (!selectedWorkflowId) return null

  if (!scheduleNode) {
    return (
      <span
        data-testid="schedule-chip"
        title="Runs when started by hand or by an incoming webhook. Add a Schedule step to run it on a clock."
        className="hidden md:inline-flex h-8 items-center gap-1.5 rounded-md border border-slate-200 bg-white px-2 text-xs text-slate-500"
      >
        <Clock className="h-3.5 w-3.5" /> Manual
      </span>
    )
  }

  const invalid = cron === '' || !validateCron(cron)
  const label = !enabled
    ? 'Schedule off'
    : invalid
      ? 'Invalid schedule'
      : describeScheduleCron(cron)
  const suffix = !enabled || invalid ? '' : timezone && timezone !== 'UTC' ? ` · ${timezone}` : ''
  const accent = !enabled
    ? 'text-slate-400 border-slate-200'
    : invalid
      ? 'text-rose-600 border-rose-200'
      : 'text-slate-600 border-slate-200 hover:border-emerald-300 hover:text-emerald-700'

  return (
    <button
      type="button"
      data-testid="schedule-chip"
      onClick={open}
      title={scheduleNode ? 'Edit when this workflow runs (opens the Schedule step)' : undefined}
      className={cn('hidden md:inline-flex h-8 items-center gap-1.5 rounded-md border bg-white px-2 text-xs', accent)}
    >
      <Clock className="h-3.5 w-3.5" />
      <span className="max-w-[220px] truncate">{label}{suffix}</span>
    </button>
  )
})

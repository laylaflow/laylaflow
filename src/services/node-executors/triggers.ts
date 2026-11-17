import type { NodeExecutor } from './types'

export const webhookTriggerExecutor: NodeExecutor = {
  type: 'webhook_trigger',
  async execute({ context }) {
    return { output: { trigger: context.triggerData || {} }, durationMs: 0 }
  },
}

export const manualTriggerExecutor: NodeExecutor = {
  type: 'manual_trigger',
  async execute({ context }) {
    return { output: { trigger: context.triggerData || {}, startedManually: true }, durationMs: 0 }
  },
}

// Scheduled runs are claimed by the execution worker (claim_due_schedules RPC),
// which starts executions with triggeredBy='schedule' and triggerData
// { scheduleId, scheduledAt }. This executor simply surfaces that data
// downstream, mirroring webhook/manual trigger behavior.
export const scheduleTriggerExecutor: NodeExecutor = {
  type: 'schedule_trigger',
  async execute({ context }) {
    const triggerData = (context.triggerData && typeof context.triggerData === 'object')
      ? context.triggerData as Record<string, unknown>
      : {}
    return {
      output: {
        trigger: triggerData,
        scheduled: true,
        ...(typeof triggerData.scheduleId === 'string' ? { scheduleId: triggerData.scheduleId } : {}),
        ...(typeof triggerData.scheduledAt === 'string' ? { scheduledAt: triggerData.scheduledAt } : {}),
      },
      durationMs: 0,
    }
  },
}

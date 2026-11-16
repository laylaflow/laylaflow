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

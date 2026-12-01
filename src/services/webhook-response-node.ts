import { buildWebhookReply, storeWebhookReply } from './webhook-response'
import type { NodeExecutor } from './node-executors/types'

/** Respond to Webhook: sends this step's status, headers and body back to whoever called the webhook. */
export const respondToWebhookExecutor: NodeExecutor = {
  type: 'respond_to_webhook',
  async execute({ node, executionId, orgId }) {
    const startedAt = Date.now()
    const fail = (message: string, code: string, retryable = false) => ({ output: {}, error: { message, code, retryable }, durationMs: Date.now() - startedAt })
    const built = buildWebhookReply(node.data ?? {})
    if (!built.ok) return fail(built.message, 'RESPONSE_INVALID')
    if (!executionId || !orgId) return fail('Respond to Webhook needs a running workflow to answer.', 'EXECUTION_CONTEXT_REQUIRED')
    try {
      const stored = await storeWebhookReply(executionId, orgId, built.reply)
      return { output: { responded: stored, statusCode: built.reply.status, alreadyResponded: !stored }, durationMs: Date.now() - startedAt }
    } catch {
      return fail('The reply could not be saved. It will be tried again.', 'RESPONSE_STORE_FAILED', true)
    }
  },
}

import crypto from 'node:crypto'
import logger from '@/lib/logger'
import { classifyNodeSideEffect } from '@/services/workflow-side-effects'
import { supabaseAdmin, TABLES } from '@/lib/db'
import { executeNode } from '@/services/execution-engine'
import { mergeWorkflowNodeOutput } from '@/services/workflow-context'
import { resolveWorkflowTemplates } from '@/services/workflow-template'
import { itemContext, readForEachSetting, withoutForEach } from '@/services/for-each'
import { redactSensitive, sanitizeErrorMessage } from '@/lib/redaction'
import { testBlockReason, testRetryGuidance, withoutPinned } from '@/lib/node-test'
import { getRawWebhookCaptureSnapshot, WebhookCaptureStoreError } from '@/services/webhook-capture'

export const NODE_TEST_TIMEOUT_MS = 15_000

export type NodeTestOutcome =
  | { kind: 'bad_request'; message: string }
  | { kind: 'unavailable'; message: string }
  | { kind: 'ok'; body: Record<string, unknown> }

/**
 * Run ONE node against stand-in upstream data. Shared by the REST route and the MCP test_node tool, so
 * both apply the same rules: only steps with no outside effect (see testBlockReason) plus read-only
 * app steps. Nothing is saved and no execution record is created.
 */
export async function runNodeTest(input: {
  workflow: { id: string; projectId: string; definition: unknown }
  orgId: string
  node: { id: string; type: string; data: Record<string, unknown> }
  outputs: Record<string, Record<string, unknown>>
  triggerData: Record<string, unknown>
  signal?: AbortSignal
  correlationId?: string
  /** Set false to never fall back to the latest captured webhook payload (real production data). Default true. */
  useCapturedWebhook?: boolean
}): Promise<NodeTestOutcome> {
  const { node, outputs, triggerData } = input
  const params = { id: input.workflow.id }
  const ctx = { orgId: input.orgId }
  const workflow = { project_id: input.workflow.projectId, definition: input.workflow.definition }

  const blocked = testBlockReason(node)
  if (blocked) return { kind: 'bad_request', message: blocked }

  // Auto-fill triggerData from the most recent captured webhook
  // payload when the caller did not supply one. The caller may pass
  // an empty object {} for triggerData (the parseNodeTestRequest
  // validator accepts that); we treat empty as "use the captured
  // snapshot if the workflow has a webhook trigger". This is the
  // server-side pinning: the user triggers the webhook once, the
  // handler captures the payload, and the test-node panel reuses
  // it for every downstream test without re-triggering.
  let effectiveTriggerData = triggerData
  let triggerSource: 'caller' | 'webhook-capture' | 'none' = 'caller'
  const hasCallerTriggerData = Object.keys(triggerData).length > 0
  if (!hasCallerTriggerData && input.useCapturedWebhook !== false) {
    // Look up whether this workflow has a webhook trigger. The
    // workflow's definition holds the nodes; a webhook_trigger node
    // type indicates the workflow is webhook-triggered.
    const definition = workflow.definition as { nodes?: Array<{ type: string; id?: string }> } | null
    const hasWebhookTrigger = Array.isArray(definition?.nodes)
      && definition!.nodes.some(n => n.type === 'webhook_trigger')
    if (hasWebhookTrigger) {
      // Find the webhook row for this workflow and load its capture.
      const { data: webhookRow, error: webhookLookupError } = await supabaseAdmin
        .from(TABLES.webhooks)
        .select('id')
        .eq('workflow_id', String(params.id))
        .eq('is_active', true)
        .limit(1)
        .maybeSingle()
      if (webhookLookupError) return { kind: 'unavailable', message: 'Webhook capture lookup temporarily unavailable' }
      if (webhookRow) {
        let captured: Record<string, unknown> | null
        try {
          captured = await getRawWebhookCaptureSnapshot(String((webhookRow as Record<string, unknown>).id))
        } catch (error) {
          if (error instanceof WebhookCaptureStoreError) return { kind: 'unavailable', message: 'Webhook capture storage temporarily unavailable' }
          throw error
        }
        if (captured && Object.keys(captured).length > 0) {
          effectiveTriggerData = captured
          triggerSource = 'webhook-capture'
        } else {
          triggerSource = 'none'
        }
      } else {
        triggerSource = 'none'
      }
    } else {
      triggerSource = 'none'
    }
  }

  let context: Record<string, unknown> = { triggerData: effectiveTriggerData }
  for (const [id, output] of Object.entries(outputs)) context = mergeWorkflowNodeOutput(context, id, output)

  // The engine resolves {{ }} templates in a node's settings before running it; do the same.
  // A step set to run once per item is tested on the first item only.
  let runContext = context
  let nodeData = withoutPinned(node.data)
  const loop = readForEachSetting(nodeData, node.type)
  if (loop) {
    const items = resolveWorkflowTemplates(loop.source, context)
    if (!Array.isArray(items) || items.length === 0) return { kind: 'bad_request', message: 'This step runs once per item, but its list is empty or missing. Test an earlier step first so its list exists.' }
    runContext = itemContext(context, items[0], 0, items.length)
    nodeData = withoutForEach(nodeData)
  }
  const resolved = { ...node, data: resolveWorkflowTemplates(nodeData, runContext) }
  // An app step is tested for real, with its own connection, but only when it is a pure read.
  // Checked again here from the server's own classifier so the browser rule is not the only guard.
  const isAppAction = node.type === 'integration_action'
  if (isAppAction && classifyNodeSideEffect(resolved).effect !== 'external_read') {
    return { kind: 'bad_request', message: 'This action can publish or change data in the app, so it only runs in a full workflow run.' }
  }
  const correlationId = input.correlationId?.slice(0, 64) || crypto.randomUUID()
  const startedAt = Date.now()
  const result = isAppAction
    ? await executeNode(resolved, runContext, undefined, NODE_TEST_TIMEOUT_MS, input.signal, undefined, undefined, ctx.orgId, String(workflow.project_id))
    : await executeNode(resolved, runContext, undefined, NODE_TEST_TIMEOUT_MS)
  if (isAppAction) {
    logger.info({
      correlationId, workflowId: params.id, nodeId: node.id, orgId: ctx.orgId,
      integration: String(node.data.integration ?? ''), operation: String(node.data.operation ?? ''),
      status: result.error ? 'error' : 'success', errorCode: result.error?.code, durationMs: Date.now() - startedAt,
    }, 'App step test run')
  }
  return { kind: 'ok', body: {
    ...(loop ? { note: 'Tested with the first item only.' } : {}),
    ...(triggerSource === 'webhook-capture' ? { triggerSource: 'webhook-capture', note: 'Used the most recent captured webhook payload as trigger data.' } : {}),
    status: result.error ? 'error' : 'success',
    output: redactSensitive(result.output),
    error: result.error ? { message: sanitizeErrorMessage(result.error.message), code: result.error.code, retryable: result.error.retryable === true } : null,
    retryGuidance: testRetryGuidance(result.error ? { message: result.error.message, code: result.error.code, retryable: result.error.retryable } : null),
    durationMs: result.durationMs,
    correlationId,
    ...(isAppAction ? { live: true, integration: String(node.data.integration ?? ''), operation: String(node.data.operation ?? '') } : {}),
  } }
}

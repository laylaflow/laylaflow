import crypto from 'node:crypto'
import { supabaseAdmin } from '../src/lib/db'
import { emitExecutionTerminalEvent } from '../src/services/event-emitter'
import { dispatchWhatsappTriggers } from '../src/services/whatsapp-trigger-dispatch'

const [mode, workflowId, orgId, projectId, failedExecutionId] = process.argv.slice(2)
if (!['whatsapp', 'error'].includes(mode) || !workflowId || !orgId || !projectId) {
  throw new Error('Expected trigger mode, workflow id, organization id, and project id')
}

const sourceEventId = mode === 'whatsapp' ? `e2e-wamid-${crypto.randomUUID()}` : failedExecutionId
if (!sourceEventId) throw new Error('Native error-trigger E2E requires a persisted failed execution id')

if (mode === 'whatsapp') {
  const persisted = await dispatchWhatsappTriggers({
    orgId,
    phoneNumberId: 'e2e-phone-number',
    event: {
      id: sourceEventId,
      platform: 'whatsapp',
      kind: 'message',
      sourceEventType: 'messages',
      direction: 'inbound',
      accountId: 'e2e-account',
      senderId: '+15550001000',
      senderName: 'LaylaFlow E2E',
      recipientId: 'e2e-phone-number',
      text: 'Durable trigger delivery test',
      messageType: 'text',
      timestamp: new Date().toISOString(),
      conversationId: `conversation-${sourceEventId}`,
      postId: '',
      mediaId: '',
      status: '',
      attachments: [],
    },
  })
  if (persisted !== 1) throw new Error('WhatsApp trigger event was not durably persisted')
} else {
  await emitExecutionTerminalEvent({ executionId: sourceEventId, orgId, projectId, status: 'failed' })
}

let delivery: Record<string, unknown> | null = null
for (let attempt = 0; attempt < 120; attempt += 1) {
  const { data, error } = await supabaseAdmin.from('workflow_trigger_deliveries')
    .select('id,status,execution_id,last_failure,workflow_trigger_events!inner(event_type,source_event_id)')
    .eq('workflow_id', workflowId)
    .eq('workflow_trigger_events.source_event_id', sourceEventId)
    .maybeSingle()
  if (error) throw new Error(`Could not inspect persisted trigger delivery: ${error.message}`)
  if (data) {
    delivery = data as Record<string, unknown>
    if (delivery.status === 'delivered') break
    if (delivery.status === 'dead') throw new Error(`Workflow trigger entered dead letter: ${JSON.stringify(delivery.last_failure)}`)
  }
  await new Promise(resolve => setTimeout(resolve, 500))
}
if (!delivery || delivery.status !== 'delivered' || typeof delivery.execution_id !== 'string') {
  throw new Error(`Workflow trigger did not reach a persisted delivered execution: ${JSON.stringify(delivery)}`)
}

const { data: execution, error: executionError } = await supabaseAdmin.from('executions')
  .select('id,workflow_id,triggered_by,trigger_data')
  .eq('id', delivery.execution_id).single()
if (executionError || !execution) throw new Error(`Delivery points to no persisted execution: ${executionError?.message ?? 'missing row'}`)
const expectedTrigger = mode === 'whatsapp' ? 'whatsapp' : 'error'
if (execution.workflow_id !== workflowId || execution.triggered_by !== expectedTrigger) {
  throw new Error(`Persisted execution does not match the ${expectedTrigger} workflow trigger: ${JSON.stringify(execution)}`)
}
console.log(`PASS: ${expectedTrigger} trigger persisted delivery ${delivery.id} and execution ${execution.id}`)

// Bun keeps the process alive on open queue/Redis handles; the parent waits for exit.
process.exit(0)

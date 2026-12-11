import type { WorkflowDefinition, WorkflowNode, WorkflowEdge } from '@/lib/types'

/**
 * Official LaylaFlow demo pipeline: five triggers feed an Event Bus / Intake
 * Router, three processing steps, an AI approval gate, and three outcome
 * branches (Approved, Needs Review, Rejected). Laid out on the reference grid.
 *
 * Loaded only when the user clicks "Load demo pipeline" on an empty canvas.
 * The user can delete any step.
 */
export function createLeadGenerationApprovalWorkflow(): WorkflowDefinition {
  const trigger = (id: string, y: number, label: string, description: string, integration: string, event: string): WorkflowNode => ({
    id, type: 'event_trigger', position: { x: 0, y },
    data: { label, description, integration, event, credentialId: '', config: {}, pollIntervalSeconds: 300, enabled: true, status: 'active', trigger: true },
  })
  const nodes: WorkflowNode[] = [
    trigger('HUBSPOT_LEAD', 0, 'Trigger: HubSpot Lead Created', 'Sales', 'hubspot', 'new_lead'),
    trigger('ZENDESK_TICKET', 140, 'Trigger: Zendesk Priority Ticket', 'Support', 'zendesk', 'priority_ticket'),
    trigger('STRIPE_INVOICE', 280, 'Trigger: Stripe Invoice Generated', 'Finance', 'stripe', 'invoice_created'),
    trigger('TYPEFORM_REQUEST', 420, 'Trigger: Typeform Inbound Request', 'Operations', 'typeform', 'form_submitted'),
    trigger('GITHUB_WEBHOOK', 560, 'Trigger: GitHub PR / Webhook', 'Engineering', 'github', 'pull_request'),
    { id: 'EVENT_BUS', type: 'merge', position: { x: 320, y: 280 }, data: { label: 'Event Bus / Intake Router', description: 'Central Ingestion · Router', mode: 'append' } },
    { id: 'DATA_NORMALIZER', type: 'transform', position: { x: 640, y: 140 }, data: { label: 'Data Normalizer', description: 'Payload transformation' } },
    { id: 'CLEARBIT_ENRICHMENT', type: 'integration_action', position: { x: 640, y: 280 }, data: { label: 'API: Clearbit Enrichment', description: 'Identity & company enrichment', status: 'ready', integration: 'clearbit', operation: 'enrich_company', credentialId: '', input: { email: '{{lead.email}}' }, enabled: true } },
    { id: 'COMPLIANCE_CHECK', type: 'condition', position: { x: 640, y: 420 }, data: { label: 'Compliance & Risk Check', description: 'PII & fraud check', condition: 'compliance.passed == true', trueLabel: 'PASS', falseLabel: 'FLAG' } },
    { id: 'AI_APPROVAL_GATE', type: 'human_approval', position: { x: 940, y: 226 }, data: { label: 'LaylaFlow AI: Approval Gate', description: 'Human-in-the-loop Engine · Ask before act', status: 'awaiting_approval', message: 'Review the enriched lead and the compliance result before any action is taken.', approvalCriteria: 'Approve, escalate or reject the proposed actions for this lead', expiresInMinutes: 1440, payload: { prompt: 'Policy & Budget Check' } } },
    { id: 'SLACK_ALERT', type: 'slack_message', position: { x: 1320, y: 70 }, data: { label: 'Action: Send Slack Alert', description: '#ops-approvals', status: 'ready', channel: '#ops-approvals', text: 'Approved: {{lead.email}}', credentialId: '', enabled: true } },
    { id: 'SALESFORCE_SYNC', type: 'integration_action', position: { x: 1604, y: 70 }, data: { label: 'Sync: Salesforce CRM', description: 'Update Opportunity', status: 'ready', integration: 'salesforce', operation: 'upsert_opportunity', credentialId: '', input: { email: '{{lead.email}}' }, enabled: true } },
    { id: 'STRIPE_CAPTURE', type: 'integration_action', position: { x: 1868, y: 70 }, data: { label: 'Action: Stripe Capture', description: 'Invoice payment', status: 'ready', integration: 'stripe', operation: 'capture_payment', credentialId: '', input: {}, enabled: true } },
    { id: 'HUMAN_ESCALATION', type: 'human_approval', position: { x: 1320, y: 280 }, data: { label: 'Human Escalation: Ops Queue', description: 'Assign to @ops-team · SLA 15m', status: 'awaiting_approval', message: 'Escalated for human review.', approvalCriteria: 'Review escalated lead', expiresInMinutes: 15, payload: {} } },
    { id: 'TASK_BOARD', type: 'integration_action', position: { x: 1604, y: 280 }, data: { label: 'Action: LaylaFlow Task Board', description: 'Create review task', status: 'ready', integration: 'laylaflow', operation: 'create_task', credentialId: '', input: {}, enabled: true } },
    { id: 'REJECTION_EMAIL', type: 'gmail_send', position: { x: 1320, y: 510 }, data: { label: 'Action: Send Rejection Email', description: 'Delay 5m', status: 'ready', to: '{{lead.email}}', subject: 'Your request', body: 'Thanks for reaching out.', credentialId: '', enabled: true } },
    { id: 'AUDIT_LOG', type: 'integration_action', position: { x: 1604, y: 510 }, data: { label: 'Log: Audit Trail & Compliance', description: 'Record compliance', status: 'ready', integration: 'audit', operation: 'write_log', credentialId: '', input: {}, enabled: true } },
    { id: 'DATADOG_LOG', type: 'integration_action', position: { x: 1868, y: 510 }, data: { label: 'Log: Datadog Monitoring', description: 'Monitoring metrics', status: 'ready', integration: 'datadog', operation: 'send_metric', credentialId: '', input: {}, enabled: true } },
  ]
  const edge = (source: string, target: string, sourceHandle = 'source-1', targetHandle = 'target-1', label?: string): WorkflowEdge => ({
    id: `edge-${source}-${sourceHandle}-${target}-${targetHandle}`, source, target, sourceHandle, targetHandle, ...(label ? { label } : {}),
  })
  const edges: WorkflowEdge[] = [
    edge('HUBSPOT_LEAD', 'EVENT_BUS'),
    edge('ZENDESK_TICKET', 'EVENT_BUS'),
    edge('STRIPE_INVOICE', 'EVENT_BUS'),
    edge('TYPEFORM_REQUEST', 'EVENT_BUS'),
    edge('GITHUB_WEBHOOK', 'EVENT_BUS'),
    edge('EVENT_BUS', 'DATA_NORMALIZER'),
    edge('EVENT_BUS', 'CLEARBIT_ENRICHMENT'),
    edge('EVENT_BUS', 'COMPLIANCE_CHECK'),
    edge('DATA_NORMALIZER', 'AI_APPROVAL_GATE'),
    edge('CLEARBIT_ENRICHMENT', 'AI_APPROVAL_GATE'),
    edge('COMPLIANCE_CHECK', 'AI_APPROVAL_GATE', 'true', 'target-1', 'PASS'),
    edge('AI_APPROVAL_GATE', 'SLACK_ALERT', 'approved', 'target-1', 'Approved'),
    edge('SLACK_ALERT', 'SALESFORCE_SYNC'),
    edge('SALESFORCE_SYNC', 'STRIPE_CAPTURE'),
    edge('AI_APPROVAL_GATE', 'HUMAN_ESCALATION', 'needs_review', 'target-1', 'Needs Review'),
    edge('HUMAN_ESCALATION', 'TASK_BOARD'),
    edge('AI_APPROVAL_GATE', 'REJECTION_EMAIL', 'rejected', 'target-1', 'Rejected'),
    edge('REJECTION_EMAIL', 'AUDIT_LOG'),
    edge('AUDIT_LOG', 'DATADOG_LOG'),
  ]
  return { nodes, edges, variables: [] }
}

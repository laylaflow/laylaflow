import type { WorkflowDefinition, WorkflowNode, WorkflowEdge } from '@/lib/types'

/**
 * Starter workflow for the LaylaFlow AI approval canvas: two triggers feed a
 * Merge node (target-1 and target-2), then enrichment, a compliance check and
 * a human approval gate with Approved and Rejected outcomes.
 *
 * Used only to seed a genuinely empty workflow draft; existing workflows are
 * never overwritten.
 */
export function createLeadGenerationApprovalWorkflow(): WorkflowDefinition {
  const nodes: WorkflowNode[] = [
    { id: 'HUBSPOT_LEAD_CREATED', type: 'event_trigger', position: { x: 0, y: 120 }, data: { label: 'HubSpot Lead Created', description: 'Sales · new lead in HubSpot', integration: 'hubspot', event: 'new_lead', credentialId: '', config: {}, pollIntervalSeconds: 300, enabled: true, status: 'active', trigger: true } },
    { id: 'STRIPE_INVOICE_GENERATED', type: 'event_trigger', position: { x: 0, y: 320 }, data: { label: 'Stripe Invoice Generated', description: 'Finance · new invoice in Stripe', integration: 'stripe', event: 'invoice_created', credentialId: '', config: {}, pollIntervalSeconds: 300, enabled: true, status: 'active', trigger: true } },
    { id: 'EVENT_BUS_MERGE', type: 'merge', position: { x: 240, y: 220 }, data: { label: 'Event Bus / Intake Router', description: 'Merges both triggers into one stream', mode: 'append' } },
    { id: 'CLEARBIT_ENRICHMENT', type: 'integration_action', position: { x: 480, y: 220 }, data: { label: 'API: Clearbit Enrichment', description: 'Identity and company enrichment', status: 'ready', integration: 'clearbit', operation: 'enrich_company', credentialId: '', input: { email: '{{lead.email}}', domain: '{{lead.company_domain}}' }, enabled: true } },
    { id: 'COMPLIANCE_CHECK', type: 'condition', position: { x: 720, y: 220 }, data: { label: 'Compliance & Risk Check', description: 'PII and fraud check', condition: 'compliance.passed == true', trueLabel: 'PASS', falseLabel: 'FLAG' } },
    { id: 'AI_APPROVAL_GATE', type: 'human_approval', position: { x: 960, y: 200 }, data: { label: 'LaylaFlow AI: Approval Gate', description: 'Human-in-the-loop Engine · ask before act', status: 'awaiting_approval', message: 'Review the enriched lead and the compliance result before any action is taken.', approvalCriteria: 'Approve or reject the proposed actions for this lead', expiresInMinutes: 1440, payload: { prompt: 'Policy & Budget Check' } } },
    { id: 'SLACK_APPROVED_ALERT', type: 'slack_message', position: { x: 1240, y: 120 }, data: { label: 'Send Slack Alert', description: 'Post approved lead to the team channel', status: 'ready', channel: '#ops-approvals', text: 'Approved: {{lead.email}}', credentialId: '', enabled: true } },
    { id: 'SALESFORCE_SYNC', type: 'integration_action', position: { x: 1480, y: 120 }, data: { label: 'Sync: Salesforce CRM', description: 'Create or update the opportunity', status: 'ready', integration: 'salesforce', operation: 'upsert_opportunity', credentialId: '', input: { email: '{{lead.email}}', company: '{{lead.company}}' }, enabled: true } },
    { id: 'SLACK_REJECTION_LOG', type: 'slack_message', position: { x: 1240, y: 320 }, data: { label: 'Rejection Log', description: 'Record the rejection and reviewer feedback', status: 'pending', channel: '#sales-approvals', text: 'Rejected: {{lead.email}}. Reviewer feedback: {{approval.response}}', credentialId: '', enabled: true, route: 'reject' } },
    { id: 'SLACK_COMPLIANCE_FLAG', type: 'slack_message', position: { x: 960, y: 440 }, data: { label: 'Compliance Flag', description: 'Flag the lead for compliance review', status: 'ready', channel: '#compliance', text: 'Compliance flag for {{lead.email}}', credentialId: '', enabled: true } },
  ]
  const edge = (source: string, target: string, sourceHandle = 'source-1', targetHandle = 'target-1', label?: string): WorkflowEdge => ({
    id: `edge-${source}-${sourceHandle}-${target}-${targetHandle}`, source, target, sourceHandle, targetHandle, ...(label ? { label } : {}),
  })
  const edges: WorkflowEdge[] = [
    edge('HUBSPOT_LEAD_CREATED', 'EVENT_BUS_MERGE', 'source-1', 'target-1'),
    edge('STRIPE_INVOICE_GENERATED', 'EVENT_BUS_MERGE', 'source-1', 'target-2'),
    edge('EVENT_BUS_MERGE', 'CLEARBIT_ENRICHMENT'),
    edge('CLEARBIT_ENRICHMENT', 'COMPLIANCE_CHECK'),
    edge('COMPLIANCE_CHECK', 'AI_APPROVAL_GATE', 'true', 'target-1', 'PASS'),
    edge('COMPLIANCE_CHECK', 'SLACK_COMPLIANCE_FLAG', 'false', 'target-1', 'FLAG'),
    edge('AI_APPROVAL_GATE', 'SLACK_APPROVED_ALERT', 'approved', 'target-1', 'APPROVED'),
    edge('SLACK_APPROVED_ALERT', 'SALESFORCE_SYNC'),
    edge('AI_APPROVAL_GATE', 'SLACK_REJECTION_LOG', 'rejected', 'target-1', 'REJECTED'),
  ]
  return { nodes, edges, variables: [] }
}

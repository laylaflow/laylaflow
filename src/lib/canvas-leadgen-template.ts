import type { WorkflowDefinition, WorkflowNode, WorkflowEdge } from '@/lib/types'

/**
 * Reference Lead Generation workflow. It is inserted only into a genuinely
 * empty workflow draft; existing saved workflows are never overwritten.
 */
export function createLeadGenerationApprovalWorkflow(): WorkflowDefinition {
  const nodes: WorkflowNode[] = [
    { id: 'LINKEDIN_SCRAPER', type: 'event_trigger', position: { x: 0, y: 150 }, data: { label: 'LINKEDIN_SCRAPER', description: 'Event listener · new LinkedIn lead detected', integration: 'linkedin', event: 'new_lead', credentialId: '', config: {}, pollIntervalSeconds: 300, enabled: true, status: 'active', trigger: true } },
    { id: 'FORM_WEBHOOK', type: 'webhook_trigger', position: { x: 0, y: 390 }, data: { label: 'FORM_WEBHOOK', description: 'Inbound form webhook · submissions', method: 'POST', path: 'lead-gen/form', responseMode: 'immediately', responseTimeoutSeconds: 20, status: 'active' } },
    { id: 'LEAD_INGEST_MERGE', type: 'merge', position: { x: 260, y: 270 }, data: { label: 'LEAD_INGEST_MERGE', description: 'Unifies inbound lead streams', mode: 'append' } },
    { id: 'ICP_LEAD_SCORER', type: 'ai_agent', position: { x: 530, y: 120 }, data: { label: 'ICP_LEAD_SCORER', description: 'Evaluates lead properties against the ideal customer profile', provider: 'openai', model: 'gpt-4o-mini', systemPrompt: 'Score the lead against our ideal customer profile. Return a numeric score from 0 to 100 and a concise rationale.', userMessage: 'Evaluate this inbound lead: {{lead}}', maxTokens: 2048, credentialId: '', temperature: 0.2, score: 84.2, classification: 'High ICP', evaluationCriteria: 'Company fit, role seniority, buying intent' } },
    { id: 'APOLLO_ENRICH', type: 'ai_agent', position: { x: 530, y: 390 }, data: { label: 'APOLLO_ENRICH', description: 'Data enrichment · company size, funding, contact email', provider: 'openai', model: 'gpt-4o-mini', systemPrompt: 'Normalize the lead enrichment data. Do not invent facts; mark unavailable fields as unknown.', userMessage: 'Enrich this lead with available company size, funding and contact email data: {{lead}}', maxTokens: 2048, credentialId: '', temperature: 0.1, enrichmentProvider: 'apollo', operation: 'enrich_contact' } },
    { id: 'SCORE_GATE_80', type: 'condition', position: { x: 800, y: 120 }, data: { label: 'SCORE_GATE_80+', description: 'Conditional branching · ICP score threshold', condition: 'score >= 80', trueLabel: 'TRUE', falseLabel: 'FALSE' } },
    { id: 'EMAIL_PERSONALIZER', type: 'ai_agent', position: { x: 800, y: 540 }, data: { label: 'EMAIL_PERSONALIZER', description: 'LLM agent · generates custom outreach copy', provider: 'openai', model: 'gpt-4o', systemPrompt: 'Write concise, specific, professional B2B outreach. Do not claim facts that are not in the lead context.', userMessage: 'Personalize an email for this enriched lead: {{lead}}', maxTokens: 2048, credentialId: '', temperature: 0.65, prompt: 'Write concise, relevant outreach using enriched lead context.' } },
    { id: 'AI_ACTION_APPROVAL', type: 'human_approval', position: { x: 1080, y: 350 }, data: { label: 'AI_ACTION_APPROVAL', description: 'Human-in-the-loop · review generated outreach and lead score', status: 'awaiting_approval', message: 'Review generated outreach copy and lead scoring metrics before sending.', approvalCriteria: 'Review generated outreach copy and lead scoring metrics', expiresInMinutes: 1440, payload: { lead_id: '10_340088', company: 'Synthetic AI', title: 'VP of Technology', log_score: 84.2, action: 'ROUTE_TO_HIGH_TIER' } } },
    { id: 'DEDUPE_CHECK', type: 'condition', position: { x: 1370, y: 160 }, data: { label: 'DEDUPE_CHECK', description: 'Checks existing HubSpot IDs', condition: '!hubspot_contact_id', trueLabel: 'NEW LEAD', falseLabel: 'EXISTING' } },
    { id: 'INTENT_CLASSIFIER', type: 'router', position: { x: 1080, y: 700 }, data: { label: 'INTENT_CLASSIFIER', description: 'Routes lead interest · High / Medium / Low', expression: 'intent', defaultRoute: 'medium', routes: 'high,medium,low' } },
    { id: 'EXECUTE_OUTREACH_SEND', type: 'gmail_send', position: { x: 1370, y: 420 }, data: { label: 'EXECUTE_OUTREACH_SEND', description: 'Send approved outreach message', status: 'ready', to: '{{lead.email}}', subject: '{{email.subject}}', body: '{{email.body}}', credentialId: '', enabled: true } },
    { id: 'LOG_REJECTION_SLACK', type: 'slack_message', position: { x: 1370, y: 620 }, data: { label: 'LOG_REJECTION_SLACK', description: 'Record rejection reason and reviewer feedback', status: 'pending', channel: '#sales-approvals', text: 'Outreach rejected for {{lead.email}}. Reviewer feedback: {{approval.response}}', credentialId: '', route: 'reject' } },
    { id: 'HUBSPOT_CRM_UPSERT', type: 'integration_action', position: { x: 1660, y: 60 }, data: { label: 'HUBSPOT_CRM_UPSERT', description: 'Create or update the HubSpot contact record', status: 'success', integration: 'hubspot', operation: 'create_contact', credentialId: '', input: { email: '{{lead.email}}', company: '{{lead.company}}' }, enabled: true } },
    { id: 'OUTREACH_SEQUENCE', type: 'gmail_send', position: { x: 1660, y: 220 }, data: { label: 'OUTREACH_SEQUENCE', description: 'Enroll new lead in the outreach sequence', status: 'active', to: '{{lead.email}}', subject: '{{email.subject}}', body: '{{email.body}}', credentialId: '', enabled: true } },
    { id: 'SLACK_SALES_ALERT', type: 'slack_message', position: { x: 1660, y: 390 }, data: { label: 'SLACK_SALES_ALERT', description: 'Post existing lead alert to sales channel', status: 'active', channel: '#sales', text: 'Existing lead detected: {{lead.email}}', credentialId: '', enabled: true } },
    { id: 'CALENDLY_ROUTER', type: 'router', position: { x: 1660, y: 550 }, data: { label: 'CALENDLY_ROUTER', description: 'Route existing high-intent leads to booking', expression: "'book_meeting'", defaultRoute: 'book_meeting', routes: 'book_meeting', enabled: true } },
    { id: 'NURTURE_CAMPAIGN', type: 'gmail_send', position: { x: 1370, y: 820 }, data: { label: 'NURTURE_CAMPAIGN', description: 'Add low-intent lead to nurture campaign', to: '{{lead.email}}', subject: 'Helpful resources for your team', body: 'Sharing a few resources that may help: {{nurture.resources}}', credentialId: '', enabled: true } },
  ]
  const edge = (source: string, target: string, sourceHandle = 'source-1', targetHandle = 'target-1', label?: string): WorkflowEdge => ({
    id: `edge-${source}-${sourceHandle}-${target}-${targetHandle}`, source, target, sourceHandle, targetHandle, ...(label ? { label } : {}),
  })
  const edges: WorkflowEdge[] = [
    edge('LINKEDIN_SCRAPER', 'LEAD_INGEST_MERGE', 'source-1', 'target-1'),
    edge('FORM_WEBHOOK', 'LEAD_INGEST_MERGE', 'source-1', 'target-2'),
    edge('LEAD_INGEST_MERGE', 'ICP_LEAD_SCORER'),
    edge('LEAD_INGEST_MERGE', 'APOLLO_ENRICH'),
    edge('ICP_LEAD_SCORER', 'SCORE_GATE_80'),
    edge('APOLLO_ENRICH', 'SCORE_GATE_80'),
    edge('APOLLO_ENRICH', 'EMAIL_PERSONALIZER'),
    edge('EMAIL_PERSONALIZER', 'AI_ACTION_APPROVAL'),
    edge('SCORE_GATE_80', 'DEDUPE_CHECK', 'true', 'target-1', 'TRUE'),
    edge('SCORE_GATE_80', 'AI_ACTION_APPROVAL', 'true', 'target-1', 'TRUE'),
    edge('SCORE_GATE_80', 'INTENT_CLASSIFIER', 'false', 'target-1', 'FALSE'),
    edge('AI_ACTION_APPROVAL', 'EXECUTE_OUTREACH_SEND', 'approved', 'target-1', 'APPROVED'),
    edge('AI_ACTION_APPROVAL', 'LOG_REJECTION_SLACK', 'rejected', 'target-1', 'REJECTED'),
    edge('DEDUPE_CHECK', 'HUBSPOT_CRM_UPSERT', 'true', 'target-1', 'NEW LEAD'),
    edge('DEDUPE_CHECK', 'OUTREACH_SEQUENCE', 'true', 'target-1', 'NEW LEAD'),
    edge('DEDUPE_CHECK', 'SLACK_SALES_ALERT', 'false', 'target-1', 'EXISTING'),
    edge('DEDUPE_CHECK', 'CALENDLY_ROUTER', 'false', 'target-1', 'EXISTING'),
    edge('INTENT_CLASSIFIER', 'NURTURE_CAMPAIGN', 'low', 'target-1', 'LOW'),
  ]
  return { nodes, edges, variables: [] }
}

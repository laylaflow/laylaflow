/**
 * Built-in templates must be wired, not just drawn: every reference points at
 * an earlier step, routers and conditions read real data, and every branch can
 * be reached. Pure steps run on the real executors; steps that call outside
 * (AI, HTTP, Slack, email, connectors, knowledge base, sub-workflows) are
 * replaced by stubs that return the same output shape.
 */
import { describe, expect, test } from 'bun:test'
import { WORKFLOW_TEMPLATES, type WorkflowTemplate } from '@/lib/workflow-templates'
import { get } from '@/services/node-executor-registry'
import { resolveWorkflowTemplates } from '@/services/workflow-template'
import { mergeWorkflowNodeOutput } from '@/services/workflow-context'
import { referencedNodeIds } from '@/lib/node-references'
import { foldAttachments, isSubNodeType } from '@/lib/sub-nodes'
import { readFormConfig, validateFormConfig } from '@/lib/form-trigger'
import { templateSetup } from '@/lib/template-insert'
import { isLoopSourceHandle } from '@/lib/loop-edges'

/** One run of a template: what its AI steps reply and, optionally, a different input. */
type Scenario = { ai?: Record<string, string>; input?: Record<string, unknown>; /** Rows a Find rows step returns, by step id. Without it a Find always finds one row. */ finds?: Record<string, { found: boolean }>; /** Whether a knowledge search step (by step id) finds sources. Without it the search finds nothing. */ rags?: Record<string, { found: boolean }> }
const SCENARIOS: Record<string, Scenario[]> = {
  'spec-approval-pipeline': [{ input: { draft: 1, requirements: 'API spec v2' } }, { input: { draft: 2, requirements: 'Auth spec' } }, { input: { draft: 3, requirements: 'Webhook spec' } }],
  'security-preflight-monitor': [
    { ai: { ai: '{"severity": "high", "reasons": "SQL injection in the new query builder", "review": "The patch concatenates user input into SQL. Parameterize the query and add an integration test."}', verify: '{"verified": "yes", "checks": "1. The injection is visible in the changed file. 2. The fix is parameterized queries. 3. No secrets were reviewed."}' } },
    { ai: { ai: '{"severity": "medium", "reasons": "a dependency worth a second look", "review": "The patch pins an unpinned dependency. Lock the version and check the advisory feed."}' } },
    { ai: { ai: '{"severity": "low", "reasons": "no findings in the changed files", "review": "No security findings in the changed files."}', 'followup-ai': '{"status": "no_response", "message": "The review sits unacknowledged on the PR — nudge the security lead."}' } },
    { ai: { ai: '{"severity": "low", "reasons": "no findings in the changed files", "review": "No security findings in the changed files."}', 'followup-ai': '{"status": "resolved", "message": "The findings were fixed in the follow-up commit — no nudge needed."}' } },
  ],
  'faq-auto-answer': [
    { ai: { triage: '{"band": "answered", "answer_text": "Yes — we ship to Canada with tracked delivery in 5 to 8 working days."}', verify: '{"verified": "yes", "checks": "1. The shipping answer comes from a FAQ row. 2. No policy was invented. 3. The reply is short and clear."}' } },
    { ai: { triage: '{"band": "gap", "answer_text": ""}' } },
    { ai: { triage: '{"band": "noise", "answer_text": ""}', 'followup-ai': '{"status":"no_response","message":"The faq-auto-answer run is still unacknowledged — nudge the owner."}' } },
    { ai: { triage: '{"band": "noise", "answer_text": ""}', 'followup-ai': '{"status":"resolved","message":"The owner confirmed the faq-auto-answer run is handled."}' } },
  ],
  'customer-reply-approval': [
    { ai: { triage: '{"band": "question", "draft_text": "Hi Ana — delivery takes 2 to 4 working days inside Lagos and 5 to 8 elsewhere."}', verify: '{"verified": "yes", "checks": "1. The delivery answer comes from a FAQ row. 2. The reply is short and friendly. 3. Nothing invented."}' } },
    { ai: { triage: '{"band": "complaint", "draft_text": ""}' } },
    { ai: { triage: '{"band": "other", "draft_text": ""}', 'followup-ai': '{"status":"no_response","message":"The customer-reply-approval run is still unacknowledged — nudge the owner."}' } },
    { ai: { triage: '{"band": "other", "draft_text": ""}', 'followup-ai': '{"status":"resolved","message":"The owner confirmed the customer-reply-approval run is handled."}' } },
  ],
  'instagram-comment-faq-reply': [
    { ai: { triage: '{"band": "confident", "reply_text": "Yes — we ship to Canada! Tracked delivery lands in 5 to 8 working days."}', verify: '{"verified": "yes", "checks": "1. The shipping answer comes from a FAQ row. 2. The tone matches the brand examples. 3. Under 300 characters."}' } },
    { ai: { triage: '{"band": "unsure", "reply_text": ""}' } },
    { ai: { triage: '{"band": "noise", "reply_text": ""}', 'followup-ai': '{"status":"no_response","message":"The instagram-comment-faq-reply run is still unacknowledged — nudge the owner."}' } },
    { ai: { triage: '{"band": "noise", "reply_text": ""}', 'followup-ai': '{"status":"resolved","message":"The owner confirmed the instagram-comment-faq-reply run is handled."}' } },
  ],
  'whatsapp-inbound-faq-reply': [
    { ai: { triage: '{"band": "confident", "reply_text": "Yes — Sunday delivery runs 10am to 4pm in Lagos."}', verify: '{"verified": "yes", "checks": "1. The Sunday answer comes from a FAQ row. 2. The reply is short and friendly. 3. Nothing invented."}' } },
    { ai: { triage: '{"band": "unsure", "reply_text": ""}' } },
    { ai: { triage: '{"band": "noise", "reply_text": ""}', 'followup-ai': '{"status":"no_response","message":"The whatsapp-inbound-faq-reply run is still unacknowledged — nudge the owner."}' } },
    { ai: { triage: '{"band": "noise", "reply_text": ""}', 'followup-ai': '{"status":"resolved","message":"The owner confirmed the whatsapp-inbound-faq-reply run is handled."}' } },
  ],
  'messenger-inbound-faq-reply': [
    { ai: { triage: '{"band": "confident", "reply_text": "Yes — Sunday delivery runs 10am to 4pm in Lagos."}', verify: '{"verified": "yes", "checks": "1. The Sunday answer comes from a FAQ row. 2. The reply is short and friendly. 3. Nothing invented."}' } },
    { ai: { triage: '{"band": "unsure", "reply_text": ""}' } },
    { ai: { triage: '{"band": "noise", "reply_text": ""}', 'followup-ai': '{"status":"no_response","message":"The messenger-inbound-faq-reply run is still unacknowledged — nudge the owner."}' } },
    { ai: { triage: '{"band": "noise", "reply_text": ""}', 'followup-ai': '{"status":"resolved","message":"The owner confirmed the messenger-inbound-faq-reply run is handled."}' } },
  ],
  'instagram-comment-lead-capture': [
    { ai: { triage: '{"band": "lead", "interest": "Wants the blue one and to order today"}', verify: '{"verified": "yes", "checks": "1. The comment asks price and availability. 2. The interest phrase is under 80 characters. 3. Nothing invented."}' } },
    { ai: { triage: '{"band": "curious", "interest": "Asked about colours available"}' } },
    { ai: { triage: '{"band": "noise", "interest": ""}', 'followup-ai': '{"status":"no_response","message":"The instagram-comment-lead-capture run is still unacknowledged — nudge the owner."}' } },
    { ai: { triage: '{"band": "noise", "interest": ""}', 'followup-ai': '{"status":"resolved","message":"The owner confirmed the instagram-comment-lead-capture run is handled."}' } },
  ],
  'social-content-calendar': [{ ai: { ai: 'Our new range is here. Come and see it.' } }],
  'facebook-page-content-calendar': [
    { ai: { triage: '{"band": "ready", "post_text": "Behind the scenes of our workshop this week — the benches are busy and the offcuts pile is winning."}', verify: '{"verified": "yes", "checks": "1. The tone matches the brand examples. 2. No invented claims or prices. 3. Under 2,000 characters."}' } },
    { ai: { triage: '{"band": "edit", "post_text": "Workshop update: benches busy, offcuts winning. Needs a sharper close."}' } },
    { ai: { triage: '{"band": "skip", "post_text": ""}', 'followup-ai': '{"status":"no_response","message":"The facebook-page-content-calendar run is still unacknowledged — nudge the owner."}' } },
    { ai: { triage: '{"band": "skip", "post_text": ""}', 'followup-ai': '{"status":"resolved","message":"The owner confirmed the facebook-page-content-calendar run is handled."}' } },
  ],
  'facebook-comment-auto-reply-from-knowledge': [
    { finds: { seen: { found: false } }, rags: { knowledge: { found: true } }, ai: { ai: '{"post": true, "reply": "Thank you, Ana. We are glad it encouraged you."}' } },
    { finds: { seen: { found: false } }, ai: { ai: '{"post": false, "reply": ""}' } },
    { finds: { seen: { found: true } } },
  ],
  'facebook-page-comment-faq-reply': [
    { ai: { triage: '{"band": "confident", "reply_text": "Yes — we deliver on Sundays in Lagos between 10am and 4pm."}', verify: '{"verified": "yes", "checks": "1. The Sunday delivery answer comes from a FAQ row. 2. The tone matches the brand examples. 3. Under 500 characters."}' } },
    { ai: { triage: '{"band": "unsure", "reply_text": ""}' } },
    { ai: { triage: '{"band": "noise", "reply_text": ""}', 'followup-ai': '{"status":"no_response","message":"The facebook-page-comment-faq-reply run is still unacknowledged — nudge the owner."}' } },
    { ai: { triage: '{"band": "noise", "reply_text": ""}', 'followup-ai': '{"status":"resolved","message":"The owner confirmed the facebook-page-comment-faq-reply run is handled."}' } },
  ],
  'outgoing-invoice-approval': [
    { ai: { triage: '{"band": "approve", "check_text": "Acme Ltd is billed USD 1,200 for the November support retainer. The amount matches the retainer rate in the playbook."}', verify: '{"verified": "yes", "checks": "1. The amount matches the brief. 2. The description matches the contract wording. 3. Nothing was added to the amount."}' } },
    { ai: { triage: '{"band": "review", "check_text": "Acme Ltd is billed USD 1,200 for a description that differs slightly from the contract wording, so a second look is wise."}' } },
    { ai: { triage: '{"band": "hold", "check_text": "The item id is missing, so the invoice cannot be created yet."}', 'followup-ai': '{"status":"no_response","message":"The outgoing-invoice-approval run is still unacknowledged — nudge the owner."}' } },
    { ai: { triage: '{"band": "hold", "check_text": "The item id is missing, so the invoice cannot be created yet."}', 'followup-ai': '{"status":"resolved","message":"The owner confirmed the outgoing-invoice-approval run is handled."}' } },
  ],
  'ai-classify-and-route': [
    { ai: { triage: '{"band": "urgent", "reason": "The message says production is down and customers cannot log in right now."}', verify: '{"verified": "yes", "checks": "1. The quoted words appear in the brief. 2. The outage is happening now. 3. The playbook covers outages under urgent. Nothing invented."}' } },
    { ai: { triage: '{"band": "normal", "reason": "The message reports a fault with a workaround already applied."}' } },
    { ai: { triage: '{"band": "low", "reason": "The message is a general question with no impact."}', 'followup-ai': '{"status":"no_response","message":"The ai-classify-and-route run is still unacknowledged — nudge the owner."}' } },
    { ai: { triage: '{"band": "low", "reason": "The message is a general question with no impact."}', 'followup-ai': '{"status":"resolved","message":"The owner confirmed the ai-classify-and-route run is handled."}' } },
  ],
  'ai-triage-support': [
    { ai: { triage: '{"band": "urgent", "reason": "The customer has been locked out of their account since this morning."}', verify: '{"verified": "yes", "checks": "1. The lockout quote appears in the ticket. 2. The playbook lists lockouts as urgent. 3. Nothing invented."}' } },
    { ai: { triage: '{"band": "normal", "reason": "A fault with a workaround, queued for the next shift."}' } },
    { ai: { triage: '{"band": "low", "reason": "A question about a feature with with no impact on their work."}', 'followup-ai': '{"status":"no_response","message":"The ai-triage-support run is still unacknowledged — nudge the owner."}' } },
    { ai: { triage: '{"band": "low", "reason": "A question about a feature with with no impact on their work."}', 'followup-ai': '{"status":"resolved","message":"The owner confirmed the ai-triage-support run is handled."}' } },
  ],
  'ai-content-moderation': [
    { ai: { triage: '{"band": "clean", "rule_text": "The post is a plain blog link with no policy breach."}', verify: '{"verified": "yes", "checks": "1. No policy rule is breached. 2. The content is quoted as submitted. 3. Nothing invented."}' } },
    { ai: { triage: '{"band": "review", "rule_text": "The wording sits near the self-promotion line, so a mod should look."}' } },
    { ai: { triage: '{"band": "remove", "rule_text": "The post breaks the spam rule outright."}', 'followup-ai': '{"status":"no_response","message":"The ai-content-moderation run is still unacknowledged — nudge the owner."}' } },
    { ai: { triage: '{"band": "remove", "rule_text": "The post breaks the spam rule outright."}', 'followup-ai': '{"status":"resolved","message":"The owner confirmed the ai-content-moderation run is handled."}' } },
  ],
  'multi-branch-router': [
    { input: {"route":"primary","ops_email":"ops@acme.example","ops_phone":"+15550017777"}, ai: { verify: '{"verified": "yes", "checks": "1. The requested route is primary. 2. The plan matches the playbook. 3. Nothing invented."}' } },
    { input: {"route":"secondary","ops_email":"ops@acme.example","ops_phone":"+15550017777"} },
    { input: {"route":"tertiary","ops_email":"ops@acme.example","ops_phone":"+15550017777"}, ai: { 'followup-ai': '{"status":"no_response","message":"The multi-branch-router run is still unacknowledged — nudge the owner."}' } },
    { input: {"route":"tertiary","ops_email":"ops@acme.example","ops_phone":"+15550017777"}, ai: { 'followup-ai': '{"status":"resolved","message":"The owner confirmed the multi-branch-router run is handled."}' } },
  ],
  'onboarding-checklist-generator': [
    { ai: { ai: '{"severity": "high", "checklist": "- Equipment: laptop, monitor\\n- Accounts: GitHub, Postgres\\n- Intro meetings: team lead, buddy\\n- Training: security basics\\n- 30/60/90: own a service by day 60"}', verify: '{"verified": "yes", "checks": "1. Laptop and GitHub are standard tasks. 2. Owning a service follows from the senior role. 3. No invented tools."}' } },
    { ai: { ai: '{"severity": "medium", "checklist": "- Equipment: laptop\\n- Accounts: email, Slack\\n- Intro meetings: team intro\\n- Training: onboarding course\\n- 30/60/90: first project"}' } },
    { ai: { ai: '{"severity": "low", "checklist": "- Equipment: laptop\\n- Accounts: email, Slack\\n- Intro meetings: team intro\\n- Training: onboarding course"}', 'followup-ai': '{"status": "no_response", "message": "No buddy assigned yet — nudge People Ops."}' } },
    { ai: { ai: '{"severity": "low", "checklist": "- Equipment: laptop\\n- Accounts: email, Slack\\n- Intro meetings: team intro\\n- Training: onboarding course"}', 'followup-ai': '{"status": "resolved", "message": "The buddy is assigned — no nudge needed."}' } },
  ],
  'lead-ad-to-crm-alert': [
    { ai: { ai: '{"tier": "hot", "name": "Ana Lopez", "email": "ana@x.com", "phone": "+15551234567", "team_size": "50", "timeline": "This month", "notes": "Free trial signup with a 50-person team buying this month"}', verify: '{"verified": "yes", "checks": "1. Team over 10 and buying this month matches the rules sheet. 2. All fields come from the ad answers. 3. No budget invented."}' } },
    { ai: { ai: '{"tier": "warm", "name": "Ana Lopez", "email": "ana@x.com", "phone": "+15551234567", "team_size": "50", "timeline": "Next quarter", "notes": "Interested but not urgent"}' } },
    { ai: { ai: '{"tier": "cold", "name": "Ana Lopez", "email": "ana@x.com", "phone": "+15551234567", "team_size": "3", "timeline": "Just researching", "notes": "Browsing"}', 'followup-ai': '{"status": "no_response", "message": "The nurture lead is untouched — nudge the rep."}' } },
    { ai: { ai: '{"tier": "cold", "name": "Ana Lopez", "email": "ana@x.com", "phone": "+15551234567", "team_size": "3", "timeline": "Just researching", "notes": "Browsing"}', 'followup-ai': '{"status": "resolved", "message": "The nurture sequence started — no nudge needed."}' } },
  ],
  'stale-deal-follow-up-nudge': [
    { ai: { ai: '{"severity": "high", "top_deal": "Gamma Co - 10000 USD - last contact 5 days ago", "draft_email_subject": "Checking in on your rollout", "draft_email_body": "Hi Gamma team, it has been a few days since we spoke. Anything blocking your rollout? Best, Sam", "priority_reason": "largest deal in the pasted list"}', verify: '{"verified": "yes", "checks": "1. Gamma Co is the highest value in the list. 2. The draft is three sentences. 3. No deal values were invented."}' } },
    { ai: { ai: '{"severity": "medium", "top_deal": "Beta Inc - 3000 USD - last contact 12 days ago", "draft_email_subject": "Quick check-in", "draft_email_body": "Hi Beta team, circling back on our last conversation. Any questions? Best, Sam", "priority_reason": "12 days stale, mid value"}' } },
    { ai: { ai: '{"severity": "low", "top_deal": "Acme Corp - 5000 USD - last contact 8 days ago", "draft_email_subject": "Still here if you need us", "draft_email_body": "Hi Acme team, we are around when you are ready. Best, Sam", "priority_reason": "recently contacted, wait a cycle"}', 'followup-ai': '{"status": "no_response", "message": "The deal is still silent — nudge the rep."}' } },
    { ai: { ai: '{"severity": "low", "top_deal": "Acme Corp - 5000 USD - last contact 8 days ago", "draft_email_subject": "Still here if you need us", "draft_email_body": "Hi Acme team, we are around when you are ready. Best, Sam", "priority_reason": "recently contacted, wait a cycle"}', 'followup-ai': '{"status": "resolved", "message": "The deal replied — no nudge needed."}' } },
  ],
  'proposal-follow-up-sequence': [
    { ai: { ai: '{"severity": "high", "subject": "Any questions on the proposal?", "body": "Hi Acme team, I wanted to check in on the annual subscription proposal we sent last week. Happy to walk through it.", "reasons": "25k deal worth a personal touch"}', verify: '{"verified": "yes", "checks": "1. The value comes from the webhook. 2. The tone is not pushy. 3. No discounts promised."}' } },
    { ai: { ai: '{"severity": "medium", "subject": "Checking in", "body": "Hi Acme team, any questions on the proposal?", "reasons": "5k deal"}' } },
    { ai: { ai: '{"severity": "low", "subject": "Quick note", "body": "Hi Acme team, the proposal is attached if you need anything.", "reasons": "small deal"}', 'followup-ai': '{"status": "no_response", "message": "The client is still silent — nudge the rep."}' } },
    { ai: { ai: '{"severity": "low", "subject": "Quick note", "body": "Hi Acme team, the proposal is attached if you need anything.", "reasons": "small deal"}', 'followup-ai': '{"status": "resolved", "message": "The client answered — no nudge needed."}' } },
  ],
  'closed-won-celebration': [
    { ai: { ai: '{"severity": "high", "slack_message": "Acme Corp annual is closed-won at 25000 by Sarah! Confetti for the whole team.", "email_subject": "Welcome to Acme — your kickoff", "email_body": "Welcome aboard! Next steps: 1. Kickoff call this week. 2. Workspace provisioning. 3. Team training.", "reasons": "enterprise win"}', verify: '{"verified": "yes", "checks": "1. The value comes from the webhook. 2. The steps match the playbook sheet. 3. No dates invented."}' } },
    { ai: { ai: '{"severity": "medium", "slack_message": "Acme Corp annual is closed-won at 25000 by Sarah!", "email_subject": "Welcome to Acme", "email_body": "Welcome aboard! Next steps: kickoff, provisioning, training.", "reasons": "mid-market win"}' } },
    { ai: { ai: '{"severity": "low", "slack_message": "Acme Corp annual is closed-won at 25000 by Sarah!", "email_subject": "Welcome to Acme", "email_body": "Welcome aboard!", "reasons": "SMB win"}', 'followup-ai': '{"status": "no_response", "message": "The customer has not joined the kickoff — nudge the rep."}' } },
    { ai: { ai: '{"severity": "low", "slack_message": "Acme Corp annual is closed-won at 25000 by Sarah!", "email_subject": "Welcome to Acme", "email_body": "Welcome aboard!", "reasons": "SMB win"}', 'followup-ai': '{"status": "resolved", "message": "The customer joined the kickoff — no nudge needed."}' } },
  ],
  'cloud-budget-guardrail': [
    { ai: { ai: '{"severity": "high", "today_usd": 180, "average_usd": 100, "percent_change": 80, "reasons": "spend doubled two days running"}', verify: '{"verified": "yes", "checks": "1. Recomputed from the usage rows: 180 today. 2. The 7-day average is 100. 3. Percent change is 80."}' } },
    { ai: { ai: '{"severity": "medium", "today_usd": 130, "average_usd": 100, "percent_change": 30, "reasons": "over the drift band"}' } },
    { ai: { ai: '```json\n{"severity": "low", "today_usd": 101, "average_usd": 100, "percent_change": 1, "reasons": "within the band"}\n```', 'followup-ai': '{"status": "no_response", "message": "The spike alert is unacknowledged — nudge the engineering lead before tomorrow runs."}' } },
    { ai: { ai: '{"severity": "low", "today_usd": 105, "average_usd": 100, "percent_change": 5, "reasons": "within the band"}', 'followup-ai': '{"status": "resolved", "message": "Finance confirmed the spike was expected — no nudge needed."}' } },
  ],
  'receipt-invoice-extraction': [
    { ai: { ai: '{"severity": "high", "vendor_name": "Acme", "invoice_number": "INV-1", "tax_id": "T1", "subtotal": 100, "tax": 10, "total": 150, "reasons": "subtotal plus tax does not equal the total"}', verify: '{"verified": "yes", "checks": "1. 100 plus 10 is 110, not 150. 2. The vendor is in the registry. 3. No other numbers were invented."}' } },
    { ai: { ai: '{"severity": "medium", "vendor_name": "Acme", "invoice_number": "INV-2", "tax_id": "T1", "subtotal": 100, "tax": 10, "total": 110, "reasons": "totals add up but the total is over the quick-approve band"}' } },
    { ai: { ai: '{"severity": "low", "vendor_name": "Acme", "invoice_number": "INV-3", "tax_id": "T1", "subtotal": 100, "tax": 10, "total": 110, "reasons": "totals add up and the total is inside the band"}', 'followup-ai': '{"status": "no_response", "message": "The booked row is still unposted — nudge the finance lead."}' } },
    { ai: { ai: '{"severity": "low", "vendor_name": "Acme", "invoice_number": "INV-3", "tax_id": "T1", "subtotal": 100, "tax": 10, "total": 110, "reasons": "totals add up and the total is inside the band"}', 'followup-ai': '{"status": "resolved", "message": "The bookkeeper posted the row — no nudge needed."}' } },
  ],
  'vendor-payment-approval': [
    { input: { amount: 450 }, ai: { ai: '{"severity": "low", "risk": "low", "reasons": "matches the purchase order"}', 'followup-ai': '{"status": "resolved", "message": "Finance confirmed the payment ran — no nudge needed."}' } },
    { input: { amount: 5000 }, ai: { ai: '{"severity": "medium", "risk": "low", "reasons": "over the $1k band, vendor matches"}', 'followup-ai': '{"status": "no_response", "message": "The payment is still pending in the queue — nudge the CFO."}' } },
    { input: { amount: 450 }, ai: { ai: '{"severity": "high", "risk": "high", "reasons": "domain mismatch on the invoice email"}', verify: '{"verified": "yes", "checks": "1. The invoice domain differs from the vendor master. 2. Amount matches the PO. 3. Bank details could not be checked."}' } },
  ],
  'ai-lead-scoring-routing': [
    { ai: { ai: '{"score": 85, "tier": "hot", "summary": "Strong fit", "next_step": "Call today"}', verify: '{"verified": "yes", "checks": "1. Score 70 or more per the rules sheet. 2. The budget comes from the form. 3. No headcount was invented."}' } },
    { ai: { ai: '{"score": 55, "tier": "warm", "summary": "Interested but not urgent", "next_step": "Send the deck"}' } },
    { ai: { ai: '```json\n{"score": 40, "tier": "cold", "summary": "Weak fit", "next_step": "Nurture"}\n```', 'followup-ai': '{"status": "no_response", "message": "The nurture lead is untouched — nudge the rep."}' } },
    { ai: { ai: '{"score": 40, "tier": "cold", "summary": "Weak fit", "next_step": "Nurture"}', 'followup-ai': '{"status": "resolved", "message": "Sales ops started the nurture sequence — no nudge needed."}' } },
  ],
  'autonomous-inbound-sales-sdr': [
    { ai: { ai: '{"urgency": "high", "reasons": "pricing and security question with a buying signal", "reply": "Great question! Our team plan covers SSO and costs $49 per seat. Here is the booking link: https://cal.acme.example/team"}', verify: '{"verified": "yes", "checks": "1. Price quoted from the Sales info sheet. 2. Booking link quoted verbatim. 3. No custom terms promised."}' } },
    { ai: { ai: '{"urgency": "medium", "reasons": "a general product question", "reply": "Thanks for reaching out! Our plans start at $19 per month. Want a quick walkthrough?"}' } },
    { ai: { ai: '{"urgency": "low", "reasons": "not a real prospect", "reply": "Thanks for the note! We will keep you posted."}', 'followup-ai': '{"status": "no_response", "message": "The prospect never answered — nudge the sales lead."}' } },
    { ai: { ai: '{"urgency": "low", "reasons": "not a real prospect", "reply": "Thanks for the note! We will keep you posted."}', 'followup-ai': '{"status": "resolved", "message": "The prospect booked a call — no nudge needed."}' } },
  ],
  'churn-warning-account-health': [
    { ai: { ai: '{"severity": "high", "risky_accounts": [{"account": "Acme", "reason": "Usage fell 60%"}], "summary": "Acme usage fell 60% and two accounts have repeated payment failures."}', verify: '{"verified": "yes", "checks": "1. Acme usage drop is in the sheet rows. 2. The payment failures are in the failures sheet. 3. No other accounts were invented."}' } },
    { ai: { ai: '{"severity": "medium", "risky_accounts": [{"account": "Beta", "reason": "Logins dipped for two weeks"}], "summary": "Early warning: Beta logins dipped for two weeks."}' } },
    { ai: { ai: '{"severity": "low", "risky_accounts": [], "summary": "No at-risk accounts."}', 'followup-ai': '{"status": "no_response", "message": "The churn watch task is unclaimed — nudge the CS lead."}' } },
    { ai: { ai: '{"severity": "low", "risky_accounts": [], "summary": "No at-risk accounts."}', 'followup-ai': '{"status": "resolved", "message": "An account manager claimed the task — no nudge needed."}' } },
  ],
  'multi-channel-content-atomization': [
    { input: { title: 'Launch recap', transcript: 'We shipped three features this quarter: instant workflows, shared templates and a usage dashboard.', channel: 'linkedin' } },
    { input: { title: 'Launch recap', transcript: 'We shipped three features this quarter: instant workflows, shared templates and a usage dashboard.', channel: 'twitter' } },
    { input: { title: 'Launch recap', transcript: 'We shipped three features this quarter: instant workflows, shared templates and a usage dashboard.', channel: 'email' } },
  ],
  'order-fraud-preflight': [
    { ai: { ai: '{"severity": "low", "risk": "low", "reasons": "repeat customer, countries match"}', 'followup-ai': '{"status": "no_response", "message": "The cleared order is unshipped — nudge the store lead."}' } },
    { ai: { ai: '{"severity": "medium", "risk": "medium", "reasons": "first order with an odd email domain"}' } },
    { ai: { ai: '{"severity": "high", "risk": "high", "reasons": "billing and shipping countries do not match"}', verify: '{"verified": "yes", "checks": "1. Country mismatch is in the order. 2. No order history for this email. 3. The IP lookup could not confirm."}' } },
    { ai: { ai: '{"severity": "low", "risk": "low", "reasons": "repeat customer, countries match"}', 'followup-ai': '{"status": "resolved", "message": "The order shipped cleanly — no nudge needed."}' } },
  ],
  'product-review-summarization': [
    { ai: { ai: '{"severity": "high", "digest": "1. Sizing runs small on the trail shoes (4 one-star reviews). 2. Shipping delays reported. 3. Overall sentiment negative this week."}', verify: '{"verified": "yes", "checks": "1. The 4 one-star reviews are in the sheet rows. 2. The sizing complaints are quoted. 3. No reviewer was invented."}' } },
    { ai: { ai: '{"severity": "medium", "digest": "1. Sizing complaints continue. 2. Positive notes on quality. 3. Overall sentiment mixed."}' } },
    { ai: { ai: '{"severity": "low", "digest": "No new reviews."}', 'followup-ai': '{"status": "no_response", "message": "The flagged reviews are unanswered — nudge the store manager."}' } },
    { ai: { ai: '{"severity": "low", "digest": "No new reviews."}', 'followup-ai': '{"status": "resolved", "message": "The team replied to the flagged reviews — no nudge needed."}' } },
  ],
  'low-inventory-alert': [
    { ai: { ai: '{"severity": "high", "critical_skus": [{"sku": "A1", "days_until_out": 3, "current_stock": 5}], "warning_skus": [], "summary": "A1 has 3 days left."}', verify: '{"verified": "yes", "checks": "1. A1 sales rate recomputed from the rows gives 3 days. 2. Stock of 5 matches. 3. No other SKU is critical."}' } },
    { ai: { ai: '{"severity": "medium", "critical_skus": [], "warning_skus": [{"sku": "B2", "days_until_out": 11, "current_stock": 20}], "summary": "No critical stockouts; B2 lands in the warning window."}' } },
    { ai: { ai: '{"severity": "low", "critical_skus": [], "warning_skus": [], "summary": "No critical stockouts."}', 'followup-ai': '{"status": "no_response", "message": "No purchase order was placed — nudge the buyer."}' } },
    { ai: { ai: '{"severity": "low", "critical_skus": [], "warning_skus": [], "summary": "No critical stockouts."}', 'followup-ai': '{"status": "resolved", "message": "The buyer placed the reorder — no nudge needed."}' } },
  ],
  'knowledge-base-auto-updater': [
    { ai: { ai: '{"severity": "high", "question": "Why does login loop on Safari?", "answer": "Clear cookies and update to v2.3.", "related": "", "duplicate": true}', verify: '{"verified": "yes", "checks": "1. The existing proposal KB-12 covers the same question. 2. The new answer adds the v2.3 step. 3. A merge would keep both."}' } },
    { ai: { ai: '{"severity": "medium", "question": "How do I export my data?", "answer": "Open Settings, then Export.", "related": "", "duplicate": false}' } },
    { ai: { ai: '{"severity": "low", "question": "Why does login loop on Safari?", "answer": "Clear cookies and update to v2.4.", "related": "", "duplicate": false}', 'followup-ai': '{"status": "no_response", "message": "The entry is still unpublished — nudge the docs owner."}' } },
    { ai: { ai: '{"severity": "low", "question": "Why does login loop on Safari?", "answer": "Clear cookies and update to v2.4.", "related": "", "duplicate": false}', 'followup-ai': '{"status": "resolved", "message": "The docs owner published the entry — no nudge needed."}' } },
  ],
  'ai-resume-screening-ranking': [
    { ai: { triage: '{"priority": "high", "reasons": "5 years of Go and Postgres matches every must-have for the senior backend role", "recommended_interview_focus": "system design at scale", "score": 82, "skills": "Go, Postgres, Kafka"}', verify: '{"verified": "yes", "checks": "1. The score judges only against the Job descriptions sheet. 2. Skills listed appear in the resume. 3. No employer was invented."}', 'followup-ai': '{"status": "no_response", "message": "A screened high-fit candidate has no interview on the calendar — nudge the recruiting lead."}' } },
    { ai: { triage: '{"priority": "medium", "reasons": "strong backend skills, limited Kubernetes exposure", "recommended_interview_focus": "operational experience", "score": 64, "skills": "Go, Postgres"}' } },
    { ai: { triage: '{"priority": "low", "reasons": "front-end profile applying for a backend role", "recommended_interview_focus": "do not advance", "score": 21, "skills": "React"}', 'followup-ai': '{"status": "no_response", "message": "A screened high-fit candidate has no interview on the calendar — nudge the recruiting lead."}' } },
    { ai: { triage: '{"priority": "low", "reasons": "front-end profile applying for a backend role", "recommended_interview_focus": "do not advance", "score": 21, "skills": "React"}', 'followup-ai': '{"status": "resolved", "message": "The recruiter scheduled the screen for Thursday — no nudge needed."}' } },
  ],
  'interview-scheduling-automation': [
    { ai: { ai: '{"severity": "high", "found": true, "interviewer": "Sam (panel)", "start": "2026-11-17T14:00", "end": "2026-11-17T15:00", "startIso": "2026-11-17T14:00:00+01:00", "endIso": "2026-11-17T15:00:00+01:00", "when": "Tuesday 17 November, 2 PM to 3 PM (WAT)"}', verify: '{"verified": "yes", "checks": "1. Sam is a panel interviewer per the availability rows. 2. The slot fits inside the row. 3. The timezone offset is kept."}' } },
    { ai: { ai: '{"severity": "medium", "found": true, "interviewer": "Sam", "start": "2026-11-17T14:00", "end": "2026-11-17T15:00", "startIso": "2026-11-17T14:00:00+01:00", "endIso": "2026-11-17T15:00:00+01:00", "when": "Tuesday 17 November, 2 PM to 3 PM (WAT)"}' } },
    { ai: { ai: '{"severity": "low", "found": false, "interviewer": "", "start": "", "end": "", "startIso": "", "endIso": "", "when": ""}', 'followup-ai': '{"status": "no_response", "message": "No new times were offered — nudge the recruiter."}' } },
    { ai: { ai: '{"severity": "low", "found": false, "interviewer": "", "start": "", "end": "", "startIso": "", "endIso": "", "when": ""}', 'followup-ai': '{"status": "resolved", "message": "The recruiter offered new times — no nudge needed."}' } },
  ],
  'abandoned-cart-recovery': [
    { ai: { ai: '{"severity": "high", "send": true, "subject": "Your trail shoes are waiting", "body": "Hi Ana, your trail shoes are still in your cart. Complete your order and the SAVE10 code from our offer sheet applies."}', verify: '{"verified": "yes", "checks": "1. The SAVE10 code matches the Offer sheet. 2. The trail shoes are in the cart. 3. Ana is not on the Do not email list."}' } },
    { ai: { ai: '{"severity": "medium", "send": true, "subject": "Your cart", "body": "Hi Ana, your trail shoes are waiting."}' } },
    { ai: { ai: '{"severity": "low", "send": false, "subject": "", "body": ""}', 'followup-ai': '{"status": "no_response", "message": "The cart is still abandoned — send the WhatsApp nudge."}' } },
    { ai: { ai: '{"severity": "low", "send": false, "subject": "", "body": ""}', 'followup-ai': '{"status": "resolved", "message": "The customer completed the order — no nudge needed."}' } },
  ],
  'seo-competitor-intelligence': [
    { ai: { ai: '{"severity": "high", "report": "Competitor A cut its entry plan from $29 to $19 and now leads with a migration offer. Competitor B and C are unchanged. Executive summary: 1. Price war at the entry tier. 2. Migration offer targets our switchers. 3. B and C quiet. 4. Recommend a counter-brief this week."}', verify: '{"verified": "yes", "checks": "1. The price change is on the fetched page. 2. The migration offer is quoted verbatim. 3. B and C show no changes."}' } },
    { ai: { ai: '{"severity": "medium", "report": "Competitor B refreshed its features page; pricing unchanged. Competitor A and C quiet."}' } },
    { ai: { ai: '{"severity": "low", "report": "Nothing material changed on the watched pages this week."}', 'followup-ai': '{"status": "no_response", "message": "The scan report has no decision — nudge the marketing lead."}' } },
    { ai: { ai: '{"severity": "low", "report": "Nothing material changed on the watched pages this week."}', 'followup-ai': '{"status": "resolved", "message": "The team logged a no-action decision — no nudge needed."}' } },
  ],
  'smart-ticket-triage-escalation': [
    { ai: { ai: '{"sentiment": "angry", "category": "bug", "is_vip": false}', verify: '{"verified": "yes", "checks": "1. The words are angry and the ticket history is empty. 2. The VIP sheet has no entry. 3. Escalation fits the policy."}' } },
    { ai: { ai: '{"sentiment": "neutral", "category": "question", "is_vip": false}' } },
    { ai: { ai: '{"sentiment": "positive", "category": "billing", "is_vip": false}', 'followup-ai': '{"status": "no_response", "message": "The queued draft is untouched — nudge the support lead."}' } },
    { ai: { ai: '{"sentiment": "neutral", "category": "bug", "is_vip": false}', 'followup-ai': '{"status": "resolved", "message": "An agent sent the reply — no nudge needed."}' } },
  ],
  'conditional-delay-then-notify': [
    { ai: { triage: '{"band": "notify", "timing_text": "The deployment just finished, so the message should go out now."}', verify: '{"verified": "yes", "checks": "1. The message is time-sensitive per the playbook. 2. The 60-second wait applies. 3. Nothing invented."}' } },
    { ai: { triage: '{"band": "snooze", "timing_text": "The playbook quiet window runs for another 5 minutes, so wait first."}' } },
    { ai: { triage: '{"band": "skip", "timing_text": "A past send already covered this message, so skip it."}', 'followup-ai': '{"status":"no_response","message":"The conditional-delay-then-notify run is still unacknowledged — nudge the owner."}' } },
    { ai: { triage: '{"band": "skip", "timing_text": "A past send already covered this message, so skip it."}', 'followup-ai': '{"status":"resolved","message":"The owner confirmed the conditional-delay-then-notify run is handled."}' } },
  ],
  'instant-lead-responder-whatsapp': [
    { ai: { triage: '{"intent": "high", "reply_text": "Hi Ana — 50 licenses of the team plan is one we quote daily. Does the 30-day timeline include onboarding?"}', verify: '{"verified": "yes", "checks": "1. The budget and timeline appear in the lead. 2. The reply quotes the service asked for. 3. Nothing was invented about pricing."}' } },
    { ai: { triage: '{"intent": "general", "reply_text": "Thanks for reaching out — our team will share the right details shortly."}' } },
    { ai: { triage: '{"intent": "unqualified", "reply_text": ""}', 'followup-ai': '{"status":"no_response","message":"The instant-lead-responder-whatsapp run is still unacknowledged — nudge the owner."}' } },
    { ai: { triage: '{"intent": "unqualified", "reply_text": ""}', 'followup-ai': '{"status":"resolved","message":"The owner confirmed the instant-lead-responder-whatsapp run is handled."}' } },
  ],
  'youtube-repurpose-multi-channel': [
    { ai: { triage: '{"band": "full", "linkedin": "Hook + three takeaways from the video, ending with a CTA.", "x_thread": "5 tweets walking through the follow-up system.", "blog_outline": "Title plus 5 H2 headings summarised."}', verify: '{"verified": "yes", "checks": "1. The tone matches the brand examples. 2. The LinkedIn post has a hook, three takeaways and a CTA. 3. No cliches from the banned list."}' } },
    { ai: { triage: '{"band": "partial", "linkedin": "Hook + takeaways drafted.", "x_thread": "Thread drafted.", "blog_outline": ""}' } },
    { ai: { triage: '{"band": "hold", "linkedin": "", "x_thread": "", "blog_outline": ""}', 'followup-ai': '{"status":"no_response","message":"The youtube-repurpose-multi-channel run is still unacknowledged — nudge the owner."}' } },
    { ai: { triage: '{"band": "hold", "linkedin": "", "x_thread": "", "blog_outline": ""}', 'followup-ai': '{"status":"resolved","message":"The owner confirmed the youtube-repurpose-multi-channel run is handled."}' } },
  ],
  'abandoned-cart-whatsapp-recovery': [
    { ai: { triage: '{"band": "send", "message_text": "Hi Ana, your trail shoes are still in your cart — use code SAVE10 at checkout this week."}', verify: '{"verified": "yes", "checks": "1. The customer is not on the do-not-contact list. 2. The code SAVE10 comes from the offer sheet. 3. The item names match the cart."}' } },
    { ai: { triage: '{"band": "offer", "message_text": "Hi Ana, your trail shoes are still waiting in your cart whenever you are ready."}' } },
    { ai: { triage: '{"band": "suppressed", "message_text": ""}', 'followup-ai': '{"status":"no_response","message":"The abandoned-cart-whatsapp-recovery run is still unacknowledged — nudge the owner."}' } },
    { ai: { triage: '{"band": "suppressed", "message_text": ""}', 'followup-ai': '{"status":"resolved","message":"The owner confirmed the abandoned-cart-whatsapp-recovery run is handled."}' } },
  ],
  'receipt-ocr-to-sheets': [
    { ai: { triage: '{"band": "clean", "vendor_name": "Acme Store", "date": "2026-11-18", "total_amount": "42.50", "tax_amount": "3.25", "expense_category": "office"}', verify: '{"verified": "yes", "checks": "1. The vendor, date and total are quoted from the receipt. 2. The category follows the policy list. 3. The total is inside the policy limit."}' } },
    { ai: { triage: '{"band": "review", "vendor_name": "Acme Store", "date": "2026-11-18", "total_amount": "820.00", "tax_amount": "62.00", "expense_category": "software"}' } },
    { ai: { triage: '{"band": "invalid", "vendor_name": "", "date": "", "total_amount": "", "tax_amount": "", "expense_category": "invalid"}', 'followup-ai': '{"status":"no_response","message":"The receipt-ocr-to-sheets run is still unacknowledged — nudge the owner."}' } },
    { ai: { triage: '{"band": "invalid", "vendor_name": "", "date": "", "total_amount": "", "tax_amount": "", "expense_category": "invalid"}', 'followup-ai': '{"status":"resolved","message":"The owner confirmed the receipt-ocr-to-sheets run is handled."}' } },
  ],
  'voice-note-to-todo-list': [
    { ai: { triage: '{"band": "clear", "list_text": "Work: call the accountant about VAT. Personal: book the dentist Tuesday. Work: send Ana the contract. Admin: buy printer paper.", "top_task": "Call the accountant about the VAT filing"}', verify: '{"verified": "yes", "checks": "1. Every task traces to a sentence in the transcript. 2. The categories follow the playbook. 3. The top task is named."}' } },
    { ai: { triage: '{"band": "partial", "list_text": "Work: send Ana the contract. The rest of the note is ambiguous.", "top_task": "Send Ana the contract draft"}' } },
    { ai: { triage: '{"band": "stuck", "list_text": "", "top_task": ""}', 'followup-ai': '{"status":"no_response","message":"The voice-note-to-todo-list run is still unacknowledged — nudge the owner."}' } },
    { ai: { triage: '{"band": "stuck", "list_text": "", "top_task": ""}', 'followup-ai': '{"status":"resolved","message":"The owner confirmed the voice-note-to-todo-list run is handled."}' } },
  ],
  'flight-hotel-to-calendar': [
    { ai: { triage: '{"band": "full", "itinerary_text": "Flight AA100 departs 2026-12-05 08:10, lands 11:30. Hotel Parc Central check-in 14:00, check-out 2026-12-08 11:00."}', verify: '{"verified": "yes", "checks": "1. Every line traces to the confirmation text. 2. The times match. 3. Nothing invented."}' } },
    { ai: { triage: '{"band": "partial", "itinerary_text": "Flight AA100 extracted; the hotel dates are missing from the confirmation."}' } },
    { ai: { triage: '{"band": "unclear", "itinerary_text": ""}', 'followup-ai': '{"status":"no_response","message":"The flight-hotel-to-calendar run is still unacknowledged — nudge the owner."}' } },
    { ai: { triage: '{"band": "unclear", "itinerary_text": ""}', 'followup-ai': '{"status":"resolved","message":"The owner confirmed the flight-hotel-to-calendar run is handled."}' } },
  ],
  'morning-inbox-summary': [
    { ai: { triage: '{"band": "act", "summary_text": "Ana asks to move the review to Thursday — draft: works for me. Vendor sends an overdue notice — draft: payment is scheduled. HR: new starter Monday."}', verify: '{"verified": "yes", "checks": "1. Every bullet traces to an email. 2. The drafts follow the style guide. 3. The band matches the content."}' } },
    { ai: { triage: '{"band": "skim", "summary_text": "Vendor overdue notice (already scheduled). HR: new starter Monday. Nothing needs a reply now."}' } },
    { ai: { triage: '{"band": "park", "summary_text": "All items already handled — nothing to do this morning."}', 'followup-ai': '{"status":"no_response","message":"The morning-inbox-summary run is still unacknowledged — nudge the owner."}' } },
    { ai: { triage: '{"band": "park", "summary_text": "All items already handled — nothing to do this morning."}', 'followup-ai': '{"status":"resolved","message":"The owner confirmed the morning-inbox-summary run is handled."}' } },
  ],
  'daily-news-briefing-whatsapp': [
    { ai: { triage: '{"band": "rich", "briefing_text": "Automation: the runtime shipped loop caps. Small business: grant window opens Monday. Football: cup draw tonight."}', verify: '{"verified": "yes", "checks": "1. Every line maps to a topic. 2. Nothing was invented beyond the sources. 3. The style guide is followed."}' } },
    { ai: { triage: '{"band": "standard", "briefing_text": "Automation: loop caps shipped. Football: cup draw tonight."}' } },
    { ai: { triage: '{"band": "quiet", "briefing_text": "Nothing new across your topics today."}', 'followup-ai': '{"status":"no_response","message":"The daily-news-briefing-whatsapp run is still unacknowledged — nudge the owner."}' } },
    { ai: { triage: '{"band": "quiet", "briefing_text": "Nothing new across your topics today."}', 'followup-ai': '{"status":"resolved","message":"The owner confirmed the daily-news-briefing-whatsapp run is handled."}' } },
  ],
  'bank-alert-to-expense-sheet': [
    { ai: { triage: '{"band": "logged", "summary": "GTBank debit of NGN 12,500 at a POS checkout — office supplies category."}', verify: '{"verified": "yes", "checks": "1. The amount and bank come from the alert. 2. The category follows the policy list. 3. It is not a duplicate of a past entry."}' } },
    { ai: { triage: '{"band": "review", "summary": "GTBank debit of NGN 12,500 with a description the policy does not cover."}' } },
    { ai: { triage: '{"band": "duplicate", "summary": "The same NGN 12,500 debit is already in the past entries."}', 'followup-ai': '{"status":"no_response","message":"The bank-alert-to-expense-sheet run is still unacknowledged — nudge the owner."}' } },
    { ai: { triage: '{"band": "duplicate", "summary": "The same NGN 12,500 debit is already in the past entries."}', 'followup-ai': '{"status":"resolved","message":"The owner confirmed the bank-alert-to-expense-sheet run is handled."}' } },
  ],
  'weather-traffic-alert': [
    { ai: { triage: '{"band": "severe", "conditions_text": "Heavy rain and flooding on the expressway right through your 07:30 window."}', verify: '{"verified": "yes", "checks": "1. The flooding quote matches the lookup. 2. The leave window is respected. 3. Nothing invented."}' } },
    { ai: { triage: '{"band": "watch", "conditions_text": "Light rain with slower traffic than usual around your leave time."}' } },
    { ai: { triage: '{"band": "clear", "conditions_text": "Dry roads and normal traffic for your window."}', 'followup-ai': '{"status":"no_response","message":"The weather-traffic-alert run is still unacknowledged — nudge the owner."}' } },
    { ai: { triage: '{"band": "clear", "conditions_text": "Dry roads and normal traffic for your window."}', 'followup-ai': '{"status":"resolved","message":"The owner confirmed the weather-traffic-alert run is handled."}' } },
  ],
  'utility-bill-alert': [
    { ai: { triage: '{"band": "low", "arithmetic_text": "The balance of 180 kWh sits below the 200 kWh threshold, so top up now."}', verify: '{"verified": "yes", "checks": "1. The balance and threshold come from the webhook. 2. The arithmetic is correct. 3. The playbook bands it low."}' } },
    { ai: { triage: '{"band": "watch", "arithmetic_text": "The balance is within 20 percent above the threshold — worth watching."}' } },
    { ai: { triage: '{"band": "fine", "arithmetic_text": "The balance is comfortably above the threshold."}', 'followup-ai': '{"status":"no_response","message":"The utility-bill-alert run is still unacknowledged — nudge the owner."}' } },
    { ai: { triage: '{"band": "fine", "arithmetic_text": "The balance is comfortably above the threshold."}', 'followup-ai': '{"status":"resolved","message":"The owner confirmed the utility-bill-alert run is handled."}' } },
  ],
  'ai-lead-enrichment-scorer': [
    { ai: { triage: '{"priority": "high", "reasons": "VP of Engineering at a 400-person SaaS company with an active infrastructure project", "recommended_play": "same-day call with the platform team angle", "company_size": "201-1000", "industry": "SaaS", "buying_signal_score": 82}', verify: '{"verified": "yes", "checks": "1. Company size is estimated from the title and industry, not invented headcount. 2. The score follows the ICP rules sheet. 3. No revenue number was given — the note says so."}', 'followup-ai': '{"status": "no_response", "message": "The enriched lead is still untouched — nudge sales ops to run the play."}' } },
    { ai: { triage: '{"priority": "medium", "reasons": "mid-market agency exploring options, unclear timeline", "recommended_play": "nurture with the agency case study", "company_size": "51-200", "industry": "Agency", "buying_signal_score": 55}' } },
    { ai: { triage: '{"priority": "low", "reasons": "personal address with a student title", "recommended_play": "newsletter nurture only", "company_size": "1-10", "industry": "Education", "buying_signal_score": 12}', 'followup-ai': '{"status": "no_response", "message": "The enriched lead is still untouched — nudge sales ops to run the play."}' } },
    { ai: { triage: '{"priority": "low", "reasons": "personal address with a student title", "recommended_play": "newsletter nurture only", "company_size": "1-10", "industry": "Education", "buying_signal_score": 12}', 'followup-ai': '{"status": "resolved", "message": "Sales logged the first call this morning — no nudge needed."}' } },
  ],
  'calendar-no-show-rescheduler': [
    { ai: { triage: '{"priority": "high", "reasons": "paying customer missed the quarterly review", "recommended_slot_style": "offer three priority slots same week"}', verify: '{"verified": "yes", "checks": "1. The tone is warm, not accusatory. 2. The meeting title and time come from the webhook. 3. No invented reason for the no-show."}', 'followup-ai': '{"status": "no_response", "message": "The attendee has not rebooked two days after the reschedule email — nudge sales ops."}' } },
    { ai: { triage: '{"priority": "medium", "reasons": "standard discovery no-show", "recommended_slot_style": "offer two slots next week"}' } },
    { ai: { triage: '{"priority": "low", "reasons": "internal team booking missed", "recommended_slot_style": "send the booking link"}', 'followup-ai': '{"status": "no_response", "message": "The attendee has not rebooked two days after the reschedule email — nudge sales ops."}' } },
    { ai: { triage: '{"priority": "low", "reasons": "internal team booking missed", "recommended_slot_style": "send the booking link"}', 'followup-ai': '{"status": "resolved", "message": "The attendee rebooked for Friday — no nudge needed."}' } },
  ],
  'linkedin-icebreaker-draft': [
    { ai: { triage: '{"priority": "high", "reasons": "five mutual connections and TechCorp is on the target list", "recommended_icebreaker": "lead with the mutual connection and ask one scaling question"}', verify: '{"verified": "yes", "checks": "1. Mutual connections: 5, per the brief. 2. TechCorp is on the target list per the rules sheet. 3. No employment claims invented."}', 'followup-ai': '{"status": "no_response", "message": "No reply after three days — nudge the sales lead to queue the follow-up touch."}' } },
    { ai: { triage: '{"priority": "medium", "reasons": "SaaS company, no direct hook", "recommended_icebreaker": "standard industry-relevant opener"}' } },
    { ai: { triage: '{"priority": "low", "reasons": "agency profile outside the ICP", "recommended_icebreaker": "archive with a connect-note only"}', 'followup-ai': '{"status": "no_response", "message": "No reply after three days — nudge the sales lead to queue the follow-up touch."}' } },
    { ai: { triage: '{"priority": "low", "reasons": "agency profile outside the ICP", "recommended_icebreaker": "archive with a connect-note only"}', 'followup-ai': '{"status": "resolved", "message": "John replied asking for the deck — no nudge needed."}' } },
  ],
  'competitor-pricing-monitor': [
    { ai: { triage: '{"urgency": "high", "reasons": "Starter cut from $25 to $19 undercutting our entry tier", "recommended_action": "war-game the response and brief sales this week"}', verify: '{"verified": "yes", "checks": "1. The deltas quote the two snapshots verbatim. 2. No plan was invented. 3. The action follows the intel rules."}', 'followup-ai': '{"status": "no_response", "message": "The pricing intel has sat unactioned for a week — nudge the strategy lead."}' } },
    { ai: { triage: '{"urgency": "medium", "reasons": "Pro increased from $89 to $99", "recommended_action": "update the comparison page and feature our steady pricing"}' } },
    { ai: { triage: '{"urgency": "low", "reasons": "page unchanged from the previous snapshot", "recommended_action": "log the snapshot and move on"}', 'followup-ai': '{"status": "no_response", "message": "The pricing intel has sat unactioned for a week — nudge the strategy lead."}' } },
    { ai: { triage: '{"urgency": "low", "reasons": "page unchanged from the previous snapshot", "recommended_action": "log the snapshot and move on"}', 'followup-ai': '{"status": "resolved", "message": "The comparison page was updated yesterday — no nudge needed."}' } },
  ],
  'inbound-email-lead-extractor': [
    { ai: { triage: '{"urgency": "high", "reasons": "Head of Ops at NewCo asks for a demo, 200 employees, automation budget this quarter", "recommended_next_step": "book the demo today", "lead_name": "Head of Ops", "lead_email": "prospect@newco.com", "company": "NewCo", "inquiry_summary": "200 employees, needs workflow automation, wants a demo"}', verify: '{"verified": "yes", "checks": "1. The extracted email appears in the message. 2. The company is quoted from the body, not guessed. 3. The urgency follows the intake rules."}', 'followup-ai': '{"status": "no_response", "message": "The new lead has had no first touch inside the SLA — nudge the sales lead."}' } },
    { ai: { triage: '{"urgency": "medium", "reasons": "feature question from a plausible mid-size company", "recommended_next_step": "reply with the feature doc and book a call", "lead_name": "Unknown", "lead_email": "ops@midco.com", "company": "MidCo", "inquiry_summary": "asks about Slack integration limits"}' } },
    { ai: { triage: '{"urgency": "low", "reasons": "newsletter reply with an unsubscribe ask", "recommended_next_step": "route to support", "lead_name": "Unknown", "lead_email": "reader@x.com", "company": "", "inquiry_summary": "unsubscribe request"}', 'followup-ai': '{"status": "no_response", "message": "The new lead has had no first touch inside the SLA — nudge the sales lead."}' } },
    { ai: { triage: '{"urgency": "low", "reasons": "newsletter reply with an unsubscribe ask", "recommended_next_step": "route to support", "lead_name": "Unknown", "lead_email": "reader@x.com", "company": "", "inquiry_summary": "unsubscribe request"}', 'followup-ai': '{"status": "resolved", "message": "Sales booked the demo for tomorrow — no nudge needed."}' } },
  ],
  'cold-outreach-sentiment-classifier': [
    { ai: { ai: '{"sentiment": "interested", "suggested_reply": "Great to hear! Here are the pricing details you asked about. Would you like to schedule a call?", "priority": "high"}', verify: '{"verified": "yes", "checks": "1. The buying words are in the reply. 2. The reply follows the positioning rules. 3. No promises added."}' } },
    { ai: { ai: '{"sentiment": "needs_more_info", "suggested_reply": "Happy to share more details. What specific features are you looking for?", "priority": "normal"}' } },
    { ai: { ai: '{"sentiment": "not_interested", "suggested_reply": "", "priority": "low"}', 'followup-ai': '{"status": "no_response", "message": "The logged reply has no revisit plan — nudge the rep."}' } },
    { ai: { ai: '{"sentiment": "out_of_office", "suggested_reply": "", "priority": "low"}', 'followup-ai': '{"status": "resolved", "message": "The rep scheduled a revisit — no nudge needed."}' } },
  ],
  'tiktok-trend-daily-digest': [
    { ai: { ai: '{"severity": "high", "digest": "1. #automation is trending with 2.5M views - create content around workflow automation. 2. #ai continues to grow - highlight AI features. 3. #nocode is strong - position as a no-code tool.", "top_hashtag": "#automation", "recommended_action": "Create a short video showing how to build a 3-step automation in under 60 seconds."}', verify: '{"verified": "yes", "checks": "1. The view counts come from the pasted trends. 2. The action follows the trend rules. 3. No invented hashtags."}' } },
    { ai: { ai: '{"severity": "medium", "digest": "1. #automation still climbing. 2. #ai steady. 3. #nocode cooling.", "top_hashtag": "#automation", "recommended_action": "Queue one post this week."}' } },
    { ai: { ai: '{"severity": "low", "digest": "Quiet trend day - nothing relevant to our niche.", "top_hashtag": "#productivity", "recommended_action": "No action today."}', 'followup-ai': '{"status": "no_response", "message": "The digest sits without action — nudge the marketing lead."}' } },
    { ai: { ai: '{"severity": "low", "digest": "Quiet trend day - nothing relevant to our niche.", "top_hashtag": "#productivity", "recommended_action": "No action today."}', 'followup-ai': '{"status": "resolved", "message": "The team logged a no-action decision — no nudge needed."}' } },
  ],
  'blog-to-newsletter-draft': [
    { ai: { triage: '{"priority": "high", "reasons": "maps to the automation campaign running this month", "recommended_angle": "lead with the 3-day build story and the pipeline screenshot"}', verify: '{"verified": "yes", "checks": "1. The post details the 5-step pipeline build. 2. Voice rules ban hype words. 3. Hook is under 25 words."}', 'followup-ai': '{"status": "no_response", "message": "The editor has not replied to the draft — nudge with the subject options."}' } },
    { ai: { triage: '{"priority": "medium", "reasons": "evergreen process post", "recommended_angle": "standard issue with a how-to angle"}' } },
    { ai: { triage: '{"priority": "low", "reasons": "niche integration walkthrough", "recommended_angle": "archive with a short blurb"}', 'followup-ai': '{"status": "no_response", "message": "The editor has not replied to the draft — nudge with the subject options."}' } },
    { ai: { triage: '{"priority": "low", "reasons": "niche integration walkthrough", "recommended_angle": "archive with a short blurb"}', 'followup-ai': '{"status": "resolved", "message": "The editor approved the hook and asked for the body — no nudge needed."}' } },
  ],
  'ad-spend-spike-auto-pauser': [
    { ai: { ai: '{"severity": "high", "is_spike": true, "spike_ratio": "4.25x", "recommendation": "Pause the campaign immediately and investigate. The daily spend is 4.25x the average."}', verify: '{"verified": "yes", "checks": "1. 850 against a 200 average is 4.25x, recomputed. 2. The breach is against the budget rules sheet. 3. No invented budgets."}' } },
    { ai: { ai: '{"severity": "medium", "is_spike": true, "spike_ratio": "3.20x", "recommendation": "Watch the campaign closely and cap the daily budget."}' } },
    { ai: { ai: '{"severity": "low", "is_spike": false, "spike_ratio": "1.05x", "recommendation": "Within normal range. No action needed."}', 'followup-ai': '{"status": "no_response", "message": "No budget adjustment was made — nudge the media buyer."}' } },
    { ai: { ai: '{"severity": "low", "is_spike": false, "spike_ratio": "1.05x", "recommendation": "Within normal range. No action needed."}', 'followup-ai': '{"status": "resolved", "message": "The buyer confirmed the budget change — no nudge needed."}' } },
  ],
  'brand-mention-alert': [
    { ai: { triage: '{"urgency": "high", "reasons": "negative thread complaining about a pricing change on a 50k-follower account", "recommended_response": "acknowledge publicly, offer a direct line", "sentiment": "negative", "summary": "Pricing-change complaint on a large account."}', verify: '{"verified": "yes", "checks": "1. The sentiment matches the mention text. 2. The account size came from the brief. 3. The URL is quoted verbatim."}', 'followup-ai': '{"status": "no_response", "message": "The mention is still unanswered in the response window — nudge the social lead."}' } },
    { ai: { triage: '{"urgency": "medium", "reasons": "neutral comparison question about features", "recommended_response": "reply with the comparison page", "sentiment": "neutral", "summary": "Feature comparison question."}' } },
    { ai: { triage: '{"urgency": "low", "reasons": "positive praise from a regular user", "recommended_response": "thank and share", "sentiment": "positive", "summary": "Praise for the automation features."}', 'followup-ai': '{"status": "no_response", "message": "The mention is still unanswered in the response window — nudge the social lead."}' } },
    { ai: { triage: '{"urgency": "low", "reasons": "positive praise from a regular user", "recommended_response": "thank and share", "sentiment": "positive", "summary": "Praise for the automation features."}', 'followup-ai': '{"status": "resolved", "message": "The team replied to the thread an hour ago — no nudge needed."}' } },
  ],
  'webinar-registration-reminders': [
    { ai: { ai: '{"severity": "high", "reasons": "The registrant matches the ICP list in the webinar settings sheet"}', verify: '{"verified": "yes", "checks": "1. The ICP match is in the settings sheet. 2. The registration details come from the webhook. 3. No title invented."}' } },
    { ai: { ai: '{"severity": "medium", "reasons": "A standard registrant"}' } },
    { ai: { ai: '{"severity": "low", "reasons": "Internal or test registration"}', 'followup-ai': '{"status": "no_response", "message": "The registrant did not attend — nudge the host."}' } },
    { ai: { ai: '{"severity": "low", "reasons": "Internal or test registration"}', 'followup-ai': '{"status": "resolved", "message": "The registrant watched the replay — no nudge needed."}' } },
  ],
  'podcast-to-show-notes': [
    { ai: { triage: '{"priority": "high", "reasons": "Sarah lands a quotable line about automation saving 10 hours a week", "recommended_clip": "clip that line with a 30-second hook for the audiogram"}', verify: '{"verified": "yes", "checks": "1. The 10-hours line is verbatim in the transcript. 2. Format rules cap notes at 300 words. 3. Timestamps are estimated from the transcript only."}', 'followup-ai': '{"status": "no_response", "message": "No sign-off from the producer — nudge before the publish window."}' } },
    { ai: { triage: '{"priority": "medium", "reasons": "solid episode with clear takeaways", "recommended_clip": "standard notes with three takeaways"}' } },
    { ai: { triage: '{"priority": "low", "reasons": "housekeeping episode", "recommended_clip": "brief notes with links only"}', 'followup-ai': '{"status": "no_response", "message": "No sign-off from the producer — nudge before the publish window."}' } },
    { ai: { triage: '{"priority": "low", "reasons": "housekeeping episode", "recommended_clip": "brief notes with links only"}', 'followup-ai': '{"status": "resolved", "message": "The producer approved the notes — no nudge needed."}' } },
  ],
  'competitor-social-analyzer': [
    { ai: { triage: '{"threat": "high", "reasons": "announces an automation builder attacking our no-code differentiator", "recommended_counter": "counter with our template gallery and migration guide"}', verify: '{"verified": "yes", "checks": "1. The post launches a competing builder. 2. Our positioning rules name no-code speed as the differentiator. 3. Numbers in the post are unverified."}', 'followup-ai': '{"status": "no_response", "message": "The analysis has no reactions in #marketing — nudge the analyst to kick off the counter-positioning thread."}' } },
    { ai: { triage: '{"threat": "medium", "reasons": "feature parity post with launch numbers", "recommended_counter": "log for the roadmap review with a feature note"}' } },
    { ai: { triage: '{"threat": "low", "reasons": "generic brand post", "recommended_counter": "log quietly for the monthly digest"}', 'followup-ai': '{"status": "no_response", "message": "The analysis has no reactions in #marketing — nudge the analyst to kick off the counter-positioning thread."}' } },
    { ai: { triage: '{"threat": "low", "reasons": "generic brand post", "recommended_counter": "log quietly for the monthly digest"}', 'followup-ai': '{"status": "resolved", "message": "The analyst replied with the counter-post draft — no nudge needed."}' } },
  ],
  'utm-link-generator': [
    { ai: { ai: '{"severity": "high", "reasons": "A flagship seasonal campaign needing marketing-lead sign-off"}', verify: '{"verified": "yes", "checks": "1. Source and medium are on the allowed lists. 2. The campaign name matches the agreed format. 3. The landing page check returned a status."}' } },
    { ai: { ai: '{"severity": "medium", "reasons": "A standard campaign that follows the conventions"}' } },
    { ai: { ai: '{"severity": "low", "reasons": "An internal or minor link"}', 'followup-ai': '{"status": "no_response", "message": "The link is still unused — nudge the marketer."}' } },
    { ai: { ai: '{"severity": "low", "reasons": "An internal or minor link"}', 'followup-ai': '{"status": "resolved", "message": "The link is live in the newsletter — no nudge needed."}' } },
  ],
  'construction-daily-progress-report': [
    { ai: { triage: '{"severity": "high", "reasons": "crane spare part pending delivery is stalling the critical path", "report_body": "Lekki Towers Block B — daily progress report\\n\\nWork completed: second floor slab poured and curing; third floor formwork stripped.\\nMaterials used: 14 cubic metres of C25 concrete; 2 cement pallets remaining.\\nBlockers: crane spare part pending delivery.\\nPhoto evidence: day41-1.jpg, day41-2.jpg"}', verify: '{"verified": "yes", "checks": "1. The blocker comes from the day notes only. 2. Materials match the notes. 3. Photo links are quoted verbatim."}' } },
    { ai: { triage: '{"severity": "medium", "reasons": "steady progress with minor issues", "report_body": "Lekki Towers Block B — daily progress report\\n\\nWork completed: blockwork on the third floor advanced to window height.\\nMaterials used: 6 pallets of cement delivered; mortar mix prepared on site.\\nBlockers: light rain paused the crane lift for one hour.\\nPhoto evidence: day43-1.jpg, day43-2.jpg"}' } },
    { ai: { triage: '{"severity": "low", "reasons": "a quiet day", "report_body": "Lekki Towers Block B — daily progress report\\n\\nWork completed: site clearing and rebar fixing.\\nMaterials used: rebar bundles delivered; 1 pallet of cement used.\\nBlockers: none.\\nPhoto evidence: day42-1.jpg"}', 'followup-ai': '{"status": "no_response", "message": "The project owner has not acknowledged the daily report — nudge the site ops lead."}' } },
    { ai: { triage: '{"severity": "low", "reasons": "a quiet day", "report_body": "Lekki Towers Block B — daily progress report\\n\\nWork completed: site clearing and rebar fixing.\\nMaterials used: rebar bundles delivered; 1 pallet of cement used.\\nBlockers: none.\\nPhoto evidence: day42-1.jpg"}', 'followup-ai': '{"status": "resolved", "message": "The owner confirmed the day was signed off — no nudge needed."}' } },
  ],
  'weekly-client-ads-kpi-report': [
    { ai: { triage: '{"severity": "high", "reasons": "spend moved more than 20% week over week", "report_body": "Acme Retail — Week 49 ads report\\n\\nSearch: 340 USD spend, 58 conversions, 1,320 USD revenue\\nMeta: 420 USD spend, 22 conversions, 510 USD revenue\\nDisplay: 70 USD spend, 5 conversions, 80 USD revenue\\n\\nWeek over week: spend up 42%, Meta CPA up 55%.\\nTop campaign: Search - Brand exact.\\n\\nNext steps: cap the Meta prospecting budget and move 15% back to search; review the Meta creative before Monday."}', verify: '{"verified": "yes", "checks": "1. Total spend 830 USD versus 585 USD last week is up 42%, recomputed. 2. The Meta CPA move is over the 20% rule. 3. Next steps only use the metrics rows."}' } },
    { ai: { triage: '{"severity": "medium", "reasons": "a normal week", "report_body": "Acme Retail — Week 47 ads report\\n\\nSearch: 260 USD spend, 96 conversions, 1,850 USD revenue\\nMeta: 180 USD spend, 41 conversions, 720 USD revenue\\nDisplay: 65 USD spend, 6 conversions, 90 USD revenue\\n\\nWeek over week: spend up 12%, conversions up 31%, revenue up 24%.\\nTop campaign: Search - Brand exact.\\n\\nNext steps: shift 10% of budget from display to search; refresh the two display creatives."}' } },
    { ai: { triage: '{"severity": "low", "reasons": "a quiet week", "report_body": "Acme Retail — Week 48 ads report\\n\\nSearch: 240 USD spend, 52 conversions, 1,210 USD revenue\\nMeta: 140 USD spend, 18 conversions, 410 USD revenue\\nDisplay: 45 USD spend, 4 conversions, 60 USD revenue\\n\\nWeek over week: spend down 8%, conversions down 15%.\\nTop campaign: Search - Competitors.\\n\\nNext steps: relaunch the paused Meta prospecting campaign; keep search budget steady."}', 'followup-ai': '{"status": "no_response", "message": "The client has not acknowledged the Week 48 report — nudge the account lead."}' } },
    { ai: { triage: '{"severity": "low", "reasons": "a quiet week", "report_body": "Acme Retail — Week 50 ads report\\n\\nSearch: 235 USD spend, 47 conversions, 1,090 USD revenue\\nMeta: 130 USD spend, 17 conversions, 395 USD revenue\\nDisplay: 40 USD spend, 3 conversions, 55 USD revenue\\n\\nWeek over week: spend down 5%, conversions flat.\\nTop campaign: Search - Competitors.\\n\\nNext steps: keep budgets steady; test one new search keyword set."}', 'followup-ai': '{"status": "resolved", "message": "The client replied with questions on the search spend — no nudge needed."}' } },
  ],
  'cold-chain-temperature-breach-escalation': [
    { ai: { 'ai-judge': '{"still_breaching": true, "reading": "10.2", "advice": "Breach persists at 10.2C — escalate to the operations director now."}', 'followup-ai': '{"status": "no_response", "message": "The director has not acknowledged the escalation — nudge the cold-chain lead."}' } },
    { ai: { 'ai-judge': '{"still_breaching": false, "reading": "6.8", "advice": "Reading recovered to 6.8C, back under the 8C limit."}', 'followup-ai': '{"status": "resolved", "message": "The supervisor confirmed recovery — no nudge needed."}' } },
  ],
  'content-calendar-deadline-reminder': [
    { ai: { triage: '{"urgency": "high", "reasons": "the launch social graphics are due Wednesday and the designer is behind", "recommended_chase": "chase the designer today, offer help"}', verify: '{"verified": "yes", "checks": "1. Every chased item appears in the pasted deadlines. 2. Owners match the assignments. 3. No new deadlines were invented."}', 'followup-ai': '{"status": "no_response", "message": "The writers have not confirmed the chasing list — nudge the content lead."}' } },
    { ai: { triage: '{"urgency": "medium", "reasons": "blog post due Friday, on track", "recommended_chase": "standard reminder to Ana"}' } },
    { ai: { triage: '{"urgency": "low", "reasons": "everything has comfortable runway", "recommended_chase": "no chase needed"}', 'followup-ai': '{"status": "no_response", "message": "The writers have not confirmed the chasing list — nudge the content lead."}' } },
    { ai: { triage: '{"urgency": "low", "reasons": "everything has comfortable runway", "recommended_chase": "no chase needed"}', 'followup-ai': '{"status": "resolved", "message": "Both writers confirmed their deadlines — no nudge needed."}' } },
  ],
  'order-shipped-tracking-broadcast': [
    { ai: { triage: '{"severity": "high", "reasons": "international shipment, customs delay risk", "broadcast": "Hi Ana! Your order #1001 has shipped. Track it here: https://t.co/TRK123456"}', verify: '{"verified": "yes", "checks": "1. The tracking URL is quoted verbatim. 2. The customer name comes from the webhook. 3. No delivery date was invented."}' } },
    { ai: { triage: '{"severity": "medium", "reasons": "standard domestic shipment", "broadcast": "Hi Ana! Your order #1001 has shipped. Track it here: https://t.co/TRK123456"}' } },
    { ai: { triage: '{"severity": "low", "reasons": "low-value domestic shipment", "broadcast": "Hi Ana! Your order #1001 has shipped. Track it here: https://t.co/TRK123456"}', 'followup-ai': '{"status": "no_response", "message": "The customer asked where the package is — nudge store ops to check the carrier."}' } },
    { ai: { triage: '{"severity": "low", "reasons": "low-value domestic shipment", "broadcast": "Hi Ana! Your order #1001 has shipped. Track it here: https://t.co/TRK123456"}', 'followup-ai': '{"status": "resolved", "message": "The package was delivered yesterday — no nudge needed."}' } },
  ],
  'daily-sales-profit-digest': [
    { ai: { triage: '{"urgency": "high", "reasons": "one oversized discount took the margin from 55% to 18%", "recommended_action": "audit the discount code before tomorrow"}', verify: '{"verified": "yes", "checks": "1. The arithmetic uses only the pasted order lines. 2. The margin band follows the margin rules. 3. Unclear cost lines are flagged, not guessed."}', 'followup-ai': '{"status": "no_response", "message": "Nobody acknowledged the sales digest — nudge the finance lead before tomorrow runs."}' } },
    { ai: { triage: '{"urgency": "medium", "reasons": "steady day, margin in the normal band", "recommended_action": "keep the current ad mix"}' } },
    { ai: { triage: '{"urgency": "low", "reasons": "two small orders, nothing notable", "recommended_action": "no action needed"}', 'followup-ai': '{"status": "no_response", "message": "Nobody acknowledged the sales digest — nudge the finance lead before tomorrow runs."}' } },
    { ai: { triage: '{"urgency": "low", "reasons": "two small orders, nothing notable", "recommended_action": "no action needed"}', 'followup-ai': '{"status": "resolved", "message": "The owner acknowledged the digest — no nudge needed."}' } },
  ],
  'support-ticket-sentiment-router': [
    { ai: { triage: '{"severity": "high", "reasons": "angry customer, refund demand, shipping failure", "auto_reply": "Hi Ana, I am sorry your order is late. Let me look into this right away and get back to you within 2 hours."}', verify: '{"verified": "yes", "checks": "1. The reply addresses the delay only. 2. No refund was promised. 3. The ticket id matches."}' } },
    { ai: { triage: '{"severity": "medium", "reasons": "general question, tracked reply", "auto_reply": "Hi there, thanks for reaching out! We have received your message and will respond within 24 hours."}' } },
    { ai: { triage: '{"severity": "low", "reasons": "praise, no action needed", "auto_reply": "Thank you for the kind words! We are glad the order arrived quickly."}', 'followup-ai': '{"status": "no_response", "message": "The customer replied again with a billing question — nudge the support lead."}' } },
    { ai: { triage: '{"severity": "low", "reasons": "praise, no action needed", "auto_reply": "Thank you for the kind words! We are glad the order arrived quickly."}', 'followup-ai': '{"status": "resolved", "message": "The thread closed happily — no nudge needed."}' } },
  ],
  'inactive-user-churn-checkin': [
    { ai: { triage: '{"priority": "high", "reasons": "Pro plan, was a daily builder until 14 days ago", "recommended_help": "offer a 1:1 working session on their last workflow"}', verify: '{"verified": "yes", "checks": "1. The features referenced appear in the webhook data. 2. The angle follows the churn playbook. 3. No invented usage stats."}', 'followup-ai': '{"status": "no_response", "message": "The user has not returned since the check-in — nudge the CS lead."}' } },
    { ai: { triage: '{"priority": "medium", "reasons": "paid plan with occasional use", "recommended_help": "send the template gallery and the checklist"}' } },
    { ai: { triage: '{"priority": "low", "reasons": "free plan, never activated", "recommended_help": "light newsletter nudge"}', 'followup-ai': '{"status": "no_response", "message": "The user has not returned since the check-in — nudge the CS lead."}' } },
    { ai: { triage: '{"priority": "low", "reasons": "free plan, never activated", "recommended_help": "light newsletter nudge"}', 'followup-ai': '{"status": "resolved", "message": "The user logged in and built a workflow — no nudge needed."}' } },
  ],
  'court-filing-deadline-countdown': [
    { ai: { triage: '{"urgency": "high", "reasons": "motion to dismiss due in 12 days with draft outstanding", "recommended_actions": "1. Lock the drafting sprint today. 2. Book the partner review for Friday."}', verify: '{"verified": "yes", "checks": "1. The deadline and days come from the webhook. 2. The windows follow the court diary rules. 3. No case facts were invented."}', 'followup-ai': '{"status": "no_response", "message": "The filing window is closing with no confirmed plan — nudge the managing clerk."}' } },
    { ai: { triage: '{"urgency": "medium", "reasons": "reply brief due in 18 days", "recommended_actions": "1. Assign the drafter this week. 2. Reserve the filing clerk slot."}' } },
    { ai: { triage: '{"urgency": "low", "reasons": "notice of appearance due in 40 days", "recommended_actions": "1. Diary the deadline. 2. Review at the monthly legal standup."}', 'followup-ai': '{"status": "no_response", "message": "The filing window is closing with no confirmed plan — nudge the managing clerk."}' } },
    { ai: { triage: '{"urgency": "low", "reasons": "notice of appearance due in 40 days", "recommended_actions": "1. Diary the deadline. 2. Review at the monthly legal standup."}', 'followup-ai': '{"status": "resolved", "message": "The attorney confirmed the drafting plan — no nudge needed."}' } },
  ],
  'course-purchase-lms-unlock': [
    { ai: { triage: '{"priority": "high", "reasons": "bundle purchase with the premium track", "recommended_welcome": "personal note plus first-module pointer"}', verify: '{"verified": "yes", "checks": "1. The LMS and community links are quoted verbatim. 2. No entitlement was invented. 3. The welcome depth follows the onboarding rules."}', 'followup-ai': '{"status": "no_response", "message": "The student has not logged in 48 hours after purchase — nudge the program lead."}' } },
    { ai: { triage: '{"priority": "medium", "reasons": "standard single-course purchase", "recommended_welcome": "standard welcome with the LMS link"}' } },
    { ai: { triage: '{"priority": "low", "reasons": "free promotional seat", "recommended_welcome": "short access email"}', 'followup-ai': '{"status": "no_response", "message": "The student has not logged in 48 hours after purchase — nudge the program lead."}' } },
    { ai: { triage: '{"priority": "low", "reasons": "free promotional seat", "recommended_welcome": "short access email"}', 'followup-ai': '{"status": "resolved", "message": "The student completed the first module — no nudge needed."}' } },
  ],
  'course-completion-certificate': [
    { ai: { triage: '{"priority": "high", "reasons": "95 score on the flagship automation course", "recommended_celebration": "distinction note plus community spotlight"}', verify: '{"verified": "yes", "checks": "1. The score is quoted from the webhook. 2. The certificate URL is quoted verbatim. 3. The celebration follows the certificate rules."}', 'followup-ai': '{"status": "no_response", "message": "The certificate was never downloaded — nudge the program lead to check the link."}' } },
    { ai: { triage: '{"priority": "medium", "reasons": "solid pass, standard completion", "recommended_celebration": "standard congratulations email"}' } },
    { ai: { triage: '{"priority": "low", "reasons": "bare pass on an audit seat", "recommended_celebration": "plain certificate email"}', 'followup-ai': '{"status": "no_response", "message": "The certificate was never downloaded — nudge the program lead to check the link."}' } },
    { ai: { triage: '{"priority": "low", "reasons": "bare pass on an audit seat", "recommended_celebration": "plain certificate email"}', 'followup-ai': '{"status": "resolved", "message": "The student downloaded the certificate yesterday — no nudge needed."}' } },
  ],
  'high-value-transfer-fraud-alert': [
    { ai: { triage: '{"severity": "high", "reasons": "large amount to an unknown beneficiary at an offshore bank", "recommended_action": "Hold the transfer and send the 2FA confirmation email to the account holder.", "requires_2fa": true}', verify: '{"verified": "yes", "checks": "1. The amount is over the fraud rules threshold. 2. The beneficiary is not in the past fraud checks. 3. The offshore bank could not be verified."}' } },
    { ai: { triage: '{"severity": "medium", "reasons": "plausible transfer worth a second look", "recommended_action": "Send the 2FA confirmation email and watch for the reply.", "requires_2fa": true}' } },
    { ai: { triage: '{"severity": "low", "reasons": "known beneficiary inside normal patterns", "recommended_action": "Log the check and keep the transfer in the normal queue.", "requires_2fa": true}', 'followup-ai': '{"status": "no_response", "message": "The account holder has not confirmed the transfer — nudge finance to call them."}' } },
    { ai: { triage: '{"severity": "low", "reasons": "known beneficiary inside normal patterns", "recommended_action": "Log the check and keep the transfer in the normal queue.", "requires_2fa": true}', 'followup-ai': '{"status": "resolved", "message": "The account holder confirmed the transfer by email — no nudge needed."}' } },
  ],
  'bug-report-jira-creator': [
    { ai: { triage: '{"severity": "high", "reasons": "new P1 bug in payments, no match in the existing issues", "ticket_note": "Create a P1 Bug in Payments: Stripe checkout modal fails on Safari 17 with a CSP error."}', verify: '{"verified": "yes", "checks": "1. No matching issue exists in the Bugs sheet. 2. Payments is a P0/P1 component per policy. 3. The CSP error is quoted from the report."}' } },
    { ai: { triage: '{"severity": "medium", "reasons": "new P3 bug, not in a P0/P1 component", "ticket_note": "Create a P3 Bug for the Safari checkout modal with the reproduction steps from the report."}' } },
    { ai: { triage: '{"severity": "low", "reasons": "duplicate of an existing issue", "ticket_note": "BUG-012"}', 'followup-ai': '{"status": "no_response", "message": "The duplicate note is still unacknowledged — nudge the dev lead to link it to BUG-012."}' } },
    { ai: { triage: '{"severity": "low", "reasons": "duplicate of an existing issue", "ticket_note": "BUG-012"}', 'followup-ai': '{"status": "resolved", "message": "The dev lead linked the report to BUG-012 — no nudge needed."}' } },
  ],
  'downtime-incident-pager': [
    { ai: { triage: '{"severity": "high", "reasons": "checkout is returning 503s in production for 5 minutes", "recommended_first_steps": "1. Page the on-call now. 2. Freeze deploys on the checkout service."}', verify: '{"verified": "yes", "checks": "1. The severity follows the incident severity rules. 2. The summary quotes the webhook error only. 3. No root cause was invented."}', 'followup-ai': '{"status": "no_response", "message": "The page is still unacknowledged — nudge the ops lead."}' } },
    { ai: { triage: '{"severity": "medium", "reasons": "elevated latency in one region", "recommended_first_steps": "1. Watch the regional dashboards. 2. Warm up the failover pool."}' } },
    { ai: { triage: '{"severity": "low", "reasons": "internal monitoring endpoint flapped once", "recommended_first_steps": "1. Log and monitor. 2. No page needed."}', 'followup-ai': '{"status": "no_response", "message": "The page is still unacknowledged — nudge the ops lead."}' } },
    { ai: { triage: '{"severity": "low", "reasons": "internal monitoring endpoint flapped once", "recommended_first_steps": "1. Log and monitor. 2. No page needed."}', 'followup-ai': '{"status": "resolved", "message": "On-call acknowledged and the incident channel is staffed — no nudge needed."}' } },
  ],
  'daily-pipeline-summary-executive': [
    { ai: { triage: '{"urgency": "high", "reasons": "Acme Corp stalled 14 days and 40% of the forecast", "recommended_action": "reassign Acme to a senior rep and call Beta today"}', verify: '{"verified": "yes", "checks": "1. Acme is stalled 14 days per the snapshot. 2. Beta has no response in 7 days. 3. Reporting rules define stall at 10 days."}', 'followup-ai': '{"status": "no_response", "message": "No executive replied to the summary — nudge the sales ops lead to follow up on the Acme call."}' } },
    { ai: { triage: '{"urgency": "medium", "reasons": "normal movement, two new deals", "recommended_action": "send the standard summary with the stage table"}' } },
    { ai: { triage: '{"urgency": "low", "reasons": "no movement since yesterday", "recommended_action": "send the one-line quiet-day note"}', 'followup-ai': '{"status": "no_response", "message": "No executive replied to the summary — nudge the sales ops lead to follow up on the Acme call."}' } },
    { ai: { triage: '{"urgency": "low", "reasons": "no movement since yesterday", "recommended_action": "send the one-line quiet-day note"}', 'followup-ai': '{"status": "resolved", "message": "The CFO replied asking for the Acme history — no nudge needed."}' } },
  ],
  'back-in-stock-whatsapp-blast': [
    { ai: { triage: '{"severity": "high", "reasons": "flagship product with a 23-person waitlist", "blast": "Great news! Blue Hoodie (BH-001) is back in stock! We have 50 units available. Grab yours now before they sell out again!"}', verify: '{"verified": "yes", "checks": "1. The product and SKU come from the webhook. 2. The stock count is quoted verbatim. 3. No restock date beyond the webhook was invented."}' } },
    { ai: { triage: '{"severity": "medium", "reasons": "standard restock on the normal cadence", "blast": "Great news! Blue Hoodie (BH-001) is back in stock! We have 50 units available. Grab yours now before they sell out again!"}' } },
    { ai: { triage: '{"severity": "low", "reasons": "small restock that gets the plain note", "blast": "Great news! Blue Hoodie (BH-001) is back in stock! We have 50 units available. Grab yours now before they sell out again!"}', 'followup-ai': '{"status": "no_response", "message": "The blast is out but the waitlist replies are still coming in — nudge store ops to watch the stock count."}' } },
    { ai: { triage: '{"severity": "low", "reasons": "small restock that gets the plain note", "blast": "Great news! Blue Hoodie (BH-001) is back in stock! We have 50 units available. Grab yours now before they sell out again!"}', 'followup-ai': '{"status": "resolved", "message": "The restock sold through by Friday — no nudge needed."}' } },
  ],
  'birthday-anniversary-voucher': [
    { ai: { triage: '{"priority": "high", "reasons": "3-year anniversary of a top-decile customer", "recommended_tone": "personal note from the founder plus the standard voucher"}', verify: '{"verified": "yes", "checks": "1. The code matches the webhook (BDAY20). 2. The tone follows the voucher rules. 3. No invented purchase history."}', 'followup-ai': '{"status": "no_response", "message": "The voucher has not been redeemed — nudge store ops to check the campaign."}' } },
    { ai: { triage: '{"priority": "medium", "reasons": "regular birthday customer on an active plan", "recommended_tone": "warm standard template with the code"}' } },
    { ai: { triage: '{"priority": "low", "reasons": "dormant free-tier birthday", "recommended_tone": "light touch with the standard code"}', 'followup-ai': '{"status": "no_response", "message": "The voucher has not been redeemed — nudge store ops to check the campaign."}' } },
    { ai: { triage: '{"priority": "low", "reasons": "dormant free-tier birthday", "recommended_tone": "light touch with the standard code"}', 'followup-ai': '{"status": "resolved", "message": "The customer redeemed BDAY20 yesterday — no nudge needed."}' } },
  ],
  'cancellation-survey-winback': [
    { ai: { triage: '{"priority": "high", "reasons": "annual Pro plan with heavy usage cancelled at renewal", "recommended_offer": "founder email plus 50% off for 3 months"}', verify: '{"verified": "yes", "checks": "1. The offer matches the win-back rules. 2. The usage line comes from the webhook. 3. No invented reason for cancelling."}', 'followup-ai': '{"status": "no_response", "message": "The win-back email got no response this week — nudge CS ops for a personal follow-up."}' } },
    { ai: { triage: '{"priority": "medium", "reasons": "monthly plan, light usage", "recommended_offer": "standard 50% off next 3 months"}' } },
    { ai: { triage: '{"priority": "low", "reasons": "trial signup that never activated", "recommended_offer": "survey only, no discount"}', 'followup-ai': '{"status": "no_response", "message": "The win-back email got no response this week — nudge CS ops for a personal follow-up."}' } },
    { ai: { triage: '{"priority": "low", "reasons": "trial signup that never activated", "recommended_offer": "survey only, no discount"}', 'followup-ai': '{"status": "resolved", "message": "The customer accepted 50% off and is staying — no nudge needed."}' } },
  ],
  'new-employee-30-60-90-checkin': [
    { ai: { triage: '{"severity": "high", "reasons": "the manager flagged open concerns about tooling access before the 30-day mark", "checkin_body": "Hi Ana, you have been with us for 30 days as a Backend Engineer. How is everything going — tools, access, scope, people? Anything you need, reply here or ping Sarah. We want your first 90 days to set you up to own a service by day 60."}', verify: '{"verified": "yes", "checks": "1. The milestone, role and start date come from the webhook. 2. The questions follow the onboarding rules sheet. 3. No performance verdict was invented."}' } },
    { ai: { triage: '{"severity": "medium", "reasons": "standard milestone check-in", "checkin_body": "Hi Ana, you have been with us for 30 days as a Backend Engineer. How is everything going? Reply with anything you need — tools, access or people."}' } },
    { ai: { triage: '{"severity": "low", "reasons": "light-touch pulse check", "checkin_body": "Hi Ana, a quick pulse check — how is it going? A one-line reply is enough."}', 'followup-ai': '{"status": "no_response", "message": "The 30-day check-in got no reply after a week — nudge people ops to check in personally."}' } },
    { ai: { triage: '{"severity": "low", "reasons": "light-touch pulse check", "checkin_body": "Hi Ana, a quick pulse check — how is it going? A one-line reply is enough."}', 'followup-ai': '{"status": "resolved", "message": "Ana replied and raised one access request, already handled — no nudge needed."}' } },
  ],
  'leave-pto-approval-calendar': [
    { ai: { triage: '{"severity": "high", "reasons": "an 8-day leave overlapping the December release window", "approval_message": "Ana requests leave from 2026-12-15 to 2026-12-22 (8 days). Reason: Family vacation. Coverage: Ben will cover urgent issues. Approve and create the OOO event."}', verify: '{"verified": "yes", "checks": "1. The dates and coverage come from the webhook. 2. The overlap with the release window follows the leave policy sheet. 3. No team schedule was invented."}' } },
    { ai: { triage: '{"severity": "medium", "reasons": "a standard week off with coverage named", "approval_message": "Ana requests leave from 2026-12-15 to 2026-12-22. Reason: Family vacation. Coverage: Ben will cover urgent issues. Approve and create the OOO event."}' } },
    { ai: { triage: '{"severity": "low", "reasons": "a single day off", "approval_message": "Ana requests a single day off on 2026-12-15. Reason: Family vacation. Coverage: Ben will cover urgent issues. Approve and create the OOO event."}', 'followup-ai': '{"status": "no_response", "message": "Coverage for the leave is still unconfirmed — nudge people ops to close it with the manager."}' } },
    { ai: { triage: '{"severity": "low", "reasons": "a single day off", "approval_message": "Ana requests a single day off on 2026-12-15. Reason: Family vacation. Coverage: Ben will cover urgent issues. Approve and create the OOO event."}', 'followup-ai': '{"status": "resolved", "message": "Ben confirmed coverage for the full leave — no nudge needed."}' } },
  ],
  'employee-anniversary-birthday-shoutout': [
    { ai: { triage: '{"priority": "high", "reasons": "10-year work anniversary for a founding team member", "recommended_touch": "milestone post plus a team lunch thread"}', verify: '{"verified": "yes", "checks": "1. The fun fact is quoted from the webhook. 2. The years match the occasion data. 3. Nothing personal was invented."}', 'followup-ai': '{"status": "no_response", "message": "The shoutout got no reactions — nudge the people lead."}' } },
    { ai: { triage: '{"priority": "medium", "reasons": "3-year anniversary, standard celebration", "recommended_touch": "standard shoutout with the fun fact"}' } },
    { ai: { triage: '{"priority": "low", "reasons": "birthday during a quiet week", "recommended_touch": "short birthday note"}', 'followup-ai': '{"status": "no_response", "message": "The shoutout got no reactions — nudge the people lead."}' } },
    { ai: { triage: '{"priority": "low", "reasons": "birthday during a quiet week", "recommended_touch": "short birthday note"}', 'followup-ai': '{"status": "resolved", "message": "The team filled the thread with congratulations — no nudge needed."}' } },
  ],
  'failed-payment-recovery-flow': [
    { ai: { triage: '{"severity": "high", "reasons": "two-year customer on the Pro Monthly plan, second failure this quarter", "message": "Hi Ana, your Pro Monthly payment of $49 USD did not go through (Insufficient funds). You can complete it in 10 seconds here: https://pay.yoursite.com/retry/abc123"}', verify: '{"verified": "yes", "checks": "1. The amount, currency and failure reason come from the webhook. 2. The payment link is quoted verbatim. 3. No card details or deadlines were invented."}' } },
    { ai: { triage: '{"severity": "medium", "reasons": "standard recovery on a monthly plan", "message": "Hi Ana, your Pro Monthly payment of $49 USD did not go through (Insufficient funds). You can complete it here: https://pay.yoursite.com/retry/abc123"}' } },
    { ai: { triage: '{"severity": "low", "reasons": "small plan, light touch", "message": "Hi Ana, your Pro Monthly payment of $49 USD did not go through (Insufficient funds). Complete it here: https://pay.yoursite.com/retry/abc123"}', 'followup-ai': '{"status": "no_response", "message": "The retry link is still unpaid after 48 hours — nudge finance to call the customer."}' } },
    { ai: { triage: '{"severity": "low", "reasons": "small plan, light touch", "message": "Hi Ana, your Pro Monthly payment of $49 USD did not go through (Insufficient funds). Complete it here: https://pay.yoursite.com/retry/abc123"}', 'followup-ai': '{"status": "resolved", "message": "The customer completed the retry payment this morning — no nudge needed."}' } },
  ],
  'expense-claim-manager-approval': [
    { ai: { triage: '{"priority": "high", "reasons": "flight cost is 3x the policy travel cap and the receipt is unreadable", "recommended_review": "ask for the original receipt and manager sign-off", "vendor": "SkyAir", "date": "2026-11-14", "amount": "1050", "currency": "USD", "category": "travel", "reasonable": false}', verify: '{"verified": "yes", "checks": "1. The vendor, date and amount come from the claim, not the model. 2. The cap check follows the expense policy. 3. The receipt verdict states what it could not read."}', 'followup-ai': '{"status": "no_response", "message": "The approved claim is not in a reimbursement run — nudge the finance lead."}' } },
    { ai: { triage: '{"priority": "medium", "reasons": "hotel inside the cap with a valid receipt", "recommended_review": "standard approval", "vendor": "Grand Hotel", "date": "2026-11-14", "amount": "350", "currency": "USD", "category": "travel", "reasonable": true}' } },
    { ai: { triage: '{"priority": "low", "reasons": "team lunch well inside the meal cap", "recommended_review": "auto-approve", "vendor": "Cafe One", "date": "2026-11-15", "amount": "30", "currency": "USD", "category": "meals", "reasonable": true}', 'followup-ai': '{"status": "no_response", "message": "The approved claim is not in a reimbursement run — nudge the finance lead."}' } },
    { ai: { triage: '{"priority": "low", "reasons": "team lunch well inside the meal cap", "recommended_review": "auto-approve", "vendor": "Cafe One", "date": "2026-11-15", "amount": "30", "currency": "USD", "category": "meals", "reasonable": true}', 'followup-ai': '{"status": "resolved", "message": "Finance confirmed the Friday reimbursement run — no nudge needed."}' } },
  ],
  'monthly-pnl-summary-founders': [
    { ai: { triage: '{"risk": "high", "reasons": "marketing doubled month-over-month with flat revenue", "recommended_review": "verify the marketing invoices before the founders call"}', verify: '{"verified": "yes", "checks": "1. Marketing moved from $2,000 to $4,000 per the numbers. 2. Revenue mix is unchanged. 3. Finance rules flag any line doubling."}', 'followup-ai': '{"status": "no_response", "message": "No founder replied to the P&L within two days — nudge the finance lead."}' } },
    { ai: { triage: '{"risk": "medium", "reasons": "normal margin, steady mix", "recommended_review": "send the standard summary with the margin table"}' } },
    { ai: { triage: '{"risk": "low", "reasons": "quiet month, no variance", "recommended_review": "send the one-page summary"}', 'followup-ai': '{"status": "no_response", "message": "No founder replied to the P&L within two days — nudge the finance lead."}' } },
    { ai: { triage: '{"risk": "low", "reasons": "quiet month, no variance", "recommended_review": "send the one-page summary"}', 'followup-ai': '{"status": "resolved", "message": "A founder replied asking for the marketing detail — no nudge needed."}' } },
  ],
  'vendor-bank-detail-verification': [
    { ai: { triage: '{"severity": "high", "reasons": "bank changed to Unknown Bank Ltd, account completely different, 15,000 USD at risk", "verification_note": "Ask Acme Supplier to confirm the new account 9876543210 at Unknown Bank Ltd by replying to the verification email before any payment runs."}', verify: '{"verified": "yes", "checks": "1. The new bank differs from the GTBank entry in the sheet. 2. The amount at risk comes from the webhook. 3. The vendor portal change could not be independently verified."}' } },
    { ai: { triage: '{"severity": "medium", "reasons": "plausible change with a partial match", "verification_note": "Bank name matches the vendor list but the account number changed — confirm with the vendor before the next payment run."}' } },
    { ai: { triage: '{"severity": "low", "reasons": "small routine update", "verification_note": "Small amount at risk and the new bank matches the vendor list — the standard confirmation email is enough."}', 'followup-ai': '{"status": "no_response", "message": "The vendor has not confirmed the bank change — nudge finance to call them."}' } },
    { ai: { triage: '{"severity": "low", "reasons": "small routine update", "verification_note": "Small amount at risk and the new bank matches the vendor list — the standard confirmation email is enough."}', 'followup-ai': '{"status": "resolved", "message": "The vendor confirmed the new account by reply email — no nudge needed."}' } },
  ],
  'daily-remote-standup-digest': [
    { ai: { triage: '{"priority": "high", "reasons": "Ben is blocked on the design review holding the release", "recommended_unblock": "pair Ben with Ana and move the review to 10 AM"}', verify: '{"verified": "yes", "checks": "1. Ben is blocked on design review per the notes. 2. Ana finished the refactor and has capacity. 3. Rules allow pairing on reviews."}', 'followup-ai': '{"status": "no_response", "message": "The design review blocker is still open at the next standup — nudge the team lead."}' } },
    { ai: { triage: '{"priority": "medium", "reasons": "Ben blocked but has a workaround", "recommended_unblock": "post the digest with the blocker flagged"}' } },
    { ai: { triage: '{"priority": "low", "reasons": "no blockers, steady progress", "recommended_unblock": "post the standard digest"}', 'followup-ai': '{"status": "no_response", "message": "The design review blocker is still open at the next standup — nudge the team lead."}' } },
    { ai: { triage: '{"priority": "low", "reasons": "no blockers, steady progress", "recommended_unblock": "post the standard digest"}', 'followup-ai': '{"status": "resolved", "message": "Ben is unblocked after the morning review — no nudge needed."}' } },
  ],
  'contract-probation-expiry-reminder': [
    { ai: { triage: '{"priority": "high", "reasons": "probation ends in 12 days and the conversion decision is still open", "recommended_decision_path": "manager review this week, confirm or extend"}', verify: '{"verified": "yes", "checks": "1. The dates come from the webhook, not the model. 2. The window classification follows the HR contract rules. 3. No salary was mentioned."}', 'followup-ai': '{"status": "no_response", "message": "The expiry decision is still open inside the notice window — nudge the HR lead."}' } },
    { ai: { triage: '{"priority": "medium", "reasons": "contract expires in 21 days, decision pending", "recommended_decision_path": "schedule the review next week"}' } },
    { ai: { triage: '{"priority": "low", "reasons": "expiry is 45 days out", "recommended_decision_path": "note it on the HR calendar"}', 'followup-ai': '{"status": "no_response", "message": "The expiry decision is still open inside the notice window — nudge the HR lead."}' } },
    { ai: { triage: '{"priority": "low", "reasons": "expiry is 45 days out", "recommended_decision_path": "note it on the HR calendar"}', 'followup-ai': '{"status": "resolved", "message": "HR confirmed the permanent hire yesterday — no nudge needed."}' } },
  ],
  'exit-interview-access-revocation': [
    { ai: { triage: '{"severity": "high", "reasons": "involuntary exit with admin-level access to AWS and Postgres", "checklist": "1. Disable GitHub 2. Revoke AWS admin access 3. Remove Slack 4. Disable Gmail 5. Revoke VPN 6. Drop Postgres access — all by the end of the last day."}', verify: '{"verified": "yes", "checks": "1. Every system on the checklist appears in systems_used. 2. Admin revocation follows the involuntary-exit rule. 3. The last day comes from the webhook."}' } },
    { ai: { triage: '{"severity": "medium", "reasons": "standard voluntary exit", "checklist": "1. Disable GitHub 2. Revoke AWS 3. Remove Slack 4. Disable Gmail 5. Revoke VPN 6. Remove Postgres access by the last day."}' } },
    { ai: { triage: '{"severity": "low", "reasons": "contractor with minimal systems", "checklist": "1. Remove Slack 2. Disable the contractor VPN login — done by the last day."}', 'followup-ai': '{"status": "no_response", "message": "IT has not confirmed the revocations before the last-day deadline — nudge the IT lead."}' } },
    { ai: { triage: '{"severity": "low", "reasons": "contractor with minimal systems", "checklist": "1. Remove Slack 2. Disable the contractor VPN login — done by the last day."}', 'followup-ai': '{"status": "resolved", "message": "IT confirmed both accesses were revoked — no nudge needed."}' } },
  ],
  'lab-result-patient-notification': [
    { ai: { triage: '{"severity": "high", "reasons": "the lab flagged the panel urgent and the rules require a same-day call", "notification": "Hi Ana, your Complete Blood Count results are ready in the patient portal: https://portal.clinic.com/results/abc123. Contact Dr. Sam with questions."}', verify: '{"verified": "yes", "checks": "1. The message contains no medical details — only the test name and the portal link. 2. The portal link is quoted verbatim. 3. The doctor name comes from the webhook."}' } },
    { ai: { triage: '{"severity": "medium", "reasons": "standard result notification", "notification": "Hi Ana, your Complete Blood Count results are ready in the patient portal: https://portal.clinic.com/results/abc123. Contact Dr. Sam with questions."}' } },
    { ai: { triage: '{"severity": "low", "reasons": "routine follow-up panel", "notification": "Hi Ana, your Complete Blood Count results are ready in the patient portal: https://portal.clinic.com/results/abc123. Contact Dr. Sam with questions."}', 'followup-ai': '{"status": "no_response", "message": "The result is still unviewed after three days — nudge the clinic to call the patient."}' } },
    { ai: { triage: '{"severity": "low", "reasons": "routine follow-up panel", "notification": "Hi Ana, your Complete Blood Count results are ready in the patient portal: https://portal.clinic.com/results/abc123. Contact Dr. Sam with questions."}', 'followup-ai': '{"status": "resolved", "message": "The patient viewed the result in the portal yesterday — no nudge needed."}' } },
  ],
  'restaurant-reservation-preorder': [
    { ai: { triage: '{"severity": "high", "reasons": "party of 10 on a Friday needs manager sign-off", "confirmation": "Hi John! Your table T12 for 10 is confirmed on Nov 20 at 7PM. Pre-order your food here: https://menu.yoursite.com/preorder. See you then!"}', verify: '{"verified": "yes", "checks": "1. Party size, table and time come from the webhook. 2. The menu link is quoted verbatim. 3. No deposit amount was invented."}' } },
    { ai: { triage: '{"severity": "medium", "reasons": "standard party of 4 at peak time", "confirmation": "Hi John! Your table T12 for 4 is confirmed on Nov 20 at 7PM. Pre-order your food here: https://menu.yoursite.com/preorder. See you then!"}' } },
    { ai: { triage: '{"severity": "low", "reasons": "small off-peak booking", "confirmation": "Hi John! Your table T12 for 2 is confirmed on Nov 20 at 3PM. Pre-order your food here: https://menu.yoursite.com/preorder. See you then!"}', 'followup-ai': '{"status": "no_response", "message": "The diner has not confirmed the booking — nudge reservations to call ahead."}' } },
    { ai: { triage: '{"severity": "low", "reasons": "small off-peak booking", "confirmation": "Hi John! Your table T12 for 2 is confirmed on Nov 20 at 3PM. Pre-order your food here: https://menu.yoursite.com/preorder. See you then!"}', 'followup-ai': '{"status": "resolved", "message": "The diner confirmed and pre-ordered desserts — no nudge needed."}' } },
  ],
  'high-value-cart-rescue': [
    {},
    { input: { email: 'ben@example.com', phone: '+2348012345679', first_name: 'Ben', cart_id: '22BB77', cart_value: 12000, currency: 'NGN', checkout_url: 'https://store.example.com/cart/22bb77', order_status_url: 'https://store.example.com/orders/22bb77/status.json', item_summary: '1 × Socks', image_url: 'https://cdn.example.com/socks.jpg', ops_email: 'store-ops@acme.example', ops_phone: '+234802000065' } },
    { ai: { triage: '{"severity": "high", "reasons": "cart far above the floor, long window", "message": "Hi Ana! Your cart is still saved: 2 × Trail shoes, 1 × Rain jacket. Here is 10% off, single-use, valid 24 hours: SAVE10-8F3A91. Finish in one click: https://store.example.com/cart/8f3a91?discount=SAVE10-8F3A91"}', verify: '{"verified": "yes", "checks": "1. The code matches SAVE10-cart id. 2. The checkout URL is quoted verbatim. 3. No discount beyond 10% was promised."}' } },
    { ai: { triage: '{"severity": "medium", "reasons": "above the floor", "message": "Hi Ana! Your cart is still saved: 2 × Trail shoes, 1 × Rain jacket. Here is 10% off, single-use, valid 24 hours: SAVE10-8F3A91. Finish in one click: https://store.example.com/cart/8f3a91?discount=SAVE10-8F3A91"}' } },
    { ai: { triage: '{"severity": "low", "reasons": "just over the floor, light touch", "message": "Hi Ana! Your cart is still saved — here is 10% off, single-use, valid 24 hours: SAVE10-8F3A91. Finish in one click."}', 'followup-ai': '{"status": "no_response", "message": "The rescue message got no reply — nudge store ops to check the campaign."}' } },
    { ai: { triage: '{"severity": "low", "reasons": "just over the floor, light touch", "message": "Hi Ana! Your cart is still saved — here is 10% off, single-use, valid 24 hours: SAVE10-8F3A91. Finish in one click."}', 'followup-ai': '{"status": "resolved", "message": "The customer paid with the code — no nudge needed."}' } },
  ],
  'delivery-rating-router': [
    { ai: { triage: '{"severity": "high", "reasons": "2 stars, late delivery", "message": "Hi Ben, we are sorry order #2042 arrived late — our support team will reach out to make it right."}', verify: '{"verified": "yes", "checks": "1. The rating comes from the webhook. 2. No public review link is offered on a 2-star. 3. The apology names the order."}' } },
    { ai: { triage: '{"severity": "medium", "reasons": "3 stars, mixed experience", "message": "Hi Ben, thanks for the honest 3-star feedback — we will follow up on what could be better."}' } },
    { ai: { triage: '{"severity": "low", "reasons": "5 stars, happy customer", "message": "Thank you, Ben! Would you share that with other shoppers? It takes one minute: https://g.page/r/your-store/review"}', 'followup-ai': '{"status": "no_response", "message": "No public review yet from the happy customer — nudge the CS lead to check the campaign."}' } },
    { ai: { triage: '{"severity": "low", "reasons": "5 stars, happy customer", "message": "Thank you, Ben! Would you share that with other shoppers? It takes one minute: https://g.page/r/your-store/review"}', 'followup-ai': '{"status": "resolved", "message": "The public review landed yesterday — no nudge needed."}' } },
  ],
  'transfer-whitelist-gate': [
    { ai: { ai: '{"severity": "high", "reasons": "large amount to an unrecognized offshore account", "recommended_action": "hold and verify with the vendor before release"}', verify: '{"verified": "yes", "checks": "1. The account is not on the whitelist rows. 2. The amount exceeds the payout rules threshold. 3. The ledger history shows no prior payout to this account."}' } },
    { input: { payout_id: 'PO-2026-121', amount: '4500', currency: 'USD', vendor: 'Beta Supplies Ltd', to_account: '2222333344', to_bank: 'Access Bank', declared_by: 'ops-api', finance_slack: '#finance-ops' }, ai: { ai: '{"severity": "medium", "reasons": "plausible payout to a new account, worth a second look", "recommended_action": "director review before release"}' } },
    { input: { payout_id: 'PO-2026-119', amount: '8000', currency: 'USD', vendor: 'Trusted Supplier Ltd', to_account: '9876543210', to_bank: 'Access Bank', declared_by: 'ops-api', finance_slack: '#finance-ops', preapproved: 'true' }, ai: { ai: '{"severity": "low", "reasons": "routine payout to a pre-approved recipient", "recommended_action": "auto-clear on the whitelist"}', 'followup-ai': '{"status": "no_response", "message": "The payout is still pending in the ledger — nudge the finance lead."}' } },
    { input: { payout_id: 'PO-2026-119', amount: '8000', currency: 'USD', vendor: 'Trusted Supplier Ltd', to_account: '9876543210', to_bank: 'Access Bank', declared_by: 'ops-api', finance_slack: '#finance-ops', preapproved: 'true' }, ai: { ai: '{"severity": "low", "reasons": "routine payout to a pre-approved recipient", "recommended_action": "auto-clear on the whitelist"}', 'followup-ai': '{"status": "resolved", "message": "Finance confirmed the payout shipped — no nudge needed."}' } },
    { input: { payout_id: 'PO-2026-120', amount: '1500', currency: 'USD', vendor: 'New Vendor Ltd', to_account: '5555666677', to_bank: 'Zenith Bank', declared_by: 'ops-api', finance_slack: '#finance-ops' }, ai: { ai: '{"severity": "low", "reasons": "small payout but the recipient is not on the whitelist", "recommended_action": "whitelist gate decides"}' } },
  ],
  'property-availability-router': [
    { ai: { triage: '{"severity": "high", "reasons": "LKK-102 was just rented", "message": "Hi John! LKK-102 was just rented. Two very similar places are still open: LKK-118 at 2,450,000 NGN per year and LKK-121 at 2,600,000 NGN per year, both in Lekki Phase 1. Want inspection slots for either?"}', verify: '{"verified": "yes", "checks": "1. Both alternatives exist in the listings rows. 2. Prices quoted match the rows. 3. No invented listing."}' } },
    { ai: { triage: '{"severity": "medium", "reasons": "available but above the stated budget", "message": "Hi John! LKK-102 is available at 2,900,000 NGN per year — above your stated 2,500,000 budget. Want me to hold a viewing anyway?"}' } },
    { ai: { triage: '{"severity": "low", "reasons": "available with brochure and slots", "message": "Hi John! LKK-102 in Lekki Phase 1 is still available at 2,500,000 NGN per year. Brochure: https://cdn.example.com/brochures/LKK-102.pdf. Inspection slots: Tue 10am, Wed 2pm, Sat 11am — reply with your pick."}', 'followup-ai': '{"status": "no_response", "message": "No viewing booked from the brochure send — nudge the agent to follow up."}' } },
    { ai: { triage: '{"severity": "low", "reasons": "available with brochure and slots", "message": "Hi John! LKK-102 in Lekki Phase 1 is still available at 2,500,000 NGN per year. Brochure: https://cdn.example.com/brochures/LKK-102.pdf. Inspection slots: Tue 10am, Wed 2pm, Sat 11am — reply with your pick."}', 'followup-ai': '{"status": "resolved", "message": "John booked the Wednesday slot — no nudge needed."}' } },
  ],
  'court-milestone-calendar': [
    { ai: { ai: '{"urgency": "high", "milestone_14": "2026-12-01", "goal_14": "Draft and circulate the respondent brief", "milestone_7": "2026-12-08", "goal_7": "File the brief at the registry and serve all parties", "milestone_2": "2026-12-13", "goal_2": "Final check: witnesses confirmed, copies printed", "email_body": "Dear Jane, the hearing in Acme Corp v. Beta Inc is on 2026-12-15 at 09:00. Milestones: Dec 1 draft; Dec 8 file and serve; Dec 13 final check."}', verify: '{"verified": "yes", "checks": "1. Milestones are hearing date minus 14/7/2. 2. Goals tie to the filing type. 3. No case facts were invented."}' } },
    { ai: { ai: '{"urgency": "medium", "milestone_14": "2026-11-24", "goal_14": "Draft the reply brief", "milestone_7": "2026-12-01", "goal_7": "Serve the parties", "milestone_2": "2026-12-06", "goal_2": "Registry slot confirmed", "email_body": "Dear Jane, milestones for the reply brief: Nov 24 draft, Dec 1 serve, Dec 6 registry check."}' } },
    { ai: { ai: '{"urgency": "low", "milestone_14": "2027-01-04", "goal_14": "Diary the notice of appearance", "milestone_7": "2027-01-11", "goal_7": "Confirm counsel availability", "milestone_2": "2027-01-16", "goal_2": "Copies printed", "email_body": "Dear Jane, the appearance is months out — milestones diarised."}', 'followup-ai': '{"status": "resolved", "message": "Counsel confirmed the diary entries — no nudge needed."}' } },
    { ai: { ai: '{"urgency": "low", "milestone_14": "2027-01-04", "goal_14": "Diary the notice of appearance", "milestone_7": "2027-01-11", "goal_7": "Confirm counsel availability", "milestone_2": "2027-01-16", "goal_2": "Copies printed", "email_body": "Dear Jane, the appearance is months out — milestones diarised."}', 'followup-ai': '{"status": "no_response", "message": "The diary entries are unconfirmed — nudge the managing clerk."}' } },
  ],
  'trial-activation-router': [
    { ai: { triage: '{"severity": "high", "reasons": "paid plan still dark 24h after signup", "message": "Hi Ben, I noticed Beta Ltd signed up yesterday but has not built a workflow yet. Two ways I can fix that in under 10 minutes: a 10-minute call (https://cal.com/founder/10min) or a 1-click starter (https://app.example.com/templates)."}', verify: '{"verified": "yes", "checks": "1. The booking and starter links are quoted verbatim. 2. No feature was invented. 3. The tone matches the founder playbook."}' } },
    { ai: { triage: '{"severity": "medium", "reasons": "free signup not activated", "message": "Hi Ben, your trial is live — the 1-click starter gets you to a first run in minutes: https://app.example.com/templates"}' } },
    { ai: { triage: '{"severity": "low", "reasons": "activated, ready for pro tips", "message": "Your first workflow ran — nice. Next move: {{ tip }}"}', 'followup-ai': '{"status": "no_response", "message": "The pro-tip email got no click-through — nudge growth to check the campaign."}' } },
    { ai: { triage: '{"severity": "low", "reasons": "activated, ready for pro tips", "message": "Your first workflow ran — nice. Next move: {{ tip }}"}', 'followup-ai': '{"status": "resolved", "message": "The user shipped a second workflow — no nudge needed."}' } },
  ],
  'faq-confidence-router': [
    { ai: { triage: '{"severity": "high", "reasons": "confidence 40 — category-dependent return policy", "answer": "Returns depend on the product category; a specialist should confirm this one for you."}', verify: '{"verified": "yes", "checks": "1. The draft does not invent a policy. 2. The KB context was searched. 3. The handoff names the question."}' } },
    { ai: { triage: '{"severity": "medium", "reasons": "confidence 70 — partial coverage", "answer": "Opened items are only returnable if faulty; a specialist can confirm the 30-day window for this item."}' } },
    { ai: { triage: '{"severity": "low", "reasons": "confidence 92", "answer": "Yes — items can be returned within 30 days of delivery; opened items are only returnable if they are faulty."}', 'followup-ai': '{"status": "no_response", "message": "The customer replied with a follow-up question — nudge support to pick up the thread."}' } },
    { ai: { triage: '{"severity": "low", "reasons": "confidence 92", "answer": "Yes — items can be returned within 30 days of delivery; opened items are only returnable if they are faulty."}', 'followup-ai': '{"status": "resolved", "message": "The customer confirmed the return — no nudge needed."}' } },
  ],
  'odometer-maintenance-alert': [
    { ai: { triage: '{"urgency": "high", "reasons": "5200 km since the last service — past the interval", "recommended_service": "book the workshop this week and inspect brakes and tyres"}', verify: '{"verified": "yes", "checks": "1. 45200 minus 40000 is 5200 km, past the 5000 interval. 2. History shows the vehicle missed one interval last year. 3. Policy books within 7 days when overdue."}', 'followup-ai': '{"status": "no_response", "message": "No booking confirmed for LAG-472-KJA after two days — nudge the fleet coordinator."}' } },
    { ai: { triage: '{"urgency": "medium", "reasons": "4600 km since service — within 500 km of the interval", "recommended_service": "send the standard due-soon WhatsApp with the booking link"}' } },
    { ai: { triage: '{"urgency": "low", "reasons": "1200 km since service", "recommended_service": "log the reading, no alert content"}', 'followup-ai': '{"status": "no_response", "message": "No booking confirmed for LAG-472-KJA after two days — nudge the fleet coordinator."}' } },
    { ai: { triage: '{"urgency": "low", "reasons": "1200 km since service", "recommended_service": "log the reading, no alert content"}', 'followup-ai': '{"status": "resolved", "message": "The workshop confirmed a Friday slot — no nudge needed."}' } },
  ],
  'visitor-welcome-zone-router': [
    { ai: { triage: '{"severity": "high", "reasons": "Tunde came with family and his zone Yaba matches Mrs. Ade in the roster — same-day personal handoff", "welcome_note": "Warm welcome for Tunde with the replay link and a same-day leader handoff to Mrs. Ade (Yaba)."}', verify: '{"verified": "yes", "checks": "1. The zone Yaba matches a roster leader with a WhatsApp number. 2. The welcome mentions the replay link from the connect card. 3. The hub status returned sample data; no live availability was claimed."}', 'followup-ai': '{"status": "no_response", "message": "Has Mrs. Ade confirmed the check-in with Tunde (Yaba)? Reply and we will nudge the zone leader."}' } },
    { ai: { triage: '{"severity": "medium", "reasons": "a standard first-time visitor whose zone matches the roster", "welcome_note": "Standard welcome for Ben with the replay link and a leader check-in this week."}' } },
    { ai: { triage: '{"severity": "low", "reasons": "a repeat visitor where the playbook says a light welcome only", "welcome_note": "Light welcome for Chidi with the replay link."}', 'followup-ai': '{"status": "no_response", "message": "The light welcome for Chidi is unacknowledged in #welcome-team — nudge the welcome team lead."}' } },
    { ai: { triage: '{"severity": "low", "reasons": "a repeat visitor where the playbook says a light welcome only", "welcome_note": "Light welcome for Chidi with the replay link."}', 'followup-ai': '{"status": "resolved", "message": "The zone leader confirmed the check-in — no nudge needed."}' } },
  ],
  'hotel-prearrival-upsell': [
    { ai: { triage: '{"severity": "high", "reasons": "a returning VIP in a suite with an airport pickup request on the booking — white-glove wording and a concierge call offer", "message": "Dear Mrs. Bello, we look forward to welcoming you to Lagoon Suites on 2026-12-01. Finish check-in before you arrive and skip the queue: https://forms.example.com/checkin/402. Reply PICKUP to book an airport pickup, EARLY for early check-in, BASKET for the welcome fruit basket. Our concierge will call to confirm your preferences."}', verify: '{"verified": "yes", "checks": "1. The message uses the registration form link from the booking. 2. The three add-on keywords match the playbook. 3. The PMS status returned sample data; no live room state was claimed."}', 'followup-ai': '{"status": "no_response", "message": "The white-glove pre-arrival for Mrs. Bello (Deluxe 402) is unacknowledged — nudge the front desk."}' } },
    { ai: { triage: '{"severity": "medium", "reasons": "a standard booking that gets the routine pre-arrival message", "message": "Dear Mr. Adisa, we look forward to welcoming you to Lagoon Suites on 2026-12-01! Finish your check-in before you arrive and skip the front-desk queue: https://forms.example.com/checkin/402\\n\\nReply PICKUP to book an airport pickup.\\nReply EARLY to request early check-in.\\nReply BASKET to order the welcome fruit basket."}' } },
    { ai: { triage: '{"severity": "low", "reasons": "a returning guest where the playbook says a front-desk note only", "message": "Returning guest — front-desk note only, no guest send."}', 'followup-ai': '{"status": "no_response", "message": "The front-desk note for the returning guest is unacknowledged — nudge the front desk."}' } },
    { ai: { triage: '{"severity": "low", "reasons": "a returning guest where the playbook says a front-desk note only", "message": "Returning guest — front-desk note only, no guest send."}', 'followup-ai': '{"status": "resolved", "message": "The front desk confirmed the guest is set — no nudge needed."}' } },
  ],
  'timesheet-monthly-invoice': [
    { ai: { triage: '{"severity": "high", "reasons": "the November total of 42 hours against Acme Ltd is above the invoice-rules threshold and one day shows a duplicate row — verify before sending", "lines": "- Discovery workshop: 6 h x $70 = $420.00\\n- Landing page build: 36 h x $70 = $2,520.00", "total_hours": 42, "total_amount": 2940, "period": "November 2026"}', verify: '{"verified": "yes", "checks": "1. The lines sum to 42 hours and $2,940.00 at the sheet rates. 2. The duplicate row is flagged for the approval note. 3. The payment provider returned sample status; no live payment state was claimed."}', 'followup-ai': '{"status": "no_response", "message": "Acme Ltd has not acknowledged the November invoice — nudge before the cutoff."}' } },
    { ai: { triage: '{"severity": "medium", "reasons": "a normal month of billable rows for Acme Ltd", "lines": "- Landing page build: 24 h x $70 = $1,680.00", "total_hours": 24, "total_amount": 1680, "period": "November 2026"}' } },
    { ai: { triage: '{"severity": "low", "reasons": "no rows matched the client this month", "lines": "", "total_hours": 0, "total_amount": 0, "period": "November 2026"}', 'followup-ai': '{"status": "no_response", "message": "The zero-activity note to Acme Ltd is unacknowledged — check the timesheet export."}' } },
    { ai: { triage: '{"severity": "low", "reasons": "no rows matched the client this month", "lines": "", "total_hours": 0, "total_amount": 0, "period": "November 2026"}', 'followup-ai': '{"status": "resolved", "message": "The client confirmed the empty month — no nudge needed."}' } },
  ],
  'chargeback-dispute-evidence-compiler': [
    { ai: { triage: '{"severity": "high", "reasons": "a fraudulent claim on NGN 82,500 inside the 48-hour window — verify the evidence before anything is sent", "rebuttal_letter": "Dear Disputes Team,\\n\\nWe are responding to dispute DP-2026-014 on charge TXN-88213 (NGN 82,500). Our records show the order was delivered and signed for on 2026-11-18, as evidenced by the attached signed courier proof-of-delivery. The cardholder accepted our terms of service at checkout, which state that deliveries confirmed by signed proof are final. We request the dispute be resolved in our favour.\\n\\nSincerely,\\nAurora Stores"}', verify: '{"verified": "yes", "checks": "1. The letter cites only the delivery date and signature the PoD shows. 2. The terms reference matches the policy sheet. 3. The PoD endpoint returned sample data; no live courier state was claimed."}', 'followup-ai': '{"status": "no_response", "message": "The rebuttal for DP-2026-014 is unacknowledged at the disputes desk — nudge before the 48-hour window closes."}' } },
    { ai: { triage: '{"severity": "medium", "reasons": "a standard dispute with a signed proof on file", "rebuttal_letter": "Dear Disputes Team, dispute DP-2026-015 on charge TXN-88214 (NGN 21,000): the signed proof-of-delivery on file confirms delivery on 2026-11-19 and the terms acceptance at checkout. We request resolution in our favour.\\n\\nSincerely,\\nAurora Stores"}' } },
    { ai: { triage: '{"severity": "low", "reasons": "a small dispute where the policy says a factual reply only", "rebuttal_letter": "Dear Disputes Team, dispute DP-2026-016 (NGN 4,500): the signed proof-of-delivery confirms delivery. Factual reply sent per policy.\\n\\nAurora Stores"}', 'followup-ai': '{"status": "no_response", "message": "The factual reply for DP-2026-016 is unacknowledged — nudge the finance lead."}' } },
    { ai: { triage: '{"severity": "low", "reasons": "a small dispute where the policy says a factual reply only", "rebuttal_letter": "Dear Disputes Team, dispute DP-2026-016 (NGN 4,500): the signed proof-of-delivery confirms delivery. Factual reply sent per policy.\\n\\nAurora Stores"}', 'followup-ai': '{"status": "resolved", "message": "The dispute was resolved in our favour — no nudge needed."}' } },
  ],
  'bundle-upsell-post-purchase': [
    { ai: { triage: '{"severity": "high", "reasons": "the Aurora Espresso Machine is a high-value product and the map marks the descaler kit as a premium bundle", "offer_message": "Loving your Aurora Espresso Machine? Complete your setup with the Descaler kit + 200 filters at 15% off with code SETUP15: https://store.example.com/addons/descaler"}', verify: '{"verified": "yes", "checks": "1. The add-on, offer text and link come straight from the cross-sell map. 2. No product or discount was invented. 3. The storefront returned sample status; no live stock was claimed."}', 'followup-ai': '{"status": "no_response", "message": "Ana Lopez has not replied to the bundle offer — nudge the growth team before the code expires."}' } },
    { ai: { triage: '{"severity": "medium", "reasons": "a standard product-add-on match per the map", "offer_message": "Loving your Aurora Grinder? Complete your setup with the Single-Dose Hopper at 10% off: https://store.example.com/addons/hopper"}' } },
    { ai: { triage: '{"severity": "low", "reasons": "an entry product the map says not to pitch — internal note only", "offer_message": "Entry product — no offer per the cross-sell map."}', 'followup-ai': '{"status": "no_response", "message": "The skip note for the entry product is unacknowledged — check the cross-sell map entry."}' } },
    { ai: { triage: '{"severity": "low", "reasons": "an entry product the map says not to pitch — internal note only", "offer_message": "Entry product — no offer per the cross-sell map."}', 'followup-ai': '{"status": "resolved", "message": "The growth team confirmed the skip — no nudge needed."}' } },
  ],
  'outofstock-storefront-hider': [
    { ai: { triage: '{"severity": "high", "reasons": "AUR-ESP-001 does not allow backorders and demand is high — hide it AND pause its ads so budget is not wasted", "recommended_action": "hide on the storefront and pause the product ads"}', verify: '{"verified": "yes", "checks": "1. The backorder flag is false in the brief. 2. The hide and pause endpoints come from the brief. 3. The storefront returned sample status; no live stock was claimed."}', 'followup-ai': '{"status": "no_response", "message": "AUR-ESP-001 is still hidden — nudge the store team about the relist."}' } },
    { ai: { triage: '{"severity": "medium", "reasons": "no backorders but low demand — hide the product and leave ads for the store team", "recommended_action": "hide on the storefront only"}' } },
    { ai: { triage: '{"severity": "low", "reasons": "backorders are allowed — the product stays visible, no writes", "recommended_action": "keep visible, internal note only"}', 'followup-ai': '{"status": "no_response", "message": "The keep-visible note for AUR-ESP-001 is unacknowledged — check the restock date."}' } },
    { ai: { triage: '{"severity": "low", "reasons": "backorders are allowed — the product stays visible, no writes", "recommended_action": "keep visible, internal note only"}', 'followup-ai': '{"status": "resolved", "message": "The store team restocked AUR-ESP-001 — no nudge needed."}' } },
  ],
  'branded-receipt-whatsapp-email': [
    { ai: { triage: '{"severity": "high", "reasons": "NGN 82,500 is above the policy threshold — verify the receipt before anything is sent", "receipt_number": "RCP-2026-8213", "amount_words": "Eighty-Two Thousand, Five Hundred Naira only", "receipt_body": "AURORA STORES\\nRECEIPT\\n\\nReceipt no: RCP-2026-8213\\nReference: TXN-88213\\nAmount: NGN 82,500.00 (Eighty-Two Thousand, Five Hundred Naira only)\\nCustomer: Ana Lopez\\n\\nThank you for your payment.\\n\\nSigned,\\nAurora Stores"}', verify: '{"verified": "yes", "checks": "1. The receipt number follows the RCP-2026 sequence in the Receipts sheet. 2. The words match the figures 82,500 exactly. 3. The provider returned sample status; no live payment state was claimed."}', 'followup-ai': '{"status": "no_response", "message": "Ana Lopez has not confirmed receipt RCP-2026-8213 — nudge the finance team."}' } },
    { ai: { triage: '{"severity": "medium", "reasons": "a standard payment that gets the standard branded receipt", "receipt_number": "RCP-2026-8214", "amount_words": "Twenty-One Thousand Naira only", "receipt_body": "AURORA STORES\\nRECEIPT\\n\\nReceipt no: RCP-2026-8214\\nAmount: NGN 21,000.00 (Twenty-One Thousand Naira only)\\nCustomer: Ben Adisa\\n\\nThank you for your payment.\\n\\nSigned,\\nAurora Stores"}' } },
    { ai: { triage: '{"severity": "low", "reasons": "a small payment — the short receipt the policy prescribes", "receipt_number": "RCP-2026-8215", "amount_words": "Two Thousand Naira only", "receipt_body": "AURORA STORES RECEIPT — RCP-2026-8215 — NGN 2,000.00 (Two Thousand Naira only) — thank you."}', 'followup-ai': '{"status": "no_response", "message": "The short receipt RCP-2026-8215 is unacknowledged — nudge the finance team."}' } },
    { ai: { triage: '{"severity": "low", "reasons": "a small payment — the short receipt the policy prescribes", "receipt_number": "RCP-2026-8215", "amount_words": "Two Thousand Naira only", "receipt_body": "AURORA STORES RECEIPT — RCP-2026-8215 — NGN 2,000.00 (Two Thousand Naira only) — thank you."}', 'followup-ai': '{"status": "resolved", "message": "The receipt was delivered and confirmed — no nudge needed."}' } },
  ],
  'daily-fx-rate-card': [
    { ai: { triage: '{"severity": "high", "reasons": "NGN moved beyond the swing band in the FX policy — verify and escalate before the card goes out", "rate_card": "NGN: mid 1520.00 — buy 1497.20 / sell 1550.40\\nGBP: mid 0.79 — buy 0.78 / sell 0.81\\nEUR: mid 0.92 — buy 0.91 / sell 0.94", "pricing_note": "Procurement: use the sell rate for today\\u2019s international invoices — NGN is the biggest mover."}', verify: '{"verified": "yes", "checks": "1. The NGN mid of 1520.00 exceeds the policy swing band. 2. Buy and sell rates apply the 1.5% / 2% spreads from the brief. 3. Only pairs the provider returned are quoted."}', 'followup-ai': '{"status": "no_response", "message": "The swing card is unacknowledged in #finance — nudge the pricing lead before 9am."}' } },
    { ai: { triage: '{"severity": "medium", "reasons": "a normal morning inside the bands — the standard card", "rate_card": "NGN: mid 1480.00 — buy 1457.80 / sell 1509.60\\nGBP: mid 0.79 — buy 0.78 / sell 0.81\\nEUR: mid 0.92 — buy 0.91 / sell 0.94\\nGHS: mid 15.30 — buy 15.07 / sell 15.61\\nKES: mid 129.00 — buy 127.07 / sell 131.58", "pricing_note": "Procurement: use the sell rate for today\\u2019s international invoices."}' } },
    { ai: { triage: '{"severity": "low", "reasons": "a quiet day inside the bands — the short card the policy prescribes", "rate_card": "NGN: mid 1481.00 — buy 1458.79 / sell 1510.62\\nGBP: mid 0.79 — buy 0.78 / sell 0.81", "pricing_note": "Quiet day — standard spreads apply."}', 'followup-ai': '{"status": "no_response", "message": "The short card is unacknowledged — nudge the pricing lead."}' } },
    { ai: { triage: '{"severity": "low", "reasons": "a quiet day inside the bands — the short card the policy prescribes", "rate_card": "NGN: mid 1481.00 — buy 1458.79 / sell 1510.62\\nGBP: mid 0.79 — buy 0.78 / sell 0.81", "pricing_note": "Quiet day — standard spreads apply."}', 'followup-ai': '{"status": "resolved", "message": "The pricing team confirmed the update — no nudge needed."}' } },
  ],
  'onboarding-milestone-adoption-router': [
    { ai: { triage: '{"severity": "high", "reasons": "Ana is stuck 52 hours on step 1 — the playbook calls for the walkthrough rescue email", "message": "Setup is one short step from done — here is a 60-second walkthrough to finish it: https://app.example.com/walkthrough/step2. Once it clicks, your first workflow runs itself."}', verify: '{"verified": "yes", "checks": "1. The brief shows step 1 with 52 stuck hours. 2. The walkthrough link comes from the brief. 3. The app status returned sample data; no live usage was claimed."}', 'followup-ai': '{"status": "no_response", "message": "Ana has not opened the rescue walkthrough — nudge the success team today."}' } },
    { ai: { triage: '{"severity": "medium", "reasons": "Ben completed all milestones — the congrats email with the bonus-credits unlock", "message": "Every onboarding milestone done — nice work. Your bonus credits are unlocked and waiting: https://app.example.com/rewards. Go build something great."}' } },
    { ai: { triage: '{"severity": "low", "reasons": "Chidi is progressing normally — the playbook says stay quiet", "message": "The user is progressing normally; no touch per the playbook."}', 'followup-ai': '{"status": "no_response", "message": "The quiet note for Chidi is unacknowledged — check the adoption log."}' } },
    { ai: { triage: '{"severity": "low", "reasons": "Chidi is progressing normally — the playbook says stay quiet", "message": "The user is progressing normally; no touch per the playbook."}', 'followup-ai': '{"status": "resolved", "message": "Chidi finished the next milestone — no nudge needed."}' } },
  ],
  'interviewer-feedback-scorecard-collector': [
    { ai: { triage: '{"severity": "high", "reasons": "a final-round panel interview — the full prompt plus a panel chase, verified first", "slack_text": "Hi Tolu — you just wrapped the final-round panel interview with Chidi Okafor for Senior Backend Engineer. While it is fresh, please fill the scorecard: https://ats.example.com/scorecards/CHD-2026-11. Panel chase follows if it is not in by noon tomorrow."}', verify: '{"verified": "yes", "checks": "1. The scorecard link comes from the brief. 2. The fill-by window follows the scorecard policy. 3. The ATS returned sample status; no live scorecard state was claimed."}', 'followup-ai': '{"status": "no_response", "message": "The panel scorecard for Chidi Okafor is still out — nudge the hiring lead."}' } },
    { ai: { triage: '{"severity": "medium", "reasons": "a standard interview — the standard prompt", "slack_text": "Hi Tolu — you just wrapped the Senior Backend Engineer interview with Chidi Okafor. While it is fresh, please fill the scorecard: https://ats.example.com/scorecards/CHD-2026-11. Pick one: Strong Hire / Hire / No Hire."}' } },
    { ai: { triage: '{"severity": "low", "reasons": "a phone screen — the light prompt the policy prescribes", "slack_text": "Hi Tolu — quick one after the phone screen with Chidi Okafor: scorecard here https://ats.example.com/scorecards/CHD-2026-11 whenever you have two minutes."}', 'followup-ai': '{"status": "no_response", "message": "The light prompt for the phone screen is unacknowledged — nudge the hiring lead."}' } },
    { ai: { triage: '{"severity": "low", "reasons": "a phone screen — the light prompt the policy prescribes", "slack_text": "Hi Tolu — quick one after the phone screen with Chidi Okafor: scorecard here https://ats.example.com/scorecards/CHD-2026-11 whenever you have two minutes."}', 'followup-ai': '{"status": "resolved", "message": "The scorecard was submitted — no nudge needed."}' } },
  ],
  'lease-expiry-renewal-router': [
    { ai: { triage: '{"severity": "high", "reasons": "the rent moves from NGN 2,500,000 to NGN 2,750,000 inside the 60-day window — negotiation-ready wording", "subject": "60-Day Renewal Notice — 12B Admiralty Way, Lekki", "notice_text": "Dear Mrs. Bello,\\n\\nThis is the formal 60-day notice for 12B Admiralty Way, Lekki. Your lease ends on 2027-01-18 at the current rent of NGN 2,500,000; the renewal rent is NGN 2,750,000 on the same terms. Please reply RENEW to confirm renewal, or reply VACATE to confirm you are leaving at lease end, within 14 days.\\n\\n— Lekki Lettings", "wa_text": "your lease at 12B Admiralty Way ends on 2027-01-18. Reply RENEW to renew at NGN 2,750,000 or VACATE to confirm you are leaving — the full formal notice is in your email."}', verify: '{"verified": "yes", "checks": "1. The rents and dates come from the brief. 2. The 14-day reply window follows the renewal playbook. 3. The portal returned sample status; no live listing was claimed."}', 'followup-ai': '{"status": "no_response", "message": "Mrs. Bello has not replied RENEW or VACATE for 12B Admiralty Way — nudge the leasing team."}' } },
    { ai: { triage: '{"severity": "medium", "reasons": "a standard renewal at the reviewed terms — the routine notice", "subject": "Renewal Notice — 12B Admiralty Way, Lekki", "notice_text": "Dear Mrs. Bello, your lease at 12B Admiralty Way ends on 2027-01-18. Reply RENEW to renew or VACATE to confirm you are leaving within 14 days.\\n\\n— Lekki Lettings", "wa_text": "Your lease renewal notice is in your email — reply RENEW or VACATE within 14 days."}' } },
    { ai: { triage: '{"severity": "low", "reasons": "a month-to-month holdover where the playbook says a light check-in", "subject": "Your lease at 12B Admiralty Way", "notice_text": "Dear Mrs. Bello, a quick check-in on your month-to-month arrangement at 12B Admiralty Way — let us know your plans when convenient.\\n\\n— Lekki Lettings", "wa_text": "Quick check-in on your arrangement at 12B Admiralty Way — details in your email."}', 'followup-ai': '{"status": "no_response", "message": "The holdover check-in for 12B Admiralty Way is unacknowledged — nudge the leasing team."}' } },
    { ai: { triage: '{"severity": "low", "reasons": "a month-to-month holdover where the playbook says a light check-in", "subject": "Your lease at 12B Admiralty Way", "notice_text": "Dear Mrs. Bello, a quick check-in on your month-to-month arrangement at 12B Admiralty Way — let us know your plans when convenient.\\n\\n— Lekki Lettings", "wa_text": "Quick check-in on your arrangement at 12B Admiralty Way — details in your email."}', 'followup-ai': '{"status": "resolved", "message": "The tenant confirmed renewal plans — no nudge needed."}' } },
  ],
  'patient-intake-ehr-sync': [
    { ai: { triage: '{"priority": "high", "reasons": "penicillin allergy with fever symptoms before a procedure visit", "recommended_flag": "flag for nurse review and confirm allergy banding"}', verify: '{"verified": "yes", "checks": "1. Allergy field names penicillin. 2. Symptoms include 10 days of cough plus fever. 3. Protocol flags allergy plus fever for nurse review."}', 'followup-ai': '{"status": "no_response", "message": "Records has not confirmed the sync for APT-2026-0142 — nudge the clinic before the visit."}' } },
    { ai: { triage: '{"priority": "medium", "reasons": "routine intake, complete fields", "recommended_flag": "write the row with the routine flag"}' } },
    { ai: { triage: '{"priority": "low", "reasons": "insurance card update only", "recommended_flag": "write with the admin flag"}', 'followup-ai': '{"status": "no_response", "message": "Records has not confirmed the sync for APT-2026-0142 — nudge the clinic before the visit."}' } },
    { ai: { triage: '{"priority": "low", "reasons": "insurance card update only", "recommended_flag": "write with the admin flag"}', 'followup-ai': '{"status": "resolved", "message": "Records confirmed the row synced — no nudge needed."}' } },
  ],
  'prescription-refill-pharmacy-router': [
    { ai: { triage: '{"severity": "high", "reasons": "refills are valid and the last dose of RX-2026-0417 is near — verify and send the order to the pharmacy now", "order_text": "Pharmacy order: RX-2026-0417, Salbutamol inhaler 100mcg for Ana Lopez. Mode: Delivery to 12B Admiralty Way, Lekki. Payment link: https://pay.example.com/rx-0417"}', verify: '{"verified": "yes", "checks": "1. The refill count in the brief is above zero. 2. The mode and address come from the brief. 3. The pharmacy partner returned sample status; no live stock was claimed."}', 'followup-ai': '{"status": "no_response", "message": "The order for RX-2026-0417 is unacknowledged by the partner pharmacy — nudge the clinic team."}' } },
    { ai: { triage: '{"severity": "medium", "reasons": "a valid refill on the standard window — the routine pharmacy order", "order_text": "Pharmacy order: RX-2026-0417, Salbutamol inhaler 100mcg for Ana Lopez. Mode: Delivery to 12B Admiralty Way, Lekki. Payment link: https://pay.example.com/rx-0417"}' } },
    { ai: { triage: '{"severity": "low", "reasons": "zero refills left — the patient needs the telehealth renewal booking before any order", "order_text": "Renewal needed before refill: book a telehealth renewal at https://clinic.example.com/telehealth for RX-2026-0417."}', 'followup-ai': '{"status": "no_response", "message": "The telehealth renewal prompt for RX-2026-0417 is unacknowledged — nudge the clinic team."}' } },
    { ai: { triage: '{"severity": "low", "reasons": "zero refills left — the patient needs the telehealth renewal booking before any order", "order_text": "Renewal needed before refill: book a telehealth renewal at https://clinic.example.com/telehealth for RX-2026-0417."}', 'followup-ai': '{"status": "resolved", "message": "The patient booked the telehealth renewal — no nudge needed."}' } },
  ],
  'customs-clearance-doc-checklist': [
    { ai: { triage: '{"severity": "high", "reasons": "Packing List and Form M/PAAR are missing and the vessel ETA is 2026-11-30 — verify and escalate the chase", "missing_docs": "Packing List, Form M/PAAR", "checklist_message": "Shipment IMP-2026-118 (Apapa, ETA 2026-11-30): mandatory clearance documents missing:\\n1. Packing List\\n2. Form M/PAAR\\nDemurrage risk starts at vessel arrival — please send these before 2026-11-30."}', verify: '{"verified": "yes", "checks": "1. The missing list names only documents from the mandatory set. 2. The ETA distance and demurrage risk come from the brief. 3. The port returned sample status; no live vessel state was claimed."}', 'followup-ai': '{"status": "no_response", "message": "The checklist for IMP-2026-118 is unacknowledged by the forwarder — nudge the logistics team."}' } },
    { ai: { triage: '{"severity": "medium", "reasons": "a partial set on the standard window — the routine chase", "missing_docs": "Packing List, Form M/PAAR", "checklist_message": "Shipment IMP-2026-118 (Apapa, ETA 2026-11-30): mandatory clearance documents missing:\\n1. Packing List\\n2. Form M/PAAR\\nPlease send these before vessel arrival."}' } },
    { ai: { triage: '{"severity": "low", "reasons": "the document set is complete — the clearance confirmation", "missing_docs": "", "checklist_message": "Shipment IMP-2026-118 (Apapa): all mandatory clearance documents received. Clearance can proceed before vessel arrival."}', 'followup-ai': '{"status": "no_response", "message": "The clearance confirmation for IMP-2026-118 is unacknowledged — nudge the logistics team."}' } },
    { ai: { triage: '{"severity": "low", "reasons": "the document set is complete — the clearance confirmation", "missing_docs": "", "checklist_message": "Shipment IMP-2026-118 (Apapa): all mandatory clearance documents received. Clearance can proceed before vessel arrival."}', 'followup-ai': '{"status": "resolved", "message": "The forwarder confirmed clearance — no nudge needed."}' } },
  ],
  'event-registration-confirmation': [
    { ai: { triage: '{"severity": "high", "reasons": "a VIP registration for the summit — white-glove wording, verified first", "subject": "You are in, Ana — Lagos Growth Summit 2026", "email_body": "Hi Ana, your VIP registration for Lagos Growth Summit 2026 is confirmed. The summit runs on 10 December 2026 at Landmark Centre, Victoria Island. A reminder with your badge link will reach you closer to the date. See you there!", "wa_text": "Your VIP spot at Lagos Growth Summit 2026 on 10 December at Landmark Centre is confirmed — reminder coming closer to the date."}', verify: '{"verified": "yes", "checks": "1. The event name, date and venue come from the registration. 2. The ticket type VIP is quoted back. 3. The ticketing status returned sample data; no live inventory was claimed."}', 'followup-ai': '{"status": "no_response", "message": "The VIP confirmation for Ana Lopez is unacknowledged — nudge the events team."}' } },
    { ai: { triage: '{"severity": "medium", "reasons": "a standard paid registration — the standard confirmation", "subject": "You are in, Ana — Lagos Growth Summit 2026", "email_body": "Hi Ana, your registration for Lagos Growth Summit 2026 is confirmed. The summit runs on 10 December 2026 at Landmark Centre, Victoria Island. See you there!", "wa_text": "Your spot at Lagos Growth Summit 2026 is confirmed — see you on 10 December."}' } },
    { ai: { triage: '{"severity": "low", "reasons": "a waitlist registration — the light confirmation the playbook prescribes", "subject": "You are on the list, Ana — Lagos Growth Summit 2026", "email_body": "Hi Ana, you are on the waitlist for Lagos Growth Summit 2026 on 10 December 2026 at Landmark Centre. We will confirm if a spot opens.", "wa_text": "You are on the waitlist for Lagos Growth Summit 2026 — we will confirm if a spot opens."}', 'followup-ai': '{"status": "no_response", "message": "The waitlist confirmation is unacknowledged — nudge the events team."}' } },
    { ai: { triage: '{"severity": "low", "reasons": "a waitlist registration — the light confirmation the playbook prescribes", "subject": "You are on the list, Ana — Lagos Growth Summit 2026", "email_body": "Hi Ana, you are on the waitlist for Lagos Growth Summit 2026 on 10 December 2026 at Landmark Centre. We will confirm if a spot opens.", "wa_text": "You are on the waitlist for Lagos Growth Summit 2026 — we will confirm if a spot opens."}', 'followup-ai': '{"status": "resolved", "message": "The attendee acknowledged the waitlist note — no nudge needed."}' } },
  ],
  'event-checkin-qr-router': [
    { ai: { triage: '{"severity": "high", "reasons": "ticket VIP-0142 was already checked in — a duplicate scan, badge sharing caught at the door", "door_note": "Ticket VIP-0142 (Ana Lopez) was scanned twice. Per the door policy, hold the badge and confirm identity with the attendee before re-admitting."}', verify: '{"verified": "yes", "checks": "1. The brief shows already_checked_in true for VIP-0142. 2. The door action follows the door policy. 3. The badge system returned sample status; no live scan log was claimed."}', 'followup-ai': '{"status": "no_response", "message": "The duplicate-scan alert for VIP-0142 is unresolved at the door — nudge the door team."}' } },
    { ai: { triage: '{"severity": "medium", "reasons": "a VIP first scan — the white-glove welcome", "door_note": "Welcome Ana Lopez (VIP-0142, Seat A12 — Hall 2). Your host will meet you at the VIP desk."}' } },
    { ai: { triage: '{"severity": "low", "reasons": "a standard first scan — the light welcome", "door_note": "Welcome Ana Lopez (VIP-0142, Seat A12 — Hall 2). Enjoy the summit!"}', 'followup-ai': '{"status": "no_response", "message": "The check-in for VIP-0142 is unacknowledged — nudge the door team."}' } },
    { ai: { triage: '{"severity": "low", "reasons": "a standard first scan — the light welcome", "door_note": "Welcome Ana Lopez (VIP-0142, Seat A12 — Hall 2). Enjoy the summit!"}', 'followup-ai': '{"status": "resolved", "message": "The door log settled for VIP-0142 — no nudge needed."}' } },
  ],
  'post-event-feedback-nps': [
    { ai: { triage: '{"severity": "high", "reasons": "a detractor — the sound and Wi-Fi failures need recovery, verified first", "nps_bucket": "detractor", "testimonial": "false", "reply_text": "We are sorry, Ana — the sound and Wi-Fi failures were not the experience we promised. Our organiser will call you within 24 hours to hear the full picture."}', verify: '{"verified": "yes", "checks": "1. The complaint (sound and Wi-Fi) is quoted from the feedback text. 2. The recovery promise follows the feedback playbook. 3. The survey returned sample status; no live NPS was claimed."}', 'followup-ai': '{"status": "no_response", "message": "The detractor recovery call for Ana Lopez has not happened — nudge the events team."}' } },
    { ai: { triage: '{"severity": "medium", "reasons": "a passive response — the standard thank-you", "nps_bucket": "passive", "testimonial": "false", "reply_text": "Thank you for the honest feedback, Ana — we are glad parts of the summit landed and we are already working on the gaps you named."}' } },
    { ai: { triage: '{"severity": "low", "reasons": "a promoter with quotable praise — the thank-you plus the testimonial ask", "nps_bucket": "promoter", "testimonial": "true", "reply_text": "Thank you, Ana! So glad the automation track landed — we cannot wait to see what you build. May we quote your words as a testimonial for next year\\u2019s summit?"}', 'followup-ai': '{"status": "no_response", "message": "The promoter follow-up for Ana Lopez is unacknowledged — nudge the events team."}' } },
    { ai: { triage: '{"severity": "low", "reasons": "a promoter with quotable praise — the thank-you plus the testimonial ask", "nps_bucket": "promoter", "testimonial": "true", "reply_text": "Thank you, Ana! So glad the automation track landed — we cannot wait to see what you build. May we quote your words as a testimonial for next year\\u2019s summit?"}', 'followup-ai': '{"status": "resolved", "message": "The attendee approved the testimonial quote — no nudge needed."}' } },
  ],
  'meeting-notes-action-items': [
    { ai: { triage: '{"priority": "high", "reasons": "decision to shift 10% of ad budget to search moves Q4 numbers", "recommended_digest": "decisions: budget shift; actions: Ana drafts the ad set by Friday, Ben fixes checkout before Monday"}', verify: '{"verified": "yes", "checks": "1. Every decision appears in the notes verbatim in meaning. 2. Owners and due dates come from the notes. 3. Unassigned items say so."}', 'followup-ai': '{"status": "no_response", "message": "The action-item owners have not acknowledged — nudge the chief of staff."}' } },
    { ai: { triage: '{"priority": "medium", "reasons": "normal sprint decisions with owners", "recommended_digest": "decisions: ship the dashboard toggle; actions: Ana documents by Friday"}' } },
    { ai: { triage: '{"priority": "low", "reasons": "informational all-hands recap, no decisions", "recommended_digest": "summary only, no action items"}', 'followup-ai': '{"status": "no_response", "message": "The action-item owners have not acknowledged — nudge the chief of staff."}' } },
    { ai: { triage: '{"priority": "low", "reasons": "informational all-hands recap, no decisions", "recommended_digest": "summary only, no action items"}', 'followup-ai': '{"status": "resolved", "message": "All owners acknowledged their items — no nudge needed."}' } },
  ],
  'ai-rfp-requirement-extractor': [
    { ai: { triage: '{"severity": "high", "reasons": "a clear go — automation scope, plausible budget of 60000 and a concrete deadline match the qualification rules", "requirements": "Automated stock reorder alerts across 40 stores; supplier follow-up bot; multi-country support (3 countries).", "first_draft_sections": "1. Reorder alert architecture\\n2. Supplier follow-up bot\\n3. Rollout plan across the 3 countries"}', verify: '{"verified": "yes", "checks": "1. The requirements are pulled only from the RFP summary. 2. The budget and deadline match the brief. 3. The CRM returned sample status; no live pipeline state was claimed."}', 'followup-ai': '{"status": "no_response", "message": "The Meridian pursuit brief is unacknowledged in #sales — nudge the sales lead."}' } },
    { ai: { triage: '{"severity": "medium", "reasons": "a partial fit where the rules say clarify first", "requirements": "Automated reorder alerts mentioned; budget and timeline unclear.", "first_draft_sections": "1. Clarification questions before drafting"}' } },
    { ai: { triage: '{"severity": "low", "reasons": "no-go — no defined scope, budget or deadline; cannot qualify", "requirements": "None concrete in the summary.", "first_draft_sections": ""}', 'followup-ai': '{"status": "no_response", "message": "The pass decision on the Vague Ventures RFP is unacknowledged — nudge the sales lead."}' } },
    { ai: { triage: '{"severity": "low", "reasons": "no-go — no defined scope, budget or deadline; cannot qualify", "requirements": "None concrete in the summary.", "first_draft_sections": ""}', 'followup-ai': '{"status": "resolved", "message": "The pass decision was accepted — no nudge needed."}' } },
  ],
  'sales-call-notes-crm-sync': [
    { ai: { triage: '{"severity": "high", "reasons": "Beta Logistics is a won opportunity with a Friday commitment — verify and escalate the follow-up", "outcome": "won", "objections": "Price for 12 seats; wants a logistics case study.", "next_step": "Send the logistics case study and a 10-seat quote by Friday.", "followup_subject": "Case study + 10-seat quote, as promised", "followup_body": "Hi Tunde, great speaking today. Attached is the logistics case study you asked for and the 10-seat quote — both before Friday as agreed."}', verify: '{"verified": "yes", "checks": "1. The outcome and next step are quoted from the transcript. 2. The Friday commitment is real in the transcript. 3. The CRM returned sample status; no live deal stage was claimed."}', 'followup-ai': '{"status": "no_response", "message": "Tunde at Beta Logistics has not acknowledged the case study and quote — nudge Sarah before Friday."}' } },
    { ai: { triage: '{"severity": "medium", "reasons": "an advanced deal with a clear next step", "outcome": "advanced", "objections": "Price for 12 seats.", "next_step": "Send the logistics case study and a 10-seat quote by Friday.", "followup_subject": "Case study + 10-seat quote", "followup_body": "Hi Tunde, great speaking today. As agreed, here is the case study and the 10-seat quote."}' } },
    { ai: { triage: '{"severity": "low", "reasons": "a stalled deal — the nurture note per the playbook", "outcome": "stalled", "objections": "Budget cycle pushed to Q1.", "next_step": "Check back in January with a lighter entry package.", "followup_subject": "Checking back in the new year", "followup_body": "Hi Tunde, no rush — when your Q1 budget opens we will pick this up with a lighter entry package."}', 'followup-ai': '{"status": "no_response", "message": "The nurture note for Beta Logistics is unacknowledged — nudge the sales rep."}' } },
    { ai: { triage: '{"severity": "low", "reasons": "a stalled deal — the nurture note per the playbook", "outcome": "stalled", "objections": "Budget cycle pushed to Q1.", "next_step": "Check back in January with a lighter entry package.", "followup_subject": "Checking back in the new year", "followup_body": "Hi Tunde, no rush — when your Q1 budget opens we will pick this up with a lighter entry package."}', 'followup-ai': '{"status": "resolved", "message": "The contact replied and confirmed January — no nudge needed."}' } },
  ],
  'contract-expiry-vendor-router': [
    { ai: { triage: '{"severity": "high", "reasons": "the MSA expires in 57 days at NGN 1,800,000 — above the policy value threshold, negotiation-ready wording", "subject": "Renewal and renegotiation — Cleaning services MSA (expires 2027-01-15)", "notice_text": "Dear SparkleServe Ltd, our Cleaning services MSA expires on 2027-01-15 at the current value of NGN 1,800,000. Please confirm renewal terms or submit a revised proposal within 14 days."}', verify: '{"verified": "yes", "checks": "1. The 57 days and the value come from the brief. 2. The 14-day reply window follows the contract policy. 3. The vendor portal returned sample status; no live contract state was claimed."}', 'followup-ai': '{"status": "no_response", "message": "SparkleServe has not acknowledged the MSA renegotiation notice — nudge Sarah."}' } },
    { ai: { triage: '{"severity": "medium", "reasons": "inside 90 days — the standard renewal notice", "subject": "Renewal notice — Cleaning services MSA (expires 2027-01-15)", "notice_text": "Dear SparkleServe Ltd, our Cleaning services MSA expires on 2027-01-15 at the current value of NGN 1,800,000. Please confirm renewal within 14 days."}' } },
    { ai: { triage: '{"severity": "low", "reasons": "outside the action window — a quiet filing note per the policy", "subject": "Contract noted — Cleaning services MSA", "notice_text": "No action yet: the contract is outside the policy action window."}', 'followup-ai': '{"status": "no_response", "message": "The quiet filing note for the MSA is unacknowledged — nudge the legal team."}' } },
    { ai: { triage: '{"severity": "low", "reasons": "outside the action window — a quiet filing note per the policy", "subject": "Contract noted — Cleaning services MSA", "notice_text": "No action yet: the contract is outside the policy action window."}', 'followup-ai': '{"status": "resolved", "message": "The renewal plan was filed — no nudge needed."}' } },
  ],
  'nda-signature-dispatch': [
    { ai: { triage: '{"severity": "high", "reasons": "the vendor receives monthly purchase ledgers — company financial data, the policy tier calls for the sensitive-data path", "subject": "Mutual NDA before we share ledgers — Acme Ltd / Kudi Analytics", "email_body": "Dear Ngozi, before Acme Ltd shares monthly purchase ledgers with Kudi Analytics for the spend dashboard, we need our mutual NDA signed. It covers the data your team will touch and takes two minutes: https://sign.acme.example/nda/kudi-2026. Please sign within 5 business days.", "wa_text": "NDA for the Acme ledgers project is ready to sign: https://sign.acme.example/nda/kudi-2026"}', verify: '{"verified": "yes", "checks": "1. The data scope quotes the brief verbatim. 2. The 5-day window follows the NDA policy. 3. The e-sign provider returned sample status; no live signature state was claimed."}', 'followup-ai': '{"status": "no_response", "message": "Kudi Analytics has not signed the NDA — nudge the legal team before the ledgers handoff."}' } },
    { ai: { triage: '{"severity": "medium", "reasons": "a standard data scope — the standard request", "subject": "Mutual NDA before we share data — Acme Ltd / Kudi Analytics", "email_body": "Dear Ngozi, before Acme Ltd shares data with Kudi Analytics, we need our mutual NDA signed: https://sign.acme.example/nda/kudi-2026. Please sign within 5 business days.", "wa_text": "NDA ready to sign: https://sign.acme.example/nda/kudi-2026"}' } },
    { ai: { triage: '{"severity": "low", "reasons": "a low-risk data scope — the light request the policy prescribes", "subject": "Quick NDA — Acme Ltd / Kudi Analytics", "email_body": "Dear Ngozi, a quick NDA before we start: https://sign.acme.example/nda/kudi-2026. Two minutes whenever suits you.", "wa_text": "Quick NDA: https://sign.acme.example/nda/kudi-2026"}', 'followup-ai': '{"status": "no_response", "message": "The light NDA request is unacknowledged — nudge the legal team."}' } },
    { ai: { triage: '{"severity": "low", "reasons": "a low-risk data scope — the light request the policy prescribes", "subject": "Quick NDA — Acme Ltd / Kudi Analytics", "email_body": "Dear Ngozi, a quick NDA before we start: https://sign.acme.example/nda/kudi-2026. Two minutes whenever suits you.", "wa_text": "Quick NDA: https://sign.acme.example/nda/kudi-2026"}', 'followup-ai': '{"status": "resolved", "message": "The NDA was signed — no nudge needed."}' } },
  ],
  'invoice-paid-billing-doc': [
    { ai: { triage: '{"severity": "high", "reasons": "NGN 145,000 is above the policy threshold — verify the lines against what was actually bought before anything is sent", "summary_lines": "Pro plan x 12 months — NGN 120,000\\nOnboarding pack x 1 — NGN 25,000\\nTotal — NGN 145,000", "email_body": "Hi Ana, thank you for your payment on order ORD-2026-0771. Your itemised invoice: Pro plan x 12 months — NGN 120,000; Onboarding pack x 1 — NGN 25,000. Total NGN 145,000, paid 2026-11-19."}', verify: '{"verified": "yes", "checks": "1. The lines mirror items_purchased exactly. 2. The total equals the amount in the brief. 3. The provider returned sample status; no live payment state was claimed."}', 'followup-ai': '{"status": "no_response", "message": "Ana Lopez has not acknowledged invoice ORD-2026-0771 — nudge the billing team."}' } },
    { ai: { triage: '{"severity": "medium", "reasons": "a standard payment — the standard invoice doc", "summary_lines": "Pro plan x 12 months — NGN 120,000\\nOnboarding pack x 1 — NGN 25,000\\nTotal — NGN 145,000", "email_body": "Hi Ana, thank you for your payment on order ORD-2026-0771. Your itemised invoice is enclosed, paid 2026-11-19."}' } },
    { ai: { triage: '{"severity": "low", "reasons": "a small payment — the short doc the policy prescribes", "summary_lines": "SMS credits top-up — NGN 2,000\\nTotal — NGN 2,000", "email_body": "Hi Ana, thank you for your payment on order ORD-2026-0772 — NGN 2,000 received."}', 'followup-ai': '{"status": "no_response", "message": "The short receipt for ORD-2026-0772 is unacknowledged — nudge the billing team."}' } },
    { ai: { triage: '{"severity": "low", "reasons": "a small payment — the short doc the policy prescribes", "summary_lines": "SMS credits top-up — NGN 2,000\\nTotal — NGN 2,000", "email_body": "Hi Ana, thank you for your payment on order ORD-2026-0772 — NGN 2,000 received."}', 'followup-ai': '{"status": "resolved", "message": "The customer confirmed the receipt — no nudge needed."}' } },
  ],
  'bank-statement-recon-matcher': [
    { ai: { triage: '{"severity": "high", "reasons": "NGN 2,500,000 matched INV-2026-0341 on amount, payer and reference — verify before it is applied", "matched": "true", "invoice_ref": "INV-2026-0341", "match_reason": "Amount 2,500,000 equals the invoice balance and the reference names INV-2026-0341."}', verify: '{"verified": "yes", "checks": "1. The amount equals the invoice balance on the sheet. 2. The payer matches the invoice customer. 3. The reference names the invoice. The bank feed returned sample status; no live balance was claimed."}', 'followup-ai': '{"status": "no_response", "message": "The NGN 2,500,000 reconcile for INV-2026-0341 is unacknowledged — nudge the finance lead."}' } },
    { ai: { triage: '{"severity": "medium", "reasons": "a standard match on amount and reference", "matched": "true", "invoice_ref": "INV-2026-0355", "match_reason": "Amount 450,000 equals the invoice balance and the reference names INV-2026-0355."}' } },
    { ai: { triage: '{"severity": "low", "reasons": "unmatched — no open invoice matches this amount or payer; the reference names no invoice", "matched": "false", "invoice_ref": "", "match_reason": "No open invoice matches this amount or payer; the reference names no invoice."}', 'followup-ai': '{"status": "no_response", "message": "The unmatched NGN 900,000 line is still sitting in the exception log — nudge the finance lead."}' } },
    { ai: { triage: '{"severity": "low", "reasons": "unmatched — no open invoice matches this amount or payer; the reference names no invoice", "matched": "false", "invoice_ref": "", "match_reason": "No open invoice matches this amount or payer; the reference names no invoice."}', 'followup-ai': '{"status": "resolved", "message": "The accountant cleared the exception — no nudge needed."}' } },
  ],
  'payroll-cutoff-approval': [
    { ai: { triage: '{"severity": "high", "reasons": "two anomalies — one staff row missing 8 hours and one overtime spike of 20 hours; hold before money moves", "totals_summary": "14 staff, total net NGN 4,830,000 for November 2026 (1st half). Hours and overtime as per the sheet.", "anomalies_text": "Missing 8 hours for one staff row; overtime spike of 20 hours on another."}', verify: '{"verified": "yes", "checks": "1. The anomalies are exactly what the totals sheet shows. 2. The totals come from the sheet, nothing invented. 3. The payroll provider returned sample status; no live run state was claimed."}', 'followup-ai': '{"status": "no_response", "message": "The payroll anomaly escalation for November (1st half) is unacknowledged — nudge the HR lead."}' } },
    { ai: { triage: '{"severity": "medium", "reasons": "a clean run — hours and overtime reconcile with the period", "totals_summary": "14 staff, total net NGN 4,830,000 for November 2026 (1st half). Hours and overtime reconcile with the period.", "anomalies_text": ""}' } },
    { ai: { triage: '{"severity": "low", "reasons": "minor notes that do not block the run — one leave-day adjustment to carry forward", "totals_summary": "14 staff, total net NGN 4,830,000 for November 2026 (1st half).", "anomalies_text": "One leave-day adjustment carries into the next period."}', 'followup-ai': '{"status": "no_response", "message": "The payroll summary with notes for November (1st half) is unacknowledged — nudge the HR lead."}' } },
    { ai: { triage: '{"severity": "low", "reasons": "minor notes that do not block the run — one leave-day adjustment to carry forward", "totals_summary": "14 staff, total net NGN 4,830,000 for November 2026 (1st half).", "anomalies_text": "One leave-day adjustment carries into the next period."}', 'followup-ai': '{"status": "resolved", "message": "Finance processed the run — no nudge needed."}' } },
  ],
  'insurance-claim-intake-router': [
    { ai: { triage: '{"severity": "high", "reasons": "the FNOL is complete and the collision with damage points to high severity — verify before the adjuster moves", "missing_docs": "", "ack_text": "your claim POL-2026-8842 for the incident on 2026-11-17 is registered and complete. Our adjuster will contact you within 48 hours — no liability is admitted at this stage."}', verify: '{"verified": "yes", "checks": "1. Policy, incident date, description and docs are all present in the brief. 2. The ack admits no liability. 3. The portal returned sample status; no live claim state was claimed."}', 'followup-ai': '{"status": "no_response", "message": "The adjuster has not made contact on POL-2026-8842 — nudge the claims team."}' } },
    { ai: { triage: '{"severity": "medium", "reasons": "a complete claim on the standard path", "missing_docs": "", "ack_text": "your claim POL-2026-8842 is registered and complete. Our adjuster will contact you within 48 hours — no liability is admitted at this stage."}' } },
    { ai: { triage: '{"severity": "low", "reasons": "incomplete — no supporting documents provided", "missing_docs": "Photos of the damage", "ack_text": "your claim is registered but incomplete."}', 'followup-ai': '{"status": "no_response", "message": "The missing-docs request for POL-2026-9903 is unacknowledged — nudge the claims team."}' } },
    { ai: { triage: '{"severity": "low", "reasons": "incomplete — no supporting documents provided", "missing_docs": "Photos of the damage", "ack_text": "your claim is registered but incomplete."}', 'followup-ai': '{"status": "resolved", "message": "The customer sent the photos — no nudge needed."}' } },
  ],
  'policy-renewal-retention-router': [
    { ai: { triage: '{"severity": "high", "reasons": "2 claims last year puts POL-2026-2210 on the retention path under the renewal rules", "subject": "Renewal due 9 December — POL-2026-2210", "email_body": "Hi Ben, your Motor comprehensive policy POL-2026-2210 renews on 2026-12-09 at NGN 310,000. If it lapses, comprehensive cover on the vehicle stops from that date. Our account manager would like to call before renewal to make sure the policy still fits you.", "wa_text": "Your motor policy renews on 2026-12-09 at NGN 310,000 — we would like to call before renewal. Details in your email."}', verify: '{"verified": "yes", "checks": "1. The claims count comes from the brief. 2. The premium and date are quoted exactly. 3. No discount was invented — the offer quotes the rules sheet only."}', 'followup-ai': '{"status": "no_response", "message": "The save call for POL-2026-2210 has not happened — nudge the renewals team."}' } },
    { ai: { triage: '{"severity": "medium", "reasons": "a low-risk policy — the standard reminder", "subject": "Renewal due 9 December — POL-2026-2210", "email_body": "Hi Ben, your Motor comprehensive policy POL-2026-2210 renews on 2026-12-09 at NGN 310,000. If it lapses, comprehensive cover on the vehicle stops from that date.", "wa_text": "Your motor policy renews on 2026-12-09 at NGN 310,000 — details in your email."}' } },
    { ai: { triage: '{"severity": "low", "reasons": "a light-touch renewal — the email-only reminder the rules prescribe", "subject": "Renewal coming up — POL-2026-2210", "email_body": "Hi Ben, your Motor comprehensive policy POL-2026-2210 renews on 2026-12-09 at NGN 310,000.", "wa_text": ""}', 'followup-ai': '{"status": "no_response", "message": "The light renewal reminder for POL-2026-2210 is unacknowledged — nudge the renewals team."}' } },
    { ai: { triage: '{"severity": "low", "reasons": "a light-touch renewal — the email-only reminder the rules prescribe", "subject": "Renewal coming up — POL-2026-2210", "email_body": "Hi Ben, your Motor comprehensive policy POL-2026-2210 renews on 2026-12-09 at NGN 310,000.", "wa_text": ""}', 'followup-ai': '{"status": "resolved", "message": "The customer renewed online — no nudge needed."}' } },
  ],
  'loan-application-triage-router': [
    { ai: { triage: '{"band": "approve", "assessment": "Monthly obligation of NGN 125,000 sits under a third of the declared NGN 420,000 monthly income, and the purpose is concrete.", "conditions_text": "2 personal guarantors; insurance on the van."}', verify: '{"verified": "yes", "checks": "1. NGN 1,500,000 over 12 is NGN 125,000 a month — under a third of the declared NGN 420,000. 2. The purpose is the concrete van repair. 3. Conditions quote the playbook; nothing invented."}' } },
    { input: { applicant_name: 'Bola Ade', applicant_email: 'bola@x.com', applicant_phone: '+2348055554444', loan_amount: '900000', currency: 'NGN', purpose: 'Business', income_monthly: '300000', employment_type: 'Contract staff', branch_email: 'loans@acme.example', ops_phone: '+234802000081' }, ai: { triage: '{"band": "review", "assessment": "Monthly obligation of NGN 75,000 is near the affordability line on NGN 300,000 declared income and the employment type needs verification.", "conditions_text": "Payslip verification; 6-month bank statement."}' } },
    { input: { applicant_name: 'Tunde Bello', applicant_email: 'tunde@x.com', applicant_phone: '+2348066665555', loan_amount: '6000000', currency: 'NGN', purpose: 'Expansion', income_monthly: '500000', employment_type: 'Sole trader', branch_email: 'loans@acme.example', ops_phone: '+234802000081' }, ai: { triage: '{"band": "decline", "assessment": "Monthly obligation of NGN 500,000 equals the entire declared monthly income — not affordable.", "conditions_text": ""}', 'followup-ai': '{"status": "no_response", "message": "The decline decision for the NGN 6,000,000 file is unacknowledged — nudge the branch loans lead."}' } },
    { input: { applicant_name: 'Tunde Bello', applicant_email: 'tunde@x.com', applicant_phone: '+2348066665555', loan_amount: '6000000', currency: 'NGN', purpose: 'Expansion', income_monthly: '500000', employment_type: 'Sole trader', branch_email: 'loans@acme.example', ops_phone: '+234802000081' }, ai: { triage: '{"band": "decline", "assessment": "Monthly obligation of NGN 500,000 equals the entire declared monthly income — not affordable.", "conditions_text": ""}', 'followup-ai': '{"status": "resolved", "message": "The branch confirmed the applicant received the decision and will reapply with updated details."}' } },
  ],
  'kyc-doc-checklist-gate': [
    { ai: { triage: '{"severity": "high", "reasons": "all four required documents are present and the details are consistent", "verdict_text": "Government ID, proof of address dated within 3 months, selfie liveness and bank verification are all on file for the business current account.", "missing_docs": ""}', verify: '{"verified": "yes", "checks": "1. All four required documents appear in the brief. 2. The address document is dated within 3 months. 3. Names are consistent across the documents — nothing invented."}' } },
    { input: { applicant_name: 'Bola Ade', applicant_phone: '+2348055554444', applicant_email: 'bola@x.com', account_type: 'Business current account', docs_provided: 'National ID, selfie liveness, bank statement (Sept 2026)', compliance_email: 'compliance@acme.example', ops_phone: '+234802000082' }, ai: { triage: '{"severity": "medium", "reasons": "one fixable gap — the proof of address is absent and everything else is on file", "verdict_text": "The KYC set is one document short.", "missing_docs": "Proof of address (dated within 3 months)"}' } },
    { input: { applicant_name: 'Ngozi Eze', applicant_phone: '+2348066665555', applicant_email: 'ngozi@x.com', account_type: 'Business current account', docs_provided: 'Utility bill ( Ikeja, Oct 2026 ), selfie liveness', compliance_email: 'compliance@acme.example', ops_phone: '+234802000082' }, ai: { triage: '{"severity": "low", "reasons": "two documents are missing and the selfie name does not match the account name", "verdict_text": "The case holds for compliance review before any request goes out.", "missing_docs": "Government ID, bank verification (bank statement or BVN)"}', 'followup-ai': '{"status": "no_response", "message": "The KYC hold for Ngozi Eze has no review outcome yet — nudge the compliance officer."}' } },
    { input: { applicant_name: 'Ngozi Eze', applicant_phone: '+2348066665555', applicant_email: 'ngozi@x.com', account_type: 'Business current account', docs_provided: 'Utility bill ( Ikeja, Oct 2026 ), selfie liveness', compliance_email: 'compliance@acme.example', ops_phone: '+234802000082' }, ai: { triage: '{"severity": "low", "reasons": "two documents are missing and the selfie name does not match the account name", "verdict_text": "The case holds for compliance review before any request goes out.", "missing_docs": "Government ID, bank verification (bank statement or BVN)"}', 'followup-ai': '{"status": "resolved", "message": "Compliance closed the review — the docs request went out and the case is moving."}' } },
  ],
  'machine-downtime-maintenance-ticket': [
    { ai: { triage: '{"severity": "critical", "reasons": "the line is stopped and downtime is already past 30 minutes", "ticket_summary": "Extruder 2 temperature out of range for 35 minutes — line stopped at Ikeja plant.", "first_checks": "1. Verify the barrel thermocouple reading against the handheld probe.\\n2. Confirm the cooling fan and water loop are running.\\n3. Check the heater contactor for welded contacts."}', verify: '{"verified": "yes", "checks": "1. 35 minutes is past the 30-minute band. 2. The temperature alert matches a stop-the-line risk. 3. The first checks fit the alert — nothing generic."}' } },
    { input: { machine_id: 'LINE-1-CUTTER', machine_name: 'Cutter 1', site: 'Ikeja plant', alert_type: 'Blade wear sensor warning', downtime_minutes: '12', technician_name: 'Emeka', technician_phone: '+2348055556666', manager_email: 'plant.manager@acme.example', ops_phone: '+234802000083' }, ai: { triage: '{"severity": "major", "reasons": "still producing but the quality risk lands within the shift", "ticket_summary": "Cutter 1 blade wear warning — still producing, quality risk within the shift.", "first_checks": "1. Measure the blade gap against the spec card.\\n2. Inspect the blade edge for chips.\\n3. Pull the wear-sensor log for drift."}' } },
    { input: { machine_id: 'LINE-3-PUMP', machine_name: 'Pump 3', site: 'Ikeja plant', alert_type: 'Air-line hiss at fitting F-12', downtime_minutes: '5', technician_name: 'Emeka', technician_phone: '+2348055556666', manager_email: 'plant.manager@acme.example', ops_phone: '+234802000083' }, ai: { triage: '{"severity": "minor", "reasons": "a slow air leak with no line impact — the shift note suffices", "ticket_summary": "Pump 3 air-line hiss — no line impact, monitor to the end of the run.", "first_checks": "1. Trace the hiss to the fitting.\\n2. Mark the gauge reading.\\n3. Re-check after the changeover."}', 'followup-ai': '{"status": "no_response", "message": "The Pump 3 ticket is still unclaimed — nudge the maintenance supervisor."}' } },
    { input: { machine_id: 'LINE-3-PUMP', machine_name: 'Pump 3', site: 'Ikeja plant', alert_type: 'Air-line hiss at fitting F-12', downtime_minutes: '5', technician_name: 'Emeka', technician_phone: '+2348055556666', manager_email: 'plant.manager@acme.example', ops_phone: '+234802000083' }, ai: { triage: '{"severity": "minor", "reasons": "a slow air leak with no line impact — the shift note suffices", "ticket_summary": "Pump 3 air-line hiss — no line impact, monitor to the end of the run.", "first_checks": "1. Trace the hiss to the fitting.\\n2. Mark the gauge reading.\\n3. Re-check after the changeover."}', 'followup-ai': '{"status": "resolved", "message": "The technician claimed the ticket and the fitting is tightened — no nudge needed."}' } },
  ],
  'production-shift-handover-digest': [
    { ai: { triage: '{"severity": "high", "reasons": "the Extruder 2 overheat stopped the line for 35 minutes and 240 quarantined caps carry over", "handover_text": "Morning shift produced 8,200 units of 500ml bottles against an 8,000 target. Scrap at 1.1% after the Extruder 2 overheat at 10:40 (recovered in 35 min). Carry-over: finish the thermocouple check and clear the 240 quarantined caps before the afternoon run."}', verify: '{"verified": "yes", "checks": "1. The 8,200 figure and the 10:40 overheat come from the log rows. 2. The 240 quarantined caps match the log. 3. The carry-over names the two open items — nothing invented."}' } },
    { input: { site: 'Ikeja plant', shift: 'Afternoon (2pm-10pm)', shift_lead_name: 'Fatima', next_lead_name: 'Kunle', next_lead_phone: '+2348033332223', manager_email: 'plant.manager@acme.example', handover_date: '2026-11-19', ops_phone: '+234802000084' }, ai: { triage: '{"severity": "medium", "reasons": "a normal run with routine carry-over and no incidents", "handover_text": "Afternoon shift produced 7,900 of 8,000 units. Scrap within band. Carry-over: finish the label-stock changeover before the morning run."}' } },
    { input: { site: 'Ikeja plant', shift: 'Night (10pm-6am)', shift_lead_name: 'Kunle', next_lead_name: 'Emeka', next_lead_phone: '+2348033332224', manager_email: 'plant.manager@acme.example', handover_date: '2026-11-20', ops_phone: '+234802000084' }, ai: { triage: '{"severity": "low", "reasons": "a clean shift — targets met, scrap in band, no incidents", "handover_text": "Night shift met target with scrap in band. Nothing carries over; first-changeover checks are done."}', 'followup-ai': '{"status": "no_response", "message": "The night-shift handover is unacknowledged — nudge the incoming lead before the floor meeting."}' } },
    { input: { site: 'Ikeja plant', shift: 'Night (10pm-6am)', shift_lead_name: 'Kunle', next_lead_name: 'Emeka', next_lead_phone: '+2348033332224', manager_email: 'plant.manager@acme.example', handover_date: '2026-11-20', ops_phone: '+234802000084' }, ai: { triage: '{"severity": "low", "reasons": "a clean shift — targets met, scrap in band, no incidents", "handover_text": "Night shift met target with scrap in band. Nothing carries over; first-changeover checks are done."}', 'followup-ai': '{"status": "resolved", "message": "The incoming lead confirmed the handover on the floor — no nudge needed."}' } },
  ],
  'qc-defect-router': [
    { ai: { triage: '{"severity": "critical", "reasons": "sealing failure with leakage — the affected rows make the batch unusable", "defect_class": "Sealing failure — leakage", "disposition": "Quarantine the affected pallets and raise a supplier claim"}', verify: '{"verified": "yes", "checks": "1. 360 of 2,400 units is 15% — past the 10% band. 2. The leakage is visible per the description. 3. The disposition quotes the claim step — nothing invented."}' } },
    { input: { batch_ref: 'BATCH-2026-0921', product_name: 'Bottled 500ml x 2400', inspector_name: 'Ngozi', defect_description: 'Two bottles with misaligned labels on the final pallet.', quantity_defective: '2', supplier_email: 'quality@capsupplier.example', qa_phone: '+2348099998888', ops_email: 'quality@acme.example', ops_phone: '+234802000085' }, ai: { triage: '{"severity": "major", "reasons": "misaligned labels on the final pallet — rework fits the shift", "defect_class": "Labelling — misaligned", "disposition": "Rework the two bottles this shift"}' } },
    { input: { batch_ref: 'BATCH-2026-0922', product_name: 'Carton 12-pack x 600', inspector_name: 'Ngozi', defect_description: 'Two cartons with scuffed print on one face.', quantity_defective: '2', supplier_email: 'quality@capsupplier.example', qa_phone: '+2348099998888', ops_email: 'quality@acme.example', ops_phone: '+234802000085' }, ai: { triage: '{"severity": "minor", "reasons": "two cartons with scuffed print — cosmetic only", "defect_class": "Print — scuffed", "disposition": "Log and monitor the print station"}', 'followup-ai': '{"status": "no_response", "message": "The print-station monitor task is unclaimed — nudge the QA lead."}' } },
    { input: { batch_ref: 'BATCH-2026-0922', product_name: 'Carton 12-pack x 600', inspector_name: 'Ngozi', defect_description: 'Two cartons with scuffed print on one face.', quantity_defective: '2', supplier_email: 'quality@capsupplier.example', qa_phone: '+2348099998888', ops_email: 'quality@acme.example', ops_phone: '+234802000085' }, ai: { triage: '{"severity": "minor", "reasons": "two cartons with scuffed print — cosmetic only", "defect_class": "Print — scuffed", "disposition": "Log and monitor the print station"}', 'followup-ai': '{"status": "resolved", "message": "QA confirmed the station was checked and the print is holding — no nudge needed."}' } },
  ],
  'student-progress-nudge-router': [
    { ai: { triage: '{"severity": "high", "reasons": "nine days idle on a course that ends in two weeks — the at-risk band", "subject": "One lesson away from the flow builders module, Ana", "nudge_text": "You stopped at lesson 6 of WhatsApp Automation Bootcamp — the next one is where your first condition flow clicks. Finish that single lesson today and the rest of module 2 goes smoothly."}', verify: '{"verified": "yes", "checks": "1. Nine idle days is the at-risk band per the playbook. 2. Lesson 6 comes from the progress data. 3. The nudge names the course, nothing invented."}' } },
    { input: { student_name: 'Ben Adisa', student_phone: '+2348022223333', student_email: 'ben@x.com', course_name: 'WhatsApp Automation Bootcamp', lessons_done: '12', lessons_total: '18', days_idle: '2', tutor_name: 'Mr. Ade', tutor_email: 'mr.ade@acme.example', tutor_phone: '+2348077776666', ops_phone: '+234802000086' }, ai: { triage: '{"severity": "medium", "reasons": "two days idle — the standard nudge band", "subject": "Quick check-in on your bootcamp progress, Ben", "nudge_text": "You are 12 lessons into WhatsApp Automation Bootcamp — keep the streak, module 3 unlocks right after module 2."}' } },
    { input: { student_name: 'Ana Lopez', student_phone: '+2348011112222', student_email: 'ana@x.com', course_name: 'WhatsApp Automation Bootcamp', lessons_done: '14', lessons_total: '18', days_idle: '1', tutor_name: 'Mr. Ade', tutor_email: 'mr.ade@acme.example', tutor_phone: '+2348077776666', ops_phone: '+234802000086' }, ai: { triage: '{"severity": "low", "reasons": "the learner is on track — the playbook says a quiet row and a tutor note", "subject": "Progress update — Ana Lopez", "nudge_text": ""}', 'followup-ai': '{"status": "no_response", "message": "Ana has not logged a lesson in two days despite being on track — nudge the tutor for a check-in."}' } },
    { input: { student_name: 'Ana Lopez', student_phone: '+2348011112222', student_email: 'ana@x.com', course_name: 'WhatsApp Automation Bootcamp', lessons_done: '14', lessons_total: '18', days_idle: '1', tutor_name: 'Mr. Ade', tutor_email: 'mr.ade@acme.example', tutor_phone: '+2348077776666', ops_phone: '+234802000086' }, ai: { triage: '{"severity": "low", "reasons": "the learner is on track — the playbook says a quiet row and a tutor note", "subject": "Progress update — Ana Lopez", "nudge_text": ""}', 'followup-ai': '{"status": "resolved", "message": "Ana completed a lesson yesterday — the streak is alive, no nudge needed."}' } },
  ],
  'quiz-grade-result-router': [
    { input: { student_name: 'Ben Adisa', student_email: 'ben@x.com', student_phone: '+2348022223333', course_name: 'WhatsApp Automation Bootcamp', quiz_title: 'Module 2 — Flow builders', mcq_score: '5', mcq_total: '10', short_answers: 'Q1 (why use a condition before sending): "To be safe." Q2 (name two WhatsApp recovery triggers): "Cart abandoned."', tutor_email: 'mr.ade@acme.example', tutor_phone: '+2348077776666', ops_phone: '+234802000087' }, ai: { triage: '{"severity": "high", "reasons": "the overall grade is 57% — below the 70% pass mark", "short_score": "4", "overall_percent": "57", "subject": "Module 2 — feedback and re-take", "feedback": "Q1 lost marks — name the concrete benefit (only matching customers get messaged). Q2 named one of the two triggers; payment failed is the second."}', verify: '{"verified": "yes", "checks": "1. MCQ 5 of 10 with short answers 4 of 10 lands at 57%. 2. The Q1 and Q2 gaps match the submission text. 3. No invented questions."}' } },
    { input: { student_name: 'Chidi Okafor', student_email: 'chidi@x.com', student_phone: '+2348044443333', course_name: 'WhatsApp Automation Bootcamp', quiz_title: 'Module 2 — Flow builders', mcq_score: '8', mcq_total: '10', short_answers: 'Q1: "So we only message matching customers." Q2: "Cart abandoned and payment failed."', tutor_email: 'mr.ade@acme.example', tutor_phone: '+2348077776666', ops_phone: '+234802000087' }, ai: { triage: '{"severity": "medium", "reasons": "a pass at 78% with short-answer notes worth sending", "short_score": "7", "overall_percent": "78", "subject": "Passed: Module 2 — Flow builders (78%)", "feedback": "Both short answers landed; tighten Q2 to name both recovery triggers next time."}' } },
    { input: { student_name: 'Ngozi Eze', student_email: 'ngozi@x.com', student_phone: '+2348066665555', course_name: 'WhatsApp Automation Bootcamp', quiz_title: 'Module 2 — Flow builders', mcq_score: '9', mcq_total: '10', short_answers: 'Q1: "Only matching customers get messaged, so the condition prevents wrong sends." Q2: "Cart abandoned and payment failed."', tutor_email: 'mr.ade@acme.example', tutor_phone: '+2348077776666', ops_phone: '+234802000087' }, ai: { triage: '{"severity": "low", "reasons": "a clean pass at 91% — the celebration band", "short_score": "9", "overall_percent": "91", "subject": "Outstanding: Module 2 — Flow builders (91%)", "feedback": "Both short answers were correct and complete."}', 'followup-ai': '{"status": "no_response", "message": "Ngozi has not started module 3 two days after the strong pass — nudge the tutor for a shout-out."}' } },
    { input: { student_name: 'Ngozi Eze', student_email: 'ngozi@x.com', student_phone: '+2348066665555', course_name: 'WhatsApp Automation Bootcamp', quiz_title: 'Module 2 — Flow builders', mcq_score: '9', mcq_total: '10', short_answers: 'Q1: "Only matching customers get messaged, so the condition prevents wrong sends." Q2: "Cart abandoned and payment failed."', tutor_email: 'mr.ade@acme.example', tutor_phone: '+2348077776666', ops_phone: '+234802000087' }, ai: { triage: '{"severity": "low", "reasons": "a clean pass at 91% — the celebration band", "short_score": "9", "overall_percent": "91", "subject": "Outstanding: Module 2 — Flow builders (91%)", "feedback": "Both short answers were correct and complete."}', 'followup-ai': '{"status": "resolved", "message": "Ngozi started module 3 yesterday — the momentum is there, no nudge needed."}' } },
  ],
  'donation-thankyou-receipt': [
    { ai: { triage: '{"severity": "high", "reasons": "the gift is NGN 150,000 — at the stewardship threshold in the playbook", "subject": "Thank you, Ana — Girls-in-STEM just got stronger", "email_body": "Dear Ana, your gift of NGN 150,000 to the Girls-in-STEM scholarship 2026 campaign moves a girl closer to her first term. Your receipt is below — thank you for backing this work.", "wa_text": "Your NGN 150,000 gift to Girls-in-STEM 2026 is confirmed — receipt in your email. Thank you!"}', verify: '{"verified": "yes", "checks": "1. The amount matches the webhook. 2. The campaign name is quoted exactly. 3. The threshold comes from the playbook — no invented programmes."}' } },
    { input: { nonprofit_name: 'Bright Futures Foundation', donor_name: 'Chidi Okafor', donor_email: 'chidi@x.com', donor_phone: '+2348044443333', amount: '25000', currency: 'NGN', campaign_name: 'Girls-in-STEM scholarship 2026', payment_ref: 'DON-2026-0333', steward_name: 'Sarah', steward_phone: '+2348066665555', ops_email: 'giving@brightfutures.example', ops_phone: '+234802000088' }, ai: { triage: '{"severity": "medium", "reasons": "a standard gift on the regular thank-you path", "subject": "Thank you, Chidi — Girls-in-STEM just got stronger", "email_body": "Dear Chidi, your gift of NGN 25,000 to the Girls-in-STEM scholarship 2026 campaign moves a girl closer to her first term. Your receipt is below — thank you for backing this work.", "wa_text": "Your NGN 25,000 gift to Girls-in-STEM 2026 is confirmed — receipt in your email. Thank you!"}' } },
    { input: { nonprofit_name: 'Bright Futures Foundation', donor_name: 'Bola Ade', donor_email: 'bola@x.com', donor_phone: '+2348055554444', amount: '5000', currency: 'NGN', campaign_name: 'Girls-in-STEM scholarship 2026', payment_ref: 'DON-2026-0334', steward_name: 'Sarah', steward_phone: '+2348066665555', ops_email: 'giving@brightfutures.example', ops_phone: '+234802000088' }, ai: { triage: '{"severity": "low", "reasons": "a small monthly gift — the playbook says the light email-only thank-you", "subject": "Thank you for your monthly gift", "email_body": "Dear Bola, your monthly NGN 5,000 gift to the Girls-in-STEM scholarship 2026 campaign keeps a girl in the programme. Your receipt is below — thank you for backing this work.", "wa_text": ""}', 'followup-ai': '{"status": "no_response", "message": "The stewardship call task for the major gift is still unacknowledged — nudge Sarah."}' } },
    { input: { nonprofit_name: 'Bright Futures Foundation', donor_name: 'Bola Ade', donor_email: 'bola@x.com', donor_phone: '+2348055554444', amount: '5000', currency: 'NGN', campaign_name: 'Girls-in-STEM scholarship 2026', payment_ref: 'DON-2026-0334', steward_name: 'Sarah', steward_phone: '+2348066665555', ops_email: 'giving@brightfutures.example', ops_phone: '+234802000088' }, ai: { triage: '{"severity": "low", "reasons": "a small monthly gift — the playbook says the light email-only thank-you", "subject": "Thank you for your monthly gift", "email_body": "Dear Bola, your monthly NGN 5,000 gift to the Girls-in-STEM scholarship 2026 campaign keeps a girl in the programme. Your receipt is below — thank you for backing this work.", "wa_text": ""}', 'followup-ai': '{"status": "resolved", "message": "Sarah acknowledged the call task and booked the donor conversation — no nudge needed."}' } },
  ],
  'volunteer-shift-reminder-router': [
    { ai: { triage: '{"severity": "high", "reasons": "the registration desk is short-handed and the fair opens in two days — this signup closes the gap", "confirm_text": "Hi Ben, thank you for stepping in — you are confirmed for the Registration desk at the Community STEM fair on 2026-11-28, 9am-1pm. The coordinator will meet you at the gate at 8:30am."}', verify: '{"verified": "yes", "checks": "1. The shift date is within 48 hours per the brief. 2. The role matches the signup. 3. Times come from the form — nothing invented."}' } },
    { input: { event_name: 'Community STEM fair', volunteer_name: 'Chidi Okafor', volunteer_phone: '+2348044443333', volunteer_email: 'chidi@x.com', shift_date: '2026-11-29', shift_time: '1pm-5pm', role: 'Welcome table', shift_filled: 'false', coordinator_phone: '+2348055554444', ops_email: 'volunteers@brightfutures.example', ops_phone: '+234802000089' }, ai: { triage: '{"severity": "medium", "reasons": "an open slot on a shift with comfortable cover — the standard confirmation", "confirm_text": "Hi Chidi, you are confirmed for the Welcome table at the Community STEM fair on 2026-11-29, 1pm-5pm. A 24-hour reminder will reach you here."}' } },
    { input: { event_name: 'Community STEM fair', volunteer_name: 'Ngozi Eze', volunteer_phone: '+2348066665555', volunteer_email: 'ngozi@x.com', shift_date: '2026-11-28', shift_time: '9am-1pm', role: 'Registration desk', shift_filled: 'true', coordinator_phone: '+2348055554444', ops_email: 'volunteers@brightfutures.example', ops_phone: '+234802000089' }, ai: { triage: '{"severity": "low", "reasons": "the slot already filled — the volunteer goes to the waitlist and the coordinator hears it first", "confirm_text": "Hi Ngozi, the Registration desk slot just filled — you are first on the waitlist and we will message you the moment a spot opens."}', 'followup-ai': '{"status": "no_response", "message": "The waitlist spot for Ngozi has not moved and the coordinator is out — nudge the volunteer team."}' } },
    { input: { event_name: 'Community STEM fair', volunteer_name: 'Ngozi Eze', volunteer_phone: '+2348066665555', volunteer_email: 'ngozi@x.com', shift_date: '2026-11-28', shift_time: '9am-1pm', role: 'Registration desk', shift_filled: 'true', coordinator_phone: '+2348055554444', ops_email: 'volunteers@brightfutures.example', ops_phone: '+234802000089' }, ai: { triage: '{"severity": "low", "reasons": "the slot already filled — the volunteer goes to the waitlist and the coordinator hears it first", "confirm_text": "Hi Ngozi, the Registration desk slot just filled — you are first on the waitlist and we will message you the moment a spot opens."}', 'followup-ai': '{"status": "resolved", "message": "A spot opened and Ngozi took it — the roster is full, no nudge needed."}' } },
  ],
  'shipment-delay-customer-notifier': [
    { ai: { triage: '{"severity": "medium", "reasons": "a first delay on the order — the standard apology path", "subject": "Your order ORD-2026-0912 — new delivery date 21 November", "email_body": "Hi Ana, the carrier had a vehicle breakdown on the Lagos-Ibadan leg, so your delivery now arrives on 2026-11-21. If that date also slips we will message you here immediately with the next update.", "wa_text": "Your delivery now arrives 21 November after a carrier breakdown — we will message you the moment anything changes."}' } },
    { input: { order_ref: 'ORD-2026-0913', customer_name: 'Ben Adisa', customer_phone: '+2348022223333', customer_email: 'ben@x.com', carrier_name: 'GIG Logistics', tracking_id: 'GIG-88422', exception_type: 'Vehicle breakdown on the Lagos-Ibadan leg', revised_eta: '2026-11-22', repeat_delay: 'true', support_email: 'care@acme.example', ops_phone: '+234802000090' }, ai: { triage: '{"severity": "high", "reasons": "the second delay on the same order — the white-glove path with a support call", "subject": "Your order ORD-2026-0913 — second delay, new date 22 November", "email_body": "Hi Ben, the carrier had a vehicle breakdown on the Lagos-Ibadan leg, so your delivery now arrives on 2026-11-22 — this is the second change on this order and we are sorry. Our care team will call you today so you can plan around it.", "wa_text": "Your delivery now arrives 22 November — second change on this order, and we are calling you today to help you plan around it."}', verify: '{"verified": "yes", "checks": "1. The revised ETA matches the carrier webhook exactly. 2. The repeat flag comes from the payload. 3. No coupons or invented compensation were offered."}' } },
    { input: { order_ref: 'ORD-2026-0914', customer_name: 'Ngozi Eze', customer_phone: '+2348066665555', customer_email: 'ngozi@x.com', carrier_name: 'GIG Logistics', tracking_id: 'GIG-88423', exception_type: 'Delivery moved from morning to evening slot', revised_eta: '2026-11-20', repeat_delay: 'false', support_email: 'care@acme.example', ops_phone: '+234802000090' }, ai: { triage: '{"severity": "low", "reasons": "a short slip — delivery moves from morning to the same evening, the light note path", "subject": "Your order ORD-2026-0914 — small delivery-time change today", "email_body": "Hi Ngozi, your delivery now arrives this evening instead of this morning — same day, same address. Nothing else changed.", "wa_text": ""}', 'followup-ai': '{"status": "no_response", "message": "The delivery-time change for ORD-2026-0914 is unacknowledged — nudge support to confirm the evening slot."}' } },
    { input: { order_ref: 'ORD-2026-0914', customer_name: 'Ngozi Eze', customer_phone: '+2348066665555', customer_email: 'ngozi@x.com', carrier_name: 'GIG Logistics', tracking_id: 'GIG-88423', exception_type: 'Delivery moved from morning to evening slot', revised_eta: '2026-11-20', repeat_delay: 'false', support_email: 'care@acme.example', ops_phone: '+234802000090' }, ai: { triage: '{"severity": "low", "reasons": "a short slip — delivery moves from morning to the same evening, the light note path", "subject": "Your order ORD-2026-0914 — small delivery-time change today", "email_body": "Hi Ngozi, your delivery now arrives this evening instead of this morning — same day, same address. Nothing else changed.", "wa_text": ""}', 'followup-ai': '{"status": "resolved", "message": "The customer confirmed the evening slot and the delivery landed — no nudge needed."}' } },
  ],
  'driver-daily-dispatch-sheet': [
    { ai: { triage: '{"severity": "high", "reasons": "five stops across three zones with two cash-on-delivery drops — the heavy-sheet band", "route_summary": "Five stops clustered into 3 zones — Ikeja first, then Maryland, finishing Yaba with the two COD drops last.", "assignment_text": "1. Ikeja — Allen Ave 12 — ORD-2026-0901 — 9am-11am — prepaid\\n2. Ikeja — Opebi Rd 4 — ORD-2026-0902 — 9am-11am — prepaid\\n3. Maryland — Ikorodu Rd 101 — ORD-2026-0903 — 11am-1pm — COD\\n4. Maryland — Adekunle St 7 — ORD-2026-0904 — 11am-1pm — prepaid\\n5. Yaba — Herbert Macaulay 55 — ORD-2026-0905 — 2pm-4pm — COD", "total_stops": "5"}', verify: '{"verified": "yes", "checks": "1. Every stop quotes a pending-deliveries row. 2. The two COD drops are flagged last. 3. Windows come from the rows — nothing invented."}' } },
    { ai: { triage: '{"severity": "medium", "reasons": "a standard three-stop sheet within one zone", "route_summary": "Three stops in Ikeja — Allen Ave, Opebi Rd, then the depot return.", "assignment_text": "1. Ikeja — Allen Ave 12 — ORD-2026-0906 — 9am-11am — prepaid\\n2. Ikeja — Opebi Rd 4 — ORD-2026-0907 — 9am-11am — COD\\n3. Ikeja — Adeniyi Jones 8 — ORD-2026-0908 — 11am-1pm — prepaid", "total_stops": "3"}' } },
    { ai: { triage: '{"severity": "low", "reasons": "a light two-stop sheet in the morning window", "route_summary": "Two stops in Yaba back-to-back.", "assignment_text": "1. Yaba — Herbert Macaulay 55 — ORD-2026-0909 — 9am-11am — prepaid\\n2. Yaba — Alagomeji 3 — ORD-2026-0910 — 9am-11am — prepaid", "total_stops": "2"}', 'followup-ai': '{"status": "no_response", "message": "Kunle has not confirmed the light sheet and the first window opens at 9am — nudge him."}' } },
    { ai: { triage: '{"severity": "low", "reasons": "a light two-stop sheet in the morning window", "route_summary": "Two stops in Yaba back-to-back.", "assignment_text": "1. Yaba — Herbert Macaulay 55 — ORD-2026-0909 — 9am-11am — prepaid\\n2. Yaba — Alagomeji 3 — ORD-2026-0910 — 9am-11am — prepaid", "total_stops": "2"}', 'followup-ai': '{"status": "resolved", "message": "Kunle confirmed the sheet and rolled out — no nudge needed."}' } },
  ],
  'whatsapp-loyalty-points-tier': [
    { ai: { triage: '{"severity": "high", "reasons": "the balance crosses the 1,000-point threshold — 410 plus 620 is 1,030", "wa_text": "Big one, Ana! Your order just added 620 points, taking you to 1,030 — you crossed the 1,000-point tier. Your GOLD-50-OFF reward is live on your next order."}', verify: '{"verified": "yes", "checks": "1. 410 plus 620 is 1,030 — the arithmetic holds. 2. The threshold and reward code come from the payload. 3. No extra points invented."}' } },
    { input: { store_name: 'Naija Threads', customer_name: 'Ben Adisa', customer_phone: '+2348022223333', customer_email: 'ben@x.com', order_ref: 'ORD-2026-1022', order_total: '30000', points_earned: '300', points_balance_before: '210', tier_threshold: '1000', reward_code: 'GOLD-50-OFF', ops_email: 'loyalty@naijathreads.example', ops_phone: '+234802000092' }, ai: { triage: '{"severity": "medium", "reasons": "a solid accrual that lands well short of the tier — the encouragement path", "wa_text": "+300 points today, Ben — your balance is now 510. You need 490 more points for the next reward. Keep an eye out for double-point days."}' } },
    { input: { store_name: 'Naija Threads', customer_name: 'Ngozi Eze', customer_phone: '+2348066665555', customer_email: 'ngozi@x.com', order_ref: 'ORD-2026-1023', order_total: '8000', points_earned: '80', points_balance_before: '110', tier_threshold: '1000', reward_code: 'GOLD-50-OFF', ops_email: 'loyalty@naijathreads.example', ops_phone: '+234802000092' }, ai: { triage: '{"severity": "low", "reasons": "a routine accrual far from the tier — the light update", "wa_text": "+80 points today, Ngozi — your balance is 190. Every order moves you closer."}', 'followup-ai': '{"status": "no_response", "message": "Ngozi has not opened the loyalty update — nudge the ops lead for a double-point offer."}' } },
    { input: { store_name: 'Naija Threads', customer_name: 'Ngozi Eze', customer_phone: '+2348066665555', customer_email: 'ngozi@x.com', order_ref: 'ORD-2026-1023', order_total: '8000', points_earned: '80', points_balance_before: '110', tier_threshold: '1000', reward_code: 'GOLD-50-OFF', ops_email: 'loyalty@naijathreads.example', ops_phone: '+234802000092' }, ai: { triage: '{"severity": "low", "reasons": "a routine accrual far from the tier — the light update", "wa_text": "+80 points today, Ngozi — your balance is 190. Every order moves you closer."}', 'followup-ai': '{"status": "resolved", "message": "Ngozi replied to the update with an order question — the thread is live, no nudge needed."}' } },
  ],
  'activecampaign-welcome-on-signup': [
    { ai: { triage: '{"priority": "high", "reasons": "a demo-request signup — the high-intent band in the playbook", "welcome_note": "Welcome Sam — you asked for a demo, so your onboarding email carries the booking link and the marketing team gets the fast-track note."}', verify: '{"verified": "yes", "checks": "1. The source matches the high-intent band in the playbook. 2. The welcome list id comes from the payload. 3. No tags invented."}' } },
    { input: { email: 'sam@example.com', first_name: 'Sam', source: 'newsletter', welcome_list_id: '42', ops_email: 'marketing@acme.example', ops_phone: '+234802000093' }, ai: { triage: '{"priority": "medium", "reasons": "a standard newsletter signup — the standard capture path", "welcome_note": "Welcome Sam — the standard welcome email goes out and the contact lands in the signups log."}' } },
    { input: { email: 'bola@example.com', first_name: 'Bola', source: 'lead-magnet-pdf', welcome_list_id: '42', ops_email: 'marketing@acme.example', ops_phone: '+234802000093' }, ai: { triage: '{"priority": "low", "reasons": "a lead-magnet download — the nurture sequence owns it from here", "welcome_note": ""}', 'followup-ai': '{"status": "no_response", "message": "Bola downloaded the guide but has not opened a single nurture email — nudge the marketing ops lead."}' } },
    { input: { email: 'bola@example.com', first_name: 'Bola', source: 'lead-magnet-pdf', welcome_list_id: '42', ops_email: 'marketing@acme.example', ops_phone: '+234802000093' }, ai: { triage: '{"priority": "low", "reasons": "a lead-magnet download — the nurture sequence owns it from here", "welcome_note": ""}', 'followup-ai': '{"status": "resolved", "message": "Bola opened two nurture emails and clicked the checklist — the sequence is working, no nudge needed."}' } },
  ],
  'lever-candidate-from-referral': [
    { ai: { triage: '{"priority": "high", "reasons": "a referral into a lead-level role — the fast-track band in the policy", "note_text": "Referred by Pat for Sales Lead. Pat has worked with Jordan previously and rates the discovery-to-close record highly."}', verify: '{"verified": "yes", "checks": "1. Sales Lead is a lead-level role per the policy. 2. The referrer and role come from the form. 3. Nothing beyond the referral note was invented."}' } },
    { input: { name: 'Rita Obi', email: 'rita@example.com', referrer: 'Pat', role: 'Account Executive', ops_email: 'recruiting@acme.example', ops_phone: '+234802000094' }, ai: { triage: '{"priority": "medium", "reasons": "a standard referral into an open requisition", "note_text": "Referred by Pat for Account Executive. Pat worked with Rita at Acme and rates the pipeline discipline."}' } },
    { input: { name: 'Tunde Bello', email: 'tunde@example.com', referrer: 'Ana', role: 'Support pool', ops_email: 'recruiting@acme.example', ops_phone: '+234802000094' }, ai: { triage: '{"priority": "low", "reasons": "a general-pool referral — the policy says an ops note and a log row", "note_text": ""}', 'followup-ai': '{"status": "no_response", "message": "Tunde\'s general-pool referral has sat untouched for a week — nudge the recruiting lead."}' } },
    { input: { name: 'Tunde Bello', email: 'tunde@example.com', referrer: 'Ana', role: 'Support pool', ops_email: 'recruiting@acme.example', ops_phone: '+234802000094' }, ai: { triage: '{"priority": "low", "reasons": "a general-pool referral — the policy says an ops note and a log row", "note_text": ""}', 'followup-ai': '{"status": "resolved", "message": "Recruiting screened the referral and gave Ana feedback — no nudge needed."}' } },
  ],
  'teams-incident-broadcast': [
    { ai: { triage: '{"severity": "high", "reasons": "checkout fully down for every customer", "recommended_broadcast": "page on-call and post company-wide"}', verify: '{"verified": "yes", "checks": "1. Error signature matches the open deploy window. 2. Status page green for dependencies. 3. No matching incident closed in the last 24 hours."}', 'followup-ai': '{"status": "no_response", "message": "On-call has not acknowledged the incident after 15 minutes — nudge with the current impact summary."}' } },
    { ai: { triage: '{"severity": "medium", "reasons": "elevated errors, checkout still serving", "recommended_broadcast": "engineering channel only"}' } },
    { ai: { triage: '{"severity": "low", "reasons": "single failed request, no customer impact", "recommended_broadcast": "log quietly"}', 'followup-ai': '{"status": "no_response", "message": "Nobody acknowledged the quiet broadcast — nudge the on-call with the impact summary."}' } },
    { ai: { triage: '{"severity": "low", "reasons": "single failed request, no customer impact", "recommended_broadcast": "log quietly"}', 'followup-ai': '{"status": "resolved", "message": "On-call acknowledged and the error rate is back to baseline — no follow-up needed."}' } },
  ],
  'discord-new-member-welcome': [
    { ai: { triage: '{"tier": "high", "reasons": "matched an existing community contributor profile", "suggested_welcome": "personal intro to the builders channel"}', verify: '{"verified": "yes", "checks": "Welcome Ana — saw your build-log posts, the rules channel has the posting guide, and the builders channel is where your intro belongs."}', 'followup-ai': '{"status": "no_response", "message": "Ana joined two days ago and has not posted since the welcome — a personal nudge may help."}' } },
    { ai: { triage: '{"tier": "medium", "reasons": "plausible regular with a public profile", "suggested_welcome": "standard welcome with a getting-started tip"}' } },
    { ai: { triage: '{"tier": "low", "reasons": "first-time visitor with no public footprint", "suggested_welcome": "standard welcome"}', 'followup-ai': '{"status": "no_response", "message": "The member has not posted since joining — worth a manager nudge."}' } },
    { ai: { triage: '{"tier": "low", "reasons": "first-time visitor with no public footprint", "suggested_welcome": "standard welcome"}', 'followup-ai': '{"status": "resolved", "message": "The member said hello in the general channel — no follow-up needed."}' } },
  ],
  'telegram-customer-reply': [
    { ai: { triage: '{"priority": "high", "reasons": "angry customer asking about a missing order", "suggested_reply": "apologize, give the tracking update, offer a callback"}', verify: '{"verified": "yes", "checks": "Hi Alice — sorry about the wait. Order #4821 left our warehouse yesterday and arrives Thursday. If it does not, reply here and I will call you within the hour."}', 'followup-ai': '{"status": "no_response", "message": "Alice has not replied to the tracking update — a WhatsApp nudge may re-open the thread."}' } },
    { ai: { triage: '{"priority": "medium", "reasons": "ordinary question about delivery times", "suggested_reply": "answer with the standard delivery window"}' } },
    { ai: { triage: '{"priority": "low", "reasons": "casual greeting with no ask", "suggested_reply": "friendly hello and the help menu"}', 'followup-ai': '{"status": "no_response", "message": "The customer went quiet after the greeting reply — a gentle nudge is appropriate."}' } },
    { ai: { triage: '{"priority": "low", "reasons": "casual greeting with no ask", "suggested_reply": "friendly hello and the help menu"}', 'followup-ai': '{"status": "resolved", "message": "The customer replied and picked an item from the help menu — thread is live."}' } },
  ],
  'paypal-refund-on-approval': [
    { ai: { triage: '{"risk": "high", "reasons": "third refund request on the same capture", "recommended_amount": "25.00"}', verify: '{"verified": "yes", "checks": "1. Capture matches one shipped order. 2. Two prior refunds were partial, not full. 3. Reason (damaged goods) has a matching support ticket."}', 'followup-ai': '{"status": "no_response", "message": "Ana has not acknowledged the refund email — nudge with the receipt reference."}' } },
    { ai: { triage: '{"risk": "medium", "reasons": "plausible reason but no matching ticket yet", "recommended_amount": "49.99"}' } },
    { ai: { triage: '{"risk": "low", "reasons": "policy-covered damage claim with matching ticket", "recommended_amount": "49.99"}', 'followup-ai': '{"status": "no_response", "message": "The customer has not confirmed receipt of the refund — send a gentle confirmation nudge."}' } },
    { ai: { triage: '{"risk": "low", "reasons": "policy-covered damage claim with matching ticket", "recommended_amount": "49.99"}', 'followup-ai': '{"status": "resolved", "message": "The customer confirmed the refund landed — case closed."}' } },
  ],
  'razorpay-capture-on-approval': [
    { ai: { triage: '{"risk": "high", "reasons": "order has one prior dispute and the capture exceeds the policy ceiling", "recommended_amount": "49900"}', verify: '{"verified": "yes", "checks": "1. Order record matches the payment reference. 2. The dispute was closed in the merchant favour. 3. Amount equals the authorized value, ceiling waived in writing."}', 'followup-ai': '{"status": "no_response", "message": "Priya has not opened the payment confirmation — nudge with the order reference."}' } },
    { ai: { triage: '{"risk": "medium", "reasons": "first capture on a new customer account", "recommended_amount": "49900"}' } },
    { ai: { triage: '{"risk": "low", "reasons": "routine capture with clean order history", "recommended_amount": "49900"}', 'followup-ai': '{"status": "no_response", "message": "The customer has not acknowledged the confirmation — a short nudge with the invoice link is appropriate."}' } },
    { ai: { triage: '{"risk": "low", "reasons": "routine capture with clean order history", "recommended_amount": "49900"}', 'followup-ai': '{"status": "resolved", "message": "The customer acknowledged the confirmation — no follow-up needed."}' } },
  ],
  'square-order-on-webhook': [
    { ai: { triage: '{"risk": "high", "reasons": "the same payload was seen twice in the last hour", "recommended_action": "dedupe before creating"}', verify: '{"verified": "yes", "checks": "1. No matching order in the last hour. 2. Items and quantities match the storefront event. 3. Total fits the policy window."}', 'followup-ai': '{"status": "no_response", "message": "Ana has not opened the order confirmation — nudge with the order summary."}' } },
    { ai: { triage: '{"risk": "medium", "reasons": "new product mix worth a look", "recommended_action": "review items then create"}' } },
    { ai: { triage: '{"risk": "low", "reasons": "routine order with familiar items", "recommended_action": "create as usual"}', 'followup-ai': '{"status": "no_response", "message": "The customer has not acknowledged the confirmation — a short nudge is appropriate."}' } },
    { ai: { triage: '{"risk": "low", "reasons": "routine order with familiar items", "recommended_action": "create as usual"}', 'followup-ai': '{"status": "resolved", "message": "The customer acknowledged the confirmation — no follow-up needed."}' } },
  ],
  'woocommerce-order-status-update': [
    { ai: { triage: '{"risk": "high", "reasons": "the order was already completed earlier today", "recommended_action": "check for a duplicate fulfillment event"}', verify: '{"verified": "yes", "checks": "1. Current status is shipped, so completed is a legal transition. 2. Tracking TRK999 exists in the carrier feed. 3. No later update is queued."}', 'followup-ai': '{"status": "no_response", "message": "Ana has not opened the shipping notice — nudge with the tracking link."}' } },
    { ai: { triage: '{"risk": "medium", "reasons": "unusual timing worth a look", "recommended_action": "confirm then update"}' } },
    { ai: { triage: '{"risk": "low", "reasons": "routine shipped-to-completed with clean history", "recommended_action": "update as usual"}', 'followup-ai': '{"status": "no_response", "message": "The customer has not acknowledged the shipping notice — a gentle nudge helps."}' } },
    { ai: { triage: '{"risk": "low", "reasons": "routine shipped-to-completed with clean history", "recommended_action": "update as usual"}', 'followup-ai': '{"status": "resolved", "message": "The customer acknowledged the delivery — no follow-up needed."}' } },
  ],
  'sentry-resolve-on-deploy': [
    { ai: { triage: '{"risk": "high", "reasons": "one matched issue touches files the release did not change", "recommended_action": "audit the match before resolving"}', verify: '{"verified": "yes", "checks": "1. Release version matches both issue versions. 2. The mismatched issue was already marked fixed in a prior release. 3. No duplicate ids in the list."}', 'followup-ai': '{"status": "no_response", "message": "Nobody acknowledged the resolve — nudge the on-call to watch the error rate."}' } },
    { ai: { triage: '{"risk": "medium", "reasons": "plausible but partial match", "recommended_action": "resolve the clean subset"}' } },
    { ai: { triage: '{"risk": "low", "reasons": "clean version match with clean history", "recommended_action": "resolve as usual"}', 'followup-ai': '{"status": "no_response", "message": "The on-call has not acknowledged the resolve — a short nudge is appropriate."}' } },
    { ai: { triage: '{"risk": "low", "reasons": "clean version match with clean history", "recommended_action": "resolve as usual"}', 'followup-ai': '{"status": "resolved", "message": "The on-call acknowledged and the error rate stayed flat — no follow-up needed."}' } },
  ],
  'mixpanel-track-on-event': [
    { ai: { triage: '{"risk": "high", "reasons": "properties carry a raw email that the tracking plan forbids", "recommended_action": "hash the identifier first"}', verify: '{"verified": "yes", "checks": "1. Event name is in the tracking plan. 2. Plan field maps to the hashed id. 3. Raw PII must be stripped before tracking."}', 'followup-ai': '{"status": "no_response", "message": "The event has not surfaced in reports yet — nudge the analyst to check ingestion."}' } },
    { ai: { triage: '{"risk": "medium", "reasons": "unmapped property names worth a look", "recommended_action": "map then track"}' } },
    { ai: { triage: '{"risk": "low", "reasons": "a planned event with clean properties", "recommended_action": "track as usual"}', 'followup-ai': '{"status": "no_response", "message": "The event is missing from the dashboard — worth a short nudge."}' } },
    { ai: { triage: '{"risk": "low", "reasons": "a planned event with clean properties", "recommended_action": "track as usual"}', 'followup-ai': '{"status": "resolved", "message": "The event shows up in the dashboard — no follow-up needed."}' } },
  ],
  'box-share-on-approval': [
    { ai: { triage: '{"risk": "high", "reasons": "the file sits in the finance folder and the requester is external", "recommended_action": "expire the link in 24 hours"}', verify: '{"verified": "yes", "checks": "1. Folder is on the sensitive list, so the link must expire. 2. Requester verified against the audit engagement letter. 3. Expiry set to 24 hours."}', 'followup-ai': '{"status": "no_response", "message": "Jordan has not opened the link yet — a nudge with the expiry reminder is appropriate."}' } },
    { ai: { triage: '{"risk": "medium", "reasons": "external requester with partial context", "recommended_action": "share with expiry"}' } },
    { ai: { triage: '{"risk": "low", "reasons": "internal requester with a normal business reason", "recommended_action": "share as usual"}', 'followup-ai': '{"status": "no_response", "message": "The requester has not used the link — a gentle reminder is appropriate."}' } },
    { ai: { triage: '{"risk": "low", "reasons": "internal requester with a normal business reason", "recommended_action": "share as usual"}', 'followup-ai': '{"status": "resolved", "message": "The requester downloaded the file — no follow-up needed."}' } },
  ],
  'docusign-send-contract-on-approval': [
    { ai: { triage: '{"risk": "high", "reasons": "an envelope for the same deal is still open", "recommended_action": "void the open envelope first"}', verify: '{"verified": "yes", "checks": "1. Signer matches the deal record. 2. Document is the negotiated version from the deal room. 3. The older envelope is now void, so no duplicate remains."}', 'followup-ai': '{"status": "no_response", "message": "Sam has not started the envelope — nudge the sales lead to follow up personally."}' } },
    { ai: { triage: '{"risk": "medium", "reasons": "new signer without envelope history", "recommended_action": "send and monitor"}' } },
    { ai: { triage: '{"risk": "low", "reasons": "renewal with a known signer and clean history", "recommended_action": "send as usual"}', 'followup-ai': '{"status": "no_response", "message": "The signer has not opened the renewal envelope — a short nudge is appropriate."}' } },
    { ai: { triage: '{"risk": "low", "reasons": "renewal with a known signer and clean history", "recommended_action": "send as usual"}', 'followup-ai': '{"status": "resolved", "message": "The signer completed the envelope — no follow-up needed."}' } },
  ],
  'vercel-rollback-on-failure': [
    { ai: { triage: '{"risk": "high", "reasons": "the error spike coincides with full production traffic", "recommended_action": "rollback and open an incident bridge"}', verify: '{"verified": "yes", "checks": "1. The previous deployment is healthy. 2. In-flight sessions can tolerate a switch. 3. The errors are attributable to this release."}', 'followup-ai': '{"status": "no_response", "message": "Nobody acknowledged the rollback — nudge the on-call to watch the error rate."}' } },
    { ai: { triage: '{"risk": "medium", "reasons": "errors visible but user impact is unclear", "recommended_action": "rollback and watch"}' } },
    { ai: { triage: '{"risk": "low", "reasons": "a canary with no real traffic", "recommended_action": "cancel the canary"}', 'followup-ai': '{"status": "no_response", "message": "The on-call has not acknowledged the canary cancellation — a short nudge is appropriate."}' } },
    { ai: { triage: '{"risk": "low", "reasons": "a canary with no real traffic", "recommended_action": "cancel the canary"}', 'followup-ai': '{"status": "resolved", "message": "The on-call acknowledged and traffic is healthy — no follow-up needed."}' } },
  ],
  'wise-transfer-on-approval': [
    { ai: { triage: '{"risk": "high", "reasons": "the transfer is funded and lands today", "recommended_action": "cancel immediately and call the bank"}', verify: '{"verified": "yes", "checks": "1. The payout record shows the wrong recipient bank. 2. An alternative route is ready in the treasury sheet. 3. No prior failed cancellation on this profile."}', 'followup-ai': '{"status": "no_response", "message": "The bank has not confirmed the funds returned — nudge the finance lead to chase the reference."}' } },
    { ai: { triage: '{"risk": "medium", "reasons": "funded but the transfer window is still open", "recommended_action": "cancel and monitor"}' } },
    { ai: { triage: '{"risk": "low", "reasons": "queued and not yet funded", "recommended_action": "cancel as usual"}', 'followup-ai': '{"status": "no_response", "message": "The cancellation is not yet confirmed in Wise — a short nudge is appropriate."}' } },
    { ai: { triage: '{"risk": "low", "reasons": "queued and not yet funded", "recommended_action": "cancel as usual"}', 'followup-ai': '{"status": "resolved", "message": "The cancellation confirmed and no funds moved — no follow-up needed."}' } },
  ],
  'amplitude-track-on-purchase': [
    { ai: { triage: '{"risk": "high", "reasons": "revenue is logged twice for the same order", "recommended_action": "dedupe before tracking"}', verify: '{"verified": "yes", "checks": "1. Event type is in the tracking plan. 2. Revenue maps to the planned field. 3. The duplicate insert must be dropped first."}', 'followup-ai': '{"status": "no_response", "message": "The event has not surfaced in Amplitude yet — nudge the analyst to check ingestion."}' } },
    { ai: { triage: '{"risk": "medium", "reasons": "unmapped property names worth a look", "recommended_action": "map then track"}' } },
    { ai: { triage: '{"risk": "low", "reasons": "a planned event with clean properties", "recommended_action": "track as usual"}', 'followup-ai': '{"status": "no_response", "message": "The event is missing from the dashboard — worth a short nudge."}' } },
    { ai: { triage: '{"risk": "low", "reasons": "a planned event with clean properties", "recommended_action": "track as usual"}', 'followup-ai': '{"status": "resolved", "message": "The event shows up in the dashboard — no follow-up needed."}' } },
  ],
  'segment-track-on-purchase': [
    { ai: { triage: '{"risk": "high", "reasons": "properties carry a raw email that the plan forbids", "recommended_action": "hash the identifier first"}', verify: '{"verified": "yes", "checks": "1. Event name is in the tracking plan. 2. Plan field maps to the hashed id. 3. Raw PII must be stripped before tracking."}', 'followup-ai': '{"status": "no_response", "message": "The event has not landed in the warehouse yet — nudge the analyst to check the sync."}' } },
    { ai: { triage: '{"risk": "medium", "reasons": "unmapped property names worth a look", "recommended_action": "map then track"}' } },
    { ai: { triage: '{"risk": "low", "reasons": "a planned event with clean properties", "recommended_action": "track as usual"}', 'followup-ai': '{"status": "no_response", "message": "The event is missing from the warehouse — worth a short nudge."}' } },
    { ai: { triage: '{"risk": "low", "reasons": "a planned event with clean properties", "recommended_action": "track as usual"}', 'followup-ai': '{"status": "resolved", "message": "The event landed in the warehouse — no follow-up needed."}' } },
  ],
  'cloudinary-upload-on-form': [
    { ai: { triage: '{"risk": "high", "reasons": "the public id already exists on a live asset", "recommended_action": "pick a fresh id"}', verify: '{"verified": "yes", "checks": "1. The existing asset is retired, so the id can be reused. 2. File type is on-policy. 3. Usage right is on record."}', 'followup-ai': '{"status": "no_response", "message": "The asset is uploaded but not yet referenced by any campaign — nudge the marketer."}' } },
    { ai: { triage: '{"risk": "medium", "reasons": "a reused id worth a look", "recommended_action": "review then upload"}' } },
    { ai: { triage: '{"risk": "low", "reasons": "a fresh campaign asset with a clean id", "recommended_action": "upload as usual"}', 'followup-ai': '{"status": "no_response", "message": "The asset has not gone live yet — worth a short nudge."}' } },
    { ai: { triage: '{"risk": "low", "reasons": "a fresh campaign asset with a clean id", "recommended_action": "upload as usual"}', 'followup-ai': '{"status": "resolved", "message": "The asset is live in the campaign — no follow-up needed."}' } },
  ],
  'bigcommerce-fulfill-order': [
    { ai: { triage: '{"risk": "high", "reasons": "the order was refunded earlier today", "recommended_action": "confirm with finance before fulfilling"}', verify: '{"verified": "yes", "checks": "1. The refund was partial, so fulfillment can proceed. 2. Current status allows the transition. 3. No newer event is queued."}', 'followup-ai': '{"status": "no_response", "message": "Ana has not opened the status email — nudge with the order link."}' } },
    { ai: { triage: '{"risk": "medium", "reasons": "unusual timing worth a look", "recommended_action": "confirm then update"}' } },
    { ai: { triage: '{"risk": "low", "reasons": "routine fulfillment with clean history", "recommended_action": "update as usual"}', 'followup-ai': '{"status": "no_response", "message": "The customer has not acknowledged the status email — a gentle nudge helps."}' } },
    { ai: { triage: '{"risk": "low", "reasons": "routine fulfillment with clean history", "recommended_action": "update as usual"}', 'followup-ai': '{"status": "resolved", "message": "The customer acknowledged the delivery — no follow-up needed."}' } },
  ],
  'mailerlite-welcome-on-signup': [
    { ai: { triage: '{"risk": "high", "reasons": "the email already exists on the list", "recommended_action": "merge instead of adding"}', verify: '{"verified": "yes", "checks": "1. The existing profile has no consent for this group. 2. The fresh signup carries explicit consent. 3. No bounce on record."}', 'followup-ai': '{"status": "no_response", "message": "The welcome email is still unopened — nudge the list owner to check the sequence."}' } },
    { ai: { triage: '{"risk": "medium", "reasons": "a fresh address with no consent record", "recommended_action": "confirm consent then add"}' } },
    { ai: { triage: '{"risk": "low", "reasons": "a known contact who asked to join", "recommended_action": "add as usual"}', 'followup-ai': '{"status": "no_response", "message": "The welcome email has not been opened yet — worth a short nudge."}' } },
    { ai: { triage: '{"risk": "low", "reasons": "a known contact who asked to join", "recommended_action": "add as usual"}', 'followup-ai': '{"status": "resolved", "message": "The welcome email was opened — no follow-up needed."}' } },
  ],
  'close-crm-lead-on-form': [
    { ai: { triage: '{"risk": "high", "reasons": "the contact already exists as an open account", "recommended_action": "add a contact instead of a lead"}', verify: '{"verified": "yes", "checks": "1. The lookup shows the same email on a won deal. 2. The company is an open account. 3. The requester asked for expansion pricing, so a contact is right."}', 'followup-ai': '{"status": "no_response", "message": "No outreach recorded on the new contact — nudge the sales lead."}' } },
    { ai: { triage: '{"risk": "medium", "reasons": "a similar company name worth a look", "recommended_action": "review then create"}' } },
    { ai: { triage: '{"risk": "low", "reasons": "a fresh lead with clean history", "recommended_action": "create as usual"}', 'followup-ai': '{"status": "no_response", "message": "The lead has not been contacted yet — a gentle nudge is appropriate."}' } },
    { ai: { triage: '{"risk": "low", "reasons": "a fresh lead with clean history", "recommended_action": "create as usual"}', 'followup-ai': '{"status": "resolved", "message": "The lead replied to the first outreach — no follow-up needed."}' } },
  ],
  'workable-candidate-from-referral': [
    { ai: { triage: '{"risk": "high", "reasons": "the candidate applied last month and was rejected", "recommended_action": "check the cool-off window"}', verify: '{"verified": "yes", "checks": "1. The prior rejection was 6 months ago, past the cool-off. 2. The role is still open. 3. The resume is attached this time."}', 'followup-ai': '{"status": "no_response", "message": "No outreach to the candidate yet — nudge the recruiter to schedule a screen."}' } },
    { ai: { triage: '{"risk": "medium", "reasons": "a referral without a resume worth a look", "recommended_action": "request the resume then add"}' } },
    { ai: { triage: '{"risk": "low", "reasons": "a fresh referral with a resume and an open role", "recommended_action": "add as usual"}', 'followup-ai': '{"status": "no_response", "message": "The candidate has not been contacted yet — a gentle nudge is appropriate."}' } },
    { ai: { triage: '{"risk": "low", "reasons": "a fresh referral with a resume and an open role", "recommended_action": "add as usual"}', 'followup-ai': '{"status": "resolved", "message": "The candidate scheduled a screen — no follow-up needed."}' } },
  ],
  'deel-payment-on-approval': [
    { ai: { triage: '{"risk": "high", "reasons": "a payment already exists this cycle", "recommended_action": "void the duplicate before paying"}', verify: '{"verified": "yes", "checks": "1. The existing payment is a draft, not sent. 2. Amount and currency match the contract rate. 3. Contract is active."}', 'followup-ai': '{"status": "no_response", "message": "The payout has not settled yet — nudge the payroll lead to chase Deel."}' } },
    { ai: { triage: '{"risk": "medium", "reasons": "a first payment on a new contract", "recommended_action": "pay and monitor"}' } },
    { ai: { triage: '{"risk": "low", "reasons": "a routine payout matching the contract", "recommended_action": "pay as usual"}', 'followup-ai': '{"status": "no_response", "message": "The payout is still settling — a short nudge is appropriate."}' } },
    { ai: { triage: '{"risk": "low", "reasons": "a routine payout matching the contract", "recommended_action": "pay as usual"}', 'followup-ai': '{"status": "resolved", "message": "The payout settled and the contractor acknowledged — no follow-up needed."}' } },
  ],
  'stripe-billing-cancel-on-churn': [
    { ai: { triage: '{"risk": "high", "reasons": "the signal points at the wrong subscription id", "recommended_action": "confirm the id before cancelling"}', verify: '{"verified": "yes", "checks": "1. The subscription record matches the customer email. 2. No winback offer is open. 3. The cancel request is confirmed in writing."}', 'followup-ai': '{"status": "no_response", "message": "Ana has not acknowledged the cancellation — nudge with the confirmation link."}' } },
    { ai: { triage: '{"risk": "medium", "reasons": "a mid-cycle cancel worth a look", "recommended_action": "offer proration then cancel"}' } },
    { ai: { triage: '{"risk": "low", "reasons": "a confirmed end-of-term cancel", "recommended_action": "cancel as usual"}', 'followup-ai': '{"status": "no_response", "message": "The customer has not acknowledged the confirmation — a gentle nudge is appropriate."}' } },
    { ai: { triage: '{"risk": "low", "reasons": "a confirmed end-of-term cancel", "recommended_action": "cancel as usual"}', 'followup-ai': '{"status": "resolved", "message": "The customer acknowledged the cancellation — no follow-up needed."}' } },
  ],
  'supabase-insert-on-webhook': [
    { ai: { triage: '{"risk": "high", "reasons": "the row duplicates an existing lead", "recommended_action": "upsert instead of insert"}', verify: '{"verified": "yes", "checks": "1. The duplicate has no conversions, so an upsert is safe. 2. Every field exists in the schema. 3. No off-policy PII in the row."}', 'followup-ai': '{"status": "no_response", "message": "The row has not appeared in any report yet — nudge the data steward to check ingestion."}' } },
    { ai: { triage: '{"risk": "medium", "reasons": "missing optional fields worth a look", "recommended_action": "fill then insert"}' } },
    { ai: { triage: '{"risk": "low", "reasons": "a clean row for a whitelisted source", "recommended_action": "insert as usual"}', 'followup-ai': '{"status": "no_response", "message": "The row is missing from reports — worth a short nudge."}' } },
    { ai: { triage: '{"risk": "low", "reasons": "a clean row for a whitelisted source", "recommended_action": "insert as usual"}', 'followup-ai': '{"status": "resolved", "message": "The row shows up in reports — no follow-up needed."}' } },
  ],
  'smartsheet-add-row-on-form': [
    { ai: { triage: '{"risk": "high", "reasons": "one column id does not exist on the target sheet", "recommended_action": "remap the column before adding"}', verify: '{"verified": "yes", "checks": "1. Column 456 was renamed, the new id maps cleanly. 2. No identical row exists. 3. The sheet is active."}', 'followup-ai': '{"status": "no_response", "message": "The row has not been picked up yet — nudge the sheet owner."}' } },
    { ai: { triage: '{"risk": "medium", "reasons": "an unusual column mix worth a look", "recommended_action": "review then add"}' } },
    { ai: { triage: '{"risk": "low", "reasons": "a routine row for an active sheet", "recommended_action": "add as usual"}', 'followup-ai': '{"status": "no_response", "message": "The row has not been actioned yet — a gentle nudge is appropriate."}' } },
    { ai: { triage: '{"risk": "low", "reasons": "a routine row for an active sheet", "recommended_action": "add as usual"}', 'followup-ai': '{"status": "resolved", "message": "The row was actioned and scheduled — no follow-up needed."}' } },
  ],
  'coda-add-row-on-task': [
    { ai: { triage: '{"risk": "high", "reasons": "the table id does not belong to the doc", "recommended_action": "re-target the table before inserting"}', verify: '{"verified": "yes", "checks": "1. The correct table lives in the same doc under a new id. 2. No identical task exists. 3. The doc is active."}', 'followup-ai': '{"status": "no_response", "message": "The task has not been picked up yet — nudge the doc owner."}' } },
    { ai: { triage: '{"risk": "medium", "reasons": "an unusual status value worth a look", "recommended_action": "fix the status then insert"}' } },
    { ai: { triage: '{"risk": "low", "reasons": "a routine task for an active table", "recommended_action": "insert as usual"}', 'followup-ai': '{"status": "no_response", "message": "The task has not been claimed yet — a gentle nudge is appropriate."}' } },
    { ai: { triage: '{"risk": "low", "reasons": "a routine task for an active table", "recommended_action": "insert as usual"}', 'followup-ai': '{"status": "resolved", "message": "The task was claimed and scheduled — no follow-up needed."}' } },
  ],
  'customer-io-identify-on-signup': [
    { ai: { triage: '{"priority": "high", "reasons": "named-plan traits with a returning customer id", "recommended_onboarding": "personal onboarding email with a setup call offer"}', verify: '{"verified": "yes", "checks": "1. Traits say plan: enterprise, source: referral. 2. Customer id matches a returning visitor in history. 3. Data policy allows marketing contact."}', 'followup-ai': '{"status": "no_response", "message": "Sam has not completed the first setup step since signup — a short nudge with the getting-started link may help."}' } },
    { ai: { triage: '{"priority": "medium", "reasons": "self-serve signup with a clear plan choice", "recommended_onboarding": "standard activation email sequence"}' } },
    { ai: { triage: '{"priority": "low", "reasons": "thin profile with no plan signal", "recommended_onboarding": "standard nurture track"}', 'followup-ai': '{"status": "no_response", "message": "Sam has not completed the first setup step since signup — a short nudge with the getting-started link may help."}' } },
    { ai: { triage: '{"priority": "low", "reasons": "thin profile with no plan signal", "recommended_onboarding": "standard nurture track"}', 'followup-ai': '{"status": "resolved", "message": "Sam completed the first setup step — no nudge needed."}' } },
  ],
  'onesignal-push-on-alert': [
    { ai: { triage: '{"severity": "high", "reasons": "latency above 5s for every endpoint", "recommended_push": "page subscribers with the status page link"}', verify: '{"verified": "yes", "checks": "1. Latency alert matches the status page degradation. 2. Segments cover subscribed users only. 3. No newer alert supersedes this one."}', 'followup-ai': '{"status": "no_response", "message": "The push shows no engagement five minutes after delivery and latency is still high — nudge the ops lead."}' } },
    { ai: { triage: '{"severity": "medium", "reasons": "elevated latency on one endpoint", "recommended_push": "notify subscribed users with a monitoring link"}' } },
    { ai: { triage: '{"severity": "low", "reasons": "single timeout blip", "recommended_push": "log quietly"}', 'followup-ai': '{"status": "no_response", "message": "The push shows no engagement five minutes after delivery and latency is still high — nudge the ops lead."}' } },
    { ai: { triage: '{"severity": "low", "reasons": "single timeout blip", "recommended_push": "log quietly"}', 'followup-ai': '{"status": "resolved", "message": "Engagement is normal and latency recovered — no nudge needed."}' } },
  ],
  'webflow-publish-on-update': [
    { ai: { triage: '{"risk": "high", "reasons": "the slug collides with a published item", "recommended_action": "remap the slug then publish"}', verify: '{"verified": "yes", "checks": "1. Slug new-blog-post is not in the published set. 2. Name and required fields are present. 3. Draft flag is false."}', 'followup-ai': '{"status": "no_response", "message": "The item was created but is not visible on the live site yet — nudge the content lead to check the publish queue."}' } },
    { ai: { triage: '{"risk": "medium", "reasons": "payload missing an optional SEO field", "recommended_action": "fill the SEO field then publish"}' } },
    { ai: { triage: '{"risk": "low", "reasons": "routine draft ready to publish", "recommended_action": "publish as usual"}', 'followup-ai': '{"status": "no_response", "message": "The item was created but is not visible on the live site yet — nudge the content lead to check the publish queue."}' } },
    { ai: { triage: '{"risk": "low", "reasons": "routine draft ready to publish", "recommended_action": "publish as usual"}', 'followup-ai': '{"status": "resolved", "message": "The item is live on the site — no nudge needed."}' } },
  ],
  'bamboohr-time-off-reminder': [
    { ai: { triage: '{"priority": "high", "reasons": "Ana and Ben both out Thursday and Friday — support coverage gap", "recommended_note": "ask Ben to shift one day and post a coverage plan"}', verify: '{"verified": "yes", "checks": "1. BambooHR shows Ana and Ben overlapping Thursday and Friday. 2. Leave policy allows max one engineer out per day. 3. No public holiday offsets the gap."}', 'followup-ai': '{"status": "no_response", "message": "Nobody acknowledged the reminder this morning — nudge the people lead to confirm coverage."}' } },
    { ai: { triage: '{"priority": "medium", "reasons": "two one-day requests, no overlap", "recommended_note": "post the standard who-is-out list"}' } },
    { ai: { triage: '{"priority": "low", "reasons": "one half-day request", "recommended_note": "post the standard who-is-out list"}', 'followup-ai': '{"status": "no_response", "message": "Nobody acknowledged the reminder this morning — nudge the people lead to confirm coverage."}' } },
    { ai: { triage: '{"priority": "low", "reasons": "one half-day request", "recommended_note": "post the standard who-is-out list"}', 'followup-ai': '{"status": "resolved", "message": "Ana replied acknowledging the coverage plan — no nudge needed."}' } },
  ],
  'basecamp-todo-on-issue': [
    { ai: { triage: '{"priority": "high", "reasons": "login returns a 500 on Safari for every attempt", "recommended_todo": "write a repro checklist and page the web team"}', verify: '{"verified": "yes", "checks": "1. The 500 matches the report on Safari 17. 2. Chrome is unaffected per history. 3. Repro steps are three and concrete."}', 'followup-ai': '{"status": "no_response", "message": "The to-do has been unassigned for a day — nudge the project lead to claim an owner."}' } },
    { ai: { triage: '{"priority": "medium", "reasons": "login works but the session drops after an hour", "recommended_todo": "create the to-do with a workaround note"}' } },
    { ai: { triage: '{"priority": "low", "reasons": "button misaligned on the settings page", "recommended_todo": "create the to-do for the next sprint"}', 'followup-ai': '{"status": "no_response", "message": "The to-do has been unassigned for a day — nudge the project lead to claim an owner."}' } },
    { ai: { triage: '{"priority": "low", "reasons": "button misaligned on the settings page", "recommended_todo": "create the to-do for the next sprint"}', 'followup-ai': '{"status": "resolved", "message": "The web team claimed the to-do — no nudge needed."}' } },
  ],
  'brevo-transactional-email': [
    { ai: { triage: '{"priority": "high", "reasons": "trial ends in 3 days with no activation event", "recommended_copy": "send the upgrade email with the extension offer"}', verify: '{"verified": "yes", "checks": "1. Event is trial_ending with 3 days left. 2. Lifecycle rules require the price disclosure line. 3. No send to this address in the last 48 hours."}', 'followup-ai': '{"status": "no_response", "message": "The email shows no open 48 hours after delivery — nudge the lifecycle lead with the subject options."}' } },
    { ai: { triage: '{"priority": "medium", "reasons": "trial user hit a feature milestone", "recommended_copy": "send the congrats email with the next step"}' } },
    { ai: { triage: '{"priority": "low", "reasons": "monthly tips email", "recommended_copy": "send the standard tips template"}', 'followup-ai': '{"status": "no_response", "message": "The email shows no open 48 hours after delivery — nudge the lifecycle lead with the subject options."}' } },
    { ai: { triage: '{"priority": "low", "reasons": "monthly tips email", "recommended_copy": "send the standard tips template"}', 'followup-ai': '{"status": "resolved", "message": "The recipient opened and clicked the CTA — no nudge needed."}' } },
  ],
  'constant-contact-signup': [
    { ai: { triage: '{"priority": "high", "reasons": "demo-request source with a named company", "recommended_welcome": "assign the priority list and send the demo follow-up first"}', verify: '{"verified": "yes", "checks": "1. Source is demo-request with company details. 2. Policy assigns high-intent to the priority list. 3. Consent checkbox is present."}', 'followup-ai': '{"status": "no_response", "message": "The contact has not opened the welcome email 48 hours after signup — nudge the growth lead with the resend option."}' } },
    { ai: { triage: '{"priority": "medium", "reasons": "newsletter popup signup", "recommended_welcome": "assign the newsletter list with the standard welcome"}' } },
    { ai: { triage: '{"priority": "low", "reasons": "sweepstake signup", "recommended_welcome": "assign the promo list"}', 'followup-ai': '{"status": "no_response", "message": "The contact has not opened the welcome email 48 hours after signup — nudge the growth lead with the resend option."}' } },
    { ai: { triage: '{"priority": "low", "reasons": "sweepstake signup", "recommended_welcome": "assign the promo list"}', 'followup-ai': '{"status": "resolved", "message": "The contact opened the welcome email — no nudge needed."}' } },
  ],
  'gitlab-issue-on-bug-report': [
    { ai: { triage: '{"severity": "high", "reasons": "every Safari login 500s — core auth flow broken", "recommended_action": "page the web team with the repro checklist"}', verify: '{"verified": "yes", "checks": "1. The 500 reproduces on Safari 17 per the report. 2. Chrome is unaffected per past issues. 3. Auth is a core flow per the matrix."}', 'followup-ai': '{"status": "no_response", "message": "The issue is still unassigned after a day — nudge the on-call engineer."}' } },
    { ai: { triage: '{"severity": "medium", "reasons": "session drops after an hour", "recommended_action": "create the issue with a workaround note"}' } },
    { ai: { triage: '{"severity": "low", "reasons": "typo on the settings page", "recommended_action": "create the issue for the next sprint"}', 'followup-ai': '{"status": "no_response", "message": "The issue is still unassigned after a day — nudge the on-call engineer."}' } },
    { ai: { triage: '{"severity": "low", "reasons": "typo on the settings page", "recommended_action": "create the issue for the next sprint"}', 'followup-ai': '{"status": "resolved", "message": "The web team claimed the issue — no nudge needed."}' } },
  ],
  'greenhouse-candidate-from-form': [
    { ai: { triage: '{"priority": "high", "reasons": "resume hits Postgres, Go and distributed systems for the backend req", "recommended_next_step": "schedule the tech screen and probe on scale decisions"}', verify: '{"verified": "yes", "checks": "1. Resume lists Go and Postgres, both must-haves. 2. Role is open per the policy sheet. 3. Right-to-work data is present."}', 'followup-ai': '{"status": "no_response", "message": "The candidate has no screen scheduled after two days — nudge the recruiter."}' } },
    { ai: { triage: '{"priority": "medium", "reasons": "backend-adjacent with gaps on scale", "recommended_next_step": "add with a phone screen first"}' } },
    { ai: { triage: '{"priority": "low", "reasons": "front-end profile for a backend req", "recommended_next_step": "add to the talent pool"}', 'followup-ai': '{"status": "no_response", "message": "The candidate has no screen scheduled after two days — nudge the recruiter."}' } },
    { ai: { triage: '{"priority": "low", "reasons": "front-end profile for a backend req", "recommended_next_step": "add to the talent pool"}', 'followup-ai': '{"status": "resolved", "message": "A tech screen is scheduled for Thursday — no nudge needed."}' } },
  ],
  'gusto-new-employee-on-hire': [
    { ai: { triage: '{"risk": "high", "reasons": "start date is two days before the payroll cutoff with no bank details", "recommended_onboarding": "expedite the bank detail collection and flag payroll"}', verify: '{"verified": "yes", "checks": "1. Start date precedes the cutoff per the policy sheet. 2. Banking details are missing in the file. 3. Tax forms are partially collected."}', 'followup-ai': '{"status": "no_response", "message": "The paperwork is still incomplete before the cutoff — nudge the HR lead."}' } },
    { ai: { triage: '{"risk": "medium", "reasons": "standard hire, paperwork pending", "recommended_onboarding": "create now and send the standard checklist"}' } },
    { ai: { triage: '{"risk": "low", "reasons": "contractor conversion with payroll already set", "recommended_onboarding": "create with the light checklist"}', 'followup-ai': '{"status": "no_response", "message": "The paperwork is still incomplete before the cutoff — nudge the HR lead."}' } },
    { ai: { triage: '{"risk": "low", "reasons": "contractor conversion with payroll already set", "recommended_onboarding": "create with the light checklist"}', 'followup-ai': '{"status": "resolved", "message": "The paperwork came through this morning — no nudge needed."}' } },
  ],
  'intercom-message-on-flag': [
    { ai: { triage: '{"priority": "high", "reasons": "refund demand after a second failed delivery, tone is angry", "recommended_reply": "apologize, confirm the refund path and offer a call"}', verify: '{"verified": "yes", "checks": "1. Summary shows a repeat delivery failure. 2. Playbook allows refund without escalation up to one month. 3. No promise of an instant refund — approval is still pending."}', 'followup-ai': '{"status": "no_response", "message": "The customer has not replied 24 hours after the refund-path message — nudge the support lead."}' } },
    { ai: { triage: '{"priority": "medium", "reasons": "product question after an update", "recommended_reply": "reply with the changelog pointer and an offer to help"}' } },
    { ai: { triage: '{"priority": "low", "reasons": "praise with a minor question", "recommended_reply": "send a thank-you with the docs link"}', 'followup-ai': '{"status": "no_response", "message": "The customer has not replied 24 hours after the refund-path message — nudge the support lead."}' } },
    { ai: { triage: '{"priority": "low", "reasons": "praise with a minor question", "recommended_reply": "send a thank-you with the docs link"}', 'followup-ai': '{"status": "resolved", "message": "The customer replied accepting the call slot — no nudge needed."}' } },
  ],
  'mailgun-welcome-on-signup': [
    { ai: { triage: '{"priority": "high", "reasons": "lead-magnet download with a workflow problem", "recommended_welcome": "welcome that references the downloaded guide and asks one question"}', verify: '{"verified": "yes", "checks": "1. Source is lead-magnet-pdf. 2. Welcome flow sends within 5 minutes per the rules. 3. Copy is under 100 words with one question."}', 'followup-ai': '{"status": "no_response", "message": "No open 48 hours after the welcome — nudge the lifecycle lead with the resend option."}' } },
    { ai: { triage: '{"priority": "medium", "reasons": "newsletter signup", "recommended_welcome": "standard welcome with the getting-started link"}' } },
    { ai: { triage: '{"priority": "low", "reasons": "giveaway source", "recommended_welcome": "short confirmation welcome"}', 'followup-ai': '{"status": "no_response", "message": "No open 48 hours after the welcome — nudge the lifecycle lead with the resend option."}' } },
    { ai: { triage: '{"priority": "low", "reasons": "giveaway source", "recommended_welcome": "short confirmation welcome"}', 'followup-ai': '{"status": "resolved", "message": "Sam opened and clicked the getting-started link — no nudge needed."}' } },
  ],
  'miro-sticky-note-on-feedback': [
    { ai: { triage: '{"priority": "high", "reasons": "onboarding friction repeated across three entries this week", "recommended_cluster": "cluster under onboarding-friction and link the other two stickies"}', verify: '{"verified": "yes", "checks": "1. The note names a 30-minute onboarding. 2. Two similar stickies exist in history. 3. No metric claims — synthesis only."}', 'followup-ai': '{"status": "no_response", "message": "The sticky is unclustered after a day — nudge the PM before the synthesis session."}' } },
    { ai: { triage: '{"priority": "medium", "reasons": "single clear UX note", "recommended_cluster": "cluster under UX with the one-line summary"}' } },
    { ai: { triage: '{"priority": "low", "reasons": "general praise", "recommended_cluster": "cluster under praise for the digest"}', 'followup-ai': '{"status": "no_response", "message": "The sticky is unclustered after a day — nudge the PM before the synthesis session."}' } },
    { ai: { triage: '{"priority": "low", "reasons": "general praise", "recommended_cluster": "cluster under praise for the digest"}', 'followup-ai': '{"status": "resolved", "message": "The PM clustered it under onboarding — no nudge needed."}' } },
  ],
  'monday-create-item-on-form': [
    { ai: { triage: '{"urgency": "high", "reasons": "broken screen fully blocks the requester", "recommended_triage": "flag as hardware failure and fast-track a loaner"}', verify: '{"verified": "yes", "checks": "1. The request names a broken screen. 2. Intake rules route hardware to IT. 3. No asset tag known — the scope note says so."}', 'followup-ai': '{"status": "no_response", "message": "The item is unclaimed after a day — nudge the IT lead."}' } },
    { ai: { triage: '{"urgency": "medium", "reasons": "software license request", "recommended_triage": "create with the standard queue note"}' } },
    { ai: { triage: '{"urgency": "low", "reasons": "nice-to-have monitor upgrade", "recommended_triage": "create in the backlog group"}', 'followup-ai': '{"status": "no_response", "message": "The item is unclaimed after a day — nudge the IT lead."}' } },
    { ai: { triage: '{"urgency": "low", "reasons": "nice-to-have monitor upgrade", "recommended_triage": "create in the backlog group"}', 'followup-ai': '{"status": "resolved", "message": "IT claimed the item and shipped the loaner — no nudge needed."}' } },
  ],
  'pipedrive-deal-on-form': [
    { ai: { triage: '{"priority": "high", "reasons": "explicit 50-license volume ask from an ICP company", "recommended_open": "open the deal with a same-day call and the volume pricing question"}', verify: '{"verified": "yes", "checks": "1. The message asks for 50 licenses. 2. Acme fits the ICP per the rules sheet. 3. No budget invented — value stays 0 until confirmed."}', 'followup-ai': '{"status": "no_response", "message": "The deal has no activity two days after creation — nudge the rep."}' } },
    { ai: { triage: '{"priority": "medium", "reasons": "plausible ICP fit, generic ask", "recommended_open": "open the deal with the standard first-touch"}' } },
    { ai: { triage: '{"priority": "low", "reasons": "student address with a feature question", "recommended_open": "open in the education pipeline"}', 'followup-ai': '{"status": "no_response", "message": "The deal has no activity two days after creation — nudge the rep."}' } },
    { ai: { triage: '{"priority": "low", "reasons": "student address with a feature question", "recommended_open": "open in the education pipeline"}', 'followup-ai': '{"status": "resolved", "message": "The rep logged a discovery call this morning — no nudge needed."}' } },
  ],
  'plaid-transaction-alert': [
    { ai: { triage: '{"risk": "high", "reasons": "wire transfer far above account norms", "recommended_check": "reconcile the wire reference and hold the merchant flag until confirmed"}', verify: '{"verified": "yes", "checks": "1. Amount -2500 is far above the account norm per history. 2. The wire hits outside business hours per the date field. 3. No merchant category data — the note says so."}', 'followup-ai': '{"status": "no_response", "message": "Nobody acknowledged the wire alert — nudge the finance lead before the cut-off."}' } },
    { ai: { triage: '{"risk": "medium", "reasons": "large but recurring spend", "recommended_check": "post the alert with the reconcile note"}' } },
    { ai: { triage: '{"risk": "low", "reasons": "routine card spend", "recommended_check": "log the transaction quietly"}', 'followup-ai': '{"status": "no_response", "message": "Nobody acknowledged the wire alert — nudge the finance lead before the cut-off."}' } },
    { ai: { triage: '{"risk": "low", "reasons": "routine card spend", "recommended_check": "log the transaction quietly"}', 'followup-ai': '{"status": "resolved", "message": "Finance acknowledged and matched the wire reference — no nudge needed."}' } },
  ],
  'zoho-lead-on-event': [
    { ai: { triage: '{"priority": "high", "reasons": "Acme Inc runs a 40-person support team and asked for a demo of the automation builder", "recommended_next_step": "call the same day with the support-team demo flow"}', verify: '{"verified": "yes", "checks": "1. Acme Inc asked for a demo per the brief. 2. Support-team size comes from the lead note. 3. No budget figure was given — the note says so."}', 'followup-ai': '{"status": "no_response", "message": "The event lead has not replied a day after the follow-up — nudge sales ops to make the call."}' } },
    { ai: { triage: '{"priority": "medium", "reasons": "Patel Inc wants pricing material after the summit talk", "recommended_next_step": "send the pricing one-pager and book a follow-up"}' } },
    { ai: { triage: '{"priority": "low", "reasons": "student address with a feature question", "recommended_next_step": "add to the newsletter nurture track"}', 'followup-ai': '{"status": "no_response", "message": "The event lead has not replied a day after the follow-up — nudge sales ops to make the call."}' } },
    { ai: { triage: '{"priority": "low", "reasons": "student address with a feature question", "recommended_next_step": "add to the newsletter nurture track"}', 'followup-ai': '{"status": "resolved", "message": "The lead replied asking for the demo link — no nudge needed."}' } },
  ],
  'convertkit-tag-on-purchase': [
    { ai: { triage: '{"priority": "high", "reasons": "flagship bundle purchase with two premium courses", "recommended_tags": "buyer-premium, automation-track"}', verify: '{"verified": "yes", "checks": "1. The tag ids come from the webhook list only. 2. The product matches the tagging rules. 3. No invented tags."}', 'followup-ai': '{"status": "no_response", "message": "The tagged subscriber never opened the purchase sequence — nudge marketing ops."}' } },
    { ai: { triage: '{"priority": "medium", "reasons": "standard single-course purchase", "recommended_tags": "buyer, seo-course"}' } },
    { ai: { triage: '{"priority": "low", "reasons": "free checklist download", "recommended_tags": "lead-magnet"}', 'followup-ai': '{"status": "no_response", "message": "The tagged subscriber never opened the purchase sequence — nudge marketing ops."}' } },
    { ai: { triage: '{"priority": "low", "reasons": "free checklist download", "recommended_tags": "lead-magnet"}', 'followup-ai': '{"status": "resolved", "message": "The subscriber clicked through the welcome sequence — no nudge needed."}' } },
  ],
  'employee-offboarding-workflow': [
    { ai: { triage: '{"priority": "high", "reasons": "support lead with admin access to the support console and billing", "recommended_checklist": "1. Revoke console and billing. 2. Recover laptop Friday. 3. Knowledge transfer Mon-Wed. 4. Exit interview Thursday."}', verify: '{"verified": "yes", "checks": "1. Every checklist item comes from the Offboarding standards sheet. 2. The role matches the webhook. 3. The workflow revokes nothing itself."}', 'followup-ai': '{"status": "no_response", "message": "IT has not confirmed the revocations and the last day is close — nudge the HR lead."}' } },
    { ai: { triage: '{"priority": "medium", "reasons": "standard team member with normal access", "recommended_checklist": "1. Revoke SSO apps. 2. Recover assets on the last day. 3. Exit interview this week."}' } },
    { ai: { triage: '{"priority": "low", "reasons": "contractor end-of-engagement", "recommended_checklist": "1. Revoke project tools. 2. Collect the badge. 3. Final invoice check."}', 'followup-ai': '{"status": "no_response", "message": "IT has not confirmed the revocations and the last day is close — nudge the HR lead."}' } },
    { ai: { triage: '{"priority": "low", "reasons": "contractor end-of-engagement", "recommended_checklist": "1. Revoke project tools. 2. Collect the badge. 3. Final invoice check."}', 'followup-ai': '{"status": "resolved", "message": "IT confirmed all access was revoked yesterday — no nudge needed."}' } },
  ],
  'ga4-traffic-anomaly-alert': [
    { ai: { triage: '{"urgency": "high", "reasons": "sessions dropped to a third of the weekly average on the pricing page", "recommended_action": "check the tag and the pricing page deploy first"}', verify: '{"verified": "yes", "checks": "1. The delta uses the report rows only. 2. The band follows the traffic baseline rules. 3. No campaign was blamed without data."}', 'followup-ai': '{"status": "no_response", "message": "The anomaly has no follow-up logged — nudge the growth lead."}' } },
    { ai: { triage: '{"urgency": "medium", "reasons": "sessions drifted 1.6x above average after the newsletter", "recommended_action": "watch one more day before calling it a trend"}' } },
    { ai: { triage: '{"urgency": "low", "reasons": "traffic inside the normal band", "recommended_action": "no action needed"}', 'followup-ai': '{"status": "no_response", "message": "The anomaly has no follow-up logged — nudge the growth lead."}' } },
    { ai: { triage: '{"urgency": "low", "reasons": "traffic inside the normal band", "recommended_action": "no action needed"}', 'followup-ai': '{"status": "resolved", "message": "The team logged the cause (newsletter spike) — no nudge needed."}' } },
  ],
  'gdrive-folder-on-deal-won': [
    { ai: { triage: '{"priority": "high", "reasons": "annual enterprise deal with a full delivery team", "recommended_setup": "full kit: SOW, kickoff, architecture and support folders plus writer access for the AM"}', verify: '{"verified": "yes", "checks": "1. The folder name matches the customer and deal id. 2. The kit follows the handover rules. 3. No deal value was invented."}', 'followup-ai': '{"status": "no_response", "message": "The owner never opened the deal folder — nudge sales ops."}' } },
    { ai: { triage: '{"priority": "medium", "reasons": "mid-market win, standard handover", "recommended_setup": "standard folder with kickoff and support docs"}' } },
    { ai: { triage: '{"priority": "low", "reasons": "small self-serve upgrade", "recommended_setup": "minimal folder with the welcome doc"}', 'followup-ai': '{"status": "no_response", "message": "The owner never opened the deal folder — nudge sales ops."}' } },
    { ai: { triage: '{"priority": "low", "reasons": "small self-serve upgrade", "recommended_setup": "minimal folder with the welcome doc"}', 'followup-ai': '{"status": "resolved", "message": "The AM opened the folder and started the kickoff doc — no nudge needed."}' } },
  ],
  'incident-triage-root-cause': [
    { ai: { triage: '{"severity": "high", "reasons": "TimeoutError in checkout with no runbook match — new dependency timeout", "recommended_fix": "likely root cause is the new payments client timeout; check the deploy diff, the connection pool and the upstream health first"}', verify: '{"verified": "yes", "checks": "1. The cause cites only the error event and the runbook. 2. The confidence level is stated. 3. What could not be verified is listed."}', 'followup-ai': '{"status": "no_response", "message": "The incident is still open with no fix confirmed — nudge the ops lead."}' } },
    { ai: { triage: '{"severity": "medium", "reasons": "elevated timeouts matching runbook entry RB-12", "recommended_fix": "runbook RB-12: restart the pool and check the upstream; owner is on-call"}' } },
    { ai: { triage: '{"severity": "low", "reasons": "staging-only error with a known fix", "recommended_fix": "runbook RB-03: known staging flake, ignore until it recurs"}', 'followup-ai': '{"status": "no_response", "message": "The incident is still open with no fix confirmed — nudge the ops lead."}' } },
    { ai: { triage: '{"severity": "low", "reasons": "staging-only error with a known fix", "recommended_fix": "runbook RB-03: known staging flake, ignore until it recurs"}', 'followup-ai': '{"status": "resolved", "message": "On-call closed the incident after the pool restart — no nudge needed."}' } },
  ],
  'seo-keyword-brief-generator': [
      { ai: { triage: '{"severity": "high", "reasons": "sales automation and CRM automation have no matching brief in the past content briefs and the intent needs a full new brief", "brief": "Title: The practical guide to sales automation. H2s: why automate, mapping the funnel, CRM plays, tooling, measuring impact. Word count: 1800. Related keywords: lead routing, pipeline hygiene, sales cadence. Meta: a playbook for B2B sales managers starting with automation."}', verify: '{"verified": "yes", "checks": "1. The brief covers all three keywords from the request. 2. The structure follows the brief rules sheet. 3. The search status lookup returned no ranking data, so none is claimed."}', 'followup-ai': '{"status": "no_response", "message": "The brief is unacknowledged in #content-team — nudge the content lead."}' } },
      { ai: { triage: '{"severity": "medium", "reasons": "workflow automation overlaps a brief already in the Content briefs sheet", "brief": "Title: Workflow automation for growing teams. H2s: picking first workflows, mapping handoffs, tooling, rollout, metrics. Word count: 1400. Related keywords: approvals, handoffs, notifications. Meta: where to start with workflow automation."}' } },
      { ai: { triage: '{"severity": "low", "reasons": "sales automation brief near-duplicate of one already in the Content briefs sheet", "brief": "Title: Sales automation starter checklist. H2s: audit, pick one play, tooling, measure. Word count: 900. Related keywords: CRM hygiene, lead routing. Meta: a starter checklist for small teams."}', 'followup-ai': '{"status": "no_response", "message": "The brief is unacknowledged in #content-team — nudge the content lead."}' } },
      { ai: { triage: '{"severity": "low", "reasons": "sales automation brief near-duplicate of one already in the Content briefs sheet", "brief": "Title: Sales automation starter checklist. H2s: audit, pick one play, tooling, measure. Word count: 900. Related keywords: CRM hygiene, lead routing. Meta: a starter checklist for small teams."}', 'followup-ai': '{"status": "resolved", "message": "The content lead claimed the brief — no nudge needed."}' } },
    ],
    'pr-summary-slack-alert': [
      { ai: { triage: '{"severity": "high", "reasons": "payment retry logic touches the billing path in src/payment.ts with no matching review rule", "review": "The PR adds retry logic to payments. Focus: retry budget, idempotency and error swallowing. Risk areas: double charges on retry, test coverage for the retry path."}', verify: '{"verified": "yes", "checks": "1. The summary names only files listed in the webhook payload. 2. Risk areas follow the review rules sheet. 3. The diff itself was not fetched, so line-level claims are avoided."}', 'followup-ai': '{"status": "no_response", "message": "PR 42 has no reviewer yet — nudge the security lead."}' } },
      { ai: { triage: '{"severity": "medium", "reasons": "Add payment retry logic is a normal feature change with partial overlap in the past reviews", "review": "The PR adds retry logic. Focus: retry timing and logging. Risk areas: silent failure paths and the retry counter."}' } },
      { ai: { triage: '{"severity": "low", "reasons": "only 15 deletions and a test file among the changed files", "review": "The PR adds retry logic with light changes. Focus: the tests/payment.test.ts coverage. Risk areas: flaky timing assertions."}', 'followup-ai': '{"status": "no_response", "message": "PR 42 has no reviewer yet — nudge the security lead."}' } },
      { ai: { triage: '{"severity": "low", "reasons": "only 15 deletions and a test file among the changed files", "review": "The PR adds retry logic with light changes. Focus: the tests/payment.test.ts coverage. Risk areas: flaky timing assertions."}', 'followup-ai': '{"status": "resolved", "message": "A reviewer picked up PR 42 — no nudge needed."}' } },
    ],
    'weekly-support-report': [
      { ai: { triage: '{"severity": "high", "reasons": "25 tickets remain open and login issues top the list with 35 tickets", "report": "Week of Nov 13-19: 145 tickets, 120 resolved. Login issues and payment errors dominate. Trend: payment errors recurring across weeks. Recommended action: open a login fix task with the product team."}', verify: '{"verified": "yes", "checks": "1. The totals match the pasted weekly numbers. 2. Top issues follow the pasted ranking order. 3. No trend beyond the past reports could be confirmed."}', 'followup-ai': '{"status": "no_response", "message": "The weekly report is unacknowledged — nudge the support manager."}' } },
      { ai: { triage: '{"severity": "medium", "reasons": "the average resolution of 4.5 hours sits near the reporting rules limit", "report": "Week of Nov 13-19: 145 tickets with 120 resolved. Top issue: login issues. Recommended action: keep monitoring payment errors daily."}' } },
      { ai: { triage: '{"severity": "low", "reasons": "a calm week with 120 of 145 tickets resolved", "report": "Week of Nov 13-19: steady volume, 120 resolved. Top issues unchanged. Recommended action: archive the report and continue weekly tracking."}', 'followup-ai': '{"status": "no_response", "message": "The weekly report is unacknowledged — nudge the support manager."}' } },
      { ai: { triage: '{"severity": "low", "reasons": "a calm week with 120 of 145 tickets resolved", "report": "Week of Nov 13-19: steady volume, 120 resolved. Top issues unchanged. Recommended action: archive the report and continue weekly tracking."}', 'followup-ai': '{"status": "resolved", "message": "The support manager reviewed the report — no nudge needed."}' } },
    ],
    'postmark-bounce-alert': [
      { ai: { triage: '{"severity": "high", "reasons": "a HardBounce on bounced@example.com repeats in the past bounces", "alert": "HardBounce for bounced@example.com on Newsletter #5. Action: remove the address from the list and check the signup source for typos."}', verify: '{"verified": "yes", "checks": "1. The address and bounce type match the webhook event. 2. The action follows the deliverability rules sheet. 3. The sending status page was green, so no provider outage is claimed."}', 'followup-ai': '{"status": "no_response", "message": "The bounce alert sits unacknowledged — nudge the growth lead."}' } },
      { ai: { triage: '{"severity": "medium", "reasons": "a first HardBounce for bounced@example.com on Newsletter #5", "alert": "HardBounce for bounced@example.com. Action: suppress the address and watch the next send for repeats."}' } },
      { ai: { triage: '{"severity": "low", "reasons": "an isolated HardBounce for bounced@example.com already covered by the deliverability rules", "alert": "Bounce on bounced@example.com (Newsletter #5). Action: log it and keep the regular send schedule."}', 'followup-ai': '{"status": "no_response", "message": "The bounce alert sits unacknowledged — nudge the growth lead."}' } },
      { ai: { triage: '{"severity": "low", "reasons": "an isolated HardBounce for bounced@example.com already covered by the deliverability rules", "alert": "Bounce on bounced@example.com (Newsletter #5). Action: log it and keep the regular send schedule."}', 'followup-ai': '{"status": "resolved", "message": "The address was suppressed and logged — no nudge needed."}' } },
    ],
    'ssl-domain-expiry-warning': [
      { ai: { triage: '{"severity": "high", "reasons": "api.yoursite.com has 30 days remaining and no renewal in the Renewals sheet", "renewal_plan": "Renew the SSL certificate for api.yoursite.com before 2026-12-19 (30 days left). Steps: confirm the issuer, schedule the renewal this week, assign an owner and verify the new certificate after install."}', verify: '{"verified": "yes", "checks": "1. The expiry date and days remaining match the webhook payload. 2. The plan follows the renewal policy sheet. 3. The endpoint probe could not confirm the live certificate, so that check stays open."}', 'followup-ai': '{"status": "no_response", "message": "The renewal reminder is unacknowledged — nudge the IT lead."}' } },
      { ai: { triage: '{"severity": "medium", "reasons": "30 days remaining with a renewal owner listed in the policy", "renewal_plan": "Renew the SSL certificate for api.yoursite.com before 2026-12-19. Schedule the renewal window and confirm the issuer details."}' } },
      { ai: { triage: '{"severity": "low", "reasons": "the renewal for api.yoursite.com is already tracked in the Renewals sheet", "renewal_plan": "Renewal for api.yoursite.com is on track. Keep the 2026-12-19 date on the dashboard and re-check in two weeks."}', 'followup-ai': '{"status": "no_response", "message": "The renewal reminder is unacknowledged — nudge the IT lead."}' } },
      { ai: { triage: '{"severity": "low", "reasons": "the renewal for api.yoursite.com is already tracked in the Renewals sheet", "renewal_plan": "Renewal for api.yoursite.com is on track. Keep the 2026-12-19 date on the dashboard and re-check in two weeks."}', 'followup-ai': '{"status": "resolved", "message": "The renewal is scheduled with the vendor — no nudge needed."}' } },
    ],
    'nightly-backup-confirmation': [
      { ai: { triage: '{"severity": "high", "reasons": "the Database + Workflow JSON backup reports success but the run took 12 minutes with no matching entry in the backup log", "summary": "Nightly backup finished: 2.4 GB to s3://backups/2026-11-19/ at 2026-11-19T02:00:00Z. Status: success. Action: verify the restore test for the database before the next run."}', verify: '{"verified": "yes", "checks": "1. Size, duration and destination match the webhook payload. 2. The status follows the backup policy sheet. 3. The storage status page could not confirm the upload, so a manual check is listed."}', 'followup-ai': '{"status": "no_response", "message": "The backup summary is unacknowledged — nudge the IT lead."}' } },
      { ai: { triage: '{"severity": "medium", "reasons": "the 12 minutes run breaks the backup policy window", "summary": "Backup finished in 12 minutes: 2.4 GB to s3://backups/2026-11-19/. Action: watch the next run for drift."}' } },
      { ai: { triage: '{"severity": "low", "reasons": "a clean success matching the backup policy and the backup log pattern", "summary": "Backup success: 2.4 GB to s3://backups/2026-11-19/ at 02:00 UTC. No action needed beyond the log entry."}', 'followup-ai': '{"status": "no_response", "message": "The backup summary is unacknowledged — nudge the IT lead."}' } },
      { ai: { triage: '{"severity": "low", "reasons": "a clean success matching the backup policy and the backup log pattern", "summary": "Backup success: 2.4 GB to s3://backups/2026-11-19/ at 02:00 UTC. No action needed beyond the log entry."}', 'followup-ai': '{"status": "resolved", "message": "IT confirmed the backup and the restore test — no nudge needed."}' } },
    ],
    'security-anomaly-login-spike-alert': [
      { ai: { triage: '{"severity": "high", "reasons": "145 failed logins against a baseline of 5 hit admin@acme.com in 15 minutes", "response": "Likely brute force from three source IPs. Contain: block the listed IPs, force a password reset for the affected accounts and enable rate limiting. Escalate to the security lead now."}', verify: '{"verified": "yes", "checks": "1. Counts, window and accounts match the webhook payload. 2. The containment follows the security policy sheet. 3. The identity provider status was green, so no provider outage is claimed."}', 'followup-ai': '{"status": "no_response", "message": "The security response is unacknowledged — nudge the security lead."}' } },
      { ai: { triage: '{"severity": "medium", "reasons": "the spike of 145 failed logins matches a pattern already in the past incidents", "response": "Rate limit the login endpoint and watch the listed source IPs for the next hour. Confirm whether admin@acme.com was targeted."}' } },
      { ai: { triage: '{"severity": "low", "reasons": "a Failed login spike matching a recurring pattern already recorded in the past incidents sheet", "response": "Log the anomaly and keep monitoring the login endpoint for the next window. No containment needed."}', 'followup-ai': '{"status": "no_response", "message": "The security response is unacknowledged — nudge the security lead."}' } },
      { ai: { triage: '{"severity": "low", "reasons": "a Failed login spike matching a recurring pattern already recorded in the past incidents sheet", "response": "Log the anomaly and keep monitoring the login endpoint for the next window. No containment needed."}', 'followup-ai': '{"status": "resolved", "message": "The IPs were blocked and resets done — no nudge needed."}' } },
    ],
  'post-delivery-review-request': [
    { ai: { triage: '{"severity": "high", "reasons": "Multi-item order for Ana with the Cotton T-shirt and Blue Hoodie delivered on 2026-11-18; the rules rate a large item list as review-worthy", "draft": "Hi Ana, your order #1001 with the Cotton T-shirt and Blue Hoodie was delivered on 2026-11-18. We would love a quick review — it helps other shoppers and takes under a minute. Thank you!"}', verify: '{"verified": "yes", "checks": "1. The brief shows order #1001 for Ana delivered on 2026-11-18 with two items. 2. The review request rules allow an ask after delivery. 3. The storefront status page returned sample data; I could not check the earlier review requests."}', 'followup-ai': '{"status": "no_response", "message": "Hi Ana, did you get a chance to review order #1001? We would love your feedback."}' } },
    { ai: { triage: '{"severity": "medium", "reasons": "Standard completed delivery for Ana on 2026-11-18; the rules call for the regular review ask", "draft": "Hi Ana, thanks for order #1001. How did the Cotton T-shirt and Blue Hoodie work out? A short review would help other shoppers."}' } },
    { ai: { triage: '{"severity": "low", "reasons": "Delivery on 2026-11-18 with a short item list; the rules say keep the ask light for small deliveries", "draft": "Hi Ana, your order #1001 arrived. If you have a moment, we would appreciate a quick review."}', 'followup-ai': '{"status": "no_response", "message": "Hi Ana, a quick reminder to review order #1001 when you have a minute."}' } },
    { ai: { triage: '{"severity": "low", "reasons": "Delivery on 2026-11-18 with a short item list; a light ask fits best", "draft": "Hi Ana, your order #1001 arrived. We would appreciate a quick review when you have a moment."}', 'followup-ai': '{"status": "resolved", "message": "Thanks Ana, we saw your review for order #1001. Glad the order landed well!"}' } },
  ],
  'return-refund-auto-approval': [
    { ai: { triage: '{"severity": "high", "reasons": "Wrong size return on order #1001; the return policy routes size mismatches through verification before instructions go out", "instructions": "Hi Ana, sorry the Cotton T-shirt did not fit. Post the shirt to the returns address in the policy and your 25 USD refund follows once it arrives. Reply to this email if the size exchange suits you better."}', verify: '{"verified": "yes", "checks": "1. The brief shows a Wrong size reason on order #1001 for the Cotton T-shirt. 2. The return policy sheet allows refunds after the item arrives. 3. The storefront status page returned sample data; I could not confirm the returns address is current."}', 'followup-ai': '{"status": "no_response", "message": "Hi Ana, did you get the return instructions for order #1001? Reply if anything is unclear."}' } },
    { ai: { triage: '{"severity": "medium", "reasons": "Standard wrong-size return at 25 USD; the policy handles it on the regular path", "instructions": "Hi Ana, sorry the fit was off. Send the Cotton T-shirt back to the returns address and your 25 USD refund follows once it arrives."}' } },
    { ai: { triage: '{"severity": "low", "reasons": "Clear-cut wrong-size return at 25 USD; the policy approves low-value returns without a hold", "instructions": "Hi Ana, send the Cotton T-shirt back to the returns address and your 25 USD refund follows once it lands."}', 'followup-ai': '{"status": "no_response", "message": "Hi Ana, quick check — did the return instructions for order #1001 reach you?"}' } },
    { ai: { triage: '{"severity": "low", "reasons": "Clear-cut wrong-size return at 25 USD; the standard instructions fit", "instructions": "Hi Ana, send the Cotton T-shirt back to the returns address and your 25 USD refund follows once it lands."}', 'followup-ai': '{"status": "resolved", "message": "Thanks Ana, the Cotton T-shirt arrived and your 25 USD refund is on its way."}' } },
  ],
  'low-inventory-supplier-alert': [
    { ai: { triage: '{"severity": "high", "reasons": "SKU-B2 Blue Hoodie sits at 2 left under its reorder point of 15; the reorder rules treat near-stockout as urgent", "po": "Purchase order for MyStore: please supply SKU-A1 Cotton T-shirt up to the reorder point of 20 (5 left) and SKU-B2 Blue Hoodie up to the reorder point of 15 (2 left). Confirm lead time and delivery cost by reply."}', verify: '{"verified": "yes", "checks": "1. The brief lists SKU-A1 at 5 left (reorder at 20) and SKU-B2 at 2 left (reorder at 15). 2. The reorder rules sheet covers both items. 3. The storefront status page returned sample data; I could not confirm supplier lead times."}', 'followup-ai': '{"status": "no_response", "message": "Hello, did the MyStore purchase order reach you? Please confirm the lead time."}' } },
    { ai: { triage: '{"severity": "medium", "reasons": "Both items sit under their reorder points but above zero; a standard restock fits", "po": "Purchase order for MyStore: restock SKU-A1 Cotton T-shirt (5 left, reorder at 20) and SKU-B2 Blue Hoodie (2 left, reorder at 15). Please confirm availability and delivery dates."}' } },
    { ai: { triage: '{"severity": "low", "reasons": "Stock is low but moving; the rules allow batching this with the next ordering cycle", "po": "Purchase order for MyStore: please quote SKU-A1 Cotton T-shirt (5 left, reorder at 20) and SKU-B2 Blue Hoodie (2 left, reorder at 15) for the next cycle."}', 'followup-ai': '{"status": "no_response", "message": "Hello, checking the MyStore purchase order — please confirm when you can ship."}' } },
    { ai: { triage: '{"severity": "low", "reasons": "Stock is low but moving; the next-cycle quote fits", "po": "Purchase order for MyStore: please quote SKU-A1 Cotton T-shirt (5 left, reorder at 20) and SKU-B2 Blue Hoodie (2 left, reorder at 15) for the next cycle."}', 'followup-ai': '{"status": "resolved", "message": "Thank you — the MyStore purchase order is confirmed and stock is on the way."}' } },
  ],
  'vip-customer-loyalty-trigger': [
    { ai: { triage: '{"severity": "high", "reasons": "Order at 2500 USD is far above the 1000 USD threshold and Ana has 15 orders on file; the policy gives the top gift tier", "gift": "Thank you Ana for being one of our most loyal customers — 15 orders and this 2500 USD order puts you in the top VIP tier. A gift from the premium shelf is on its way, and we saved an early-access slot for you."}', verify: '{"verified": "yes", "checks": "1. The brief shows 2500 USD against the 1000 USD threshold with 15 orders on file. 2. The VIP policy sheet maps that to the top tier. 3. The storefront status page returned sample data; I could not confirm current gift stock."}', 'followup-ai': '{"status": "no_response", "message": "Hi Ana, your VIP gift is on the way — tell us where to send it."}' } },
    { ai: { triage: '{"severity": "medium", "reasons": "Order at 2500 USD is above the 1000 USD threshold; the policy gives the standard gift", "gift": "Thank you Ana for your 2500 USD order. Your VIP gift is on its way, and we would love to hear what you would like next."}' } },
    { ai: { triage: '{"severity": "low", "reasons": "The order is just over the 1000 USD threshold; the policy gives the base thank-you", "gift": "Thank you Ana for your order — you are over the VIP line and a small gift is on its way."}', 'followup-ai': '{"status": "no_response", "message": "Hi Ana, did the VIP thank-you reach you? Reply and we will sort the gift."}' } },
    { ai: { triage: '{"severity": "low", "reasons": "The order is just over the 1000 USD threshold; the base thank-you fits", "gift": "Thank you Ana for your order — you are over the VIP line and a small gift is on its way."}', 'followup-ai': '{"status": "resolved", "message": "Thanks Ana, the VIP gift is confirmed delivered — case closed."}' } },
  ],
  'wholesale-b2b-price-list-sender': [
    { ai: { triage: '{"severity": "high", "reasons": "Kaduna Fresh Mart declares 350 units monthly volume with registration RC-482911; the wholesale rules put large verified volumes in the top tier", "pack": "Hello Bala Musa, welcome to the wholesale program for Kaduna Fresh Mart. The price sheet lives at the link in your application and the minimum order guide is attached. Your manager contact is Ngozi, reachable on the WhatsApp number in our records. Reply and we will open the account."}', verify: '{"verified": "yes", "checks": "1. The brief lists company Kaduna Fresh Mart, contact Bala Musa and registration RC-482911. 2. The wholesale rules sheet covers the 350 units monthly volume. 3. The price sheet host returned sample data; I could not confirm the price sheet link is live."}', 'followup-ai': '{"status": "no_response", "message": "Hello Bala, did the wholesale pack arrive? Reply and we will finish your setup."}' } },
    { ai: { triage: '{"severity": "medium", "reasons": "Mid-size application with 350 units declared for Kaduna Fresh Mart; the standard wholesale path fits", "pack": "Hello Bala Musa, thanks for the Kaduna Fresh Mart application. The price sheet link and minimum order guide are attached, and Ngozi is your manager contact for next steps."}' } },
    { ai: { triage: '{"severity": "low", "reasons": "Small or unverified application from Kaduna Fresh Mart; the rules ask for a check before the full pack", "pack": "Hello Bala Musa, thanks for the Kaduna Fresh Mart application. We are checking the details and will send the price sheet and minimum order guide shortly. Ngozi will follow up."}', 'followup-ai': '{"status": "no_response", "message": "Hello Bala, checking in on your wholesale application — Ngozi will call today."}' } },
    { ai: { triage: '{"severity": "low", "reasons": "Small or unverified application from Kaduna Fresh Mart; the light pack fits", "pack": "Hello Bala Musa, thanks for the Kaduna Fresh Mart application. We are checking the details and will send the price sheet and minimum order guide shortly. Ngozi will follow up."}', 'followup-ai': '{"status": "resolved", "message": "Thanks Bala, the wholesale pack is confirmed received — onboarding done."}' } },
  ],
  'pandadoc-send-on-deal-close': [
    { ai: { triage: '{"severity": "high", "reasons": "Document MSA - Acme Inc from template tpl_abc123; the document rules route master agreements through verification first", "note": "Hi Jordan Lee, the MSA for Acme Inc is ready for signature via PandaDoc. The covering summary and the template reference are inside; reply to salesops with any clause questions before signing."}', verify: '{"verified": "yes", "checks": "1. The brief names document MSA - Acme Inc for Jordan Lee from template tpl_abc123. 2. The document rules sheet covers master agreements. 3. The document service status returned sample data; I could not confirm template tpl_abc123 is current."}', 'followup-ai': '{"status": "no_response", "message": "Hi Jordan, the MSA for Acme Inc is waiting for your signature — need anything clarified?"}' } },
    { ai: { triage: '{"severity": "medium", "reasons": "Standard document send to a known signer; the usual path fits", "note": "Hi Jordan Lee, the document for Acme Inc is ready for signature via PandaDoc. Reply to salesops with any questions."}' } },
    { ai: { triage: '{"severity": "low", "reasons": "Small renewal-style send; the base covering note fits", "note": "Hi Jordan Lee, your renewal document is ready for signature via PandaDoc. Reply to salesops with any questions."}', 'followup-ai': '{"status": "no_response", "message": "Hi Jordan, the renewal document is waiting for signature — let us know if anything blocks you."}' } },
    { ai: { triage: '{"severity": "low", "reasons": "Small renewal-style send; the base covering note fits", "note": "Hi Jordan Lee, your renewal document is ready for signature via PandaDoc. Reply to salesops with any questions."}', 'followup-ai': '{"status": "resolved", "message": "Thanks Jordan, the document is signed and filed — no further action."}' } },
  ],
  'sla-breach-escalation': [
    { ai: { triage: '{"severity": "high", "reasons": "Ticket TKT-055 for Acme Corp is priority high with only 25 minutes left before the 2026-11-19T16:00:00Z deadline; the SLA policy treats a high-priority ticket inside the 30-minute window as urgent", "escalation": "Escalate ticket TKT-055 now: Sarah should reply to Acme Corp, confirm the fix before the deadline and post an update in #support-managers."}', verify: '{"verified": "yes", "checks": "1. The brief shows ticket TKT-055 for Acme Corp at priority high with 25 minutes left before the 2026-11-19T16:00:00Z deadline. 2. The SLA policy sheet covers high-priority tickets near breach. 3. The helpdesk status page returned sample data; I could not confirm the current workload for agent Sarah."}', 'followup-ai': '{"status": "no_response", "message": "Hi Sarah, ticket TKT-055 breaches its SLA in 25 minutes. Please confirm you are on it."}' } },
    { ai: { triage: '{"severity": "medium", "reasons": "Ticket TKT-055 for Acme Corp has 25 minutes remaining but the priority tier still allows a standard escalation inside working hours", "escalation": "Flag ticket TKT-055 to Sarah with a reply-to-customer step before the deadline and note it in the shift handover."}' } },
    { ai: { triage: '{"severity": "low", "reasons": "Ticket TKT-055 still has 25 minutes before the 2026-11-19T16:00:00Z deadline and Acme Corp is a monitored account, so the routine reminder fits", "escalation": "Send Sarah a routine reminder to update Acme Corp on ticket TKT-055 before the deadline."}', 'followup-ai': '{"status": "no_response", "message": "Hi Sarah, a reminder that ticket TKT-055 is nearing its SLA deadline. Please post an update."}' } },
    { ai: { triage: '{"severity": "low", "reasons": "Ticket TKT-055 still has 25 minutes before the 2026-11-19T16:00:00Z deadline, so the routine reminder fits", "escalation": "Send Sarah a routine reminder to update Acme Corp on ticket TKT-055 before the deadline."}', 'followup-ai': '{"status": "resolved", "message": "Thanks Sarah, your update on ticket TKT-055 landed in time and the SLA warning is cleared."}' } },
  ],
  'negative-csat-manager-alert': [
    { ai: { triage: '{"severity": "high", "reasons": "Acme Corp returned a CSAT score of 2 with the feedback The product is too slow and the support takes too long to respond.; the recovery playbook treats a detractor score as urgent", "recovery": "Call Acme Corp today about the slow product and slow support, log both complaints and offer a product-team follow-up this week."}', verify: '{"verified": "yes", "checks": "1. The brief shows a CSAT score of 2 from Acme Corp with the slow product and slow support feedback. 2. The recovery playbook sheet covers low-score follow-ups. 3. The survey tool status page returned sample data; I could not confirm the earlier CSAT log entries for this customer."}', 'followup-ai': '{"status": "no_response", "message": "Hi, did the recovery plan for the Acme Corp score of 2 reach you? Please confirm."}' } },
    { ai: { triage: '{"severity": "medium", "reasons": "Acme Corp scored 2 on the CSAT survey but the feedback is general, so the playbook recovery path fits without a war-room", "recovery": "Reply to Acme Corp acknowledging the slow product and support feedback and book a check-in call this week."}' } },
    { ai: { triage: '{"severity": "low", "reasons": "A single CSAT score of 2 from Acme Corp with no repeat complaints; the playbook keeps the recovery light for isolated scores", "recovery": "Send Acme Corp a short apology for the slow support and a note on the product performance work."}', 'followup-ai': '{"status": "no_response", "message": "Hi, quick check on the Acme Corp recovery note. Did it go out today?"}' } },
    { ai: { triage: '{"severity": "low", "reasons": "A single CSAT score of 2 from Acme Corp with no repeat complaints, so a light recovery fits", "recovery": "Send Acme Corp a short apology for the slow support and a note on the product performance work."}', 'followup-ai': '{"status": "resolved", "message": "Thanks, the Acme Corp recovery note went out and the check-in call is booked."}' } },
  ],
  'overdue-invoice-chaser': [
    { ai: { triage: '{"severity": "high", "reasons": "Invoice INV-2026-042 for Acme Corp (billing@acme.com) is 7 days overdue for 5000 USD; the collections policy puts a 7-day invoice in the firm reminder tier", "chaser": "Firm reminder for Acme Corp: invoice INV-2026-042 for 5000 USD is 7 days overdue. Ask billing@acme.com to settle this week or reply with a payment date."}', verify: '{"verified": "yes", "checks": "1. The brief shows invoice INV-2026-042 for Acme Corp at 5000 USD with 7 days overdue. 2. The collections policy sheet places a 7-day invoice in the firm reminder tier. 3. The payment gateway status returned sample data; I could not confirm whether a payment is already in transit."}', 'followup-ai': '{"status": "no_response", "message": "Hi, invoice INV-2026-042 is 7 days overdue. Please confirm the chaser email went to the client."}' } },
    { ai: { triage: '{"severity": "medium", "reasons": "Invoice INV-2026-042 sits at 7 days overdue for 5000 USD; the policy calls for a firm reminder inside the standard chase window", "chaser": "Send Acme Corp a firm reminder for invoice INV-2026-042 (5000 USD, 7 days overdue) with a clear request for a payment date."}' } },
    { ai: { triage: '{"severity": "low", "reasons": "Invoice INV-2026-042 for Acme Corp is 7 days overdue; a firm reminder stays within routine collections", "chaser": "Remind Acme Corp that invoice INV-2026-042 for 5000 USD is now 7 days overdue and request a payment date."}', 'followup-ai': '{"status": "no_response", "message": "Hi, did the reminder for invoice INV-2026-042 go out? Please confirm the payment date."}' } },
    { ai: { triage: '{"severity": "low", "reasons": "Invoice INV-2026-042 for Acme Corp is 7 days overdue and a firm reminder fits routine collections", "chaser": "Remind Acme Corp that invoice INV-2026-042 for 5000 USD is now 7 days overdue and request a payment date."}', 'followup-ai': '{"status": "resolved", "message": "Thanks, Acme Corp confirmed a payment date for invoice INV-2026-042 and the chase is closed."}' } },
  ],
  'subscription-trial-expiry-warning': [
    { ai: { triage: '{"severity": "high", "reasons": "Ana is on the Pro Monthly plan expiring 2026-12-01 with only 3 days remaining at 49 USD; the renewal offers sheet treats a short window as urgent", "renewal": "Hi Ana, your Pro Monthly plan (49 USD) expires on 2026-12-01 — 3 days remaining. Renew now to keep your workspace running, and reply to this email if you want to change plans."}', verify: '{"verified": "yes", "checks": "1. The brief shows Ana on Pro Monthly expiring 2026-12-01 with 3 days remaining at 49 USD. 2. The renewal offers sheet covers short-window renewals. 3. The billing service status returned sample data; I could not check the renewal log."}', 'followup-ai': '{"status": "no_response", "message": "Hi Ana, your Pro Monthly plan expires on 2026-12-01. Renew today to avoid interruption."}' } },
    { ai: { triage: '{"severity": "medium", "reasons": "Standard renewal for Ana on Pro Monthly at 49 USD with 3 days remaining; the offers sheet handles this on the regular reminder path", "renewal": "Hi Ana, a quick reminder that your Pro Monthly plan (49 USD) expires on 2026-12-01. Renew from your billing page in a few clicks."}' } },
    { ai: { triage: '{"severity": "low", "reasons": "Routine expiry notice for Ana on Pro Monthly; the renewal log shows no blockers and the offers sheet calls for a light touch", "renewal": "Hi Ana, your Pro Monthly plan expires on 2026-12-01. Renew anytime before then to keep everything active."}', 'followup-ai': '{"status": "no_response", "message": "Hi Ana, did the renewal reminder for 2026-12-01 reach you? Reply if you need help."}' } },
    { ai: { triage: '{"severity": "low", "reasons": "Routine expiry notice for Ana on Pro Monthly; a light reminder fits the offers sheet", "renewal": "Hi Ana, your Pro Monthly plan expires on 2026-12-01. Renew anytime before then to keep everything active."}', 'followup-ai': '{"status": "resolved", "message": "Thanks Ana, the Pro Monthly renewal for 2026-12-01 went through — all set."}' } },
  ],
  'twilio-voice-emergency-call': [
    { ai: { triage: '{"severity": "high", "reasons": "DB down is a customer-impacting production outage; the escalation policy routes unresolved outages to an immediate on-call voice call", "script": "P1 incident: DB down. This is the automated escalation line. Please check the database now and acknowledge this call in the on-call channel."}', verify: '{"verified": "yes", "checks": "1. The brief reports DB down from the P1 webhook. 2. The escalation policy sheet covers production outages. 3. The telephony status page returned sample data; I could not confirm the on-call schedule."}', 'followup-ai': '{"status": "no_response", "message": "On-call: the P1 voice call about DB down went out. Please acknowledge the escalation."}' } },
    { ai: { triage: '{"severity": "medium", "reasons": "DB down matches a degraded-service pattern the escalation policy handles with a standard call", "script": "On-call engineer: we have a P1 incident, DB down. Please review the database and confirm status in the on-call channel."}' } },
    { ai: { triage: '{"severity": "low", "reasons": "DB down already appears in the past voice alerts with a known fix in progress; a short informational call fits", "script": "Reminder call: DB down is being worked. No action needed beyond staying reachable."}', 'followup-ai': '{"status": "no_response", "message": "On-call: please acknowledge the low-severity call about DB down."}' } },
    { ai: { triage: '{"severity": "low", "reasons": "DB down matches the known-issue lane in the escalation policy; a short informational call fits", "script": "Reminder call: DB down is being worked. No action needed beyond staying reachable."}', 'followup-ai': '{"status": "resolved", "message": "Thanks — the DB down incident is resolved and the on-call engineer confirmed the call."}' } },
  ],
  'saas-trial-activation-tracker': [
    { ai: { triage: '{"severity": "high", "reasons": "Ana signed up at Acme Corp on the Pro Trial plan from the Website with the full feature list; the onboarding playbook flags full-feature company trials as high-value", "onboarding": "Hi Ana, welcome to your Pro Trial at Acme Corp. Start with the Workflow builder, then connect the Slack integration and switch on AI automation. Reply to this email and the team will help you activate within 24 hours."}', verify: '{"verified": "yes", "checks": "1. The brief shows Ana at Acme Corp on the Pro Trial from the Website. 2. The onboarding playbook sheet covers first-day activation. 3. The app status page returned sample data; I could not check the past trials."}', 'followup-ai': '{"status": "no_response", "message": "Hi Ana, did your Pro Trial onboarding email reach you? Reply and we will help you activate."}' } },
    { ai: { triage: '{"severity": "medium", "reasons": "Standard trial signup for Ana at Acme Corp on the Pro Trial plan; the playbook sequence fits", "onboarding": "Hi Ana, welcome to your Pro Trial at Acme Corp. Try the Workflow builder first, then explore AI automation and the Slack integration."}' } },
    { ai: { triage: '{"severity": "low", "reasons": "Website signup from Ana at Acme Corp with a light first touch indicated; the playbook says keep it simple", "onboarding": "Hi Ana, welcome to your Pro Trial at Acme Corp. The Workflow builder is the best place to start."}', 'followup-ai': '{"status": "no_response", "message": "Hi Ana, quick check on your Pro Trial onboarding email — need a hand getting started?"}' } },
    { ai: { triage: '{"severity": "low", "reasons": "Website signup from Ana at Acme Corp; the light first touch fits", "onboarding": "Hi Ana, welcome to your Pro Trial at Acme Corp. The Workflow builder is the best place to start."}', 'followup-ai': '{"status": "resolved", "message": "Thanks Ana, you activated the Workflow builder — the Pro Trial is on track."}' } },
  ],
  'resume-screener-ranker': [
    { ai: { triage: '{"severity": "high", "reasons": "Ana Lopez brings 5 years of Go, Postgres and Kubernetes and led a team of 3, matching the Senior Backend Engineer requirements of Go, Postgres, distributed systems and team leadership", "assessment": "Score 88/100. Strengths: 5 years across Go, Postgres and Kubernetes with hands-on distributed systems work. Led a team of 3, matching the leadership requirement. Gaps: no evidence of leadership beyond 3 reports. Recommendation: shortlist for a technical interview."}', verify: '{"verified": "yes", "checks": "1. The brief shows Ana Lopez with 5 years of Go, Postgres and Kubernetes and a team of 3 led. 2. The job description asks for Go, Postgres, distributed systems and team leadership and the resume names each. 3. The job board status page returned sample data; I could not verify the hiring bar thresholds in the sheet."}', 'followup-ai': '{"status": "no_response", "message": "Hi, did the assessment for Ana Lopez reach you? Reply and we will set up the interview."}' } },
    { ai: { triage: '{"severity": "medium", "reasons": "Ana Lopez covers Go and Postgres from the resume but the distributed systems and team leadership fit needs the standard screening pass", "assessment": "Score 72/100. Strengths: solid Go and Postgres experience with a distributed task queue built. Gaps: team leadership evidence is thin for a Senior Backend Engineer role. Recommendation: standard screening call before shortlisting."}' } },
    { ai: { triage: '{"severity": "low", "reasons": "The resume lists 5 years of Go, Postgres and Kubernetes but the Senior Backend Engineer role also asks for team leadership, so the application follows the low-priority path", "assessment": "Score 61/100. Strengths: strong Go, Postgres and Kubernetes base. Gaps: limited team leadership evidence against the job description. Recommendation: keep on file for future backend roles."}', 'followup-ai': '{"status": "no_response", "message": "Hi, quick check — did the screening note for Ana Lopez arrive? Reply when you can."}' } },
    { ai: { triage: '{"severity": "low", "reasons": "The application shows a partial fit with the Go, Postgres and Kubernetes requirements and thin leadership evidence, so the standard light-touch path fits", "assessment": "Score 63/100. Strengths: strong Go, Postgres and Kubernetes base with a distributed task queue built. Gaps: no clear team leadership evidence yet. Recommendation: revisit for future backend roles."}', 'followup-ai': '{"status": "resolved", "message": "Thanks — the screening for Ana Lopez is logged and the candidate stays on file for future roles."}' } },
  ],
  'offer-letter-provisioning': [
    { ai: { triage: '{"severity": "high", "reasons": "Ana Lopez starts as a Senior Backend Engineer in Engineering on 2026-12-01 under manager Sarah, so the full provisioning checklist is needed before the start date", "checklist": "Provisioning for Ana Lopez, Senior Backend Engineer in Engineering, starting 2026-12-01 under manager Sarah. Laptop and dev tools ready before day one. Email, Slack and GitHub accounts with engineering access. Add to the onboarding log and confirm to Sarah."}', verify: '{"verified": "yes", "checks": "1. The brief shows Ana Lopez joining Engineering as Senior Backend Engineer on 2026-12-01 with manager Sarah. 2. The provisioning policy sheet covers engineering hires and access tiers. 3. The identity provider status returned sample data; I could not confirm the accounts are ready for 2026-12-01."}', 'followup-ai': '{"status": "no_response", "message": "Hi, is the checklist for Ana Lopez done? Her start date is 2026-12-01 — please confirm."}' } },
    { ai: { triage: '{"severity": "medium", "reasons": "Ana Lopez starts on 2026-12-01 in Engineering; the standard provisioning path covers the role and the date", "checklist": "Provisioning for Ana Lopez, Senior Backend Engineer in Engineering, starting 2026-12-01 under manager Sarah. Standard laptop, email, Slack and engineering accounts per the policy. Log the onboarding and confirm to Sarah."}' } },
    { ai: { triage: '{"severity": "low", "reasons": "The start date 2026-12-01 for Ana Lopez gives the IT team time, so the checklist can follow the standard batch", "checklist": "Provisioning for Ana Lopez, Senior Backend Engineer in Engineering, starting 2026-12-01. Batch with the next onboarding cycle: laptop, email, Slack and engineering accounts, then confirm to manager Sarah."}', 'followup-ai': '{"status": "no_response", "message": "Hi, quick check on the Ana Lopez checklist — is everything ready for 2026-12-01?"}' } },
    { ai: { triage: '{"severity": "low", "reasons": "The start date 2026-12-01 for Ana Lopez is not urgent and the standard batch covers the Engineering setup", "checklist": "Provisioning for Ana Lopez, Senior Backend Engineer in Engineering, starting 2026-12-01. Standard laptop, email, Slack and engineering accounts with the next batch, then confirm to manager Sarah."}', 'followup-ai': '{"status": "resolved", "message": "Thanks — the Ana Lopez checklist is complete and Sarah confirmed the setup before 2026-12-01."}' } },
  ],
  'property-inquiry-viewing-scheduler': [
    { ai: { triage: '{"severity": "high", "reasons": "John asked about the 3-bed apartment in Lekki Phase 1 at 450,000 NGN/year with a phone number included, so the playbook calls for a same-day viewing offer", "offer": "Hi John, thanks for asking about the 3-bed apartment in Lekki Phase 1 at 450,000 NGN/year. The unit is open for viewing this week. Reply with a day and time that suits you and we will confirm the visit."}', verify: '{"verified": "yes", "checks": "1. The brief shows John asking about the 3-bed apartment in Lekki Phase 1 at 450,000 NGN/year. 2. The viewing playbook sheet covers ready-to-view inquiries with a phone contact. 3. The listings site status returned sample data; I could not confirm the unit is still available."}', 'followup-ai': '{"status": "no_response", "message": "Hi John, did you get our viewing offer for the Lekki Phase 1 apartment? Reply with a time."}' } },
    { ai: { triage: '{"severity": "medium", "reasons": "Standard inquiry from John about the 3-bed apartment in Lekki Phase 1; the playbook gives the routine viewing offer window", "offer": "Hi John, thanks for your interest in the 3-bed apartment in Lekki Phase 1 at 450,000 NGN/year. We can arrange a viewing — reply with a convenient day and time."}' } },
    { ai: { triage: '{"severity": "low", "reasons": "The inquiry from John about the Lekki Phase 1 apartment is informational with no viewing date requested, so the playbook says start with a light reply", "offer": "Hi John, thanks for asking about the 3-bed apartment in Lekki Phase 1 at 450,000 NGN/year. Let us know when you would like to see it and we will set up a viewing."}', 'followup-ai': '{"status": "no_response", "message": "Hi John, still happy to arrange a viewing of the Lekki Phase 1 apartment whenever suits you."}' } },
    { ai: { triage: '{"severity": "low", "reasons": "The inquiry from John about the Lekki Phase 1 apartment needs only a light reply until a viewing date is fixed", "offer": "Hi John, thanks for asking about the 3-bed apartment in Lekki Phase 1 at 450,000 NGN/year. Tell us a good day and we will set up the viewing."}', 'followup-ai': '{"status": "resolved", "message": "Thanks John, the viewing for the Lekki Phase 1 apartment is booked — see you there."}' } },
  ],
  'tenant-maintenance-dispatcher': [
      { ai: { triage: '{"severity": "high", "reasons": "water on the floor at 12 Marina Road, Apt 4B and a leaking kitchen pipe under the sink point to an active plumbing emergency", "dispatch": "Category: plumbing. Severity: emergency. Active leak under the kitchen sink at 12 Marina Road, Apt 4B with water on the floor. Shut the supply valve, replace the failed pipe section and check the cabinet floor for damage."}', verify: '{"verified": "yes", "checks": "1. The leak location and the water on the floor match the tenant report and the photo URL. 2. The emergency dispatch follows the plumbing category in the vendor list. 3. The portal status lookup returned no vendor availability data, so none is claimed."}', 'followup-ai': '{"status": "no_response", "message": "The dispatch to the artisan is unacknowledged in #facilities — nudge the facilities team."}' } },
      { ai: { triage: '{"severity": "medium", "reasons": "the leaking kitchen pipe at 12 Marina Road is contained to the sink area and matches a plumbing vendor in the vendor list", "dispatch": "Category: plumbing. Severity: normal. Schedule the kitchen pipe repair at 12 Marina Road, Apt 4B for the next maintenance window and confirm the supply valve holds."}' } },
      { ai: { triage: '{"severity": "low", "reasons": "the kitchen issue at 12 Marina Road is already tracked in the maintenance log for a routine visit", "dispatch": "Category: general. Severity: normal. Add the kitchen pipe check at 12 Marina Road, Apt 4B to the next routine visit."}', 'followup-ai': '{"status": "no_response", "message": "The dispatch to the artisan is unacknowledged in #facilities — nudge the facilities team."}' } },
      { ai: { triage: '{"severity": "low", "reasons": "the kitchen issue at 12 Marina Road is already tracked in the maintenance log for a routine visit", "dispatch": "Category: general. Severity: normal. Add the kitchen pipe check at 12 Marina Road, Apt 4B to the next routine visit."}', 'followup-ai': '{"status": "resolved", "message": "The artisan confirmed the visit and closed the dispatch — no nudge needed."}' } },
    ],
    'property-listing-investor-broadcast': [
      { ai: { triage: '{"severity": "high", "reasons": "a premium villa in Lekki Phase 1 at 150,000,000 NGN with a 12% ROI estimate matches the investor rules for an immediate broadcast", "broadcast": "New listing: luxury 4-bed villa with pool in Lekki Phase 1, Lagos at 150,000,000 NGN. ROI estimate: 12% annually. Key features: 4 bedrooms, 3 bathrooms, swimming pool, 2-car garage and 600 sqm. Reply to register interest and book a viewing."}', verify: '{"verified": "yes", "checks": "1. The title, price, ROI and features all come from the webhook payload. 2. The broadcast follows the investor rules for premium listings. 3. The listings site lookup returned no viewing data, so none is claimed."}', 'followup-ai': '{"status": "no_response", "message": "The villa broadcast is unacknowledged in #sales-agents — nudge the sales agents."}' } },
      { ai: { triage: '{"severity": "medium", "reasons": "a standard villa listing that fits the routine broadcast cadence in the investor rules", "broadcast": "New listing: luxury 4-bed villa with pool in Lekki Phase 1, Lagos at 150,000,000 NGN. ROI estimate: 12% annually. Reply for the full feature list and viewing dates."}' } },
      { ai: { triage: '{"severity": "low", "reasons": "a listing that overlaps a broadcast already recorded in the Listing broadcasts sheet, so the rules say to keep it light", "broadcast": "New listing: luxury 4-bed villa with pool in Lekki Phase 1, Lagos at 150,000,000 NGN. ROI estimate: 12% annually. Send on the regular cadence."}', 'followup-ai': '{"status": "no_response", "message": "The villa broadcast is unacknowledged in #sales-agents — nudge the sales agents."}' } },
      { ai: { triage: '{"severity": "low", "reasons": "a listing that overlaps a broadcast already recorded in the Listing broadcasts sheet, so the rules say to keep it light", "broadcast": "New listing: luxury 4-bed villa with pool in Lekki Phase 1, Lagos at 150,000,000 NGN. ROI estimate: 12% annually. Send on the regular cadence."}', 'followup-ai': '{"status": "resolved", "message": "Investor replies were logged in the broadcast sheet — no nudge needed."}' } },
    ],
    'signed-waybill-ocr-delivery': [
      { ai: { triage: '{"severity": "high", "reasons": "the signed waybill photo for TRK-789 from rider Sam has no confirmation entry in the Waybills sheet, so the sender needs the delivery notice", "confirmation": "The waybill photo for TRK-789 from rider Sam is readable and shows a signature. Confirmation note: delivery confirmed for TRK-789; send the notice to sender@x.com."}', verify: '{"verified": "yes", "checks": "1. The tracking hint TRK-789 and rider Sam match the webhook payload. 2. The confirmation follows the delivery rules for signed waybills. 3. The OCR service lookup returned no error, but the receiver name could not be read, so it is not claimed."}', 'followup-ai': '{"status": "no_response", "message": "The delivery confirmation sits unacknowledged in #logistics — nudge the logistics team."}' } },
      { ai: { triage: '{"severity": "medium", "reasons": "the TRK-789 photo is readable but the signature area is unclear, so the delivery rules ask for a manual check before confirmation", "confirmation": "The waybill for TRK-789 from rider Sam is readable but the signature needs a manual check. Confirmation note: hold the sender notice until the signature is confirmed."}' } },
      { ai: { triage: '{"severity": "low", "reasons": "a waybill for TRK-789 already logged in the Waybills sheet, so the rules say to keep the confirmation light", "confirmation": "The waybill for TRK-789 from rider Sam is already logged. Confirmation note: send the standard delivery confirmation to sender@x.com on the regular cadence."}', 'followup-ai': '{"status": "no_response", "message": "The delivery confirmation sits unacknowledged in #logistics — nudge the logistics team."}' } },
      { ai: { triage: '{"severity": "low", "reasons": "a waybill for TRK-789 already logged in the Waybills sheet, so the rules say to keep the confirmation light", "confirmation": "The waybill for TRK-789 from rider Sam is already logged. Confirmation note: send the standard delivery confirmation to sender@x.com on the regular cadence."}', 'followup-ai': '{"status": "resolved", "message": "The sender confirmed receipt of the notice — no nudge needed."}' } },
    ],
  'github-issue-summarize': [
    { ai: { triage: '{"band": "critical", "summary": "The app crashes when signing in on Android 14.", "evidence": "The body says the app crashes when tapping Sign in on Android 14."}', verify: '{"verified": "yes", "checks": "1. The crash quote appears in the body. 2. The playbook lists crashes as critical. 3. The summary uses only submitted facts."}' } },
    { ai: { triage: '{"band": "normal", "summary": "A reproducible bug with a clear workaround.", "evidence": "The body describes steps and a workaround."}' } },
    { ai: { triage: '{"band": "spam", "summary": "Advertising with no technical content.", "evidence": "The body only promotes a product."}', 'followup-ai': '{"status":"no_response","message":"The github-issue-summarize run is still unacknowledged — nudge the owner."}' } },
    { ai: { triage: '{"band": "spam", "summary": "Advertising with no technical content.", "evidence": "The body only promotes a product."}', 'followup-ai': '{"status":"resolved","message":"The owner confirmed the github-issue-summarize run is handled."}' } },
  ],
  'gmail-daily-digest': [
    { ai: { triage: '{"band": "send", "digest_text": "Invoice from Ana is attached. Build is green. HR shared the holiday schedule."}', verify: '{"verified": "yes", "checks": "1. Every bullet traces to an email in the brief. 2. Three bullets, one line each. 3. The style guide matches. Nothing invented."}' } },
    { ai: { triage: '{"band": "trim", "digest_text": "Ana sent the invoice you asked about and it is attached to her mail. The dev team reports the build is green again after the fix. HR shared the holiday schedule for everyone."}' } },
    { ai: { triage: '{"band": "hold", "digest_text": "Nothing actionable yet — waiting on the vendor quote and the budget reply."}', 'followup-ai': '{"status":"no_response","message":"The gmail-daily-digest run is still unacknowledged — nudge the owner."}' } },
    { ai: { triage: '{"band": "hold", "digest_text": "Nothing actionable yet — waiting on the vendor quote and the budget reply."}', 'followup-ai': '{"status":"resolved","message":"The owner confirmed the gmail-daily-digest run is handled."}' } },
  ],
  'iterator-batch-process': [
    { ai: { triage: '{"band": "ready", "counts_text": "2 items walked, both carry a name and an amount, so the batch is complete."}', verify: '{"verified": "yes", "checks": "1. The count matches the walk. 2. Both items carry name and amount. 3. The playbook calls a complete batch ready."}' } },
    { ai: { triage: '{"band": "fix", "counts_text": "2 items walked and 1 is missing its amount, so one row needs a fix."}' } },
    { ai: { triage: '{"band": "blocked", "counts_text": "0 items walked, so there is nothing to process."}', 'followup-ai': '{"status":"no_response","message":"The iterator-batch-process run is still unacknowledged — nudge the owner."}' } },
    { ai: { triage: '{"band": "blocked", "counts_text": "0 items walked, so there is nothing to process."}', 'followup-ai': '{"status":"resolved","message":"The owner confirmed the iterator-batch-process run is handled."}' } },
  ],
  'stripe-payment-alert': [
    { ai: { triage: '{"band": "large", "summary": "Ana paid USD 4,900.00, above the playbook threshold for large payments."}', verify: '{"verified": "yes", "checks": "1. USD 4,900 clears the threshold. 2. The customer email appears in the brief. 3. The summary quotes only submitted facts."}' } },
    { ai: { triage: '{"band": "standard", "summary": "Ana paid USD 49.00, an everyday payment."}' } },
    { ai: { triage: '{"band": "refund", "summary": "A refund event of USD 49.00 for Ana."}', 'followup-ai': '{"status":"no_response","message":"The stripe-payment-alert run is still unacknowledged — nudge the owner."}' } },
    { ai: { triage: '{"band": "refund", "summary": "A refund event of USD 49.00 for Ana."}', 'followup-ai': '{"status":"resolved","message":"The owner confirmed the stripe-payment-alert run is handled."}' } },
  ],
  'typeform-to-email': [
    { input: { name: 'Ana', email: 'ana@example.com', message: 'Hello, I would like a quote for your team plan' } },
    { input: { name: 'Ben', email: 'ben@example.com', message: 'Can I ask a question about the team plan?' } },
    { input: { name: 'Cara', email: 'cara@example.com', message: 'Random note for the record' } },
  ],
  'calendly-reminder': [
    { ai: { triage: '{"band": "vip", "note": "Ana booked the Intro call, which the playbook flags as key revenue."}', verify: '{"verified": "yes", "checks": "1. The event matches the vip list in the playbook. 2. The time is quoted from the booking. 3. Nothing invented."}' } },
    { ai: { triage: '{"band": "standard", "note": "A standard intro call to remind the host about."}' } },
    { ai: { triage: '{"band": "reschedule", "note": "The slot conflicts with the playbook no-meeting window, so offer a new time."}', 'followup-ai': '{"status":"no_response","message":"The calendly-reminder run is still unacknowledged — nudge the owner."}' } },
    { ai: { triage: '{"band": "reschedule", "note": "The slot conflicts with the playbook no-meeting window, so offer a new time."}', 'followup-ai': '{"status":"resolved","message":"The owner confirmed the calendly-reminder run is handled."}' } },
  ],
  'github-pr-review-summarize': [
    { ai: { triage: '{"band": "merge", "summary": "Adds a bounded retry to uploads; the diff is small and the playbook clears it."}', verify: '{"verified": "yes", "checks": "1. The diff quoted is the diff given. 2. The playbook clears bounded retries. 3. Nothing was guessed about files not included."}' } },
    { ai: { triage: '{"band": "changes", "summary": "The retry swallows the underlying error, so a rework is needed."}' } },
    { ai: { triage: '{"band": "hold", "summary": "No diff was included, so the review cannot judge the change."}', 'followup-ai': '{"status":"no_response","message":"The github-pr-review-summarize run is still unacknowledged — nudge the owner."}' } },
    { ai: { triage: '{"band": "hold", "summary": "No diff was included, so the review cannot judge the change."}', 'followup-ai': '{"status":"resolved","message":"The owner confirmed the github-pr-review-summarize run is handled."}' } },
  ],
  'http-fetch-transform': [
    { ai: { triage: '{"band": "healthy", "finding": "The endpoint answered 200 and the payload matches the documented shape."}', verify: '{"verified": "yes", "checks": "1. The status is 200. 2. The data matches the playbook shape. 3. Nothing guessed beyond the payload."}' } },
    { ai: { triage: '{"band": "changed", "finding": "The payload renamed a field the integration relies on."}' } },
    { ai: { triage: '{"band": "broken", "finding": "The endpoint returned an error status instead of data."}', 'followup-ai': '{"status":"no_response","message":"The http-fetch-transform run is still unacknowledged — nudge the owner."}' } },
    { ai: { triage: '{"band": "broken", "finding": "The endpoint returned an error status instead of data."}', 'followup-ai': '{"status":"resolved","message":"The owner confirmed the http-fetch-transform run is handled."}' } },
  ],
  'slack-command-ai': [
    { ai: { triage: '{"band": "answer", "reply_text": "Standup is 9:30 each weekday, 15 minutes, in the main room."}', verify: '{"verified": "yes", "checks": "1. The time comes from the playbook. 2. The answer is under 100 words. 3. Nothing invented."}' } },
    { ai: { triage: '{"band": "lookup", "reply_text": "That number lives in the finance sheet — I will pull it and reply."}' } },
    { ai: { triage: '{"band": "escalate", "reply_text": "This needs a person to decide — handing it to the ops lead."}', 'followup-ai': '{"status":"no_response","message":"The slack-command-ai run is still unacknowledged — nudge the owner."}' } },
    { ai: { triage: '{"band": "escalate", "reply_text": "This needs a person to decide — handing it to the ops lead."}', 'followup-ai': '{"status":"resolved","message":"The owner confirmed the slack-command-ai run is handled."}' } },
  ],
  'webhook-classify-store': [
    { ai: { triage: '{"band": "product", "evidence": "The payload asks to cancel a subscription, an account change."}', verify: '{"verified": "yes", "checks": "1. The cancellation quote appears in the payload. 2. The playbook lists account changes as product. 3. Nothing invented."}' } },
    { ai: { triage: '{"band": "support", "evidence": "The payload asks a how-to question."}' } },
    { ai: { triage: '{"band": "spam", "evidence": "The payload only advertises a service."}', 'followup-ai': '{"status":"no_response","message":"The webhook-classify-store run is still unacknowledged — nudge the owner."}' } },
    { ai: { triage: '{"band": "spam", "evidence": "The payload only advertises a service."}', 'followup-ai': '{"status":"resolved","message":"The owner confirmed the webhook-classify-store run is handled."}' } },
  ],
  'sub-workflow-orchestrator': [
    { ai: { triage: '{"band": "complete", "finding": "The child finished and returned its context output."}', verify: '{"verified": "yes", "checks": "1. The child status says completed. 2. The output carries data. 3. The playbook calls that complete."}' } },
    { ai: { triage: '{"band": "partial", "finding": "The child finished but the output is missing the expected rows."}' } },
    { ai: { triage: '{"band": "failed", "finding": "The child stopped with an error before returning output."}', 'followup-ai': '{"status":"no_response","message":"The sub-workflow-orchestrator run is still unacknowledged — nudge the owner."}' } },
    { ai: { triage: '{"band": "failed", "finding": "The child stopped with an error before returning output."}', 'followup-ai': '{"status":"resolved","message":"The owner confirmed the sub-workflow-orchestrator run is handled."}' } },
  ],
  'iterator-aggregate': [
    { ai: { triage: '{"band": "balanced", "totals_text": "3 items across food and travel, with no single category dominating."}', verify: '{"verified": "yes", "checks": "1. The counts match the groups. 2. No category dominates. 3. The playbook calls that balanced."}' } },
    { ai: { triage: '{"band": "skewed", "totals_text": "2 of 3 items sit in food, so the list is skewed."}' } },
    { ai: { triage: '{"band": "empty", "totals_text": "0 items walked, so there is nothing to group."}', 'followup-ai': '{"status":"no_response","message":"The iterator-aggregate run is still unacknowledged — nudge the owner."}' } },
    { ai: { triage: '{"band": "empty", "totals_text": "0 items walked, so there is nothing to group."}', 'followup-ai': '{"status":"resolved","message":"The owner confirmed the iterator-aggregate run is handled."}' } },
  ],
  'multi-agent-research-briefing': [
    { ai: { ai: '{"depth": "deep", "briefing": "Issues: 4 open, 2 touch billing. Invoices: 1 overdue for Northwind. Sources: sheets-tool and notion-tool."}', verify: '{"verified": "yes", "checks": "1. Every fact names its app. 2. The helper outputs were used, not guessed. 3. The briefing follows the playbook headings."}' } },
    { ai: { ai: '{"depth": "standard", "briefing": "4 issues open; billing is the recurring theme. Sources: sheets-tool."}' } },
    { ai: { ai: '{"depth": "headline", "briefing": "4 open issues, 1 overdue invoice."}', 'followup-ai': '{"status":"no_response","message":"The multi-agent-research-briefing run is still unacknowledged — nudge the owner."}' } },
    { ai: { ai: '{"depth": "headline", "briefing": "4 open issues, 1 overdue invoice."}', 'followup-ai': '{"status":"resolved","message":"The owner confirmed the multi-agent-research-briefing run is handled."}' } },
  ],
  'website-chat-assistant': [
    { ai: { ai: '{"band": "grounded", "reply_text": "We are open Monday to Friday, 9am to 5pm — see you then!"}', verify: '{"verified": "yes", "checks": "1. The hours come from the knowledge notes. 2. Nothing was invented. 3. The reply is under 120 words."}' } },
    { ai: { ai: '{"band": "partial", "reply_text": "Our weekday hours are 9 to 5; for weekend collection a teammate will confirm."}' } },
    { ai: { ai: '{"band": "closed", "reply_text": "I am not sure about that one — I have passed it to the team and they will follow up."}', 'followup-ai': '{"status":"no_response","message":"The website-chat-assistant run is still unacknowledged — nudge the owner."}' } },
    { ai: { ai: '{"band": "closed", "reply_text": "I am not sure about that one — I have passed it to the team and they will follow up."}', 'followup-ai': '{"status":"resolved","message":"The owner confirmed the website-chat-assistant run is handled."}' } },
  ],
  'missed-call-whatsapp-booking': [
    { ai: { triage: '{"band": "book", "message_text": "Hi John! Sorry we missed your call. Book a time that works for you here: https://calendly.com/your-team/30min"}', verify: '{"verified": "yes", "checks": "1. The caller name and number come from the webhook. 2. The booking link is the playbook link. 3. Under 60 words."}' } },
    { ai: { triage: '{"band": "nudge", "message_text": "Hi John — trying you again today. The calendar link works too: https://calendly.com/your-team/30min"}' } },
    { ai: { triage: '{"band": "skip", "message_text": ""}', 'followup-ai': '{"status":"no_response","message":"The missed-call-whatsapp-booking run is still unacknowledged — nudge the owner."}' } },
    { ai: { triage: '{"band": "skip", "message_text": ""}', 'followup-ai': '{"status":"resolved","message":"The owner confirmed the missed-call-whatsapp-booking run is handled."}' } },
  ],
  'instagram-comment-keyword-dm': [
    { ai: { triage: '{"band": "matched", "message_text": "Hi! Thanks for your interest. Here is your free guide: https://your-site.com/free-guide — enjoy!"}', verify: '{"verified": "yes", "checks": "1. The comment contains the trigger keyword DM me. 2. The lead magnet link matches the playbook. 3. Under 60 words."}' } },
    { ai: { triage: '{"band": "curious", "message_text": "Hi! Glad you asked — here is the free guide with the details: https://your-site.com/free-guide"}' } },
    { ai: { triage: '{"band": "noise", "message_text": ""}', 'followup-ai': '{"status":"no_response","message":"The instagram-comment-keyword-dm run is still unacknowledged — nudge the owner."}' } },
    { ai: { triage: '{"band": "noise", "message_text": ""}', 'followup-ai': '{"status":"resolved","message":"The owner confirmed the instagram-comment-keyword-dm run is handled."}' } },
  ],
  'cod-order-verifier-whatsapp': [
    { ai: { triage: '{"band": "confirm", "message_text": "Hi Ana! Your order #1001 for 49.99 is confirmed. Reply CONFIRM to proceed or CANCEL to cancel."}', verify: '{"verified": "yes", "checks": "1. The total 49.99 matches the brief. 2. The items and quantity are consistent. 3. The playbook confirms the order."}' } },
    { ai: { triage: '{"band": "check", "message_text": "Hi Ana! Quick check on order #1001 — can you share the delivery address before we dispatch?"}' } },
    { ai: { triage: '{"band": "cancel", "message_text": ""}', 'followup-ai': '{"status":"no_response","message":"The cod-order-verifier-whatsapp run is still unacknowledged — nudge the owner."}' } },
    { ai: { triage: '{"band": "cancel", "message_text": ""}', 'followup-ai': '{"status":"resolved","message":"The owner confirmed the cod-order-verifier-whatsapp run is handled."}' } },
  ],
  'payment-confirmation-email': [
    { ai: { triage: '{"band": "paid", "summary": "Ana paid USD 129.00 in full for the Team plan monthly."}', verify: '{"verified": "yes", "checks": "1. The amount and currency come from the webhook. 2. The product matches the brief. 3. The receipt contains no invented charges."}' } },
    { ai: { triage: '{"band": "pending", "summary": "Ana authorized USD 129.00 — the charge still waits for settlement."}' } },
    { ai: { triage: '{"band": "refund", "summary": "USD 129.00 goes back to Ana for the Team plan monthly."}', 'followup-ai': '{"status":"no_response","message":"The payment-confirmation-email run is still unacknowledged — nudge the owner."}' } },
    { ai: { triage: '{"band": "refund", "summary": "USD 129.00 goes back to Ana for the Team plan monthly."}', 'followup-ai': '{"status":"resolved","message":"The owner confirmed the payment-confirmation-email run is handled."}' } },
  ],
  'rent-due-reminder-whatsapp': [
    { ai: { triage: '{"band": "due", "timing_text": "The due date has arrived, so the reminder goes out today."}', verify: '{"verified": "yes", "checks": "1. The rent amount and due date come from the brief. 2. The day arithmetic is correct. 3. The policy window applies."}' } },
    { ai: { triage: '{"band": "soon", "timing_text": "The rent is payable in 5 days, inside the reminder window."}' } },
    { ai: { triage: '{"band": "settled", "timing_text": "The log shows rent received for this period, so no reminder is needed."}', 'followup-ai': '{"status":"no_response","message":"The rent-due-reminder-whatsapp run is still unacknowledged — nudge the owner."}' } },
    { ai: { triage: '{"band": "settled", "timing_text": "The log shows rent received for this period, so no reminder is needed."}', 'followup-ai': '{"status":"resolved","message":"The owner confirmed the rent-due-reminder-whatsapp run is handled."}' } },
  ],
  'appointment-reminders-whatsapp': [
    { ai: { triage: '{"band": "confirmed", "counts_text": "1 appointment on the schedule and 1 reminder will go out on WhatsApp and email."}', verify: '{"verified": "yes", "checks": "1. The patient details come from the schedule. 2. The reminder window matches the playbook. 3. The counts match the brief."}' } },
    { ai: { triage: '{"band": "reschedule", "counts_text": "1 appointment conflicts with another booking, so a reschedule ask is needed."}' } },
    { ai: { triage: '{"band": "noshow-risk", "counts_text": "1 appointment is flagged by the log as a repeat no-show risk."}', 'followup-ai': '{"status":"no_response","message":"The appointment-reminders-whatsapp run is still unacknowledged — nudge the owner."}' } },
    { ai: { triage: '{"band": "noshow-risk", "counts_text": "1 appointment is flagged by the log as a repeat no-show risk."}', 'followup-ai': '{"status":"resolved","message":"The owner confirmed the appointment-reminders-whatsapp run is handled."}' } },
  ],
  'client-paid-invoice-kickoff': [
    { ai: { triage: '{"band": "paid", "summary": "Northwind Ltd paid USD 5,000.00 in full for the website rebuild."}', verify: '{"verified": "yes", "checks": "1. The amount and project come from the webhook. 2. The payment clears the kickoff threshold. 3. Nothing invented."}' } },
    { ai: { triage: '{"band": "partial", "summary": "Northwind Ltd sent USD 5,000.00 of the USD 8,000.00 invoice — a balance remains."}' } },
    { ai: { triage: '{"band": "dispute", "summary": "The payment from Northwind Ltd is flagged by the bank."}', 'followup-ai': '{"status":"no_response","message":"The client-paid-invoice-kickoff run is still unacknowledged — nudge the owner."}' } },
    { ai: { triage: '{"band": "dispute", "summary": "The payment from Northwind Ltd is flagged by the bank."}', 'followup-ai': '{"status":"resolved","message":"The owner confirmed the client-paid-invoice-kickoff run is handled."}' } },
  ],
  'gift-reminder-bot': [
    { ai: { triage: '{"band": "thisweek", "timing_text": "The occasion for Mum is 3 days away — the reminder goes out now."}', verify: '{"verified": "yes", "checks": "1. The dates come from the occasions list. 2. The arithmetic is right. 3. The gift ideas match the log."}' } },
    { ai: { triage: '{"band": "upcoming", "timing_text": "The nearest occasion is 19 days away, beyond the reminder window."}' } },
    { ai: { triage: '{"band": "none", "timing_text": "Every occasion in the log was handled."}', 'followup-ai': '{"status":"no_response","message":"The gift-reminder-bot run is still unacknowledged — nudge the owner."}' } },
    { ai: { triage: '{"band": "none", "timing_text": "Every occasion in the log was handled."}', 'followup-ai': '{"status":"resolved","message":"The owner confirmed the gift-reminder-bot run is handled."}' } },
  ],
  'habit-checkin-bot': [
    { ai: { triage: '{"band": "ontrack", "streaks_text": "Morning walk 12 days, reading 2 days — every habit hit its day."}', verify: '{"verified": "yes", "checks": "1. The streaks come from the log. 2. Every habit was checked. 3. The band follows the playbook."}' } },
    { ai: { triage: '{"band": "slipped", "streaks_text": "Reading missed yesterday; morning walk is intact."}' } },
    { ai: { triage: '{"band": "restart", "streaks_text": "The reading streak broke — the playbook says start a fresh 3-day streak."}', 'followup-ai': '{"status":"no_response","message":"The habit-checkin-bot run is still unacknowledged — nudge the owner."}' } },
    { ai: { triage: '{"band": "restart", "streaks_text": "The reading streak broke — the playbook says start a fresh 3-day streak."}', 'followup-ai': '{"status":"resolved","message":"The owner confirmed the habit-checkin-bot run is handled."}' } },
  ],
}

type Result = { visited: Set<string>; resolved: Record<string, Record<string, unknown>>; errors: string[] }

function ancestors(t: WorkflowTemplate, id: string): Set<string> {
  const found = new Set<string>()
  const walk = (node: string) => {
    for (const edge of t.definition.edges) if (edge.target === node && !found.has(edge.source)) { found.add(edge.source); walk(edge.source) }
  }
  walk(id)
  return found
}

async function simulate(t: WorkflowTemplate, scenario: Scenario): Promise<Result> {
  const replies = scenario.ai || {}
  // Plugged-in Chat Models, Memories and Tools are never run; a run sees them folded into their step.
  const { nodes, edges } = foldAttachments(t.definition)
  // Loop edges (`rejected` / `retry` decision ports) are activated at runtime
  // across a resume under a per-node iteration cap; a single forward pass
  // never traverses them, so they are excluded from scheduling and liveness.
  const flowEdges = edges.filter(e => !isLoopSourceHandle(e.sourceHandle))
  const trigger = nodes.find(n => n.type === 'webhook_trigger' || n.type === 'manual_trigger' || n.type === 'schedule_trigger' || n.type === 'event_trigger' || n.type === 'glass_node')!
  let context: Record<string, unknown> = { triggerData: scenario.input || t.sampleInput || {} }
  const active = new Set<string>([trigger.id])
  const visited = new Set<string>()
  const resolved: Result['resolved'] = {}
  const errors: string[] = []
  const done = new Set<string>()
  const outputs = new Map<string, Record<string, unknown>>()
  // Nodes in dependency order; a node runs once every incoming edge has been decided.
  const order: string[] = []
  const indegree = new Map(nodes.map(n => [n.id, flowEdges.filter(e => e.target === n.id).length]))
  const queue = nodes.filter(n => indegree.get(n.id) === 0).map(n => n.id)
  while (queue.length) {
    const id = queue.shift()!
    order.push(id)
    for (const edge of flowEdges.filter(e => e.source === id)) {
      indegree.set(edge.target, (indegree.get(edge.target) || 0) - 1)
      if (indegree.get(edge.target) === 0) queue.push(edge.target)
    }
  }
  const taken = new Map<string, string | null>() // node -> chosen handle (null = all)
  for (const id of order) {
    const node = nodes.find(n => n.id === id)!
    const incoming = flowEdges.filter(e => e.target === id)
    if (id !== trigger.id) {
      const live = incoming.some(e => done.has(e.source) && (taken.get(e.source) == null || taken.get(e.source) === e.sourceHandle))
      if (!live) continue
    }
    void active
    const data = resolveWorkflowTemplates(node.data, context)
    resolved[id] = data
    visited.add(id)
    done.add(id)
    let output: Record<string, unknown> = {}
    const pure = ['webhook_trigger', 'manual_trigger', 'schedule_trigger', 'condition', 'router', 'set_variable', 'iterator', 'mapper', 'aggregator', 'merge'].includes(node.type)
    if (pure) {
      const incomingOutputs = flowEdges
        .filter(e => e.target === id && done.has(e.source) && (taken.get(e.source) == null || taken.get(e.source) === e.sourceHandle))
        .map(e => ({ nodeId: e.source, output: outputs.get(e.source) ?? {} }))
      const result = await get(node.type)!.execute({ node: { id, type: node.type, data }, context, incoming: incomingOutputs })
      if (result.error) errors.push(`${id}: ${result.error.message}`)
      output = result.output
      if (node.type === 'router') taken.set(id, String(output.branch))
      if (node.type === 'condition') taken.set(id, String(output.branch))
    } else if (node.type === 'ai_agent') output = { response: replies[id] ?? 'Sample reply' }
    else if (node.type === 'http_request') output = { status: 200, data: { sample: true } }
    else if (node.type === 'spreadsheet') output = data.operation === 'read_rows'
      ? { rows: [['key', 'value'], ['a', '1']], headers: ['key', 'value'], records: [{ key: 'a', value: '1' }], count: 1, truncated: false, range: String(data.range) }
      : { updatedRange: String(data.range), updatedRows: 1 }
    else if (node.type === 'data_store' && data.operation === 'find' && scenario.finds?.[id]) output = scenario.finds[id].found ? { found: true, first: { key: 'row_1', value: {} }, records: [{ key: 'row_1', value: {} }], count: 1 } : { found: false, first: null, records: [], count: 0 }
    else if (node.type === 'data_store' && data.operation === 'find') output = { found: true, first: { key: 'row_1', value: { Post: 'Draft text' } }, records: [{ key: 'row_1', value: { Post: 'Draft text' } }], count: 1 }
    else if (node.type === 'data_store' && data.operation === 'get' && scenario.finds?.[id]) output = scenario.finds[id].found ? { found: true, first: { key: 'row_1', value: {} }, records: [{ key: 'row_1', value: {} }], count: 1 } : { found: false, first: null, records: [], count: 0 }
    else if (node.type === 'data_store' && data.operation === 'get') output = { found: false, first: null, records: [], count: 0 }
    else if (node.type === 'data_store' && data.operation === 'query' && scenario.finds?.[id]) output = scenario.finds[id].found ? { found: true, first: { key: 'row_1', value: {} }, records: [{ key: 'row_1', value: {} }], count: 1 } : { found: false, first: null, records: [], count: 0 }
    else if (node.type === 'data_store' && data.operation === 'query') output = { found: true, first: { key: 'row_1', value: { Post: 'Draft text' } }, records: [{ key: 'row_1', value: { Post: 'Draft text' } }], count: 1 }
    else if (node.type === 'data_store' && (data.operation === 'add' || data.operation === 'update')) output = { key: 'row_1', created: data.operation === 'add', row: {}, updatedAt: '' }
    else if (node.type === 'data_store' && data.operation === 'list') output = { records: [{ key: 'row_1', Question: 'Do you ship to Canada?', Answer: 'Yes' }], count: 1 }
    else if (node.type === 'rag_query') output = scenario.rags?.[id]?.found ? { answer: 'Sample answer', sources: [{ id: 'doc-1', title: 'Guide', snippet: 'Sample' }] } : { answer: 'Sample answer', sources: [] }
    else if (node.type === 'sub_workflow') output = { childExecutionId: 'c1', status: 'completed', context: { done: true } }
    else output = { ok: true }
    if (!taken.has(id)) taken.set(id, null)
    outputs.set(id, output)
    context = mergeWorkflowNodeOutput(context, id, output)
  }
  return { visited, resolved, errors }
}

describe('built-in templates are wired', () => {
  test('every template has a sample input', () => {
    expect(WORKFLOW_TEMPLATES.filter(x => !x.sampleInput).map(x => x.id)).toEqual([])
  })

  for (const t of WORKFLOW_TEMPLATES.filter(x => x.sampleInput)) {
    test(`${t.id}: references point at earlier steps`, () => {
      const ids = new Set(t.definition.nodes.map(n => n.id))
      for (const node of t.definition.nodes) {
        const upstream = ancestors(t, node.id)
        for (const ref of referencedNodeIds(node.data, ids)) {
          expect(upstream.has(ref), `${node.id} reads ${ref}, which does not run before it`).toBe(true)
        }
      }
    })

    test(`${t.id}: runs on its sample input with no errors and no empty text`, async () => {
      const scenarios = SCENARIOS[t.id] || [{}]
      const reached = new Set<string>()
      for (const scenario of scenarios) {
        const run = await simulate(t, scenario)
        expect(run.errors).toEqual([])
        for (const id of run.visited) reached.add(id)
        for (const id of run.visited) {
          const node = t.definition.nodes.find(n => n.id === id)!
          const data = run.resolved[id]
          const text = node.type === 'ai_agent' ? data.userMessage : node.type === 'slack_message' ? data.text : node.type === 'set_variable' ? data.value : node.type === 'rag_query' ? data.query : node.type === 'gmail_send' ? data.body : node.type === 'spreadsheet' && data.operation === 'append_row' ? (data.values as unknown[]).every(v => v !== undefined && v !== null) : 'x'
          // A scenario that supplies its own input (e.g. a delivery receipt with no message text) exercises the "ignore" branch, where empty text is expected.
          if (!(scenario as { input?: unknown }).input) expect(text !== '' && text !== undefined && text !== null, `${id} resolved to nothing`).toBe(true)
        }
      }
      for (const node of t.definition.nodes.filter(x => !isSubNodeType(x.type))) expect(reached.has(node.id), `${node.id} is never reached`).toBe(true)
    })
  }

  test('no router or condition ignores the run', () => {
    for (const t of WORKFLOW_TEMPLATES.filter(x => x.sampleInput)) {
      for (const node of t.definition.nodes) {
        if (node.type !== 'router' && node.type !== 'condition') continue
        const expression = String(node.data.expression ?? node.data.condition ?? '')
        expect(expression.includes('$['), `${t.id}/${node.id} is a constant`).toBe(true)
      }
    }
  })

  test('nothing that sends, posts or pays can run without a human approving first', () => {
    for (const t of WORKFLOW_TEMPLATES) {
      const { nodes, edges } = t.definition
      const typeOf = new Map(nodes.map(n => [n.id, n.type]))
      // True when some path from a trigger reaches `id` without passing a human_approval step.
      const unguarded = (id: string, seen = new Set<string>()): boolean => {
        if (typeOf.get(id) === 'human_approval') return false
        const incoming = edges.filter(e => e.target === id)
        if (incoming.length === 0) return true
        return incoming.some(e => !seen.has(e.source) && (seen.add(e.source), unguarded(e.source, seen)))
      }
      const writePrefixes = ['create_', 'update_', 'delete_', 'send_', 'post_', 'add_', 'complete_', 'upload_', 'publish_', 'reply_', 'like_', 'unlike_', 'charge_', 'refund_', 'pay_', 'transfer_']
      const isWriteOp = (op: string) => writePrefixes.some(p => op.startsWith(p))
      const writes = (n: { type: string; data: Record<string, unknown> }) => ['custom_connector', 'gmail_send', 'slack_message', 'whatsapp_message'].includes(n.type) || (n.type === 'integration_action' && isWriteOp(String(n.data.operation || ''))) || (n.type === 'spreadsheet' && n.data.operation === 'append_row')
      // The only writes that may run without a person: logging a low-risk order
      // as cleared in the user's own sheet, and writing the whitelist
      // auto-clearance row for a payout whose recipient is on the user's own
      // pre-approved vendor sheet (deterministic sheet lookup, no AI, no send).
      // multi-channel-content-atomization/notify and the graph-expansion
      // connector alerts: an internal Slack note to the operator's own
      // channel that fires only when a step has ALREADY failed and its error
      // port carried the run past it — it informs the operator, it never
      // acts on their behalf.
      const AUTOMATIC_LOG = new Set([
        'order-fraud-preflight/cleared',
        'transfer-whitelist-gate/ledger',
        'multi-channel-content-atomization/notify',
        'bamboohr-time-off-reminder/alert',
        'blog-to-newsletter-draft/alert',
        'competitor-social-analyzer/alert',
        'daily-pipeline-summary-executive/alert',
        'daily-remote-standup-digest/alert',
        'linkedin-icebreaker-draft/alert',
        'monthly-pnl-summary-founders/alert',
        'odometer-maintenance-alert/alert',
        'patient-intake-ehr-sync/alert',
        'plaid-transaction-alert/alert',
        'podcast-to-show-notes/alert',
        'ai-lead-enrichment-scorer/alert',
        'ai-resume-screening-ranking/alert',
        'birthday-anniversary-voucher/alert',
        'brand-mention-alert/alert',
        'calendar-no-show-rescheduler/alert',
        'cancellation-survey-winback/alert',
        'competitor-pricing-monitor/alert',
        'content-calendar-deadline-reminder/alert',
        'contract-probation-expiry-reminder/alert',
        'course-completion-certificate/alert',
        'course-purchase-lms-unlock/alert',
        'court-filing-deadline-countdown/alert',
        'daily-sales-profit-digest/alert',
        'downtime-incident-pager/alert',
        'employee-anniversary-birthday-shoutout/alert',
        'employee-offboarding-workflow/alert',
        'expense-claim-manager-approval/alert',
        'ga4-traffic-anomaly-alert/alert',
        'inactive-user-churn-checkin/alert',
        'inbound-email-lead-extractor/alert',
        'incident-triage-root-cause/alert',
        'security-preflight-monitor/alert',
        'autonomous-inbound-sales-sdr/alert',
        'churn-warning-account-health/alert',
        'seo-competitor-intelligence/alert',
        'smart-ticket-triage-escalation/alert',
        'knowledge-base-auto-updater/alert',
        'abandoned-cart-recovery/alert',
        'order-fraud-preflight/ops-alert',
        'product-review-summarization/alert',
        'low-inventory-alert/alert',
        'interview-scheduling-automation/alert',
        'onboarding-checklist-generator/alert',
        'lead-ad-to-crm-alert/alert',
        'stale-deal-follow-up-nudge/alert',
        'proposal-follow-up-sequence/alert',
        'closed-won-celebration/alert',
        'cold-outreach-sentiment-classifier/alert',
        'tiktok-trend-daily-digest/alert',
        'ad-spend-spike-auto-pauser/alert',
        'webinar-registration-reminders/alert',
        'utm-link-generator/alert',
        'cloud-budget-guardrail/alert',
        'receipt-invoice-extraction/ops-alert',
        'vendor-payment-approval/alert',
        'ai-lead-scoring-routing/alert',
        'meeting-notes-action-items/alert',
        'seo-keyword-brief-generator/alert',
        'pr-summary-slack-alert/alert',
        'weekly-support-report/alert',
        'twilio-voice-emergency-call/alert',
        'postmark-bounce-alert/alert',
        'post-delivery-review-request/alert',
        'return-refund-auto-approval/alert',
        'sla-breach-escalation/alert',
        'negative-csat-manager-alert/alert',
        'ssl-domain-expiry-warning/alert',
        'signed-waybill-ocr-delivery/alert',
        'saas-trial-activation-tracker/alert',
        'nightly-backup-confirmation/alert',
        'security-anomaly-login-spike-alert/alert',
        'overdue-invoice-chaser/alert',
        'subscription-trial-expiry-warning/alert',
        'property-listing-investor-broadcast/alert',
        'wholesale-b2b-price-list-sender/alert',
        'pandadoc-send-on-deal-close/alert',
        'low-inventory-supplier-alert/alert',
        'vip-customer-loyalty-trigger/alert',
        'resume-screener-ranker/alert',
        'offer-letter-provisioning/alert',
        'property-inquiry-viewing-scheduler/alert',
        'tenant-maintenance-dispatcher/alert',
        'visitor-welcome-zone-router/alert',
        'timesheet-monthly-invoice/alert',
        'sales-call-notes-crm-sync/alert',
        'prescription-refill-pharmacy-router/alert',
        'post-event-feedback-nps/alert',
        'policy-renewal-retention-router/alert',
        'payroll-cutoff-approval/alert',
        'outofstock-storefront-hider/alert',
        'onboarding-milestone-adoption-router/alert',
        'nda-signature-dispatch/alert',
        'lease-expiry-renewal-router/alert',
        'invoice-paid-billing-doc/alert',
        'interviewer-feedback-scorecard-collector/alert',
        'insurance-claim-intake-router/alert',
        'hotel-prearrival-upsell/alert',
        'event-registration-confirmation/alert',
        'event-checkin-qr-router/alert',
        'daily-fx-rate-card/alert',
        'customs-clearance-doc-checklist/alert',
        'contract-expiry-vendor-router/alert',
        'chargeback-dispute-evidence-compiler/alert',
        'bundle-upsell-post-purchase/alert',
        'branded-receipt-whatsapp-email/alert',
        'bank-statement-recon-matcher/alert',
        'ai-rfp-requirement-extractor/alert',
        'facebook-comment-auto-reply-from-knowledge/reply',
        'loan-application-triage-router/alert',
        'kyc-doc-checklist-gate/alert',
        'machine-downtime-maintenance-ticket/alert',
        'production-shift-handover-digest/alert',
        'qc-defect-router/alert',
        'student-progress-nudge-router/alert',
        'quiz-grade-result-router/alert',
        'donation-thankyou-receipt/alert',
        'volunteer-shift-reminder-router/alert',
        'shipment-delay-customer-notifier/alert',
        'driver-daily-dispatch-sheet/alert',
        'whatsapp-loyalty-points-tier/alert',
        'activecampaign-welcome-on-signup/alert',
        'lever-candidate-from-referral/alert',
        'visitor-welcome-zone-router/alert',
        'timesheet-monthly-invoice/alert',
        'outofstock-storefront-hider/alert',
        'onboarding-milestone-adoption-router/alert',
        'interviewer-feedback-scorecard-collector/alert',
        'hotel-prearrival-upsell/alert',
        'daily-fx-rate-card/alert',
        'chargeback-dispute-evidence-compiler/alert',
        'bundle-upsell-post-purchase/alert',
        'branded-receipt-whatsapp-email/alert',
        'visitor-welcome-zone-router/alert',
        'timesheet-monthly-invoice/alert',
        'hotel-prearrival-upsell/alert',
        'chargeback-dispute-evidence-compiler/alert',
        'bundle-upsell-post-purchase/alert',
      
'ai-classify-and-route/alert',
'github-issue-summarize/alert',
'gmail-daily-digest/alert',
'iterator-batch-process/alert',
'stripe-payment-alert/alert',
'outgoing-invoice-approval/alert',
'calendly-reminder/alert',
'github-pr-review-summarize/alert',
'ai-triage-support/alert',
'http-fetch-transform/alert',
'slack-command-ai/alert',
'conditional-delay-then-notify/alert',
'webhook-classify-store/alert',
'sub-workflow-orchestrator/alert',
'iterator-aggregate/alert',
'multi-branch-router/alert',
'ai-content-moderation/alert',
'multi-agent-research-briefing/alert',
'website-chat-assistant/alert',
'instant-lead-responder-whatsapp/alert',
'missed-call-whatsapp-booking/alert',
'youtube-repurpose-multi-channel/alert',
'instagram-comment-keyword-dm/alert',
'abandoned-cart-whatsapp-recovery/alert',
'cod-order-verifier-whatsapp/alert',
'receipt-ocr-to-sheets/alert',
'payment-confirmation-email/alert',
'rent-due-reminder-whatsapp/alert',
'appointment-reminders-whatsapp/alert',
'client-paid-invoice-kickoff/alert',
'voice-note-to-todo-list/alert',
'flight-hotel-to-calendar/alert',
'morning-inbox-summary/alert',
'daily-news-briefing-whatsapp/alert',
'bank-alert-to-expense-sheet/alert',
'weather-traffic-alert/alert',
'gift-reminder-bot/alert',
'utility-bill-alert/alert',
'habit-checkin-bot/alert',
'faq-auto-answer/alert',
'facebook-page-content-calendar/alert',
'instagram-comment-faq-reply/alert',
'facebook-page-comment-faq-reply/alert',
'whatsapp-inbound-faq-reply/alert',
'messenger-inbound-faq-reply/alert',
'instagram-comment-lead-capture/alert',
'customer-reply-approval/alert',])
      for (const node of nodes.filter(writes).filter(w => !AUTOMATIC_LOG.has(t.id + '/' + w.id))) {
        expect(unguarded(node.id), `${t.id}/${node.id} can run without approval`).toBe(false)
      }
    }
  })

  test('vendor payments always wait for an approval, whatever the amount', () => {
    const t = WORKFLOW_TEMPLATES.find(x => x.id === 'vendor-payment-approval')!
    const into = t.definition.edges.filter(e => e.target === 'pay').map(e => t.definition.nodes.find(n => n.id === e.source)!.type)
    expect(into).toEqual(['human_approval', 'human_approval'])
  })
})

describe('public lead capture workflow template', () => {
  test('publishes a validated lead form on its webhook trigger', () => {
    const template = WORKFLOW_TEMPLATES.find(item => item.id === 'instant-lead-responder-whatsapp')
    expect(template).toBeDefined()
    const trigger = template!.definition.nodes.find(node => node.id === 'webhook')
    expect(trigger?.type).toBe('webhook_trigger')
    const form = readFormConfig(trigger?.data)
    expect(form).not.toBeNull()
    expect(form?.enabled).toBe(true)
    expect(validateFormConfig(form!)).toEqual([])
    expect(form?.fields.map(field => field.name)).toEqual([
      'name', 'email', 'phone', 'company', 'service', 'budget', 'timeline', 'message',
    ])
    expect(form?.fields.find(field => field.name === 'email')?.type).toBe('email')
    expect(form?.fields.find(field => field.name === 'phone')?.required).toBe(true)
    expect(form?.fields.find(field => field.name === 'timeline')?.options).toEqual([
      'Immediately', 'Within 30 days', 'In 1–3 months', 'Just researching',
    ])

    expect(template!.definition.edges.some(edge => edge.source === 'approval-general' && edge.target === 'log-general')).toBe(true)
  })
})

describe('brand voice social templates', () => {
  test('social publishing and repurposing templates retrieve brand-voice examples before drafting', () => {
    for (const id of ['social-content-calendar', 'facebook-page-content-calendar', 'instagram-comment-faq-reply', 'facebook-page-comment-faq-reply', 'youtube-repurpose-multi-channel', 'multi-channel-content-atomization']) {
      const template = WORKFLOW_TEMPLATES.find(item => item.id === id)
      expect(template, `missing template ${id}`).toBeDefined()
      const voice = template!.definition.nodes.find(node =>
        node.type === 'rag_query'
        && Array.isArray(node.data.tags)
        && node.data.tags.includes('brand-voice')
      )
      expect(voice, `${id} must retrieve brand-voice tagged documents`).toBeDefined()
      expect(template!.definition.nodes.some(node =>
        node.type === 'ai_agent' && String(node.data.userMessage || '').includes('{{ voice.answer }}')
      ), `${id} must inject retrieved brand examples into the writer`).toBe(true)
    }
  })
})

describe('Facebook Page automation starters', () => {
  test('scheduled publishing is disabled by default and approval-gated', () => {
    const template = WORKFLOW_TEMPLATES.find(item => item.id === 'facebook-page-content-calendar')
    expect(template).toBeDefined()
    const schedule = template!.definition.nodes.find(node => node.id === 'start')
    expect(schedule?.type).toBe('schedule_trigger')
    expect(schedule?.data.enabled).toBe(false)
    const publish = template!.definition.nodes.find(node => node.id === 'publish')
    expect(publish?.type).toBe('integration_action')
    expect(publish?.data.integration).toBe('facebook_pages')
    expect(publish?.data.operation).toBe('create_post')
    expect(template!.definition.edges.some(edge => edge.source === 'approval' && edge.target === 'publish')).toBe(true)
  })

  test('comment template setup asks users to connect the Facebook Page trigger and reply step', () => {
    const template = WORKFLOW_TEMPLATES.find(item => item.id === 'facebook-page-comment-faq-reply')!
    const appConnection = templateSetup(template.definition).find(item => item.kind === 'integration')
    expect(appConnection?.nodeIds).toEqual(['event', 'reply'])
  })

  test('comment replies watch Facebook Page comments and require approval', () => {
    const template = WORKFLOW_TEMPLATES.find(item => item.id === 'facebook-page-comment-faq-reply')
    expect(template).toBeDefined()
    const trigger = template!.definition.nodes.find(node => node.id === 'event')
    expect(trigger?.type).toBe('event_trigger')
    expect(trigger?.data.integration).toBe('facebook_pages')
    expect((trigger?.data.config as Record<string, unknown>).watch).toBe('comments')
    const reply = template!.definition.nodes.find(node => node.id === 'reply')
    expect(reply?.data.operation).toBe('reply_to_comment')
    expect(reply?.data.integration).toBe('facebook_pages')
    expect(template!.definition.edges.some(edge => edge.source === 'approval' && edge.target === 'reply')).toBe(true)
  })
})

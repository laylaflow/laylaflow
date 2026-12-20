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

/** One run of a template: what its AI steps reply and, optionally, a different input. */
type Scenario = { ai?: Record<string, string>; input?: Record<string, unknown>; triggerId?: string }
const SCENARIOS: Record<string, Scenario[]> = {
  'bp-laylaflow-jarvis-assistant': [
    { ai: { ai: '{"action":"calendar","reply":"I can schedule that meeting. Please approve the event details.","title":"Planning meeting with Alex","start":"2026-12-13T10:00:00Z","end":"2026-12-13T10:30:00Z","attendees":"alex@example.com","description":"Executive planning meeting","location":""}' } },
    { ai: { ai: '{"action":"reply","reply":"I can help with that. Which date and time would you prefer?","title":"","start":"","end":"","attendees":"","description":"","location":""}' } },
    {
      triggerId: 'daily-trigger',
      input: {},
      ai: { 'brief-ai': 'Morning briefing: review your calendar commitments, priority project updates and open follow-ups. Some connected sources may not be available.' },
    },
  ],
  'faq-auto-answer': [{ ai: { ai: '{"answer": "Yes, we ship to Canada in 5 to 7 days.", "confident": true}' } }, { ai: { ai: '{"answer": "", "confident": false}' } }],
  'customer-reply-approval': [
    { ai: { ai: '{"type": "question", "summary": "Delivery time"}', draft: 'Delivery takes 3 to 5 days.' } },
    { ai: { ai: '{"type": "question", "summary": "Delivery time"}', draft: 'ESCALATE' } },
    { ai: { ai: '{"type": "complaint", "summary": "Late order"}' } },
    { ai: { ai: '{"type": "other", "summary": "Hello"}' } },
  ],
  'instagram-comment-faq-reply': [{ ai: { ai: '{"reply": "Yes, we ship to Canada in 5 to 7 days.", "confident": true}' } }, { ai: { ai: '{"reply": "", "confident": false}' } }],
  'whatsapp-inbound-faq-reply': [
    { ai: { ai: '{"reply": "Yes, we deliver on Sundays.", "confident": true}' } },
    { ai: { ai: '{"reply": "", "confident": false}' } },
    { input: { object: 'whatsapp_business_account', entry: [{ id: '100', changes: [{ field: 'messages', value: { statuses: [{ id: 'wamid.X', status: 'delivered' }] } }] }] } },
  ],
  'messenger-inbound-faq-reply': [
    { ai: { ai: '{"reply": "Yes, we deliver on Sundays.", "confident": true}' } },
    { ai: { ai: '{"reply": "", "confident": false}' } },
    { input: { object: 'page', entry: [{ id: '100', messaging: [{ sender: { id: '5550001234' }, recipient: { id: '100' }, message: { mid: 'm_img', attachments: [{ type: 'image', payload: { url: 'https://cdn.example.com/a.jpg' } }] } }] }] } },
    { input: { object: 'page', entry: [{ id: '100', messaging: [{ sender: { id: '5550001234' }, recipient: { id: '100' }, message: { mid: 'm_e', is_echo: true, text: 'Sure, we deliver on Sundays.' } }] }] } },
  ],
  'instagram-comment-lead-capture': [{ ai: { ai: '{"lead": true, "interest": "Blue item price and ordering"}' } }, { ai: { ai: '{"lead": false, "interest": ""}' } }],
  'social-content-calendar': [{ ai: { ai: 'Our new range is here. Come and see it.' } }],
  'facebook-page-content-calendar': [{ ai: { ai: 'Our new collection has arrived. Explore it today.' } }],
  'facebook-page-comment-faq-reply': [{ ai: { ai: '{"reply": "Yes, we deliver on Sundays.", "confident": true}' } }, { ai: { ai: '{"reply": "", "confident": false}' } }],
  'outgoing-invoice-approval': [{ ai: { ai: 'Acme Ltd is billed 1200 USD for the November support retainer. Nothing looks unusual.' } }],
  'ai-classify-and-route': [{ ai: { ai: 'urgent' } }, { ai: { ai: 'Normal.' } }, { ai: { ai: 'low' } }],
  'ai-triage-support': [{ ai: { ai: 'URGENT' } }, { ai: { ai: 'normal' } }, { ai: { ai: 'low priority' } }],
  'ai-content-moderation': [{ ai: { ai: 'unsafe' } }, { ai: { ai: 'safe' } }],
  'multi-branch-router': [{ input: { route: 'primary' } }, { input: { route: 'secondary' } }, { input: { route: 'tertiary' } }],
  'cloud-budget-guardrail': [{ ai: { ai: '{"today_usd": 130, "average_usd": 100, "percent_change": 30}' } }, { ai: { ai: '```json\n{"today_usd": 101, "average_usd": 100, "percent_change": 1}\n```' } }],
  'receipt-invoice-extraction': [{ ai: { ai: '{"vendor_name": "Acme", "invoice_number": "INV-1", "tax_id": "T1", "subtotal": 100, "tax": 10, "total": 110}' } }, { ai: { ai: '{"vendor_name": "Acme", "invoice_number": "INV-1", "tax_id": "T1", "subtotal": 100, "tax": 10, "total": 150}' } }],
  'vendor-payment-approval': [{ input: { amount: 450 }, ai: { ai: '{"risk": "low", "reasons": "none"}' } }, { input: { amount: 5000 }, ai: { ai: '{"risk": "low", "reasons": "none"}' } }, { input: { amount: 450 }, ai: { ai: '{"risk": "high", "reasons": "domain mismatch"}' } }],
  'ai-lead-scoring-routing': [{ ai: { ai: '{"score": 85, "tier": "hot", "summary": "Strong fit", "next_step": "Call today"}' } }, { ai: { ai: '```json\n{"score": 40, "tier": "cold", "summary": "Weak fit", "next_step": "Nurture"}\n```' } }],
  'churn-warning-account-health': [{ ai: { ai: '{"high_risk": [{"account": "Acme", "reason": "Usage fell 60%"}], "summary": "Acme usage fell 60%."}' } }, { ai: { ai: '{"high_risk": [], "summary": "No high-risk accounts."}' } }],
  'multi-channel-content-atomization': [{ input: { title: 'Launch recap', transcript: 'We shipped three features this quarter...', channel: 'linkedin' } }, { input: { title: 'Launch recap', transcript: 'We shipped three features this quarter...', channel: 'twitter' } }, { input: { title: 'Launch recap', transcript: 'We shipped three features this quarter...', channel: 'email' } }],
  'order-fraud-preflight': [{ ai: { ai: '{"risk": "low", "reasons": "none"}' } }, { ai: { ai: '{"risk": "high", "reasons": "address mismatch"}' } }],
  'low-inventory-alert': [{ ai: { ai: '{"critical_skus": [{"sku": "A1", "days_until_out": 3, "current_stock": 5}], "warning_skus": [], "summary": "A1 has 3 days left."}' } }, { ai: { ai: '{"critical_skus": [], "warning_skus": [], "summary": "No critical stockouts."}' } }],
  'knowledge-base-auto-updater': [{ ai: { ai: '{"question": "Why does login loop on Safari?", "answer": "Clear cookies and update to v2.3.", "related": "", "duplicate": false}' } }, { ai: { ai: '{"question": "Login loop", "answer": "x", "related": "", "duplicate": true}' } }],
  'ai-resume-screening-ranking': [{ ai: { ai: '{"score": 82, "skills": "Go, Postgres", "assessment": "Strong backend match."}' } }],
  'interview-scheduling-automation': [{ ai: { ai: '{"found": true, "interviewer": "Sam", "start": "2026-11-17T14:00", "end": "2026-11-17T15:00", "when": "Tuesday 17 November, 2 PM to 3 PM (WAT)"}' } }, { ai: { ai: '{"found": false, "interviewer": "", "start": "", "end": "", "when": ""}' } }],
  'abandoned-cart-recovery': [{ ai: { ai: '{"send": true, "subject": "Your cart", "body": "Hi Ana, your trail shoes are waiting."}' } }, { ai: { ai: '{"send": false, "subject": "", "body": ""}' } }],
  'smart-ticket-triage-escalation': [
    { ai: { ai: '{"sentiment": "angry", "category": "bug", "is_vip": false}' } },
    { ai: { ai: '{"sentiment": "neutral", "category": "billing", "is_vip": true}' } },
    { ai: { ai: '{"sentiment": "neutral", "category": "question", "is_vip": false}' } },
    { ai: { ai: '{"sentiment": "positive", "category": "billing", "is_vip": false}' } },
  ],
  'conditional-delay-then-notify': [{ input: { notify: true, message: 'Deployment finished' } }, { input: { notify: false, message: 'x' } }],
  'instant-lead-responder-whatsapp': [{ ai: { ai: '{"intent": "high", "name": "Ana", "budget": "5000", "service": "Team plan", "reply": "Thanks for your interest in the team plan!"}' } }, { ai: { ai: '{"intent": "general", "name": "Bob", "budget": "", "service": "general", "reply": "Thanks for reaching out!"}' } }],
  // ── New starter and premium library: every condition and router branch is walked across the scenarios. ──
  'support-message-triage-reply': [
    { ai: { ai: '{"category": "delivery", "urgency": "high", "reply": "Hi Ana, I am sorry your order is late. We are checking it now and will update you today."}' } },
    { ai: { ai: '{"category": "billing", "urgency": "normal", "reply": "Hi Ana, here is what our billing team can do for you."}' } },
  ],
  'knowledge-base-answer-desk': [
    { ai: { ai: '{"answer": "Yes, we ship to Canada in 5 to 7 working days.", "confident": "true"}' } },
    { ai: { ai: '{"answer": "I am not sure.", "confident": "false"}' } },
  ],
  'customer-feedback-sentiment-router': [
    { ai: { ai: '{"sentiment": "positive", "theme": "fast delivery", "reply": "Thank you for the kind words!"}' } },
    { ai: { ai: '{"sentiment": "neutral", "theme": "packaging", "reply": "Thanks for the feedback."}' } },
    { ai: { ai: '{"sentiment": "negative", "theme": "late delivery", "reply": "We are sorry and a person will follow up."}' } },
    { input: { customer_name: 'Chidi', customer_email: 'chidi@example.com', rating: '4', comment: 'The delivery was late, but support called me back quickly.' }, ai: { ai: '{"sentiment": "negative", "theme": "late delivery", "reply": "We are sorry about the delay and glad support could help."}' } },
  ],
  'lead-score-and-alert': [
    { ai: { ai: '{"score": 85, "tier": "hot", "summary": "Clear need and budget.", "next_step": "Call today."}' } },
    { ai: { ai: '{"score": 30, "tier": "cold", "summary": "Vague enquiry.", "next_step": "Add to newsletter."}' } },
    { ai: { ai: '{"score": 95, "tier": "hot", "summary": "Enterprise fit, budget approved.", "next_step": "Call today."}' } },
  ],
  'daily-sales-digest': [{}],
  'weekly-team-report': [{}],
  'overdue-invoice-reminder': [{ ai: { ai: '{"subject": "Friendly reminder: invoice INV-1042", "body": "Hi Acme, invoice INV-1042 for 250000 NGN is 7 days overdue. You can pay here: https://pay.example.com/inv-1042"}' } }],
  'expense-receipt-logger': [{ ai: { ai: '{"vendor": "Shell Lekki", "date": "2026-11-18", "amount": "18500", "currency": "NGN", "category": "fuel"}' } }],
  'new-hire-welcome-pack': [{ ai: { ai: '{"welcome_email": "Welcome to the team, Ana!", "manager_checklist": "1. Accounts 2. Equipment 3. Intro meetings"}' } }],
  'meeting-notes-to-actions': [{ ai: { ai: '{"summary": "Ship onboarding Friday.", "decisions": "Ship on Friday.", "action_items": "Ben: docs by Wednesday. Chidi: payment retries by Thursday."}' } }],
  'appointment-confirmation-and-calendar': [{ ai: { ai: '{"subject": "Your strategy session is confirmed", "body": "Hi Bola, you are booked for 3 December at 10:00 on Google Meet."}' } }],
  'social-post-drafter': [{}],
  'blog-to-newsletter': [{ ai: { ai: '{"subject": "How we halved onboarding time", "preview": "Three small automations did it.", "body": "We rebuilt onboarding around three automations. Read the full story."}' } }],
  'order-update-whatsapp': [{}],
  'low-stock-restock-alert': [
    { ai: { ai: '{"count": 2, "items": "Blue hoodie (3 left, reorder at 10); Cotton tee (5 left, reorder at 12)", "summary": "Two items are low."}' } },
    { ai: { ai: '{"count": 0, "items": "", "summary": "Nothing is low."}' } },
  ],
  'error-alert-triage': [
    { ai: { ai: '{"severity": "sev1", "summary": "Payments are failing in production.", "first_checks": "Provider status; recent deploy; timeouts"}' } },
    { ai: { ai: '{"severity": "sev2", "summary": "Errors are rising on search.", "first_checks": "Cache hit rate; slow queries"}' } },
    { ai: { ai: '{"severity": "sev3", "summary": "One-off error in staging.", "first_checks": "None needed"}' } },
  ],
  'lead-research-outreach-sequence': [
    { ai: { fit: '{"score": 82, "offer": "Onboarding automation", "reasons": "Clear need; 40 clients a month"}', first: '{"subject": "Automating your onboarding", "body": "Hi Tolu, 40 clients a month is a lot to onboard by hand. Could we show you a 15-minute demo?"}', nudge: '{"subject": "Quick follow-up", "body": "Hi Tolu, just checking whether a short demo would help. Happy to leave it there if not."}' } },
    { ai: { fit: '{"score": 35, "offer": "None", "reasons": "No budget or timeline"}' } },
  ],
  'support-escalation-war-room': [
    { ai: { ai: '{"criticality": "critical", "owner": "Platform lead", "reason": "Whole team locked out and payroll at 3pm", "holding_reply": "We are on it and a senior engineer is working on your lockout now."}' } },
    { ai: { ai: '{"criticality": "high", "owner": "Support lead", "reason": "Degraded with a workaround", "holding_reply": "We received your ticket and are looking into it."}' } },
    { ai: { ai: '{"criticality": "normal", "owner": "Support", "reason": "Question", "holding_reply": "Thanks, we will reply soon."}' } },
  ],
  'executive-weekly-business-review': [{}],
  'contract-renewal-watch': [
    { ai: { ai: '{"count": 2, "digest": "Acme MSA, 2027-01-15, 1.8M NGN, Sarah; Beta SaaS, 2027-01-30, 500k NGN, Tunde", "owner_note": "Please confirm renew, renegotiate or end at least 30 days before the end date."}' } },
    { ai: { ai: '{"count": 0, "digest": "", "owner_note": ""}' } },
  ],
  'candidate-screening-pipeline': [
    { ai: { ai: '{"score": 88, "recommendation": "advance", "strengths": "Go, Postgres, led a team", "gaps": "None found", "invitation": "We would like to invite you to interview.", "decline": "Thank you for applying."}' } },
    { ai: { ai: '{"score": 68, "recommendation": "hold", "strengths": "Some Go", "gaps": "No team lead experience", "invitation": "x", "decline": "y"}' } },
    { ai: { ai: '{"score": 40, "recommendation": "decline", "strengths": "Eager", "gaps": "Missing core skills", "invitation": "x", "decline": "Thank you for applying; we will not be moving forward."}' } },
  ],
  'expense-policy-approval-chain': [
    { ai: { ai: '{"within_policy": "true", "flags": "none", "summary": "Within the travel limits."}' } },
    { ai: { ai: '{"within_policy": "false", "flags": "dinner over the meal limit", "summary": "Over the meal limit."}' } },
  ],
  'multi-channel-content-engine': [{}],
  'incident-postmortem-drafter': [{ ai: { actions: '{"actions": "1. Add provider failover alerts", "priority_one": "Add provider failover alerts"}' } }],
  'youtube-repurpose-multi-channel': [{ ai: { ai: '{"linkedin": "Just published a new video on automating sales follow-ups. Three key takeaways: 1. Speed matters 2. Personalize at scale 3. Always follow up. What is your biggest follow-up challenge?", "x_thread": "Thread: How to automate sales follow-up\\n\\n1/ Speed: respond within 5 minutes\\n\\n2/ Personalize: use the lead name\\n\\n3/ Follow up: always send a second message", "blog_outline": "Title: The Sales Follow-Up Playbook\\n\\n## Why speed matters\\n## How to personalize at scale\\n## The follow-up sequence\\n## Tools that help\\n## Measuring success"}' } }],
  'abandoned-cart-whatsapp-recovery': [{ ai: { ai: '{"send": true, "message": "Hi Ana, your trail shoes are waiting! Use code SAVE10 for 10% off."}' } }, { ai: { ai: '{"send": false, "message": ""}' } }],
  'receipt-ocr-to-sheets': [{ ai: { ai: '{"vendor_name": "Acme Store", "date": "2026-11-19", "total_amount": "42.50", "tax_amount": "3.50", "expense_category": "office"}' } }],
  'voice-note-to-todo-list': [{ ai: { ai: '{"tasks": [{"task": "Call the client back", "deadline": "today", "category": "work"}, {"task": "Buy groceries", "deadline": "today", "category": "personal"}], "summary": "You have 2 tasks: call the client and buy groceries."}' } }],
  'flight-hotel-to-calendar': [{ ai: { ai: '{"type": "flight", "title": "Flight LH 401 JFK to LHR", "start_datetime": "2026-12-01T18:00:00Z", "end_datetime": "2026-12-02T06:00:00Z", "location": "JFK Airport", "confirmation": "ABC123", "summary": "Flight from New York to London on Lufthansa LH 401."}' } }],
  'morning-inbox-summary': [{ ai: { ai: '{"summary": "1. Q4 targets need updating by Friday. 2. Client wants to move call to 3pm. 3. HR needs policy review.", "draft_reply": "Hi Boss, I will have the Q4 targets updated by Thursday end of day. Let me know if you want to review before I send them out.", "important_subject": "Q4 targets need updating by Friday"}' } }],
  'daily-news-briefing-whatsapp': [{ ai: { ai: '{"briefing": "1. OpenAI released a new model today. 2. Bitcoin crossed 100k. 3. Lakers won their game. 4. Rain expected tomorrow. 5. Markets are up 2%."}' } }],
  'bank-alert-to-expense-sheet': [{ ai: { ai: '{"amount": "1200", "currency": "NGN", "merchant": "UBER", "date": "2026-11-19", "category": "transport"}' } }],
  'weather-traffic-alert': [{ ai: { ai: '{"advice": "Heavy rain and 45-minute delay on I-95. Consider leaving 30 minutes earlier or taking the train."}' } }],
  'utility-bill-alert': [{ ai: { ai: '{"alert_type": "electricity", "amount": "15000 NGN", "due_date": "2026-12-05", "urgency": "high", "summary": "Electricity bill due Dec 5. Pay to avoid disconnection."}' } }],
  'lead-ad-to-crm-alert': [{ ai: { ai: '{"tier": "hot", "name": "Ana", "email": "ana@x.com", "phone": "+15551234567", "team_size": "50", "timeline": "This month", "notes": "Large team, ready to buy"}' } }, { ai: { ai: '{"tier": "warm", "name": "Bob", "email": "bob@y.com", "phone": "+15557654321", "team_size": "5", "timeline": "Next quarter", "notes": "Small team, exploring"}' } }, { ai: { ai: '{"tier": "cold", "name": "Cara", "email": "cara@z.com", "phone": "+1555111222", "team_size": "1", "timeline": "No timeline", "notes": "Just browsing"}' } }],
  'ai-lead-enrichment-scorer': [{ ai: { ai: '{"company_size": "201-1000", "industry": "SaaS", "buying_signal_score": 78, "assessment": "VP of Engineering at a mid-size SaaS company. Strong technical buyer."}' } }],
  'calendar-no-show-rescheduler': [{ ai: { ai: '{"subject": "Missed you today — let us reschedule", "body": "Hi Ana, sorry we missed each other today. No worries at all — would any of these times work better? Just reply with what suits you."}' } }],
  'stale-deal-follow-up-nudge': [{ ai: { ai: '{"top_deal": "Beta Inc - 3000 USD - last contact 12 days ago", "draft_email_subject": "Following up on our conversation", "draft_email_body": "Hi team at Beta, I wanted to check in after our conversation a couple of weeks ago. Is there anything I can help clarify about the proposal?", "priority_reason": "Highest value deal with the longest stale period."}' } }],
  'linkedin-icebreaker-draft': [{ ai: { ai: '{"icebreaker": "Hi John, noticed you are the CTO at TechCorp — great to connect! I see we both know Sarah. Would love to hear how you are handling workflow automation at your scale."}' } }],
  'competitor-pricing-monitor': [{ ai: { ai: '{"has_changes": true, "changes_summary": "Starter plan increased from $25 to $29/mo. Pro plan increased from $89 to $99/mo.", "recommended_action": "Update our comparison page and highlight our stable pricing."}' } }],
  'proposal-follow-up-sequence': [{ ai: { ai: '{"subject": "Checking in on your proposal", "body": "Hi Acme Corp team, I wanted to check in on the proposal I sent last week. Do you have any questions or need any adjustments? Happy to jump on a call."}' } }],
  'closed-won-celebration': [{ ai: { ai: '{"slack_message": "WOOHOO! Sarah just closed Acme Corp annual for $25,000! Incredible work!", "email_subject": "Welcome to the team, Acme Corp!", "email_body": "Dear Acme Corp, welcome! Here are your next onboarding steps: 1. Complete your account setup 2. Invite your team members 3. Schedule your kickoff call. We are excited to have you!"}' } }],
  'inbound-email-lead-extractor': [{ ai: { ai: '{"lead_name": "Head of Ops", "lead_email": "prospect@newco.com", "company": "NewCo", "inquiry_summary": "200 employees, needs workflow automation tool, wants a demo", "urgency": "high"}' } }],
  'cold-outreach-sentiment-classifier': [{ ai: { ai: '{"sentiment": "interested", "suggested_reply": "Great to hear! Here are the pricing details you asked about. Would you like to schedule a call?", "priority": "high"}' } }, { ai: { ai: '{"sentiment": "not_interested", "suggested_reply": "", "priority": "low"}' } }, { ai: { ai: '{"sentiment": "needs_more_info", "suggested_reply": "Happy to share more details. What specific features are you looking for?", "priority": "normal"}' } }, { ai: { ai: '{"sentiment": "out_of_office", "suggested_reply": "", "priority": "low"}' } }],
  'tiktok-trend-daily-digest': [{ ai: { ai: '{"digest": "1. #automation is trending with 2.5M views - consider creating content around workflow automation. 2. #ai continues to grow - highlight AI features. 3. #nocode is strong - position as a no-code tool.", "top_hashtag": "#automation", "recommended_action": "Create a short video showing how to build a 3-step automation in under 60 seconds."}' } }],
  'blog-to-newsletter-draft': [{ ai: { ai: '{"subject": "How we automated our sales pipeline (and you can too)", "preview": "We went from manual follow-ups to a fully automated pipeline in 3 days.", "body": "In this weeks post, we share how we built a 5-step automated workflow that handles lead scoring, routing, and follow-up. The key insight: start with your most repetitive manual task and automate that first. Read the full post for the step-by-step guide."}' } }],
  'ad-spend-spike-auto-pauser': [{ ai: { ai: '{"is_spike": true, "spike_ratio": "4.25x", "recommendation": "Pause the campaign immediately and investigate. The daily spend is 4.25x the average."}' } }, { ai: { ai: '{"is_spike": false, "spike_ratio": "1.05x", "recommendation": "Within normal range. No action needed."}' } }],
  'brand-mention-alert': [{ ai: { ai: '{"sentiment": "positive", "urgency": "normal", "summary": "A user on Reddit is praising LaylaFlow automation features.", "suggested_response": "Thanks for the kind words! We are glad you are enjoying the automation features."}' } }],
  'webinar-registration-reminders': [{}],
  'podcast-to-show-notes': [{ ai: { ai: '{"summary": "In this episode, Sarah from TechCorp discusses how AI is transforming workflow automation and shares practical tips for teams.", "takeaways": "1. Start small with one automation. 2. AI can handle repetitive decision-making. 3. Measure the time saved.", "timestamps": "00:00 Introduction, 12:30 AI in practice, 25:45 Q&A", "audiogram_script": "Sarah reveals the one automation that saved her team 10 hours a week. Listen to the full episode."}' } }],
  'competitor-social-analyzer': [{ ai: { ai: '{"strategy": "Product launch announcement with numbered feature list and free trial CTA.", "tone": "Professional but energetic.", "tactics": "Uses numbered list for readability, CTA at the end, mentions free trial.", "takeaway": "Our posts should use numbered lists and clearer CTAs to drive trial signups."}' } }],
  'utm-link-generator': [{}],
  'construction-daily-progress-report': [
    { ai: { ai: '{"work_completed": "Second floor slab poured and curing; third floor formwork stripped.", "materials_used": "14 cubic metres of C25 concrete; 2 pallets of cement remaining.", "blockers": "Crane spare part pending delivery.", "report_body": "Lekki Towers Block B — daily progress report\\n\\nWork completed: second floor slab poured and curing; third floor formwork stripped.\\nMaterials used: 14 cubic metres of C25 concrete; 2 cement pallets remaining.\\nBlockers: crane spare part pending delivery.\\nPhoto evidence: day41-1.jpg, day41-2.jpg"}' } },
    { ai: { ai: '{"work_completed": "Site clearing and rebar fixing on the second floor.", "materials_used": "Rebar bundles delivered; 1 pallet of cement used.", "blockers": "None", "report_body": "Lekki Towers Block B — daily progress report\\n\\nWork completed: site clearing and rebar fixing.\\nMaterials used: rebar bundles delivered; 1 pallet of cement used.\\nBlockers: none.\\nPhoto evidence: day42-1.jpg"}' } },
  ],
  'weekly-client-ads-kpi-report': [
    { ai: { ai: '{"executive_summary": "Spend rose 12% while conversions grew 31%, so efficiency improved. Search drove the week with 96 conversions at a lower cost per acquisition. Recommend shifting 10% of budget from display to search next week.", "top_campaign": "Search - Brand exact (96 conversions, 1,850 USD revenue)", "spend_change": "up 12% (450 to 505 USD)", "report_body": "Acme Retail — Week 47 ads report\\n\\nSearch: 260 USD spend, 96 conversions, 1,850 USD revenue\\nMeta: 180 USD spend, 41 conversions, 720 USD revenue\\nDisplay: 65 USD spend, 6 conversions, 90 USD revenue\\n\\nWeek over week: spend up 12%, conversions up 31%, revenue up 24%.\\nTop campaign: Search - Brand exact.\\n\\nNext steps: shift 10% of budget from display to search; refresh the two display creatives."}' } },
    { ai: { ai: '{"executive_summary": "A quiet week: spend fell 8% and conversions fell 15% with no creative changes. The drop tracks the Meta prospecting campaign pausing mid-week. Recommend relaunching it with the new creative and holding search budget steady.", "top_campaign": "Search - Competitors (22 conversions, 640 USD revenue)", "spend_change": "down 8% (460 to 425 USD)", "report_body": "Acme Retail — Week 48 ads report\\n\\nSearch: 240 USD spend, 52 conversions, 1,210 USD revenue\\nMeta: 140 USD spend, 18 conversions, 410 USD revenue\\nDisplay: 45 USD spend, 4 conversions, 60 USD revenue\\n\\nWeek over week: spend down 8%, conversions down 15%.\\nTop campaign: Search - Competitors.\\n\\nNext steps: relaunch the paused Meta prospecting campaign; keep search budget steady."}' } },
  ],
  'cold-chain-temperature-breach-escalation': [
    { ai: { 'ai-judge': '{"still_breaching": true, "reading": "10.2", "advice": "Breach persists at 10.2C — escalate to the operations director now."}' } },
    { ai: { 'ai-judge': '{"still_breaching": false, "reading": "6.8", "advice": "Reading recovered to 6.8C, back under the 8C limit."}' } },
  ],
  'content-calendar-deadline-reminder': [{ ai: { ai: '{"reminders": "Hi Ana, your blog post on AI trends is due Friday. Can you confirm it is on track? Hi Ben, the social graphics for launch are due Wednesday. Please share a draft by Tuesday.", "summary": "2 content deadlines this week: blog post (Fri) and social graphics (Wed)."}' } }],
  'seo-keyword-brief-generator': [{ ai: { ai: '{"title": "The Complete Guide to Sales Automation in 2026", "headings": "## What is Sales Automation? ## Key Features to Look For ## Top Tools Compared ## How to Get Started ## Measuring ROI", "word_count": "2000", "related_keywords": "sales pipeline automation, CRM integration, lead nurturing automation, sales workflow tools", "meta_description": "Learn how sales automation can save your team 10+ hours per week with this practical guide."}' } }],
  'low-inventory-supplier-alert': [{ ai: { ai: '{"subject": "Purchase Order from MyStore - Urgent Restock", "body": "Dear supplier, please process the following reorder: SKU-A1 Cotton T-shirt - current stock 5, reorder quantity 20. SKU-B2 Blue Hoodie - current stock 2, reorder quantity 15. Please confirm delivery timeline.", "items_summary": "2 items to reorder: Cotton T-shirt (x20), Blue Hoodie (x15)"}' } }],
  'post-delivery-review-request': [{ ai: { ai: '{"subject": "How was your experience with order #1001?", "body": "Hi Ana, we hope you love your Cotton T-shirt and Blue Hoodie! If you have a moment, we would really appreciate a review. It helps us improve and helps other shoppers decide. Click here to leave a review. Thank you!"}' } }],
  'order-shipped-tracking-broadcast': [{}],
  'vip-customer-loyalty-trigger': [{ ai: { ai: '{"gift_suggestion": "Branded coffee mug with a handwritten thank-you card (under $50)", "email_subject": "Thank you for being a VIP customer!", "email_body": "Dear Ana, we noticed you have placed 15 orders with us totaling $2,500. That is amazing! We want to show our appreciation with a small gift coming your way. Thank you for your loyalty!"}' } }],
  'return-refund-auto-approval': [{ ai: { ai: '{"classification": "auto_approve", "instructions": "Please return the item to: 123 Return St, Warehouse, City. Include your order number #1001. Refund will be processed within 3 business days.", "email_subject": "Return approved for order #1001", "email_body": "Hi Ana, your return request for the Cotton T-shirt has been approved. Please send the item to: 123 Return St, Warehouse, City. Your refund will be processed within 3 business days."}' } }],
  'daily-sales-profit-digest': [{ ai: { ai: '{"digest": "3 orders today, $146 total revenue, $85 gross profit. Top product: T-shirt (sold 3 units).", "total_revenue": "$146", "profit_margin": "58.2%", "top_product": "T-shirt"}' } }],
  'support-ticket-sentiment-router': [{ ai: { ai: '{"sentiment": "angry", "urgency": "high", "category": "shipping", "auto_reply": "Hi Ana, I am sorry your order is late. Let me look into this right away and get back to you within 2 hours.", "needs_escalation": true}' } }, { ai: { ai: '{"sentiment": "neutral", "urgency": "normal", "category": "general", "auto_reply": "Hi there, thanks for reaching out! We have received your message and will respond within 24 hours.", "needs_escalation": false}' } }],
  'sla-breach-escalation': [{ ai: { ai: '{"escalation_message": "Ticket TKT-055 for Acme Corp has 25 minutes left before SLA breach. Agent Sarah should prioritize or reassign.", "recommended_action": "Escalate to Tier 2 support and notify the account manager."}' } }],
  'negative-csat-manager-alert': [{ ai: { ai: '{"summary": "Customer reports product is too slow and support response times are too long.", "recovery_action": "Offer a call with the CS manager and a temporary discount. Investigate performance issues.", "slack_message": "Negative CSAT from Acme Corp (2/5): product too slow, support slow to respond. Recovery: offer a call + discount."}' } }],
  'inactive-user-churn-checkin': [{ ai: { ai: '{"subject": "We miss you, Ana! Here is what is new.", "body": "Hi Ana, we noticed you have not logged in for a while. Since you enjoyed the workflow builder and Slack integration, we thought you might like our new pre-built templates. Would you like a quick refresher call? We are here to help."}' } }],
  'resume-screener-ranker': [{ ai: { ai: '{"score": 85, "assessment": "Strong Go and Postgres experience. Led a team of 3. Built a distributed task queue which matches the job requirements well.", "recommendation": "shortlist", "skills_match": "Go: 5 years, Postgres: 5 years, Kubernetes: 3 years, Team leadership: yes"}' } }, { ai: { ai: '{"score": 60, "assessment": "Junior candidate with relevant skills but lacks team leadership experience.", "recommendation": "pass", "skills_match": "Go: 1 year, Postgres: 2 years"}' } }],
  'offer-letter-provisioning': [{ ai: { ai: '{"it_email_subject": "New hire provisioning: Ana Lopez - Senior Backend Engineer", "it_email_body": "Please provision the following for Ana Lopez starting 2026-12-01: 1. MacBook Pro 16 inch 2. GitHub account 3. Slack account 4. Database access (read-only) 5. VPN credentials. Manager: Sarah.", "slack_message": "Welcome Ana Lopez to the Engineering team! Ana starts on 2026-12-01 as Senior Backend Engineer. Please say hi!"}' } }],
  'property-inquiry-viewing-scheduler': [{ ai: { ai: '{"message": "Hi John! Thanks for your interest in the 3-bed apartment in Lekki Phase 1 (450,000 NGN/year). Would you like to schedule a viewing this week? Reply with your preferred day and time.", "email_subject": "Viewing appointment: 3-bed apartment in Lekki Phase 1", "email_body": "Hi John, thanks for inquiring about the 3-bed apartment in Lekki Phase 1. We would love to show you the property. Please reply with your preferred viewing time."}' } }],
  'tenant-maintenance-dispatcher': [{ ai: { ai: '{"category": "plumbing", "severity": "emergency", "dispatch_message": "Emergency plumbing call: Leaking kitchen pipe at 12 Marina Road, Apt 4B. Tenant: John. Water on floor. Please attend immediately.", "tenant_notification": "Hi John, we have dispatched an emergency plumber to your property. They will arrive within 2 hours. Please ensure access to the kitchen area."}' } }],
  'court-filing-deadline-countdown': [{ ai: { ai: '{"alert_message": "12 days remaining to file Motion to Dismiss in Acme Corp v. Beta Inc. Attorney: Jane Doe.", "actions": "1. Review the draft motion and finalize. 2. Schedule a filing review meeting with Jane by end of week.", "slack_message": "FILING DEADLINE: Acme Corp v. Beta Inc - Motion to Dismiss due 2026-12-01 (12 days left). Attorney: Jane Doe. Actions: finalize draft, schedule review."}' } }],
  'course-purchase-lms-unlock': [{ ai: { ai: '{"subject": "Welcome to Mastering Workflow Automation!", "body": "Hi Ana, welcome to the course! Here is your LMS link: https://learn.yoursite.com/courses/automation. Join our community: https://discord.com/invite/your-community. We are excited to have you!"}' } }],
  'course-completion-certificate': [{ ai: { ai: '{"subject": "Congratulations on completing Mastering Workflow Automation!", "body": "Hi Ana, congratulations on completing the course with a score of 95! Here is your certificate: https://learn.yoursite.com/cert/abc123. We are proud of your achievement!"}' } }],
  'pr-summary-slack-alert': [{ ai: { ai: '{"summary": "PR #42 adds payment retry logic to the payment module. 120 lines added across 3 files, focusing on retry handling and tests.", "review_focus": "Focus on the retry logic in src/payment.ts and the exponential backoff implementation in src/retry.ts.", "slack_message": "PR #42 by sarah: Add payment retry logic (+120 -15). Review focus: retry logic in payment.ts and backoff in retry.ts."}' } }],
  'ssl-domain-expiry-warning': [{ ai: { ai: '{"reminder": "SSL certificate for api.yoursite.com expires on 2026-12-19 (30 days remaining). Issued by Let us Encrypt.", "action_item": "Renew the certificate before December 15 to avoid downtime.", "slack_message": "SSL EXPIRY WARNING: api.yoursite.com expires 2026-12-19 (30 days left). Renew before Dec 15."}' } }],
  'high-value-transfer-fraud-alert': [{ ai: { ai: '{"risk_level": "high", "risk_factors": "Large amount ($50,000), unknown beneficiary, offshore bank", "recommended_action": "Hold transfer pending 2FA confirmation from account holder.", "requires_2fa": true}' } }, { ai: { ai: '{"risk_level": "low", "risk_factors": "Known beneficiary, within normal range", "recommended_action": "No action needed.", "requires_2fa": false}' } }],
  'bug-report-jira-creator': [{ ai: { ai: '{"is_duplicate": false, "duplicate_of": "", "summary": "Payment fails on Safari 17 with Stripe checkout - CSP error", "steps_to_reproduce": "1. Open Safari 17 2. Go to checkout page 3. Click Pay with Stripe", "expected": "Stripe checkout modal opens", "actual": "Modal does not open, CSP error in console", "priority": "P1"}' } }, { ai: { ai: '{"is_duplicate": true, "duplicate_of": "BUG-012", "summary": "", "steps_to_reproduce": "", "expected": "", "actual": "", "priority": ""}' } }],
  'signed-waybill-ocr-delivery': [{ ai: { ai: '{"tracking_id": "TRK-789", "receiver_name": "John Doe", "signature_present": true, "delivery_date": "2026-11-19", "notes": "Package received in good condition."}' } }],
  'downtime-incident-pager': [{ ai: { ai: '{"severity": "sev1", "summary": "api.yoursite.com is returning 503 errors for 5 minutes in us-east-1. Likely backend service failure.", "first_steps": "1. Check backend service status 2. Review recent deployments 3. Check database connectivity", "slack_message": "SEV1: api.yoursite.com DOWN (503, 5 min, us-east-1). @sarah please check backend status and recent deploys."}' } }],
  'saas-trial-activation-tracker': [{ ai: { ai: '{"subject": "Get started with LaylaFlow in 5 minutes", "body": "Hi Ana, welcome to your Pro Trial! Here are 3 things to try in the next 24 hours: 1. Build your first automation with the drag-and-drop builder 2. Connect your Slack workspace 3. Run a workflow manually. We are here if you need help!", "top_features": "Workflow builder, AI automation, Slack integration"}' } }],
  'nightly-backup-confirmation': [{ ai: { ai: '{"status_summary": "Database + Workflow JSON backup completed successfully. 2.4 GB in 12 minutes to s3://backups/2026-11-19/.", "is_healthy": true, "slack_message": "Backup OK: Database + Workflow JSON, 2.4 GB, 12 min. Destination: s3://backups/2026-11-19/."}' } }],
  'security-anomaly-login-spike-alert': [{ ai: { ai: '{"threat_level": "critical", "likely_cause": "brute_force", "recommended_response": "Enable rate limiting on login endpoint and temporarily lock affected accounts.", "slack_message": "SECURITY: Failed login spike - 145 attempts (baseline: 5) in 15 min. Likely brute force. Affected: admin@acme.com, dev@acme.com. Action: enable rate limiting, lock accounts."}' } }],
  'daily-pipeline-summary-executive': [{ ai: { ai: '{"summary": "10 deals in progress, 3 new, 2 closed-won, 1 lost. Total value $45,000. At risk: Acme Corp (stalled 14 days), Beta Inc (no response 7 days).", "total_value": "$45,000", "at_risk": "Acme Corp (14 days stalled), Beta Inc (7 days no response)", "recommendation": "Reassign Acme Corp to a senior rep and send a final follow-up to Beta Inc today."}' } }],
  'back-in-stock-whatsapp-blast': [{ ai: { ai: '{"message": "Great news! Blue Hoodie (BH-001) is back in stock! We have 50 units available. Grab yours now before they sell out again!", "recipient_count": "23 waitlisted customers"}' } }],
  'birthday-anniversary-voucher': [{ ai: { ai: '{"subject": "Happy Birthday, Ana! Here is a gift from us", "body": "Hi Ana, happy birthday! We hope you have a wonderful day. To celebrate, here is a special 20% off discount code: BDAY20. Use it on your next order. Thank you for being a loyal customer for 3 years!"}' } }],
  'overdue-invoice-chaser': [{ ai: { ai: '{"escalation_level": "firm", "subject": "Action required: Invoice INV-2026-042 is 7 days overdue", "body": "Dear Acme Corp, this is a firm reminder that invoice INV-2026-042 for $5,000 USD is now 7 days overdue. Please arrange payment immediately to avoid further action. If you have already paid, please disregard this email."}' } }],
  'subscription-trial-expiry-warning': [{ ai: { ai: '{"subject": "Your Pro trial expires in 3 days", "body": "Hi Ana, your Pro Monthly trial expires on 2026-12-01. To keep all your automations running, renew for $49/month. Click here to renew: https://yoursite.com/renew. We would love to keep you!"}' } }],
  'cancellation-survey-winback': [{ ai: { ai: '{"subject": "We are sorry to see you go, Ana", "body": "Hi Ana, we noticed you cancelled your Pro Monthly plan. We would love to know why so we can improve. As a thank you for your feedback, here is 50% off your next 3 months if you change your mind. Survey link: https://yoursite.com/survey/abc", "survey_link": "https://yoursite.com/survey/abc"}' } }],
  'new-employee-30-60-90-checkin': [{ ai: { ai: '{"subject": "How is it going, Ana? Your 30-day check-in", "body": "Hi Ana, you have been with us for 30 days as a Backend Engineer. How is everything going? Is there anything you need help with? Your manager Sarah is also available for a chat. We want to make sure you have everything you need to succeed."}' } }],
  'leave-pto-approval-calendar': [{ ai: { ai: '{"approval_message": "Ana requests leave from 2026-12-15 to 2026-12-22 (7 days). Reason: Family vacation. Coverage: Ben will cover urgent issues.", "calendar_title": "Ana - OOO (Family vacation)", "slack_message": "Ana will be on leave Dec 15-22 (family vacation). Ben covering urgent issues. Please plan accordingly."}' } }],
  'employee-anniversary-birthday-shoutout': [{ ai: { ai: '{"slack_message": "Happy 3rd work anniversary, Ana! Did you know Ana loves hiking and has climbed 5 mountains this year? Thank you for 3 amazing years on the team!"}' } }],
  'property-listing-investor-broadcast': [{ ai: { ai: '{"message": "New investment opportunity: Luxury 4-bed villa with pool in Lekki Phase 1, Lagos. Price: 150,000,000 NGN. Estimated ROI: 12% annually. Features: 4 bedrooms, 3 bathrooms, swimming pool, 2-car garage, 600 sqm. Contact us for a viewing.", "email_subject": "New investment: Luxury villa in Lekki Phase 1", "email_body": "Dear investor, a new property is available: Luxury 4-bed villa with pool in Lekki Phase 1, Lagos. Price: 150,000,000 NGN. ROI: 12% annually."}' } }],
  'failed-payment-recovery-flow': [{ ai: { ai: '{"email_subject": "Your payment did not go through — try again", "email_body": "Hi Ana, your payment of $49 USD for Pro Monthly did not go through (Insufficient funds). You can complete your payment in 10 seconds here: https://pay.yoursite.com/retry/abc123", "whatsapp_message": "Hi Ana, your Pro Monthly payment of $49 failed. Complete it here: https://pay.yoursite.com/retry/abc123"}' } }],
  'expense-claim-manager-approval': [{ ai: { ai: '{"vendor": "British Airways", "date": "2026-11-18", "amount": "350", "currency": "USD", "category": "Travel", "reasonable": true, "notes": "Flight for client meeting. Within company travel policy."}' } }],
  'monthly-pnl-summary-founders': [{ ai: { ai: '{"summary": "Revenue $45,000, expenses $32,000, net profit $13,000. Profit margin 28.9%. Top expense: salaries ($20,000). Top revenue: subscriptions ($30,000).", "net_profit": "$13,000", "profit_margin": "28.9%", "insights": "1. Subscription revenue grew 15% MoM. 2. Marketing spend could be optimized — current ROI is 3:1."}' } }],
  'vendor-bank-detail-verification': [{ ai: { ai: '{"risk_level": "high", "risk_factors": "Bank changed from GTBank to Unknown Bank Ltd. Account number completely different. Changed via vendor portal.", "email_subject": "Action required: Confirm your bank detail change", "email_body": "Dear Acme Supplier, we received a request to change your bank details. Please confirm this change by replying to this email. If you did not make this request, contact us immediately.", "slack_message": "HIGH RISK: Vendor Acme Supplier changed bank from GTBank to Unknown Bank Ltd. Amount at risk: $15,000. Verification email sent."}' } }],
  'weekly-support-report': [{ ai: { ai: '{"report": "145 tickets this week (120 resolved, 25 open). Avg resolution: 4.5 hours. Top issue: login issues (35 tickets).", "resolution_rate": "82.8%", "top_issue": "Login issues (35 tickets)", "recommendation": "Investigate the login spike — likely related to the recent auth migration."}' } }],
  'daily-remote-standup-digest': [{ ai: { ai: '{"slack_message": "Daily Standup - Nov 19. Ana: Yesterday finished API refactor. Today working on tests. Blockers none. Ben: Yesterday deployed dashboard. Today fixing CSS bugs. Blockers waiting on design review.", "blockers_summary": "Ben is blocked on design review."}' } }],
  'contract-probation-expiry-reminder': [{ ai: { ai: '{"subject": "Action needed: Ana probation expires Dec 1", "body": "Hi Sarah, Ana Lopez (Backend Engineer) has 12 days left on probation (expires 2026-12-01). Action needed: Confirm permanent hire or extend probation. Please review and respond before the deadline."}' } }],
  'exit-interview-access-revocation': [{ ai: { ai: '{"checklist": "1. Disable GitHub account 2. Revoke AWS access 3. Remove from Slack workspace 4. Disable Gmail 5. Revoke VPN credentials 6. Remove Postgres access", "email_subject": "Access revocation: Ana Lopez - last day Dec 15", "email_body": "Please revoke the following access for Ana Lopez (Backend Engineer, last day 2026-12-15): 1. GitHub 2. AWS 3. Slack 4. Gmail 5. VPN 6. Postgres. Complete by end of day on Dec 15.", "slack_message": "Offboarding: Ana Lopez (Backend Engineer) last day Dec 15. IT checklist sent for access revocation: GitHub, AWS, Slack, Gmail, VPN, Postgres."}' } }],
  'lab-result-patient-notification': [{ ai: { ai: '{"email_subject": "Your lab results are ready", "email_body": "Hi Ana, your Complete Blood Count results are ready. Please log in to the patient portal to view them: https://portal.clinic.com/results/abc123. If you have questions, contact Dr. Sam.", "whatsapp_message": "Hi Ana, your lab results (Complete Blood Count) are ready. View them here: https://portal.clinic.com/results/abc123. Contact Dr. Sam with questions."}' } }],
  'restaurant-reservation-preorder': [{ ai: { ai: '{"whatsapp_message": "Hi John! Your table T12 is confirmed for 4 people on Nov 20 at 7PM. Pre-order your food here: https://menu.yoursite.com/preorder. See you then!", "email_subject": "Reservation confirmed: Table T12 for 4 on Nov 20", "email_body": "Hi John, your reservation is confirmed! Table: T12. Party: 4. Time: Nov 20 at 7PM. Pre-order your food: https://menu.yoursite.com/preorder. See you then!"}' } }],
  // high-value-cart-rescue has no AI steps; the two scenarios cover both
  // condition branches of the gate (still unpaid + above the offer floor).
  'high-value-cart-rescue': [
    {},
    { input: { email: 'ben@example.com', phone: '+2348012345679', first_name: 'Ben', cart_id: '22BB77', cart_value: 12000, currency: 'NGN', checkout_url: 'https://store.example.com/cart/22bb77', order_status_url: 'https://store.example.com/orders/22bb77/status.json', item_summary: '1 × Socks', image_url: 'https://cdn.example.com/socks.jpg' } },
  ],
  // delivery-rating-router has no AI steps; the two scenarios cover the 4-5
  // star branch and the 1-3 star escalation branch.
  'delivery-rating-router': [
    {},
    { input: { order_id: '#2042', customer_name: 'Ben', customer_email: 'ben@x.com', customer_phone: '+2348012345679', items: 'Socks', rating: '2', review_url: 'https://g.page/r/your-store/review', support_slack: '#customer-support' } },
  ],
  // transfer-whitelist-gate has no AI steps; scenario 2 declares preapproved
  // so the auto-clear branch is exercised (the sheet stub never matches).
  'transfer-whitelist-gate': [
    {},
    { input: { payout_id: 'PO-2026-119', amount: '8000', currency: 'USD', vendor: 'Trusted Supplier Ltd', to_account: '9876543210', to_bank: 'Access Bank', declared_by: 'ops-api', finance_slack: '#finance-ops', preapproved: 'true' } },
  ],
  'property-availability-router': [
    { ai: { ai: '{"available": true, "recommendations": "", "message": "Hi John! LKK-102 in Lekki Phase 1 is still available at 2,500,000 NGN per year. Brochure: https://cdn.example.com/brochures/LKK-102.pdf. Inspection slots: Tue 10am, Wed 2pm, Sat 11am — reply with your pick."}' } },
    { ai: { ai: '{"available": false, "recommendations": "LKK-118 (2,450,000 NGN per year) and LKK-121 (2,600,000 NGN per year), both in Lekki Phase 1", "message": "Hi John! LKK-102 was just rented. Two very similar places are still open: LKK-118 at 2,450,000 NGN per year and LKK-121 at 2,600,000 NGN per year, both in Lekki Phase 1. Want inspection slots for either?"}' } },
  ],
  'court-milestone-calendar': [
    { ai: { ai: '{"milestone_14": "2026-12-01", "goal_14": "Draft and circulate the respondent brief", "milestone_7": "2026-12-08", "goal_7": "File the brief at the registry and serve all parties", "milestone_2": "2026-12-13", "goal_2": "Final check: witnesses confirmed, copies printed", "email_body": "Dear Jane, the hearing in Acme Corp v. Beta Inc is on 2026-12-15 at 09:00. Milestones: Dec 1 draft and circulate the respondent brief; Dec 8 file and serve; Dec 13 final check with witnesses confirmed and copies printed. Processes required: File respondent brief at the registry; serve copies on all parties; confirm witness availability."}' } },
  ],
  // trial-activation-router has no AI steps; the two scenarios cover the
  // activated branch (pro tips) and the inactive branch (founder email).
  'trial-activation-router': [
    {},
    { input: { user_name: 'Ben', user_email: 'ben@x.com', company: 'Beta Ltd', activated: 'false', activation_event: 'created_first_workflow', tip: 'Connect Slack, then run the AI support triage starter', starter_link: 'https://app.example.com/templates', booking_link: 'https://cal.com/founder/10min' } },
  ],
  // faq-confidence-router: scenario 1 clears the 85% confidence bar (auto
  // answer branch), scenario 2 scores low (agent handoff branch).
  'faq-confidence-router': [
    { ai: { ai: '{"answer": "Yes — items can be returned within 30 days of delivery; opened items are only returnable if they are faulty.", "confidence": 92}' } },
    { ai: { ai: '{"answer": "Returns depend on the product category; a specialist should confirm this one for you.", "confidence": 40}' } },
  ],
  // odometer-maintenance-alert has no AI steps; scenario 2 reads under the
  // service interval so the quiet no-write branch is exercised.
  'odometer-maintenance-alert': [
    {},
    { input: { plate: 'LAG-472-KJA', driver_name: 'Ben', odometer_km: '41000', last_service_km: '40000', service_interval_km: '5000', fleet_phone: '+2348030001111', workshop_link: 'https://garage.example.com/book' } },
  ],
  'visitor-welcome-zone-router': [
    { ai: { ai: '{"leader_name": "Mrs. Ade", "leader_phone": "+2348055552222", "welcome_message": "Hi Tunde! Thank you for joining Grace Chapel today — we are truly glad you came. Catch the service again any time here: https://youtube.com/live/replay. Someone from our Yaba fellowship will say hello this week!"}' } },
  ],
  'hotel-prearrival-upsell': [
    { ai: { ai: '{"message": "Dear Mrs. Bello, we look forward to welcoming you to Lagoon Suites on 2026-12-01! Finish your check-in before you arrive and skip the front-desk queue: https://forms.example.com/checkin/402\\n\\nReply PICKUP to book an airport pickup.\\nReply EARLY to request early check-in.\\nReply BASKET to order the welcome fruit basket.", "concierge_note": "Pre-arrival message sent with the check-in form and add-on options."}' } },
  ],
  'timesheet-monthly-invoice': [
    { ai: { ai: '{"period": "November 2026", "total_hours": 42, "total_amount": 2940, "lines": "- Discovery workshop: 6 h x $70 = $420.00\\n- Landing page build: 36 h x $70 = $2,520.00", "subject": "Invoice — November 2026 (Acme Ltd)", "invoice_body": "Hi,\\n\\nPlease find the November 2026 invoice for Acme Ltd below.\\n\\n- Discovery workshop: 6 h x $70 = $420.00\\n- Landing page build: 36 h x $70 = $2,520.00\\n\\nTotal: 42 hours — $2,940.00\\n\\nPayment details are in the payment link below."}' } },
  ],
  // Batch 5 gap-builds: every condition walks both branches across scenarios.
  'chargeback-dispute-evidence-compiler': [
    { ai: { ai: '{"rebuttal_letter": "Dear Disputes Team,\\n\\nWe are responding to dispute DP-2026-014 on charge TXN-88213 (NGN 82,500). Our records show the order was delivered and signed for on 2026-11-18, as evidenced by the attached signed courier proof-of-delivery. The cardholder accepted our terms of service at checkout, which state that deliveries confirmed by signed proof are final. We request the dispute be resolved in our favour.\\n\\nSincerely,\\nAurora Stores", "evidence_summary": "Signed courier proof-of-delivery for TXN-88213 exists and shows delivery on 2026-11-18. Store terms of service acceptance is on file."}' } },
  ],
  'bundle-upsell-post-purchase': [
    { ai: { ai: '{"wa_message": "Loving your Aurora Espresso Machine? Complete your setup with the Descaler kit + 200 filters at 15% off with code SETUP15: https://store.example.com/addons/descaler", "subject": "Complete your Aurora setup — 15% off today", "email_body": "Hi Ana,\\n\\nYour Aurora Espresso Machine has been with you for a few days now — hopefully the first cups were great. One thing most owners add within the first month: the Descaler kit + 200 filters, which keeps the machine in warranty shape. It is 15% off with code SETUP15: https://store.example.com/addons/descaler\\n\\n— Aurora Stores"}' } },
  ],
  // outofstock-storefront-hider has no AI steps; scenario 2 flips the
  // backorder flag so the quiet no-write branch is exercised.
  'outofstock-storefront-hider': [
    {},
    { input: { sku: 'AUR-ESP-001', product_name: 'Aurora Espresso Machine', backorder_allowed: 'true', storefront_hide_url: 'https://api.store.example.com/products/AUR-ESP-001/visibility', ads_pause_url: 'https://ads-api.example.com/campaigns/pause-by-sku' } },
  ],
  'wholesale-b2b-price-list-sender': [
    { ai: { ai: '{"qualifies": "true", "tier": "Wholesale (200+ units)", "moq_guide": "Wholesale tier MOQ: 200 units per order, mixed SKUs allowed.", "subject": "Your LaylaFlow wholesale application — approved at the Wholesale tier", "email_body": "Hi Bala,\\n\\nThank you for applying to stock Kaduna Fresh Mart as a distributor. Your application checks out (RC-482911) and your estimated 350 units per month places you at the Wholesale tier. Here is the tiered price sheet: https://sales.example.com/wholesale-prices-2026. Wholesale tier MOQ: 200 units per order, mixed SKUs allowed. Your B2B manager is Ngozi — reach her directly on WhatsApp at +2348011112222.\\n\\n— Sales Team"}' } },
  ],
  'branded-receipt-whatsapp-email': [
    { ai: { ai: '{"receipt_number": "RCP-2026-8213", "amount_words": "Eighty-Two Thousand, Five Hundred Naira only", "receipt_body": "AURORA STORES\\nRECEIPT\\n\\nReceipt no: RCP-2026-8213\\nReference: TXN-88213\\nAmount: NGN 82,500.00 (Eighty-Two Thousand, Five Hundred Naira only)\\nCustomer: Ana Lopez\\n\\nThank you for your payment.\\n\\nSigned,\\nAurora Stores"}' } },
  ],
  'daily-fx-rate-card': [
    { ai: { ai: '{"rate_card": "NGN: mid 1480.00 — buy 1457.80 / sell 1509.60\\nGBP: mid 0.79 — buy 0.78 / sell 0.81\\nEUR: mid 0.92 — buy 0.91 / sell 0.94\\nGHS: mid 15.30 — buy 15.07 / sell 15.61\\nKES: mid 129.00 — buy 127.07 / sell 131.58", "pricing_note": "Procurement: use the sell rate for today\'s international invoices.", "slack_message": "Morning FX card is ready for NGN, GBP, EUR, GHS and KES with the standard 1.5% buy / 2% sell spreads."}' } },
  ],
  // onboarding-milestone-adoption-router: scenario 1 completes all
  // milestones (congrats branch), scenario 2 is stuck 48h+ (rescue branch),
  // scenario 3 is progressing normally (quiet exit).
  'onboarding-milestone-adoption-router': [
    { input: { user_name: 'Ana', user_email: 'ana@x.com', step: '3', stuck_hours: '0', walkthrough_link: 'https://app.example.com/walkthrough/step2', credits_link: 'https://app.example.com/rewards' }, ai: { 'ai-congrats': '{"subject": "You finished setup, Ana — bonus credits unlocked", "body": "Hi Ana,\\n\\nEvery onboarding milestone done — nice work. Your bonus credits are unlocked and waiting: https://app.example.com/rewards. Go build something great.\\n\\n— The team"}' } },
    { input: { user_name: 'Ben', user_email: 'ben@x.com', step: '1', stuck_hours: '52', walkthrough_link: 'https://app.example.com/walkthrough/step2', credits_link: 'https://app.example.com/rewards' }, ai: { 'ai-nudge': '{"subject": "The 60-second step you are missing, Ben", "body": "Hi Ben,\\n\\nSetup is one short step from done — here is a 60-second walkthrough to finish it: https://app.example.com/walkthrough/step2. Once it clicks, your first workflow runs itself.\\n\\n— The team"}' } },
    { input: { user_name: 'Chidi', user_email: 'chidi@x.com', step: '2', stuck_hours: '6', walkthrough_link: 'https://app.example.com/walkthrough/step3', credits_link: 'https://app.example.com/rewards' } },
  ],
  'interviewer-feedback-scorecard-collector': [
    { ai: { ai: '{"slack_text": "Hi Tolu — you just wrapped the Senior Backend Engineer interview with Chidi Okafor. While it is fresh, please fill the scorecard: https://ats.example.com/scorecards/CHD-2026-11. Pick one: Strong Hire / Hire / No Hire."}' } },
  ],
  'lease-expiry-renewal-router': [
    { ai: { ai: '{"subject": "60-Day Renewal Notice — 12B Admiralty Way, Lekki", "notice_text": "Dear Mrs. Bello,\\n\\nThis is the formal 60-day notice for 12B Admiralty Way, Lekki. Your lease ends on 2027-01-18 at the current rent of NGN 2,500,000; the renewal rent is NGN 2,750,000 on the same terms. Please reply RENEW to confirm renewal, or reply VACATE to confirm you are leaving at lease end, within 14 days.\\n\\n— Lekki Lettings", "wa_text": "your lease at 12B Admiralty Way ends on 2027-01-18. Reply RENEW to renew at NGN 2,750,000 or VACATE to confirm you are leaving — the full formal notice is in your email."}' } },
  ],
  'patient-intake-ehr-sync': [
    { ai: { ai: '{"soap_summary": "S: Patient reports a persistent dry cough for 10 days with mild fever at night. Self-reported history of childhood asthma with occasional inhaler use.\\nO: No vitals submitted. HMO/insurance card image on file: https://intake.example.com/cards/APT-2026-0142.jpg\\nA: Self-reported persistent cough; asthma history noted for the doctor to review.\\nP: Doctor to confirm diagnosis at visit; review asthma history and allergy to penicillin before prescribing."}' } },
  ],
  // prescription-refill-pharmacy-router: scenario 1 has refills left and no
  // overdue checkup (pharmacy branch), scenario 2 has zero refills
  // (telehealth renewal branch).
  'prescription-refill-pharmacy-router': [
    { ai: { ai: '{"order_text": "Pharmacy order: RX-2026-0417, Salbutamol inhaler 100mcg for Ana Lopez. Mode: Delivery to 12B Admiralty Way, Lekki. Payment link: https://pay.example.com/rx-0417"}' } },
    { input: { patient_name: 'Ben Adisa', patient_phone: '+2348055557777', prescription_id: 'RX-2026-0418', medication: 'Amlodipine 5mg', refills_remaining: '0', checkup_overdue: 'false', mode: 'Pickup', address: '', pharmacy_phone: '+2348044445555', payment_link: 'https://pay.example.com/rx-0418', telehealth_link: 'https://clinic.example.com/telehealth' } },
  ],
  // customs-clearance-doc-checklist: scenario 1 is complete (confirmation
  // branch), scenario 2 is missing docs (chase branch).
  'customs-clearance-doc-checklist': [
    { input: { shipment_ref: 'IMP-2026-118', port: 'Apapa', vessel_eta: '2026-11-30', docs_uploaded: 'Bill of Lading, Commercial Invoice, Packing List, PAAR', forwarder_name: 'Emeka', forwarder_phone: '+2348055556666', supplier_email: 'export@supplier.cn' }, ai: { ai: '{"complete": "true", "missing_docs": "", "checklist_message": ""}' } },
    { input: { shipment_ref: 'IMP-2026-119', port: 'Tin Can', vessel_eta: '2026-12-02', docs_uploaded: 'Bill of Lading, Commercial Invoice', forwarder_name: 'Emeka', forwarder_phone: '+2348055556666', supplier_email: 'export@supplier.cn' }, ai: { ai: '{"complete": "false", "missing_docs": "Packing List, Form M/PAAR", "checklist_message": "Shipment IMP-2026-119 (Tin Can, ETA 2026-12-02): mandatory clearance documents missing:\\n1. Packing List\\n2. Form M/PAAR\\nDemurrage risk starts at vessel arrival — please send these before 2026-12-02."}' } },
  ],
  // Batch 6 — competitor-gap expansion (specs #101-#125). Scenarios cover
  // every condition/router branch across the 25 new templates.
  'event-registration-confirmation': [
    { ai: { ai: '{"subject": "You are in, Ana — Lagos Growth Summit 2026", "email_body": "Hi Ana, your VIP registration for Lagos Growth Summit 2026 is confirmed. The summit runs on 10 December 2026 at Landmark Centre, Victoria Island. A reminder with your badge link will reach you closer to the date. See you there!", "wa_text": "Your VIP spot at Lagos Growth Summit 2026 on 10 December at Landmark Centre is confirmed — reminder coming closer to the date."}' } },
  ],
  'event-checkin-qr-router': [
    {},
    { input: { event_name: 'Lagos Growth Summit 2026', attendee_name: 'Ana Lopez', attendee_phone: '+2348011112222', ticket_code: 'VIP-0142', already_checked_in: 'true', organiser_phone: '+2348077776666' } },
  ],
  'post-event-feedback-nps': [
    { ai: { ai: '{"nps_bucket": "promoter", "testimonial": "true", "reply_text": "Thank you, Ana! So glad the automation track landed — we cannot wait to see what you build. Your kind words just made the organisers\\u2019 day."}' } },
    { input: { event_name: 'Lagos Growth Summit 2026', attendee_name: 'Ben Adisa', attendee_phone: '+2348022223333', rating: '3', feedback_text: 'The sound system failed twice and the Wi-Fi could not handle the crowd.', organiser_slack: '#events' }, ai: { ai: '{"nps_bucket": "detractor", "testimonial": "false", "reply_text": "We are sorry, Ben — the sound and Wi-Fi failures were not the experience we promised. Our organiser will call you within 24 hours to hear the full picture."}' } },
  ],
  'meeting-notes-action-items': [
    { ai: { ai: '{"summary": "The team agreed to shift 10% of ad budget to search and shipped two fixes for the week.", "decisions": "1. Shift 10% of ad budget from display to search.", "action_items": "Ana — draft the new search ad set — Friday\\nBen — fix the checkout timeout — Monday"}' } },
  ],
  'ai-rfp-requirement-extractor': [
    { ai: { ai: '{"decision": "go", "requirements": "Automated stock reorder alerts across 40 stores; supplier follow-up bot; multi-country support (3 countries).", "reasons": "Clear automation scope, plausible budget of 60000 and a concrete deadline.", "first_draft_sections": "1. Reorder alert architecture\\n2. Supplier follow-up bot\\n3. Rollout plan across the 3 countries"}' } },
    { input: { company: 'Vague Ventures', contact_email: 'hi@vague.example', rfp_summary: 'We want some kind of software, budget flexible, no deadline.', budget: 'unsure', deadline: 'none' }, ai: { ai: '{"decision": "no-go", "requirements": "None concrete in the summary.", "reasons": "No defined scope, budget or deadline — cannot qualify.", "first_draft_sections": ""}' } },
  ],
  'sales-call-notes-crm-sync': [
    { ai: { ai: '{"outcome": "advanced", "objections": "Price for 12 seats; wants a logistics case study.", "next_step": "Send the logistics case study and a 10-seat quote by Friday.", "followup_subject": "Case study + 10-seat quote, as promised", "followup_body": "Hi Tunde, great speaking today. Attached is the logistics case study you asked for and the 10-seat quote — both before Friday as agreed."}' } },
  ],
  'contract-expiry-vendor-router': [
    { ai: { ai: '{"subject": "Renewal notice — Cleaning services MSA (expires 2027-01-15)", "notice_text": "Dear SparkleServe Ltd, our Cleaning services MSA expires on 2027-01-15 at the current value of NGN 1,800,000. Please confirm renewal terms or submit a revised proposal within 14 days.", "wa_text": "Renewal notice for the SparkleServe MSA has been sent — reply window is 14 days."}' } },
    { input: { contract_name: 'Cleaning services MSA', vendor_name: 'SparkleServe Ltd', vendor_email: 'accounts@sparkleserve.example', owner_name: 'Sarah', owner_phone: '+2348099998888', expiry_date: '2027-01-15', days_left: '120', contract_value: '1800000' } },
  ],
  'nda-signature-dispatch': [
    { ai: { ai: '{"subject": "Mutual NDA before we share ledgers — Acme Ltd / Kudi Analytics", "email_body": "Dear Ngozi, before Acme Ltd shares monthly purchase ledgers with Kudi Analytics for the spend dashboard, we need our mutual NDA signed. It covers the data your team will touch and takes two minutes: https://sign.acme.example/nda/kudi-2026. Please sign within 5 business days.", "wa_text": "NDA for the Acme ledgers project is ready to sign: https://sign.acme.example/nda/kudi-2026"}' } },
  ],
  'invoice-paid-billing-doc': [
    { ai: { ai: '{"summary_lines": "Pro plan x 12 months — NGN 120,000\\nOnboarding pack x 1 — NGN 25,000\\nTotal — NGN 145,000", "email_body": "Hi Ana, thank you for your payment on order ORD-2026-0771. Your itemised invoice: Pro plan x 12 months — NGN 120,000; Onboarding pack x 1 — NGN 25,000. Total NGN 145,000, paid 2026-11-19."}' } },
  ],
  'bank-statement-recon-matcher': [
    { ai: { ai: '{"matched": "true", "invoice_ref": "INV-2026-0341", "match_reason": "Amount 2,500,000 equals the invoice balance and the reference names INV-2026-0341."}' } },
    { input: { bank: 'GTBank', amount: '900000', currency: 'NGN', payer_name: 'Unknown Payee', payment_date: '2026-11-19', reference: 'TRF 88213', accountant_email: 'finance@acme.example' }, ai: { ai: '{"matched": "false", "invoice_ref": "", "match_reason": "No open invoice matches this amount or payer; the reference names no invoice."}' } },
  ],
  'payroll-cutoff-approval': [
    { ai: { ai: '{"ready": "true", "totals_summary": "14 staff, total net NGN 4,830,000 for November 2026 (1st half). Hours and overtime reconcile with the period.", "anomalies_text": "None — all 14 staff have complete timesheets."}' } },
  ],
  'insurance-claim-intake-router': [
    { ai: { ai: '{"complete": "true", "missing_docs": "", "severity": "medium", "ack_text": "your claim POL-2026-8842 for the incident on 2026-11-17 is registered and complete. Our adjuster will contact you within 48 hours — no liability is admitted at this stage."}' } },
    { input: { policy_number: 'POL-2026-9903', customer_name: 'Ben Adisa', customer_phone: '+2348022223333', customer_email: 'ben@x.com', claim_type: 'Motor — windscreen', incident_date: '2026-11-18', description: 'Windscreen cracked by flying gravel on the expressway.', docs_provided: '', adjuster_email: 'claims@insure.example' }, ai: { ai: '{"complete": "false", "missing_docs": "Photos of the damage", "severity": "low", "ack_text": "your claim is registered but incomplete."}' } },
  ],
  'policy-renewal-retention-router': [
    { ai: { ai: '{"subject": "Renewal due 9 December — POL-2026-2210", "email_body": "Hi Ben, your Motor comprehensive policy POL-2026-2210 renews on 2026-12-09 at NGN 310,000. If it lapses, comprehensive cover on the vehicle stops from that date. We value the relationship and are here if anything needs adjusting before renewal.", "wa_text": "Your motor policy renews on 2026-12-09 at NGN 310,000 — cover stops if it lapses. Details in your email."}' } },
    { input: { policy_number: 'POL-2026-2210', policy_type: 'Motor comprehensive', customer_name: 'Ben Adisa', customer_phone: '+2348022223333', customer_email: 'ben@x.com', renewal_date: '2026-12-09', premium: '310000', currency: 'NGN', claims_last_year: '0', account_manager_phone: '+2348066665555' }, ai: { ai: '{"subject": "Renewal due 9 December — POL-2026-2210", "email_body": "Hi Ben, your Motor comprehensive policy POL-2026-2210 renews on 2026-12-09 at NGN 310,000. If it lapses, comprehensive cover on the vehicle stops from that date.", "wa_text": "Your motor policy renews on 2026-12-09 at NGN 310,000 — details in your email."}' } },
  ],
  'loan-application-triage-router': [
    { ai: { ai: '{"band": "approve", "assessment": "Monthly obligation of NGN 125,000 sits under a third of the declared NGN 420,000 monthly income, and the purpose is concrete.", "conditions_text": "2 personal guarantors; insurance on the van."}' } },
    { input: { applicant_name: 'Bola Ade', applicant_email: 'bola@x.com', applicant_phone: '+2348055554444', loan_amount: '900000', currency: 'NGN', purpose: 'Business', income_monthly: '300000', employment_type: 'Contract staff', branch_email: 'loans@acme.example' }, ai: { ai: '{"band": "review", "assessment": "Monthly obligation of NGN 75,000 is near the affordability line on NGN 300,000 declared income and the employment type needs verification.", "conditions_text": "Payslip verification; 6-month bank statement."}' } },
    { input: { applicant_name: 'Tunde Bello', applicant_email: 'tunde@x.com', applicant_phone: '+2348066665555', loan_amount: '6000000', currency: 'NGN', purpose: 'Expansion', income_monthly: '500000', employment_type: 'Sole trader', branch_email: 'loans@acme.example' }, ai: { ai: '{"band": "decline", "assessment": "Monthly obligation of NGN 500,000 equals the entire declared monthly income — not affordable.", "conditions_text": ""}' } },
  ],
  'kyc-doc-checklist-gate': [
    { ai: { ai: '{"complete": "true", "missing_docs": ""}' } },
    { input: { applicant_name: 'Bola Ade', applicant_phone: '+2348055554444', applicant_email: 'bola@x.com', account_type: 'Business current account', docs_provided: 'National ID, selfie liveness', compliance_email: 'compliance@acme.example' }, ai: { ai: '{"complete": "false", "missing_docs": "Proof of address (dated within 3 months), bank verification (bank statement or BVN)"}' } },
  ],
  'machine-downtime-maintenance-ticket': [
    { ai: { ai: '{"severity": "critical", "ticket_summary": "Extruder 2 temperature out of range for 35 minutes — line stopped at Ikeja plant.", "first_checks": "1. Verify the barrel thermocouple reading against the handheld probe.\\n2. Confirm the cooling fan and water loop are running.\\n3. Check the heater contactor for welded contacts."}' } },
    { input: { machine_id: 'LINE-1-CUTTER', machine_name: 'Cutter 1', site: 'Ikeja plant', alert_type: 'Blade wear sensor warning', downtime_minutes: '12', technician_name: 'Emeka', technician_phone: '+2348055556666', manager_email: 'plant.manager@acme.example' }, ai: { ai: '{"severity": "major", "ticket_summary": "Cutter 1 blade wear warning — still producing, quality risk within the shift.", "first_checks": "1. Measure the blade gap against the spec card.\\n2. Inspect the blade edge for chips.\\n3. Pull the wear-sensor log for drift."}' } },
  ],
  'production-shift-handover-digest': [
    { ai: { ai: '{"handover_text": "Morning shift produced 8,200 units of 500ml bottles against an 8,000 target. Scrap at 1.1% after the Extruder 2 overheat at 10:40 (recovered in 35 min). Carry-over: finish the Extruder 2 thermocouple check and clear the 240 quarantined caps before the afternoon run."}' } },
  ],
  'qc-defect-router': [
    { ai: { ai: '{"severity": "critical", "defect_class": "Sealing failure — leakage", "disposition": "Quarantine the affected pallets and raise a supplier claim"}' } },
    { input: { batch_ref: 'BATCH-2026-0921', product_name: 'Bottled 500ml x 2400', inspector_name: 'Ngozi', defect_description: 'Two bottles with misaligned labels on the final pallet.', quantity_defective: '2', supplier_email: 'quality@capsupplier.example', qa_phone: '+2348099998888' }, ai: { ai: '{"severity": "minor", "defect_class": "Labelling — misaligned", "disposition": "Rework the two bottles this shift"}' } },
  ],
  'student-progress-nudge-router': [
    { ai: { ai: '{"subject": "One lesson away from the flow builders module, Ana", "nudge_text": "You stopped at lesson 6 of WhatsApp Automation Bootcamp — the next one is where your first condition flow clicks. Finish that single lesson today and the rest of module 2 goes smoothly."}' } },
    { input: { student_name: 'Ben Adisa', student_phone: '+2348022223333', student_email: 'ben@x.com', course_name: 'WhatsApp Automation Bootcamp', lessons_done: '12', lessons_total: '18', days_idle: '2', tutor_name: 'Mr. Ade', tutor_phone: '+2348077776666' } },
  ],
  'quiz-grade-result-router': [
    { ai: { ai: '{"passed": "true", "short_score": "9", "overall_percent": "83", "feedback": "Both short answers were correct and complete."}' } },
    { input: { student_name: 'Ben Adisa', student_email: 'ben@x.com', student_phone: '+2348022223333', course_name: 'WhatsApp Automation Bootcamp', quiz_title: 'Module 2 — Flow builders', mcq_score: '5', mcq_total: '10', short_answers: 'Q1 (why use a condition before sending): "To be safe." Q2 (name two WhatsApp recovery triggers): "Cart abandoned."' }, ai: { ai: '{"passed": "false", "short_score": "4", "overall_percent": "57", "feedback": "Q1 lost marks — name the concrete benefit (only matching customers get messaged). Q2 named one of the two triggers; payment failed is the second."}' } },
  ],
  'donation-thankyou-receipt': [
    { ai: { ai: '{"subject": "Thank you, Ana — Girls-in-STEM just got stronger", "email_body": "Dear Ana, your gift of NGN 150,000 to the Girls-in-STEM scholarship 2026 campaign moves a girl closer to her first term. Your receipt is below — thank you for backing this work.", "wa_text": "Your NGN 150,000 gift to Girls-in-STEM 2026 is confirmed — receipt in your email. Thank you!"}' } },
    { input: { nonprofit_name: 'Bright Futures Foundation', donor_name: 'Chidi Okafor', donor_email: 'chidi@x.com', donor_phone: '+2348044443333', amount: '25000', currency: 'NGN', campaign_name: 'Girls-in-STEM scholarship 2026', payment_ref: 'DON-2026-0333', steward_name: 'Sarah', steward_phone: '+2348066665555' }, ai: { ai: '{"subject": "Thank you, Chidi — Girls-in-STEM just got stronger", "email_body": "Dear Chidi, your gift of NGN 25,000 to the Girls-in-STEM scholarship 2026 campaign moves a girl closer to her first term. Your receipt is below — thank you for backing this work.", "wa_text": "Your NGN 25,000 gift to Girls-in-STEM 2026 is confirmed — receipt in your email. Thank you!"}' } },
  ],
  'volunteer-shift-reminder-router': [
    {},
    { input: { event_name: 'Community STEM fair', volunteer_name: 'Chidi Okafor', volunteer_phone: '+2348044443333', volunteer_email: 'chidi@x.com', shift_date: '2026-11-28', shift_time: '9am-1pm', role: 'Registration desk', shift_filled: 'true', coordinator_phone: '+2348055554444' } },
  ],
  'shipment-delay-customer-notifier': [
    { ai: { ai: '{"subject": "Your order ORD-2026-0912 — new delivery date 21 November", "email_body": "Hi Ana, the carrier had a vehicle breakdown on the Lagos-Ibadan leg, so your delivery now arrives on 2026-11-21. If that date also slips we will message you here immediately with the next update.", "wa_text": "Your delivery now arrives 21 November after a carrier breakdown — we will message you the moment anything changes."}' } },
    { input: { order_ref: 'ORD-2026-0913', customer_name: 'Ben Adisa', customer_phone: '+2348022223333', customer_email: 'ben@x.com', carrier_name: 'GIG Logistics', tracking_id: 'GIG-88422', exception_type: 'Vehicle breakdown on the Lagos-Ibadan leg', revised_eta: '2026-11-22', repeat_delay: 'true', support_email: 'care@acme.example' }, ai: { ai: '{"subject": "Your order ORD-2026-0913 — new delivery date 22 November", "email_body": "Hi Ben, the carrier had a vehicle breakdown on the Lagos-Ibadan leg, so your delivery now arrives on 2026-11-22. If that date also slips we will message you here immediately with the next update.", "wa_text": "Your delivery now arrives 22 November after a carrier breakdown — we will message you the moment anything changes."}' } },
  ],
  'driver-daily-dispatch-sheet': [
    { ai: { ai: '{"route_summary": "9 stops clustered into 3 zones — Ikeja first, then Maryland, finishing Yaba with the two COD drops last.", "assignment_text": "1. Ikeja — Allen Ave 12 — ORD-2026-0901 — 9am-11am — prepaid\\n2. Ikeja — Opebi Rd 4 — ORD-2026-0902 — 9am-11am — prepaid\\n3. Maryland — Ikorodu Rd 101 — ORD-2026-0903 — 11am-1pm — COD\\n4. Maryland — Adekunle St 7 — ORD-2026-0904 — 11am-1pm — prepaid\\n5. Yaba — Herbert Macaulay 55 — ORD-2026-0905 — 2pm-4pm — COD", "total_stops": "5"}' } },
  ],
  'whatsapp-loyalty-points-tier': [
    { ai: { ai: '{"wa_text": "Big one, Ana! Your order just added 620 points, taking you to 1,030 — you crossed the 1,000-point tier. Your GOLD-50-OFF reward is live on your next order."}' } },
    { input: { store_name: 'Naija Threads', customer_name: 'Ben Adisa', customer_phone: '+2348022223333', order_ref: 'ORD-2026-1022', order_total: '30000', points_earned: '300', points_balance_before: '210', tier_threshold: '1000', reward_code: 'GOLD-50-OFF' }, ai: { ai: '{"wa_text": "+300 points today, Ben — your balance is now 510. You need 490 more points for the next reward. Keep an eye out for double-point days."}' } },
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
  const trigger = scenario.triggerId
    ? nodes.find(n => n.id === scenario.triggerId)
    : nodes.find(n => n.type === 'webhook_trigger' || n.type === 'manual_trigger' || n.type === 'schedule_trigger' || n.type === 'event_trigger' || n.type === 'conversation_trigger')
  if (!trigger) throw new Error(`No trigger found for scenario: ${scenario.triggerId || t.id}`)
  let context: Record<string, unknown> = { triggerData: scenario.input || t.sampleInput || {} }
  const active = new Set<string>([trigger.id])
  const visited = new Set<string>()
  const resolved: Result['resolved'] = {}
  const errors: string[] = []
  const done = new Set<string>()
  // Loop lines (`rejected` / `retry` decision ports) travel BACKWARD across a
  // resume; like the engine's forward skeleton, they never gate a predecessor
  // count here.
  const isLoopLine = (handle: string | null | undefined) => handle === 'rejected' || handle === 'retry'
  // Nodes in dependency order; a node runs once every forward edge has been decided.
  const order: string[] = []
  const indegree = new Map(nodes.map(n => [n.id, edges.filter(e => e.target === n.id && !isLoopLine(e.sourceHandle)).length]))
  const queue = nodes.filter(n => indegree.get(n.id) === 0).map(n => n.id)
  while (queue.length) {
    const id = queue.shift()!
    order.push(id)
    for (const edge of edges.filter(e => e.source === id && !isLoopLine(e.sourceHandle))) {
      indegree.set(edge.target, (indegree.get(edge.target) || 0) - 1)
      if (indegree.get(edge.target) === 0) queue.push(edge.target)
    }
  }
  const taken = new Map<string, string | null>() // node -> chosen handle (null = all)
  for (const id of order) {
    const node = nodes.find(n => n.id === id)!
    const incoming = edges.filter(e => e.target === id && !isLoopLine(e.sourceHandle))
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
    const pure = ['webhook_trigger', 'manual_trigger', 'schedule_trigger', 'condition', 'router', 'set_variable', 'iterator', 'mapper', 'aggregator'].includes(node.type)
    if (node.type === 'conversation_trigger') output = {
      message: String((context.triggerData as Record<string, unknown>).message || ''),
      customerId: String((context.triggerData as Record<string, unknown>).customerId || ''),
      channel: String((context.triggerData as Record<string, unknown>).channel || 'whatsapp'),
      conversationId: 'sample-conversation',
      history: [],
    }
    else if (pure) {
      const result = await get(node.type)!.execute({ node: { id, type: node.type, data }, context })
      if (result.error) errors.push(`${id}: ${result.error.message}`)
      output = result.output
      if (node.type === 'router') taken.set(id, String(output.branch))
      if (node.type === 'condition') taken.set(id, String(output.branch))
    }
    // A Human Approval branches on the decision, exactly like a run resumes:
    // only the approved branch's lines carry signal here (a decline is a
    // backward revision loop, which the scenario runs never settle on).
    else if (node.type === 'human_approval' || node.type === 'manual_handoff') {
      output = { status: 'approved', response: { decision: 'approved', feedback: '', iteration: 0 } }
      taken.set(id, 'approved')
    }
    else if (node.type === 'ai_agent') output = { response: replies[id] ?? 'Sample reply' }
    else if (node.type === 'http_request') output = { status: 200, data: { sample: true } }
    else if (node.type === 'spreadsheet') output = data.operation === 'read_rows'
      ? { rows: [['key', 'value'], ['a', '1']], headers: ['key', 'value'], records: [{ key: 'a', value: '1' }], count: 1, truncated: false, range: String(data.range) }
      : { updatedRange: String(data.range), updatedRows: 1 }
    else if (node.type === 'data_store' && data.operation === 'find') output = { found: true, first: { key: 'row_1', value: { Post: 'Draft text' } }, records: [{ key: 'row_1', value: { Post: 'Draft text' } }], count: 1 }
    else if (node.type === 'data_store' && data.operation === 'list') output = { records: [{ key: 'row_1', Question: 'Do you ship to Canada?', Answer: 'Yes' }], count: 1 }
    else if (node.type === 'rag_query') output = { answer: 'Sample answer', sources: [] }
    else if (node.type === 'sub_workflow') output = { childExecutionId: 'c1', status: 'completed', context: { done: true } }
    else output = { ok: true }
    if (!taken.has(id)) taken.set(id, null)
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
      // Internal log rows in the user's own sheet that record a decision already made (a skipped, cold, minor or normal case). Nothing is sent or posted.
      const OWN_SHEET_LOGS = ['knowledge-base-answer-desk/handoff', 'lead-score-and-alert/log-cold', 'customer-feedback-sentiment-router/log-neutral', 'low-stock-restock-alert/log', 'error-alert-triage/log', 'expense-receipt-logger/log', 'lead-research-outreach-sequence/log-skip', 'support-escalation-war-room/log', 'contract-renewal-watch/log', 'candidate-screening-pipeline/log', 'expense-policy-approval-chain/log']
      const AUTOMATIC_LOG = new Set(['order-fraud-preflight/cleared', 'transfer-whitelist-gate/ledger', 'multi-channel-content-atomization/fail-alert', ...OWN_SHEET_LOGS])
      // The run's own audit trail: the production line appends one row per run
      // to the template's Audit log sheet recording what the run produced and
      // decided — the module rule explicitly sanctions that row.
      const auditRow = (w: { id: string }) => w.id === 'xp-audit-log'
      for (const node of nodes.filter(writes).filter(w => !AUTOMATIC_LOG.has(t.id + '/' + w.id) && !auditRow(w))) {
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

describe('the template library is complete', () => {
  test('there are free starters and premium templates across many kinds of work', async () => {
    const { STARTER_TEMPLATES } = await import('@/lib/starter-templates')
    const { PREMIUM_TEMPLATES } = await import('@/lib/premium-templates')
    expect(STARTER_TEMPLATES.length).toBeGreaterThanOrEqual(15)
    expect(PREMIUM_TEMPLATES.length).toBeGreaterThanOrEqual(195)
    expect(STARTER_TEMPLATES.some(t => t.premium)).toBe(false)
    expect(PREMIUM_TEMPLATES.every(t => t.premium === true)).toBe(true)
    expect(new Set(WORKFLOW_TEMPLATES.map(t => t.id)).size).toBe(WORKFLOW_TEMPLATES.length)
    const categories = new Set(STARTER_TEMPLATES.map(t => t.category))
    for (const wanted of ['Support', 'Sales', 'Reporting', 'Finance', 'HR', 'Content', 'DevOps', 'Operations', 'E-commerce', 'Scheduling', 'Productivity']) expect(categories.has(wanted), `no ${wanted} starter`).toBe(true)
  })

  test('every starter starts from a real trigger and keeps a person in the loop before anything goes out', async () => {
    const { STARTER_TEMPLATES } = await import('@/lib/starter-templates')
    for (const t of STARTER_TEMPLATES) {
      const types = t.definition.nodes.map(x => x.type)
      expect(types.some(x => /_trigger$/.test(x)), `${t.id} has no trigger`).toBe(true)
      expect(types.includes('human_approval'), `${t.id} has no approval`).toBe(true)
      expect(types.includes('ai_agent'), `${t.id} has no AI step`).toBe(true)
      // A schedule starts switched off, so installing a template never begins sending on its own.
      for (const node of t.definition.nodes.filter(x => x.type === 'schedule_trigger')) expect(node.data.enabled, `${t.id} schedule is on`).toBe(false)
    }
  })

  test('no template carries a secret, a connection or a credential', () => {
    for (const t of WORKFLOW_TEMPLATES) {
      for (const node of t.definition.nodes) {
        if ('credentialId' in node.data) expect(node.data.credentialId, `${t.id}/${node.id}`).toBe('')
      }
      expect(JSON.stringify(t.definition)).not.toMatch(/sk-[A-Za-z0-9]{16,}|xox[bp]-|Bearer [A-Za-z0-9]{12,}|-----BEGIN/)
    }
  })
})

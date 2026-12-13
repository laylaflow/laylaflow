/**
 * What the gallery shows for every template: name, description, category, the
 * "Needs" line and a small preview. No steps. Safe in the browser bundle.
 *
 * The built-in template records have been removed. Keep the catalog types,
 * derivation logic and public exports stable for the existing gallery/API.
 */
import { STARTER_TEMPLATES } from '@/lib/starter-templates'
import { catalogShape, describeSetupItem, templateSetup } from '@/lib/template-insert'

export interface TemplateCatalogEntry {
  id: string
  name: string
  description: string
  category: string
  premium: boolean
  nodeCount: number
  edgeCount: number
  /** Types of the first five steps, for the colored dots on the card. */
  nodeTypes: string[]
  /** What the user still has to connect, already worded for display. */
  needs: string[]
}

type PremiumEntry = Omit<TemplateCatalogEntry, 'premium'>

export const PREMIUM_CATALOG: PremiumEntry[] = [
  {
    "id": "incident-triage-root-cause",
    "name": "Incident triage → AI root-cause analysis",
    "description": "Error webhook (Sentry, PagerDuty or your own) → reads your runbook sheet → AI proposes a root cause and fix → you approve → posts to Slack and logs the incident in your sheet.",
    "category": "DevOps",
    "nodeCount": 33,
    "edgeCount": 42,
    "nodeTypes": [
      "webhook_trigger",
      "spreadsheet",
      "ai_agent",
      "human_approval",
      "slack_message"
    ],
    "needs": [
      "AI provider key (9 steps)",
      "Slack connection (2 steps)",
      "Gmail connection (2 steps)",
      "Google Sheets connection (7 steps)",
      "Spreadsheet and range (7 steps)"
    ]
  },
  {
    "id": "security-preflight-monitor",
    "name": "Security pre-flight on PR",
    "description": "GitHub PR webhook (with \"repository\" and \"pull_request\" fields) → reads the changed files through your GitHub connection (private repositories work) → AI security review → you approve → posts it as a comment on the pull request and to Slack, and logs it in your Security reviews sheet.",
    "category": "Security",
    "nodeCount": 34,
    "edgeCount": 44,
    "nodeTypes": [
      "webhook_trigger",
      "github",
      "ai_agent",
      "human_approval",
      "github"
    ],
    "needs": [
      "AI provider key (9 steps)",
      "Slack connection (2 steps)",
      "Gmail connection (2 steps)",
      "GitHub connection (2 steps)",
      "Google Sheets connection (6 steps)",
      "Spreadsheet and range (6 steps)"
    ]
  },
  {
    "id": "cloud-budget-guardrail",
    "name": "Cloud LLM cost spike alert",
    "description": "Scheduled daily run (off until you enable it) → reads your LLM usage sheet (date, provider, cost) → AI compares the latest day to the recent average → a spike over 20% goes through an approval, then alerts Slack and is logged in your Cost alerts sheet. The AI does the arithmetic, so spot-check the first few runs.",
    "category": "DevOps",
    "nodeCount": 35,
    "edgeCount": 44,
    "nodeTypes": [
      "schedule_trigger",
      "spreadsheet",
      "ai_agent",
      "mapper",
      "condition"
    ],
    "needs": [
      "AI provider key (9 steps)",
      "Slack connection (2 steps)",
      "Gmail connection (2 steps)",
      "Google Sheets connection (7 steps)",
      "Spreadsheet and range (7 steps)"
    ]
  },
  {
    "id": "receipt-invoice-extraction",
    "name": "Receipt / invoice extraction pipeline",
    "description": "Webhook with the invoice or receipt text → AI extracts vendor, invoice number, tax ID and totals → checks that subtotal plus tax equals the total → you approve → adds the row to your Expenses sheet, or flags the mismatch in Slack and your Needs review sheet.",
    "category": "Finance",
    "nodeCount": 35,
    "edgeCount": 46,
    "nodeTypes": [
      "webhook_trigger",
      "ai_agent",
      "mapper",
      "condition",
      "human_approval"
    ],
    "needs": [
      "AI provider key (8 steps)",
      "Slack connection (2 steps)",
      "Gmail connection (2 steps)",
      "Google Sheets connection (7 steps)",
      "Spreadsheet and range (7 steps)"
    ]
  },
  {
    "id": "vendor-payment-approval",
    "name": "Vendor payment approval & fraud check",
    "description": "New vendor invoice webhook (with an \"amount\" field) → checks it against your purchase orders and payment queue sheets → AI fraud check → a human always approves first: Finance for invoices under $1k with low risk, the CFO for everything else → adds the approved invoice to your Payment queue sheet for payment. Nothing is paid by the workflow itself.",
    "category": "Finance",
    "nodeCount": 37,
    "edgeCount": 47,
    "nodeTypes": [
      "webhook_trigger",
      "spreadsheet",
      "spreadsheet",
      "ai_agent",
      "mapper"
    ],
    "needs": [
      "AI provider key (10 steps)",
      "Slack connection",
      "Gmail connection (2 steps)",
      "Google Sheets connection (8 steps)",
      "Spreadsheet and range (8 steps)"
    ]
  },
  {
    "id": "ai-lead-scoring-routing",
    "name": "AI-enriched lead scoring & routing",
    "description": "Form or website webhook → reads your scoring rules from a sheet → AI scores the lead → you approve → logs it in your leads sheet and alerts a rep in Slack when it is hot.",
    "category": "Sales",
    "nodeCount": 37,
    "edgeCount": 48,
    "nodeTypes": [
      "webhook_trigger",
      "spreadsheet",
      "ai_agent",
      "mapper",
      "condition"
    ],
    "needs": [
      "AI provider key (9 steps)",
      "Slack connection (2 steps)",
      "Gmail connection (2 steps)",
      "Google Sheets connection (8 steps)",
      "Spreadsheet and range (8 steps)"
    ]
  },
  {
    "id": "autonomous-inbound-sales-sdr",
    "name": "Inbound sales reply assistant",
    "description": "Inbound sales email webhook (with from, subject and body fields) → searches your knowledge base and reads your Sales info sheet (plans, pricing, booking link, sign-off) → AI drafts a reply using only those → you approve → sends it and logs it in your Sales replies sheet.",
    "category": "Sales",
    "nodeCount": 36,
    "edgeCount": 44,
    "nodeTypes": [
      "webhook_trigger",
      "rag_query",
      "spreadsheet",
      "ai_agent",
      "human_approval"
    ],
    "needs": [
      "AI provider key (11 steps)",
      "Slack connection",
      "Gmail connection (3 steps)",
      "Google Sheets connection (7 steps)",
      "Spreadsheet and range (7 steps)"
    ]
  },
  {
    "id": "churn-warning-account-health",
    "name": "Churn warning & account health monitor",
    "description": "Scheduled daily run (off until you enable it) → reads your Account usage and Payment failures sheets → AI flags the accounts at high risk of churning → you approve → alerts your account managers in Slack and adds the summary to your Churn watch sheet (your task list). One run covers all accounts in the sheets.",
    "category": "Sales",
    "nodeCount": 36,
    "edgeCount": 47,
    "nodeTypes": [
      "schedule_trigger",
      "spreadsheet",
      "spreadsheet",
      "ai_agent",
      "mapper"
    ],
    "needs": [
      "AI provider key (9 steps)",
      "Slack connection (2 steps)",
      "Gmail connection (2 steps)",
      "Google Sheets connection (8 steps)",
      "Spreadsheet and range (8 steps)"
    ]
  },
  {
    "id": "multi-channel-content-atomization",
    "name": "Multi-channel content atomization (v2)",
    "description": "Webhook → guardrail (non-empty check) → AI extracts insights → retrieves brand voice → routes to LinkedIn/X/email → drafts + fetches a visual → approve/reject loop (rejected → re-draft with feedback, max 3 iterations) → Data Store insert (status: approved) → publish via connector → Data Store update (status: published). onError → Slack alert.",
    "category": "Marketing",
    "nodeCount": 48,
    "edgeCount": 60,
    "nodeTypes": [
      "webhook_trigger",
      "condition",
      "ai_agent",
      "rag_query",
      "router"
    ],
    "needs": [
      "AI provider key (12 steps)",
      "Slack connection (2 steps)",
      "App connection (2 steps)",
      "Gmail connection (3 steps)",
      "Email recipient",
      "Google Sheets connection (5 steps)",
      "Spreadsheet and range (5 steps)"
    ]
  },
  {
    "id": "seo-competitor-intelligence",
    "name": "SEO & competitor intelligence monitor",
    "description": "Scheduled weekly run (off until you enable it) → fetches up to three competitor pages (you enter the page addresses) → reads last week's notes from your Competitor log sheet → AI summarizes pricing, features and messaging and what changed → you approve → emails the report and adds this week's summary to the log.",
    "category": "Marketing",
    "nodeCount": 38,
    "edgeCount": 50,
    "nodeTypes": [
      "schedule_trigger",
      "http_request",
      "http_request",
      "http_request",
      "spreadsheet"
    ],
    "needs": [
      "AI provider key (11 steps)",
      "Slack connection",
      "Gmail connection (3 steps)",
      "Email recipient",
      "Google Sheets connection (7 steps)",
      "Spreadsheet and range (7 steps)",
      "3 request URLs"
    ]
  },
  {
    "id": "smart-ticket-triage-escalation",
    "name": "Smart ticket triage & dynamic escalation",
    "description": "Zendesk ticket webhook (with \"ticket_id\", \"email\", \"subject\" and \"body\" fields) → reads your VIP customers sheet → AI rates sentiment and category → routes to a docs answer, a standard reply or a tier-3 escalation → every route waits for your approval, then goes to your Ticket queue sheet and is added to the Zendesk ticket as an internal note with tags (escalations also set the priority to high and alert Slack). Nothing is sent to the customer by the workflow: only agents see the notes.",
    "category": "Support",
    "nodeCount": 46,
    "edgeCount": 62,
    "nodeTypes": [
      "webhook_trigger",
      "spreadsheet",
      "ai_agent",
      "mapper",
      "router"
    ],
    "needs": [
      "AI provider key (12 steps)",
      "Slack connection (2 steps)",
      "Gmail connection (2 steps)",
      "Zendesk connection and subdomain (3 steps)",
      "Google Sheets connection (9 steps)",
      "Spreadsheet and range (9 steps)"
    ]
  },
  {
    "id": "knowledge-base-auto-updater",
    "name": "Knowledge base update proposals",
    "description": "Resolved Slack thread or closed issue webhook (with \"title\" and \"resolution\") → reads your KB proposals sheet → AI writes an FAQ entry and skips it if the question is already covered → you approve → adds the entry to your KB proposals sheet for your docs owner to publish.",
    "category": "Support",
    "nodeCount": 34,
    "edgeCount": 42,
    "nodeTypes": [
      "webhook_trigger",
      "spreadsheet",
      "ai_agent",
      "mapper",
      "condition"
    ],
    "needs": [
      "AI provider key (9 steps)",
      "Slack connection",
      "Gmail connection (2 steps)",
      "Google Sheets connection (7 steps)",
      "Spreadsheet and range (7 steps)"
    ]
  },
  {
    "id": "abandoned-cart-recovery",
    "name": "Abandoned cart recovery",
    "description": "Cart-abandoned webhook (with the customer's \"email\") → reads your Offer sheet and Do not email list → AI writes the recovery email using your real discount code, and skips people on the list → you approve → sends it and logs it in your Recovery log sheet.",
    "category": "E-commerce",
    "nodeCount": 38,
    "edgeCount": 46,
    "nodeTypes": [
      "webhook_trigger",
      "spreadsheet",
      "spreadsheet",
      "ai_agent",
      "mapper"
    ],
    "needs": [
      "AI provider key (11 steps)",
      "Slack connection",
      "Gmail connection (3 steps)",
      "Google Sheets connection (8 steps)",
      "Spreadsheet and range (8 steps)"
    ]
  },
  {
    "id": "order-fraud-preflight",
    "name": "Order fraud pre-flight",
    "description": "New order webhook → reads your order history sheet → AI checks fraud signals → low-risk orders are logged as cleared in your Orders cleared sheet automatically, high-risk orders wait for your approval, then alert Slack and go to your Orders held sheet. The workflow does not ship or cancel anything.",
    "category": "E-commerce",
    "nodeCount": 37,
    "edgeCount": 46,
    "nodeTypes": [
      "webhook_trigger",
      "spreadsheet",
      "ai_agent",
      "mapper",
      "condition"
    ],
    "needs": [
      "AI provider key (10 steps)",
      "Slack connection (2 steps)",
      "Gmail connection (2 steps)",
      "Google Sheets connection (8 steps)",
      "Spreadsheet and range (8 steps)"
    ]
  },
  {
    "id": "product-review-summarization",
    "name": "Product review summarization",
    "description": "Reads the reviews in your sheet (put the reviews to summarize on one tab) → AI summarizes sentiment and top issues → you approve → posts the digest to Slack and emails the store manager. Run it daily from the workflow schedule.",
    "category": "E-commerce",
    "nodeCount": 33,
    "edgeCount": 42,
    "nodeTypes": [
      "schedule_trigger",
      "spreadsheet",
      "ai_agent",
      "human_approval",
      "slack_message"
    ],
    "needs": [
      "AI provider key (9 steps)",
      "Slack connection (2 steps)",
      "Gmail connection (3 steps)",
      "Email recipient",
      "Google Sheets connection (6 steps)",
      "Spreadsheet and range (6 steps)"
    ]
  },
  {
    "id": "low-inventory-alert",
    "name": "Low-inventory prediction alert",
    "description": "Scheduled daily run (off until you enable it) → reads your Inventory sheet (SKU, stock, recent sales) → AI predicts which SKUs run out within 7 days → if any are critical, you approve, then the buyer is alerted in Slack and it is logged in your Stock alerts sheet. The AI does the arithmetic, so spot-check the first runs.",
    "category": "E-commerce",
    "nodeCount": 35,
    "edgeCount": 44,
    "nodeTypes": [
      "schedule_trigger",
      "spreadsheet",
      "ai_agent",
      "mapper",
      "condition"
    ],
    "needs": [
      "AI provider key (9 steps)",
      "Slack connection (2 steps)",
      "Gmail connection (2 steps)",
      "Google Sheets connection (7 steps)",
      "Spreadsheet and range (7 steps)"
    ]
  },
  {
    "id": "ai-resume-screening-ranking",
    "name": "AI resume screening & ranking",
    "description": "Application webhook (with \"name\", \"email\", \"job_title\" and \"resume_text\") → reads your Job descriptions sheet → AI scores fit against the role's requirements and summarizes skills → a recruiter approves → adds the candidate to your Candidates sheet. The AI ranks, a person decides: it never rejects anyone.",
    "category": "HR",
    "nodeCount": 33,
    "edgeCount": 41,
    "nodeTypes": [
      "webhook_trigger",
      "spreadsheet",
      "ai_agent",
      "mapper",
      "human_approval"
    ],
    "needs": [
      "AI provider key (9 steps)",
      "Slack connection",
      "Gmail connection (2 steps)",
      "Google Sheets connection (7 steps)",
      "Spreadsheet and range (7 steps)"
    ]
  },
  {
    "id": "interview-scheduling-automation",
    "name": "Interview scheduling automation",
    "description": "Candidate reply webhook (with \"email\" and \"message\") → reads your Interviewer availability sheet (interviewer, date, start, end, timezone) → AI finds the earliest overlap → you approve → creates the Google Calendar event and invites the candidate, emails them a confirmation and logs it in your Interviews sheet. The AI converts the date and time in your sheet into the event time, so check the time shown in the approval before approving. If there is no overlap, the run ends without sending anything.",
    "category": "HR",
    "nodeCount": 37,
    "edgeCount": 46,
    "nodeTypes": [
      "webhook_trigger",
      "spreadsheet",
      "ai_agent",
      "mapper",
      "condition"
    ],
    "needs": [
      "AI provider key (10 steps)",
      "Slack connection",
      "Gmail connection (3 steps)",
      "Google Calendar connection",
      "Google Sheets connection (7 steps)",
      "Spreadsheet and range (7 steps)"
    ]
  },
  {
    "id": "onboarding-checklist-generator",
    "name": "Onboarding checklist generator",
    "description": "New hire webhook (with \"name\", \"role\", \"team\" and \"seniority\") → reads your Onboarding standards sheet → AI builds a role-specific checklist from your own standard tasks → you approve → adds it to your Onboarding tasks sheet and tells People Ops in Slack. One row per hire.",
    "category": "HR",
    "nodeCount": 33,
    "edgeCount": 42,
    "nodeTypes": [
      "webhook_trigger",
      "spreadsheet",
      "ai_agent",
      "human_approval",
      "spreadsheet"
    ],
    "needs": [
      "AI provider key (9 steps)",
      "Slack connection (2 steps)",
      "Gmail connection (2 steps)",
      "Google Sheets connection (7 steps)",
      "Spreadsheet and range (7 steps)"
    ]
  },
  {
    "id": "employee-offboarding-workflow",
    "name": "Employee offboarding workflow",
    "description": "Termination webhook (with \"name\", \"role\", \"team\" and \"last_day\") → reads your Offboarding standards sheet → AI builds the checklist (access to revoke, assets to recover, knowledge transfer, exit interview) → you approve → adds it to your Offboarding tasks sheet and notifies IT in Slack. The workflow does not revoke any access itself.",
    "category": "HR",
    "nodeCount": 33,
    "edgeCount": 42,
    "nodeTypes": [
      "webhook_trigger",
      "spreadsheet",
      "ai_agent",
      "human_approval",
      "spreadsheet"
    ],
    "needs": [
      "AI provider key (9 steps)",
      "Slack connection (2 steps)",
      "Gmail connection (2 steps)",
      "Google Sheets connection (7 steps)",
      "Spreadsheet and range (7 steps)"
    ]
  },
  {
    "id": "lead-ad-to-crm-alert",
    "name": "Lead ad → CRM + sales rep alert",
    "description": "Facebook/Instagram lead ad webhook → AI classifies the lead (hot, warm, cold) and extracts key fields → routes hot leads to immediate Slack + email alert, warm leads to email follow-up, cold leads to your CRM sheet → all with approval.",
    "category": "Sales",
    "nodeCount": 37,
    "edgeCount": 50,
    "nodeTypes": [
      "webhook_trigger",
      "ai_agent",
      "mapper",
      "router",
      "human_approval"
    ],
    "needs": [
      "AI provider key (8 steps)",
      "Slack connection (2 steps)",
      "Gmail connection (4 steps)",
      "Email recipient",
      "Google Sheets connection (6 steps)",
      "Spreadsheet and range (6 steps)"
    ]
  },
  {
    "id": "ai-lead-enrichment-scorer",
    "name": "AI lead enrichment + company scorer",
    "description": "New lead webhook → AI enriches with company size estimate, industry, and buying signal score → you approve → logs the enriched lead to your CRM sheet and notifies the team in Slack.",
    "category": "Sales",
    "nodeCount": 32,
    "edgeCount": 41,
    "nodeTypes": [
      "webhook_trigger",
      "ai_agent",
      "mapper",
      "human_approval",
      "spreadsheet"
    ],
    "needs": [
      "AI provider key (8 steps)",
      "Slack connection (2 steps)",
      "Gmail connection (2 steps)",
      "Google Sheets connection (6 steps)",
      "Spreadsheet and range (6 steps)"
    ]
  },
  {
    "id": "calendar-no-show-rescheduler",
    "name": "Calendar no-show → auto reschedule",
    "description": "Meeting no-show webhook → AI generates a polite reschedule message → you approve → sends the email and logs the no-show in your sheet.",
    "category": "Sales",
    "nodeCount": 33,
    "edgeCount": 41,
    "nodeTypes": [
      "webhook_trigger",
      "ai_agent",
      "mapper",
      "human_approval",
      "gmail_send"
    ],
    "needs": [
      "AI provider key (9 steps)",
      "Slack connection",
      "Gmail connection (3 steps)",
      "Google Sheets connection (6 steps)",
      "Spreadsheet and range (6 steps)"
    ]
  },
  {
    "id": "stale-deal-follow-up-nudge",
    "name": "Stale deal → 7-day follow-up nudge",
    "description": "Manual trigger with stale deals from your sheet → AI prioritizes and drafts follow-up messages → you approve → sends email follow-ups and logs the nudge in Slack.",
    "category": "Sales",
    "nodeCount": 34,
    "edgeCount": 43,
    "nodeTypes": [
      "manual_trigger",
      "ai_agent",
      "mapper",
      "human_approval",
      "gmail_send"
    ],
    "needs": [
      "AI provider key (9 steps)",
      "Slack connection (2 steps)",
      "Gmail connection (3 steps)",
      "Email recipient",
      "Google Sheets connection (6 steps)",
      "Spreadsheet and range (6 steps)"
    ]
  },
  {
    "id": "linkedin-icebreaker-draft",
    "name": "LinkedIn connection → icebreaker draft",
    "description": "New LinkedIn connection webhook → AI generates a personalized icebreaker message based on their profile → you approve → sends the draft to your email for review before sending on LinkedIn.",
    "category": "Sales",
    "nodeCount": 31,
    "edgeCount": 39,
    "nodeTypes": [
      "webhook_trigger",
      "ai_agent",
      "mapper",
      "human_approval",
      "gmail_send"
    ],
    "needs": [
      "AI provider key (8 steps)",
      "Slack connection",
      "Gmail connection (3 steps)",
      "Email recipient",
      "Google Sheets connection (5 steps)",
      "Spreadsheet and range (5 steps)"
    ]
  },
  {
    "id": "competitor-pricing-monitor",
    "name": "Competitor pricing page monitor",
    "description": "Manual trigger with competitor pricing page content → AI compares to your previous snapshot and detects price changes → you approve → alerts your team in Slack and logs the change.",
    "category": "Sales",
    "nodeCount": 32,
    "edgeCount": 41,
    "nodeTypes": [
      "manual_trigger",
      "ai_agent",
      "mapper",
      "human_approval",
      "slack_message"
    ],
    "needs": [
      "AI provider key (8 steps)",
      "Slack connection (2 steps)",
      "Gmail connection (2 steps)",
      "Google Sheets connection (6 steps)",
      "Spreadsheet and range (6 steps)"
    ]
  },
  {
    "id": "proposal-follow-up-sequence",
    "name": "Proposal sent → 48h follow-up",
    "description": "Proposal-sent webhook → waits 48 hours → AI generates a follow-up message checking if they have questions → you approve → sends the email and logs the follow-up.",
    "category": "Sales",
    "nodeCount": 34,
    "edgeCount": 42,
    "nodeTypes": [
      "webhook_trigger",
      "delay",
      "ai_agent",
      "mapper",
      "human_approval"
    ],
    "needs": [
      "AI provider key (9 steps)",
      "Slack connection",
      "Gmail connection (3 steps)",
      "Google Sheets connection (6 steps)",
      "Spreadsheet and range (6 steps)"
    ]
  },
  {
    "id": "closed-won-celebration",
    "name": "Closed-won → Slack celebration + onboarding",
    "description": "Deal closed-won webhook → AI generates a celebration message and onboarding checklist → you approve → posts celebration in Slack and emails the customer with next steps.",
    "category": "Sales",
    "nodeCount": 34,
    "edgeCount": 43,
    "nodeTypes": [
      "webhook_trigger",
      "ai_agent",
      "mapper",
      "human_approval",
      "slack_message"
    ],
    "needs": [
      "AI provider key (9 steps)",
      "Slack connection (2 steps)",
      "Gmail connection (3 steps)",
      "Google Sheets connection (6 steps)",
      "Spreadsheet and range (6 steps)"
    ]
  },
  {
    "id": "inbound-email-lead-extractor",
    "name": "Inbound email → CRM lead extractor",
    "description": "Forward an inbound email to a webhook → AI extracts the lead name, email, company, and inquiry → you approve → logs the lead in your CRM sheet and notifies the team in Slack.",
    "category": "Sales",
    "nodeCount": 32,
    "edgeCount": 41,
    "nodeTypes": [
      "webhook_trigger",
      "ai_agent",
      "mapper",
      "human_approval",
      "spreadsheet"
    ],
    "needs": [
      "AI provider key (8 steps)",
      "Slack connection (2 steps)",
      "Gmail connection (2 steps)",
      "Google Sheets connection (6 steps)",
      "Spreadsheet and range (6 steps)"
    ]
  },
  {
    "id": "cold-outreach-sentiment-classifier",
    "name": "Cold outreach reply → sentiment classifier",
    "description": "Cold outreach reply webhook → AI classifies the reply sentiment (interested, not interested, needs more info) → routes interested leads to immediate follow-up, logs the classification in your sheet.",
    "category": "Sales",
    "nodeCount": 36,
    "edgeCount": 48,
    "nodeTypes": [
      "webhook_trigger",
      "ai_agent",
      "mapper",
      "router",
      "human_approval"
    ],
    "needs": [
      "AI provider key (9 steps)",
      "Slack connection",
      "Gmail connection (3 steps)",
      "Google Sheets connection (7 steps)",
      "Spreadsheet and range (7 steps)"
    ]
  },
  {
    "id": "tiktok-trend-daily-digest",
    "name": "TikTok trend → daily digest email",
    "description": "Manual trigger with trending hashtags and video titles → AI generates a trend digest with 3 actionable insights → you approve → emails the digest to your marketing team and logs it.",
    "category": "Marketing",
    "nodeCount": 33,
    "edgeCount": 41,
    "nodeTypes": [
      "manual_trigger",
      "ai_agent",
      "mapper",
      "human_approval",
      "gmail_send"
    ],
    "needs": [
      "AI provider key (9 steps)",
      "Slack connection",
      "Gmail connection (3 steps)",
      "Google Sheets connection (6 steps)",
      "Spreadsheet and range (6 steps)"
    ]
  },
  {
    "id": "blog-to-newsletter-draft",
    "name": "Blog post → newsletter draft",
    "description": "Paste a blog post URL or text → AI generates a newsletter draft with subject line, preview text, and body → you approve → emails the draft to yourself for review.",
    "category": "Marketing",
    "nodeCount": 31,
    "edgeCount": 39,
    "nodeTypes": [
      "manual_trigger",
      "ai_agent",
      "mapper",
      "human_approval",
      "gmail_send"
    ],
    "needs": [
      "AI provider key (8 steps)",
      "Slack connection",
      "Gmail connection (3 steps)",
      "Email recipient",
      "Google Sheets connection (5 steps)",
      "Spreadsheet and range (5 steps)"
    ]
  },
  {
    "id": "ad-spend-spike-auto-pauser",
    "name": "Ad spend spike → auto-pauser alert",
    "description": "Ad spend webhook (daily spend report) → AI analyzes if spend spiked beyond normal → you approve → alerts your team in Slack with a recommendation to pause or adjust budgets.",
    "category": "Marketing",
    "nodeCount": 33,
    "edgeCount": 42,
    "nodeTypes": [
      "webhook_trigger",
      "ai_agent",
      "mapper",
      "condition",
      "human_approval"
    ],
    "needs": [
      "AI provider key (8 steps)",
      "Slack connection (2 steps)",
      "Gmail connection (2 steps)",
      "Google Sheets connection (6 steps)",
      "Spreadsheet and range (6 steps)"
    ]
  },
  {
    "id": "brand-mention-alert",
    "name": "Brand mention → alert (Reddit + X)",
    "description": "Social mention webhook (from Reddit search or X search) → AI classifies the mention as positive, negative, or neutral and assesses urgency → you approve → alerts your team in Slack with the classification and link.",
    "category": "Marketing",
    "nodeCount": 32,
    "edgeCount": 41,
    "nodeTypes": [
      "webhook_trigger",
      "ai_agent",
      "mapper",
      "human_approval",
      "slack_message"
    ],
    "needs": [
      "AI provider key (8 steps)",
      "Slack connection (2 steps)",
      "Gmail connection (2 steps)",
      "Google Sheets connection (6 steps)",
      "Spreadsheet and range (6 steps)"
    ]
  },
  {
    "id": "webinar-registration-reminders",
    "name": "Webinar registration → reminder sequence",
    "description": "Webinar registration webhook → sends an immediate WhatsApp confirmation → waits 24 hours → sends an email reminder with the webinar link → logs both. Run this on each new registration.",
    "category": "Marketing",
    "nodeCount": 36,
    "edgeCount": 45,
    "nodeTypes": [
      "webhook_trigger",
      "set_variable",
      "human_approval",
      "whatsapp_message",
      "delay"
    ],
    "needs": [
      "AI provider key (8 steps)",
      "Slack connection",
      "Twilio (WhatsApp) connection",
      "Gmail connection (3 steps)",
      "Google Sheets connection (6 steps)",
      "Spreadsheet and range (6 steps)"
    ]
  },
  {
    "id": "podcast-to-show-notes",
    "name": "Podcast → show notes + script",
    "description": "Paste a podcast transcript → AI generates show notes (summary, key takeaways, timestamps) and a short audiogram script → you approve → emails the show notes to yourself for posting.",
    "category": "Marketing",
    "nodeCount": 31,
    "edgeCount": 39,
    "nodeTypes": [
      "manual_trigger",
      "ai_agent",
      "mapper",
      "human_approval",
      "gmail_send"
    ],
    "needs": [
      "AI provider key (8 steps)",
      "Slack connection",
      "Gmail connection (3 steps)",
      "Email recipient",
      "Google Sheets connection (5 steps)",
      "Spreadsheet and range (5 steps)"
    ]
  },
  {
    "id": "competitor-social-analyzer",
    "name": "Competitor social post → analyzer",
    "description": "Paste a competitor social media post → AI analyzes the content strategy, tone, and engagement tactics → you approve → sends the analysis to your marketing team in Slack.",
    "category": "Marketing",
    "nodeCount": 31,
    "edgeCount": 39,
    "nodeTypes": [
      "manual_trigger",
      "ai_agent",
      "mapper",
      "human_approval",
      "slack_message"
    ],
    "needs": [
      "AI provider key (8 steps)",
      "Slack connection (2 steps)",
      "Gmail connection (2 steps)",
      "Google Sheets connection (5 steps)",
      "Spreadsheet and range (5 steps)"
    ]
  },
  {
    "id": "utm-link-generator",
    "name": "UTM link generator + campaign log",
    "description": "Manual trigger with campaign details → AI generates a properly formatted UTM link → you approve → logs the campaign in your tracking sheet and emails the link to your team.",
    "category": "Marketing",
    "nodeCount": 30,
    "edgeCount": 39,
    "nodeTypes": [
      "manual_trigger",
      "set_variable",
      "human_approval",
      "spreadsheet",
      "gmail_send"
    ],
    "needs": [
      "AI provider key (6 steps)",
      "Slack connection",
      "Gmail connection (3 steps)",
      "Google Sheets connection (6 steps)",
      "Spreadsheet and range (6 steps)"
    ]
  },
  {
    "id": "content-calendar-deadline-reminder",
    "name": "Content calendar → deadline reminder",
    "description": "Manual trigger with upcoming content deadlines → AI generates a reminder message for each writer/designer → you approve → sends reminders via email and logs the notification.",
    "category": "Marketing",
    "nodeCount": 33,
    "edgeCount": 41,
    "nodeTypes": [
      "manual_trigger",
      "ai_agent",
      "mapper",
      "human_approval",
      "gmail_send"
    ],
    "needs": [
      "AI provider key (9 steps)",
      "Slack connection",
      "Gmail connection (3 steps)",
      "Email recipient",
      "Google Sheets connection (6 steps)",
      "Spreadsheet and range (6 steps)"
    ]
  },
  {
    "id": "seo-keyword-brief-generator",
    "name": "SEO keyword → content brief",
    "description": "Manual trigger with target keywords and search intent → AI generates a content brief with title, H2 headings, word count, and related keywords → you approve → emails the brief to your content team.",
    "category": "Marketing",
    "nodeCount": 31,
    "edgeCount": 39,
    "nodeTypes": [
      "manual_trigger",
      "ai_agent",
      "mapper",
      "human_approval",
      "gmail_send"
    ],
    "needs": [
      "AI provider key (8 steps)",
      "Slack connection",
      "Gmail connection (3 steps)",
      "Google Sheets connection (5 steps)",
      "Spreadsheet and range (5 steps)"
    ]
  },
  {
    "id": "low-inventory-supplier-alert",
    "name": "Low inventory → supplier PO draft",
    "description": "Low-stock webhook (from Shopify or your sheet) → AI drafts a purchase order email to your supplier with the items that need reordering → you approve → sends the email and logs the PO.",
    "category": "E-commerce",
    "nodeCount": 35,
    "edgeCount": 43,
    "nodeTypes": [
      "webhook_trigger",
      "integration_action",
      "ai_agent",
      "mapper",
      "human_approval"
    ],
    "needs": [
      "AI provider key (10 steps)",
      "Slack connection",
      "App connection",
      "Gmail connection (3 steps)",
      "Google Sheets connection (6 steps)",
      "Spreadsheet and range (6 steps)"
    ]
  },
  {
    "id": "post-delivery-review-request",
    "name": "Post-delivery → review request",
    "description": "Order delivered webhook → AI generates a personalized review request email → you approve → sends the email to the customer and logs the request. If they reply negatively, route to support.",
    "category": "E-commerce",
    "nodeCount": 33,
    "edgeCount": 41,
    "nodeTypes": [
      "webhook_trigger",
      "ai_agent",
      "mapper",
      "human_approval",
      "gmail_send"
    ],
    "needs": [
      "AI provider key (9 steps)",
      "Slack connection",
      "Gmail connection (3 steps)",
      "Google Sheets connection (6 steps)",
      "Spreadsheet and range (6 steps)"
    ]
  },
  {
    "id": "order-shipped-tracking-broadcast",
    "name": "Order shipped → tracking link broadcast",
    "description": "Order shipped webhook → formats a WhatsApp and email with the tracking link → you approve → sends both to the customer and logs the shipment.",
    "category": "E-commerce",
    "nodeCount": 35,
    "edgeCount": 45,
    "nodeTypes": [
      "webhook_trigger",
      "integration_action",
      "set_variable",
      "set_variable",
      "human_approval"
    ],
    "needs": [
      "AI provider key (8 steps)",
      "Slack connection",
      "Twilio (WhatsApp) connection",
      "App connection",
      "Gmail connection (3 steps)",
      "Google Sheets connection (6 steps)",
      "Spreadsheet and range (6 steps)"
    ]
  },
  {
    "id": "vip-customer-loyalty-trigger",
    "name": "VIP customer → loyalty gift trigger",
    "description": "High-value order webhook (order above threshold) → AI generates a loyalty gift suggestion and a personal thank-you message → you approve → sends the thank-you email and notifies your team in Slack to arrange the gift.",
    "category": "E-commerce",
    "nodeCount": 34,
    "edgeCount": 43,
    "nodeTypes": [
      "webhook_trigger",
      "ai_agent",
      "mapper",
      "human_approval",
      "gmail_send"
    ],
    "needs": [
      "AI provider key (9 steps)",
      "Slack connection (2 steps)",
      "Gmail connection (3 steps)",
      "Google Sheets connection (6 steps)",
      "Spreadsheet and range (6 steps)"
    ]
  },
  {
    "id": "return-refund-auto-approval",
    "name": "Return/refund → auto-approval + label",
    "description": "Return request webhook → AI classifies the return (auto-approve for low-value, manual review for high-value) → you approve → sends the return instructions email and logs the return.",
    "category": "E-commerce",
    "nodeCount": 33,
    "edgeCount": 41,
    "nodeTypes": [
      "webhook_trigger",
      "ai_agent",
      "mapper",
      "human_approval",
      "gmail_send"
    ],
    "needs": [
      "AI provider key (9 steps)",
      "Slack connection",
      "Gmail connection (3 steps)",
      "Google Sheets connection (6 steps)",
      "Spreadsheet and range (6 steps)"
    ]
  },
  {
    "id": "daily-sales-profit-digest",
    "name": "Daily sales → profit margin digest",
    "description": "Manual trigger with the days sales summary → AI generates a digest with total revenue, top products, and profit margin → you approve → emails the digest to yourself and logs it.",
    "category": "E-commerce",
    "nodeCount": 33,
    "edgeCount": 41,
    "nodeTypes": [
      "manual_trigger",
      "ai_agent",
      "mapper",
      "human_approval",
      "gmail_send"
    ],
    "needs": [
      "AI provider key (9 steps)",
      "Slack connection",
      "Gmail connection (3 steps)",
      "Email recipient",
      "Google Sheets connection (6 steps)",
      "Spreadsheet and range (6 steps)"
    ]
  },
  {
    "id": "support-ticket-sentiment-router",
    "name": "Support ticket → sentiment + urgency router",
    "description": "New support ticket webhook → AI classifies sentiment (angry, neutral, happy) and urgency → routes angry or VIP tickets to immediate Slack alert, others to auto-reply with FAQ → you approve → sends alert or email.",
    "category": "Customer Support",
    "nodeCount": 36,
    "edgeCount": 47,
    "nodeTypes": [
      "webhook_trigger",
      "ai_agent",
      "mapper",
      "condition",
      "human_approval"
    ],
    "needs": [
      "AI provider key (9 steps)",
      "Slack connection (2 steps)",
      "Gmail connection (3 steps)",
      "Google Sheets connection (6 steps)",
      "Spreadsheet and range (6 steps)"
    ]
  },
  {
    "id": "sla-breach-escalation",
    "name": "SLA breach → 30-min warning escalation",
    "description": "SLA warning webhook (ticket approaching breach) → AI generates an escalation message → you approve → alerts the support manager in Slack and logs the escalation.",
    "category": "Customer Support",
    "nodeCount": 32,
    "edgeCount": 41,
    "nodeTypes": [
      "webhook_trigger",
      "ai_agent",
      "mapper",
      "human_approval",
      "slack_message"
    ],
    "needs": [
      "AI provider key (8 steps)",
      "Slack connection (2 steps)",
      "Gmail connection (2 steps)",
      "Google Sheets connection (6 steps)",
      "Spreadsheet and range (6 steps)"
    ]
  },
  {
    "id": "negative-csat-manager-alert",
    "name": "Negative CSAT → manager alert",
    "description": "Low CSAT/NPS score webhook → AI generates a summary and a suggested recovery action → you approve → alerts the customer success manager in Slack and logs the score.",
    "category": "Customer Support",
    "nodeCount": 32,
    "edgeCount": 41,
    "nodeTypes": [
      "webhook_trigger",
      "ai_agent",
      "mapper",
      "human_approval",
      "slack_message"
    ],
    "needs": [
      "AI provider key (8 steps)",
      "Slack connection (2 steps)",
      "Gmail connection (2 steps)",
      "Google Sheets connection (6 steps)",
      "Spreadsheet and range (6 steps)"
    ]
  },
  {
    "id": "inactive-user-churn-checkin",
    "name": "Inactive user → 14-day churn check-in",
    "description": "Inactive user webhook (no login in 14 days) → AI generates a personalized re-engagement email → you approve → sends the email and logs the check-in.",
    "category": "Customer Success",
    "nodeCount": 33,
    "edgeCount": 41,
    "nodeTypes": [
      "webhook_trigger",
      "ai_agent",
      "mapper",
      "human_approval",
      "gmail_send"
    ],
    "needs": [
      "AI provider key (9 steps)",
      "Slack connection",
      "Gmail connection (3 steps)",
      "Google Sheets connection (6 steps)",
      "Spreadsheet and range (6 steps)"
    ]
  },
  {
    "id": "resume-screener-ranker",
    "name": "Resume → AI screener + ranker",
    "description": "Job application webhook (with resume text) → AI scores the candidate against the job description, generates a 3-bullet assessment → you approve → shortlists top candidates by emailing the hiring manager and logging the score.",
    "category": "HR & Recruiting",
    "nodeCount": 33,
    "edgeCount": 42,
    "nodeTypes": [
      "webhook_trigger",
      "ai_agent",
      "mapper",
      "condition",
      "human_approval"
    ],
    "needs": [
      "AI provider key (8 steps)",
      "Slack connection",
      "Gmail connection (3 steps)",
      "Email recipient",
      "Google Sheets connection (6 steps)",
      "Spreadsheet and range (6 steps)"
    ]
  },
  {
    "id": "offer-letter-provisioning",
    "name": "Offer signed → IT + Slack provisioning",
    "description": "Offer-signed webhook → AI generates an IT provisioning checklist and a Slack welcome message → you approve → emails IT and posts in the new hires Slack channel.",
    "category": "HR & Recruiting",
    "nodeCount": 34,
    "edgeCount": 43,
    "nodeTypes": [
      "webhook_trigger",
      "ai_agent",
      "mapper",
      "human_approval",
      "gmail_send"
    ],
    "needs": [
      "AI provider key (9 steps)",
      "Slack connection (2 steps)",
      "Gmail connection (3 steps)",
      "Email recipient",
      "Google Sheets connection (6 steps)",
      "Spreadsheet and range (6 steps)"
    ]
  },
  {
    "id": "property-inquiry-viewing-scheduler",
    "name": "Property inquiry → viewing scheduler",
    "description": "Property inquiry webhook → AI generates a personalized viewing offer message → you approve → sends a WhatsApp message with the viewing link and logs the inquiry.",
    "category": "Real Estate",
    "nodeCount": 34,
    "edgeCount": 43,
    "nodeTypes": [
      "webhook_trigger",
      "ai_agent",
      "mapper",
      "human_approval",
      "whatsapp_message"
    ],
    "needs": [
      "AI provider key (9 steps)",
      "Slack connection",
      "Twilio (WhatsApp) connection",
      "Gmail connection (3 steps)",
      "Google Sheets connection (6 steps)",
      "Spreadsheet and range (6 steps)"
    ]
  },
  {
    "id": "tenant-maintenance-dispatcher",
    "name": "Tenant maintenance → artisan dispatcher",
    "description": "Tenant maintenance report webhook (with photo URL and description) → AI identifies the issue category and severity → you approve → sends WhatsApp to the matched artisan and notifies the tenant.",
    "category": "Real Estate",
    "nodeCount": 34,
    "edgeCount": 43,
    "nodeTypes": [
      "webhook_trigger",
      "ai_agent",
      "mapper",
      "human_approval",
      "whatsapp_message"
    ],
    "needs": [
      "AI provider key (9 steps)",
      "Slack connection",
      "Twilio (WhatsApp) connection (2 steps)",
      "Gmail connection (2 steps)",
      "Google Sheets connection (6 steps)",
      "Spreadsheet and range (6 steps)"
    ]
  },
  {
    "id": "court-filing-deadline-countdown",
    "name": "Court filing → deadline countdown alert",
    "description": "New filing deadline webhook → AI generates a countdown alert with days remaining and recommended actions → you approve → alerts your legal team in Slack and logs the deadline.",
    "category": "Legal",
    "nodeCount": 32,
    "edgeCount": 41,
    "nodeTypes": [
      "webhook_trigger",
      "ai_agent",
      "mapper",
      "human_approval",
      "slack_message"
    ],
    "needs": [
      "AI provider key (8 steps)",
      "Slack connection (2 steps)",
      "Gmail connection (2 steps)",
      "Google Sheets connection (6 steps)",
      "Spreadsheet and range (6 steps)"
    ]
  },
  {
    "id": "course-purchase-lms-unlock",
    "name": "Course purchase → LMS unlock + community",
    "description": "Course purchase webhook → AI generates a personalized welcome message with the LMS link and community invite → you approve → sends the email and logs the enrollment.",
    "category": "Education",
    "nodeCount": 33,
    "edgeCount": 41,
    "nodeTypes": [
      "webhook_trigger",
      "ai_agent",
      "mapper",
      "human_approval",
      "gmail_send"
    ],
    "needs": [
      "AI provider key (9 steps)",
      "Slack connection",
      "Gmail connection (3 steps)",
      "Google Sheets connection (6 steps)",
      "Spreadsheet and range (6 steps)"
    ]
  },
  {
    "id": "course-completion-certificate",
    "name": "Course completion → certificate email",
    "description": "Course completion webhook → AI generates a personalized congratulations email with the certificate details → you approve → sends the email and logs the completion.",
    "category": "Education",
    "nodeCount": 33,
    "edgeCount": 41,
    "nodeTypes": [
      "webhook_trigger",
      "ai_agent",
      "mapper",
      "human_approval",
      "gmail_send"
    ],
    "needs": [
      "AI provider key (9 steps)",
      "Slack connection",
      "Gmail connection (3 steps)",
      "Google Sheets connection (6 steps)",
      "Spreadsheet and range (6 steps)"
    ]
  },
  {
    "id": "pr-summary-slack-alert",
    "name": "PR summary → Slack code review alert",
    "description": "GitHub PR webhook → AI generates a concise summary of what changed and what to review → you approve → posts the summary in your code-review Slack channel.",
    "category": "IT & DevOps",
    "nodeCount": 31,
    "edgeCount": 39,
    "nodeTypes": [
      "webhook_trigger",
      "ai_agent",
      "mapper",
      "human_approval",
      "slack_message"
    ],
    "needs": [
      "AI provider key (8 steps)",
      "Slack connection (2 steps)",
      "Gmail connection (2 steps)",
      "Google Sheets connection (5 steps)",
      "Spreadsheet and range (5 steps)"
    ]
  },
  {
    "id": "ssl-domain-expiry-warning",
    "name": "SSL/domain expiry → 30-day warning",
    "description": "SSL or domain expiry webhook → AI generates a renewal reminder with the exact expiry date and days remaining → you approve → alerts your IT team in Slack and logs the warning.",
    "category": "IT & DevOps",
    "nodeCount": 32,
    "edgeCount": 41,
    "nodeTypes": [
      "webhook_trigger",
      "ai_agent",
      "mapper",
      "human_approval",
      "slack_message"
    ],
    "needs": [
      "AI provider key (8 steps)",
      "Slack connection (2 steps)",
      "Gmail connection (2 steps)",
      "Google Sheets connection (6 steps)",
      "Spreadsheet and range (6 steps)"
    ]
  },
  {
    "id": "high-value-transfer-fraud-alert",
    "name": "High-value transfer → fraud + 2FA alert",
    "description": "High-value bank transfer webhook → AI assesses fraud risk based on amount, recipient, and transfer history → you approve → alerts your finance team in Slack and sends a 2FA confirmation email to the account holder.",
    "category": "Enterprise",
    "nodeCount": 34,
    "edgeCount": 44,
    "nodeTypes": [
      "webhook_trigger",
      "ai_agent",
      "mapper",
      "condition",
      "human_approval"
    ],
    "needs": [
      "AI provider key (8 steps)",
      "Slack connection (2 steps)",
      "Gmail connection (3 steps)",
      "Google Sheets connection (6 steps)",
      "Spreadsheet and range (6 steps)"
    ]
  },
  {
    "id": "bug-report-jira-creator",
    "name": "Bug report → Jira ticket (with duplicate check)",
    "description": "Bug report webhook → AI checks for duplicates against your existing issues sheet → if unique, generates a Jira-formatted bug ticket → you approve → logs the ticket draft in your sheet and alerts the dev team in Slack.",
    "category": "Enterprise",
    "nodeCount": 40,
    "edgeCount": 51,
    "nodeTypes": [
      "webhook_trigger",
      "spreadsheet",
      "ai_agent",
      "mapper",
      "condition"
    ],
    "needs": [
      "AI provider key (10 steps)",
      "Slack connection (2 steps)",
      "App connection",
      "Gmail connection (2 steps)",
      "Google Sheets connection (8 steps)",
      "Spreadsheet and range (8 steps)"
    ]
  },
  {
    "id": "signed-waybill-ocr-delivery",
    "name": "Signed waybill → OCR delivery confirmation",
    "description": "Dispatch rider uploads a signed waybill photo URL → AI reads the tracking ID, receiver name, and signature presence → you approve → logs the delivery confirmation and notifies the sender via email.",
    "category": "Enterprise",
    "nodeCount": 32,
    "edgeCount": 41,
    "nodeTypes": [
      "webhook_trigger",
      "ai_agent",
      "mapper",
      "human_approval",
      "gmail_send"
    ],
    "needs": [
      "AI provider key (8 steps)",
      "Slack connection",
      "Gmail connection (3 steps)",
      "Google Sheets connection (6 steps)",
      "Spreadsheet and range (6 steps)"
    ]
  },
  {
    "id": "downtime-incident-pager",
    "name": "Downtime → incident channel + on-call pager",
    "description": "Server downtime webhook → AI classifies the incident severity and generates an incident summary → you approve → posts an incident alert in your #incidents Slack channel with the on-call responder tagged.",
    "category": "Enterprise",
    "nodeCount": 32,
    "edgeCount": 41,
    "nodeTypes": [
      "webhook_trigger",
      "ai_agent",
      "mapper",
      "human_approval",
      "slack_message"
    ],
    "needs": [
      "AI provider key (8 steps)",
      "Slack connection (2 steps)",
      "Gmail connection (2 steps)",
      "Google Sheets connection (6 steps)",
      "Spreadsheet and range (6 steps)"
    ]
  },
  {
    "id": "saas-trial-activation-tracker",
    "name": "SaaS trial → 24h activation tracker",
    "description": "New trial signup webhook → AI generates a personalized onboarding email with the top 3 features to try → you approve → sends the email and logs the trial. Run again at 24h to check if they activated.",
    "category": "Enterprise",
    "nodeCount": 33,
    "edgeCount": 41,
    "nodeTypes": [
      "webhook_trigger",
      "ai_agent",
      "mapper",
      "human_approval",
      "gmail_send"
    ],
    "needs": [
      "AI provider key (9 steps)",
      "Slack connection",
      "Gmail connection (3 steps)",
      "Google Sheets connection (6 steps)",
      "Spreadsheet and range (6 steps)"
    ]
  },
  {
    "id": "nightly-backup-confirmation",
    "name": "Nightly backup → confirmation alert",
    "description": "Backup completion webhook → AI verifies the backup status and generates a summary → you approve → posts the backup status in your IT Slack channel and logs it.",
    "category": "Enterprise",
    "nodeCount": 32,
    "edgeCount": 41,
    "nodeTypes": [
      "webhook_trigger",
      "ai_agent",
      "mapper",
      "human_approval",
      "slack_message"
    ],
    "needs": [
      "AI provider key (8 steps)",
      "Slack connection (2 steps)",
      "Gmail connection (2 steps)",
      "Google Sheets connection (6 steps)",
      "Spreadsheet and range (6 steps)"
    ]
  },
  {
    "id": "security-anomaly-login-spike-alert",
    "name": "Security anomaly → login spike alert",
    "description": "Security audit webhook (failed login spike or anomaly) → AI assesses the threat level and recommends a response → you approve → alerts your security team in Slack and logs the incident.",
    "category": "Enterprise",
    "nodeCount": 32,
    "edgeCount": 41,
    "nodeTypes": [
      "webhook_trigger",
      "ai_agent",
      "mapper",
      "human_approval",
      "slack_message"
    ],
    "needs": [
      "AI provider key (8 steps)",
      "Slack connection (2 steps)",
      "Gmail connection (2 steps)",
      "Google Sheets connection (6 steps)",
      "Spreadsheet and range (6 steps)"
    ]
  },
  {
    "id": "daily-pipeline-summary-executive",
    "name": "Daily pipeline → executive email",
    "description": "Manual trigger with the days pipeline activity → AI generates an executive summary with total deals, value, stage breakdown, and at-risk deals → you approve → emails the summary to your executives.",
    "category": "Sales",
    "nodeCount": 31,
    "edgeCount": 39,
    "nodeTypes": [
      "manual_trigger",
      "ai_agent",
      "mapper",
      "human_approval",
      "gmail_send"
    ],
    "needs": [
      "AI provider key (8 steps)",
      "Slack connection",
      "Gmail connection (3 steps)",
      "Google Sheets connection (5 steps)",
      "Spreadsheet and range (5 steps)"
    ]
  },
  {
    "id": "back-in-stock-whatsapp-blast",
    "name": "Back-in-stock → WhatsApp blast",
    "description": "Restock webhook (product back in stock) → reads your waitlist sheet → AI generates a restock alert message → you approve → sends WhatsApp to each waitlisted customer.",
    "category": "E-commerce",
    "nodeCount": 34,
    "edgeCount": 43,
    "nodeTypes": [
      "webhook_trigger",
      "spreadsheet",
      "ai_agent",
      "mapper",
      "human_approval"
    ],
    "needs": [
      "AI provider key (9 steps)",
      "Slack connection",
      "Twilio (WhatsApp) connection",
      "Gmail connection (2 steps)",
      "Google Sheets connection (7 steps)",
      "Spreadsheet and range (7 steps)"
    ]
  },
  {
    "id": "birthday-anniversary-voucher",
    "name": "Birthday/anniversary → voucher email",
    "description": "Birthday webhook (customer birthday or signup anniversary) → AI generates a personalized birthday email with a discount code → you approve → sends the email and logs the voucher.",
    "category": "E-commerce",
    "nodeCount": 33,
    "edgeCount": 41,
    "nodeTypes": [
      "webhook_trigger",
      "ai_agent",
      "mapper",
      "human_approval",
      "gmail_send"
    ],
    "needs": [
      "AI provider key (9 steps)",
      "Slack connection",
      "Gmail connection (3 steps)",
      "Google Sheets connection (6 steps)",
      "Spreadsheet and range (6 steps)"
    ]
  },
  {
    "id": "overdue-invoice-chaser",
    "name": "Overdue invoice → escalation chaser",
    "description": "Overdue invoice webhook → AI generates an escalation-level reminder based on days overdue → you approve → sends the email and logs the chase. 3 days = gentle, 7 days = firm, 14 days = final notice.",
    "category": "Finance",
    "nodeCount": 33,
    "edgeCount": 41,
    "nodeTypes": [
      "webhook_trigger",
      "ai_agent",
      "mapper",
      "human_approval",
      "gmail_send"
    ],
    "needs": [
      "AI provider key (9 steps)",
      "Slack connection",
      "Gmail connection (3 steps)",
      "Google Sheets connection (6 steps)",
      "Spreadsheet and range (6 steps)"
    ]
  },
  {
    "id": "subscription-trial-expiry-warning",
    "name": "Subscription/trial → expiry warning",
    "description": "Trial or subscription expiring webhook → AI generates a renewal reminder with the plan details → you approve → sends the email and logs the warning.",
    "category": "Finance",
    "nodeCount": 33,
    "edgeCount": 41,
    "nodeTypes": [
      "webhook_trigger",
      "ai_agent",
      "mapper",
      "human_approval",
      "gmail_send"
    ],
    "needs": [
      "AI provider key (9 steps)",
      "Slack connection",
      "Gmail connection (3 steps)",
      "Google Sheets connection (6 steps)",
      "Spreadsheet and range (6 steps)"
    ]
  },
  {
    "id": "cancellation-survey-winback",
    "name": "Cancellation → survey + win-back",
    "description": "Cancellation webhook → AI generates a survey email asking for the reason and including a win-back offer → you approve → sends the email and logs the cancellation.",
    "category": "Customer Success",
    "nodeCount": 33,
    "edgeCount": 41,
    "nodeTypes": [
      "webhook_trigger",
      "ai_agent",
      "mapper",
      "human_approval",
      "gmail_send"
    ],
    "needs": [
      "AI provider key (9 steps)",
      "Slack connection",
      "Gmail connection (3 steps)",
      "Google Sheets connection (6 steps)",
      "Spreadsheet and range (6 steps)"
    ]
  },
  {
    "id": "new-employee-30-60-90-checkin",
    "name": "New hire → 30-60-90 day check-in",
    "description": "New hire milestone webhook (30, 60, or 90 days) → AI generates a check-in email asking about their experience → you approve → sends the email to the new hire and their manager.",
    "category": "HR & Recruiting",
    "nodeCount": 34,
    "edgeCount": 43,
    "nodeTypes": [
      "webhook_trigger",
      "ai_agent",
      "mapper",
      "human_approval",
      "gmail_send"
    ],
    "needs": [
      "AI provider key (9 steps)",
      "Slack connection",
      "Gmail connection (4 steps)",
      "Google Sheets connection (6 steps)",
      "Spreadsheet and range (6 steps)"
    ]
  },
  {
    "id": "leave-pto-approval-calendar",
    "name": "Leave/PTO → approval + calendar",
    "description": "Leave request webhook → AI generates an approval message with the dates and coverage plan → you approve → creates a calendar event and notifies the team in Slack.",
    "category": "HR & Recruiting",
    "nodeCount": 34,
    "edgeCount": 43,
    "nodeTypes": [
      "webhook_trigger",
      "ai_agent",
      "mapper",
      "human_approval",
      "calendar_event"
    ],
    "needs": [
      "AI provider key (9 steps)",
      "Slack connection (2 steps)",
      "Gmail connection (2 steps)",
      "Google Calendar connection",
      "Google Sheets connection (6 steps)",
      "Spreadsheet and range (6 steps)"
    ]
  },
  {
    "id": "employee-anniversary-birthday-shoutout",
    "name": "Anniversary/birthday → Slack shoutout",
    "description": "Employee anniversary or birthday webhook → AI generates a warm shoutout message → you approve → posts the shoutout in your team Slack channel and logs it.",
    "category": "HR & Recruiting",
    "nodeCount": 32,
    "edgeCount": 41,
    "nodeTypes": [
      "webhook_trigger",
      "ai_agent",
      "mapper",
      "human_approval",
      "slack_message"
    ],
    "needs": [
      "AI provider key (8 steps)",
      "Slack connection (2 steps)",
      "Gmail connection (2 steps)",
      "Google Sheets connection (6 steps)",
      "Spreadsheet and range (6 steps)"
    ]
  },
  {
    "id": "property-listing-investor-broadcast",
    "name": "New listing → investor WhatsApp",
    "description": "New property listing webhook → AI generates an investor broadcast message with key property metrics → you approve → sends WhatsApp to investors and logs the broadcast.",
    "category": "Real Estate",
    "nodeCount": 32,
    "edgeCount": 41,
    "nodeTypes": [
      "webhook_trigger",
      "ai_agent",
      "mapper",
      "human_approval",
      "whatsapp_message"
    ],
    "needs": [
      "AI provider key (8 steps)",
      "Slack connection",
      "Twilio (WhatsApp) connection",
      "Gmail connection (2 steps)",
      "Google Sheets connection (6 steps)",
      "Spreadsheet and range (6 steps)"
    ]
  },
  {
    "id": "failed-payment-recovery-flow",
    "name": "Failed payment → recovery flow",
    "description": "Failed payment webhook (Paystack/Flutterwave/Stripe) → AI generates a fresh payment link and a recovery message → you approve → sends the link via email and WhatsApp and logs the recovery attempt.",
    "category": "Finance",
    "nodeCount": 35,
    "edgeCount": 45,
    "nodeTypes": [
      "webhook_trigger",
      "integration_action",
      "ai_agent",
      "mapper",
      "human_approval"
    ],
    "needs": [
      "AI provider key (9 steps)",
      "Slack connection",
      "Twilio (WhatsApp) connection",
      "App connection",
      "Gmail connection (3 steps)",
      "Google Sheets connection (6 steps)",
      "Spreadsheet and range (6 steps)"
    ]
  },
  {
    "id": "expense-claim-manager-approval",
    "name": "Expense claim → manager approval",
    "description": "Expense claim webhook (with receipt URL) → AI extracts the expense details → you (manager) approve → appends the expense to the Expense Claims sheet and notifies the employee.",
    "category": "Finance",
    "nodeCount": 32,
    "edgeCount": 41,
    "nodeTypes": [
      "webhook_trigger",
      "ai_agent",
      "mapper",
      "human_approval",
      "spreadsheet"
    ],
    "needs": [
      "AI provider key (8 steps)",
      "Slack connection",
      "Gmail connection (3 steps)",
      "Google Sheets connection (6 steps)",
      "Spreadsheet and range (6 steps)"
    ]
  },
  {
    "id": "monthly-pnl-summary-founders",
    "name": "Monthly P&L → founders email",
    "description": "Manual trigger with the months revenue and expense data → AI generates a profit & loss summary with key metrics → you approve → emails the P&L to the founders.",
    "category": "Finance",
    "nodeCount": 31,
    "edgeCount": 39,
    "nodeTypes": [
      "manual_trigger",
      "ai_agent",
      "mapper",
      "human_approval",
      "gmail_send"
    ],
    "needs": [
      "AI provider key (8 steps)",
      "Slack connection",
      "Gmail connection (3 steps)",
      "Google Sheets connection (5 steps)",
      "Spreadsheet and range (5 steps)"
    ]
  },
  {
    "id": "vendor-bank-detail-verification",
    "name": "Vendor bank detail change → security verify",
    "description": "Vendor bank detail change webhook → AI flags the risk level and generates a verification email → you approve → alerts your finance team in Slack and sends a verification email to the vendor.",
    "category": "Enterprise",
    "nodeCount": 33,
    "edgeCount": 43,
    "nodeTypes": [
      "webhook_trigger",
      "ai_agent",
      "mapper",
      "human_approval",
      "slack_message"
    ],
    "needs": [
      "AI provider key (8 steps)",
      "Slack connection (2 steps)",
      "Gmail connection (3 steps)",
      "Google Sheets connection (6 steps)",
      "Spreadsheet and range (6 steps)"
    ]
  },
  {
    "id": "weekly-support-report",
    "name": "Weekly support → volume + top issues report",
    "description": "Manual trigger with the weeks support ticket summary → AI generates a weekly report with ticket volume, top issues, and trends → you approve → emails the report to your support managers.",
    "category": "Customer Support",
    "nodeCount": 31,
    "edgeCount": 39,
    "nodeTypes": [
      "manual_trigger",
      "ai_agent",
      "mapper",
      "human_approval",
      "gmail_send"
    ],
    "needs": [
      "AI provider key (8 steps)",
      "Slack connection",
      "Gmail connection (3 steps)",
      "Google Sheets connection (5 steps)",
      "Spreadsheet and range (5 steps)"
    ]
  },
  {
    "id": "daily-remote-standup-digest",
    "name": "Daily standup → Slack digest",
    "description": "Manual trigger with team standup updates → AI generates a formatted standup digest → you approve → posts the digest in your team Slack channel and logs it.",
    "category": "HR & Recruiting",
    "nodeCount": 31,
    "edgeCount": 39,
    "nodeTypes": [
      "manual_trigger",
      "ai_agent",
      "mapper",
      "human_approval",
      "slack_message"
    ],
    "needs": [
      "AI provider key (8 steps)",
      "Slack connection (2 steps)",
      "Gmail connection (2 steps)",
      "Google Sheets connection (5 steps)",
      "Spreadsheet and range (5 steps)"
    ]
  },
  {
    "id": "contract-probation-expiry-reminder",
    "name": "Contract/probation → expiry reminder",
    "description": "Contract or probation period expiry webhook → AI generates a reminder email to HR with the employee details → you approve → sends the email and logs the reminder.",
    "category": "HR & Recruiting",
    "nodeCount": 33,
    "edgeCount": 41,
    "nodeTypes": [
      "webhook_trigger",
      "ai_agent",
      "mapper",
      "human_approval",
      "gmail_send"
    ],
    "needs": [
      "AI provider key (9 steps)",
      "Slack connection",
      "Gmail connection (3 steps)",
      "Google Sheets connection (6 steps)",
      "Spreadsheet and range (6 steps)"
    ]
  },
  {
    "id": "exit-interview-access-revocation",
    "name": "Exit interview → IT access revocation",
    "description": "Exit interview webhook → AI generates an IT access revocation checklist based on the employee role and systems → you approve → emails IT and notifies the team in Slack.",
    "category": "Enterprise",
    "nodeCount": 34,
    "edgeCount": 43,
    "nodeTypes": [
      "webhook_trigger",
      "ai_agent",
      "mapper",
      "human_approval",
      "gmail_send"
    ],
    "needs": [
      "AI provider key (9 steps)",
      "Slack connection (2 steps)",
      "Gmail connection (3 steps)",
      "Email recipient",
      "Google Sheets connection (6 steps)",
      "Spreadsheet and range (6 steps)"
    ]
  },
  {
    "id": "lab-result-patient-notification",
    "name": "Lab result → patient notification",
    "description": "Lab result ready webhook → AI generates a secure patient notification email (no medical details in the message) → you approve → sends the email and logs the notification.",
    "category": "Healthcare",
    "nodeCount": 34,
    "edgeCount": 43,
    "nodeTypes": [
      "webhook_trigger",
      "ai_agent",
      "mapper",
      "human_approval",
      "gmail_send"
    ],
    "needs": [
      "AI provider key (9 steps)",
      "Slack connection",
      "Twilio (WhatsApp) connection",
      "Gmail connection (3 steps)",
      "Google Sheets connection (6 steps)",
      "Spreadsheet and range (6 steps)"
    ]
  },
  {
    "id": "restaurant-reservation-preorder",
    "name": "Reservation → pre-order menu link",
    "description": "Table reservation webhook → AI generates a confirmation message with a pre-order menu link → you approve → sends WhatsApp and email to the diner and logs the reservation.",
    "category": "Hospitality",
    "nodeCount": 34,
    "edgeCount": 43,
    "nodeTypes": [
      "webhook_trigger",
      "ai_agent",
      "mapper",
      "human_approval",
      "whatsapp_message"
    ],
    "needs": [
      "AI provider key (9 steps)",
      "Slack connection",
      "Twilio (WhatsApp) connection",
      "Gmail connection (3 steps)",
      "Google Sheets connection (6 steps)",
      "Spreadsheet and range (6 steps)"
    ]
  },
  {
    "id": "construction-daily-progress-report",
    "name": "Construction site → daily progress report",
    "description": "Site bot webhook (photos + the engineer's notes) → AI structures the day into Work completed, Materials used and Blockers → you approve → emails the report to stakeholders, WhatsApps the summary to the project owner and logs the day. Have the bot upload before 6 PM so the report lands the same evening; connect a document connector to the email step if you also need a branded PDF.",
    "category": "Construction",
    "nodeCount": 34,
    "edgeCount": 43,
    "nodeTypes": [
      "webhook_trigger",
      "ai_agent",
      "mapper",
      "human_approval",
      "gmail_send"
    ],
    "needs": [
      "AI provider key (9 steps)",
      "Slack connection",
      "Twilio (WhatsApp) connection",
      "Gmail connection (3 steps)",
      "Email recipient",
      "Google Sheets connection (6 steps)",
      "Spreadsheet and range (6 steps)"
    ]
  },
  {
    "id": "weekly-client-ads-kpi-report",
    "name": "Weekly client → ads KPI report",
    "description": "Friday manual run (schedule the workflow for 4 PM) → reads your ads sheet (one row per channel and campaign for this week and last) → AI compares week over week, names the top campaign and writes a 3-sentence executive summary → you approve → emails the report to the client, posts the summary in their Slack channel and logs the send.",
    "category": "Marketing",
    "nodeCount": 36,
    "edgeCount": 45,
    "nodeTypes": [
      "manual_trigger",
      "spreadsheet",
      "ai_agent",
      "mapper",
      "human_approval"
    ],
    "needs": [
      "AI provider key (10 steps)",
      "Slack connection (2 steps)",
      "Gmail connection (3 steps)",
      "Google Sheets connection (7 steps)",
      "Spreadsheet and range (7 steps)"
    ]
  },
  {
    "id": "cold-chain-temperature-breach-escalation",
    "name": "Cold-chain breach → supervisor alert + escalation",
    "description": "IoT temperature webhook (over the limit for 10+ minutes) → urgent WhatsApp alert to the supervisor → 5-minute delay → the sensor API is re-checked over HTTP → AI judges whether the breach persists → if it does, you approve escalating to the operations director (WhatsApp + Slack); either way the outcome is logged in your sheet.",
    "category": "Logistics",
    "nodeCount": 43,
    "edgeCount": 55,
    "nodeTypes": [
      "webhook_trigger",
      "set_variable",
      "human_approval",
      "whatsapp_message",
      "delay"
    ],
    "needs": [
      "AI provider key (11 steps)",
      "Slack connection (2 steps)",
      "Twilio (WhatsApp) connection (2 steps)",
      "Gmail connection (2 steps)",
      "Google Sheets connection (6 steps)",
      "Spreadsheet and range (6 steps)"
    ]
  },
  {
    "id": "high-value-cart-rescue",
    "name": "High-value cart rescue (45-min WhatsApp, unique code)",
    "description": "Shopify/WooCommerce cart-abandoned webhook → waits 45 minutes → checks your order-status URL and stops if the customer already paid → carts above ₦50,000 (or $50) only → builds a unique single-use 10% code → you approve → sends a WhatsApp with the cart summary, product link and a 1-click checkout URL with the code applied, then logs it. Configure the code as single-use in your store admin.",
    "category": "E-commerce",
    "nodeCount": 36,
    "edgeCount": 44,
    "nodeTypes": [
      "webhook_trigger",
      "delay",
      "http_request",
      "condition",
      "set_variable"
    ],
    "needs": [
      "AI provider key (8 steps)",
      "Slack connection",
      "Twilio (WhatsApp) connection",
      "Gmail connection (2 steps)",
      "Google Sheets connection (6 steps)",
      "Spreadsheet and range (6 steps)"
    ]
  },
  {
    "id": "delivery-rating-router",
    "name": "Delivery rating → review link or support ticket",
    "description": "Rating webhook from your post-delivery poll → 4-5 stars: you approve, then a thank-you WhatsApp plus an email with the public Google/Trustpilot review link → 1-3 stars: the review link is withheld — you approve, then an apology WhatsApp, a priority row in your Support tickets sheet and an alert to the support manager in Slack. Both outcomes are logged.",
    "category": "E-commerce",
    "nodeCount": 37,
    "edgeCount": 54,
    "nodeTypes": [
      "webhook_trigger",
      "condition",
      "human_approval",
      "whatsapp_message",
      "gmail_send"
    ],
    "needs": [
      "AI provider key (7 steps)",
      "Slack connection (2 steps)",
      "Twilio (WhatsApp) connection (2 steps)",
      "Gmail connection (3 steps)",
      "Google Sheets connection (8 steps)",
      "Spreadsheet and range (8 steps)"
    ]
  },
  {
    "id": "transfer-whitelist-gate",
    "name": "Payout → whitelist gate (auto-clear or director hold)",
    "description": "Payout-initiated webhook → checks the recipient account against your pre-approved Vendor whitelist sheet (or a preapproved=true flag your own system computed) → whitelisted: the clearance is written straight to your Transfer ledger sheet, no human ping → new/unrecognized: the payout is held until the finance director approves; on approval an audit row and a #finance-ops Slack notice record who released it, and a rejected approval keeps the hold (the approval record is the audit trail).",
    "category": "Enterprise",
    "nodeCount": 34,
    "edgeCount": 43,
    "nodeTypes": [
      "webhook_trigger",
      "spreadsheet",
      "condition",
      "spreadsheet",
      "human_approval"
    ],
    "needs": [
      "AI provider key (8 steps)",
      "Slack connection (2 steps)",
      "Gmail connection (2 steps)",
      "Google Sheets connection (8 steps)",
      "Spreadsheet and range (8 steps)"
    ]
  },
  {
    "id": "property-availability-router",
    "name": "Property inquiry → availability router (brochure or similar)",
    "description": "Property inquiry webhook → reads your Listings sheet → AI checks whether the requested reference is still Available and, when it is not, picks the two most similar available listings in the same area and price band → available: you approve, then the buyer gets a WhatsApp with the brochure link and your inspection slots → sold/rented: you approve, then the buyer gets the two recommended alternatives instead. Every inquiry is logged.",
    "category": "Real Estate",
    "nodeCount": 39,
    "edgeCount": 50,
    "nodeTypes": [
      "webhook_trigger",
      "spreadsheet",
      "ai_agent",
      "mapper",
      "condition"
    ],
    "needs": [
      "AI provider key (10 steps)",
      "Slack connection",
      "Twilio (WhatsApp) connection (2 steps)",
      "Gmail connection (2 steps)",
      "Google Sheets connection (8 steps)",
      "Spreadsheet and range (8 steps)"
    ]
  },
  {
    "id": "court-milestone-calendar",
    "name": "Court hearing → 14/7/2-day milestone calendar",
    "description": "New hearing date webhook → AI computes the filing-preparation milestones at hearing date minus 14, 7 and 2 days, each with a one-line goal → you approve (the card shows all three computed dates to verify) → creates three calendar holds and emails the counsel checklist of required court processes. Schedule a follow-up run of the countdown webhook per case if you also want reminders as each milestone approaches.",
    "category": "Legal",
    "nodeCount": 36,
    "edgeCount": 47,
    "nodeTypes": [
      "webhook_trigger",
      "ai_agent",
      "mapper",
      "human_approval",
      "calendar_event"
    ],
    "needs": [
      "AI provider key (9 steps)",
      "Slack connection",
      "Gmail connection (3 steps)",
      "Google Calendar connection (3 steps)",
      "Google Sheets connection (6 steps)",
      "Spreadsheet and range (6 steps)"
    ]
  },
  {
    "id": "trial-activation-router",
    "name": "Trial 24h check → pro tips or founder email",
    "description": "24-hour activation check webhook (schedule it daily, or fire it per user from your app) → users who completed the core activation event get a pro-tip email on advanced features → users who did not get a plain-text founder email offering a free 10-minute setup call or a 1-click starter template. Both sends are approval-gated and logged so you can see activation at a glance.",
    "category": "SaaS",
    "nodeCount": 34,
    "edgeCount": 45,
    "nodeTypes": [
      "webhook_trigger",
      "condition",
      "human_approval",
      "gmail_send",
      "spreadsheet"
    ],
    "needs": [
      "AI provider key (7 steps)",
      "Slack connection",
      "Gmail connection (4 steps)",
      "Google Sheets connection (7 steps)",
      "Spreadsheet and range (7 steps)"
    ]
  },
  {
    "id": "faq-confidence-router",
    "name": "FAQ → KB AI confidence router",
    "description": "Inbound support message → searches your knowledge base → AI answers strictly from the KB text and scores its own confidence 0-100 → at 85% or higher you approve, then the answer goes to the customer on WhatsApp; below 85% the answer is withheld — you approve, then the draft goes to your support Slack with the question, and the ask is queued in your sheet. Both outcomes are logged.",
    "category": "Customer Support",
    "nodeCount": 39,
    "edgeCount": 50,
    "nodeTypes": [
      "webhook_trigger",
      "rag_query",
      "ai_agent",
      "mapper",
      "condition"
    ],
    "needs": [
      "AI provider key (10 steps)",
      "Slack connection (2 steps)",
      "Twilio (WhatsApp) connection",
      "Gmail connection (2 steps)",
      "Google Sheets connection (7 steps)",
      "Spreadsheet and range (7 steps)"
    ]
  },
  {
    "id": "odometer-maintenance-alert",
    "name": "Odometer log → service due alert",
    "description": "Driver end-of-shift odometer webhook → the condition computes kilometres since last service and compares them to the vehicle interval (default 5,000 km) → due: you approve, then a WhatsApp goes to the fleet manager with the plate, readings and workshop booking link, and the vehicle is logged for servicing; not due: the run ends quietly with nothing written.",
    "category": "Logistics",
    "nodeCount": 31,
    "edgeCount": 39,
    "nodeTypes": [
      "webhook_trigger",
      "condition",
      "human_approval",
      "whatsapp_message",
      "spreadsheet"
    ],
    "needs": [
      "AI provider key (7 steps)",
      "Slack connection",
      "Twilio (WhatsApp) connection",
      "Gmail connection (2 steps)",
      "Google Sheets connection (6 steps)",
      "Spreadsheet and range (6 steps)"
    ]
  },
  {
    "id": "visitor-welcome-zone-router",
    "name": "First-time visitor → welcome + leader handoff",
    "description": "QR connect-card webhook → reads your Fellowship leaders sheet (zone, leader name, WhatsApp) → waits 2 hours so the message lands after service → AI matches the visitor's zone to the closest leader and drafts the welcome (replay link included) → you approve, then the visitor gets the welcome WhatsApp, the matched leader gets the contact for a personal check-in, and the visit is logged.",
    "category": "Community",
    "nodeCount": 37,
    "edgeCount": 47,
    "nodeTypes": [
      "webhook_trigger",
      "spreadsheet",
      "delay",
      "ai_agent",
      "mapper"
    ],
    "needs": [
      "AI provider key (10 steps)",
      "Slack connection",
      "Twilio (WhatsApp) connection (2 steps)",
      "Gmail connection (2 steps)",
      "Google Sheets connection (7 steps)",
      "Spreadsheet and range (7 steps)"
    ]
  },
  {
    "id": "hotel-prearrival-upsell",
    "name": "Hotel pre-arrival → check-in link + add-ons",
    "description": "PMS pre-arrival webhook (48 hours before check-in) → AI composes the guest WhatsApp: the digital registration form link (skip the front-desk queue) plus three add-ons as reply keywords — PICKUP for airport transfer, EARLY for early check-in, BASKET for the welcome fruit basket → you approve, then the guest gets the message, the concierge team gets the summary in Slack, and the touchpoint is logged in your Guest services sheet.",
    "category": "Hospitality",
    "nodeCount": 34,
    "edgeCount": 44,
    "nodeTypes": [
      "webhook_trigger",
      "ai_agent",
      "mapper",
      "human_approval",
      "whatsapp_message"
    ],
    "needs": [
      "AI provider key (9 steps)",
      "Slack connection (2 steps)",
      "Twilio (WhatsApp) connection",
      "Gmail connection (2 steps)",
      "Google Sheets connection (6 steps)",
      "Spreadsheet and range (6 steps)"
    ]
  },
  {
    "id": "timesheet-monthly-invoice",
    "name": "Monthly timesheet → client invoice draft",
    "description": "Monthly manual run → reads your Billable hours sheet (client, date, task, hours, rate — export from Toggl/Clockify) → AI groups the month's rows for the client you name, builds itemized lines and totals hours × rate → you approve the draft, then the invoice email goes to the client with your payment link, and the send is logged in your Invoices sent sheet.",
    "category": "Finance",
    "nodeCount": 35,
    "edgeCount": 43,
    "nodeTypes": [
      "manual_trigger",
      "spreadsheet",
      "ai_agent",
      "mapper",
      "human_approval"
    ],
    "needs": [
      "AI provider key (10 steps)",
      "Slack connection",
      "Gmail connection (3 steps)",
      "Google Sheets connection (7 steps)",
      "Spreadsheet and range (7 steps)"
    ]
  },
  {
    "id": "chargeback-dispute-evidence-compiler",
    "name": "Chargeback → evidence + rebuttal compiler",
    "description": "charge.dispute.created webhook → fetches the signed courier proof-of-delivery from your own endpoint → AI drafts a factual rebuttal citing the delivery confirmation and your terms (never inventing facts) → you approve within the 48-hour window → finance is alerted in Slack and the evidence bundle is logged for the dispute folder.",
    "category": "E-Commerce",
    "nodeCount": 35,
    "edgeCount": 43,
    "nodeTypes": [
      "webhook_trigger",
      "http_request",
      "ai_agent",
      "mapper",
      "human_approval"
    ],
    "needs": [
      "AI provider key (10 steps)",
      "Slack connection (2 steps)",
      "Gmail connection (2 steps)",
      "Google Sheets connection (6 steps)",
      "Spreadsheet and range (6 steps)"
    ]
  },
  {
    "id": "bundle-upsell-post-purchase",
    "name": "Order delivered → 5-day complementary upsell",
    "description": "Order-delivered webhook → waits 5 days → AI matches the purchased product to its complementary add-on and writes the cross-sell message (\"Loving your X? Complete your setup with Y at 15% off\") → you approve → the offer goes out on WhatsApp and email and the send is logged.",
    "category": "E-Commerce",
    "nodeCount": 35,
    "edgeCount": 44,
    "nodeTypes": [
      "webhook_trigger",
      "delay",
      "ai_agent",
      "mapper",
      "human_approval"
    ],
    "needs": [
      "AI provider key (9 steps)",
      "Slack connection",
      "Twilio (WhatsApp) connection",
      "Gmail connection (3 steps)",
      "Google Sheets connection (6 steps)",
      "Spreadsheet and range (6 steps)"
    ]
  },
  {
    "id": "outofstock-storefront-hider",
    "name": "Stock zero → hide product + pause its ads",
    "description": "Inventory-zero webhook → if the product does not allow backorders, your storefront API sets it to hidden and your ads API pauses its active product ads so budget is not wasted → you confirm → the inventory manager is alerted in Slack and the change is logged. Backorder-enabled products are left visible with no writes.",
    "category": "E-Commerce",
    "nodeCount": 35,
    "edgeCount": 43,
    "nodeTypes": [
      "webhook_trigger",
      "condition",
      "http_request",
      "http_request",
      "human_approval"
    ],
    "needs": [
      "AI provider key (9 steps)",
      "Slack connection (2 steps)",
      "Gmail connection (2 steps)",
      "Google Sheets connection (6 steps)",
      "Spreadsheet and range (6 steps)"
    ]
  },
  {
    "id": "wholesale-b2b-price-list-sender",
    "name": "B2B application → verify + wholesale pack",
    "description": "B2B/distributor application webhook → AI verifies the business registration details and estimates the order-volume tier → you approve → the wholesale price sheet link, the MOQ guide and your B2B manager's direct WhatsApp line go to the applicant by email, and the lead is logged in your Wholesale leads sheet.",
    "category": "Sales",
    "nodeCount": 33,
    "edgeCount": 41,
    "nodeTypes": [
      "webhook_trigger",
      "ai_agent",
      "mapper",
      "human_approval",
      "gmail_send"
    ],
    "needs": [
      "AI provider key (9 steps)",
      "Slack connection",
      "Gmail connection (3 steps)",
      "Google Sheets connection (6 steps)",
      "Spreadsheet and range (6 steps)"
    ]
  },
  {
    "id": "branded-receipt-whatsapp-email",
    "name": "Payment success → branded receipt on WhatsApp + email",
    "description": "Payment-success webhook → AI mints the sequential receipt number (RCP-YYYY-XXXX), writes the amount in words and figures and formats the branded receipt → you approve → the receipt goes instantly to the customer on WhatsApp and email, and a copy is archived in your Receipts sheet.",
    "category": "Finance",
    "nodeCount": 34,
    "edgeCount": 43,
    "nodeTypes": [
      "webhook_trigger",
      "ai_agent",
      "mapper",
      "human_approval",
      "whatsapp_message"
    ],
    "needs": [
      "AI provider key (9 steps)",
      "Slack connection",
      "Twilio (WhatsApp) connection",
      "Gmail connection (3 steps)",
      "Google Sheets connection (6 steps)",
      "Spreadsheet and range (6 steps)"
    ]
  },
  {
    "id": "daily-fx-rate-card",
    "name": "Weekday 8am → FX rate card + pricing update",
    "description": "Manual weekday 8:00 run (schedule it daily) → fetches live rates from your FX provider endpoint → AI formats the morning rate card for your currency pairs with your buy/sell spreads and a pricing note → you approve → the card is posted to the finance channel and the conversion rates are logged in your FX rates sheet.",
    "category": "Finance",
    "nodeCount": 35,
    "edgeCount": 43,
    "nodeTypes": [
      "manual_trigger",
      "http_request",
      "ai_agent",
      "mapper",
      "human_approval"
    ],
    "needs": [
      "AI provider key (10 steps)",
      "Slack connection (2 steps)",
      "Gmail connection (2 steps)",
      "Google Sheets connection (6 steps)",
      "Spreadsheet and range (6 steps)"
    ]
  },
  {
    "id": "onboarding-milestone-adoption-router",
    "name": "Onboarding milestones → congrats or 48h rescue",
    "description": "Product-event webhook per onboarding step → completed all steps: AI writes the congratulatory email with the bonus-credits unlock → approved, sent and logged → stuck 48h+ on an early step: AI writes the walkthrough rescue email with the step video link → approved, sent and logged → progressing normally: quiet exit, nothing sent.",
    "category": "SaaS",
    "nodeCount": 42,
    "edgeCount": 52,
    "nodeTypes": [
      "webhook_trigger",
      "condition",
      "ai_agent",
      "mapper",
      "human_approval"
    ],
    "needs": [
      "AI provider key (12 steps)",
      "Slack connection",
      "Gmail connection (4 steps)",
      "Google Sheets connection (7 steps)",
      "Spreadsheet and range (7 steps)"
    ]
  },
  {
    "id": "interviewer-feedback-scorecard-collector",
    "name": "Interview ended → 30-min scorecard prompt",
    "description": "Interview-ended webhook → waits 30 minutes → AI writes the scorecard prompt for the interviewer while impressions are fresh → you approve → the scorecard goes to the interviewer's channel in Slack and the collection is logged in your ATS feedback sheet (the rating and notes are written back when the interviewer responds).",
    "category": "HR",
    "nodeCount": 34,
    "edgeCount": 42,
    "nodeTypes": [
      "webhook_trigger",
      "delay",
      "ai_agent",
      "mapper",
      "human_approval"
    ],
    "needs": [
      "AI provider key (9 steps)",
      "Slack connection (2 steps)",
      "Gmail connection (2 steps)",
      "Google Sheets connection (6 steps)",
      "Spreadsheet and range (6 steps)"
    ]
  },
  {
    "id": "lease-expiry-renewal-router",
    "name": "Lease expiry 60-day → renewal notice",
    "description": "Lease-check webhook (fire it daily for leases 60 days from expiry) → AI drafts the formal renewal notice with the updated rent terms and the two reply options (RENEW or VACATE) → you approve → the notice goes to the tenant on WhatsApp and email and the outreach is logged in your Lease renewals sheet. Tenant replies come back via your own reply webhook to trigger the vacate relist + inspection flow.",
    "category": "Real Estate",
    "nodeCount": 34,
    "edgeCount": 43,
    "nodeTypes": [
      "webhook_trigger",
      "ai_agent",
      "mapper",
      "human_approval",
      "whatsapp_message"
    ],
    "needs": [
      "AI provider key (9 steps)",
      "Slack connection",
      "Twilio (WhatsApp) connection",
      "Gmail connection (3 steps)",
      "Google Sheets connection (6 steps)",
      "Spreadsheet and range (6 steps)"
    ]
  },
  {
    "id": "patient-intake-ehr-sync",
    "name": "Patient intake → SOAP summary → EHR row",
    "description": "Pre-arrival intake webhook → AI structures the patient's answers into a clean clinical SOAP-note summary (working strictly from the submitted answers, never inventing findings) → clinic staff approve → the structured summary, allergies and insurance card image link attach to the patient's appointment row in your EHR sheet, saving the doctor minutes per consultation.",
    "category": "Healthcare",
    "nodeCount": 31,
    "edgeCount": 39,
    "nodeTypes": [
      "webhook_trigger",
      "ai_agent",
      "mapper",
      "human_approval",
      "spreadsheet"
    ],
    "needs": [
      "AI provider key (8 steps)",
      "Slack connection",
      "Gmail connection (2 steps)",
      "Google Sheets connection (6 steps)",
      "Spreadsheet and range (6 steps)"
    ]
  },
  {
    "id": "prescription-refill-pharmacy-router",
    "name": "Refill request → pharmacy or checkup router",
    "description": "Clinic refill-request webhook → valid refills left and no overdue checkup: AI writes the pharmacy order and the patient confirmation → you approve → the order goes to the partner pharmacy on WhatsApp with the patient address and payment link, the patient gets the confirmation, and the fulfilment is logged → otherwise: the patient gets the telehealth renewal booking link after approval, and the renewal prompt is logged.",
    "category": "Healthcare",
    "nodeCount": 40,
    "edgeCount": 50,
    "nodeTypes": [
      "webhook_trigger",
      "condition",
      "ai_agent",
      "mapper",
      "human_approval"
    ],
    "needs": [
      "AI provider key (11 steps)",
      "Slack connection",
      "Twilio (WhatsApp) connection (3 steps)",
      "Gmail connection (2 steps)",
      "Google Sheets connection (7 steps)",
      "Spreadsheet and range (7 steps)"
    ]
  },
  {
    "id": "customs-clearance-doc-checklist",
    "name": "Shipment logged → clearance doc checklist",
    "description": "New-shipment webhook (re-fire it daily until complete) → AI checks the uploaded documents against the mandatory clearance set (Bill of Lading, Commercial Invoice, Packing List, Form M/PAAR) and writes the chase checklist → complete: you approve the clearance confirmation to the forwarder and the verified row is logged → incomplete: you approve the chase, the forwarder gets the WhatsApp checklist and the supplier gets the email, and the chase is logged — before vessel arrival, preventing demurrage.",
    "category": "Supply Chain",
    "nodeCount": 38,
    "edgeCount": 50,
    "nodeTypes": [
      "webhook_trigger",
      "ai_agent",
      "mapper",
      "condition",
      "human_approval"
    ],
    "needs": [
      "AI provider key (9 steps)",
      "Slack connection",
      "Twilio (WhatsApp) connection (2 steps)",
      "Gmail connection (3 steps)",
      "Google Sheets connection (7 steps)",
      "Spreadsheet and range (7 steps)"
    ]
  },
  {
    "id": "event-registration-confirmation",
    "name": "Registration in → confirmation out + attendee row",
    "description": "Event registration webhook → AI writes a personalised confirmation (what, where, when, their ticket type) → you approve → the attendee gets it on WhatsApp and email and their row is filed in your attendees sheet, so nobody waits days for a confirmation.",
    "category": "Events",
    "nodeCount": 34,
    "edgeCount": 43,
    "nodeTypes": [
      "webhook_trigger",
      "ai_agent",
      "mapper",
      "human_approval",
      "whatsapp_message"
    ],
    "needs": [
      "AI provider key (9 steps)",
      "Slack connection",
      "Twilio (WhatsApp) connection",
      "Gmail connection (3 steps)",
      "Google Sheets connection (6 steps)",
      "Spreadsheet and range (6 steps)"
    ]
  },
  {
    "id": "event-checkin-qr-router",
    "name": "QR scan → welcome or duplicate alert",
    "description": "Check-in scan webhook → first scan: the attendee gets a WhatsApp welcome with their badge/seat line and the check-in is filed → duplicate scan: your organiser gets the alert with the ticket code so badge sharing is caught at the door.",
    "category": "Events",
    "nodeCount": 34,
    "edgeCount": 45,
    "nodeTypes": [
      "webhook_trigger",
      "condition",
      "human_approval",
      "whatsapp_message",
      "spreadsheet"
    ],
    "needs": [
      "AI provider key (7 steps)",
      "Slack connection",
      "Twilio (WhatsApp) connection (2 steps)",
      "Gmail connection (2 steps)",
      "Google Sheets connection (7 steps)",
      "Spreadsheet and range (7 steps)"
    ]
  },
  {
    "id": "post-event-feedback-nps",
    "name": "Event feedback → thank-you or recovery router",
    "description": "Post-event feedback webhook → AI grades the free-text feedback into promoter / passive / detractor, flags testimonial candidates and writes the right reply → detractor: the organiser gets a Slack recovery alert and the row is flagged → promoter or passive: the attendee gets the thank-you on WhatsApp and the row is filed with the testimonial flag.",
    "category": "Events",
    "nodeCount": 37,
    "edgeCount": 48,
    "nodeTypes": [
      "webhook_trigger",
      "ai_agent",
      "mapper",
      "condition",
      "human_approval"
    ],
    "needs": [
      "AI provider key (9 steps)",
      "Slack connection (2 steps)",
      "Twilio (WhatsApp) connection",
      "Gmail connection (2 steps)",
      "Google Sheets connection (7 steps)",
      "Spreadsheet and range (7 steps)"
    ]
  },
  {
    "id": "meeting-notes-action-items",
    "name": "Meeting notes → decisions + action items digest",
    "description": "Meeting-notes webhook (paste the transcript or your raw notes) → AI extracts the decisions made and the action items with owners and due dates → everything is filed in your decisions sheet and a digest posts to the team Slack channel, so the meeting survives past the meeting.",
    "category": "Productivity",
    "nodeCount": 32,
    "edgeCount": 41,
    "nodeTypes": [
      "webhook_trigger",
      "ai_agent",
      "mapper",
      "human_approval",
      "spreadsheet"
    ],
    "needs": [
      "AI provider key (8 steps)",
      "Slack connection (2 steps)",
      "Gmail connection (2 steps)",
      "Google Sheets connection (6 steps)",
      "Spreadsheet and range (6 steps)"
    ]
  },
  {
    "id": "ai-rfp-requirement-extractor",
    "name": "RFP in → go / no-go triage",
    "description": "RFP webhook → AI pulls out the requirements, scores the fit against your strengths and returns go or no-go with reasons → go: you approve the pursuit, #sales gets the brief and the pursuit is filed → no-go: the pass decision and reasons go to #sales and the RFP is archived in the sheet.",
    "category": "Sales",
    "nodeCount": 37,
    "edgeCount": 48,
    "nodeTypes": [
      "webhook_trigger",
      "ai_agent",
      "mapper",
      "condition",
      "human_approval"
    ],
    "needs": [
      "AI provider key (9 steps)",
      "Slack connection (3 steps)",
      "Gmail connection (2 steps)",
      "Google Sheets connection (7 steps)",
      "Spreadsheet and range (7 steps)"
    ]
  },
  {
    "id": "sales-call-notes-crm-sync",
    "name": "Call transcript → CRM row + follow-up draft",
    "description": "Call-logged webhook → AI extracts the outcome (won / advanced / stalled / lost), the objections raised, the agreed next step and drafts the follow-up email from the transcript → you approve → the email goes to the contact, the call is filed in your CRM sheet and #sales gets the pipeline note.",
    "category": "Sales",
    "nodeCount": 34,
    "edgeCount": 43,
    "nodeTypes": [
      "webhook_trigger",
      "ai_agent",
      "mapper",
      "human_approval",
      "gmail_send"
    ],
    "needs": [
      "AI provider key (9 steps)",
      "Slack connection (2 steps)",
      "Gmail connection (3 steps)",
      "Google Sheets connection (6 steps)",
      "Spreadsheet and range (6 steps)"
    ]
  },
  {
    "id": "contract-expiry-vendor-router",
    "name": "Vendor contract check → renewal router",
    "description": "Contract-check webhook (fire it daily per contract, it carries days_left) → inside 90 days: AI drafts the renewal/renegotiation notice → you approve → the vendor gets the email, the owner gets the WhatsApp and the decision is filed → outside 90 days: the row is filed as \"no action yet\", nothing bothers anyone.",
    "category": "Legal",
    "nodeCount": 37,
    "edgeCount": 45,
    "nodeTypes": [
      "webhook_trigger",
      "condition",
      "ai_agent",
      "mapper",
      "human_approval"
    ],
    "needs": [
      "AI provider key (10 steps)",
      "Slack connection",
      "Twilio (WhatsApp) connection",
      "Gmail connection (3 steps)",
      "Google Sheets connection (6 steps)",
      "Spreadsheet and range (6 steps)"
    ]
  },
  {
    "id": "nda-signature-dispatch",
    "name": "New vendor → NDA sign request",
    "description": "New-vendor webhook → AI writes the NDA sign request with what data the vendor will touch and why the NDA matters → you approve → the vendor gets the sign-request email with your e-sign link and a WhatsApp heads-up, and the dispatch is tracked in your NDA sheet.",
    "category": "Legal",
    "nodeCount": 35,
    "edgeCount": 43,
    "nodeTypes": [
      "webhook_trigger",
      "ai_agent",
      "mapper",
      "human_approval",
      "gmail_send"
    ],
    "needs": [
      "AI provider key (10 steps)",
      "Slack connection",
      "Twilio (WhatsApp) connection",
      "Gmail connection (3 steps)",
      "Google Sheets connection (6 steps)",
      "Spreadsheet and range (6 steps)"
    ]
  },
  {
    "id": "invoice-paid-billing-doc",
    "name": "Payment in → itemised invoice doc",
    "description": "Payment-received webhook → AI writes the itemised invoice summary from what was actually bought (it never invents line items or amounts) → you approve → the customer gets the invoice on email and WhatsApp and the issued row is filed in your revenue sheet.",
    "category": "Finance",
    "nodeCount": 35,
    "edgeCount": 43,
    "nodeTypes": [
      "webhook_trigger",
      "ai_agent",
      "mapper",
      "human_approval",
      "gmail_send"
    ],
    "needs": [
      "AI provider key (10 steps)",
      "Slack connection",
      "Twilio (WhatsApp) connection",
      "Gmail connection (3 steps)",
      "Google Sheets connection (6 steps)",
      "Spreadsheet and range (6 steps)"
    ]
  },
  {
    "id": "bank-statement-recon-matcher",
    "name": "Statement line → open-invoice matcher",
    "description": "Bank statement webhook → reads your open-invoices sheet → AI matches the payment to the right invoice (amount, payer and reference together) → matched: the reconciled row is filed and your accountant is emailed → unmatched: the exception is filed and #finance gets the alert, so nothing sits unapplied.",
    "category": "Finance",
    "nodeCount": 39,
    "edgeCount": 50,
    "nodeTypes": [
      "webhook_trigger",
      "spreadsheet",
      "ai_agent",
      "mapper",
      "condition"
    ],
    "needs": [
      "AI provider key (10 steps)",
      "Slack connection (2 steps)",
      "Gmail connection (3 steps)",
      "Google Sheets connection (8 steps)",
      "Spreadsheet and range (8 steps)"
    ]
  },
  {
    "id": "payroll-cutoff-approval",
    "name": "Payroll cutoff → variance check + approval",
    "description": "Payroll-cutoff webhook → reads your timesheet-totals sheet → AI sums the totals, flags anomalies (missing hours, overtime spikes, ghost rows) and states whether the run is ready → you approve with the anomalies in front of you → finance gets the payroll summary email and the run is filed. Payroll never moves on a bad sheet again.",
    "category": "HR",
    "nodeCount": 37,
    "edgeCount": 45,
    "nodeTypes": [
      "webhook_trigger",
      "spreadsheet",
      "ai_agent",
      "mapper",
      "human_approval"
    ],
    "needs": [
      "AI provider key (11 steps)",
      "Slack connection",
      "Twilio (WhatsApp) connection",
      "Gmail connection (3 steps)",
      "Google Sheets connection (7 steps)",
      "Spreadsheet and range (7 steps)"
    ]
  },
  {
    "id": "insurance-claim-intake-router",
    "name": "Claim submitted → FNOL check + adjuster router",
    "description": "Claim-submission webhook → AI checks the first notice of loss against the mandatory intake set (policy, incident date, description, supporting docs), grades severity and writes the customer acknowledgement → complete: the customer gets the ack on WhatsApp, the adjuster is emailed and the claim is filed → incomplete: the customer gets exactly what is missing on WhatsApp and the claim is filed open.",
    "category": "Insurance",
    "nodeCount": 38,
    "edgeCount": 51,
    "nodeTypes": [
      "webhook_trigger",
      "ai_agent",
      "mapper",
      "condition",
      "human_approval"
    ],
    "needs": [
      "AI provider key (9 steps)",
      "Slack connection",
      "Twilio (WhatsApp) connection (2 steps)",
      "Gmail connection (3 steps)",
      "Google Sheets connection (7 steps)",
      "Spreadsheet and range (7 steps)"
    ]
  },
  {
    "id": "policy-renewal-retention-router",
    "name": "Policy renewal due → standard or retention router",
    "description": "Policy-renewal webhook → AI writes the renewal reminder with the premium and what happens if it lapses → low-risk policies (no claims in the last year): you approve the standard reminder → the customer gets it on email and WhatsApp → multi-claim policies: you approve the retention offer instead and the account manager gets the save-call task — the renewal is filed either way.",
    "category": "Insurance",
    "nodeCount": 40,
    "edgeCount": 52,
    "nodeTypes": [
      "webhook_trigger",
      "ai_agent",
      "mapper",
      "condition",
      "human_approval"
    ],
    "needs": [
      "AI provider key (10 steps)",
      "Slack connection",
      "Twilio (WhatsApp) connection (2 steps)",
      "Gmail connection (4 steps)",
      "Google Sheets connection (7 steps)",
      "Spreadsheet and range (7 steps)"
    ]
  },
  {
    "id": "loan-application-triage-router",
    "name": "Loan application → approve / review / decline router",
    "description": "Loan-application webhook → AI assesses the submitted data into a credit band (approve / review / decline) with the reasons spelled out → approve: the offer email is drafted for your approval and the decision is filed → review: the underwriters get the file on Slack → decline: you approve the respectful decline notice → every band is filed in the decisions sheet.",
    "category": "Finance",
    "nodeCount": 40,
    "edgeCount": 54,
    "nodeTypes": [
      "webhook_trigger",
      "ai_agent",
      "mapper",
      "router",
      "human_approval"
    ],
    "needs": [
      "AI provider key (9 steps)",
      "Slack connection (2 steps)",
      "Gmail connection (4 steps)",
      "Google Sheets connection (8 steps)",
      "Spreadsheet and range (8 steps)"
    ]
  },
  {
    "id": "kyc-doc-checklist-gate",
    "name": "KYC submitted → doc checklist gate",
    "description": "KYC-submission webhook → AI checks the documents against the required set (government ID, proof of address, selfie/liveness, bank verification) → complete: you approve the activation, the customer gets the welcome email and the register is updated → incomplete: the customer gets exactly what is missing on WhatsApp and the register holds the case open.",
    "category": "Finance",
    "nodeCount": 37,
    "edgeCount": 48,
    "nodeTypes": [
      "webhook_trigger",
      "ai_agent",
      "mapper",
      "condition",
      "human_approval"
    ],
    "needs": [
      "AI provider key (9 steps)",
      "Slack connection",
      "Twilio (WhatsApp) connection",
      "Gmail connection (3 steps)",
      "Google Sheets connection (7 steps)",
      "Spreadsheet and range (7 steps)"
    ]
  },
  {
    "id": "machine-downtime-maintenance-ticket",
    "name": "Machine alert → maintenance ticket + escalation",
    "description": "Machine-sensor webhook → AI grades the downtime severity from the alert and the minutes already lost, writes the ticket and the first checks → critical: you approve, the technician gets the urgent WhatsApp, the plant manager is emailed and the ticket is filed → non-critical: the ticket is filed and the technician gets the standard WhatsApp.",
    "category": "Manufacturing",
    "nodeCount": 38,
    "edgeCount": 51,
    "nodeTypes": [
      "webhook_trigger",
      "ai_agent",
      "mapper",
      "condition",
      "human_approval"
    ],
    "needs": [
      "AI provider key (9 steps)",
      "Slack connection",
      "Twilio (WhatsApp) connection (2 steps)",
      "Gmail connection (3 steps)",
      "Google Sheets connection (7 steps)",
      "Spreadsheet and range (7 steps)"
    ]
  },
  {
    "id": "production-shift-handover-digest",
    "name": "Shift end → handover digest to the next lead",
    "description": "Shift-end webhook → reads your production-log sheet for the day → AI writes the handover: output vs target, scrap/quality notes, machine status, what the next shift must pick up → the next shift lead gets it on WhatsApp, the plant manager gets the email copy and the handover is filed.",
    "category": "Manufacturing",
    "nodeCount": 36,
    "edgeCount": 46,
    "nodeTypes": [
      "webhook_trigger",
      "spreadsheet",
      "ai_agent",
      "mapper",
      "human_approval"
    ],
    "needs": [
      "AI provider key (10 steps)",
      "Slack connection",
      "Twilio (WhatsApp) connection",
      "Gmail connection (3 steps)",
      "Google Sheets connection (7 steps)",
      "Spreadsheet and range (7 steps)"
    ]
  },
  {
    "id": "qc-defect-router",
    "name": "QC inspection → quarantine or rework router",
    "description": "QC-inspection webhook → AI classifies the defect and its severity → critical (safety or full-batch): you approve the quarantine, QA gets the WhatsApp, the supplier gets the quality-claim email and the batch is filed → minor: the rework task is filed and QA gets the standard WhatsApp.",
    "category": "Manufacturing",
    "nodeCount": 38,
    "edgeCount": 51,
    "nodeTypes": [
      "webhook_trigger",
      "ai_agent",
      "mapper",
      "condition",
      "human_approval"
    ],
    "needs": [
      "AI provider key (9 steps)",
      "Slack connection",
      "Twilio (WhatsApp) connection (2 steps)",
      "Gmail connection (3 steps)",
      "Google Sheets connection (7 steps)",
      "Spreadsheet and range (7 steps)"
    ]
  },
  {
    "id": "student-progress-nudge-router",
    "name": "Stalled learner → tutor nudge router",
    "description": "LMS progress webhook → learners idle 7+ days: AI writes the personal nudge (which lesson they stopped at, one concrete reason to finish) → you approve → they get it on WhatsApp and email and the nudge is filed → learners on track: the row is filed quietly, nothing is sent.",
    "category": "Education",
    "nodeCount": 36,
    "edgeCount": 46,
    "nodeTypes": [
      "webhook_trigger",
      "condition",
      "ai_agent",
      "mapper",
      "human_approval"
    ],
    "needs": [
      "AI provider key (9 steps)",
      "Slack connection",
      "Twilio (WhatsApp) connection",
      "Gmail connection (3 steps)",
      "Google Sheets connection (6 steps)",
      "Spreadsheet and range (6 steps)"
    ]
  },
  {
    "id": "quiz-grade-result-router",
    "name": "Quiz submission → graded pass / remedial router",
    "description": "Quiz-submission webhook → AI grades the short answers against the MCQ score your LMS already produced and rules pass or fail → pass: the student gets the congratulation email with their score and the result is filed → fail: the student gets the specific feedback + remedial links on WhatsApp and the result is filed with the re-take flag.",
    "category": "Education",
    "nodeCount": 38,
    "edgeCount": 51,
    "nodeTypes": [
      "webhook_trigger",
      "ai_agent",
      "mapper",
      "condition",
      "human_approval"
    ],
    "needs": [
      "AI provider key (9 steps)",
      "Slack connection",
      "Twilio (WhatsApp) connection",
      "Gmail connection (4 steps)",
      "Google Sheets connection (7 steps)",
      "Spreadsheet and range (7 steps)"
    ]
  },
  {
    "id": "donation-thankyou-receipt",
    "name": "Donation in → thank-you + major-donor router",
    "description": "Donation webhook → AI writes the personal thank-you (their campaign, what it funds) → you approve → the donor gets the receipt on email and WhatsApp and the gift is filed in your donations sheet → gifts of NGN 100,000+ also open the stewardship task row so a human calls the major donor within 48 hours.",
    "category": "Community",
    "nodeCount": 37,
    "edgeCount": 46,
    "nodeTypes": [
      "webhook_trigger",
      "ai_agent",
      "mapper",
      "human_approval",
      "gmail_send"
    ],
    "needs": [
      "AI provider key (10 steps)",
      "Slack connection",
      "Twilio (WhatsApp) connection",
      "Gmail connection (3 steps)",
      "Google Sheets connection (7 steps)",
      "Spreadsheet and range (7 steps)"
    ]
  },
  {
    "id": "volunteer-shift-reminder-router",
    "name": "Volunteer signup → confirm or waitlist router",
    "description": "Shift-signup webhook → slot open: the volunteer gets the WhatsApp confirmation with the date, time and role, and the roster row is filed → slot already filled: the coordinator gets the alert, the volunteer is waitlisted on WhatsApp and the waitlist row is filed.",
    "category": "Community",
    "nodeCount": 36,
    "edgeCount": 47,
    "nodeTypes": [
      "webhook_trigger",
      "condition",
      "human_approval",
      "whatsapp_message",
      "spreadsheet"
    ],
    "needs": [
      "AI provider key (8 steps)",
      "Slack connection",
      "Twilio (WhatsApp) connection (3 steps)",
      "Gmail connection (2 steps)",
      "Google Sheets connection (7 steps)",
      "Spreadsheet and range (7 steps)"
    ]
  },
  {
    "id": "shipment-delay-customer-notifier",
    "name": "Carrier delay → apology + revised ETA (repeat escalates)",
    "description": "Carrier-exception webhook → AI writes the apology with the carrier's revised ETA (no invented dates) → you approve → the customer gets it on email and WhatsApp and the exception is filed → a REPEAT delay routes the same apology but also escalates to #support with the repeat flag so CS calls the customer.",
    "category": "Logistics",
    "nodeCount": 36,
    "edgeCount": 45,
    "nodeTypes": [
      "webhook_trigger",
      "ai_agent",
      "mapper",
      "human_approval",
      "gmail_send"
    ],
    "needs": [
      "AI provider key (10 steps)",
      "Slack connection (2 steps)",
      "Twilio (WhatsApp) connection",
      "Gmail connection (3 steps)",
      "Google Sheets connection (6 steps)",
      "Spreadsheet and range (6 steps)"
    ]
  },
  {
    "id": "driver-daily-dispatch-sheet",
    "name": "Morning dispatch → route sheet to the driver",
    "description": "Dispatch-morning webhook → reads your pending-deliveries sheet → AI assigns the stops into a route order (nearest-zone clustering from the addresses given, hardest windows first) and writes the driver sheet → you approve → the driver gets the route sheet on WhatsApp, dispatch is filed and the depot manager gets the summary email.",
    "category": "Logistics",
    "nodeCount": 36,
    "edgeCount": 46,
    "nodeTypes": [
      "webhook_trigger",
      "spreadsheet",
      "ai_agent",
      "mapper",
      "human_approval"
    ],
    "needs": [
      "AI provider key (10 steps)",
      "Slack connection",
      "Twilio (WhatsApp) connection",
      "Gmail connection (3 steps)",
      "Google Sheets connection (7 steps)",
      "Spreadsheet and range (7 steps)"
    ]
  },
  {
    "id": "whatsapp-loyalty-points-tier",
    "name": "Order paid → loyalty points + tier reward",
    "description": "Order-paid webhook → AI writes the points update in the customer's balance terms → under the reward threshold: you approve the balance update and the customer gets it on WhatsApp → crossing the threshold: the same update plus their earned reward voucher goes out and the reward is filed — the points ledger row lands either way.",
    "category": "E-commerce",
    "nodeCount": 37,
    "edgeCount": 48,
    "nodeTypes": [
      "webhook_trigger",
      "ai_agent",
      "mapper",
      "condition",
      "human_approval"
    ],
    "needs": [
      "AI provider key (9 steps)",
      "Slack connection",
      "Twilio (WhatsApp) connection (2 steps)",
      "Gmail connection (2 steps)",
      "Google Sheets connection (7 steps)",
      "Spreadsheet and range (7 steps)"
    ]
  },
  {
    "id": "teams-incident-broadcast",
    "name": "Teams incident broadcast",
    "description": "Webhook (Sentry, custom monitor) → AI writes a one-paragraph summary and impact list → you approve → posts the message to a Microsoft Teams channel via the Graph API. Set the team_id and channel_id on the Teams step before running.",
    "category": "DevOps",
    "nodeCount": 30,
    "edgeCount": 38,
    "nodeTypes": [
      "webhook_trigger",
      "ai_agent",
      "human_approval",
      "integration_action",
      "set_variable"
    ],
    "needs": [
      "AI provider key (8 steps)",
      "Slack connection",
      "App connection",
      "Gmail connection (2 steps)",
      "Google Sheets connection (5 steps)",
      "Spreadsheet and range (5 steps)"
    ]
  },
  {
    "id": "discord-new-member-welcome",
    "name": "Discord new member welcome",
    "description": "Manual trigger (run on join) → looks up the new member by ID → AI writes a personalized welcome message → you approve → posts it to a Discord channel via the bot.",
    "category": "Community",
    "nodeCount": 30,
    "edgeCount": 38,
    "nodeTypes": [
      "manual_trigger",
      "ai_agent",
      "human_approval",
      "integration_action",
      "set_variable"
    ],
    "needs": [
      "AI provider key (8 steps)",
      "Slack connection",
      "App connection",
      "Gmail connection (2 steps)",
      "Google Sheets connection (5 steps)",
      "Spreadsheet and range (5 steps)"
    ]
  },
  {
    "id": "telegram-customer-reply",
    "name": "Telegram customer reply assistant",
    "description": "Webhook (your bot forwards incoming Telegram messages) → AI drafts a polite reply → you approve → sends the reply to the same chat through the Telegram Bot API.",
    "category": "Customer Support",
    "nodeCount": 30,
    "edgeCount": 38,
    "nodeTypes": [
      "webhook_trigger",
      "ai_agent",
      "human_approval",
      "integration_action",
      "set_variable"
    ],
    "needs": [
      "AI provider key (8 steps)",
      "Slack connection",
      "App connection",
      "Gmail connection (2 steps)",
      "Google Sheets connection (5 steps)",
      "Spreadsheet and range (5 steps)"
    ]
  },
  {
    "id": "gdrive-folder-on-deal-won",
    "name": "Google Drive folder on deal won",
    "description": "Webhook (CRM fires when a deal is won) → you approve → creates a project folder in Google Drive → you approve again → shares it with the account manager → logs the link in your Sheet.",
    "category": "Sales",
    "nodeCount": 33,
    "edgeCount": 42,
    "nodeTypes": [
      "webhook_trigger",
      "human_approval",
      "integration_action",
      "human_approval",
      "integration_action"
    ],
    "needs": [
      "AI provider key (8 steps)",
      "Slack connection",
      "App connection (2 steps)",
      "Gmail connection (2 steps)",
      "Google Sheets connection (6 steps)",
      "Spreadsheet and range (6 steps)"
    ]
  },
  {
    "id": "paypal-refund-on-approval",
    "name": "PayPal refund on approval",
    "description": "Webhook (your support tool escalates a refund request) → looks up the PayPal capture → you approve the refund amount → issues the refund through PayPal and logs it in your Sheet.",
    "category": "Ecommerce",
    "nodeCount": 30,
    "edgeCount": 38,
    "nodeTypes": [
      "webhook_trigger",
      "human_approval",
      "integration_action",
      "spreadsheet",
      "set_variable"
    ],
    "needs": [
      "AI provider key (7 steps)",
      "Slack connection",
      "App connection",
      "Gmail connection (2 steps)",
      "Google Sheets connection (6 steps)",
      "Spreadsheet and range (6 steps)"
    ]
  },
  {
    "id": "activecampaign-welcome-on-signup",
    "name": "ActiveCampaign welcome on signup",
    "description": "Webhook (your form sends a new signup with `welcome_list_id`) → AI drafts a welcome subject and body → you approve → creates the contact in ActiveCampaign → you approve again → adds them to the welcome list. Set the welcome_list_id on the webhook payload, or hardcode the list_id on the Add step.",
    "category": "Marketing",
    "nodeCount": 35,
    "edgeCount": 44,
    "nodeTypes": [
      "webhook_trigger",
      "ai_agent",
      "human_approval",
      "integration_action",
      "human_approval"
    ],
    "needs": [
      "AI provider key (10 steps)",
      "Slack connection",
      "App connection (2 steps)",
      "Gmail connection (2 steps)",
      "Google Sheets connection (6 steps)",
      "Spreadsheet and range (6 steps)"
    ]
  },
  {
    "id": "convertkit-tag-on-purchase",
    "name": "ConvertKit tag on purchase",
    "description": "Webhook (your checkout fires on purchase with `tag_ids` array — the ConvertKit tag IDs to apply) → you approve → applies each tag to the subscriber in ConvertKit. AI suggests which tags to apply from your catalog; the webhook author picks the tag_ids.",
    "category": "Marketing",
    "nodeCount": 33,
    "edgeCount": 42,
    "nodeTypes": [
      "webhook_trigger",
      "ai_agent",
      "human_approval",
      "integration_action",
      "integration_action"
    ],
    "needs": [
      "AI provider key (9 steps)",
      "Slack connection",
      "App connection (2 steps)",
      "Gmail connection (2 steps)",
      "Google Sheets connection (6 steps)",
      "Spreadsheet and range (6 steps)"
    ]
  },
  {
    "id": "razorpay-capture-on-approval",
    "name": "Razorpay capture on approval",
    "description": "Webhook (Razorpay authorization webhook) → you approve the final amount → captures the payment in Razorpay and logs the result in your Sheet.",
    "category": "Ecommerce",
    "nodeCount": 30,
    "edgeCount": 38,
    "nodeTypes": [
      "webhook_trigger",
      "human_approval",
      "integration_action",
      "spreadsheet",
      "set_variable"
    ],
    "needs": [
      "AI provider key (7 steps)",
      "Slack connection",
      "App connection",
      "Gmail connection (2 steps)",
      "Google Sheets connection (6 steps)",
      "Spreadsheet and range (6 steps)"
    ]
  },
  {
    "id": "square-order-on-webhook",
    "name": "Square order on webhook",
    "description": "Webhook (your storefront order event — sends location_id and items array) → you approve → creates an order in Square for the same items and logs the order ID in your Sheet.",
    "category": "Ecommerce",
    "nodeCount": 30,
    "edgeCount": 38,
    "nodeTypes": [
      "webhook_trigger",
      "human_approval",
      "integration_action",
      "spreadsheet",
      "set_variable"
    ],
    "needs": [
      "AI provider key (7 steps)",
      "Slack connection",
      "App connection",
      "Gmail connection (2 steps)",
      "Google Sheets connection (6 steps)",
      "Spreadsheet and range (6 steps)"
    ]
  },
  {
    "id": "woocommerce-order-status-update",
    "name": "WooCommerce order status update",
    "description": "Webhook (your fulfillment tool marks an order shipped) → you approve → updates the WooCommerce order status to \"completed\" and logs the change.",
    "category": "Ecommerce",
    "nodeCount": 30,
    "edgeCount": 38,
    "nodeTypes": [
      "webhook_trigger",
      "human_approval",
      "integration_action",
      "spreadsheet",
      "set_variable"
    ],
    "needs": [
      "AI provider key (7 steps)",
      "Slack connection",
      "App connection",
      "Gmail connection (2 steps)",
      "Google Sheets connection (6 steps)",
      "Spreadsheet and range (6 steps)"
    ]
  },
  {
    "id": "pipedrive-deal-on-form",
    "name": "Pipedrive deal on form submission",
    "description": "Webhook (your Typeform or webform) → AI classifies the lead and suggests a deal title, value and confidence in a free-text reply → you approve → creates the deal in Pipedrive and logs it.",
    "category": "Sales",
    "nodeCount": 32,
    "edgeCount": 40,
    "nodeTypes": [
      "webhook_trigger",
      "ai_agent",
      "human_approval",
      "integration_action",
      "spreadsheet"
    ],
    "needs": [
      "AI provider key (9 steps)",
      "Slack connection",
      "App connection",
      "Gmail connection (2 steps)",
      "Google Sheets connection (6 steps)",
      "Spreadsheet and range (6 steps)"
    ]
  },
  {
    "id": "zoho-lead-on-event",
    "name": "Zoho CRM lead from event webhook",
    "description": "Webhook (webinar or download event) → AI drafts a one-line follow-up note → you approve → creates the lead in Zoho CRM and logs it.",
    "category": "Sales",
    "nodeCount": 32,
    "edgeCount": 40,
    "nodeTypes": [
      "webhook_trigger",
      "ai_agent",
      "human_approval",
      "integration_action",
      "spreadsheet"
    ],
    "needs": [
      "AI provider key (9 steps)",
      "Slack connection",
      "App connection",
      "Gmail connection (2 steps)",
      "Google Sheets connection (6 steps)",
      "Spreadsheet and range (6 steps)"
    ]
  },
  {
    "id": "intercom-message-on-flag",
    "name": "Intercom message on flagged conversation",
    "description": "Webhook (your triage tool flags a conversation) → AI drafts a customer reply → you approve → sends the message through Intercom to the same contact.",
    "category": "Customer Support",
    "nodeCount": 32,
    "edgeCount": 40,
    "nodeTypes": [
      "webhook_trigger",
      "ai_agent",
      "human_approval",
      "integration_action",
      "spreadsheet"
    ],
    "needs": [
      "AI provider key (9 steps)",
      "Slack connection",
      "App connection",
      "Gmail connection (2 steps)",
      "Google Sheets connection (6 steps)",
      "Spreadsheet and range (6 steps)"
    ]
  },
  {
    "id": "sentry-resolve-on-deploy",
    "name": "Sentry resolve issue on deploy",
    "description": "Webhook (your deploy webhook) → AI matches the deployed commit to recent Sentry issues → you approve → marks the matched issues as resolved in Sentry.",
    "category": "DevOps",
    "nodeCount": 30,
    "edgeCount": 38,
    "nodeTypes": [
      "webhook_trigger",
      "human_approval",
      "integration_action",
      "spreadsheet",
      "set_variable"
    ],
    "needs": [
      "AI provider key (7 steps)",
      "Slack connection",
      "App connection",
      "Gmail connection (2 steps)",
      "Google Sheets connection (6 steps)",
      "Spreadsheet and range (6 steps)"
    ]
  },
  {
    "id": "twilio-voice-emergency-call",
    "name": "Twilio Voice emergency call",
    "description": "Webhook (your alerting tool fires a P1) → AI writes a short script for the call → you approve → places an outbound Twilio voice call that reads the script and notifies the on-call engineer.",
    "category": "DevOps",
    "nodeCount": 32,
    "edgeCount": 40,
    "nodeTypes": [
      "webhook_trigger",
      "ai_agent",
      "human_approval",
      "integration_action",
      "spreadsheet"
    ],
    "needs": [
      "AI provider key (9 steps)",
      "Slack connection",
      "App connection",
      "Gmail connection (2 steps)",
      "Google Sheets connection (6 steps)",
      "Spreadsheet and range (6 steps)"
    ]
  },
  {
    "id": "basecamp-todo-on-issue",
    "name": "Basecamp to-do on issue",
    "description": "Webhook (GitHub issue or your bug tracker) → AI summarizes the issue into a single-line to-do → you approve → creates the to-do in a Basecamp to-do list.",
    "category": "Productivity",
    "nodeCount": 32,
    "edgeCount": 40,
    "nodeTypes": [
      "webhook_trigger",
      "ai_agent",
      "human_approval",
      "integration_action",
      "spreadsheet"
    ],
    "needs": [
      "AI provider key (9 steps)",
      "Slack connection",
      "App connection",
      "Gmail connection (2 steps)",
      "Google Sheets connection (6 steps)",
      "Spreadsheet and range (6 steps)"
    ]
  },
  {
    "id": "brevo-transactional-email",
    "name": "Brevo transactional email",
    "description": "Webhook (your product event) → AI drafts a transactional email subject and body → you approve → sends the email through the Brevo SMTP API. The webhook must include a verified `from_email` sender address.",
    "category": "Marketing",
    "nodeCount": 32,
    "edgeCount": 40,
    "nodeTypes": [
      "webhook_trigger",
      "ai_agent",
      "human_approval",
      "integration_action",
      "spreadsheet"
    ],
    "needs": [
      "AI provider key (9 steps)",
      "Slack connection",
      "App connection",
      "Gmail connection (2 steps)",
      "Google Sheets connection (6 steps)",
      "Spreadsheet and range (6 steps)"
    ]
  },
  {
    "id": "constant-contact-signup",
    "name": "Constant Contact signup pipeline",
    "description": "Webhook (your signup form) → AI suggests a list to add the contact to → you approve → creates the contact in Constant Contact and adds them to that list.",
    "category": "Marketing",
    "nodeCount": 32,
    "edgeCount": 40,
    "nodeTypes": [
      "webhook_trigger",
      "ai_agent",
      "human_approval",
      "integration_action",
      "spreadsheet"
    ],
    "needs": [
      "AI provider key (9 steps)",
      "Slack connection",
      "App connection",
      "Gmail connection (2 steps)",
      "Google Sheets connection (6 steps)",
      "Spreadsheet and range (6 steps)"
    ]
  },
  {
    "id": "greenhouse-candidate-from-form",
    "name": "Greenhouse candidate from application form",
    "description": "Webhook (your careers form) → AI extracts structured candidate fields → you approve → creates the candidate in Greenhouse with the parsed fields.",
    "category": "HR",
    "nodeCount": 32,
    "edgeCount": 40,
    "nodeTypes": [
      "webhook_trigger",
      "ai_agent",
      "human_approval",
      "integration_action",
      "spreadsheet"
    ],
    "needs": [
      "AI provider key (9 steps)",
      "Slack connection",
      "App connection",
      "Gmail connection (2 steps)",
      "Google Sheets connection (6 steps)",
      "Spreadsheet and range (6 steps)"
    ]
  },
  {
    "id": "lever-candidate-from-referral",
    "name": "Lever candidate from referral",
    "description": "Webhook (your employee referral form) → AI drafts a brief note about why the candidate is a fit → you approve creating the candidate → creates it in Lever → you approve the note → adds the note to the candidate.",
    "category": "HR",
    "nodeCount": 35,
    "edgeCount": 44,
    "nodeTypes": [
      "webhook_trigger",
      "ai_agent",
      "human_approval",
      "integration_action",
      "human_approval"
    ],
    "needs": [
      "AI provider key (10 steps)",
      "Slack connection",
      "App connection (2 steps)",
      "Gmail connection (2 steps)",
      "Google Sheets connection (6 steps)",
      "Spreadsheet and range (6 steps)"
    ]
  },
  {
    "id": "bamboohr-time-off-reminder",
    "name": "BambooHR time-off reminder",
    "description": "Manual run (schedule this workflow for Monday 9 AM) → lists BambooHR time-off requests open this week → AI writes a one-line Slack reminder → you approve → posts to the team channel so people know who is out.",
    "category": "HR",
    "nodeCount": 32,
    "edgeCount": 40,
    "nodeTypes": [
      "manual_trigger",
      "integration_action",
      "ai_agent",
      "human_approval",
      "slack_message"
    ],
    "needs": [
      "AI provider key (9 steps)",
      "Slack connection (2 steps)",
      "App connection",
      "Gmail connection (2 steps)",
      "Google Sheets connection (5 steps)",
      "Spreadsheet and range (5 steps)"
    ]
  },
  {
    "id": "gusto-new-employee-on-hire",
    "name": "Gusto new employee on hire",
    "description": "Webhook (your HR tool fires on hire) → AI drafts a welcome message and equipment list → you approve → creates the employee in Gusto and logs the equipment request.",
    "category": "HR",
    "nodeCount": 32,
    "edgeCount": 40,
    "nodeTypes": [
      "webhook_trigger",
      "ai_agent",
      "human_approval",
      "integration_action",
      "spreadsheet"
    ],
    "needs": [
      "AI provider key (9 steps)",
      "Slack connection",
      "App connection",
      "Gmail connection (2 steps)",
      "Google Sheets connection (6 steps)",
      "Spreadsheet and range (6 steps)"
    ]
  },
  {
    "id": "mixpanel-track-on-event",
    "name": "Mixpanel track on product event",
    "description": "Webhook (your product event) → you approve → tracks the event in Mixpanel with the supplied properties, so you can measure it without instrumenting the client.",
    "category": "Analytics",
    "nodeCount": 30,
    "edgeCount": 38,
    "nodeTypes": [
      "webhook_trigger",
      "human_approval",
      "integration_action",
      "spreadsheet",
      "set_variable"
    ],
    "needs": [
      "AI provider key (7 steps)",
      "Slack connection",
      "App connection",
      "Gmail connection (2 steps)",
      "Google Sheets connection (6 steps)",
      "Spreadsheet and range (6 steps)"
    ]
  },
  {
    "id": "box-share-on-approval",
    "name": "Box share file on approval",
    "description": "Webhook (your request tool) → you approve → shares the requested Box file by creating an open shared link and logs the link in your Sheet.",
    "category": "Productivity",
    "nodeCount": 30,
    "edgeCount": 38,
    "nodeTypes": [
      "webhook_trigger",
      "human_approval",
      "integration_action",
      "spreadsheet",
      "set_variable"
    ],
    "needs": [
      "AI provider key (7 steps)",
      "Slack connection",
      "App connection",
      "Gmail connection (2 steps)",
      "Google Sheets connection (6 steps)",
      "Spreadsheet and range (6 steps)"
    ]
  },
  {
    "id": "monday-create-item-on-form",
    "name": "Monday.com create item on form submission",
    "description": "Webhook (your intake form) → AI classifies the request and suggests an item name and priority → you approve → creates the item on a Monday.com board (set the board_id when you wire this up).",
    "category": "Productivity",
    "nodeCount": 32,
    "edgeCount": 40,
    "nodeTypes": [
      "webhook_trigger",
      "ai_agent",
      "human_approval",
      "integration_action",
      "spreadsheet"
    ],
    "needs": [
      "AI provider key (9 steps)",
      "Slack connection",
      "App connection",
      "Gmail connection (2 steps)",
      "Google Sheets connection (6 steps)",
      "Spreadsheet and range (6 steps)"
    ]
  },
  {
    "id": "docusign-send-contract-on-approval",
    "name": "DocuSign send contract on approval",
    "description": "Webhook (your CRM fires when a deal closes with `signer_email`, `signer_name`, `document_id`, `document_name`, `document_extension`) → you approve → creates and sends a DocuSign envelope for the signer. The webhook must carry document details (documentId, name, fileExtension) — DocuSign needs those to attach the file.",
    "category": "Sales",
    "nodeCount": 30,
    "edgeCount": 38,
    "nodeTypes": [
      "webhook_trigger",
      "human_approval",
      "integration_action",
      "spreadsheet",
      "set_variable"
    ],
    "needs": [
      "AI provider key (7 steps)",
      "Slack connection",
      "App connection",
      "Gmail connection (2 steps)",
      "Google Sheets connection (6 steps)",
      "Spreadsheet and range (6 steps)"
    ]
  },
  {
    "id": "mailgun-welcome-on-signup",
    "name": "Mailgun welcome on signup",
    "description": "Webhook (your form sends a new signup with `from_email`, `from_name`, `to_email`, `to_name`) → AI drafts a welcome subject and body → you approve → sends the email via Mailgun.",
    "category": "Marketing",
    "nodeCount": 32,
    "edgeCount": 40,
    "nodeTypes": [
      "webhook_trigger",
      "ai_agent",
      "human_approval",
      "integration_action",
      "spreadsheet"
    ],
    "needs": [
      "AI provider key (9 steps)",
      "Slack connection",
      "App connection",
      "Gmail connection (2 steps)",
      "Google Sheets connection (6 steps)",
      "Spreadsheet and range (6 steps)"
    ]
  },
  {
    "id": "postmark-bounce-alert",
    "name": "Postmark bounce alert on webhook",
    "description": "Webhook (your delivery monitor sends a bounce event with `email`, `subject`, `type`, `bounce_id`) → AI drafts a short alert → you approve → posts to Slack and logs the bounce.",
    "category": "Marketing",
    "nodeCount": 31,
    "edgeCount": 40,
    "nodeTypes": [
      "webhook_trigger",
      "ai_agent",
      "human_approval",
      "slack_message",
      "spreadsheet"
    ],
    "needs": [
      "AI provider key (8 steps)",
      "Slack connection (2 steps)",
      "Gmail connection (2 steps)",
      "Google Sheets connection (6 steps)",
      "Spreadsheet and range (6 steps)"
    ]
  },
  {
    "id": "ga4-traffic-anomaly-alert",
    "name": "Google Analytics 4 traffic anomaly alert",
    "description": "Schedule (run daily at 9 AM) → runs a GA4 report for yesterday with a `property_id`, `dimensions` and `metrics` → AI compares the row to the previous week → you approve → posts the anomaly alert to Slack and logs it.",
    "category": "Analytics",
    "nodeCount": 33,
    "edgeCount": 42,
    "nodeTypes": [
      "manual_trigger",
      "integration_action",
      "ai_agent",
      "human_approval",
      "slack_message"
    ],
    "needs": [
      "AI provider key (9 steps)",
      "Slack connection (2 steps)",
      "App connection",
      "Gmail connection (2 steps)",
      "Google Sheets connection (6 steps)",
      "Spreadsheet and range (6 steps)"
    ]
  },
  {
    "id": "plaid-transaction-alert",
    "name": "Plaid transaction alert on large spend",
    "description": "Webhook (your Plaid webhook fires on a new transaction with `transaction_id`, `access_token`, `account_id`, `amount`, `name`, `date`) → AI classifies whether the amount is suspicious → you approve → posts an alert to Slack and logs the transaction.",
    "category": "Finance",
    "nodeCount": 31,
    "edgeCount": 40,
    "nodeTypes": [
      "webhook_trigger",
      "ai_agent",
      "human_approval",
      "slack_message",
      "spreadsheet"
    ],
    "needs": [
      "AI provider key (8 steps)",
      "Slack connection (2 steps)",
      "Gmail connection (2 steps)",
      "Google Sheets connection (6 steps)",
      "Spreadsheet and range (6 steps)"
    ]
  },
  {
    "id": "gitlab-issue-on-bug-report",
    "name": "GitLab issue on bug report",
    "description": "Webhook (your support tool forwards a bug report with `project_id`, `title`, `description`, `severity`) → AI summarizes the report into a GitLab-friendly issue body → you approve → creates the issue in GitLab.",
    "category": "DevOps",
    "nodeCount": 32,
    "edgeCount": 40,
    "nodeTypes": [
      "webhook_trigger",
      "ai_agent",
      "human_approval",
      "integration_action",
      "spreadsheet"
    ],
    "needs": [
      "AI provider key (9 steps)",
      "Slack connection",
      "App connection",
      "Gmail connection (2 steps)",
      "Google Sheets connection (6 steps)",
      "Spreadsheet and range (6 steps)"
    ]
  },
  {
    "id": "vercel-rollback-on-failure",
    "name": "Vercel rollback on deployment failure",
    "description": "Webhook (your monitoring tool fires when the latest production deployment is erroring with `project_id`, `deployment_id`, `team_id`, `error_rate`) → you approve → cancels the deployment and logs the rollback.",
    "category": "DevOps",
    "nodeCount": 30,
    "edgeCount": 38,
    "nodeTypes": [
      "webhook_trigger",
      "human_approval",
      "integration_action",
      "spreadsheet",
      "set_variable"
    ],
    "needs": [
      "AI provider key (7 steps)",
      "Slack connection",
      "App connection",
      "Gmail connection (2 steps)",
      "Google Sheets connection (6 steps)",
      "Spreadsheet and range (6 steps)"
    ]
  },
  {
    "id": "wise-transfer-on-approval",
    "name": "Wise transfer on approval",
    "description": "Webhook (your payout tool requests a Wise transfer with `transfer_id`, `profile_id`) → you approve → cancels the transfer if it was misrouted (Wise transfers cannot be created via the API; this template demonstrates the cancel operation).",
    "category": "Finance",
    "nodeCount": 30,
    "edgeCount": 38,
    "nodeTypes": [
      "webhook_trigger",
      "human_approval",
      "integration_action",
      "spreadsheet",
      "set_variable"
    ],
    "needs": [
      "AI provider key (7 steps)",
      "Slack connection",
      "App connection",
      "Gmail connection (2 steps)",
      "Google Sheets connection (6 steps)",
      "Spreadsheet and range (6 steps)"
    ]
  },
  {
    "id": "amplitude-track-on-purchase",
    "name": "Amplitude track on purchase",
    "description": "Webhook (your checkout fires on purchase with `user_id`, `event_type`, `event_properties`) → you approve → tracks the event in Amplitude and logs it.",
    "category": "Analytics",
    "nodeCount": 30,
    "edgeCount": 38,
    "nodeTypes": [
      "webhook_trigger",
      "human_approval",
      "integration_action",
      "spreadsheet",
      "set_variable"
    ],
    "needs": [
      "AI provider key (7 steps)",
      "Slack connection",
      "App connection",
      "Gmail connection (2 steps)",
      "Google Sheets connection (6 steps)",
      "Spreadsheet and range (6 steps)"
    ]
  },
  {
    "id": "miro-sticky-note-on-feedback",
    "name": "Miro sticky note on customer feedback",
    "description": "Webhook (your feedback tool forwards a customer quote with `board_id`, `content`) → AI formats it as a short sticky note → you approve → creates a sticky note on the Miro board.",
    "category": "Productivity",
    "nodeCount": 32,
    "edgeCount": 40,
    "nodeTypes": [
      "webhook_trigger",
      "ai_agent",
      "human_approval",
      "integration_action",
      "spreadsheet"
    ],
    "needs": [
      "AI provider key (9 steps)",
      "Slack connection",
      "App connection",
      "Gmail connection (2 steps)",
      "Google Sheets connection (6 steps)",
      "Spreadsheet and range (6 steps)"
    ]
  },
  {
    "id": "segment-track-on-purchase",
    "name": "Segment track on purchase",
    "description": "Webhook (your checkout fires on purchase with `user_id`, `event_name`, `properties`) → you approve → tracks the event in Segment.",
    "category": "Analytics",
    "nodeCount": 30,
    "edgeCount": 38,
    "nodeTypes": [
      "webhook_trigger",
      "human_approval",
      "integration_action",
      "spreadsheet",
      "set_variable"
    ],
    "needs": [
      "AI provider key (7 steps)",
      "Slack connection",
      "App connection",
      "Gmail connection (2 steps)",
      "Google Sheets connection (6 steps)",
      "Spreadsheet and range (6 steps)"
    ]
  },
  {
    "id": "cloudinary-upload-on-form",
    "name": "Cloudinary upload on form submission",
    "description": "Webhook (your form sends `file_url` and optional `public_id`) → you approve → uploads the image to Cloudinary.",
    "category": "Marketing",
    "nodeCount": 30,
    "edgeCount": 38,
    "nodeTypes": [
      "webhook_trigger",
      "human_approval",
      "integration_action",
      "spreadsheet",
      "set_variable"
    ],
    "needs": [
      "AI provider key (7 steps)",
      "Slack connection",
      "App connection",
      "Gmail connection (2 steps)",
      "Google Sheets connection (6 steps)",
      "Spreadsheet and range (6 steps)"
    ]
  },
  {
    "id": "bigcommerce-fulfill-order",
    "name": "BigCommerce fulfill order on webhook",
    "description": "Webhook (your fulfillment tool sends `order_id` and `status`) → you approve → updates the BigCommerce order status.",
    "category": "Ecommerce",
    "nodeCount": 30,
    "edgeCount": 38,
    "nodeTypes": [
      "webhook_trigger",
      "human_approval",
      "integration_action",
      "spreadsheet",
      "set_variable"
    ],
    "needs": [
      "AI provider key (7 steps)",
      "Slack connection",
      "App connection",
      "Gmail connection (2 steps)",
      "Google Sheets connection (6 steps)",
      "Spreadsheet and range (6 steps)"
    ]
  },
  {
    "id": "mailerlite-welcome-on-signup",
    "name": "MailerLite welcome on signup",
    "description": "Webhook (your form sends a new signup with `email`, `name`, `group_id`) → you approve → adds the subscriber to a MailerLite group.",
    "category": "Marketing",
    "nodeCount": 30,
    "edgeCount": 38,
    "nodeTypes": [
      "webhook_trigger",
      "human_approval",
      "integration_action",
      "spreadsheet",
      "set_variable"
    ],
    "needs": [
      "AI provider key (7 steps)",
      "Slack connection",
      "App connection",
      "Gmail connection (2 steps)",
      "Google Sheets connection (6 steps)",
      "Spreadsheet and range (6 steps)"
    ]
  },
  {
    "id": "close-crm-lead-on-form",
    "name": "Close CRM lead on form submission",
    "description": "Webhook (your Typeform or webform sends `company_name`, `contact_email`, `contact_name`) → you approve → creates a lead in Close CRM with a contact.",
    "category": "Sales",
    "nodeCount": 30,
    "edgeCount": 38,
    "nodeTypes": [
      "webhook_trigger",
      "human_approval",
      "integration_action",
      "spreadsheet",
      "set_variable"
    ],
    "needs": [
      "AI provider key (7 steps)",
      "Slack connection",
      "App connection",
      "Gmail connection (2 steps)",
      "Google Sheets connection (6 steps)",
      "Spreadsheet and range (6 steps)"
    ]
  },
  {
    "id": "workable-candidate-from-referral",
    "name": "Workable candidate from referral",
    "description": "Webhook (your referral form sends `job_shortcode`, `name`, `email`, `resume_url`) → you approve → creates a candidate in Workable.",
    "category": "HR",
    "nodeCount": 30,
    "edgeCount": 38,
    "nodeTypes": [
      "webhook_trigger",
      "human_approval",
      "integration_action",
      "spreadsheet",
      "set_variable"
    ],
    "needs": [
      "AI provider key (7 steps)",
      "Slack connection",
      "App connection",
      "Gmail connection (2 steps)",
      "Google Sheets connection (6 steps)",
      "Spreadsheet and range (6 steps)"
    ]
  },
  {
    "id": "deel-payment-on-approval",
    "name": "Deel payment on approval",
    "description": "Webhook (your payroll tool sends `contract_id`, `amount`, `currency`) → you approve → creates a Deel payment.",
    "category": "Finance",
    "nodeCount": 30,
    "edgeCount": 38,
    "nodeTypes": [
      "webhook_trigger",
      "human_approval",
      "integration_action",
      "spreadsheet",
      "set_variable"
    ],
    "needs": [
      "AI provider key (7 steps)",
      "Slack connection",
      "App connection",
      "Gmail connection (2 steps)",
      "Google Sheets connection (6 steps)",
      "Spreadsheet and range (6 steps)"
    ]
  },
  {
    "id": "stripe-billing-cancel-on-churn",
    "name": "Stripe Billing cancel on churn signal",
    "description": "Webhook (your analytics tool fires a churn signal with `subscription_id`) → you approve → cancels the Stripe subscription.",
    "category": "Ecommerce",
    "nodeCount": 30,
    "edgeCount": 38,
    "nodeTypes": [
      "webhook_trigger",
      "human_approval",
      "integration_action",
      "spreadsheet",
      "set_variable"
    ],
    "needs": [
      "AI provider key (7 steps)",
      "Slack connection",
      "App connection",
      "Gmail connection (2 steps)",
      "Google Sheets connection (6 steps)",
      "Spreadsheet and range (6 steps)"
    ]
  },
  {
    "id": "supabase-insert-on-webhook",
    "name": "Supabase insert row on webhook",
    "description": "Webhook (your external tool sends `table` and `row` data) → you approve → inserts the row into a Supabase table.",
    "category": "Database",
    "nodeCount": 30,
    "edgeCount": 38,
    "nodeTypes": [
      "webhook_trigger",
      "human_approval",
      "integration_action",
      "spreadsheet",
      "set_variable"
    ],
    "needs": [
      "AI provider key (7 steps)",
      "Slack connection",
      "App connection",
      "Gmail connection (2 steps)",
      "Google Sheets connection (6 steps)",
      "Spreadsheet and range (6 steps)"
    ]
  },
  {
    "id": "smartsheet-add-row-on-form",
    "name": "Smartsheet add row on form submission",
    "description": "Webhook (your form sends `sheet_id` and `cells` array with columnId/value pairs) → you approve → adds the row to Smartsheet.",
    "category": "Productivity",
    "nodeCount": 30,
    "edgeCount": 38,
    "nodeTypes": [
      "webhook_trigger",
      "human_approval",
      "integration_action",
      "spreadsheet",
      "set_variable"
    ],
    "needs": [
      "AI provider key (7 steps)",
      "Slack connection",
      "App connection",
      "Gmail connection (2 steps)",
      "Google Sheets connection (6 steps)",
      "Spreadsheet and range (6 steps)"
    ]
  },
  {
    "id": "coda-add-row-on-task",
    "name": "Coda add row on task creation",
    "description": "Webhook (your task tool sends `doc_id`, `table_id`, and `row` data) → you approve → inserts the row into a Coda table.",
    "category": "Productivity",
    "nodeCount": 30,
    "edgeCount": 38,
    "nodeTypes": [
      "webhook_trigger",
      "human_approval",
      "integration_action",
      "spreadsheet",
      "set_variable"
    ],
    "needs": [
      "AI provider key (7 steps)",
      "Slack connection",
      "App connection",
      "Gmail connection (2 steps)",
      "Google Sheets connection (6 steps)",
      "Spreadsheet and range (6 steps)"
    ]
  },
  {
    "id": "onesignal-push-on-alert",
    "name": "OneSignal push on alert",
    "description": "Webhook (your monitoring tool sends `title`, `body`, `included_segments`) → you approve → sends a push notification via OneSignal.",
    "category": "DevOps",
    "nodeCount": 30,
    "edgeCount": 38,
    "nodeTypes": [
      "webhook_trigger",
      "human_approval",
      "integration_action",
      "spreadsheet",
      "set_variable"
    ],
    "needs": [
      "AI provider key (7 steps)",
      "Slack connection",
      "App connection",
      "Gmail connection (2 steps)",
      "Google Sheets connection (6 steps)",
      "Spreadsheet and range (6 steps)"
    ]
  },
  {
    "id": "customer-io-identify-on-signup",
    "name": "Customer.io identify on signup",
    "description": "Webhook (your form sends `customer_id`, `email`, `name`, `traits`) → you approve → creates/updates the customer in Customer.io.",
    "category": "Marketing",
    "nodeCount": 30,
    "edgeCount": 38,
    "nodeTypes": [
      "webhook_trigger",
      "human_approval",
      "integration_action",
      "spreadsheet",
      "set_variable"
    ],
    "needs": [
      "AI provider key (7 steps)",
      "Slack connection",
      "App connection",
      "Gmail connection (2 steps)",
      "Google Sheets connection (6 steps)",
      "Spreadsheet and range (6 steps)"
    ]
  },
  {
    "id": "pandadoc-send-on-deal-close",
    "name": "PandaDoc send on deal close",
    "description": "Webhook (your CRM fires when a deal closes with `template_id`, `document_name`, `recipient_email`, `recipient_name`) → you approve → creates and sends a PandaDoc document for e-signature.",
    "category": "Sales",
    "nodeCount": 33,
    "edgeCount": 42,
    "nodeTypes": [
      "webhook_trigger",
      "human_approval",
      "integration_action",
      "human_approval",
      "integration_action"
    ],
    "needs": [
      "AI provider key (8 steps)",
      "Slack connection",
      "App connection (2 steps)",
      "Gmail connection (2 steps)",
      "Google Sheets connection (6 steps)",
      "Spreadsheet and range (6 steps)"
    ]
  },
  {
    "id": "webflow-publish-on-update",
    "name": "Webflow publish CMS item on update",
    "description": "Webhook (your content tool sends `collection_id` and `fields`) → you approve → creates a new CMS collection item in Webflow.",
    "category": "Ecommerce",
    "nodeCount": 30,
    "edgeCount": 38,
    "nodeTypes": [
      "webhook_trigger",
      "human_approval",
      "integration_action",
      "spreadsheet",
      "set_variable"
    ],
    "needs": [
      "AI provider key (7 steps)",
      "Slack connection",
      "App connection",
      "Gmail connection (2 steps)",
      "Google Sheets connection (6 steps)",
      "Spreadsheet and range (6 steps)"
    ]
  },
  {
    "id": "lead-research-outreach-sequence",
    "name": "Lead research → personalised outreach and follow-up",
    "description": "A new lead arrives → reads your offer playbook → AI researches fit and scores it → qualified leads get a personalised first email after your approval, then a follow-up draft three days later after a second approval; unqualified leads are logged with the reason.",
    "category": "Sales",
    "nodeCount": 55,
    "edgeCount": 63,
    "nodeTypes": [
      "webhook_trigger",
      "spreadsheet",
      "ai_agent",
      "mapper",
      "condition"
    ],
    "needs": [
      "AI provider key (15 steps)",
      "Slack connection (3 steps)",
      "Gmail connection (6 steps)",
      "Google Sheets connection (12 steps)",
      "Spreadsheet and range (12 steps)"
    ]
  },
  {
    "id": "support-escalation-war-room",
    "name": "Support escalation → war room",
    "description": "A ticket arrives → reads your escalation contacts → AI rates how critical it is and who should own it → critical tickets page the on-call phone, post to your escalations channel and email the customer a holding reply (each after approval); high ones post and email after approval; normal ones are logged.",
    "category": "Support",
    "nodeCount": 49,
    "edgeCount": 60,
    "nodeTypes": [
      "webhook_trigger",
      "spreadsheet",
      "ai_agent",
      "mapper",
      "router"
    ],
    "needs": [
      "AI provider key (10 steps)",
      "Slack connection (5 steps)",
      "Twilio (WhatsApp) connection",
      "Gmail connection (6 steps)",
      "Google Sheets connection (11 steps)",
      "Spreadsheet and range (11 steps)"
    ]
  },
  {
    "id": "executive-weekly-business-review",
    "name": "Executive weekly business review",
    "description": "Monday morning → reads your sales, support and finance sheets → AI writes one executive brief with the headline, what moved, what is at risk and three decisions → you approve → emailed to leadership, posted to your leadership channel and logged. Switched off until you turn it on.",
    "category": "Reporting",
    "nodeCount": 41,
    "edgeCount": 50,
    "nodeTypes": [
      "schedule_trigger",
      "spreadsheet",
      "spreadsheet",
      "spreadsheet",
      "ai_agent"
    ],
    "needs": [
      "AI provider key (11 steps)",
      "Slack connection (3 steps)",
      "Gmail connection (4 steps)",
      "Email recipient",
      "Google Sheets connection (10 steps)",
      "Spreadsheet and range (10 steps)"
    ]
  },
  {
    "id": "contract-renewal-watch",
    "name": "Contract renewal watch",
    "description": "Every morning → reads your contracts sheet → AI finds contracts ending within 60 days and writes a renewal note for each owner → if there are any you approve, the owners are emailed and your contracts channel is told; otherwise the check is logged. Switched off until you turn it on.",
    "category": "Operations",
    "nodeCount": 41,
    "edgeCount": 49,
    "nodeTypes": [
      "schedule_trigger",
      "spreadsheet",
      "ai_agent",
      "mapper",
      "condition"
    ],
    "needs": [
      "AI provider key (10 steps)",
      "Slack connection (3 steps)",
      "Gmail connection (4 steps)",
      "Email recipient",
      "Google Sheets connection (9 steps)",
      "Spreadsheet and range (9 steps)"
    ]
  },
  {
    "id": "candidate-screening-pipeline",
    "name": "Candidate screening pipeline",
    "description": "An application arrives → reads your role scorecard → AI scores the candidate against it → strong candidates get an interview invitation after your approval, borderline ones are held for review, and others get a respectful decline after your approval; every outcome is logged.",
    "category": "HR",
    "nodeCount": 46,
    "edgeCount": 54,
    "nodeTypes": [
      "webhook_trigger",
      "spreadsheet",
      "ai_agent",
      "mapper",
      "router"
    ],
    "needs": [
      "AI provider key (10 steps)",
      "Slack connection (3 steps)",
      "Gmail connection (6 steps)",
      "Google Sheets connection (11 steps)",
      "Spreadsheet and range (11 steps)"
    ]
  },
  {
    "id": "expense-policy-approval-chain",
    "name": "Expense policy check → approval chain",
    "description": "An expense claim arrives → reads your expense policy → AI checks it against the policy → claims inside policy and under your limit go to the manager, anything else goes to finance review; the employee is emailed the outcome and every claim is logged.",
    "category": "Finance",
    "nodeCount": 46,
    "edgeCount": 54,
    "nodeTypes": [
      "webhook_trigger",
      "spreadsheet",
      "ai_agent",
      "mapper",
      "condition"
    ],
    "needs": [
      "AI provider key (10 steps)",
      "Slack connection (3 steps)",
      "Gmail connection (6 steps)",
      "Google Sheets connection (11 steps)",
      "Spreadsheet and range (11 steps)"
    ]
  },
  {
    "id": "multi-channel-content-engine",
    "name": "Multi-channel content engine",
    "description": "Give it a topic and key points → reads your brand voice sheet → AI writes a LinkedIn post, an X thread and a newsletter blurb in your voice → you approve the set → posted to your content channel and saved in your content sheet.",
    "category": "Content",
    "nodeCount": 40,
    "edgeCount": 48,
    "nodeTypes": [
      "manual_trigger",
      "spreadsheet",
      "ai_agent",
      "ai_agent",
      "ai_agent"
    ],
    "needs": [
      "AI provider key (13 steps)",
      "Slack connection (3 steps)",
      "Gmail connection (3 steps)",
      "Google Sheets connection (8 steps)",
      "Spreadsheet and range (8 steps)"
    ]
  },
  {
    "id": "incident-postmortem-drafter",
    "name": "Incident resolved → postmortem draft",
    "description": "An incident is marked resolved → reads your past incidents for patterns → AI drafts a blameless postmortem and follow-up actions → you approve → emailed to the owner, posted to your postmortems channel and logged.",
    "category": "DevOps",
    "nodeCount": 40,
    "edgeCount": 49,
    "nodeTypes": [
      "webhook_trigger",
      "spreadsheet",
      "ai_agent",
      "ai_agent",
      "mapper"
    ],
    "needs": [
      "AI provider key (11 steps)",
      "Slack connection (3 steps)",
      "Gmail connection (4 steps)",
      "Google Sheets connection (8 steps)",
      "Spreadsheet and range (8 steps)"
    ]
  }
]

export const TEMPLATE_CATALOG: TemplateCatalogEntry[] = [
  ...STARTER_TEMPLATES.map(t => ({
    id: t.id, name: t.name, description: t.description, category: t.category, premium: false,
    ...catalogShape(t.definition),
    needs: templateSetup(t.definition).map(describeSetupItem),
  })),
  ...PREMIUM_CATALOG.map(t => ({ ...t, premium: true })),
]

export function catalogCategories(): string[] {
  return [...new Set(TEMPLATE_CATALOG.map(t => t.category))]
}

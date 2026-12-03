/**
 * What the gallery shows for every template: name, description, category, the
 * "Needs" line and a small preview. No steps. Safe in the browser bundle, so
 * a free account sees premium templates exist but never receives their
 * definitions. The server sends those after a plan check.
 *
 * PREMIUM_CATALOG is generated from premium-templates.ts. Test 143 fails if
 * it drifts; regenerate with: bun run scripts/generate-template-catalog.ts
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
    "id": "spec-approval-pipeline",
    "name": "Specification Approval Pipeline",
    "description": "A manual draft start fans to three parallel lanes (1/2/3), each merging → saving the approved spec → publishing it to your docs endpoint → filing the note, cross-connected to a bottom conflict path: an earlier-draft check → merge conflicts → record the resolution → back into lane 3's publish, ending at a final submit check. Fill the three publish URLs and it runs end to end.",
    "category": "DevOps",
    "nodeCount": 18,
    "edgeCount": 18,
    "nodeTypes": [
      "manual_trigger",
      "merge",
      "set_variable",
      "http_request",
      "set_variable"
    ],
    "needs": [
      "3 request URLs"
    ]
  },
  {
    "id": "incident-triage-root-cause",
    "name": "Incident triage → AI root-cause analysis",
    "description": "Error webhook → normalizes the error → reads your Runbook and past incident logs → checks the status page → AI triages the incident by severity (high/medium/low) → the router sends each tier down its own lane: high gets a verification pass before approval, medium and low go straight to approval → the approved root-cause summary posts to #incidents, the ops lead gets a receipt email and the incident lands in your log → a follow-up AI checks whether the fix was confirmed and, if not, a WhatsApp nudge goes out after approval → a failed lookup alerts your ops channel. Every run also records an acknowledgement note for the audit trail before routing.",
    "category": "DevOps",
    "nodeCount": 27,
    "edgeCount": 31,
    "nodeTypes": [
      "webhook_trigger",
      "set_variable",
      "spreadsheet",
      "spreadsheet",
      "http_request"
    ],
    "needs": [
      "AI provider key (3 steps)",
      "Slack connection (4 steps)",
      "Twilio (WhatsApp) connection",
      "Gmail connection (3 steps)",
      "Google Sheets connection (5 steps)",
      "Spreadsheet and range (5 steps)",
      "Sub-workflow"
    ]
  },
  {
    "id": "security-preflight-monitor",
    "name": "Security pre-flight on PR",
    "description": "GitHub PR webhook → normalizes the PR → reads your Security policy and past review log → checks the repository status page → reads the changed files through your GitHub connection (private repositories work) → AI triages the findings by severity (high/medium/low) → the router sends each tier down its own lane: high gets a verification pass before approval, medium and low go straight to approval → the approved review is posted as a comment on the pull request, Slack and the security lead get a receipt and the review lands in your log → a follow-up AI checks whether the findings were fixed and, if not, a WhatsApp nudge goes out after approval → a failed lookup alerts your ops channel.",
    "category": "Security",
    "nodeCount": 28,
    "edgeCount": 33,
    "nodeTypes": [
      "webhook_trigger",
      "set_variable",
      "spreadsheet",
      "spreadsheet",
      "http_request"
    ],
    "needs": [
      "AI provider key (3 steps)",
      "Slack connection (4 steps)",
      "Twilio (WhatsApp) connection",
      "Gmail connection (3 steps)",
      "GitHub connection (2 steps)",
      "Google Sheets connection (5 steps)",
      "Spreadsheet and range (5 steps)",
      "Sub-workflow"
    ]
  },
  {
    "id": "cloud-budget-guardrail",
    "name": "Cloud LLM cost spike alert",
    "description": "Scheduled daily run (off until you enable it) → reads your LLM usage sheet (date, provider, cost), the past cost alerts and the provider pricing page → AI compares the latest day to the recent average and triages the spike by severity (high/medium/low) → the router sends each tier down its own lane: high gets an arithmetic double-check before approval, medium and low go straight to approval → the approved alert posts to the engineering lead in Slack, a receipt email and the numbers land in your Cost alerts sheet → a follow-up AI checks whether finance acknowledged the spike and, if not, a WhatsApp nudge goes out after approval → a failed lookup alerts your ops channel. The AI does the arithmetic, so spot-check the first few runs. Every run also records an acknowledgement note and hands the run to a downstream sub-workflow (bind your own) before routing.",
    "category": "DevOps",
    "nodeCount": 27,
    "edgeCount": 31,
    "nodeTypes": [
      "schedule_trigger",
      "set_variable",
      "spreadsheet",
      "spreadsheet",
      "http_request"
    ],
    "needs": [
      "AI provider key (3 steps)",
      "Slack connection (3 steps)",
      "Twilio (WhatsApp) connection",
      "Gmail connection",
      "Google Sheets connection (5 steps)",
      "Spreadsheet and range (5 steps)",
      "Sub-workflow (2 steps)"
    ]
  },
  {
    "id": "receipt-invoice-extraction",
    "name": "Receipt / invoice extraction pipeline",
    "description": "Webhook with the invoice or receipt text → normalizes the document → reads your Expenses policy, past extraction runs and the vendor registry → AI extracts vendor, invoice number, tax ID and totals and triages the row by severity (high/medium/low) → the router sends each tier down its own lane: high (totals do not add up) gets a verification pass before approval, medium and low go straight to approval → approved rows are added to your Expenses sheet, mismatches are flagged in Slack and your Needs review sheet, and every run lands in your Finance audit log → a follow-up AI checks whether the bookkeeper posted the row and, if not, a WhatsApp nudge goes out after approval → a failed lookup alerts your ops channel. Every run also records an acknowledgement note for the audit trail before routing.",
    "category": "Finance",
    "nodeCount": 27,
    "edgeCount": 31,
    "nodeTypes": [
      "webhook_trigger",
      "set_variable",
      "spreadsheet",
      "spreadsheet",
      "http_request"
    ],
    "needs": [
      "AI provider key (3 steps)",
      "Slack connection (2 steps)",
      "Twilio (WhatsApp) connection",
      "Gmail connection",
      "Google Sheets connection (8 steps)",
      "Spreadsheet and range (8 steps)",
      "Sub-workflow"
    ]
  },
  {
    "id": "vendor-payment-approval",
    "name": "Vendor payment approval & fraud check",
    "description": "New vendor invoice webhook → normalizes the invoice → reads your purchase orders, payment history, vendor master list and the bank-verification service → AI fraud-checks and triages the invoice by severity (high/medium/low) → the router sends each tier down its own lane: high (big or risky) gets a verification pass then the CFO approval, medium goes straight to the CFO approval, low goes to the Finance approval → a human always approves first, the approved invoice is added to your Payment queue sheet for payment, the CFO gets a receipt email and the run lands in your Finance audit log → a follow-up AI checks whether the payment was executed and, if not, a WhatsApp nudge goes out after approval → a failed lookup alerts your ops channel. Nothing is paid by the workflow itself. Every run also records an acknowledgement note and hands the run to a downstream sub-workflow (bind your own) before routing.",
    "category": "Finance",
    "nodeCount": 27,
    "edgeCount": 33,
    "nodeTypes": [
      "webhook_trigger",
      "set_variable",
      "spreadsheet",
      "spreadsheet",
      "spreadsheet"
    ],
    "needs": [
      "AI provider key (3 steps)",
      "Slack connection (2 steps)",
      "Twilio (WhatsApp) connection",
      "Gmail connection (2 steps)",
      "Google Sheets connection (6 steps)",
      "Spreadsheet and range (6 steps)",
      "Sub-workflow (2 steps)"
    ]
  },
  {
    "id": "ai-lead-scoring-routing",
    "name": "AI-enriched lead scoring & routing",
    "description": "Form or website webhook → normalizes the lead → reads your scoring rules, past leads and the enrichment lookup → AI scores the lead and triages it by tier (hot/warm/cold) → the router sends each tier down its own lane: hot gets a verification pass before approval, warm and cold go straight to approval → hot leads alert the rep in Slack and by email, warm leads get a follow-up email, cold leads are logged for nurture, and every run lands in your leads sheet → a follow-up AI checks whether the hot lead was contacted and, if not, a WhatsApp nudge goes out after approval → a failed lookup alerts your ops channel. Every run also records an acknowledgement note and hands the run to a downstream sub-workflow (bind your own) before routing.",
    "category": "Sales",
    "nodeCount": 27,
    "edgeCount": 31,
    "nodeTypes": [
      "webhook_trigger",
      "set_variable",
      "spreadsheet",
      "spreadsheet",
      "http_request"
    ],
    "needs": [
      "AI provider key (3 steps)",
      "Slack connection (2 steps)",
      "Twilio (WhatsApp) connection",
      "Gmail connection (3 steps)",
      "Google Sheets connection (5 steps)",
      "Spreadsheet and range (5 steps)",
      "Sub-workflow (2 steps)"
    ]
  },
  {
    "id": "autonomous-inbound-sales-sdr",
    "name": "Inbound sales reply assistant",
    "description": "Inbound sales email webhook → normalizes the message → searches your knowledge base, reads your Sales info sheet (plans, pricing, booking link, sign-off) and checks the pricing page → AI drafts a reply using only those and triages it by urgency (high/medium/low) → the router sends each tier down its own lane: high gets a verification pass before approval, medium and low go straight to approval → the approved reply is sent, the sales lead gets a Slack note and the reply lands in your Sales replies sheet → a follow-up AI checks whether the prospect answered and, if not, a WhatsApp nudge goes out after approval → a failed lookup alerts your ops channel. Every run also records an acknowledgement note and hands the run to a downstream sub-workflow (bind your own) before routing.",
    "category": "Sales",
    "nodeCount": 27,
    "edgeCount": 31,
    "nodeTypes": [
      "webhook_trigger",
      "set_variable",
      "rag_query",
      "spreadsheet",
      "http_request"
    ],
    "needs": [
      "AI provider key (3 steps)",
      "Slack connection (2 steps)",
      "Twilio (WhatsApp) connection",
      "Gmail connection (3 steps)",
      "Google Sheets connection (4 steps)",
      "Spreadsheet and range (4 steps)",
      "Sub-workflow (2 steps)"
    ]
  },
  {
    "id": "churn-warning-account-health",
    "name": "Churn warning & account health monitor",
    "description": "Scheduled daily run (off until you enable it) → reads your Account usage and Payment failures sheets, past churn alerts and the billing status page → AI flags at-risk accounts and triages the run by severity (high/medium/low) → the router sends each tier down its own lane: high gets a verification pass before approval, medium and low go straight to approval → the approved summary alerts your account managers in Slack, the CS lead gets a receipt email and the run lands in your Churn watch sheet (your task list) → a follow-up AI checks whether an account manager picked it up and, if not, a WhatsApp nudge goes out after approval → a failed lookup alerts your ops channel. One run covers all accounts in the sheets. Every run also records an acknowledgement note and hands the run to a downstream sub-workflow (bind your own) before routing.",
    "category": "Sales",
    "nodeCount": 27,
    "edgeCount": 31,
    "nodeTypes": [
      "schedule_trigger",
      "set_variable",
      "spreadsheet",
      "spreadsheet",
      "http_request"
    ],
    "needs": [
      "AI provider key (3 steps)",
      "Slack connection (4 steps)",
      "Twilio (WhatsApp) connection",
      "Gmail connection",
      "Google Sheets connection (5 steps)",
      "Spreadsheet and range (5 steps)",
      "Sub-workflow (2 steps)"
    ]
  },
  {
    "id": "multi-channel-content-atomization",
    "name": "Multi-channel content atomization",
    "description": "Webhook with the content (title, transcript, and a \"channel\" of linkedin, twitter or email) → a guard checks the input is non-empty before any AI token is spent → AI extracts key insights and reads your brand voice → each channel drafts copy AND fetches a visual in parallel, merged before review → you approve (rejecting sends it back to the drafting step with your feedback, up to 3 revisions) → the approved post is saved to the Content pipeline data store (status \"approved\") → published natively → the row flips to \"published\". AI and publishing steps carry their failures down an error port to a Slack alert instead of stopping the run.",
    "category": "Marketing",
    "nodeCount": 27,
    "edgeCount": 38,
    "nodeTypes": [
      "webhook_trigger",
      "condition",
      "ai_agent",
      "rag_query",
      "router"
    ],
    "needs": [
      "AI provider key (4 steps)",
      "Slack connection",
      "App connection (2 steps)",
      "Gmail connection",
      "Email recipient"
    ]
  },
  {
    "id": "seo-competitor-intelligence",
    "name": "SEO & competitor intelligence monitor",
    "description": "Scheduled weekly run (off until you enable it) → fetches up to three competitor pages (you enter the page addresses), reads last week's notes from your Competitor log sheet → AI summarizes pricing, features and messaging, calls out what changed and triages the scan by severity (high/medium/low) → the router sends each tier down its own lane: high gets a verification pass before approval, medium and low go straight to approval → the approved report is emailed, Slack gets a note and this week's summary lands in the Competitor log → a follow-up AI checks whether the team acted on the shifts and, if not, a WhatsApp nudge goes out after approval → a failed fetch alerts your ops channel. Every run also records an acknowledgement note and hands the run to a downstream sub-workflow (bind your own) before routing.",
    "category": "Marketing",
    "nodeCount": 27,
    "edgeCount": 34,
    "nodeTypes": [
      "schedule_trigger",
      "set_variable",
      "http_request",
      "http_request",
      "http_request"
    ],
    "needs": [
      "AI provider key (3 steps)",
      "Slack connection (2 steps)",
      "Twilio (WhatsApp) connection",
      "Gmail connection (2 steps)",
      "Email recipient (2 steps)",
      "Google Sheets connection (4 steps)",
      "Spreadsheet and range (4 steps)",
      "3 request URLs",
      "Sub-workflow (2 steps)"
    ]
  },
  {
    "id": "smart-ticket-triage-escalation",
    "name": "Smart ticket triage & dynamic escalation",
    "description": "Zendesk ticket webhook → normalizes the ticket → reads your VIP customers sheet, the past triage log and the help-center status page → AI rates sentiment, category and VIP status → routes to a docs answer, a standard reply or a tier-3 escalation (frustrated or VIP tickets get a verification pass first) → every route waits for your approval, then goes to your Ticket queue sheet and is added to the Zendesk ticket as an internal note with tags (escalations also set the priority to high and alert Slack, and can hand off to a war-room sub-workflow) → a follow-up AI checks whether an agent acted on the queued draft and, if not, a WhatsApp nudge goes out after approval → a failed lookup alerts your ops channel. Nothing is sent to the customer by the workflow: only agents see the notes.",
    "category": "Support",
    "nodeCount": 29,
    "edgeCount": 33,
    "nodeTypes": [
      "webhook_trigger",
      "set_variable",
      "spreadsheet",
      "spreadsheet",
      "http_request"
    ],
    "needs": [
      "AI provider key (4 steps)",
      "Slack connection (2 steps)",
      "Twilio (WhatsApp) connection",
      "Gmail connection (2 steps)",
      "Zendesk connection and subdomain (3 steps)",
      "Google Sheets connection (5 steps)",
      "Spreadsheet and range (5 steps)",
      "Sub-workflow"
    ]
  },
  {
    "id": "knowledge-base-auto-updater",
    "name": "Knowledge base update proposals",
    "description": "Resolved Slack thread or closed issue webhook → normalizes the resolution → reads your KB proposals sheet, the published KB log and the docs status page → AI writes an FAQ entry, checks whether the question is already covered and triages the entry (high = duplicate that needs a merge decision, medium = new question, low = minor update) → the router sends each tier down its own lane: high gets a verification pass before approval, medium and low go straight to approval → approved entries land in your KB proposals sheet, duplicates are flagged to the docs owner in Slack and by email, and every run is logged → a follow-up AI checks whether the docs owner published the entry and, if not, a WhatsApp nudge goes out after approval → a failed lookup alerts your ops channel. Every run also records an acknowledgement note and hands the run to a downstream sub-workflow (bind your own) before routing.",
    "category": "Support",
    "nodeCount": 27,
    "edgeCount": 31,
    "nodeTypes": [
      "webhook_trigger",
      "set_variable",
      "spreadsheet",
      "spreadsheet",
      "http_request"
    ],
    "needs": [
      "AI provider key (3 steps)",
      "Slack connection (3 steps)",
      "Twilio (WhatsApp) connection",
      "Gmail connection (2 steps)",
      "Google Sheets connection (5 steps)",
      "Spreadsheet and range (5 steps)",
      "Sub-workflow (2 steps)"
    ]
  },
  {
    "id": "abandoned-cart-recovery",
    "name": "Abandoned cart recovery",
    "description": "Cart-abandoned webhook → normalizes the cart → reads your Offer sheet, Do not email list and the store status page → AI writes the recovery email using your real discount code, checks the suppression list and triages the cart by value (high/medium/low) → the router sends each tier down its own lane: high gets a verification pass before approval, medium and low go straight to approval → approved carts get the recovery email, high-value carts also alert the store team in Slack, skipped carts are logged, and every run lands in your Recovery log sheet → a follow-up AI checks whether the customer came back and, if not, a WhatsApp nudge goes out after approval → a failed lookup alerts your ops channel. Every run also records an acknowledgement note and hands the run to a downstream sub-workflow (bind your own) before routing.",
    "category": "E-commerce",
    "nodeCount": 27,
    "edgeCount": 31,
    "nodeTypes": [
      "webhook_trigger",
      "set_variable",
      "spreadsheet",
      "spreadsheet",
      "http_request"
    ],
    "needs": [
      "AI provider key (3 steps)",
      "Slack connection (2 steps)",
      "Twilio (WhatsApp) connection",
      "Gmail connection (2 steps)",
      "Google Sheets connection (5 steps)",
      "Spreadsheet and range (5 steps)",
      "Sub-workflow (2 steps)"
    ]
  },
  {
    "id": "order-fraud-preflight",
    "name": "Order fraud pre-flight",
    "description": "New order webhook → normalizes the order → reads your fraud rules, order history and the IP reputation service → AI checks fraud signals and triages the order by risk (high/medium/low) → the router sends each tier down its own lane: high gets a verification pass before approval, medium goes to approval, and low-risk orders are logged as cleared automatically → high and medium orders alert the fraud team and land in your Orders held sheet, the team gets receipt emails, and high-risk runs can hand off to a chargeback-response sub-workflow → a follow-up AI checks whether the held order was reviewed and, if not, a WhatsApp nudge goes out after approval → a failed lookup alerts your ops channel. The workflow does not ship or cancel anything. Every run also records an acknowledgement note and hands the run to a downstream sub-workflow (bind your own) before routing.",
    "category": "E-commerce",
    "nodeCount": 27,
    "edgeCount": 30,
    "nodeTypes": [
      "webhook_trigger",
      "set_variable",
      "spreadsheet",
      "spreadsheet",
      "http_request"
    ],
    "needs": [
      "AI provider key (3 steps)",
      "Slack connection (3 steps)",
      "Twilio (WhatsApp) connection",
      "Gmail connection (2 steps)",
      "Google Sheets connection (5 steps)",
      "Spreadsheet and range (5 steps)",
      "Sub-workflow (2 steps)"
    ]
  },
  {
    "id": "product-review-summarization",
    "name": "Product review summarization",
    "description": "Scheduled daily run (off until you enable it) → reads the reviews in your sheet, the past digests and the store status page → AI summarizes sentiment and top issues and triages the day (high = a 1-star wave that needs replies, medium = mixed reviews, low = quiet) → the router sends each tier down its own lane: high gets a verification pass before approval, medium and low go straight to approval → the approved digest posts to #reviews, the store manager gets the email and the digest lands in your Reviews log → a follow-up AI checks whether the flagged reviews were answered and, if not, a WhatsApp nudge goes out after approval → a failed lookup alerts your ops channel. Every run also records an acknowledgement note and hands the run to a downstream sub-workflow (bind your own) before routing.",
    "category": "E-commerce",
    "nodeCount": 27,
    "edgeCount": 31,
    "nodeTypes": [
      "schedule_trigger",
      "set_variable",
      "spreadsheet",
      "spreadsheet",
      "http_request"
    ],
    "needs": [
      "AI provider key (3 steps)",
      "Slack connection (3 steps)",
      "Twilio (WhatsApp) connection",
      "Gmail connection (2 steps)",
      "Email recipient (2 steps)",
      "Google Sheets connection (5 steps)",
      "Spreadsheet and range (5 steps)",
      "Sub-workflow (2 steps)"
    ]
  },
  {
    "id": "low-inventory-alert",
    "name": "Low-inventory prediction alert",
    "description": "Scheduled daily run (off until you enable it) → reads your Inventory sheet, past stock alerts and the supplier status page → AI predicts which SKUs run out within 7 days and triages the forecast (high = critical stockouts, medium = warnings, low = healthy) → the router sends each tier down its own lane: high gets a verification pass before approval, medium and low go straight to approval → the approved alert reaches the buyer in Slack and by email and lands in your Stock alerts sheet → a follow-up AI checks whether the buyer placed the purchase order and, if not, a WhatsApp nudge goes out after approval → a failed lookup alerts your ops channel. The AI does the arithmetic, so spot-check the first runs. Every run also records an acknowledgement note and hands the run to a downstream sub-workflow (bind your own) before routing.",
    "category": "E-commerce",
    "nodeCount": 27,
    "edgeCount": 31,
    "nodeTypes": [
      "schedule_trigger",
      "set_variable",
      "spreadsheet",
      "spreadsheet",
      "http_request"
    ],
    "needs": [
      "AI provider key (3 steps)",
      "Slack connection (3 steps)",
      "Twilio (WhatsApp) connection",
      "Gmail connection (2 steps)",
      "Email recipient (2 steps)",
      "Google Sheets connection (5 steps)",
      "Spreadsheet and range (5 steps)",
      "Sub-workflow (2 steps)"
    ]
  },
  {
    "id": "ai-resume-screening-ranking",
    "name": "AI resume screening & ranking",
    "description": "Application webhook → normalizes the application → reads your Job descriptions and past screened candidates → checks the reference page → AI screens the resume and triages it by fit priority (high/medium/low) → the router sends each tier down its own lane: high gets a verification pass before approval, medium and low go straight to approval → the approved candidate lands in your Candidates sheet, the recruiting lead gets a receipt email and the screening is logged → a follow-up AI checks whether the interview got scheduled and, if not, a WhatsApp nudge goes out after approval → a failed lookup alerts your ops channel. Every run also records an acknowledgement note for the audit trail before routing.",
    "category": "HR",
    "nodeCount": 27,
    "edgeCount": 31,
    "nodeTypes": [
      "webhook_trigger",
      "set_variable",
      "spreadsheet",
      "spreadsheet",
      "http_request"
    ],
    "needs": [
      "AI provider key (3 steps)",
      "Slack connection",
      "Twilio (WhatsApp) connection",
      "Gmail connection (3 steps)",
      "Google Sheets connection (8 steps)",
      "Spreadsheet and range (8 steps)",
      "Sub-workflow"
    ]
  },
  {
    "id": "interview-scheduling-automation",
    "name": "Interview scheduling automation",
    "description": "Candidate reply webhook → normalizes the reply → reads your Interviewer availability sheet, past interviews and the calendar status page → AI finds the earliest overlap and triages the booking (high = panel or senior interviewer needing coordination, medium = a standard slot, low = no slot found) → the router sends each tier down its own lane: high gets a verification pass and a recruiter alert instead of a booking, medium goes to approval → creates the Google Calendar event and invites the candidate, emails them a confirmation and logs it in your Interviews sheet, and the no-slot lane alerts the recruiter and starts a follow-up → a failed lookup alerts your ops channel. The AI converts the date and time in your sheet into the event time, so check the time shown in the approval before approving.",
    "category": "HR",
    "nodeCount": 27,
    "edgeCount": 31,
    "nodeTypes": [
      "webhook_trigger",
      "set_variable",
      "spreadsheet",
      "spreadsheet",
      "http_request"
    ],
    "needs": [
      "AI provider key (3 steps)",
      "Slack connection (3 steps)",
      "Twilio (WhatsApp) connection",
      "Gmail connection (3 steps)",
      "Google Calendar connection",
      "Google Sheets connection (5 steps)",
      "Spreadsheet and range (5 steps)",
      "Sub-workflow"
    ]
  },
  {
    "id": "onboarding-checklist-generator",
    "name": "Onboarding checklist generator",
    "description": "New hire webhook → normalizes the hire → reads your Onboarding standards sheet, past onboarding runs and the HRIS reference → AI builds a role-specific checklist from your own standard tasks and triages the hire by complexity (high = senior or custom role needing verification, medium = standard role, low = junior standard) → the router sends each tier down its own lane: high gets a verification pass before approval, medium and low go straight to approval → approved checklists land in your Onboarding tasks sheet, People Ops is alerted in Slack, the People Ops lead gets a receipt email and the run is logged → a follow-up AI checks whether a buddy was assigned and, if not, a WhatsApp nudge goes out after approval → a failed lookup alerts your ops channel. One row per hire. Every run also records an acknowledgement note for the audit trail before routing.",
    "category": "HR",
    "nodeCount": 27,
    "edgeCount": 31,
    "nodeTypes": [
      "webhook_trigger",
      "set_variable",
      "spreadsheet",
      "spreadsheet",
      "http_request"
    ],
    "needs": [
      "AI provider key (3 steps)",
      "Slack connection (2 steps)",
      "Twilio (WhatsApp) connection",
      "Gmail connection",
      "Google Sheets connection (8 steps)",
      "Spreadsheet and range (8 steps)",
      "Sub-workflow"
    ]
  },
  {
    "id": "employee-offboarding-workflow",
    "name": "Employee offboarding workflow",
    "description": "Termination webhook → normalizes the departure → reads your Offboarding standards and past offboarding runs → checks the HRIS reference → AI builds the checklist and triages the exit by risk priority (high/medium/low) → the router sends each tier down its own lane: high gets a verification pass before approval, medium and low go straight to approval → the approved run notifies IT in Slack, the HR lead gets a receipt email and the checklist lands in your audit log (the workflow revokes no access itself) → a follow-up AI checks whether IT confirmed the revocations and, if not, a WhatsApp nudge goes out after approval → a failed lookup alerts your ops channel. Every run also records an acknowledgement note for the audit trail before routing.",
    "category": "HR",
    "nodeCount": 27,
    "edgeCount": 31,
    "nodeTypes": [
      "webhook_trigger",
      "set_variable",
      "spreadsheet",
      "spreadsheet",
      "http_request"
    ],
    "needs": [
      "AI provider key (3 steps)",
      "Slack connection (4 steps)",
      "Twilio (WhatsApp) connection",
      "Gmail connection (3 steps)",
      "Google Sheets connection (5 steps)",
      "Spreadsheet and range (5 steps)",
      "Sub-workflow"
    ]
  },
  {
    "id": "lead-ad-to-crm-alert",
    "name": "Lead ad → CRM + sales rep alert",
    "description": "Facebook/Instagram lead ad webhook → normalizes the lead → reads your lead routing rules, the CRM log and the enrichment lookup → AI classifies the lead (hot, warm, cold) and extracts the key fields → the router sends each tier down its own lane: hot gets a verification pass before approval, warm and cold go straight to approval → hot leads alert the rep in Slack and by email, warm leads get a follow-up email, cold leads are logged for nurture, and every lead lands in your CRM sheet → a follow-up AI checks whether the cold lead entered the nurture sequence and, if not, a WhatsApp nudge goes out after approval → a failed lookup alerts your ops channel. Every run also records an acknowledgement note and hands the run to a downstream sub-workflow (bind your own) before routing.",
    "category": "Sales",
    "nodeCount": 27,
    "edgeCount": 31,
    "nodeTypes": [
      "webhook_trigger",
      "set_variable",
      "spreadsheet",
      "spreadsheet",
      "http_request"
    ],
    "needs": [
      "AI provider key (3 steps)",
      "Slack connection (2 steps)",
      "Twilio (WhatsApp) connection",
      "Gmail connection (3 steps)",
      "Google Sheets connection (5 steps)",
      "Spreadsheet and range (5 steps)",
      "Sub-workflow (2 steps)"
    ]
  },
  {
    "id": "ai-lead-enrichment-scorer",
    "name": "AI lead enrichment + company scorer",
    "description": "New lead webhook → normalizes the lead → reads your ICP rules and past enriched leads → checks the enrichment source → AI enriches and triages the lead by buying priority (high/medium/low) → the router sends each tier down its own lane: high gets a verification pass before approval, medium and low go straight to approval → the approved row lands in your CRM sheet, the sales ops lead gets a receipt email and the run is logged → a follow-up AI checks whether sales made the first touch and, if not, a WhatsApp nudge goes out after approval → a failed lookup alerts your ops channel. Every run also records an acknowledgement note for the audit trail before routing.",
    "category": "Sales",
    "nodeCount": 27,
    "edgeCount": 31,
    "nodeTypes": [
      "webhook_trigger",
      "set_variable",
      "spreadsheet",
      "spreadsheet",
      "http_request"
    ],
    "needs": [
      "AI provider key (3 steps)",
      "Slack connection",
      "Twilio (WhatsApp) connection",
      "Gmail connection (3 steps)",
      "Google Sheets connection (8 steps)",
      "Spreadsheet and range (8 steps)",
      "Sub-workflow"
    ]
  },
  {
    "id": "calendar-no-show-rescheduler",
    "name": "Calendar no-show → auto reschedule",
    "description": "No-show webhook → normalizes the miss → reads your rescheduling rules and past no-shows → checks the calendar endpoint → AI triages the meeting by rebooking priority (high/medium/low) → the router sends each tier down its own lane: high gets a verification pass before approval, medium and low go straight to approval → the approved reschedule email goes to the attendee, the sales ops lead gets a receipt email and the no-show lands in your log → a follow-up AI checks whether the attendee rebooked and, if not, a WhatsApp nudge goes out after approval → a failed lookup alerts your ops channel. Every run also records an acknowledgement note for the audit trail before routing.",
    "category": "Sales",
    "nodeCount": 27,
    "edgeCount": 31,
    "nodeTypes": [
      "webhook_trigger",
      "set_variable",
      "spreadsheet",
      "spreadsheet",
      "http_request"
    ],
    "needs": [
      "AI provider key (3 steps)",
      "Slack connection",
      "Twilio (WhatsApp) connection",
      "Gmail connection (6 steps)",
      "Google Sheets connection (5 steps)",
      "Spreadsheet and range (5 steps)",
      "Sub-workflow"
    ]
  },
  {
    "id": "stale-deal-follow-up-nudge",
    "name": "Stale deal → 7-day follow-up nudge",
    "description": "Manual trigger with stale deals → normalizes the list → reads your pipeline sheet, the follow-up log and the CRM status page → AI prioritizes the deals, drafts follow-up messages and triages the run (high = the biggest stale deal, medium = mid-value deals, low = small or fresh deals) → the router sends each tier down its own lane: high gets a verification pass before approval, medium and low go straight to approval → the approved nudge is emailed, the team is noted in Slack, and every run lands in your Follow-up log sheet → a follow-up AI checks whether the deal replied and, if not, a WhatsApp nudge goes out after approval → a failed lookup alerts your ops channel. Every run also records an acknowledgement note and hands the run to a downstream sub-workflow (bind your own) before routing.",
    "category": "Sales",
    "nodeCount": 27,
    "edgeCount": 31,
    "nodeTypes": [
      "manual_trigger",
      "set_variable",
      "spreadsheet",
      "spreadsheet",
      "http_request"
    ],
    "needs": [
      "AI provider key (3 steps)",
      "Slack connection (2 steps)",
      "Twilio (WhatsApp) connection",
      "Gmail connection (2 steps)",
      "Email recipient (2 steps)",
      "Google Sheets connection (5 steps)",
      "Spreadsheet and range (5 steps)",
      "Sub-workflow (2 steps)"
    ]
  },
  {
    "id": "linkedin-icebreaker-draft",
    "name": "LinkedIn connection → icebreaker draft",
    "description": "New-connection webhook → normalizes the connection → reads your outreach voice rules and past drafts → checks the reference page → AI triages the connection by outreach fit (high/medium/low priority) → the router sends each tier down its own lane: high gets a personalization pass before approval, medium and low go straight to approval → the approved icebreaker is emailed to the rep as the send-ready draft, the sales lead gets a receipt and the draft lands in your log → a follow-up AI checks whether the prospect replied and, if not, a WhatsApp nudge goes out after approval → a failed lookup alerts your ops channel. Every run also records an acknowledgement note for the audit trail before routing.",
    "category": "Sales",
    "nodeCount": 27,
    "edgeCount": 31,
    "nodeTypes": [
      "webhook_trigger",
      "set_variable",
      "spreadsheet",
      "spreadsheet",
      "http_request"
    ],
    "needs": [
      "AI provider key (3 steps)",
      "Slack connection",
      "Twilio (WhatsApp) connection",
      "Gmail connection (6 steps)",
      "Google Sheets connection (5 steps)",
      "Spreadsheet and range (5 steps)",
      "Sub-workflow"
    ]
  },
  {
    "id": "competitor-pricing-monitor",
    "name": "Competitor pricing page monitor",
    "description": "Manual pricing snapshot → normalizes the page → reads your competitive intel rules and past pricing changes → checks the competitor page → AI triages the change by urgency (high/medium/low) → the router sends each tier down its own lane: high gets a verification pass before approval, medium and low go straight to approval → the approved alert posts to #competitive-intel, the strategy lead gets a receipt email and the change lands in your log → a follow-up AI checks whether the team acted on the intel and, if not, a WhatsApp nudge goes out after approval → a failed lookup alerts your ops channel. Every run also records an acknowledgement note for the audit trail before routing.",
    "category": "Sales",
    "nodeCount": 27,
    "edgeCount": 31,
    "nodeTypes": [
      "manual_trigger",
      "set_variable",
      "spreadsheet",
      "spreadsheet",
      "http_request"
    ],
    "needs": [
      "AI provider key (3 steps)",
      "Slack connection (4 steps)",
      "Twilio (WhatsApp) connection",
      "Gmail connection (3 steps)",
      "Google Sheets connection (5 steps)",
      "Spreadsheet and range (5 steps)",
      "Sub-workflow"
    ]
  },
  {
    "id": "proposal-follow-up-sequence",
    "name": "Proposal sent → 48h follow-up",
    "description": "Proposal-sent webhook → normalizes the proposal → waits 48 hours → reads the follow-up log and the document tracker → AI drafts the follow-up message and triages the deal (high = large value, medium = mid value, low = small) → the router sends each tier down its own lane: high gets a verification pass before approval, medium and low go straight to approval → the approved follow-up is emailed, Slack gets a note and the follow-up lands in your Proposal follow-ups sheet → a follow-up AI checks whether the client answered and, if not, a WhatsApp nudge goes out after approval → a failed lookup alerts your ops channel. Every run also records an acknowledgement note and hands the run to a downstream sub-workflow (bind your own) before routing.",
    "category": "Sales",
    "nodeCount": 27,
    "edgeCount": 30,
    "nodeTypes": [
      "webhook_trigger",
      "set_variable",
      "delay",
      "spreadsheet",
      "http_request"
    ],
    "needs": [
      "AI provider key (3 steps)",
      "Slack connection (2 steps)",
      "Twilio (WhatsApp) connection",
      "Gmail connection (3 steps)",
      "Google Sheets connection (4 steps)",
      "Spreadsheet and range (4 steps)",
      "Sub-workflow (2 steps)"
    ]
  },
  {
    "id": "closed-won-celebration",
    "name": "Closed-won → Slack celebration + onboarding",
    "description": "Deal closed-won webhook → normalizes the win → reads your onboarding playbook, the wins log and the billing status page → AI generates the celebration message, the customer onboarding email and triages the win (high = enterprise deal, medium = mid-market, low = SMB) → the router sends each tier down its own lane: high gets a verification pass before approval, medium and low go straight to approval → the celebration posts in Slack, the customer gets the onboarding email, the win lands in your Closed-won sheet and enterprise wins can hand off to a kickoff sub-workflow → a follow-up AI checks whether the customer joined the kickoff and, if not, a WhatsApp nudge goes out after approval → a failed lookup alerts your ops channel. Every run also records an acknowledgement note for the audit trail before routing.",
    "category": "Sales",
    "nodeCount": 27,
    "edgeCount": 31,
    "nodeTypes": [
      "webhook_trigger",
      "set_variable",
      "spreadsheet",
      "spreadsheet",
      "http_request"
    ],
    "needs": [
      "AI provider key (3 steps)",
      "Slack connection (4 steps)",
      "Twilio (WhatsApp) connection",
      "Gmail connection (2 steps)",
      "Google Sheets connection (5 steps)",
      "Spreadsheet and range (5 steps)",
      "Sub-workflow"
    ]
  },
  {
    "id": "inbound-email-lead-extractor",
    "name": "Inbound email → CRM lead extractor",
    "description": "Inbound email webhook → normalizes the message → reads your lead intake rules and past lead intake → checks the mailbox source → AI extracts the lead and triages it by urgency (high/medium/low) → the router sends each tier down its own lane: high gets a verification pass before approval, medium and low go straight to approval → the approved lead lands in your CRM sheet, the sales lead gets a receipt email and the intake is logged → a follow-up AI checks whether sales made the first touch and, if not, a WhatsApp nudge goes out after approval → a failed lookup alerts your ops channel. Every run also records an acknowledgement note for the audit trail before routing.",
    "category": "Sales",
    "nodeCount": 27,
    "edgeCount": 31,
    "nodeTypes": [
      "webhook_trigger",
      "set_variable",
      "spreadsheet",
      "spreadsheet",
      "http_request"
    ],
    "needs": [
      "AI provider key (3 steps)",
      "Slack connection",
      "Twilio (WhatsApp) connection",
      "Gmail connection (3 steps)",
      "Google Sheets connection (8 steps)",
      "Spreadsheet and range (8 steps)",
      "Sub-workflow"
    ]
  },
  {
    "id": "cold-outreach-sentiment-classifier",
    "name": "Cold outreach reply → sentiment classifier",
    "description": "Cold outreach reply webhook → normalizes the reply → reads your outreach positioning rules, the replies log and the mailbox status page → AI classifies the reply sentiment (interested, not interested, needs more info, out of office) with a suggested reply → the router sends each sentiment down its own lane: interested replies get a verification pass before approval, needs-more-info goes to approval, and not-interested and out-of-office share a logging lane → the approved follow-up is emailed to interested prospects, the team is noted in Slack, every reply is logged in your Outreach replies sheet and interested replies can hand off to an AE sub-workflow → a follow-up AI checks whether the logged reply needs a revisit and, if not, a WhatsApp nudge goes out after approval → a failed lookup alerts your ops channel. Every run also records an acknowledgement note and hands the run to a downstream sub-workflow (bind your own) before routing.",
    "category": "Sales",
    "nodeCount": 27,
    "edgeCount": 32,
    "nodeTypes": [
      "webhook_trigger",
      "set_variable",
      "spreadsheet",
      "spreadsheet",
      "http_request"
    ],
    "needs": [
      "AI provider key (3 steps)",
      "Slack connection (2 steps)",
      "Twilio (WhatsApp) connection",
      "Gmail connection (2 steps)",
      "Google Sheets connection (5 steps)",
      "Spreadsheet and range (5 steps)",
      "Sub-workflow (2 steps)"
    ]
  },
  {
    "id": "tiktok-trend-daily-digest",
    "name": "TikTok trend → daily digest email",
    "description": "Manual trigger with trending hashtags and video titles → normalizes the trends → reads your trend rules, the digest log and the trends API → AI generates a trend digest with 3 actionable insights and triages the day (high = a spike relevant to your niche, medium = moderate movement, low = quiet) → the router sends each tier down its own lane: high gets a verification pass before approval, medium and low go straight to approval → the approved digest is emailed to your marketing team, Slack gets a note, and the digest lands in your Trend digests log → a follow-up AI checks whether the team acted on the trend and, if not, a WhatsApp nudge goes out after approval → a failed lookup alerts your ops channel. Every run also records an acknowledgement note and hands the run to a downstream sub-workflow (bind your own) before routing.",
    "category": "Marketing",
    "nodeCount": 27,
    "edgeCount": 31,
    "nodeTypes": [
      "manual_trigger",
      "set_variable",
      "spreadsheet",
      "spreadsheet",
      "http_request"
    ],
    "needs": [
      "AI provider key (3 steps)",
      "Slack connection (2 steps)",
      "Twilio (WhatsApp) connection",
      "Gmail connection (2 steps)",
      "Google Sheets connection (5 steps)",
      "Spreadsheet and range (5 steps)",
      "Sub-workflow (2 steps)"
    ]
  },
  {
    "id": "blog-to-newsletter-draft",
    "name": "Blog post → newsletter draft",
    "description": "Manual run (paste the blog post) → normalizes the post → reads your newsletter voice rules and past drafts → checks the reference page → AI triages the angle by fit (high/medium/low priority) → the router sends each tier down its own lane: high gets a hook-writing pass before approval, medium and low go straight to approval → the approved draft is emailed to the content inbox, the editor gets a receipt and the draft lands in your log → a follow-up AI checks whether the editor responded and, if not, a WhatsApp nudge goes out after approval → a failed lookup alerts your ops channel. Every run also records an acknowledgement note for the audit trail before routing.",
    "category": "Marketing",
    "nodeCount": 27,
    "edgeCount": 31,
    "nodeTypes": [
      "manual_trigger",
      "set_variable",
      "spreadsheet",
      "spreadsheet",
      "http_request"
    ],
    "needs": [
      "AI provider key (3 steps)",
      "Slack connection",
      "Twilio (WhatsApp) connection",
      "Gmail connection (6 steps)",
      "Google Sheets connection (5 steps)",
      "Spreadsheet and range (5 steps)",
      "Sub-workflow"
    ]
  },
  {
    "id": "ad-spend-spike-auto-pauser",
    "name": "Ad spend spike → auto-pauser alert",
    "description": "Ad spend webhook (daily spend report) → normalizes the report → reads your budget rules, the spend log and the ads API status page → AI analyzes whether spend spiked beyond normal and triages the run (high = a budget-breach spike, medium = a drift worth watching, low = normal spend) → the router sends each tier down its own lane: high gets a verification pass before approval, medium and low go straight to approval → the approved alert reaches the team in Slack, the media buyer gets an email, the spike lands in your Ad spend log and high-severity runs can hand off to a pause-campaign sub-workflow → a follow-up AI checks whether the budget was adjusted and, if not, a WhatsApp nudge goes out after approval → a failed lookup alerts your ops channel. Every run also records an acknowledgement note and hands the run to a downstream sub-workflow (bind your own) before routing.",
    "category": "Marketing",
    "nodeCount": 27,
    "edgeCount": 31,
    "nodeTypes": [
      "webhook_trigger",
      "set_variable",
      "spreadsheet",
      "spreadsheet",
      "http_request"
    ],
    "needs": [
      "AI provider key (3 steps)",
      "Slack connection (3 steps)",
      "Twilio (WhatsApp) connection",
      "Gmail connection",
      "Email recipient",
      "Google Sheets connection (5 steps)",
      "Spreadsheet and range (5 steps)",
      "Sub-workflow (2 steps)"
    ]
  },
  {
    "id": "brand-mention-alert",
    "name": "Brand mention → alert (Reddit + X)",
    "description": "Social mention webhook → normalizes the mention → reads your social response rules and past brand mentions → checks the mention source → AI classifies the sentiment and triages the mention by urgency (high/medium/low) → the router sends each tier down its own lane: high gets a verification pass before approval, medium and low go straight to approval → the approved alert posts to #brand-monitoring, the social lead gets a receipt email and the mention lands in your log → a follow-up AI checks whether the team responded and, if not, a WhatsApp nudge goes out after approval → a failed lookup alerts your ops channel. Every run also records an acknowledgement note for the audit trail before routing.",
    "category": "Marketing",
    "nodeCount": 27,
    "edgeCount": 31,
    "nodeTypes": [
      "webhook_trigger",
      "set_variable",
      "spreadsheet",
      "spreadsheet",
      "http_request"
    ],
    "needs": [
      "AI provider key (3 steps)",
      "Slack connection (4 steps)",
      "Twilio (WhatsApp) connection",
      "Gmail connection (3 steps)",
      "Google Sheets connection (5 steps)",
      "Spreadsheet and range (5 steps)",
      "Sub-workflow"
    ]
  },
  {
    "id": "webinar-registration-reminders",
    "name": "Webinar registration → reminder sequence",
    "description": "Webinar registration webhook → normalizes the registration → reads your webinar settings sheet, past registrations and the registration platform status page → AI triages the registrant (high = a VIP or ICP registrant worth a personal touch, medium = a standard registrant, low = an internal or test registration) → the router sends each tier down its own lane: high gets a verification pass and a personal WhatsApp confirmation plus a host email, medium runs the standard sequence, low logs quietly → the standard lane sends an approved WhatsApp confirmation, waits 24 hours, formats and approves the reminder email, sends it and logs both touches → a follow-up AI checks whether the registrant attended and, if not, a WhatsApp nudge goes out after approval → a failed lookup alerts your ops channel.",
    "category": "Marketing",
    "nodeCount": 28,
    "edgeCount": 33,
    "nodeTypes": [
      "webhook_trigger",
      "set_variable",
      "spreadsheet",
      "spreadsheet",
      "http_request"
    ],
    "needs": [
      "AI provider key (3 steps)",
      "Slack connection",
      "Twilio (WhatsApp) connection (3 steps)",
      "Gmail connection (2 steps)",
      "Email recipient",
      "Google Sheets connection (5 steps)",
      "Spreadsheet and range (5 steps)",
      "Sub-workflow"
    ]
  },
  {
    "id": "podcast-to-show-notes",
    "name": "Podcast → show notes + script",
    "description": "Manual run (paste the transcript) → normalizes the episode → reads your show format rules and past notes → checks the reference page → AI triages the episode by distribution value (high/medium/low) → the router sends each tier down its own lane: high gets a highlight pass before approval, medium and low go straight to approval → the approved show notes are emailed to the producer, the marketing lead gets a receipt and the notes land in your log → a follow-up AI checks whether the producer signed off and, if not, a WhatsApp nudge goes out after approval → a failed lookup alerts your ops channel. Every run also records an acknowledgement note for the audit trail before routing.",
    "category": "Marketing",
    "nodeCount": 27,
    "edgeCount": 31,
    "nodeTypes": [
      "manual_trigger",
      "set_variable",
      "spreadsheet",
      "spreadsheet",
      "http_request"
    ],
    "needs": [
      "AI provider key (3 steps)",
      "Slack connection",
      "Twilio (WhatsApp) connection",
      "Gmail connection (6 steps)",
      "Google Sheets connection (5 steps)",
      "Spreadsheet and range (5 steps)",
      "Sub-workflow"
    ]
  },
  {
    "id": "competitor-social-analyzer",
    "name": "Competitor social post → analyzer",
    "description": "Manual run (paste the competitor post) → normalizes the post → reads your positioning rules and past analyses → checks the reference page → AI triages the competitive threat (high/medium/low) → the router sends each tier down its own lane: high gets a counter-positioning pass before approval, medium and low go straight to approval → the approved analysis posts to the marketing Slack channel, the analyst gets an email and the analysis lands in your log → a follow-up AI checks whether the team reacted and, if not, a WhatsApp nudge goes out after approval → a failed lookup alerts your ops channel. Every run also records an acknowledgement note for the audit trail before routing.",
    "category": "Marketing",
    "nodeCount": 27,
    "edgeCount": 31,
    "nodeTypes": [
      "manual_trigger",
      "set_variable",
      "spreadsheet",
      "spreadsheet",
      "http_request"
    ],
    "needs": [
      "AI provider key (3 steps)",
      "Slack connection (4 steps)",
      "Twilio (WhatsApp) connection",
      "Gmail connection (3 steps)",
      "Google Sheets connection (5 steps)",
      "Spreadsheet and range (5 steps)",
      "Sub-workflow"
    ]
  },
  {
    "id": "utm-link-generator",
    "name": "UTM link generator + campaign log",
    "description": "Manual trigger with campaign details → normalizes the campaign → builds the UTM link, reads your UTM conventions, the campaigns log and checks the landing page responds → AI validates the naming and triages the campaign (high = a flagship campaign needing sign-off, medium = a standard campaign, low = an internal or minor link) → the router sends each tier down its own lane: high gets a verification pass before approval, medium and low go straight to approval → approved campaigns are logged in your tracking sheet, the team gets the link by email and flagship campaigns can hand off to an analytics sub-workflow → a follow-up AI checks whether the link was used in a published post and, if not, a WhatsApp nudge goes out after approval → a failed lookup alerts your ops channel. Every run also records an acknowledgement note and hands the run to a downstream sub-workflow (bind your own) before routing.",
    "category": "Marketing",
    "nodeCount": 27,
    "edgeCount": 31,
    "nodeTypes": [
      "manual_trigger",
      "set_variable",
      "spreadsheet",
      "spreadsheet",
      "http_request"
    ],
    "needs": [
      "AI provider key (3 steps)",
      "Slack connection (2 steps)",
      "Twilio (WhatsApp) connection",
      "Gmail connection (3 steps)",
      "Google Sheets connection (5 steps)",
      "Spreadsheet and range (5 steps)",
      "Sub-workflow (2 steps)"
    ]
  },
  {
    "id": "content-calendar-deadline-reminder",
    "name": "Content calendar → deadline reminder",
    "description": "Manual deadline paste → normalizes the calendar → reads your editorial calendar rules and past reminders → checks the calendar source → AI triages the week by deadline urgency (high/medium/low) → the router sends each tier down its own lane: high gets a verification pass before approval, medium and low go straight to approval → the approved reminder email goes to the content team, the content lead gets a receipt email and the reminder lands in your log → a follow-up AI checks whether the writers confirmed and, if not, a WhatsApp nudge goes out after approval → a failed lookup alerts your ops channel. Every run also records an acknowledgement note for the audit trail before routing.",
    "category": "Marketing",
    "nodeCount": 27,
    "edgeCount": 31,
    "nodeTypes": [
      "manual_trigger",
      "set_variable",
      "spreadsheet",
      "spreadsheet",
      "http_request"
    ],
    "needs": [
      "AI provider key (3 steps)",
      "Slack connection",
      "Twilio (WhatsApp) connection",
      "Gmail connection (6 steps)",
      "Google Sheets connection (5 steps)",
      "Spreadsheet and range (5 steps)",
      "Sub-workflow"
    ]
  },
  {
    "id": "seo-keyword-brief-generator",
    "name": "SEO keyword → content brief",
    "description": "Manual trigger with target keywords and search intent → normalizes the SEO input → reads your brief rules and past content briefs → checks the search status page → AI triages the content brief by severity (high/medium/low) → the router sends each tier down its own lane: high gets a verification pass before approval, medium and low go straight to approval → the approved brief posts to #content-team, the content lead gets a receipt email and the brief lands in your log → a follow-up AI checks whether the team acknowledged and, if not, a WhatsApp nudge goes out after approval → a failed lookup alerts your ops channel. Every run also records an acknowledgement note for the audit trail before routing.",
    "category": "Marketing",
    "nodeCount": 27,
    "edgeCount": 31,
    "nodeTypes": [
      "manual_trigger",
      "set_variable",
      "spreadsheet",
      "spreadsheet",
      "http_request"
    ],
    "needs": [
      "AI provider key (3 steps)",
      "Slack connection (4 steps)",
      "Twilio (WhatsApp) connection",
      "Gmail connection (3 steps)",
      "Google Sheets connection (5 steps)",
      "Spreadsheet and range (5 steps)",
      "Sub-workflow"
    ]
  },
  {
    "id": "low-inventory-supplier-alert",
    "name": "Low inventory → supplier PO draft",
    "description": "Low stock webhook → normalizes the restock brief → reads your reorder rules and past purchase orders → checks the storefront status page → AI triages the restock by urgency (high/medium/low) → the router sends each tier down its lane: high gets a verification pass before approval, medium and low go straight to approval → the approved purchase order email goes to the supplier, the result posts to #inventory, the ops team gets a receipt email and the order lands in your log → a follow-up AI checks acknowledgement and, if missing, a WhatsApp nudge goes out after approval → a failed lookup alerts your ops channel.",
    "category": "E-commerce",
    "nodeCount": 27,
    "edgeCount": 32,
    "nodeTypes": [
      "webhook_trigger",
      "set_variable",
      "spreadsheet",
      "spreadsheet",
      "http_request"
    ],
    "needs": [
      "AI provider key (3 steps)",
      "Slack connection (4 steps)",
      "Twilio (WhatsApp) connection",
      "Gmail connection (4 steps)",
      "Google Sheets connection (5 steps)",
      "Spreadsheet and range (5 steps)",
      "Sub-workflow"
    ]
  },
  {
    "id": "post-delivery-review-request",
    "name": "Post-delivery → review request",
    "description": "Order delivered webhook → normalizes the delivery brief → reads your review request rules and past review requests → checks the storefront status page → AI triages the delivery by review-worthiness (high/medium/low) → the router sends each tier down its lane: high gets a verification pass before approval, medium and low go straight to approval → the approved review request email goes to the customer, the result posts to #customer-success, the support team gets a receipt email and the request lands in your log → a follow-up AI checks acknowledgement and, if missing, a WhatsApp nudge goes out after approval → a failed lookup alerts your ops channel.",
    "category": "E-commerce",
    "nodeCount": 27,
    "edgeCount": 32,
    "nodeTypes": [
      "webhook_trigger",
      "set_variable",
      "spreadsheet",
      "spreadsheet",
      "http_request"
    ],
    "needs": [
      "AI provider key (3 steps)",
      "Slack connection (4 steps)",
      "Twilio (WhatsApp) connection",
      "Gmail connection (4 steps)",
      "Google Sheets connection (5 steps)",
      "Spreadsheet and range (5 steps)",
      "Sub-workflow"
    ]
  },
  {
    "id": "order-shipped-tracking-broadcast",
    "name": "Order shipped → tracking link broadcast",
    "description": "Order shipped webhook → normalizes the shipment → reads your shipping broadcast rules and past shipments → checks the carrier tracking endpoint → AI triages the broadcast by severity (high/medium/low) → the router sends each tier down its own lane: high gets a verification pass before approval, medium and low go straight to approval → the approved WhatsApp tracking broadcast goes to the customer, the store ops team gets a receipt email and the shipment lands in your log → a follow-up AI checks whether the shipment question was resolved and, if not, a WhatsApp nudge goes out after approval → a failed broadcast alerts your ops channel. Every run also records an acknowledgement note for the audit trail before routing.",
    "category": "E-commerce",
    "nodeCount": 27,
    "edgeCount": 32,
    "nodeTypes": [
      "webhook_trigger",
      "set_variable",
      "spreadsheet",
      "spreadsheet",
      "http_request"
    ],
    "needs": [
      "AI provider key (3 steps)",
      "Slack connection",
      "Twilio (WhatsApp) connection (4 steps)",
      "Gmail connection (3 steps)",
      "Google Sheets connection (5 steps)",
      "Spreadsheet and range (5 steps)",
      "Sub-workflow"
    ]
  },
  {
    "id": "vip-customer-loyalty-trigger",
    "name": "VIP customer → loyalty gift trigger",
    "description": "High-value order webhook → normalizes the VIP brief → reads your VIP policy and the VIP log → checks the storefront status page → AI triages the loyalty tier (high/medium/low) → the router sends each tier down its lane: high gets a verification pass before approval, medium and low go straight to approval → the approved thank-you note with the gift goes to the customer, the result posts to #customer-success, the VIP team gets a receipt email and the gift lands in your log → a follow-up AI checks acknowledgement and, if missing, a WhatsApp nudge goes out after approval → a failed lookup alerts your ops channel.",
    "category": "E-commerce",
    "nodeCount": 27,
    "edgeCount": 32,
    "nodeTypes": [
      "webhook_trigger",
      "set_variable",
      "spreadsheet",
      "spreadsheet",
      "http_request"
    ],
    "needs": [
      "AI provider key (3 steps)",
      "Slack connection (4 steps)",
      "Twilio (WhatsApp) connection",
      "Gmail connection (4 steps)",
      "Google Sheets connection (5 steps)",
      "Spreadsheet and range (5 steps)",
      "Sub-workflow"
    ]
  },
  {
    "id": "return-refund-auto-approval",
    "name": "Return/refund → auto-approval + label",
    "description": "Return request webhook → normalizes the return → reads your return policy and past returns → checks the storefront status page → AI triages the return by severity (high/medium/low) → the router sends each tier down its lane: high gets a verification pass before approval, medium and low go straight to approval → the approved return instructions email goes to the customer, the result posts to #returns, the returns team gets a receipt email and the return lands in your log → a follow-up AI checks acknowledgement and, if missing, a WhatsApp nudge goes out after approval → a failed lookup alerts your ops channel.",
    "category": "E-commerce",
    "nodeCount": 27,
    "edgeCount": 32,
    "nodeTypes": [
      "webhook_trigger",
      "set_variable",
      "spreadsheet",
      "spreadsheet",
      "http_request"
    ],
    "needs": [
      "AI provider key (3 steps)",
      "Slack connection (4 steps)",
      "Twilio (WhatsApp) connection",
      "Gmail connection (4 steps)",
      "Google Sheets connection (5 steps)",
      "Spreadsheet and range (5 steps)",
      "Sub-workflow"
    ]
  },
  {
    "id": "daily-sales-profit-digest",
    "name": "Daily sales → profit margin digest",
    "description": "Manual sales paste → normalizes the day → reads your margin rules and past sales digests → checks the reference page → AI triages the day by urgency (high/medium/low) → the router sends each tier down its own lane: high gets a risk-review pass before approval, medium and low go straight to approval → the approved digest is emailed, the finance lead gets a receipt email and the digest lands in your log → a follow-up AI checks whether the owner acknowledged and, if not, a WhatsApp nudge goes out after approval → a failed lookup alerts your ops channel. Every run also records an acknowledgement note for the audit trail before routing.",
    "category": "E-commerce",
    "nodeCount": 27,
    "edgeCount": 31,
    "nodeTypes": [
      "manual_trigger",
      "set_variable",
      "spreadsheet",
      "spreadsheet",
      "http_request"
    ],
    "needs": [
      "AI provider key (3 steps)",
      "Slack connection",
      "Twilio (WhatsApp) connection",
      "Gmail connection (6 steps)",
      "Google Sheets connection (5 steps)",
      "Spreadsheet and range (5 steps)",
      "Sub-workflow"
    ]
  },
  {
    "id": "support-ticket-sentiment-router",
    "name": "Support ticket → sentiment + urgency router",
    "description": "Support ticket webhook → normalizes the ticket → reads your support escalation rules and past tickets → checks the helpdesk status page → AI triages the ticket by severity (high/medium/low) → the router sends each tier down its own lane: high gets a verification pass before approval, medium and low go straight to approval → the approved reply goes to the customer, the support team gets a receipt email and the ticket lands in your log → a follow-up AI checks whether the customer responded or the ticket was resolved and, if not, a WhatsApp nudge goes out after approval → a failed reply call alerts your ops channel. Every run also records an acknowledgement note for the audit trail before routing.",
    "category": "Customer Support",
    "nodeCount": 27,
    "edgeCount": 32,
    "nodeTypes": [
      "webhook_trigger",
      "set_variable",
      "spreadsheet",
      "spreadsheet",
      "http_request"
    ],
    "needs": [
      "AI provider key (3 steps)",
      "Slack connection",
      "Twilio (WhatsApp) connection",
      "Gmail connection (6 steps)",
      "Google Sheets connection (5 steps)",
      "Spreadsheet and range (5 steps)",
      "Sub-workflow"
    ]
  },
  {
    "id": "sla-breach-escalation",
    "name": "SLA breach → 30-min warning escalation",
    "description": "SLA warning webhook → normalizes the escalation brief → reads your SLA policy and past escalations → checks the helpdesk status page → AI triages the SLA escalation by severity (high/medium/low) → the router sends each tier down its own lane: high gets a verification pass before approval, medium and low go straight to approval → the approved escalation posts to #support-managers, the support manager gets a receipt email and the escalation lands in your log → a follow-up AI checks whether the manager acknowledged and, if not, a WhatsApp nudge goes out after approval → a failed lookup alerts your ops channel. Every run also records an acknowledgement note for the audit trail before routing.",
    "category": "Customer Support",
    "nodeCount": 27,
    "edgeCount": 32,
    "nodeTypes": [
      "webhook_trigger",
      "set_variable",
      "spreadsheet",
      "spreadsheet",
      "http_request"
    ],
    "needs": [
      "AI provider key (3 steps)",
      "Slack connection (4 steps)",
      "Twilio (WhatsApp) connection",
      "Gmail connection (3 steps)",
      "Google Sheets connection (5 steps)",
      "Spreadsheet and range (5 steps)",
      "Sub-workflow"
    ]
  },
  {
    "id": "negative-csat-manager-alert",
    "name": "Negative CSAT → manager alert",
    "description": "CSAT score webhook → normalizes the feedback brief → reads your recovery playbook and the CSAT log → checks the survey tool status page → AI triages the recovery by severity (high/medium/low) → the router sends each tier down its own lane: high gets a verification pass before approval, medium and low go straight to approval → the approved recovery alert posts to #cs-managers, the CS manager gets a receipt email and the case lands in your log → a follow-up AI checks whether the manager acknowledged and, if not, a WhatsApp nudge goes out after approval → a failed lookup alerts your ops channel. Every run also records an acknowledgement note for the audit trail before routing.",
    "category": "Customer Support",
    "nodeCount": 27,
    "edgeCount": 32,
    "nodeTypes": [
      "webhook_trigger",
      "set_variable",
      "spreadsheet",
      "spreadsheet",
      "http_request"
    ],
    "needs": [
      "AI provider key (3 steps)",
      "Slack connection (4 steps)",
      "Twilio (WhatsApp) connection",
      "Gmail connection (3 steps)",
      "Google Sheets connection (5 steps)",
      "Spreadsheet and range (5 steps)",
      "Sub-workflow"
    ]
  },
  {
    "id": "inactive-user-churn-checkin",
    "name": "Inactive user → 14-day churn check-in",
    "description": "Inactivity webhook → normalizes the lapse → reads your churn playbook rules and past check-ins → checks the usage source → AI triages the account by save priority (high/medium/low) → the router sends each tier down its own lane: high gets a verification pass before approval, medium and low go straight to approval → the approved check-in email goes to the user, the CS lead gets a receipt email and the check-in lands in your log → a follow-up AI checks whether the user returned and, if not, a WhatsApp nudge goes out after approval → a failed lookup alerts your ops channel. Every run also records an acknowledgement note for the audit trail before routing.",
    "category": "Customer Success",
    "nodeCount": 27,
    "edgeCount": 31,
    "nodeTypes": [
      "webhook_trigger",
      "set_variable",
      "spreadsheet",
      "spreadsheet",
      "http_request"
    ],
    "needs": [
      "AI provider key (3 steps)",
      "Slack connection",
      "Twilio (WhatsApp) connection",
      "Gmail connection (6 steps)",
      "Google Sheets connection (5 steps)",
      "Spreadsheet and range (5 steps)",
      "Sub-workflow"
    ]
  },
  {
    "id": "resume-screener-ranker",
    "name": "Resume → AI screener + ranker",
    "description": "Job application webhook → normalizes the application brief → reads your hiring bar and past screenings → checks the job board status page → AI triages the application by severity (high/medium/low) → the router sends each tier down its lane: high gets a verification pass before approval, medium and low go straight to approval → the approved assessment emails the hiring manager, the result posts to #hiring, the hiring team gets a receipt email and the screening lands in your log → a follow-up AI checks acknowledgement and, if missing, a WhatsApp nudge goes out after approval → a failed lookup alerts your ops channel.",
    "category": "HR & Recruiting",
    "nodeCount": 27,
    "edgeCount": 32,
    "nodeTypes": [
      "webhook_trigger",
      "set_variable",
      "spreadsheet",
      "spreadsheet",
      "http_request"
    ],
    "needs": [
      "AI provider key (3 steps)",
      "Slack connection (4 steps)",
      "Twilio (WhatsApp) connection",
      "Gmail connection (4 steps)",
      "Google Sheets connection (5 steps)",
      "Spreadsheet and range (5 steps)",
      "Sub-workflow"
    ]
  },
  {
    "id": "offer-letter-provisioning",
    "name": "Offer signed → IT + Slack provisioning",
    "description": "Offer signed webhook → normalizes the onboarding brief → reads your provisioning policy and the onboarding log → checks the identity provider status → AI triages the onboarding by severity (high/medium/low) → the router sends each tier down its lane: high gets a verification pass before approval, medium and low go straight to approval → the approved checklist emails IT, the result posts to #people-ops, the IT lead gets a receipt email and the onboarding lands in your log → a follow-up AI checks acknowledgement and, if missing, a WhatsApp nudge goes out after approval → a failed lookup alerts your ops channel.",
    "category": "HR & Recruiting",
    "nodeCount": 27,
    "edgeCount": 32,
    "nodeTypes": [
      "webhook_trigger",
      "set_variable",
      "spreadsheet",
      "spreadsheet",
      "http_request"
    ],
    "needs": [
      "AI provider key (3 steps)",
      "Slack connection (4 steps)",
      "Twilio (WhatsApp) connection",
      "Gmail connection (4 steps)",
      "Google Sheets connection (5 steps)",
      "Spreadsheet and range (5 steps)",
      "Sub-workflow"
    ]
  },
  {
    "id": "property-inquiry-viewing-scheduler",
    "name": "Property inquiry → viewing scheduler",
    "description": "Property inquiry webhook → normalizes the inquiry brief → reads your viewing playbook and past inquiries → checks the listings site status → AI triages the inquiry by severity (high/medium/low) → the router sends each tier down its lane: high gets a verification pass before approval, medium and low go straight to approval → the approved viewing offer goes to the inquirer on WhatsApp, the result posts to #sales-agents, the sales agents get a receipt email and the inquiry lands in your log → a follow-up AI checks acknowledgement and, if missing, a WhatsApp nudge goes out after approval → a failed lookup alerts your ops channel.",
    "category": "Real Estate",
    "nodeCount": 27,
    "edgeCount": 32,
    "nodeTypes": [
      "webhook_trigger",
      "set_variable",
      "spreadsheet",
      "spreadsheet",
      "http_request"
    ],
    "needs": [
      "AI provider key (3 steps)",
      "Slack connection (4 steps)",
      "Twilio (WhatsApp) connection (2 steps)",
      "Gmail connection (3 steps)",
      "Google Sheets connection (5 steps)",
      "Spreadsheet and range (5 steps)",
      "Sub-workflow"
    ]
  },
  {
    "id": "tenant-maintenance-dispatcher",
    "name": "Tenant maintenance → artisan dispatcher",
    "description": "Tenant maintenance webhook → normalizes the brief → reads your vendor list and maintenance log → checks the portal status page → AI triages the report by severity (high/medium/low) → the router sends each tier down its own lane: high gets a verification pass before approval, medium and low go straight to approval → the approved dispatch goes to the artisan, the result posts to #facilities, the facilities team gets a receipt email and the dispatch lands in your log → a follow-up AI checks whether the dispatch was acknowledged and, if not, a WhatsApp nudge goes out after approval → a failed lookup alerts your ops channel.",
    "category": "Real Estate",
    "nodeCount": 27,
    "edgeCount": 32,
    "nodeTypes": [
      "webhook_trigger",
      "set_variable",
      "spreadsheet",
      "spreadsheet",
      "http_request"
    ],
    "needs": [
      "AI provider key (3 steps)",
      "Slack connection (4 steps)",
      "Twilio (WhatsApp) connection (2 steps)",
      "Gmail connection (3 steps)",
      "Google Sheets connection (5 steps)",
      "Spreadsheet and range (5 steps)",
      "Sub-workflow"
    ]
  },
  {
    "id": "court-filing-deadline-countdown",
    "name": "Court filing → deadline countdown alert",
    "description": "Filing deadline webhook → normalizes the deadline → reads your court diary rules and past legal deadlines → checks the court calendar source → AI triages the filing by countdown urgency (high/medium/low) → the router sends each tier down its own lane: high gets a verification pass before approval, medium and low go straight to approval → the approved alert posts to #legal, the managing clerk gets a receipt email and the deadline lands in your log → a follow-up AI checks whether the attorney confirmed the plan and, if not, a WhatsApp nudge goes out after approval → a failed lookup alerts your ops channel. Every run also records an acknowledgement note for the audit trail before routing.",
    "category": "Legal",
    "nodeCount": 27,
    "edgeCount": 31,
    "nodeTypes": [
      "webhook_trigger",
      "set_variable",
      "spreadsheet",
      "spreadsheet",
      "http_request"
    ],
    "needs": [
      "AI provider key (3 steps)",
      "Slack connection (4 steps)",
      "Twilio (WhatsApp) connection",
      "Gmail connection (3 steps)",
      "Google Sheets connection (5 steps)",
      "Spreadsheet and range (5 steps)",
      "Sub-workflow"
    ]
  },
  {
    "id": "course-purchase-lms-unlock",
    "name": "Course purchase → LMS unlock + community",
    "description": "Course purchase webhook → normalizes the purchase → reads your onboarding rules and past enrollments → checks the LMS endpoint → AI triages the enrollment by welcome priority (high/medium/low) → the router sends each tier down its own lane: high gets a verification pass before approval, medium and low go straight to approval → the approved welcome email with the LMS link goes to the student, the program lead gets a receipt email and the enrollment lands in your log → a follow-up AI checks whether the student activated and, if not, a WhatsApp nudge goes out after approval → a failed lookup alerts your ops channel. Every run also records an acknowledgement note for the audit trail before routing.",
    "category": "Education",
    "nodeCount": 27,
    "edgeCount": 31,
    "nodeTypes": [
      "webhook_trigger",
      "set_variable",
      "spreadsheet",
      "spreadsheet",
      "http_request"
    ],
    "needs": [
      "AI provider key (3 steps)",
      "Slack connection",
      "Twilio (WhatsApp) connection",
      "Gmail connection (6 steps)",
      "Google Sheets connection (5 steps)",
      "Spreadsheet and range (5 steps)",
      "Sub-workflow"
    ]
  },
  {
    "id": "course-completion-certificate",
    "name": "Course completion → certificate email",
    "description": "Course completion webhook → normalizes the completion → reads your certificate rules and past completions → checks the LMS endpoint → AI triages the completion by celebration priority (high/medium/low) → the router sends each tier down its own lane: high gets a verification pass before approval, medium and low go straight to approval → the approved certificate email goes to the student, the program lead gets a receipt email and the completion lands in your log → a follow-up AI checks whether the certificate was claimed and, if not, a WhatsApp nudge goes out after approval → a failed lookup alerts your ops channel. Every run also records an acknowledgement note for the audit trail before routing.",
    "category": "Education",
    "nodeCount": 27,
    "edgeCount": 31,
    "nodeTypes": [
      "webhook_trigger",
      "set_variable",
      "spreadsheet",
      "spreadsheet",
      "http_request"
    ],
    "needs": [
      "AI provider key (3 steps)",
      "Slack connection",
      "Twilio (WhatsApp) connection",
      "Gmail connection (6 steps)",
      "Google Sheets connection (5 steps)",
      "Spreadsheet and range (5 steps)",
      "Sub-workflow"
    ]
  },
  {
    "id": "pr-summary-slack-alert",
    "name": "PR summary → Slack code review alert",
    "description": "GitHub PR webhook → normalizes the PR input → reads your review rules and past reviews → checks the GitHub status page and reads the changed files → AI triages the review by severity (high/medium/low) → the router sends each tier down its own lane: high gets a verification pass before approval, medium and low go straight to approval → the approved summary posts to #code-review, the security lead gets a receipt email and the review lands in your log → a follow-up AI checks whether the reviewers acknowledged and, if not, a WhatsApp nudge goes out after approval → a failed lookup alerts your ops channel.",
    "category": "IT & DevOps",
    "nodeCount": 27,
    "edgeCount": 32,
    "nodeTypes": [
      "webhook_trigger",
      "set_variable",
      "spreadsheet",
      "spreadsheet",
      "http_request"
    ],
    "needs": [
      "AI provider key (3 steps)",
      "Slack connection (4 steps)",
      "Twilio (WhatsApp) connection",
      "Gmail connection (3 steps)",
      "GitHub connection",
      "Google Sheets connection (5 steps)",
      "Spreadsheet and range (5 steps)",
      "Sub-workflow"
    ]
  },
  {
    "id": "ssl-domain-expiry-warning",
    "name": "SSL/domain expiry → 30-day warning",
    "description": "Certificate expiry webhook → normalizes the renewal input → reads your renewal policy and past renewals → probes the endpoint → AI triages the renewal by severity (high/medium/low) → the router sends each tier down its own lane: high gets a verification pass before approval, medium and low go straight to approval → the approved reminder posts to #it-ops, the IT lead gets a receipt email and the renewal lands in your log → a follow-up AI checks whether the team acknowledged and, if not, a WhatsApp nudge goes out after approval → a failed lookup alerts your ops channel. Every run also records an acknowledgement note for the audit trail before routing.",
    "category": "IT & DevOps",
    "nodeCount": 27,
    "edgeCount": 31,
    "nodeTypes": [
      "webhook_trigger",
      "set_variable",
      "spreadsheet",
      "spreadsheet",
      "http_request"
    ],
    "needs": [
      "AI provider key (3 steps)",
      "Slack connection (4 steps)",
      "Twilio (WhatsApp) connection",
      "Gmail connection (3 steps)",
      "Google Sheets connection (5 steps)",
      "Spreadsheet and range (5 steps)",
      "Sub-workflow"
    ]
  },
  {
    "id": "high-value-transfer-fraud-alert",
    "name": "High-value transfer → fraud + 2FA alert",
    "description": "High-value transfer webhook → normalizes the transfer → reads your fraud rules and past fraud checks → checks the bank-verification service → AI triages the transfer by severity (high/medium/low) → the router sends each tier down its own lane: high gets a verification pass before approval, medium and low go straight to approval → the approved 2FA confirmation email goes to the account holder, finance gets a receipt email and the check lands in your log → a follow-up AI checks whether the account holder confirmed and, if not, a WhatsApp nudge goes out after approval → a failed confirmation email alerts your ops channel. Every run also records an acknowledgement note for the audit trail before routing.",
    "category": "Enterprise",
    "nodeCount": 27,
    "edgeCount": 32,
    "nodeTypes": [
      "webhook_trigger",
      "set_variable",
      "spreadsheet",
      "spreadsheet",
      "http_request"
    ],
    "needs": [
      "AI provider key (3 steps)",
      "Slack connection",
      "Twilio (WhatsApp) connection",
      "Gmail connection (6 steps)",
      "Google Sheets connection (5 steps)",
      "Spreadsheet and range (5 steps)",
      "Sub-workflow"
    ]
  },
  {
    "id": "bug-report-jira-creator",
    "name": "Bug report → Jira ticket (with duplicate check)",
    "description": "Bug report webhook → normalizes the report → reads the existing bug issues and past bug tickets → checks the tracker status → AI triages the bug by severity (high/medium/low) → the router sends each tier down its own lane: high gets a verification pass before approval, medium and low go straight to approval → the approved Jira issue is created (the low lane attaches a duplicate note instead), the dev lead gets a receipt email and the ticket lands in your log → a follow-up AI checks whether the dev lead acknowledged and, if not, a WhatsApp nudge goes out after approval → a failed Jira call alerts your ops channel. Every run also records an acknowledgement note for the audit trail before routing.",
    "category": "Enterprise",
    "nodeCount": 27,
    "edgeCount": 32,
    "nodeTypes": [
      "webhook_trigger",
      "set_variable",
      "spreadsheet",
      "spreadsheet",
      "http_request"
    ],
    "needs": [
      "AI provider key (3 steps)",
      "Slack connection",
      "Twilio (WhatsApp) connection",
      "App connection (3 steps)",
      "Gmail connection (3 steps)",
      "Google Sheets connection (5 steps)",
      "Spreadsheet and range (5 steps)",
      "Sub-workflow"
    ]
  },
  {
    "id": "signed-waybill-ocr-delivery",
    "name": "Signed waybill → OCR delivery confirmation",
    "description": "Waybill photo webhook → normalizes the waybill brief → reads your delivery rules and past waybills → checks the OCR service status → AI triages the waybill by severity (high/medium/low) → the router sends each tier down its own lane: high gets a verification pass before approval, medium and low go straight to approval → the approved confirmation email goes to the sender, the result posts to #logistics, the logistics team gets a receipt email and the waybill lands in your log → a follow-up AI checks whether the sender acknowledged and, if not, a WhatsApp nudge goes out after approval → a failed lookup alerts your ops channel.",
    "category": "Enterprise",
    "nodeCount": 27,
    "edgeCount": 32,
    "nodeTypes": [
      "webhook_trigger",
      "set_variable",
      "spreadsheet",
      "spreadsheet",
      "http_request"
    ],
    "needs": [
      "AI provider key (3 steps)",
      "Slack connection (4 steps)",
      "Twilio (WhatsApp) connection",
      "Gmail connection (4 steps)",
      "Google Sheets connection (5 steps)",
      "Spreadsheet and range (5 steps)",
      "Sub-workflow"
    ]
  },
  {
    "id": "downtime-incident-pager",
    "name": "Downtime → incident channel + on-call pager",
    "description": "Downtime webhook → normalizes the outage → reads your incident severity rules and past incidents → checks the status page → AI classifies the incident severity (high/medium/low) → the router sends each tier down its own lane: high gets a verification pass before approval, medium and low go straight to approval → the approved alert posts to #incidents with on-call tagged, the ops lead gets a receipt email and the incident lands in your log → a follow-up AI checks whether on-call acknowledged and, if not, a WhatsApp nudge goes out after approval → a failed lookup alerts your ops channel. Every run also records an acknowledgement note for the audit trail before routing.",
    "category": "Enterprise",
    "nodeCount": 27,
    "edgeCount": 31,
    "nodeTypes": [
      "webhook_trigger",
      "set_variable",
      "spreadsheet",
      "spreadsheet",
      "http_request"
    ],
    "needs": [
      "AI provider key (3 steps)",
      "Slack connection (4 steps)",
      "Twilio (WhatsApp) connection",
      "Gmail connection (3 steps)",
      "Google Sheets connection (5 steps)",
      "Spreadsheet and range (5 steps)",
      "Sub-workflow"
    ]
  },
  {
    "id": "saas-trial-activation-tracker",
    "name": "SaaS trial → 24h activation tracker",
    "description": "Trial signup webhook → normalizes the trial brief → reads your onboarding playbook and past trials → checks the app status page → AI triages the trial activation by severity (high/medium/low) → the router sends each tier down its lane: high gets a verification pass before approval, medium and low go straight to approval → the approved onboarding email goes to the trial user, the result posts to #customer-success, the onboarding team gets a receipt email and the trial lands in your log → a follow-up AI checks acknowledgement and, if missing, a WhatsApp nudge goes out after approval → a failed lookup alerts your ops channel.",
    "category": "Enterprise",
    "nodeCount": 27,
    "edgeCount": 32,
    "nodeTypes": [
      "webhook_trigger",
      "set_variable",
      "spreadsheet",
      "spreadsheet",
      "http_request"
    ],
    "needs": [
      "AI provider key (3 steps)",
      "Slack connection (4 steps)",
      "Twilio (WhatsApp) connection",
      "Gmail connection (4 steps)",
      "Google Sheets connection (5 steps)",
      "Spreadsheet and range (5 steps)",
      "Sub-workflow"
    ]
  },
  {
    "id": "nightly-backup-confirmation",
    "name": "Nightly backup → confirmation alert",
    "description": "Backup completion webhook → normalizes the backup input → reads your backup policy and the backup log → checks the storage status page → AI triages the summary by severity (high/medium/low) → the router sends each tier down its own lane: high gets a verification pass before approval, medium and low go straight to approval → the approved summary posts to #it-ops, the IT lead gets a receipt email and the run lands in your log → a follow-up AI checks whether the team acknowledged and, if not, a WhatsApp nudge goes out after approval → a failed lookup alerts your ops channel. Every run also records an acknowledgement note for the audit trail before routing.",
    "category": "Enterprise",
    "nodeCount": 27,
    "edgeCount": 31,
    "nodeTypes": [
      "webhook_trigger",
      "set_variable",
      "spreadsheet",
      "spreadsheet",
      "http_request"
    ],
    "needs": [
      "AI provider key (3 steps)",
      "Slack connection (4 steps)",
      "Twilio (WhatsApp) connection",
      "Gmail connection (3 steps)",
      "Google Sheets connection (5 steps)",
      "Spreadsheet and range (5 steps)",
      "Sub-workflow"
    ]
  },
  {
    "id": "security-anomaly-login-spike-alert",
    "name": "Security anomaly → login spike alert",
    "description": "Security audit webhook → normalizes the anomaly input → reads your security policy and past incidents → checks the identity provider status → AI triages the response by severity (high/medium/low) → the router sends each tier down its own lane: high gets a verification pass before approval, medium and low go straight to approval → the approved assessment posts to #security, the security lead gets a receipt email and the incident lands in your log → a follow-up AI checks whether the team acknowledged and, if not, a WhatsApp nudge goes out after approval → a failed lookup alerts your ops channel. Every run also records an acknowledgement note for the audit trail before routing.",
    "category": "Enterprise",
    "nodeCount": 27,
    "edgeCount": 31,
    "nodeTypes": [
      "webhook_trigger",
      "set_variable",
      "spreadsheet",
      "spreadsheet",
      "http_request"
    ],
    "needs": [
      "AI provider key (3 steps)",
      "Slack connection (4 steps)",
      "Twilio (WhatsApp) connection",
      "Gmail connection (3 steps)",
      "Google Sheets connection (5 steps)",
      "Spreadsheet and range (5 steps)",
      "Sub-workflow"
    ]
  },
  {
    "id": "daily-pipeline-summary-executive",
    "name": "Daily pipeline → executive email",
    "description": "Manual run (paste pipeline data) → normalizes the snapshot → reads your reporting rules and past summaries → checks the reporting window → AI triages the pipeline by executive attention (high/medium/low urgency) → the router sends each tier down its own lane: high gets a risk-review pass before approval, medium and low go straight to approval → the approved summary is emailed to the executives, sales ops gets a receipt and the summary lands in your log → a follow-up AI checks whether an executive replied and, if not, a WhatsApp nudge goes out after approval → a failed lookup alerts your ops channel. Every run also records an acknowledgement note for the audit trail before routing.",
    "category": "Sales",
    "nodeCount": 27,
    "edgeCount": 31,
    "nodeTypes": [
      "manual_trigger",
      "set_variable",
      "spreadsheet",
      "spreadsheet",
      "http_request"
    ],
    "needs": [
      "AI provider key (3 steps)",
      "Slack connection",
      "Twilio (WhatsApp) connection",
      "Gmail connection (6 steps)",
      "Google Sheets connection (5 steps)",
      "Spreadsheet and range (5 steps)",
      "Sub-workflow"
    ]
  },
  {
    "id": "back-in-stock-whatsapp-blast",
    "name": "Back-in-stock → WhatsApp blast",
    "description": "Back-in-stock webhook → normalizes the restock → reads your blast rules and past back-in-stock log → checks the storefront stock status → AI triages the blast by severity (high/medium/low) → the router sends each tier down its own lane: high gets a verification pass before approval, medium and low go straight to approval → the approved WhatsApp blast goes to the waitlist, the store ops team gets a receipt email and the blast lands in your log → a follow-up AI checks whether the waitlist was notified or the stock sold out and, if not, a WhatsApp nudge goes out after approval → a failed blast alerts your ops channel. Every run also records an acknowledgement note for the audit trail before routing.",
    "category": "E-commerce",
    "nodeCount": 27,
    "edgeCount": 32,
    "nodeTypes": [
      "webhook_trigger",
      "set_variable",
      "spreadsheet",
      "spreadsheet",
      "http_request"
    ],
    "needs": [
      "AI provider key (3 steps)",
      "Slack connection",
      "Twilio (WhatsApp) connection (4 steps)",
      "Gmail connection (3 steps)",
      "Google Sheets connection (5 steps)",
      "Spreadsheet and range (5 steps)",
      "Sub-workflow"
    ]
  },
  {
    "id": "birthday-anniversary-voucher",
    "name": "Birthday/anniversary → voucher email",
    "description": "Birthday webhook → normalizes the occasion → reads your voucher rules and past vouchers → checks the voucher endpoint → AI triages the customer by voucher priority (high/medium/low) → the router sends each tier down its own lane: high gets a verification pass before approval, medium and low go straight to approval → the approved voucher email goes to the customer, the store ops lead gets a receipt email and the voucher lands in your log → a follow-up AI checks whether the voucher was redeemed and, if not, a WhatsApp nudge goes out after approval → a failed lookup alerts your ops channel. Every run also records an acknowledgement note for the audit trail before routing.",
    "category": "E-commerce",
    "nodeCount": 27,
    "edgeCount": 31,
    "nodeTypes": [
      "webhook_trigger",
      "set_variable",
      "spreadsheet",
      "spreadsheet",
      "http_request"
    ],
    "needs": [
      "AI provider key (3 steps)",
      "Slack connection",
      "Twilio (WhatsApp) connection",
      "Gmail connection (6 steps)",
      "Google Sheets connection (5 steps)",
      "Spreadsheet and range (5 steps)",
      "Sub-workflow"
    ]
  },
  {
    "id": "overdue-invoice-chaser",
    "name": "Overdue invoice → escalation chaser",
    "description": "Overdue invoice webhook → normalizes the chaser brief → reads your collections policy and past chasers → checks the payment gateway status → AI triages the chaser by severity (high/medium/low) → the router sends each tier down its own lane: high gets a verification pass before approval, medium and low go straight to approval → the approved chaser email goes to the client, the result posts to #finance, the finance team gets a receipt email and the chase lands in your log → a follow-up AI checks acknowledgement and, if missing, a WhatsApp nudge goes out after approval → a failed lookup alerts your ops channel.",
    "category": "Finance",
    "nodeCount": 27,
    "edgeCount": 32,
    "nodeTypes": [
      "webhook_trigger",
      "set_variable",
      "spreadsheet",
      "spreadsheet",
      "http_request"
    ],
    "needs": [
      "AI provider key (3 steps)",
      "Slack connection (4 steps)",
      "Twilio (WhatsApp) connection",
      "Gmail connection (4 steps)",
      "Google Sheets connection (5 steps)",
      "Spreadsheet and range (5 steps)",
      "Sub-workflow"
    ]
  },
  {
    "id": "subscription-trial-expiry-warning",
    "name": "Subscription/trial → expiry warning",
    "description": "Subscription expiry webhook → normalizes the renewal brief → reads your renewal offers and the renewal log → checks the billing service status → AI triages the expiry warning by severity (high/medium/low) → the router sends each tier down its lane: high gets a verification pass before approval, medium and low go straight to approval → the approved renewal reminder email goes to the customer, the result posts to #billing, the billing team gets a receipt email and the warning lands in your log → a follow-up AI checks acknowledgement and, if missing, a WhatsApp nudge goes out after approval → a failed lookup alerts your ops channel.",
    "category": "Finance",
    "nodeCount": 27,
    "edgeCount": 32,
    "nodeTypes": [
      "webhook_trigger",
      "set_variable",
      "spreadsheet",
      "spreadsheet",
      "http_request"
    ],
    "needs": [
      "AI provider key (3 steps)",
      "Slack connection (4 steps)",
      "Twilio (WhatsApp) connection",
      "Gmail connection (4 steps)",
      "Google Sheets connection (5 steps)",
      "Spreadsheet and range (5 steps)",
      "Sub-workflow"
    ]
  },
  {
    "id": "cancellation-survey-winback",
    "name": "Cancellation → survey + win-back",
    "description": "Cancellation webhook → normalizes the cancellation → reads your win-back rules and past cancellations → checks the survey endpoint → AI triages the churn by win-back priority (high/medium/low) → the router sends each tier down its own lane: high gets a verification pass before approval, medium and low go straight to approval → the approved win-back email with the survey goes to the customer, the CS ops lead gets a receipt email and the cancellation lands in your log → a follow-up AI checks whether the customer engaged with the offer and, if not, a WhatsApp nudge goes out after approval → a failed lookup alerts your ops channel. Every run also records an acknowledgement note for the audit trail before routing.",
    "category": "Customer Success",
    "nodeCount": 27,
    "edgeCount": 31,
    "nodeTypes": [
      "webhook_trigger",
      "set_variable",
      "spreadsheet",
      "spreadsheet",
      "http_request"
    ],
    "needs": [
      "AI provider key (3 steps)",
      "Slack connection",
      "Twilio (WhatsApp) connection",
      "Gmail connection (6 steps)",
      "Google Sheets connection (5 steps)",
      "Spreadsheet and range (5 steps)",
      "Sub-workflow"
    ]
  },
  {
    "id": "new-employee-30-60-90-checkin",
    "name": "New hire → 30-60-90 day check-in",
    "description": "New hire milestone webhook → normalizes the check-in → reads your onboarding rules and past check-ins → checks the HR system status → AI triages the check-in by severity (high/medium/low) → the router sends each tier down its own lane: high gets a verification pass before approval, medium and low go straight to approval → the approved check-in email goes to the new hire, the manager gets a copy email and the check-in lands in your log → a follow-up AI checks whether the employee replied and, if not, a WhatsApp nudge goes out after approval → a failed check-in email alerts your people channel. Every run also records an acknowledgement note for the audit trail before routing.",
    "category": "HR & Recruiting",
    "nodeCount": 27,
    "edgeCount": 32,
    "nodeTypes": [
      "webhook_trigger",
      "set_variable",
      "spreadsheet",
      "spreadsheet",
      "http_request"
    ],
    "needs": [
      "AI provider key (3 steps)",
      "Slack connection",
      "Twilio (WhatsApp) connection",
      "Gmail connection (6 steps)",
      "Google Sheets connection (5 steps)",
      "Spreadsheet and range (5 steps)",
      "Sub-workflow"
    ]
  },
  {
    "id": "leave-pto-approval-calendar",
    "name": "Leave/PTO → approval + calendar",
    "description": "Leave request webhook → normalizes the request → reads your leave policy and past leave log → checks the calendar service status → AI triages the request by severity (high/medium/low) → the router sends each tier down its own lane: high gets a verification pass before approval, medium and low go straight to approval → the approved OOO calendar event is created, the people ops team gets a receipt email and the leave lands in your log → a follow-up AI checks whether coverage was arranged and, if not, a WhatsApp nudge goes out after approval → a failed calendar event alerts your people channel. Every run also records an acknowledgement note for the audit trail before routing.",
    "category": "HR & Recruiting",
    "nodeCount": 27,
    "edgeCount": 32,
    "nodeTypes": [
      "webhook_trigger",
      "set_variable",
      "spreadsheet",
      "spreadsheet",
      "http_request"
    ],
    "needs": [
      "AI provider key (3 steps)",
      "Slack connection",
      "Twilio (WhatsApp) connection",
      "Gmail connection (3 steps)",
      "Google Calendar connection (3 steps)",
      "Google Sheets connection (5 steps)",
      "Spreadsheet and range (5 steps)",
      "Sub-workflow"
    ]
  },
  {
    "id": "employee-anniversary-birthday-shoutout",
    "name": "Anniversary/birthday → Slack shoutout",
    "description": "Anniversary webhook → normalizes the occasion → reads your people comms rules and past shoutouts → checks the HR reference → AI triages the moment by celebration priority (high/medium/low) → the router sends each tier down its own lane: high gets a verification pass before approval, medium and low go straight to approval → the approved shoutout posts to the team channel, the people lead gets a receipt email and the moment lands in your log → a follow-up AI checks whether the team celebrated and, if not, a WhatsApp nudge goes out after approval → a failed lookup alerts your ops channel. Every run also records an acknowledgement note for the audit trail before routing.",
    "category": "HR & Recruiting",
    "nodeCount": 27,
    "edgeCount": 31,
    "nodeTypes": [
      "webhook_trigger",
      "set_variable",
      "spreadsheet",
      "spreadsheet",
      "http_request"
    ],
    "needs": [
      "AI provider key (3 steps)",
      "Slack connection (4 steps)",
      "Twilio (WhatsApp) connection",
      "Gmail connection (3 steps)",
      "Google Sheets connection (5 steps)",
      "Spreadsheet and range (5 steps)",
      "Sub-workflow"
    ]
  },
  {
    "id": "property-listing-investor-broadcast",
    "name": "New listing → investor WhatsApp",
    "description": "New listing webhook → normalizes the listing brief → reads your broadcast rules and past broadcasts → checks the listings site status → AI triages the listing by severity (high/medium/low) → the router sends each tier down its own lane: high gets a verification pass before approval, medium and low go straight to approval → the approved broadcast goes to the investor list, the result posts to #sales-agents, the sales agents get a receipt email and the broadcast lands in your log → a follow-up AI checks whether investors acknowledged and, if not, a WhatsApp nudge goes out after approval → a failed lookup alerts your ops channel.",
    "category": "Real Estate",
    "nodeCount": 27,
    "edgeCount": 32,
    "nodeTypes": [
      "webhook_trigger",
      "set_variable",
      "spreadsheet",
      "spreadsheet",
      "http_request"
    ],
    "needs": [
      "AI provider key (3 steps)",
      "Slack connection (4 steps)",
      "Twilio (WhatsApp) connection (2 steps)",
      "Gmail connection (3 steps)",
      "Google Sheets connection (5 steps)",
      "Spreadsheet and range (5 steps)",
      "Sub-workflow"
    ]
  },
  {
    "id": "failed-payment-recovery-flow",
    "name": "Failed payment → recovery flow",
    "description": "Failed payment webhook → normalizes the failed payment → reads your recovery rules and past recovery attempts → checks the payment provider status → AI triages the recovery by severity (high/medium/low) → the router sends each tier down its own lane: high gets a verification pass before approval, medium and low go straight to approval → the approved WhatsApp recovery message with the fresh payment link goes to the customer, the finance team gets a receipt email and the attempt lands in your log → a follow-up AI checks whether the customer completed the retry payment and, if not, a WhatsApp nudge goes out after approval → a failed recovery message alerts your finance channel. Every run also records an acknowledgement note for the audit trail before routing.",
    "category": "Finance",
    "nodeCount": 27,
    "edgeCount": 32,
    "nodeTypes": [
      "webhook_trigger",
      "set_variable",
      "spreadsheet",
      "spreadsheet",
      "http_request"
    ],
    "needs": [
      "AI provider key (3 steps)",
      "Slack connection",
      "Twilio (WhatsApp) connection (4 steps)",
      "Gmail connection (3 steps)",
      "Google Sheets connection (5 steps)",
      "Spreadsheet and range (5 steps)",
      "Sub-workflow"
    ]
  },
  {
    "id": "expense-claim-manager-approval",
    "name": "Expense claim → manager approval",
    "description": "Expense claim webhook → normalizes the claim → reads your expense policy and past expense audits → checks the receipt store → AI extracts the details and triages the claim by review priority (high/medium/low) → the router sends each tier down its own lane: high gets a verification pass before approval, medium and low go straight to approval → the approved claim lands in your Expense claims sheet, the finance lead gets a receipt email and the audit row is logged → a follow-up AI checks whether the reimbursement run included the claim and, if not, a WhatsApp nudge goes out after approval → a failed lookup alerts your ops channel. Every run also records an acknowledgement note for the audit trail before routing.",
    "category": "Finance",
    "nodeCount": 27,
    "edgeCount": 31,
    "nodeTypes": [
      "webhook_trigger",
      "set_variable",
      "spreadsheet",
      "spreadsheet",
      "http_request"
    ],
    "needs": [
      "AI provider key (3 steps)",
      "Slack connection",
      "Twilio (WhatsApp) connection",
      "Gmail connection (3 steps)",
      "Google Sheets connection (8 steps)",
      "Spreadsheet and range (8 steps)",
      "Sub-workflow"
    ]
  },
  {
    "id": "monthly-pnl-summary-founders",
    "name": "Monthly P&L → founders email",
    "description": "Manual run (paste the month numbers) → normalizes the P&L → reads your finance reporting rules and past summaries → checks FX reference rates → AI triages the month by review depth (high/medium/low risk) → the router sends each tier down its own lane: high gets an anomaly pass before approval, medium and low go straight to approval → the approved summary is emailed to the founders, finance gets a receipt and the summary lands in your log → a follow-up AI checks whether a founder replied and, if not, a WhatsApp nudge goes out after approval → a failed lookup alerts your ops channel. Every run also records an acknowledgement note for the audit trail before routing.",
    "category": "Finance",
    "nodeCount": 27,
    "edgeCount": 31,
    "nodeTypes": [
      "manual_trigger",
      "set_variable",
      "spreadsheet",
      "spreadsheet",
      "http_request"
    ],
    "needs": [
      "AI provider key (3 steps)",
      "Slack connection",
      "Twilio (WhatsApp) connection",
      "Gmail connection (6 steps)",
      "Google Sheets connection (5 steps)",
      "Spreadsheet and range (5 steps)",
      "Sub-workflow"
    ]
  },
  {
    "id": "vendor-bank-detail-verification",
    "name": "Vendor bank detail change → security verify",
    "description": "Vendor bank detail change webhook → normalizes the change → reads your vendor verification rules and past bank changes → checks the bank-verification service → AI triages the change by severity (high/medium/low) → the router sends each tier down its own lane: high gets a verification pass before approval, medium and low go straight to approval → the approved confirmation email goes to the vendor, finance gets a receipt email and the change lands in your log → a follow-up AI checks whether the vendor confirmed the change and, if not, a WhatsApp nudge goes out after approval → a failed confirmation email alerts your ops channel. Every run also records an acknowledgement note for the audit trail before routing.",
    "category": "Enterprise",
    "nodeCount": 27,
    "edgeCount": 32,
    "nodeTypes": [
      "webhook_trigger",
      "set_variable",
      "spreadsheet",
      "spreadsheet",
      "http_request"
    ],
    "needs": [
      "AI provider key (3 steps)",
      "Slack connection",
      "Twilio (WhatsApp) connection",
      "Gmail connection (6 steps)",
      "Google Sheets connection (5 steps)",
      "Spreadsheet and range (5 steps)",
      "Sub-workflow"
    ]
  },
  {
    "id": "weekly-support-report",
    "name": "Weekly support → volume + top issues report",
    "description": "Manual trigger with the weekly ticket data → normalizes the support input → reads your reporting rules and past weekly reports → checks the status page → AI triages the report by severity (high/medium/low) → the router sends each tier down its own lane: high gets a verification pass before approval, medium and low go straight to approval → the approved report posts to #support-managers, the support manager gets a receipt email and the report lands in your log → a follow-up AI checks whether the managers acknowledged and, if not, a WhatsApp nudge goes out after approval → a failed lookup alerts your ops channel. Every run also records an acknowledgement note for the audit trail before routing.",
    "category": "Customer Support",
    "nodeCount": 27,
    "edgeCount": 31,
    "nodeTypes": [
      "manual_trigger",
      "set_variable",
      "spreadsheet",
      "spreadsheet",
      "http_request"
    ],
    "needs": [
      "AI provider key (3 steps)",
      "Slack connection (4 steps)",
      "Twilio (WhatsApp) connection",
      "Gmail connection (3 steps)",
      "Google Sheets connection (5 steps)",
      "Spreadsheet and range (5 steps)",
      "Sub-workflow"
    ]
  },
  {
    "id": "daily-remote-standup-digest",
    "name": "Daily standup → Slack digest",
    "description": "Manual run (paste standup notes) → normalizes the notes → reads your standup rules and past digests → checks the reference page → AI triages the day by blocker risk (high/medium/low priority) → the router sends each tier down its own lane: high gets an unblock pass before approval, medium and low go straight to approval → the approved digest posts to the team Slack channel, the team lead gets an email and the digest lands in your log → a follow-up AI checks whether blockers were cleared and, if not, a WhatsApp nudge goes out after approval → a failed lookup alerts your ops channel. Every run also records an acknowledgement note for the audit trail before routing.",
    "category": "HR & Recruiting",
    "nodeCount": 27,
    "edgeCount": 31,
    "nodeTypes": [
      "manual_trigger",
      "set_variable",
      "spreadsheet",
      "spreadsheet",
      "http_request"
    ],
    "needs": [
      "AI provider key (3 steps)",
      "Slack connection (4 steps)",
      "Twilio (WhatsApp) connection",
      "Gmail connection (3 steps)",
      "Google Sheets connection (5 steps)",
      "Spreadsheet and range (5 steps)",
      "Sub-workflow"
    ]
  },
  {
    "id": "contract-probation-expiry-reminder",
    "name": "Contract/probation → expiry reminder",
    "description": "Contract expiry webhook → normalizes the expiry → reads your HR contract rules and past expiry reminders → checks the HRIS reference → AI triages the case by decision priority (high/medium/low) → the router sends each tier down its own lane: high gets a verification pass before approval, medium and low go straight to approval → the approved reminder email goes to the manager, the HR lead gets a receipt email and the reminder lands in your log → a follow-up AI checks whether the decision got recorded and, if not, a WhatsApp nudge goes out after approval → a failed lookup alerts your ops channel. Every run also records an acknowledgement note for the audit trail before routing.",
    "category": "HR & Recruiting",
    "nodeCount": 27,
    "edgeCount": 31,
    "nodeTypes": [
      "webhook_trigger",
      "set_variable",
      "spreadsheet",
      "spreadsheet",
      "http_request"
    ],
    "needs": [
      "AI provider key (3 steps)",
      "Slack connection",
      "Twilio (WhatsApp) connection",
      "Gmail connection (6 steps)",
      "Google Sheets connection (5 steps)",
      "Spreadsheet and range (5 steps)",
      "Sub-workflow"
    ]
  },
  {
    "id": "exit-interview-access-revocation",
    "name": "Exit interview → IT access revocation",
    "description": "Exit interview webhook → normalizes the exit → reads your offboarding rules and past access revocations → checks the identity provider status → AI triages the exit by severity (high/medium/low) → the router sends each tier down its own lane: high gets a verification pass before approval, medium and low go straight to approval → the approved revocation checklist goes to IT, the manager gets a copy email and the exit lands in your log → a follow-up AI checks whether IT confirmed the revocation and, if not, a WhatsApp nudge goes out after approval → a failed checklist email alerts your ops channel. Every run also records an acknowledgement note for the audit trail before routing.",
    "category": "Enterprise",
    "nodeCount": 27,
    "edgeCount": 32,
    "nodeTypes": [
      "webhook_trigger",
      "set_variable",
      "spreadsheet",
      "spreadsheet",
      "http_request"
    ],
    "needs": [
      "AI provider key (3 steps)",
      "Slack connection",
      "Twilio (WhatsApp) connection",
      "Gmail connection (6 steps)",
      "Google Sheets connection (5 steps)",
      "Spreadsheet and range (5 steps)",
      "Sub-workflow"
    ]
  },
  {
    "id": "lab-result-patient-notification",
    "name": "Lab result → patient notification",
    "description": "Lab result webhook → normalizes the result notification → reads your patient comms rules and past notifications → checks the patient portal status → AI triages the notification by severity (high/medium/low) → the router sends each tier down its own lane: high gets a verification pass before approval, medium and low go straight to approval → the approved WhatsApp notification carries no medical details, only the portal link, the clinic team gets an internal receipt email and the notification lands in your log → a follow-up AI checks whether the patient viewed the result and, if not, a WhatsApp nudge goes out after approval → a failed notification alerts your clinic channel. Every run also records an acknowledgement note for the audit trail before routing.",
    "category": "Healthcare",
    "nodeCount": 27,
    "edgeCount": 32,
    "nodeTypes": [
      "webhook_trigger",
      "set_variable",
      "spreadsheet",
      "spreadsheet",
      "http_request"
    ],
    "needs": [
      "AI provider key (3 steps)",
      "Slack connection",
      "Twilio (WhatsApp) connection (4 steps)",
      "Gmail connection (3 steps)",
      "Google Sheets connection (5 steps)",
      "Spreadsheet and range (5 steps)",
      "Sub-workflow"
    ]
  },
  {
    "id": "restaurant-reservation-preorder",
    "name": "Reservation → pre-order menu link",
    "description": "Reservation webhook → normalizes the booking → reads your reservation rules and past reservations → checks the booking service status → AI triages the confirmation by severity (high/medium/low) → the router sends each tier down its own lane: high gets a verification pass before approval, medium and low go straight to approval → the approved WhatsApp confirmation with the pre-order menu link goes to the diner, the reservations team gets a receipt email and the booking lands in your log → a follow-up AI checks whether the diner confirmed or pre-ordered and, if not, a WhatsApp nudge goes out after approval → a failed confirmation alerts your ops channel. Every run also records an acknowledgement note for the audit trail before routing.",
    "category": "Hospitality",
    "nodeCount": 27,
    "edgeCount": 32,
    "nodeTypes": [
      "webhook_trigger",
      "set_variable",
      "spreadsheet",
      "spreadsheet",
      "http_request"
    ],
    "needs": [
      "AI provider key (3 steps)",
      "Slack connection",
      "Twilio (WhatsApp) connection (4 steps)",
      "Gmail connection (3 steps)",
      "Google Sheets connection (5 steps)",
      "Spreadsheet and range (5 steps)",
      "Sub-workflow"
    ]
  },
  {
    "id": "construction-daily-progress-report",
    "name": "Construction site → daily progress report",
    "description": "Site progress webhook → normalizes the day report → reads your reporting rules and past site progress → checks the weather service → AI triages the day by severity (high/medium/low) → the router sends each tier down its own lane: high gets a verification pass before approval, medium and low go straight to approval → the approved daily update WhatsApps the project owner, stakeholders get the report email and the day lands in your log → a follow-up AI checks whether the owner acknowledged and, if not, a WhatsApp nudge goes out after approval → a failed WhatsApp update alerts your ops channel. Every run also records an acknowledgement note for the audit trail before routing.",
    "category": "Construction",
    "nodeCount": 27,
    "edgeCount": 32,
    "nodeTypes": [
      "webhook_trigger",
      "set_variable",
      "spreadsheet",
      "spreadsheet",
      "http_request"
    ],
    "needs": [
      "AI provider key (3 steps)",
      "Slack connection",
      "Twilio (WhatsApp) connection (4 steps)",
      "Gmail connection (3 steps)",
      "Google Sheets connection (5 steps)",
      "Spreadsheet and range (5 steps)",
      "Sub-workflow"
    ]
  },
  {
    "id": "weekly-client-ads-kpi-report",
    "name": "Weekly client → ads KPI report",
    "description": "Friday manual run (schedule the workflow for 4 PM) → normalizes the report run → reads this and last week's ads metrics and past client reports → checks the ads platform status → AI triages the week by severity (high/medium/low) → the router sends each tier down its own lane: high gets a verification pass before approval, medium and low go straight to approval → the approved report is emailed to the client, the agency team gets a receipt email and the send lands in your log → a follow-up AI checks whether the client acknowledged and, if not, a WhatsApp nudge goes out after approval → a failed report email alerts your ops channel. Every run also records an acknowledgement note for the audit trail before routing.",
    "category": "Marketing",
    "nodeCount": 27,
    "edgeCount": 32,
    "nodeTypes": [
      "manual_trigger",
      "set_variable",
      "spreadsheet",
      "spreadsheet",
      "http_request"
    ],
    "needs": [
      "AI provider key (3 steps)",
      "Slack connection",
      "Twilio (WhatsApp) connection",
      "Gmail connection (6 steps)",
      "Google Sheets connection (5 steps)",
      "Spreadsheet and range (5 steps)",
      "Sub-workflow"
    ]
  },
  {
    "id": "cold-chain-temperature-breach-escalation",
    "name": "Cold-chain breach → supervisor alert + escalation",
    "description": "IoT temperature webhook (over the limit for 10+ minutes) → normalizes the breach → reads your cold-chain rules and past breach log → checks the sensor gateway → you approve the supervisor alert → the WhatsApp goes out, the run waits 5 minutes, the sensor API is re-checked over HTTP and AI judges whether the breach persists → if it does, you approve escalating to the operations director (WhatsApp + #operations); if the reading recovered, you confirm and it closes → either way the outcome lands in your log, ops gets an email receipt and the war-room sub-workflow runs → a follow-up AI checks whether the director acknowledged the escalation and, if not, a WhatsApp nudge goes out after approval → a failed sensor re-check alerts your cold-chain ops channel. Every run also records an acknowledgement note and hands the run to a downstream sub-workflow (bind your own) before routing.",
    "category": "Logistics",
    "nodeCount": 27,
    "edgeCount": 33,
    "nodeTypes": [
      "webhook_trigger",
      "set_variable",
      "spreadsheet",
      "spreadsheet",
      "http_request"
    ],
    "needs": [
      "AI provider key (2 steps)",
      "Slack connection (2 steps)",
      "Twilio (WhatsApp) connection (3 steps)",
      "Gmail connection",
      "Google Sheets connection (3 steps)",
      "Spreadsheet and range (3 steps)",
      "Sub-workflow (2 steps)"
    ]
  },
  {
    "id": "high-value-cart-rescue",
    "name": "High-value cart rescue (45-min WhatsApp, unique code)",
    "description": "Shopify/WooCommerce cart-abandoned webhook → normalizes the cart → waits 45 minutes → checks your order-status URL and stops (with a skip note) if the customer already paid or the cart is below the offer floor → carts above ₦50,000 (or $50) only: reads your offer rules and past rescue log, checks the storefront, builds a unique single-use 10% code, then AI triages the rescue by cart value (high/medium/low) → the router sends each tier down its own lane: high gets a verification pass before approval, medium and low go straight to approval → the approved WhatsApp goes to the customer with the cart summary and a 1-click checkout URL with the code applied, store ops gets a receipt email and the rescue lands in your log → a follow-up AI checks whether the rescue converted and, if not, a WhatsApp nudge goes out after approval → a failed send alerts your ops channel. Configure the code as single-use in your store admin.",
    "category": "E-commerce",
    "nodeCount": 31,
    "edgeCount": 37,
    "nodeTypes": [
      "webhook_trigger",
      "set_variable",
      "delay",
      "http_request",
      "condition"
    ],
    "needs": [
      "AI provider key (3 steps)",
      "Slack connection",
      "Twilio (WhatsApp) connection (4 steps)",
      "Gmail connection (3 steps)",
      "Google Sheets connection (5 steps)",
      "Spreadsheet and range (5 steps)",
      "Sub-workflow"
    ]
  },
  {
    "id": "delivery-rating-router",
    "name": "Delivery rating → review link or support ticket",
    "description": "Rating webhook from your post-delivery poll → normalizes the rating → reads your review-response rules and past ratings → checks the review platform status → AI triages the rating (high = a 1-2 star rating on a damaged or late delivery, medium = a 3-star mixed experience, low = a 4-5 star happy customer) → the router sends each tier down its own lane: high gets a verification pass before approval → the approved recovery opens a priority support ticket, apologizes to the customer on WhatsApp, alerts your support Slack and logs the recovery with the public review link withheld; medium gets an apology-lite WhatsApp and a receipt; low gets the thank-you WhatsApp plus an approved email with the public review link → a follow-up AI checks whether the happy customer left the public review and, if not, a WhatsApp nudge goes out after approval → a failed send alerts your ops channel.",
    "category": "E-commerce",
    "nodeCount": 27,
    "edgeCount": 32,
    "nodeTypes": [
      "webhook_trigger",
      "set_variable",
      "spreadsheet",
      "spreadsheet",
      "http_request"
    ],
    "needs": [
      "AI provider key (3 steps)",
      "Slack connection (2 steps)",
      "Twilio (WhatsApp) connection (4 steps)",
      "Gmail connection (2 steps)",
      "Google Sheets connection (6 steps)",
      "Spreadsheet and range (6 steps)",
      "Sub-workflow"
    ]
  },
  {
    "id": "transfer-whitelist-gate",
    "name": "Payout → whitelist gate (auto-clear or director hold)",
    "description": "Payout-initiated webhook → normalizes the payout → reads your pre-approved vendor whitelist, your payout rules and the past Transfer ledger → checks the bank-verification service → AI triages the payout by risk (high/medium/low) → the router sends each tier down its own lane: high gets a verification pass before the finance director approves, medium goes straight to the director, and low-risk payouts hit the deterministic whitelist gate — recipients on your pre-approved Vendor whitelist sheet (or a preapproved=true flag) are auto-cleared to your Transfer ledger sheet with no human ping, anything unrecognized waits for the finance director → every release writes an audit row and a #finance-ops Slack notice, the CFO gets a receipt email and the decision lands in your log → a follow-up AI checks whether an auto-cleared payout shipped and, if not, a WhatsApp nudge goes out after approval → a failed lookup alerts your ops channel. LaylaFlow never touches the funds — the release happens in your banking system; this workflow gates and records the decision.",
    "category": "Enterprise",
    "nodeCount": 30,
    "edgeCount": 35,
    "nodeTypes": [
      "webhook_trigger",
      "set_variable",
      "spreadsheet",
      "spreadsheet",
      "spreadsheet"
    ],
    "needs": [
      "AI provider key (3 steps)",
      "Slack connection (4 steps)",
      "Twilio (WhatsApp) connection",
      "Gmail connection (2 steps)",
      "Google Sheets connection (9 steps)",
      "Spreadsheet and range (9 steps)",
      "Sub-workflow"
    ]
  },
  {
    "id": "property-availability-router",
    "name": "Property inquiry → availability router (brochure or similar)",
    "description": "Property inquiry webhook → normalizes the inquiry → reads your Listings sheet and past inquiries → checks the listings site status → AI checks availability and triages (high = the property is sold/rented and the buyer needs alternatives, medium = available but above the stated budget, low = available with brochure and inspection slots) → the router sends each tier down its own lane: high gets a verification pass before approval → the approved alternatives go to the buyer on WhatsApp with a receipt email and a log row; medium gets the honest above-budget WhatsApp; low gets the brochure and inspection slots on WhatsApp plus an approved email with the brochure link → a follow-up AI checks whether a viewing was booked and, if not, a WhatsApp nudge goes out after approval → a failed send alerts your ops channel. Every run also records an acknowledgement note for the audit trail before routing.",
    "category": "Real Estate",
    "nodeCount": 27,
    "edgeCount": 32,
    "nodeTypes": [
      "webhook_trigger",
      "set_variable",
      "spreadsheet",
      "spreadsheet",
      "http_request"
    ],
    "needs": [
      "AI provider key (3 steps)",
      "Slack connection",
      "Twilio (WhatsApp) connection (4 steps)",
      "Gmail connection (3 steps)",
      "Google Sheets connection (5 steps)",
      "Spreadsheet and range (5 steps)",
      "Sub-workflow"
    ]
  },
  {
    "id": "court-milestone-calendar",
    "name": "Court hearing → 14/7/2-day milestone calendar",
    "description": "New hearing date webhook → normalizes the hearing → reads your court diary rules and past milestone plans → checks the court registry status → AI computes the filing-preparation milestones at hearing date minus 14, 7 and 2 days, each with a one-line goal and the counsel checklist email, and triages urgency (high = hearing within 21 days with drafting outstanding, medium = within 45 days, low = months away) → the router sends each tier down its own approval lane: high gets a verification pass first; all three approvals converge on the calendar chain → creates three calendar holds (−14, −7, −2 days), WhatsApps counsel the dates and emails the checklist → the run is logged and the war-room sub-workflow runs → a follow-up AI checks whether counsel confirmed the diary entries and, if not, a WhatsApp nudge goes out after approval → a failed milestones email alerts your legal ops channel. Spot-check the AI-computed dates on the approval card before sending. Every run also records an acknowledgement note and hands the run to a downstream sub-workflow (bind your own) before routing.",
    "category": "Legal",
    "nodeCount": 27,
    "edgeCount": 34,
    "nodeTypes": [
      "webhook_trigger",
      "set_variable",
      "spreadsheet",
      "spreadsheet",
      "http_request"
    ],
    "needs": [
      "AI provider key (3 steps)",
      "Slack connection",
      "Twilio (WhatsApp) connection (2 steps)",
      "Gmail connection",
      "Google Calendar connection (3 steps)",
      "Google Sheets connection (3 steps)",
      "Spreadsheet and range (3 steps)",
      "Sub-workflow (2 steps)"
    ]
  },
  {
    "id": "trial-activation-router",
    "name": "Trial 24h check → pro tips or founder email",
    "description": "24-hour activation check webhook (schedule it daily, or fire it per user from your app) → normalizes the trial → reads your activation playbook and the trials log → checks the app status → AI triages the trial (high = a paid plan still dark 24h after signup, medium = a free signup that has not activated, low = activated and ready for pro tips) → the router sends each tier down its own lane: high gets a verification pass before approval → the approved founder email goes to the user, the founder pings the user on WhatsApp and the outreach lands in your log; medium gets a lighter founder email with a receipt; low gets the pro-tip email → a follow-up AI checks whether the user activated after the pro tips and, if not, a WhatsApp nudge goes out after approval → a failed send alerts your ops channel. Every run also records an acknowledgement note for the audit trail before routing.",
    "category": "SaaS",
    "nodeCount": 27,
    "edgeCount": 32,
    "nodeTypes": [
      "webhook_trigger",
      "set_variable",
      "spreadsheet",
      "spreadsheet",
      "http_request"
    ],
    "needs": [
      "AI provider key (3 steps)",
      "Slack connection",
      "Twilio (WhatsApp) connection (2 steps)",
      "Gmail connection (5 steps)",
      "Google Sheets connection (5 steps)",
      "Spreadsheet and range (5 steps)",
      "Sub-workflow"
    ]
  },
  {
    "id": "faq-confidence-router",
    "name": "FAQ → KB AI confidence router",
    "description": "Inbound support message → normalizes the question → searches your knowledge base, reads past answers and checks the helpdesk status → AI answers strictly from the KB text and triages by confidence (high = under 50, medium = 50-84, low = 85 or more) → the router sends each tier down its own lane: high gets a verification pass against the KB before approval → the approved draft goes to your support Slack with the question and the ask is queued in your log; medium gets a partial-confidence draft posted to Slack with a receipt; low gets the approved auto-answer on WhatsApp to the customer with a receipt → a follow-up AI checks whether the customer came back with a follow-up and, if so, a WhatsApp nudge goes out after approval → a failed send alerts your ops channel. Every run also records an acknowledgement note and hands the run to a downstream sub-workflow (bind your own) before routing.",
    "category": "Customer Support",
    "nodeCount": 27,
    "edgeCount": 32,
    "nodeTypes": [
      "webhook_trigger",
      "set_variable",
      "rag_query",
      "spreadsheet",
      "http_request"
    ],
    "needs": [
      "AI provider key (3 steps)",
      "Slack connection (3 steps)",
      "Twilio (WhatsApp) connection (2 steps)",
      "Gmail connection (2 steps)",
      "Google Sheets connection (4 steps)",
      "Spreadsheet and range (4 steps)",
      "Sub-workflow (2 steps)"
    ]
  },
  {
    "id": "odometer-maintenance-alert",
    "name": "Odometer log → service due alert",
    "description": "Driver end-of-shift odometer webhook → normalizes the reading → reads your maintenance policy and past service log → checks the reference data → AI triages the vehicle by service risk (high/medium/low urgency) → the router sends each tier down its own lane: high gets a wear-check pass before approval, medium and low go straight to approval → the approved WhatsApp goes to the fleet manager with the plate, readings and workshop booking link, the fleet coordinator gets an email and the vehicle lands in your log → a follow-up AI checks whether the slot was booked and, if not, a WhatsApp nudge goes out after approval → a failed lookup alerts your ops channel. Every run also records an acknowledgement note for the audit trail before routing.",
    "category": "Logistics",
    "nodeCount": 27,
    "edgeCount": 31,
    "nodeTypes": [
      "webhook_trigger",
      "set_variable",
      "spreadsheet",
      "spreadsheet",
      "http_request"
    ],
    "needs": [
      "AI provider key (3 steps)",
      "Slack connection",
      "Twilio (WhatsApp) connection (4 steps)",
      "Gmail connection (3 steps)",
      "Google Sheets connection (5 steps)",
      "Spreadsheet and range (5 steps)",
      "Sub-workflow"
    ]
  },
  {
    "id": "visitor-welcome-zone-router",
    "name": "First-time visitor → welcome + leader handoff",
    "description": "QR connect-card webhook → normalizes the visitor brief → reads your Fellowship leaders roster and past visitor welcomes → checks the church hub status → AI matches the visitor's zone to the closest leader and triages the welcome by priority (high/medium/low) → the router sends each tier down its lane: high gets a verification pass before approval, medium and low go straight to approval → the approved welcome goes to the visitor on WhatsApp, the result posts to #welcome-team, the welcome team gets a receipt email and the visit lands in your log → a follow-up AI checks acknowledgement and, if missing, a WhatsApp nudge goes out after approval → a failed lookup alerts your ops channel.",
    "category": "Community",
    "nodeCount": 27,
    "edgeCount": 32,
    "nodeTypes": [
      "webhook_trigger",
      "set_variable",
      "spreadsheet",
      "spreadsheet",
      "http_request"
    ],
    "needs": [
      "AI provider key (3 steps)",
      "Slack connection (4 steps)",
      "Twilio (WhatsApp) connection (2 steps)",
      "Gmail connection (3 steps)",
      "Google Sheets connection (5 steps)",
      "Spreadsheet and range (5 steps)",
      "Sub-workflow"
    ]
  },
  {
    "id": "hotel-prearrival-upsell",
    "name": "Hotel pre-arrival → check-in link + add-ons",
    "description": "PMS pre-arrival webhook (48 hours before check-in) → normalizes the guest brief → reads your pre-arrival playbook and past guest touchpoints → checks the PMS status → AI composes the guest message — the digital registration form link plus the three add-on reply keywords (PICKUP, EARLY, BASKET) — and triages the touchpoint by priority (high/medium/low) → the router sends each tier down its lane: high (suites, VIPs, special requests) gets a verification pass before approval and a white-glove WhatsApp, medium goes straight to approval for the standard guest WhatsApp, low is a returning guest where the playbook says a front-desk note only → the result posts to #concierge, the front desk gets a receipt email and the touchpoint lands in your Guest services log → a follow-up AI checks acknowledgement and, if missing, a WhatsApp nudge goes out after approval → a failed lookup alerts your ops channel.",
    "category": "Hospitality",
    "nodeCount": 28,
    "edgeCount": 33,
    "nodeTypes": [
      "webhook_trigger",
      "set_variable",
      "spreadsheet",
      "spreadsheet",
      "http_request"
    ],
    "needs": [
      "AI provider key (3 steps)",
      "Slack connection (4 steps)",
      "Twilio (WhatsApp) connection (3 steps)",
      "Gmail connection (3 steps)",
      "Google Sheets connection (5 steps)",
      "Spreadsheet and range (5 steps)",
      "Sub-workflow"
    ]
  },
  {
    "id": "timesheet-monthly-invoice",
    "name": "Monthly timesheet → client invoice draft",
    "description": "Monthly manual run → reads your Billable hours sheet (client, date, task, hours, rate — export from Toggl/Clockify) plus your invoice rules and past invoices → checks the payment provider status → AI groups the month's rows for the client you name, builds itemized lines and totals hours × rate, and triages the run by priority (high/medium/low) → the router sends each tier down its lane: high (large totals or anomalies) gets a verification pass before approval and escalation, medium is the standard invoice send after approval, low is a month with no billable rows where the playbook says a polite zero-activity note → #finance gets the note, the invoice email goes to the client with your payment link, the send lands in your Invoices sent sheet → a follow-up AI checks acknowledgement and, if missing, a WhatsApp nudge goes out after approval → a failed lookup alerts your ops channel.",
    "category": "Finance",
    "nodeCount": 27,
    "edgeCount": 32,
    "nodeTypes": [
      "manual_trigger",
      "set_variable",
      "spreadsheet",
      "spreadsheet",
      "http_request"
    ],
    "needs": [
      "AI provider key (3 steps)",
      "Slack connection (4 steps)",
      "Twilio (WhatsApp) connection",
      "Gmail connection (4 steps)",
      "Google Sheets connection (5 steps)",
      "Spreadsheet and range (5 steps)",
      "Sub-workflow"
    ]
  },
  {
    "id": "chargeback-dispute-evidence-compiler",
    "name": "Chargeback → evidence + rebuttal compiler",
    "description": "charge.dispute.created webhook → normalizes the dispute brief → reads your dispute rebuttal policy and past disputes → fetches the signed courier proof-of-delivery from your own endpoint → AI drafts a factual rebuttal citing the delivery confirmation and your terms (never inventing facts) and triages the dispute by priority (high/medium/low) → the router sends each tier down its lane: high (fraudulent claims on large charges) gets a verification pass before approval and escalation, medium is the standard rebuttal send after approval, low is a small dispute where the policy says a factual reply only → #finance gets the note, the rebuttal email goes to your disputes desk and the evidence bundle lands in your Disputes log → a follow-up AI checks acknowledgement and, if missing, a WhatsApp nudge goes out after approval → a failed lookup alerts your ops channel.",
    "category": "E-Commerce",
    "nodeCount": 27,
    "edgeCount": 32,
    "nodeTypes": [
      "webhook_trigger",
      "set_variable",
      "spreadsheet",
      "spreadsheet",
      "http_request"
    ],
    "needs": [
      "AI provider key (3 steps)",
      "Slack connection (4 steps)",
      "Twilio (WhatsApp) connection",
      "Gmail connection (4 steps)",
      "Google Sheets connection (5 steps)",
      "Spreadsheet and range (5 steps)",
      "Sub-workflow"
    ]
  },
  {
    "id": "bundle-upsell-post-purchase",
    "name": "Order delivered → 5-day complementary upsell",
    "description": "Order-delivered webhook → normalizes the order brief → reads your cross-sell map and past upsell sends → checks the storefront status → waits 5 days → AI matches the purchased product to its complementary add-on and triages the upsell by priority (high/medium/low) → the router sends each tier down its lane: high (high-value orders) gets a verification pass before approval and a WhatsApp offer, medium is the standard email offer after approval, low is an entry product where the map says no offer — an internal note only → #growth gets the note, the send lands in your Upsell log → a follow-up AI checks acknowledgement and, if missing, a WhatsApp nudge goes out after approval → a failed lookup alerts your ops channel.",
    "category": "E-Commerce",
    "nodeCount": 28,
    "edgeCount": 34,
    "nodeTypes": [
      "webhook_trigger",
      "set_variable",
      "spreadsheet",
      "spreadsheet",
      "http_request"
    ],
    "needs": [
      "AI provider key (3 steps)",
      "Slack connection (4 steps)",
      "Twilio (WhatsApp) connection (2 steps)",
      "Gmail connection (3 steps)",
      "Google Sheets connection (5 steps)",
      "Spreadsheet and range (5 steps)",
      "Sub-workflow"
    ]
  },
  {
    "id": "outofstock-storefront-hider",
    "name": "Stock zero → hide product + pause its ads",
    "description": "Inventory-zero webhook → normalizes the stockout brief → reads your stockout policy and past stockout actions → checks the storefront status → AI grades the stockout by priority (high/medium/low) from the product, demand and backorder flag → the router sends each tier down its lane: high (no backorders on a high-demand product) gets a verification pass before approval, then your storefront API hides the product and your ads API pauses its active product ads; medium hides the product and leaves ads for the store team; low is a backorder-enabled product that stays visible — an internal note only → you confirm every write, #store-ops gets the note and the action lands in your Inventory actions log → a follow-up AI checks the relist and, if still pending, a WhatsApp nudge goes out after approval → a failed lookup alerts your ops channel.",
    "category": "E-Commerce",
    "nodeCount": 29,
    "edgeCount": 34,
    "nodeTypes": [
      "webhook_trigger",
      "set_variable",
      "spreadsheet",
      "spreadsheet",
      "http_request"
    ],
    "needs": [
      "AI provider key (3 steps)",
      "Slack connection (4 steps)",
      "Twilio (WhatsApp) connection",
      "Gmail connection (3 steps)",
      "Google Sheets connection (5 steps)",
      "Spreadsheet and range (5 steps)",
      "Sub-workflow"
    ]
  },
  {
    "id": "wholesale-b2b-price-list-sender",
    "name": "B2B application → verify + wholesale pack",
    "description": "B2B application webhook → normalizes the application brief → reads your wholesale rules and past wholesale leads → checks the price sheet host → AI verifies the application and rates the volume tier (high/medium/low) → the router sends each tier down its lane: high gets a verification pass before approval, medium and low go straight to approval → the approved wholesale pack email goes to the applicant, the result posts to #wholesale, the wholesale team gets a receipt email and the lead lands in your log → a follow-up AI checks acknowledgement and, if missing, a WhatsApp nudge goes out after approval → a failed lookup alerts your ops channel.",
    "category": "Sales",
    "nodeCount": 27,
    "edgeCount": 32,
    "nodeTypes": [
      "webhook_trigger",
      "set_variable",
      "spreadsheet",
      "spreadsheet",
      "http_request"
    ],
    "needs": [
      "AI provider key (3 steps)",
      "Slack connection (4 steps)",
      "Twilio (WhatsApp) connection",
      "Gmail connection (4 steps)",
      "Google Sheets connection (5 steps)",
      "Spreadsheet and range (5 steps)",
      "Sub-workflow"
    ]
  },
  {
    "id": "branded-receipt-whatsapp-email",
    "name": "Payment success → branded receipt on WhatsApp + email",
    "description": "Payment-success webhook → normalizes the payment brief → reads your receipt policy and past receipts → checks the payment provider status → AI mints the sequential receipt number (RCP-YYYY-XXXX), writes the amount in words and figures and triages the receipt by priority (high/medium/low) → the router sends each tier down its lane: high (large payments) gets a verification pass before approval, medium is the standard branded receipt after approval, low is a small payment where the policy says a short receipt → the receipt goes to the customer on WhatsApp and email, #finance gets the note and a copy is archived in your Receipts sheet → a follow-up AI checks acknowledgement and, if missing, a WhatsApp nudge goes out after approval → a failed lookup alerts your ops channel.",
    "category": "Finance",
    "nodeCount": 28,
    "edgeCount": 33,
    "nodeTypes": [
      "webhook_trigger",
      "set_variable",
      "spreadsheet",
      "spreadsheet",
      "http_request"
    ],
    "needs": [
      "AI provider key (3 steps)",
      "Slack connection (4 steps)",
      "Twilio (WhatsApp) connection (3 steps)",
      "Gmail connection (3 steps)",
      "Google Sheets connection (5 steps)",
      "Spreadsheet and range (5 steps)",
      "Sub-workflow"
    ]
  },
  {
    "id": "daily-fx-rate-card",
    "name": "Weekday 8am → FX rate card + pricing update",
    "description": "Manual weekday 8:00 run (schedule it daily) → normalizes the rates brief → reads your FX policy and past rate cards → fetches live rates from your FX provider endpoint → AI formats the morning rate card for your currency pairs with your buy/sell spreads and triages the card by priority (high/medium/low) → the router sends each tier down its lane: high (a big swing against your policy band) gets a verification pass before approval and escalation, medium is the standard morning card after approval, low is a quiet day where the playbook says a short card → the card posts to #finance, the rates land in your FX rates sheet → a follow-up AI checks acknowledgement and, if missing, a WhatsApp nudge goes out after approval → a failed lookup alerts your ops channel.",
    "category": "Finance",
    "nodeCount": 27,
    "edgeCount": 32,
    "nodeTypes": [
      "manual_trigger",
      "set_variable",
      "spreadsheet",
      "spreadsheet",
      "http_request"
    ],
    "needs": [
      "AI provider key (3 steps)",
      "Slack connection (5 steps)",
      "Twilio (WhatsApp) connection",
      "Gmail connection (3 steps)",
      "Google Sheets connection (5 steps)",
      "Spreadsheet and range (5 steps)",
      "Sub-workflow"
    ]
  },
  {
    "id": "onboarding-milestone-adoption-router",
    "name": "Onboarding milestones → congrats or 48h rescue",
    "description": "Product-event webhook per onboarding step → normalizes the milestone brief → reads your onboarding playbook and past adoption sends → checks the app status → AI reads the milestone state and triages the user by priority (high/medium/low) → the router sends each tier down its lane: high (stuck 48h+ on an early step) gets a verification pass before approval and the walkthrough rescue email; medium (all milestones completed) is the congratulatory email with the bonus-credits unlock after approval; low (progressing normally) is a quiet internal note — nothing is sent to the user → the approved send goes out, #customer-success gets the note and the milestone lands in your Adoption log → a follow-up AI checks acknowledgement and, if missing, a WhatsApp nudge goes out after approval → a failed lookup alerts your ops channel.",
    "category": "SaaS",
    "nodeCount": 27,
    "edgeCount": 32,
    "nodeTypes": [
      "webhook_trigger",
      "set_variable",
      "spreadsheet",
      "spreadsheet",
      "http_request"
    ],
    "needs": [
      "AI provider key (3 steps)",
      "Slack connection (4 steps)",
      "Twilio (WhatsApp) connection",
      "Gmail connection (4 steps)",
      "Google Sheets connection (5 steps)",
      "Spreadsheet and range (5 steps)",
      "Sub-workflow"
    ]
  },
  {
    "id": "interviewer-feedback-scorecard-collector",
    "name": "Interview ended → 30-min scorecard prompt",
    "description": "Interview-ended webhook → normalizes the interview brief → reads your hiring scorecard policy and past scorecard collections → checks the ATS status → waits 30 minutes → AI writes the scorecard prompt for the interviewer while impressions are fresh and triages the collection by priority (high/medium/low) → the router sends each tier down its lane: high (final-round or panel interviews) gets a verification pass before approval and escalation, medium is the standard scorecard prompt after approval, low is a phone screen where the policy says a light prompt → the prompt posts to the interviewer's channel, #hiring gets the note and the collection lands in your ATS feedback sheet → a follow-up AI checks acknowledgement and, if missing, a WhatsApp nudge goes out after approval → a failed lookup alerts your ops channel.",
    "category": "HR",
    "nodeCount": 28,
    "edgeCount": 34,
    "nodeTypes": [
      "webhook_trigger",
      "set_variable",
      "spreadsheet",
      "spreadsheet",
      "http_request"
    ],
    "needs": [
      "AI provider key (3 steps)",
      "Slack connection (5 steps)",
      "Twilio (WhatsApp) connection",
      "Gmail connection (3 steps)",
      "Google Sheets connection (5 steps)",
      "Spreadsheet and range (5 steps)",
      "Sub-workflow"
    ]
  },
  {
    "id": "lease-expiry-renewal-router",
    "name": "Lease expiry 60-day → renewal notice",
    "description": "Lease-check webhook (fire it daily for leases 60 days from expiry) → normalizes the lease brief → reads your renewal playbook and past lease outreach → checks the listings portal status → AI drafts the formal renewal notice with the updated rent terms and triages the renewal by priority (high/medium/low) → the router sends each tier down its lane: high (rent increase inside the 60-day window) gets a negotiation-ready verification pass before approval and escalation, medium is the standard renewal notice after approval, low is a holdover or month-to-month lease where the playbook says a light check-in → the notice goes to the tenant on WhatsApp and email, the result posts to your team channel and the outreach lands in your Lease renewals sheet → a follow-up AI checks acknowledgement and, if missing, a WhatsApp nudge goes out after approval → a failed lookup alerts your ops channel.",
    "category": "Real Estate",
    "nodeCount": 27,
    "edgeCount": 32,
    "nodeTypes": [
      "webhook_trigger",
      "set_variable",
      "spreadsheet",
      "spreadsheet",
      "http_request"
    ],
    "needs": [
      "AI provider key (3 steps)",
      "Slack connection (4 steps)",
      "Twilio (WhatsApp) connection (2 steps)",
      "Gmail connection (3 steps)",
      "Google Sheets connection (5 steps)",
      "Spreadsheet and range (5 steps)",
      "Sub-workflow"
    ]
  },
  {
    "id": "patient-intake-ehr-sync",
    "name": "Patient intake → SOAP summary → EHR row",
    "description": "Intake webhook → normalizes the submission → reads your clinic protocol and past intakes → checks the reference data → AI triages the patient by review priority (high/medium/low priority) → the router sends each tier down its own lane: high gets a safety-check pass before approval, medium and low go straight to approval → the approved row is written to the EHR intake sheet, the clinic gets a receipt email and the intake lands in your audit log → a follow-up AI checks whether records confirmed the sync and, if not, a WhatsApp nudge goes out after approval → a failed lookup alerts your ops channel. Every run also records an acknowledgement note for the audit trail before routing.",
    "category": "Healthcare",
    "nodeCount": 27,
    "edgeCount": 31,
    "nodeTypes": [
      "webhook_trigger",
      "set_variable",
      "spreadsheet",
      "spreadsheet",
      "http_request"
    ],
    "needs": [
      "AI provider key (3 steps)",
      "Slack connection",
      "Twilio (WhatsApp) connection",
      "Gmail connection (3 steps)",
      "Google Sheets connection (8 steps)",
      "Spreadsheet and range (8 steps)",
      "Sub-workflow"
    ]
  },
  {
    "id": "prescription-refill-pharmacy-router",
    "name": "Refill request → pharmacy or checkup router",
    "description": "Clinic refill-request webhook → normalizes the refill brief → reads your refill policy and past fulfilments → checks the pharmacy partner status → AI grades the refill by priority (high/medium/low) → the router sends each tier down its lane: high (refills valid and the last dose is near) gets a verification pass before approval and the order goes to the partner pharmacy on WhatsApp; medium is a valid refill on the standard window — the order goes to the pharmacy after approval and the patient gets the confirmation; low is zero refills left or an overdue checkup — the patient gets the telehealth renewal booking link after approval → the patient confirmation goes out, #clinic gets the note and the fulfilment lands in your Refill log → a follow-up AI checks acknowledgement and, if missing, a WhatsApp nudge goes out after approval → a failed lookup alerts your ops channel.",
    "category": "Healthcare",
    "nodeCount": 28,
    "edgeCount": 33,
    "nodeTypes": [
      "webhook_trigger",
      "set_variable",
      "spreadsheet",
      "spreadsheet",
      "http_request"
    ],
    "needs": [
      "AI provider key (3 steps)",
      "Slack connection (4 steps)",
      "Twilio (WhatsApp) connection (3 steps)",
      "Gmail connection (3 steps)",
      "Google Sheets connection (5 steps)",
      "Spreadsheet and range (5 steps)",
      "Sub-workflow"
    ]
  },
  {
    "id": "customs-clearance-doc-checklist",
    "name": "Shipment logged → clearance doc checklist",
    "description": "New-shipment webhook (re-fire it daily until complete) → normalizes the shipment brief → reads your clearance checklist policy and past chases → checks the port status → AI checks the uploaded documents against the mandatory clearance set (Bill of Lading, Commercial Invoice, Packing List, Form M/PAAR) and triages the shipment by priority (high/medium/low) → the router sends each tier down its lane: high (critical docs missing close to vessel ETA) gets a verification pass before approval and escalation; medium is a partial set on the standard window — the forwarder gets the WhatsApp checklist and the supplier gets the email after approval; low is a complete set — the clearance confirmation to the forwarder after approval → #logistics gets the note and the chase lands in your Clearance log — before vessel arrival, preventing demurrage → a follow-up AI checks acknowledgement and, if missing, a WhatsApp nudge goes out after approval → a failed lookup alerts your ops channel.",
    "category": "Supply Chain",
    "nodeCount": 28,
    "edgeCount": 33,
    "nodeTypes": [
      "webhook_trigger",
      "set_variable",
      "spreadsheet",
      "spreadsheet",
      "http_request"
    ],
    "needs": [
      "AI provider key (3 steps)",
      "Slack connection (4 steps)",
      "Twilio (WhatsApp) connection (3 steps)",
      "Gmail connection (3 steps)",
      "Google Sheets connection (5 steps)",
      "Spreadsheet and range (5 steps)",
      "Sub-workflow"
    ]
  },
  {
    "id": "event-registration-confirmation",
    "name": "Registration in → confirmation out + attendee row",
    "description": "Event registration webhook → normalizes the registration brief → reads your event playbook and past confirmations → checks the ticketing status → AI writes a personalised confirmation (what, where, when, their ticket type) and triages the registration by priority (high/medium/low) → the router sends each tier down its lane: high (VIP, speakers or paid group bookings) gets a verification pass before approval and a white-glove WhatsApp plus email; medium is the standard confirmation on WhatsApp and email after approval; low is a waitlist or free-ticket registration where the playbook says the light confirmation → the send goes out, #events gets the note and the attendee row is filed in your attendees sheet, so nobody waits days for a confirmation → a follow-up AI checks acknowledgement and, if missing, a WhatsApp nudge goes out after approval → a failed lookup alerts your ops channel.",
    "category": "Events",
    "nodeCount": 28,
    "edgeCount": 33,
    "nodeTypes": [
      "webhook_trigger",
      "set_variable",
      "spreadsheet",
      "spreadsheet",
      "http_request"
    ],
    "needs": [
      "AI provider key (3 steps)",
      "Slack connection (4 steps)",
      "Twilio (WhatsApp) connection (3 steps)",
      "Gmail connection (3 steps)",
      "Google Sheets connection (5 steps)",
      "Spreadsheet and range (5 steps)",
      "Sub-workflow"
    ]
  },
  {
    "id": "event-checkin-qr-router",
    "name": "QR scan → welcome or duplicate alert",
    "description": "Check-in scan webhook → normalizes the scan brief → reads your door policy and past check-ins → checks the badge system status → AI reads the scan against the door policy and triages it (high/medium/low) → the router sends each tier down its lane: high (a duplicate scan — badge sharing caught at the door) gets a verification pass before approval and the organiser gets the alert WhatsApp with the ticket code; medium is a VIP first scan — the attendee gets the WhatsApp welcome with their badge/seat line after approval; low is a standard first scan — the light welcome after approval → the check-in is filed, #events gets the note and the scan lands in your Check-ins sheet → a follow-up AI checks the door log and, if unresolved, a WhatsApp nudge goes out after approval → a failed lookup alerts your ops channel.",
    "category": "Events",
    "nodeCount": 28,
    "edgeCount": 33,
    "nodeTypes": [
      "webhook_trigger",
      "set_variable",
      "spreadsheet",
      "spreadsheet",
      "http_request"
    ],
    "needs": [
      "AI provider key (3 steps)",
      "Slack connection (4 steps)",
      "Twilio (WhatsApp) connection (3 steps)",
      "Gmail connection (3 steps)",
      "Google Sheets connection (5 steps)",
      "Spreadsheet and range (5 steps)",
      "Sub-workflow"
    ]
  },
  {
    "id": "post-event-feedback-nps",
    "name": "Event feedback → thank-you or recovery router",
    "description": "Post-event feedback webhook → normalizes the feedback brief → reads your feedback playbook and past feedback replies → checks the survey status → AI grades the free-text feedback into a bucket and triages it (high/medium/low) → the router sends each tier down its lane: high (a detractor) gets a verification pass before approval and the recovery WhatsApp plus the organiser Slack alert; medium is a passive response — the thank-you email with the feedback noted after approval; low is a promoter — the thank-you plus the testimonial ask after approval → the reply goes out, #events gets the note and the row lands in your Event feedback sheet with the testimonial flag → a follow-up AI checks acknowledgement and, if missing, a WhatsApp nudge goes out after approval → a failed lookup alerts your ops channel.",
    "category": "Events",
    "nodeCount": 27,
    "edgeCount": 32,
    "nodeTypes": [
      "webhook_trigger",
      "set_variable",
      "spreadsheet",
      "spreadsheet",
      "http_request"
    ],
    "needs": [
      "AI provider key (3 steps)",
      "Slack connection (4 steps)",
      "Twilio (WhatsApp) connection (2 steps)",
      "Gmail connection (3 steps)",
      "Google Sheets connection (5 steps)",
      "Spreadsheet and range (5 steps)",
      "Sub-workflow"
    ]
  },
  {
    "id": "meeting-notes-action-items",
    "name": "Meeting notes → decisions + action items digest",
    "description": "Meeting-notes webhook → normalizes the notes → reads your meeting minute rules and past meeting decisions → checks the docs reference → AI extracts the decisions and action items and triages the meeting by impact priority (high/medium/low) → the router sends each tier down its own lane: high gets a verification pass before approval, medium and low go straight to approval → the approved digest posts to the team channel, the chief of staff gets a receipt email and the decisions land in your log → a follow-up AI checks whether the owners acknowledged and, if not, a WhatsApp nudge goes out after approval → a failed lookup alerts your ops channel. Every run also records an acknowledgement note for the audit trail before routing.",
    "category": "Productivity",
    "nodeCount": 27,
    "edgeCount": 31,
    "nodeTypes": [
      "webhook_trigger",
      "set_variable",
      "spreadsheet",
      "spreadsheet",
      "http_request"
    ],
    "needs": [
      "AI provider key (3 steps)",
      "Slack connection (4 steps)",
      "Twilio (WhatsApp) connection",
      "Gmail connection (3 steps)",
      "Google Sheets connection (5 steps)",
      "Spreadsheet and range (5 steps)",
      "Sub-workflow"
    ]
  },
  {
    "id": "ai-rfp-requirement-extractor",
    "name": "RFP in → go / no-go triage",
    "description": "RFP webhook → normalizes the RFP brief → reads your qualification rules and past RFP decisions → checks the CRM status → AI pulls out the requirements, scores the fit against your strengths and triages the pursuit (high/medium/low) → the router sends each tier down its lane: high (a clear go with strong fit) gets a verification pass before approval and escalation; medium is a partial fit where the playbook says clarify first — the clarification request after approval; low is a no-go — the pass decision goes to #sales and the RFP is archived → the brief posts to #sales, the pursuit is filed in your RFP log → a follow-up AI checks acknowledgement and, if missing, a WhatsApp nudge goes out after approval → a failed lookup alerts your ops channel.",
    "category": "Sales",
    "nodeCount": 27,
    "edgeCount": 32,
    "nodeTypes": [
      "webhook_trigger",
      "set_variable",
      "spreadsheet",
      "spreadsheet",
      "http_request"
    ],
    "needs": [
      "AI provider key (3 steps)",
      "Slack connection (4 steps)",
      "Twilio (WhatsApp) connection",
      "Gmail connection (4 steps)",
      "Google Sheets connection (5 steps)",
      "Spreadsheet and range (5 steps)",
      "Sub-workflow"
    ]
  },
  {
    "id": "sales-call-notes-crm-sync",
    "name": "Call transcript → CRM row + follow-up draft",
    "description": "Call-logged webhook → normalizes the call brief → reads your sales playbook and past call notes → checks the CRM status → AI extracts the outcome (won / advanced / stalled / lost), the objections raised, the agreed next step and drafts the follow-up email, and triages the deal (high/medium/low) → the router sends each tier down its lane: high (a won or at-risk deal) gets a verification pass before approval and escalation; medium is an advanced deal — the standard follow-up email after approval; low is a stalled or lost deal — the nurture note after approval → the follow-up goes to the contact, #sales gets the pipeline note and the call is filed in your CRM sheet → a follow-up AI checks acknowledgement and, if missing, a WhatsApp nudge goes out after approval → a failed lookup alerts your ops channel.",
    "category": "Sales",
    "nodeCount": 27,
    "edgeCount": 32,
    "nodeTypes": [
      "webhook_trigger",
      "set_variable",
      "spreadsheet",
      "spreadsheet",
      "http_request"
    ],
    "needs": [
      "AI provider key (3 steps)",
      "Slack connection (4 steps)",
      "Twilio (WhatsApp) connection",
      "Gmail connection (4 steps)",
      "Google Sheets connection (5 steps)",
      "Spreadsheet and range (5 steps)",
      "Sub-workflow"
    ]
  },
  {
    "id": "contract-expiry-vendor-router",
    "name": "Vendor contract check → renewal router",
    "description": "Contract-check webhook (fire it daily per contract, it carries days_left) → normalizes the contract brief → reads your contract policy and past vendor decisions → checks the vendor portal status → AI grades the contract by priority (high/medium/low) → the router sends each tier down its lane: high (inside 60 days or a high-value contract) gets a negotiation-ready verification pass before approval and escalation; medium is inside 90 days — the standard renewal notice after approval; low is outside the window — the row is filed as no action yet, nothing bothers anyone → the vendor gets the email, the owner gets the note in your team channel and the decision is filed in your Contract log → a follow-up AI checks acknowledgement and, if missing, a WhatsApp nudge goes out after approval → a failed lookup alerts your ops channel.",
    "category": "Legal",
    "nodeCount": 27,
    "edgeCount": 32,
    "nodeTypes": [
      "webhook_trigger",
      "set_variable",
      "spreadsheet",
      "spreadsheet",
      "http_request"
    ],
    "needs": [
      "AI provider key (3 steps)",
      "Slack connection (4 steps)",
      "Twilio (WhatsApp) connection",
      "Gmail connection (4 steps)",
      "Google Sheets connection (5 steps)",
      "Spreadsheet and range (5 steps)",
      "Sub-workflow"
    ]
  },
  {
    "id": "nda-signature-dispatch",
    "name": "New vendor → NDA sign request",
    "description": "New-vendor webhook → normalizes the vendor brief → reads your NDA policy and past dispatches → checks the e-sign provider status → AI writes the NDA sign request with what data the vendor will touch and why the NDA matters, and triages the dispatch (high/medium/low) → the router sends each tier down its lane: high (the vendor touches personal or sensitive data) gets a verification pass before approval and escalation; medium is the standard NDA request after approval; low is a low-risk data scope where the policy says the light request → the vendor gets the sign-request email with your e-sign link and a WhatsApp heads-up, the dispatch is tracked in your NDA sheet → a follow-up AI checks the signature status and, if missing, a WhatsApp nudge goes out after approval → a failed lookup alerts your ops channel.",
    "category": "Legal",
    "nodeCount": 28,
    "edgeCount": 33,
    "nodeTypes": [
      "webhook_trigger",
      "set_variable",
      "spreadsheet",
      "spreadsheet",
      "http_request"
    ],
    "needs": [
      "AI provider key (3 steps)",
      "Slack connection (4 steps)",
      "Twilio (WhatsApp) connection",
      "Gmail connection (5 steps)",
      "Google Sheets connection (5 steps)",
      "Spreadsheet and range (5 steps)",
      "Sub-workflow"
    ]
  },
  {
    "id": "invoice-paid-billing-doc",
    "name": "Payment in → itemised invoice doc",
    "description": "Payment-received webhook → normalizes the payment brief → reads your billing policy and past issued invoices → checks the payment provider status → AI writes the itemised invoice summary from what was actually bought (it never invents line items or amounts) and triages the invoice by priority (high/medium/low) → the router sends each tier down its lane: high (large payments) gets a verification pass before approval and escalation; medium is the standard invoice doc after approval; low is a small payment where the policy says the short doc → the customer gets the invoice on email and WhatsApp, #finance gets the note and the issued row is filed in your revenue sheet → a follow-up AI checks acknowledgement and, if missing, a WhatsApp nudge goes out after approval → a failed lookup alerts your ops channel.",
    "category": "Finance",
    "nodeCount": 28,
    "edgeCount": 33,
    "nodeTypes": [
      "webhook_trigger",
      "set_variable",
      "spreadsheet",
      "spreadsheet",
      "http_request"
    ],
    "needs": [
      "AI provider key (3 steps)",
      "Slack connection (4 steps)",
      "Twilio (WhatsApp) connection",
      "Gmail connection (5 steps)",
      "Google Sheets connection (5 steps)",
      "Spreadsheet and range (5 steps)",
      "Sub-workflow"
    ]
  },
  {
    "id": "bank-statement-recon-matcher",
    "name": "Statement line → open-invoice matcher",
    "description": "Bank statement webhook → normalizes the payment line → reads your open-invoices sheet and past reconciliation rows → checks the bank feed status → AI matches the payment to the right invoice (amount, payer and reference together) and triages the line (high/medium/low) → the router sends each tier down its lane: high (a large matched payment) gets a verification pass before approval and escalation; medium is a standard match — the reconciled row is filed and your accountant is emailed after approval; low is an unmatched line — the exception is filed and #finance gets the alert, so nothing sits unapplied → a follow-up AI checks acknowledgement and, if missing, a WhatsApp nudge goes out after approval → a failed lookup alerts your ops channel.",
    "category": "Finance",
    "nodeCount": 27,
    "edgeCount": 32,
    "nodeTypes": [
      "webhook_trigger",
      "set_variable",
      "spreadsheet",
      "spreadsheet",
      "http_request"
    ],
    "needs": [
      "AI provider key (3 steps)",
      "Slack connection (4 steps)",
      "Twilio (WhatsApp) connection",
      "Gmail connection (4 steps)",
      "Google Sheets connection (5 steps)",
      "Spreadsheet and range (5 steps)",
      "Sub-workflow"
    ]
  },
  {
    "id": "payroll-cutoff-approval",
    "name": "Payroll cutoff → variance check + approval",
    "description": "Payroll-cutoff webhook → normalizes the run brief → reads your timesheet-totals sheet plus your payroll policy and past payroll runs → checks the payroll provider status → AI sums the totals, flags anomalies (missing hours, overtime spikes, ghost rows) and states whether the run is ready, triaging the run (high/medium/low) → the router sends each tier down its lane: high (anomalies found) gets a verification pass before approval and escalation; medium is a clean run — the payroll summary email after approval; low is a run with minor notes — the standard approval with the notes attached → #finance gets the note, the run is filed in your Payroll runs sheet — payroll never moves on a bad sheet again → a follow-up AI checks acknowledgement and, if missing, a WhatsApp nudge goes out after approval → a failed lookup alerts your ops channel.",
    "category": "HR",
    "nodeCount": 28,
    "edgeCount": 34,
    "nodeTypes": [
      "webhook_trigger",
      "set_variable",
      "spreadsheet",
      "spreadsheet",
      "spreadsheet"
    ],
    "needs": [
      "AI provider key (3 steps)",
      "Slack connection (4 steps)",
      "Twilio (WhatsApp) connection",
      "Gmail connection (4 steps)",
      "Google Sheets connection (6 steps)",
      "Spreadsheet and range (6 steps)",
      "Sub-workflow"
    ]
  },
  {
    "id": "insurance-claim-intake-router",
    "name": "Claim submitted → FNOL check + adjuster router",
    "description": "Claim-submission webhook → normalizes the claim brief → reads your intake checklist policy and past claims → checks the claims portal status → AI checks the first notice of loss against the mandatory intake set (policy, incident date, description, supporting docs), grades severity and writes the customer acknowledgement, triaging the claim (high/medium/low) → the router sends each tier down its lane: high (a complete FNOL with high severity) gets a verification pass before approval and escalation; medium is a complete claim on the standard path — the customer gets the ack on WhatsApp and the adjuster is emailed after approval; low is an incomplete claim — the customer gets exactly what is missing on WhatsApp and the claim is filed open → the claim is filed in your Claims log either way → a follow-up AI checks acknowledgement and, if missing, a WhatsApp nudge goes out after approval → a failed lookup alerts your ops channel.",
    "category": "Insurance",
    "nodeCount": 29,
    "edgeCount": 34,
    "nodeTypes": [
      "webhook_trigger",
      "set_variable",
      "spreadsheet",
      "spreadsheet",
      "http_request"
    ],
    "needs": [
      "AI provider key (3 steps)",
      "Slack connection (4 steps)",
      "Twilio (WhatsApp) connection (4 steps)",
      "Gmail connection (3 steps)",
      "Google Sheets connection (5 steps)",
      "Spreadsheet and range (5 steps)",
      "Sub-workflow"
    ]
  },
  {
    "id": "policy-renewal-retention-router",
    "name": "Policy renewal due → standard or retention router",
    "description": "Policy-renewal webhook → normalizes the renewal brief → reads your renewal rules and past renewal touches → checks the policy system status → AI writes the renewal reminder with the premium and what happens if it lapses, and triages the renewal (high/medium/low) → the router sends each tier down its lane: high (a multi-claim policy) gets a verification pass before approval and the retention offer — the account manager gets the save-call task after approval; medium is a low-risk policy — the standard reminder on email and WhatsApp after approval; low is a light-touch renewal where the rules say email only → the renewal is filed in your Renewals sheet either way → a follow-up AI checks acknowledgement and, if missing, a WhatsApp nudge goes out after approval → a failed lookup alerts your ops channel.",
    "category": "Insurance",
    "nodeCount": 28,
    "edgeCount": 33,
    "nodeTypes": [
      "webhook_trigger",
      "set_variable",
      "spreadsheet",
      "spreadsheet",
      "http_request"
    ],
    "needs": [
      "AI provider key (3 steps)",
      "Slack connection (4 steps)",
      "Twilio (WhatsApp) connection (3 steps)",
      "Gmail connection (3 steps)",
      "Google Sheets connection (5 steps)",
      "Spreadsheet and range (5 steps)",
      "Sub-workflow"
    ]
  },
  {
    "id": "loan-application-triage-router",
    "name": "Loan application → approve / review / decline router",
    "description": "Loan-application webhook → normalizes the application brief → reads your lending playbook and past decisions → checks the credit-bureau status → AI assesses the submitted data into a credit band (approve / review / decline) with the arithmetic spelled out → the router sends each band down its lane: approve gets a verification pass before approval, then the applicant gets the good news on WhatsApp and the offer email, #loans-branch gets the note and the decision is filed; review hands the file to the underwriters on Slack, the branch gets the email copy and the decision is filed; decline approves the respectful decline notice and files it → a follow-up AI checks whether the decision was acknowledged and, if not, a WhatsApp nudge goes out to the branch after approval → a failed lookup alerts your ops channel.",
    "category": "Finance",
    "nodeCount": 27,
    "edgeCount": 32,
    "nodeTypes": [
      "webhook_trigger",
      "set_variable",
      "spreadsheet",
      "spreadsheet",
      "http_request"
    ],
    "needs": [
      "AI provider key (3 steps)",
      "Slack connection (4 steps)",
      "Twilio (WhatsApp) connection (2 steps)",
      "Gmail connection (3 steps)",
      "Google Sheets connection (5 steps)",
      "Spreadsheet and range (5 steps)",
      "Sub-workflow"
    ]
  },
  {
    "id": "kyc-doc-checklist-gate",
    "name": "KYC submitted → doc checklist gate",
    "description": "KYC-submission webhook → normalizes the submission brief → reads your KYC checklist policy and past register entries → checks the verification-provider status → AI checks the documents against the required set (government ID, proof of address dated within 3 months, selfie/liveness, bank verification) and triages the case (high/medium/low) → the router sends each tier down its lane: high (all four documents present and consistent) gets a verification pass before approval, then the applicant is told on WhatsApp, the activation email goes out and the register closes; medium is one fixable gap — the applicant gets exactly what is missing on WhatsApp and the register holds the case open; low is multiple gaps or inconsistent details — the case holds for compliance review, no applicant send → a follow-up AI checks whether the case moved and, if not, a WhatsApp nudge goes out after approval → a failed lookup alerts your ops channel.",
    "category": "Finance",
    "nodeCount": 28,
    "edgeCount": 33,
    "nodeTypes": [
      "webhook_trigger",
      "set_variable",
      "spreadsheet",
      "spreadsheet",
      "http_request"
    ],
    "needs": [
      "AI provider key (3 steps)",
      "Slack connection (4 steps)",
      "Twilio (WhatsApp) connection (3 steps)",
      "Gmail connection (3 steps)",
      "Google Sheets connection (5 steps)",
      "Spreadsheet and range (5 steps)",
      "Sub-workflow"
    ]
  },
  {
    "id": "machine-downtime-maintenance-ticket",
    "name": "Machine alert → maintenance ticket + escalation",
    "description": "Machine-sensor webhook → normalizes the alert brief → reads your maintenance playbook and past tickets → checks the line-controller status → AI grades the downtime severity from the alert and the minutes already lost and writes the ticket with the first checks → the router sends each grade down its lane: critical gets a verification pass before approval, then the technician is paged on WhatsApp, #maintenance gets the note, the plant manager is emailed and the ticket is filed with the escalation opened; major pages the technician, files the ticket and emails the shift copy within the shift; minor files the ticket and emails the shift note — no page → a follow-up AI checks whether the ticket was picked up and, if not, a WhatsApp nudge goes out after approval → a failed lookup alerts your ops channel.",
    "category": "Manufacturing",
    "nodeCount": 28,
    "edgeCount": 33,
    "nodeTypes": [
      "webhook_trigger",
      "set_variable",
      "spreadsheet",
      "spreadsheet",
      "http_request"
    ],
    "needs": [
      "AI provider key (3 steps)",
      "Slack connection (4 steps)",
      "Twilio (WhatsApp) connection (3 steps)",
      "Gmail connection (3 steps)",
      "Google Sheets connection (5 steps)",
      "Spreadsheet and range (5 steps)",
      "Sub-workflow"
    ]
  },
  {
    "id": "production-shift-handover-digest",
    "name": "Shift end → handover digest to the next lead",
    "description": "Shift-end webhook → normalizes the shift brief → reads the shift production log and past handovers → checks the line-controller status → AI writes the handover — output vs target, scrap and quality notes, machine status and what the next shift must pick up — and triages the shift (high/medium/low) → the router sends each tier down its lane: high (an incident, a missed target or a safety near-miss in the log) gets a verification pass before approval, then the incoming lead gets the urgent handover on WhatsApp, #plant-ops gets the note, the plant manager is emailed and the handover is filed with the escalation opened; medium is a normal shift with carry-over — the standard handover lands on WhatsApp and in the log; low is a clean shift — a light note to the manager and the log → a follow-up AI checks whether the incoming lead acknowledged and, if not, a WhatsApp nudge goes out after approval → a failed lookup alerts your ops channel.",
    "category": "Manufacturing",
    "nodeCount": 28,
    "edgeCount": 33,
    "nodeTypes": [
      "webhook_trigger",
      "set_variable",
      "spreadsheet",
      "spreadsheet",
      "http_request"
    ],
    "needs": [
      "AI provider key (3 steps)",
      "Slack connection (4 steps)",
      "Twilio (WhatsApp) connection (3 steps)",
      "Gmail connection (3 steps)",
      "Google Sheets connection (5 steps)",
      "Spreadsheet and range (5 steps)",
      "Sub-workflow"
    ]
  },
  {
    "id": "qc-defect-router",
    "name": "QC inspection → quarantine or rework router",
    "description": "QC-inspection webhook → normalizes the inspection brief → reads your quality playbook and past QC log rows → checks the inspection-system status → AI classifies the defect and grades its severity, then sets the disposition → the router sends each grade down its lane: critical (a safety issue, an unusable batch or more than 10% affected) gets a verification pass before approval, then QA gets the quarantine WhatsApp, #quality gets the note, the supplier gets the quality-claim email, the batch row is filed and the escalation opens; major schedules the rework — QA gets the WhatsApp, the ops copy is emailed and the task is filed; minor is log-and-monitor — the ops note is emailed and the row filed → a follow-up AI checks whether the disposition was picked up and, if not, a WhatsApp nudge goes out after approval → a failed lookup alerts your ops channel.",
    "category": "Manufacturing",
    "nodeCount": 28,
    "edgeCount": 33,
    "nodeTypes": [
      "webhook_trigger",
      "set_variable",
      "spreadsheet",
      "spreadsheet",
      "http_request"
    ],
    "needs": [
      "AI provider key (3 steps)",
      "Slack connection (4 steps)",
      "Twilio (WhatsApp) connection (3 steps)",
      "Gmail connection (3 steps)",
      "Google Sheets connection (5 steps)",
      "Spreadsheet and range (5 steps)",
      "Sub-workflow"
    ]
  },
  {
    "id": "student-progress-nudge-router",
    "name": "Stalled learner → tutor nudge router",
    "description": "LMS progress webhook → normalizes the progress brief → reads your tutoring playbook and past nudges → checks the LMS status → AI grades how at-risk the learner is and writes the personal nudge (which lesson they stopped at, one concrete reason to finish) → the router sends each tier down its lane: high (14+ days idle or the course ends soon) gets a verification pass before approval, then the learner gets the personal nudge on WhatsApp and email and the nudge is filed with the escalation opened; medium is 7-13 days idle — the standard nudge goes out on WhatsApp and email and the row is filed; low is a learner on track — the row is filed quietly and the tutor gets an FYI, nothing is sent to the learner → a follow-up AI checks whether progress resumed and, if not, a WhatsApp nudge goes out to the tutor after approval → a failed lookup alerts your ops channel.",
    "category": "Education",
    "nodeCount": 28,
    "edgeCount": 33,
    "nodeTypes": [
      "webhook_trigger",
      "set_variable",
      "spreadsheet",
      "spreadsheet",
      "http_request"
    ],
    "needs": [
      "AI provider key (3 steps)",
      "Slack connection (4 steps)",
      "Twilio (WhatsApp) connection (3 steps)",
      "Gmail connection (3 steps)",
      "Google Sheets connection (5 steps)",
      "Spreadsheet and range (5 steps)",
      "Sub-workflow"
    ]
  },
  {
    "id": "quiz-grade-result-router",
    "name": "Quiz submission → graded pass / remedial router",
    "description": "Quiz-submission webhook → normalizes the submission brief → reads your grading playbook and past results → checks the LMS status → AI grades the short answers against the MCQ score your LMS already produced, rules pass or fail and triages the outcome (high/medium/low) → the router sends each tier down its lane: high (below the 70% pass mark) gets a verification pass before approval, then the student gets the remedial plan on WhatsApp, the re-take email lands and the result is filed with the re-take flag and the escalation opened; medium is a pass with short-answer notes — the student gets the standard result on WhatsApp and email and the row is filed; low is a strong pass — the celebration email goes out and the row is filed → a follow-up AI checks whether the re-take happened and, if not, a WhatsApp nudge goes out to the tutor after approval → a failed lookup alerts your ops channel.",
    "category": "Education",
    "nodeCount": 28,
    "edgeCount": 33,
    "nodeTypes": [
      "webhook_trigger",
      "set_variable",
      "spreadsheet",
      "spreadsheet",
      "http_request"
    ],
    "needs": [
      "AI provider key (3 steps)",
      "Slack connection (4 steps)",
      "Twilio (WhatsApp) connection (3 steps)",
      "Gmail connection (3 steps)",
      "Google Sheets connection (5 steps)",
      "Spreadsheet and range (5 steps)",
      "Sub-workflow"
    ]
  },
  {
    "id": "donation-thankyou-receipt",
    "name": "Donation in → thank-you + major-donor router",
    "description": "Donation webhook → normalizes the gift brief → reads your stewardship playbook and past gifts → checks the payment-processor status → AI writes the personal thank-you (their campaign, what it funds) and triages the gift (high/medium/low) → the router sends each tier down its lane: high (a major gift at or above the playbook threshold) gets a verification pass before approval, then the donor gets the white-glove thank-you on WhatsApp and the receipt email, #fundraising gets the note, the gift is filed with the stewardship escalation opened; medium is a standard gift — the thank-you lands on WhatsApp and email and the gift is filed; low is a small gift — the light thank-you goes out on email and the gift is filed → a follow-up AI checks whether the steward acknowledged the call task and, if not, a WhatsApp nudge goes out after approval → a failed lookup alerts your ops channel.",
    "category": "Community",
    "nodeCount": 28,
    "edgeCount": 33,
    "nodeTypes": [
      "webhook_trigger",
      "set_variable",
      "spreadsheet",
      "spreadsheet",
      "http_request"
    ],
    "needs": [
      "AI provider key (3 steps)",
      "Slack connection (4 steps)",
      "Twilio (WhatsApp) connection (3 steps)",
      "Gmail connection (3 steps)",
      "Google Sheets connection (5 steps)",
      "Spreadsheet and range (5 steps)",
      "Sub-workflow"
    ]
  },
  {
    "id": "volunteer-shift-reminder-router",
    "name": "Volunteer signup → confirm or waitlist router",
    "description": "Shift-signup webhook → normalizes the signup brief → reads your volunteer playbook and past roster rows → checks the signup-form status → AI reads the signup against the roster and the playbook and triages it (high/medium/low) → the router sends each tier down its lane: high (a coverage gap — the shift opens within 48 hours and the roster shows it short-handed) gets a verification pass before approval, then the volunteer gets the urgent confirmation on WhatsApp and email, #volunteers gets the note, the roster row is filed and the escalation opens; medium is a standard signup with an open slot — the volunteer gets the confirmation on WhatsApp and email and the roster row is filed; low is a slot already filled — the volunteer is waitlisted on WhatsApp, the coordinator gets the alert and the waitlist row is filed → a follow-up AI checks whether the volunteer confirmed and, if not, a WhatsApp nudge goes out after approval → a failed lookup alerts your ops channel.",
    "category": "Community",
    "nodeCount": 29,
    "edgeCount": 34,
    "nodeTypes": [
      "webhook_trigger",
      "set_variable",
      "spreadsheet",
      "spreadsheet",
      "http_request"
    ],
    "needs": [
      "AI provider key (3 steps)",
      "Slack connection (4 steps)",
      "Twilio (WhatsApp) connection (4 steps)",
      "Gmail connection (3 steps)",
      "Google Sheets connection (5 steps)",
      "Spreadsheet and range (5 steps)",
      "Sub-workflow"
    ]
  },
  {
    "id": "shipment-delay-customer-notifier",
    "name": "Carrier delay → apology + revised ETA (repeat escalates)",
    "description": "Carrier-exception webhook → normalizes the exception brief → reads your delivery-exception playbook and past exceptions → checks the carrier-status endpoint → AI writes the apology with the carrier's revised ETA (no invented dates) and triages the exception (high/medium/low) → the router sends each tier down its lane: high (a repeat delay on the same order or a premium customer) gets a verification pass before approval, then the customer gets the white-glove apology on WhatsApp and email, #support gets the call-out and the exception is filed with the escalation opened; medium is a first delay — the standard apology goes out on WhatsApp and email and the exception is filed; low is a short slip — the light email note goes out and the exception is filed → a follow-up AI checks whether the customer acknowledged and, if not, a WhatsApp nudge goes out to support after approval → a failed lookup alerts your ops channel.",
    "category": "Logistics",
    "nodeCount": 28,
    "edgeCount": 33,
    "nodeTypes": [
      "webhook_trigger",
      "set_variable",
      "spreadsheet",
      "spreadsheet",
      "http_request"
    ],
    "needs": [
      "AI provider key (3 steps)",
      "Slack connection (4 steps)",
      "Twilio (WhatsApp) connection (3 steps)",
      "Gmail connection (3 steps)",
      "Google Sheets connection (5 steps)",
      "Spreadsheet and range (5 steps)",
      "Sub-workflow"
    ]
  },
  {
    "id": "driver-daily-dispatch-sheet",
    "name": "Morning dispatch → route sheet to the driver",
    "description": "Dispatch-morning webhook → normalizes the dispatch brief → reads your pending deliveries and past dispatch sheets → checks the traffic-feed status → AI assigns the stops into a route order (nearest-zone clustering from the addresses given, hardest windows first, COD flagged) and triages the sheet (high/medium/low) → the router sends each tier down its lane: high (a heavy sheet — many stops, COD-heavy or tight windows) gets a verification pass before approval, then the driver gets the full sheet on WhatsApp, #dispatch gets the note, the depot manager is emailed, the dispatch is filed and the escalation opens; medium is a standard sheet — the driver gets it on WhatsApp and the dispatch is filed; low is a light sheet — the short sheet goes out and the dispatch is filed → a follow-up AI checks whether the driver confirmed the sheet and, if not, a WhatsApp nudge goes out after approval → a failed lookup alerts your ops channel.",
    "category": "Logistics",
    "nodeCount": 28,
    "edgeCount": 33,
    "nodeTypes": [
      "webhook_trigger",
      "set_variable",
      "spreadsheet",
      "spreadsheet",
      "http_request"
    ],
    "needs": [
      "AI provider key (3 steps)",
      "Slack connection (4 steps)",
      "Twilio (WhatsApp) connection (3 steps)",
      "Gmail connection (3 steps)",
      "Google Sheets connection (5 steps)",
      "Spreadsheet and range (5 steps)",
      "Sub-workflow"
    ]
  },
  {
    "id": "whatsapp-loyalty-points-tier",
    "name": "Order paid → loyalty points + tier reward",
    "description": "Order-paid webhook → normalizes the points brief → reads your loyalty rules and past ledger rows → checks the storefront status → AI writes the points update in the customer's balance terms (add the provided numbers exactly) and triages the accrual (high/medium/low) → the router sends each tier down its lane: high (the balance crosses the reward threshold) gets a verification pass before approval, then the customer gets the reward on WhatsApp and the reward email, #loyalty gets the note, the ledger row is filed and the escalation opens; medium is a solid accrual close to the tier — the balance update goes out on WhatsApp and the row is filed; low is a routine accrual — the light update goes out and the row is filed → a follow-up AI checks whether the reward was used and, if not, a WhatsApp nudge goes out after approval → a failed lookup alerts your ops channel.",
    "category": "E-commerce",
    "nodeCount": 28,
    "edgeCount": 33,
    "nodeTypes": [
      "webhook_trigger",
      "set_variable",
      "spreadsheet",
      "spreadsheet",
      "http_request"
    ],
    "needs": [
      "AI provider key (3 steps)",
      "Slack connection (4 steps)",
      "Twilio (WhatsApp) connection (3 steps)",
      "Gmail connection (3 steps)",
      "Google Sheets connection (5 steps)",
      "Spreadsheet and range (5 steps)",
      "Sub-workflow"
    ]
  },
  {
    "id": "teams-incident-broadcast",
    "name": "Teams incident broadcast",
    "description": "Incident webhook → normalizes the event → reads your escalation policy and incident history → checks platform status → AI triages severity (high/medium/low) → the router sends each tier down its own lane: high gets a verification pass before approval, medium and low go straight to approval → the approved broadcast posts to Microsoft Teams, the on-call engineer gets an email, and the incident lands in your log → a follow-up AI checks acknowledgement and, if nobody answered, a WhatsApp nudge goes out after approval → a failed Teams call alerts your ops channel. Every run also records an acknowledgement note for the audit trail before routing.",
    "category": "DevOps",
    "nodeCount": 27,
    "edgeCount": 31,
    "nodeTypes": [
      "webhook_trigger",
      "set_variable",
      "spreadsheet",
      "spreadsheet",
      "http_request"
    ],
    "needs": [
      "AI provider key (3 steps)",
      "Slack connection",
      "Twilio (WhatsApp) connection",
      "App connection (3 steps)",
      "Gmail connection (3 steps)",
      "Google Sheets connection (5 steps)",
      "Spreadsheet and range (5 steps)",
      "Sub-workflow"
    ]
  },
  {
    "id": "discord-new-member-welcome",
    "name": "Discord new member welcome",
    "description": "New member joins → the join event is normalized → reads your welcome rules and welcome history → looks up the member public profile → AI tiers the newcomer (high/medium/low engagement) → the router sends each tier down its own lane: high gets a personalization pass before approval, medium and low go straight to approval → the approved welcome posts to Discord, the community manager gets an email and the welcome lands in your log → a follow-up AI checks whether the member engaged and, if they went silent, a WhatsApp nudge to the manager goes out after approval → a failed Discord call alerts your ops channel. Every run also records an acknowledgement note for the audit trail before routing.",
    "category": "Community",
    "nodeCount": 27,
    "edgeCount": 31,
    "nodeTypes": [
      "manual_trigger",
      "set_variable",
      "spreadsheet",
      "spreadsheet",
      "http_request"
    ],
    "needs": [
      "AI provider key (3 steps)",
      "Slack connection",
      "Twilio (WhatsApp) connection",
      "App connection (3 steps)",
      "Gmail connection (3 steps)",
      "Google Sheets connection (5 steps)",
      "Spreadsheet and range (5 steps)",
      "Sub-workflow"
    ]
  },
  {
    "id": "telegram-customer-reply",
    "name": "Telegram customer reply assistant",
    "description": "Telegram webhook → normalizes the conversation → reads your support policy and conversation history → looks up the customer in your CRM → AI triages the message (high/medium/low priority) → the router sends each tier down its own lane: high gets a solution-verification pass before approval, medium and low go straight to approval → the approved reply goes to the same chat, the support lead gets an email transcript and the exchange lands in your log → a follow-up AI checks whether the customer responded and, if they went quiet, a WhatsApp nudge goes out after approval → a failed Telegram call alerts your ops channel. Every run also records an acknowledgement note for the audit trail before routing.",
    "category": "Customer Support",
    "nodeCount": 27,
    "edgeCount": 31,
    "nodeTypes": [
      "webhook_trigger",
      "set_variable",
      "spreadsheet",
      "spreadsheet",
      "http_request"
    ],
    "needs": [
      "AI provider key (3 steps)",
      "Slack connection",
      "Twilio (WhatsApp) connection",
      "App connection (3 steps)",
      "Gmail connection (3 steps)",
      "Google Sheets connection (5 steps)",
      "Spreadsheet and range (5 steps)",
      "Sub-workflow"
    ]
  },
  {
    "id": "gdrive-folder-on-deal-won",
    "name": "Google Drive folder on deal won",
    "description": "Deal-won webhook → normalizes the win → reads your handover rules and past deal folders → checks the CRM reference → AI triages the win by setup priority (high/medium/low) → the router sends each tier down its own lane: high gets a verification pass before approval, medium and low go straight to approval → the approved run creates the project folder, shares it with the owner, the sales ops lead gets a receipt email and the folder lands in your log → a follow-up AI checks whether the owner opened the folder and, if not, a WhatsApp nudge goes out after approval → a failed Google Drive call alerts your ops channel.",
    "category": "Sales",
    "nodeCount": 29,
    "edgeCount": 33,
    "nodeTypes": [
      "webhook_trigger",
      "set_variable",
      "spreadsheet",
      "spreadsheet",
      "http_request"
    ],
    "needs": [
      "AI provider key (3 steps)",
      "Slack connection",
      "Twilio (WhatsApp) connection",
      "App connection (6 steps)",
      "Gmail connection (3 steps)",
      "Google Sheets connection (5 steps)",
      "Spreadsheet and range (5 steps)",
      "Sub-workflow"
    ]
  },
  {
    "id": "paypal-refund-on-approval",
    "name": "PayPal refund on approval",
    "description": "Refund webhook → normalizes the request → reads your refund policy and refund history → looks up the customer in your CRM → AI triages the refund risk (high/medium/low) → the router sends each risk tier down its own lane: high gets a fraud-verification pass before approval, medium and low go straight to approval → the approved refund is issued through PayPal, the customer gets an email receipt and the refund lands in your log → a follow-up AI checks whether the customer confirmed and, if they did not, a WhatsApp nudge goes out after approval → a failed PayPal call alerts your ops channel. Every run also records an acknowledgement note for the audit trail before routing.",
    "category": "Ecommerce",
    "nodeCount": 27,
    "edgeCount": 31,
    "nodeTypes": [
      "webhook_trigger",
      "set_variable",
      "spreadsheet",
      "spreadsheet",
      "http_request"
    ],
    "needs": [
      "AI provider key (3 steps)",
      "Slack connection",
      "Twilio (WhatsApp) connection",
      "App connection (3 steps)",
      "Gmail connection (3 steps)",
      "Google Sheets connection (5 steps)",
      "Spreadsheet and range (5 steps)",
      "Sub-workflow"
    ]
  },
  {
    "id": "activecampaign-welcome-on-signup",
    "name": "ActiveCampaign welcome on signup",
    "description": "Signup webhook → normalizes the signup brief → reads your welcome playbook and past signups → checks the ActiveCampaign status → AI reads the source against the playbook and triages the signup (high/medium/low) → the router sends each tier down its lane: high (a high-intent signup — demo request, book-a-call or pricing-page source) gets a verification pass before approval, then the contact is created in ActiveCampaign, added to the welcome list, the personal welcome email goes out, #marketing gets the note and the signup is filed with the escalation opened; medium is a standard signup — the contact is created on the standard path and the signup is filed; low is a lead-magnet download where the playbook says the nurture sequence owns it — the ops note is emailed and the signup is filed, no ActiveCampaign write → a follow-up AI checks whether the contact engaged and, if not, a WhatsApp nudge goes out after approval → a failed ActiveCampaign call alerts your ops channel.",
    "category": "Marketing",
    "nodeCount": 29,
    "edgeCount": 34,
    "nodeTypes": [
      "webhook_trigger",
      "set_variable",
      "spreadsheet",
      "spreadsheet",
      "http_request"
    ],
    "needs": [
      "AI provider key (3 steps)",
      "Slack connection (4 steps)",
      "Twilio (WhatsApp) connection",
      "App connection (3 steps)",
      "Gmail connection (3 steps)",
      "Google Sheets connection (5 steps)",
      "Spreadsheet and range (5 steps)",
      "Sub-workflow"
    ]
  },
  {
    "id": "convertkit-tag-on-purchase",
    "name": "ConvertKit tag on purchase",
    "description": "Purchase webhook → normalizes the purchase → reads your tagging rules and past purchase tags → checks the catalog source → AI triages the purchase by tagging priority (high/medium/low) → the router sends each tier down its own lane: high gets a verification pass before approval, medium and low go straight to approval → the approved call applies the tag in ConvertKit, the marketing ops lead gets a receipt email and the purchase lands in your log → a follow-up AI checks whether the subscriber engaged and, if not, a WhatsApp nudge goes out after approval → a failed ConvertKit call alerts your ops channel. Every run also records an acknowledgement note for the audit trail before routing.",
    "category": "Marketing",
    "nodeCount": 27,
    "edgeCount": 31,
    "nodeTypes": [
      "webhook_trigger",
      "set_variable",
      "spreadsheet",
      "spreadsheet",
      "http_request"
    ],
    "needs": [
      "AI provider key (3 steps)",
      "Slack connection",
      "Twilio (WhatsApp) connection",
      "App connection (3 steps)",
      "Gmail connection (3 steps)",
      "Google Sheets connection (5 steps)",
      "Spreadsheet and range (5 steps)",
      "Sub-workflow"
    ]
  },
  {
    "id": "razorpay-capture-on-approval",
    "name": "Razorpay capture on approval",
    "description": "Razorpay authorization webhook → normalizes the payment → reads your capture policy and capture history → looks up the order in your CRM → AI triages the capture risk (high/medium/low) → the router sends each risk tier down its own lane: high gets a verification pass before approval, medium and low go straight to approval → the approved capture is executed in Razorpay, the customer gets an email confirmation and the capture lands in your log → a follow-up AI checks whether the customer acknowledged and, if not, a WhatsApp nudge goes out after approval → a failed capture call alerts your ops channel. Every run also records an acknowledgement note for the audit trail before routing.",
    "category": "Ecommerce",
    "nodeCount": 27,
    "edgeCount": 31,
    "nodeTypes": [
      "webhook_trigger",
      "set_variable",
      "spreadsheet",
      "spreadsheet",
      "http_request"
    ],
    "needs": [
      "AI provider key (3 steps)",
      "Slack connection",
      "Twilio (WhatsApp) connection",
      "App connection (3 steps)",
      "Gmail connection (3 steps)",
      "Google Sheets connection (5 steps)",
      "Spreadsheet and range (5 steps)",
      "Sub-workflow"
    ]
  },
  {
    "id": "square-order-on-webhook",
    "name": "Square order on webhook",
    "description": "Storefront order webhook → normalizes the event → reads your order policy and Square order history → looks up the order context in your CRM → AI triages the create risk (high/medium/low) → the router sends each tier down its own lane: high gets an item-verification pass before approval, medium and low go straight to approval → the approved order is created in Square, the customer gets an email confirmation and the order lands in your log → a follow-up AI checks acknowledgement and, if the customer went quiet, a WhatsApp nudge goes out after approval → a failed Square call alerts your ops channel. Every run also records an acknowledgement note for the audit trail before routing.",
    "category": "Ecommerce",
    "nodeCount": 27,
    "edgeCount": 31,
    "nodeTypes": [
      "webhook_trigger",
      "set_variable",
      "spreadsheet",
      "spreadsheet",
      "http_request"
    ],
    "needs": [
      "AI provider key (3 steps)",
      "Slack connection",
      "Twilio (WhatsApp) connection",
      "App connection (3 steps)",
      "Gmail connection (3 steps)",
      "Google Sheets connection (5 steps)",
      "Spreadsheet and range (5 steps)",
      "Sub-workflow"
    ]
  },
  {
    "id": "woocommerce-order-status-update",
    "name": "WooCommerce order status update",
    "description": "Fulfillment webhook → normalizes the event → reads your fulfillment policy and Woo order history → looks up the order in your CRM → AI triages the update risk (high/medium/low) → the router sends each tier down its own lane: high gets a status-match verification before approval, medium and low go straight to approval → the approved update lands on the WooCommerce order, the customer gets a shipping email and the change lands in your log → a follow-up AI checks acknowledgement and, if the customer went quiet, a WhatsApp nudge goes out after approval → a failed update call alerts your ops channel. Every run also records an acknowledgement note for the audit trail before routing.",
    "category": "Ecommerce",
    "nodeCount": 27,
    "edgeCount": 31,
    "nodeTypes": [
      "webhook_trigger",
      "set_variable",
      "spreadsheet",
      "spreadsheet",
      "http_request"
    ],
    "needs": [
      "AI provider key (3 steps)",
      "Slack connection",
      "Twilio (WhatsApp) connection",
      "App connection (3 steps)",
      "Gmail connection (3 steps)",
      "Google Sheets connection (5 steps)",
      "Spreadsheet and range (5 steps)",
      "Sub-workflow"
    ]
  },
  {
    "id": "pipedrive-deal-on-form",
    "name": "Pipedrive deal on form submission",
    "description": "Lead form webhook → normalizes the lead → reads your qualification rules and past deals → checks FX reference rates → AI triages the lead by deal priority (high/medium/low priority) → the router sends each tier down its own lane: high gets a qualification pass before approval, medium and low go straight to approval → the approved deal is created in Pipedrive, the sales rep gets an email and the deal lands in your log → a follow-up AI checks whether the rep actioned the deal and, if it still sits untouched, a WhatsApp nudge goes out after approval → a failed Pipedrive call alerts your ops channel. Every run also records an acknowledgement note for the audit trail before routing.",
    "category": "Sales",
    "nodeCount": 27,
    "edgeCount": 31,
    "nodeTypes": [
      "webhook_trigger",
      "set_variable",
      "spreadsheet",
      "spreadsheet",
      "http_request"
    ],
    "needs": [
      "AI provider key (3 steps)",
      "Slack connection",
      "Twilio (WhatsApp) connection",
      "App connection (3 steps)",
      "Gmail connection (3 steps)",
      "Google Sheets connection (5 steps)",
      "Spreadsheet and range (5 steps)",
      "Sub-workflow"
    ]
  },
  {
    "id": "zoho-lead-on-event",
    "name": "Zoho CRM lead from event webhook",
    "description": "Event webhook → normalizes the lead → reads your lead routing rules and past Zoho event leads → checks the event page → AI triages the lead by follow-up priority (high/medium/low) → the router sends each tier down its own lane: high gets a verification pass before approval, medium and low go straight to approval → the approved call creates the lead in Zoho CRM, the sales ops lead gets a receipt email and the lead lands in your log → a follow-up AI checks whether the lead replied and, if not, a WhatsApp nudge goes out after approval → a failed Zoho call alerts your ops channel. Every run also records an acknowledgement note for the audit trail before routing.",
    "category": "Sales",
    "nodeCount": 27,
    "edgeCount": 31,
    "nodeTypes": [
      "webhook_trigger",
      "set_variable",
      "spreadsheet",
      "spreadsheet",
      "http_request"
    ],
    "needs": [
      "AI provider key (3 steps)",
      "Slack connection",
      "Twilio (WhatsApp) connection",
      "App connection (3 steps)",
      "Gmail connection (3 steps)",
      "Google Sheets connection (5 steps)",
      "Spreadsheet and range (5 steps)",
      "Sub-workflow"
    ]
  },
  {
    "id": "intercom-message-on-flag",
    "name": "Intercom message on flagged conversation",
    "description": "Flagged-conversation webhook → normalizes the flag → reads your support playbook and past replies log → checks the reference doc → AI triages the conversation by reply urgency (high/medium/low priority) → the router sends each tier down its own lane: high gets a tone-and-facts pass before approval, medium and low go straight to approval → the approved reply is sent via Intercom, the support lead gets an email and the reply lands in your log → a follow-up AI checks whether the customer responded and, if the thread went quiet, a WhatsApp nudge goes out after approval → a failed Intercom call alerts your ops channel. Every run also records an acknowledgement note for the audit trail before routing.",
    "category": "Customer Support",
    "nodeCount": 27,
    "edgeCount": 31,
    "nodeTypes": [
      "webhook_trigger",
      "set_variable",
      "spreadsheet",
      "spreadsheet",
      "http_request"
    ],
    "needs": [
      "AI provider key (3 steps)",
      "Slack connection",
      "Twilio (WhatsApp) connection",
      "App connection (3 steps)",
      "Gmail connection (3 steps)",
      "Google Sheets connection (5 steps)",
      "Spreadsheet and range (5 steps)",
      "Sub-workflow"
    ]
  },
  {
    "id": "sentry-resolve-on-deploy",
    "name": "Sentry resolve issue on deploy",
    "description": "Deploy webhook → normalizes the release event → reads your release policy and resolve history → checks the latest release metadata → AI triages the match confidence (high/medium/low) → the router sends each tier down its own lane: high gets a commit-to-issue verification before approval, medium and low go straight to approval → the approved issues are marked resolved in Sentry, the on-call engineer gets an email and the resolution lands in your log → a follow-up AI checks acknowledgement and, if nobody answered, a WhatsApp nudge goes out after approval → a failed resolve call alerts your ops channel. Every run also records an acknowledgement note for the audit trail before routing.",
    "category": "DevOps",
    "nodeCount": 27,
    "edgeCount": 31,
    "nodeTypes": [
      "webhook_trigger",
      "set_variable",
      "spreadsheet",
      "spreadsheet",
      "http_request"
    ],
    "needs": [
      "AI provider key (3 steps)",
      "Slack connection",
      "Twilio (WhatsApp) connection",
      "App connection (3 steps)",
      "Gmail connection (3 steps)",
      "Google Sheets connection (5 steps)",
      "Spreadsheet and range (5 steps)",
      "Sub-workflow"
    ]
  },
  {
    "id": "twilio-voice-emergency-call",
    "name": "Twilio Voice emergency call",
    "description": "P1 incident webhook → normalizes the incident brief → reads your escalation policy and past voice alerts → checks the telephony status page → AI triages the incident by severity (high/medium/low) → the router sends each tier down its lane: high gets a verification pass before approval, medium and low go straight to approval → the approved Twilio voice call goes to the on-call engineer, the result posts to #oncall, the on-call team gets a receipt email and the call lands in your log → a follow-up AI checks acknowledgement and, if missing, a WhatsApp nudge goes out after approval → a failed lookup alerts your ops channel.",
    "category": "DevOps",
    "nodeCount": 27,
    "edgeCount": 32,
    "nodeTypes": [
      "webhook_trigger",
      "set_variable",
      "spreadsheet",
      "spreadsheet",
      "http_request"
    ],
    "needs": [
      "AI provider key (3 steps)",
      "Slack connection (4 steps)",
      "Twilio (WhatsApp) connection",
      "App connection",
      "Gmail connection (3 steps)",
      "Google Sheets connection (5 steps)",
      "Spreadsheet and range (5 steps)",
      "Sub-workflow"
    ]
  },
  {
    "id": "basecamp-todo-on-issue",
    "name": "Basecamp to-do on issue",
    "description": "Bug report webhook → normalizes the issue → reads your triage rules and past to-do log → checks the reference doc → AI triages the report by urgency (high/medium/low priority) → the router sends each tier down its own lane: high gets a reproduction pass before approval, medium and low go straight to approval → the approved to-do is created in Basecamp, the project lead gets an email and the to-do lands in your log → a follow-up AI checks whether the to-do was claimed and, if it still sits unassigned, a WhatsApp nudge goes out after approval → a failed Basecamp call alerts your ops channel. Every run also records an acknowledgement note for the audit trail before routing.",
    "category": "Productivity",
    "nodeCount": 27,
    "edgeCount": 31,
    "nodeTypes": [
      "webhook_trigger",
      "set_variable",
      "spreadsheet",
      "spreadsheet",
      "http_request"
    ],
    "needs": [
      "AI provider key (3 steps)",
      "Slack connection",
      "Twilio (WhatsApp) connection",
      "App connection (3 steps)",
      "Gmail connection (3 steps)",
      "Google Sheets connection (5 steps)",
      "Spreadsheet and range (5 steps)",
      "Sub-workflow"
    ]
  },
  {
    "id": "brevo-transactional-email",
    "name": "Brevo transactional email",
    "description": "Product event webhook → normalizes the event → reads your lifecycle messaging rules and past sends → checks the email platform status → AI triages the event by send urgency (high/medium/low priority) → the router sends each tier down its own lane: high gets a copy review pass before approval, medium and low go straight to approval → the approved email is sent via Brevo, the lifecycle lead gets a receipt and the send lands in your log → a follow-up AI checks whether the recipient engaged and, if not, a WhatsApp nudge to the lifecycle lead goes out after approval → a failed Brevo call alerts your ops channel. Every run also records an acknowledgement note for the audit trail before routing.",
    "category": "Marketing",
    "nodeCount": 27,
    "edgeCount": 31,
    "nodeTypes": [
      "webhook_trigger",
      "set_variable",
      "spreadsheet",
      "spreadsheet",
      "http_request"
    ],
    "needs": [
      "AI provider key (3 steps)",
      "Slack connection",
      "Twilio (WhatsApp) connection",
      "App connection (3 steps)",
      "Gmail connection (3 steps)",
      "Google Sheets connection (5 steps)",
      "Spreadsheet and range (5 steps)",
      "Sub-workflow"
    ]
  },
  {
    "id": "constant-contact-signup",
    "name": "Constant Contact signup pipeline",
    "description": "Signup webhook → normalizes the signup → reads your list-growth policy and past signups log → checks the email platform status → AI triages the signup by nurture value (high/medium/low priority) → the router sends each tier down its own lane: high gets a welcome-plan pass before approval, medium and low go straight to approval → the approved call creates the contact in Constant Contact, the growth lead gets an email and the signup lands in your log → a follow-up AI checks whether the contact engaged with the first email and, if not, a WhatsApp nudge goes out after approval → a failed Constant Contact call alerts your ops channel. Every run also records an acknowledgement note for the audit trail before routing.",
    "category": "Marketing",
    "nodeCount": 27,
    "edgeCount": 31,
    "nodeTypes": [
      "webhook_trigger",
      "set_variable",
      "spreadsheet",
      "spreadsheet",
      "http_request"
    ],
    "needs": [
      "AI provider key (3 steps)",
      "Slack connection",
      "Twilio (WhatsApp) connection",
      "App connection (3 steps)",
      "Gmail connection (3 steps)",
      "Google Sheets connection (5 steps)",
      "Spreadsheet and range (5 steps)",
      "Sub-workflow"
    ]
  },
  {
    "id": "greenhouse-candidate-from-form",
    "name": "Greenhouse candidate from application form",
    "description": "Application webhook → normalizes the application → reads your hiring policy and past candidate log → checks the interview calendar → AI triages the candidate by fit (high/medium/low priority) → the router sends each tier down its own lane: high gets a screening pass before approval, medium and low go straight to approval → the approved candidate is added to Greenhouse, the recruiter gets an email and the candidate lands in your log → a follow-up AI checks whether the recruiter actioned the candidate and, if not, a WhatsApp nudge goes out after approval → a failed Greenhouse call alerts your ops channel. Every run also records an acknowledgement note for the audit trail before routing.",
    "category": "HR",
    "nodeCount": 27,
    "edgeCount": 31,
    "nodeTypes": [
      "webhook_trigger",
      "set_variable",
      "spreadsheet",
      "spreadsheet",
      "http_request"
    ],
    "needs": [
      "AI provider key (3 steps)",
      "Slack connection",
      "Twilio (WhatsApp) connection",
      "App connection (3 steps)",
      "Gmail connection (3 steps)",
      "Google Sheets connection (5 steps)",
      "Spreadsheet and range (5 steps)",
      "Sub-workflow"
    ]
  },
  {
    "id": "lever-candidate-from-referral",
    "name": "Lever candidate from referral",
    "description": "Referral webhook → normalizes the referral brief → reads your referral policy and past referrals → checks the Lever status → AI reads the referral against the policy and triages it (high/medium/low) → the router sends each tier down its lane: high (a referral into a senior or business-critical role) gets a verification pass before approval, then the candidate is created in Lever, the referral note is attached, #hiring gets the fast-track note, recruiting ops is emailed and the referral is filed with the escalation opened; medium is a standard referral — the candidate is created on the standard path and the referral is filed; low is a general-pool referral where the policy says an ops note — the note is emailed and the referral is filed, no Lever write → a follow-up AI checks whether recruiting picked the referral up and, if not, a WhatsApp nudge goes out after approval → a failed Lever call alerts your ops channel.",
    "category": "HR",
    "nodeCount": 29,
    "edgeCount": 34,
    "nodeTypes": [
      "webhook_trigger",
      "set_variable",
      "spreadsheet",
      "spreadsheet",
      "http_request"
    ],
    "needs": [
      "AI provider key (3 steps)",
      "Slack connection (4 steps)",
      "Twilio (WhatsApp) connection",
      "App connection (3 steps)",
      "Gmail connection (3 steps)",
      "Google Sheets connection (5 steps)",
      "Spreadsheet and range (5 steps)",
      "Sub-workflow"
    ]
  },
  {
    "id": "bamboohr-time-off-reminder",
    "name": "BambooHR time-off reminder",
    "description": "Manual run (schedule it Monday 9 AM) → normalizes the week → reads your leave policy and past reminder log → lists live BambooHR time-off requests → AI triages the week by coverage risk (high/medium/low priority) → the router sends each tier down its own lane: high gets a coverage review pass before approval, medium and low go straight to approval → the approved reminder posts to the team Slack channel, the people lead gets an email and the reminder lands in your log → a follow-up AI checks whether managers acknowledged and, if they did not, a WhatsApp nudge goes out after approval → a failed lookup alerts your ops channel. Every run also records an acknowledgement note for the audit trail before routing.",
    "category": "HR",
    "nodeCount": 27,
    "edgeCount": 31,
    "nodeTypes": [
      "manual_trigger",
      "set_variable",
      "spreadsheet",
      "spreadsheet",
      "integration_action"
    ],
    "needs": [
      "AI provider key (3 steps)",
      "Slack connection (4 steps)",
      "Twilio (WhatsApp) connection",
      "App connection",
      "Gmail connection (3 steps)",
      "Google Sheets connection (5 steps)",
      "Spreadsheet and range (5 steps)",
      "Sub-workflow"
    ]
  },
  {
    "id": "gusto-new-employee-on-hire",
    "name": "Gusto new employee on hire",
    "description": "Hire webhook → normalizes the hire → reads your onboarding policy and past hires log → checks the payroll calendar → AI triages the hire by onboarding risk (high/medium/low) → the router sends each tier down its own lane: high gets a compliance pass before approval, medium and low go straight to approval → the approved employee is created in Gusto, the HR lead gets an email and the hire lands in your log → a follow-up AI checks whether onboarding paperwork was completed and, if not, a WhatsApp nudge goes out after approval → a failed Gusto call alerts your ops channel. Every run also records an acknowledgement note for the audit trail before routing.",
    "category": "HR",
    "nodeCount": 27,
    "edgeCount": 31,
    "nodeTypes": [
      "webhook_trigger",
      "set_variable",
      "spreadsheet",
      "spreadsheet",
      "http_request"
    ],
    "needs": [
      "AI provider key (3 steps)",
      "Slack connection",
      "Twilio (WhatsApp) connection",
      "App connection (3 steps)",
      "Gmail connection (3 steps)",
      "Google Sheets connection (5 steps)",
      "Spreadsheet and range (5 steps)",
      "Sub-workflow"
    ]
  },
  {
    "id": "mixpanel-track-on-event",
    "name": "Mixpanel track on product event",
    "description": "Product event webhook → normalizes the event → reads your tracking plan and track history → looks up the user in your CRM → AI triages the tracking risk (high/medium/low) → the router sends each tier down its own lane: high gets a tracking-plan conformance check before approval, medium and low go straight to approval → the approved event is tracked in Mixpanel, the analyst gets an email and the track lands in your log → a follow-up AI checks whether the event surfaced and, if not, a WhatsApp nudge goes out after approval → a failed track call alerts your data channel. Every run also records an acknowledgement note for the audit trail before routing.",
    "category": "Analytics",
    "nodeCount": 27,
    "edgeCount": 31,
    "nodeTypes": [
      "webhook_trigger",
      "set_variable",
      "spreadsheet",
      "spreadsheet",
      "http_request"
    ],
    "needs": [
      "AI provider key (3 steps)",
      "Slack connection",
      "Twilio (WhatsApp) connection",
      "App connection (3 steps)",
      "Gmail connection (3 steps)",
      "Google Sheets connection (5 steps)",
      "Spreadsheet and range (5 steps)",
      "Sub-workflow"
    ]
  },
  {
    "id": "box-share-on-approval",
    "name": "Box share file on approval",
    "description": "Share-request webhook → normalizes the request → reads your sharing policy and share history → looks up the request context in your CRM → AI triages the over-sharing risk (high/medium/low) → the router sends each tier down its own lane: high gets a sensitivity check before approval, medium and low go straight to approval → the approved file gets an open shared link in Box, the requester gets an email with the link and the share lands in your log → a follow-up AI checks whether the requester used the link and, if not, a WhatsApp nudge goes out after approval → a failed share call alerts your IT channel. Every run also records an acknowledgement note for the audit trail before routing.",
    "category": "Productivity",
    "nodeCount": 27,
    "edgeCount": 31,
    "nodeTypes": [
      "webhook_trigger",
      "set_variable",
      "spreadsheet",
      "spreadsheet",
      "http_request"
    ],
    "needs": [
      "AI provider key (3 steps)",
      "Slack connection",
      "Twilio (WhatsApp) connection",
      "App connection (3 steps)",
      "Gmail connection (3 steps)",
      "Google Sheets connection (5 steps)",
      "Spreadsheet and range (5 steps)",
      "Sub-workflow"
    ]
  },
  {
    "id": "monday-create-item-on-form",
    "name": "Monday.com create item on form submission",
    "description": "Intake webhook → normalizes the request → reads your intake rules and past items → checks the reference doc → AI triages the request by handling urgency (high/medium/low urgency) → the router sends each tier down its own lane: high gets a scope pass before approval, medium and low go straight to approval → the approved item is created on the Monday.com board, the team lead gets an email and the item lands in your log → a follow-up AI checks whether the item was picked up and, if it still sits unclaimed, a WhatsApp nudge goes out after approval → a failed Monday call alerts your ops channel. Every run also records an acknowledgement note for the audit trail before routing.",
    "category": "Productivity",
    "nodeCount": 27,
    "edgeCount": 31,
    "nodeTypes": [
      "webhook_trigger",
      "set_variable",
      "spreadsheet",
      "spreadsheet",
      "http_request"
    ],
    "needs": [
      "AI provider key (3 steps)",
      "Slack connection",
      "Twilio (WhatsApp) connection",
      "App connection (3 steps)",
      "Gmail connection (3 steps)",
      "Google Sheets connection (5 steps)",
      "Spreadsheet and range (5 steps)",
      "Sub-workflow"
    ]
  },
  {
    "id": "docusign-send-contract-on-approval",
    "name": "DocuSign send contract on approval",
    "description": "Deal-closed webhook → normalizes the contract request → reads your contract policy and sent-contract history → looks up the deal in your CRM → AI triages the send risk (high/medium/low) → the router sends each tier down its own lane: high gets an envelope-detail verification before approval, medium and low go straight to approval → the approved envelope is sent through DocuSign, the sales lead gets an email and the send lands in your log → a follow-up AI checks whether the signer started and, if not, a WhatsApp nudge goes out after approval → a failed send call alerts your sales channel. Every run also records an acknowledgement note for the audit trail before routing.",
    "category": "Sales",
    "nodeCount": 27,
    "edgeCount": 31,
    "nodeTypes": [
      "webhook_trigger",
      "set_variable",
      "spreadsheet",
      "spreadsheet",
      "http_request"
    ],
    "needs": [
      "AI provider key (3 steps)",
      "Slack connection",
      "Twilio (WhatsApp) connection",
      "App connection (3 steps)",
      "Gmail connection (3 steps)",
      "Google Sheets connection (5 steps)",
      "Spreadsheet and range (5 steps)",
      "Sub-workflow"
    ]
  },
  {
    "id": "mailgun-welcome-on-signup",
    "name": "Mailgun welcome on signup",
    "description": "Signup webhook → normalizes the signup → reads your welcome flow rules and past sends → checks the email platform status → AI triages the signup by welcome track (high/medium/low priority) → the router sends each tier down its own lane: high gets a copy review pass before approval, medium and low go straight to approval → the approved welcome is sent via Mailgun, the lifecycle lead gets a receipt and the send lands in your log → a follow-up AI checks whether the new subscriber engaged and, if not, a WhatsApp nudge goes out after approval → a failed Mailgun call alerts your ops channel. Every run also records an acknowledgement note for the audit trail before routing.",
    "category": "Marketing",
    "nodeCount": 27,
    "edgeCount": 31,
    "nodeTypes": [
      "webhook_trigger",
      "set_variable",
      "spreadsheet",
      "spreadsheet",
      "http_request"
    ],
    "needs": [
      "AI provider key (3 steps)",
      "Slack connection",
      "Twilio (WhatsApp) connection",
      "App connection (3 steps)",
      "Gmail connection (3 steps)",
      "Google Sheets connection (5 steps)",
      "Spreadsheet and range (5 steps)",
      "Sub-workflow"
    ]
  },
  {
    "id": "postmark-bounce-alert",
    "name": "Postmark bounce alert on webhook",
    "description": "Bounce webhook (Postmark event) → normalizes the bounce input → reads your deliverability rules and past bounces → checks the sending status page → AI triages the alert by severity (high/medium/low) → the router sends each tier down its own lane: high gets a verification pass before approval, medium and low go straight to approval → the approved alert posts to #deliverability, the growth lead gets a receipt email and the bounce lands in your log → a follow-up AI checks whether the team acknowledged and, if not, a WhatsApp nudge goes out after approval → a failed lookup alerts your ops channel. Every run also records an acknowledgement note for the audit trail before routing.",
    "category": "Marketing",
    "nodeCount": 27,
    "edgeCount": 31,
    "nodeTypes": [
      "webhook_trigger",
      "set_variable",
      "spreadsheet",
      "spreadsheet",
      "http_request"
    ],
    "needs": [
      "AI provider key (3 steps)",
      "Slack connection (4 steps)",
      "Twilio (WhatsApp) connection",
      "Gmail connection (3 steps)",
      "Google Sheets connection (5 steps)",
      "Spreadsheet and range (5 steps)",
      "Sub-workflow"
    ]
  },
  {
    "id": "ga4-traffic-anomaly-alert",
    "name": "Google Analytics 4 traffic anomaly alert",
    "description": "Manual (or 9 AM schedule) GA4 check → normalizes the window → reads your traffic baseline rules and past GA4 reports → runs the GA4 report for yesterday → AI triages the traffic by anomaly urgency (high/medium/low) → the router sends each tier down its own lane: high gets a verification pass before approval, medium and low go straight to approval → the approved alert posts to #growth, the growth lead gets a receipt email and the report lands in your log → a follow-up AI checks whether the anomaly was chased and, if not, a WhatsApp nudge goes out after approval → a failed GA4 report alerts your ops channel. Every run also records an acknowledgement note for the audit trail before routing.",
    "category": "Analytics",
    "nodeCount": 27,
    "edgeCount": 31,
    "nodeTypes": [
      "manual_trigger",
      "set_variable",
      "spreadsheet",
      "spreadsheet",
      "integration_action"
    ],
    "needs": [
      "AI provider key (3 steps)",
      "Slack connection (4 steps)",
      "Twilio (WhatsApp) connection",
      "App connection",
      "Gmail connection (3 steps)",
      "Google Sheets connection (5 steps)",
      "Spreadsheet and range (5 steps)",
      "Sub-workflow"
    ]
  },
  {
    "id": "plaid-transaction-alert",
    "name": "Plaid transaction alert on large spend",
    "description": "Plaid transaction webhook → normalizes the transaction → reads your spend policy and past alerts → checks FX reference rates → AI triages the transaction by fraud risk (high/medium/low) → the router sends each tier down its own lane: high gets a verification pass before approval, medium and low go straight to approval → the approved alert posts to the finance Slack channel, finance gets an email and the transaction lands in your log → a follow-up AI checks whether finance acknowledged and, if not, a WhatsApp nudge goes out after approval → a failed lookup alerts your ops channel. Every run also records an acknowledgement note for the audit trail before routing.",
    "category": "Finance",
    "nodeCount": 27,
    "edgeCount": 31,
    "nodeTypes": [
      "webhook_trigger",
      "set_variable",
      "spreadsheet",
      "spreadsheet",
      "http_request"
    ],
    "needs": [
      "AI provider key (3 steps)",
      "Slack connection (4 steps)",
      "Twilio (WhatsApp) connection",
      "Gmail connection (3 steps)",
      "Google Sheets connection (5 steps)",
      "Spreadsheet and range (5 steps)",
      "Sub-workflow"
    ]
  },
  {
    "id": "gitlab-issue-on-bug-report",
    "name": "GitLab issue on bug report",
    "description": "Bug report webhook → normalizes the report → reads your severity matrix and past issue log → checks platform status → AI triages severity (high/medium/low) → the router sends each tier down its own lane: high gets a reproduction pass before approval, medium and low go straight to approval → the approved issue is created in GitLab, the on-call engineer gets an email and the issue lands in your log → a follow-up AI checks whether the issue was assigned and, if it still sits unassigned, a WhatsApp nudge goes out after approval → a failed GitLab call alerts your ops channel. Every run also records an acknowledgement note for the audit trail before routing.",
    "category": "DevOps",
    "nodeCount": 27,
    "edgeCount": 31,
    "nodeTypes": [
      "webhook_trigger",
      "set_variable",
      "spreadsheet",
      "spreadsheet",
      "http_request"
    ],
    "needs": [
      "AI provider key (3 steps)",
      "Slack connection",
      "Twilio (WhatsApp) connection",
      "App connection (3 steps)",
      "Gmail connection (3 steps)",
      "Google Sheets connection (5 steps)",
      "Spreadsheet and range (5 steps)",
      "Sub-workflow"
    ]
  },
  {
    "id": "vercel-rollback-on-failure",
    "name": "Vercel rollback on deployment failure",
    "description": "Deployment-failure webhook → normalizes the incident → reads your deploy policy and rollback history → checks the deployment metadata → AI triages the rollback risk (high/medium/low) → the router sends each tier down its own lane: high gets a blast-radius verification before approval, medium and low go straight to approval → the approved deployment is cancelled in Vercel, the on-call engineer gets an email and the rollback lands in your log → a follow-up AI checks acknowledgement and, if nobody answered, a WhatsApp nudge goes out after approval → a failed cancel call alerts your ops channel. Every run also records an acknowledgement note for the audit trail before routing.",
    "category": "DevOps",
    "nodeCount": 27,
    "edgeCount": 31,
    "nodeTypes": [
      "webhook_trigger",
      "set_variable",
      "spreadsheet",
      "spreadsheet",
      "http_request"
    ],
    "needs": [
      "AI provider key (3 steps)",
      "Slack connection",
      "Twilio (WhatsApp) connection",
      "App connection (3 steps)",
      "Gmail connection (3 steps)",
      "Google Sheets connection (5 steps)",
      "Spreadsheet and range (5 steps)",
      "Sub-workflow"
    ]
  },
  {
    "id": "wise-transfer-on-approval",
    "name": "Wise transfer on approval",
    "description": "Payout-request webhook → normalizes the request → reads your payout policy and cancellation history → looks up the payout in your CRM → AI triages the cancellation risk (high/medium/low) → the router sends each tier down its own lane: high gets a misroute-evidence verification before approval, medium and low go straight to approval → the approved transfer is cancelled in Wise, the finance lead gets an email and the cancellation lands in your log → a follow-up AI checks whether the bank confirmed and, if not, a WhatsApp nudge goes out after approval → a failed cancel call alerts your finance channel. (Wise transfers cannot be created via the API; this template demonstrates the cancel operation.) Every run also records an acknowledgement note for the audit trail before routing.",
    "category": "Finance",
    "nodeCount": 27,
    "edgeCount": 31,
    "nodeTypes": [
      "webhook_trigger",
      "set_variable",
      "spreadsheet",
      "spreadsheet",
      "http_request"
    ],
    "needs": [
      "AI provider key (3 steps)",
      "Slack connection",
      "Twilio (WhatsApp) connection",
      "App connection (3 steps)",
      "Gmail connection (3 steps)",
      "Google Sheets connection (5 steps)",
      "Spreadsheet and range (5 steps)",
      "Sub-workflow"
    ]
  },
  {
    "id": "amplitude-track-on-purchase",
    "name": "Amplitude track on purchase",
    "description": "Purchase webhook → normalizes the event → reads your tracking plan and track history → looks up the user in your CRM → AI triages the tracking risk (high/medium/low) → the router sends each tier down its own lane: high gets a tracking-plan conformance check before approval, medium and low go straight to approval → the approved event is tracked in Amplitude, the analyst gets an email and the track lands in your log → a follow-up AI checks whether the event surfaced and, if not, a WhatsApp nudge goes out after approval → a failed track call alerts your data channel. Every run also records an acknowledgement note for the audit trail before routing.",
    "category": "Analytics",
    "nodeCount": 27,
    "edgeCount": 31,
    "nodeTypes": [
      "webhook_trigger",
      "set_variable",
      "spreadsheet",
      "spreadsheet",
      "http_request"
    ],
    "needs": [
      "AI provider key (3 steps)",
      "Slack connection",
      "Twilio (WhatsApp) connection",
      "App connection (3 steps)",
      "Gmail connection (3 steps)",
      "Google Sheets connection (5 steps)",
      "Spreadsheet and range (5 steps)",
      "Sub-workflow"
    ]
  },
  {
    "id": "miro-sticky-note-on-feedback",
    "name": "Miro sticky note on customer feedback",
    "description": "Feedback webhook → normalizes the note → reads your synthesis rules and past notes → checks the reference doc → AI triages the feedback by product signal (high/medium/low) → the router sends each tier down its own lane: high gets a clustering pass before approval, medium and low go straight to approval → the approved sticky is created on the Miro board, the product manager gets an email and the note lands in your log → a follow-up AI checks whether the PM triaged the sticky and, if not, a WhatsApp nudge goes out after approval → a failed Miro call alerts your ops channel. Every run also records an acknowledgement note for the audit trail before routing.",
    "category": "Productivity",
    "nodeCount": 27,
    "edgeCount": 31,
    "nodeTypes": [
      "webhook_trigger",
      "set_variable",
      "spreadsheet",
      "spreadsheet",
      "http_request"
    ],
    "needs": [
      "AI provider key (3 steps)",
      "Slack connection",
      "Twilio (WhatsApp) connection",
      "App connection (3 steps)",
      "Gmail connection (3 steps)",
      "Google Sheets connection (5 steps)",
      "Spreadsheet and range (5 steps)",
      "Sub-workflow"
    ]
  },
  {
    "id": "segment-track-on-purchase",
    "name": "Segment track on purchase",
    "description": "Purchase webhook → normalizes the event → reads your tracking plan and track history → looks up the user in your CRM → AI triages the tracking risk (high/medium/low) → the router sends each tier down its own lane: high gets a tracking-plan conformance check before approval, medium and low go straight to approval → the approved event is tracked in Segment, the analyst gets an email and the track lands in your log → a follow-up AI checks whether the event hit the warehouse and, if not, a WhatsApp nudge goes out after approval → a failed track call alerts your data channel. Every run also records an acknowledgement note for the audit trail before routing.",
    "category": "Analytics",
    "nodeCount": 27,
    "edgeCount": 31,
    "nodeTypes": [
      "webhook_trigger",
      "set_variable",
      "spreadsheet",
      "spreadsheet",
      "http_request"
    ],
    "needs": [
      "AI provider key (3 steps)",
      "Slack connection",
      "Twilio (WhatsApp) connection",
      "App connection (3 steps)",
      "Gmail connection (3 steps)",
      "Google Sheets connection (5 steps)",
      "Spreadsheet and range (5 steps)",
      "Sub-workflow"
    ]
  },
  {
    "id": "cloudinary-upload-on-form",
    "name": "Cloudinary upload on form submission",
    "description": "Form webhook → normalizes the asset request → reads your asset policy and upload history → looks up the asset id in your records → AI triages the upload risk (high/medium/low) → the router sends each tier down its own lane: high gets a rights-and-duplicate verification before approval, medium and low go straight to approval → the approved image is uploaded to Cloudinary, the marketer gets an email and the upload lands in your log → a follow-up AI checks whether the asset went live and, if not, a WhatsApp nudge goes out after approval → a failed upload call alerts your marketing channel. Every run also records an acknowledgement note for the audit trail before routing.",
    "category": "Marketing",
    "nodeCount": 27,
    "edgeCount": 31,
    "nodeTypes": [
      "webhook_trigger",
      "set_variable",
      "spreadsheet",
      "spreadsheet",
      "http_request"
    ],
    "needs": [
      "AI provider key (3 steps)",
      "Slack connection",
      "Twilio (WhatsApp) connection",
      "App connection (3 steps)",
      "Gmail connection (3 steps)",
      "Google Sheets connection (5 steps)",
      "Spreadsheet and range (5 steps)",
      "Sub-workflow"
    ]
  },
  {
    "id": "bigcommerce-fulfill-order",
    "name": "BigCommerce fulfill order on webhook",
    "description": "Fulfillment webhook → normalizes the event → reads your fulfillment policy and order history → looks up the order in your CRM → AI triages the update risk (high/medium/low) → the router sends each tier down its own lane: high gets a status-transition verification before approval, medium and low go straight to approval → the approved status lands on the BigCommerce order, the customer gets a shipping email and the change lands in your log → a follow-up AI checks acknowledgement and, if the customer went quiet, a WhatsApp nudge goes out after approval → a failed update call alerts your ops channel. Every run also records an acknowledgement note for the audit trail before routing.",
    "category": "Ecommerce",
    "nodeCount": 27,
    "edgeCount": 31,
    "nodeTypes": [
      "webhook_trigger",
      "set_variable",
      "spreadsheet",
      "spreadsheet",
      "http_request"
    ],
    "needs": [
      "AI provider key (3 steps)",
      "Slack connection",
      "Twilio (WhatsApp) connection",
      "App connection (3 steps)",
      "Gmail connection (3 steps)",
      "Google Sheets connection (5 steps)",
      "Spreadsheet and range (5 steps)",
      "Sub-workflow"
    ]
  },
  {
    "id": "mailerlite-welcome-on-signup",
    "name": "MailerLite welcome on signup",
    "description": "Signup webhook → normalizes the signup → reads your list policy and signup history → looks up the subscriber in your records → AI triages the subscribe risk (high/medium/low) → the router sends each tier down its own lane: high gets a consent-and-duplicate verification before approval, medium and low go straight to approval → the approved subscriber joins the MailerLite group, the list owner gets an email and the signup lands in your log → a follow-up AI checks whether the welcome email was opened and, if not, a WhatsApp nudge goes out after approval → a failed subscribe call alerts your marketing channel. Every run also records an acknowledgement note for the audit trail before routing.",
    "category": "Marketing",
    "nodeCount": 27,
    "edgeCount": 31,
    "nodeTypes": [
      "webhook_trigger",
      "set_variable",
      "spreadsheet",
      "spreadsheet",
      "http_request"
    ],
    "needs": [
      "AI provider key (3 steps)",
      "Slack connection",
      "Twilio (WhatsApp) connection",
      "App connection (3 steps)",
      "Gmail connection (3 steps)",
      "Google Sheets connection (5 steps)",
      "Spreadsheet and range (5 steps)",
      "Sub-workflow"
    ]
  },
  {
    "id": "close-crm-lead-on-form",
    "name": "Close CRM lead on form submission",
    "description": "Form webhook → normalizes the lead → reads your lead policy and lead history → checks for an existing lead in Close CRM → AI triages the duplicate risk (high/medium/low) → the router sends each tier down its own lane: high gets a duplicate verification before approval, medium and low go straight to approval → the approved lead is created in Close CRM, the sales lead gets an email and the lead lands in your log → a follow-up AI checks whether the lead was contacted and, if not, a WhatsApp nudge goes out after approval → a failed create call alerts your sales channel. Every run also records an acknowledgement note for the audit trail before routing.",
    "category": "Sales",
    "nodeCount": 27,
    "edgeCount": 31,
    "nodeTypes": [
      "webhook_trigger",
      "set_variable",
      "spreadsheet",
      "spreadsheet",
      "http_request"
    ],
    "needs": [
      "AI provider key (3 steps)",
      "Slack connection",
      "Twilio (WhatsApp) connection",
      "App connection (3 steps)",
      "Gmail connection (3 steps)",
      "Google Sheets connection (5 steps)",
      "Spreadsheet and range (5 steps)",
      "Sub-workflow"
    ]
  },
  {
    "id": "workable-candidate-from-referral",
    "name": "Workable candidate from referral",
    "description": "Referral webhook → normalizes the referral → reads your referral policy and referral history → checks for an existing application → AI triages the referral risk (high/medium/low) → the router sends each tier down its own lane: high gets a duplicate-and-eligibility verification before approval, medium and low go straight to approval → the approved candidate is created in Workable, the recruiter gets an email and the referral lands in your log → a follow-up AI checks whether the candidate was contacted and, if not, a WhatsApp nudge goes out after approval → a failed create call alerts your HR channel. Every run also records an acknowledgement note for the audit trail before routing.",
    "category": "HR",
    "nodeCount": 27,
    "edgeCount": 31,
    "nodeTypes": [
      "webhook_trigger",
      "set_variable",
      "spreadsheet",
      "spreadsheet",
      "http_request"
    ],
    "needs": [
      "AI provider key (3 steps)",
      "Slack connection",
      "Twilio (WhatsApp) connection",
      "App connection (3 steps)",
      "Gmail connection (3 steps)",
      "Google Sheets connection (5 steps)",
      "Spreadsheet and range (5 steps)",
      "Sub-workflow"
    ]
  },
  {
    "id": "deel-payment-on-approval",
    "name": "Deel payment on approval",
    "description": "Payroll webhook → normalizes the payout request → reads your payroll policy and payment history → looks up the contract in your records → AI triages the payment risk (high/medium/low) → the router sends each tier down its own lane: high gets a duplicate-and-mismatch verification before approval, medium and low go straight to approval → the approved payment is created in Deel, the payroll lead gets an email and the payment lands in your log → a follow-up AI checks whether the payout settled and, if not, a WhatsApp nudge goes out after approval → a failed payment call alerts your finance channel. Every run also records an acknowledgement note for the audit trail before routing.",
    "category": "Finance",
    "nodeCount": 27,
    "edgeCount": 31,
    "nodeTypes": [
      "webhook_trigger",
      "set_variable",
      "spreadsheet",
      "spreadsheet",
      "http_request"
    ],
    "needs": [
      "AI provider key (3 steps)",
      "Slack connection",
      "Twilio (WhatsApp) connection",
      "App connection (3 steps)",
      "Gmail connection (3 steps)",
      "Google Sheets connection (5 steps)",
      "Spreadsheet and range (5 steps)",
      "Sub-workflow"
    ]
  },
  {
    "id": "stripe-billing-cancel-on-churn",
    "name": "Stripe Billing cancel on churn signal",
    "description": "Churn-signal webhook → normalizes the signal → reads your retention policy and cancellation history → looks up the subscription in your records → AI triages the cancellation risk (high/medium/low) → the router sends each tier down its own lane: high gets a winback-and-identity verification before approval, medium and low go straight to approval → the approved subscription is cancelled in Stripe, the customer gets a confirmation email and the cancellation lands in your log → a follow-up AI checks whether the customer acknowledged and, if not, a WhatsApp nudge goes out after approval → a failed cancel call alerts your billing channel. Every run also records an acknowledgement note for the audit trail before routing.",
    "category": "Ecommerce",
    "nodeCount": 27,
    "edgeCount": 31,
    "nodeTypes": [
      "webhook_trigger",
      "set_variable",
      "spreadsheet",
      "spreadsheet",
      "http_request"
    ],
    "needs": [
      "AI provider key (3 steps)",
      "Slack connection",
      "Twilio (WhatsApp) connection",
      "App connection (3 steps)",
      "Gmail connection (3 steps)",
      "Google Sheets connection (5 steps)",
      "Spreadsheet and range (5 steps)",
      "Sub-workflow"
    ]
  },
  {
    "id": "supabase-insert-on-webhook",
    "name": "Supabase insert row on webhook",
    "description": "External webhook → normalizes the payload → reads your data policy and insert history → looks up the table schema in your records → AI triages the insert risk (high/medium/low) → the router sends each tier down its own lane: high gets a schema-and-duplicate verification before approval, medium and low go straight to approval → the approved row is inserted into Supabase, the data steward gets an email and the insert lands in your log → a follow-up AI checks whether the row is queryable and, if not, a WhatsApp nudge goes out after approval → a failed insert call alerts your data channel. Every run also records an acknowledgement note for the audit trail before routing.",
    "category": "Database",
    "nodeCount": 27,
    "edgeCount": 31,
    "nodeTypes": [
      "webhook_trigger",
      "set_variable",
      "spreadsheet",
      "spreadsheet",
      "http_request"
    ],
    "needs": [
      "AI provider key (3 steps)",
      "Slack connection",
      "Twilio (WhatsApp) connection",
      "App connection (3 steps)",
      "Gmail connection (3 steps)",
      "Google Sheets connection (5 steps)",
      "Spreadsheet and range (5 steps)",
      "Sub-workflow"
    ]
  },
  {
    "id": "smartsheet-add-row-on-form",
    "name": "Smartsheet add row on form submission",
    "description": "Form webhook → normalizes the row request → reads your sheet policy and row history → looks up the sheet in your records → AI triages the row risk (high/medium/low) → the router sends each tier down its own lane: high gets a column-match verification before approval, medium and low go straight to approval → the approved row is added to Smartsheet, the sheet owner gets an email and the row lands in your log → a follow-up AI checks whether the row was actioned and, if not, a WhatsApp nudge goes out after approval → a failed add call alerts your IT channel. Every run also records an acknowledgement note for the audit trail before routing.",
    "category": "Productivity",
    "nodeCount": 27,
    "edgeCount": 31,
    "nodeTypes": [
      "webhook_trigger",
      "set_variable",
      "spreadsheet",
      "spreadsheet",
      "http_request"
    ],
    "needs": [
      "AI provider key (3 steps)",
      "Slack connection",
      "Twilio (WhatsApp) connection",
      "App connection (3 steps)",
      "Gmail connection (3 steps)",
      "Google Sheets connection (5 steps)",
      "Spreadsheet and range (5 steps)",
      "Sub-workflow"
    ]
  },
  {
    "id": "coda-add-row-on-task",
    "name": "Coda add row on task creation",
    "description": "Task webhook → normalizes the task → reads your doc policy and row history → looks up the doc in your records → AI triages the row risk (high/medium/low) → the router sends each tier down its own lane: high gets a table-match verification before approval, medium and low go straight to approval → the approved row is inserted into the Coda table, the doc owner gets an email and the row lands in your log → a follow-up AI checks whether the task was picked up and, if not, a WhatsApp nudge goes out after approval → a failed insert call alerts your IT channel. Every run also records an acknowledgement note for the audit trail before routing.",
    "category": "Productivity",
    "nodeCount": 27,
    "edgeCount": 31,
    "nodeTypes": [
      "webhook_trigger",
      "set_variable",
      "spreadsheet",
      "spreadsheet",
      "http_request"
    ],
    "needs": [
      "AI provider key (3 steps)",
      "Slack connection",
      "Twilio (WhatsApp) connection",
      "App connection (3 steps)",
      "Gmail connection (3 steps)",
      "Google Sheets connection (5 steps)",
      "Spreadsheet and range (5 steps)",
      "Sub-workflow"
    ]
  },
  {
    "id": "onesignal-push-on-alert",
    "name": "OneSignal push on alert",
    "description": "Monitoring webhook → normalizes the alert → reads your notification policy and past push log → checks platform status → AI triages severity (high/medium/low) → the router sends each tier down its own lane: high gets a verification pass before approval, medium and low go straight to approval → the approved push goes out via OneSignal to the included segments, the ops lead gets an email and the push lands in your log → a follow-up AI checks delivery and engagement and, if nobody reacted, a WhatsApp nudge goes out after approval → a failed push call alerts your ops channel. Every run also records an acknowledgement note for the audit trail before routing.",
    "category": "DevOps",
    "nodeCount": 27,
    "edgeCount": 31,
    "nodeTypes": [
      "webhook_trigger",
      "set_variable",
      "spreadsheet",
      "spreadsheet",
      "http_request"
    ],
    "needs": [
      "AI provider key (3 steps)",
      "Slack connection",
      "Twilio (WhatsApp) connection",
      "App connection (3 steps)",
      "Gmail connection (3 steps)",
      "Google Sheets connection (5 steps)",
      "Spreadsheet and range (5 steps)",
      "Sub-workflow"
    ]
  },
  {
    "id": "customer-io-identify-on-signup",
    "name": "Customer.io identify on signup",
    "description": "Signup webhook → normalizes the signup → reads your customer data policy and past identify runs → checks the signup source health → AI triages how much onboarding attention the signup deserves (high/medium/low priority) → the router sends each tier down its own lane: high gets a personalized onboarding pass before approval, medium and low go straight to approval → the approved identify call creates or updates the customer in Customer.io, the growth lead gets an email and the signup lands in your log → a follow-up AI checks whether the customer activated and, if they went quiet, a WhatsApp nudge to the growth lead goes out after approval → a failed identify call alerts your ops channel. Every run also records an acknowledgement note for the audit trail before routing.",
    "category": "Marketing",
    "nodeCount": 27,
    "edgeCount": 31,
    "nodeTypes": [
      "webhook_trigger",
      "set_variable",
      "spreadsheet",
      "spreadsheet",
      "http_request"
    ],
    "needs": [
      "AI provider key (3 steps)",
      "Slack connection",
      "Twilio (WhatsApp) connection",
      "App connection (3 steps)",
      "Gmail connection (3 steps)",
      "Google Sheets connection (5 steps)",
      "Spreadsheet and range (5 steps)",
      "Sub-workflow"
    ]
  },
  {
    "id": "pandadoc-send-on-deal-close",
    "name": "PandaDoc send on deal close",
    "description": "Deal closed webhook → normalizes the document brief → reads your document rules and past signed documents → checks the document service status → AI triages the contract risk (high/medium/low) → the router sends each tier down its lane: high gets a verification pass before approval, medium and low go straight to approval → the approved covering note goes out with PandaDoc to the signer, the result posts to #sales-ops, the sales ops team gets a receipt email and the send lands in your log → a follow-up AI checks acknowledgement and, if missing, a WhatsApp nudge goes out after approval → a failed lookup alerts your ops channel.",
    "category": "Sales",
    "nodeCount": 27,
    "edgeCount": 32,
    "nodeTypes": [
      "webhook_trigger",
      "set_variable",
      "spreadsheet",
      "spreadsheet",
      "http_request"
    ],
    "needs": [
      "AI provider key (3 steps)",
      "Slack connection (4 steps)",
      "Twilio (WhatsApp) connection",
      "App connection",
      "Gmail connection (3 steps)",
      "Google Sheets connection (5 steps)",
      "Spreadsheet and range (5 steps)",
      "Sub-workflow"
    ]
  },
  {
    "id": "webflow-publish-on-update",
    "name": "Webflow publish CMS item on update",
    "description": "Content webhook → normalizes the update → reads your publishing rules and past publish log → checks the live site → AI triages publish risk (high/medium/low) → the router sends each tier down its own lane: high gets a review pass before approval, medium and low go straight to approval → the approved call creates the CMS item in Webflow, the content lead gets an email and the publish lands in your log → a follow-up AI checks whether the item went live and, if it did not, a WhatsApp nudge goes out after approval → a failed publish call alerts your ops channel. Every run also records an acknowledgement note for the audit trail before routing.",
    "category": "Ecommerce",
    "nodeCount": 27,
    "edgeCount": 31,
    "nodeTypes": [
      "webhook_trigger",
      "set_variable",
      "spreadsheet",
      "spreadsheet",
      "http_request"
    ],
    "needs": [
      "AI provider key (3 steps)",
      "Slack connection",
      "Twilio (WhatsApp) connection",
      "App connection (3 steps)",
      "Gmail connection (3 steps)",
      "Google Sheets connection (5 steps)",
      "Spreadsheet and range (5 steps)",
      "Sub-workflow"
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

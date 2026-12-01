/**
 * The premium templates. SERVER ONLY: never import this from a component,
 * the store or anything else that ships to the browser. The server hands out
 * these definitions after checking the organization's plan
 * (src/app/api/v1/builtin-templates/[id]/route.ts). Test 143 enforces this.
 */

import { n, e, labelIn, aiLabel, aiJson, sheetRead, sheetAppend, type WorkflowTemplate } from '@/lib/template-helpers'

export const PREMIUM_TEMPLATES: WorkflowTemplate[] = [
  // ── Specification Approval Pipeline (glassmorphic dark-mode showcase) ──
  {
    id: 'spec-approval-pipeline',
    name: 'Specification Approval Pipeline',
    description: 'Three parallel draft branches (1/2/3) each merge → approval gate → save → publish → note in spreadsheet, cross-connected to a bottom conflict-resolution path (pre-conflict check → merge conflicts → conflict resolve check) ending at a final submit step. Glassmorphic dark-mode showcase card design.',
    category: 'DevOps',
    sampleInput: { draft: 1, requirements: 'API spec v2 — authentication, rate limiting, webhooks' },
    premium: true,
    definition: {
      nodes: [
        // ── Single trigger that fans to 3 lanes ──────────────────────
        n('trigger', 'glass_node', 0, 180, { label: 'Draft requirements', glassCategory: 'Trigger', glassSubtitle: 'Draft requirements', glassIcon: 'FileText', glassVariant: 'gradient', glassStatus: 'active' }),

        // ── Lane 1 (top) ──────────────────────────────────────────────
        n('merge-1', 'glass_node', 280, 0, { label: 'Merge branch 1', glassCategory: 'Process', glassSubtitle: 'Merge branch 1', glassIcon: 'GitMerge', glassVariant: 'gradient', glassStatus: 'pending' }),
        n('save-1', 'glass_node', 560, 0, { label: 'Save approved spec 1', glassCategory: 'Action', glassSubtitle: 'Save approved spec 1', glassIcon: 'Save', glassVariant: 'cyan', glassStatus: 'pending' }),
        n('publish-1', 'glass_node', 840, 0, { label: 'Publish to document 1', glassCategory: 'Action', glassSubtitle: 'Publish to document 1', glassIcon: 'Send', glassVariant: 'cyan', glassStatus: 'pending' }),
        n('note-1', 'glass_node', 1120, 0, { label: 'Note in spreadsheet 1', glassCategory: 'Action', glassSubtitle: 'Note in spreadsheet 1', glassIcon: 'Table', glassVariant: 'cyan', glassStatus: 'pending' }),

        // ── Lane 2 (middle) ───────────────────────────────────────────
        n('merge-2', 'glass_node', 280, 180, { label: 'Merge branch 2', glassCategory: 'Process', glassSubtitle: 'Merge branch 2', glassIcon: 'GitMerge', glassVariant: 'gradient', glassStatus: 'pending' }),
        n('save-2', 'glass_node', 560, 180, { label: 'Save approved spec 2', glassCategory: 'Action', glassSubtitle: 'Save approved spec 2', glassIcon: 'Save', glassVariant: 'cyan', glassStatus: 'pending' }),
        n('publish-2', 'glass_node', 840, 180, { label: 'Publish to document 2', glassCategory: 'Action', glassSubtitle: 'Publish to document 2', glassIcon: 'Send', glassVariant: 'cyan', glassStatus: 'pending' }),
        n('note-2', 'glass_node', 1120, 180, { label: 'Note in spreadsheet 2', glassCategory: 'Action', glassSubtitle: 'Note in spreadsheet 2', glassIcon: 'Table', glassVariant: 'cyan', glassStatus: 'pending' }),

        // ── Lane 3 (bottom) ──────────────────────────────────────────
        n('merge-3', 'glass_node', 280, 360, { label: 'Merge branch 3', glassCategory: 'Process', glassSubtitle: 'Merge branch 3', glassIcon: 'GitMerge', glassVariant: 'gradient', glassStatus: 'pending' }),
        n('save-3', 'glass_node', 560, 360, { label: 'Save approved spec 3', glassCategory: 'Action', glassSubtitle: 'Save approved spec 3', glassIcon: 'Save', glassVariant: 'cyan', glassStatus: 'pending' }),
        n('publish-3', 'glass_node', 840, 360, { label: 'Publish to document 3', glassCategory: 'Action', glassSubtitle: 'Publish to document 3', glassIcon: 'Send', glassVariant: 'cyan', glassStatus: 'pending' }),
        n('note-3', 'glass_node', 1120, 360, { label: 'Note in spreadsheet 3', glassCategory: 'Action', glassSubtitle: 'Note in spreadsheet 3', glassIcon: 'Table', glassVariant: 'cyan', glassStatus: 'pending' }),

        // ── Conflict resolution branch (bottom) ──────────────────────
        n('pre-conflict', 'glass_node', 140, 540, { label: 'Pre-conflict Check', glassCategory: 'Filter', glassSubtitle: 'Pre-conflict Check', glassIcon: 'Filter', glassVariant: 'gradient', glassStatus: 'pending' }),
        n('merge-conflicts', 'glass_node', 420, 540, { label: 'Merge conflicts', glassCategory: 'Process', glassSubtitle: 'Merge conflicts', glassIcon: 'GitMerge', glassVariant: 'gradient', glassStatus: 'pending' }),
        n('conflict-resolve', 'glass_node', 700, 540, { label: 'Conflict Resolve Check', glassCategory: 'Filter', glassSubtitle: 'Conflict Resolve Check', glassIcon: 'CheckCircle', glassVariant: 'gradient', glassStatus: 'pending' }),
        n('final-note-check', 'glass_node', 1120, 540, { label: 'Final Note Check', glassCategory: 'Filter', glassSubtitle: 'Final Note Check', glassIcon: 'Filter', glassVariant: 'gradient', glassStatus: 'pending' }),
        n('submit-final', 'glass_node', 1120, 720, { label: 'Submit final draft', glassCategory: 'Action', glassSubtitle: 'Submit final draft', glassIcon: 'Send', glassVariant: 'gradient', glassStatus: 'pending' }),
      ],
      edges: [
        // Trigger fans to 3 merge branches
        e('f1', 'trigger', 'merge-1'),
        e('f2', 'trigger', 'merge-2'),
        e('f3', 'trigger', 'merge-3'),
        // Lane 1
        e('l1-2', 'merge-1', 'save-1'),
        e('l1-3', 'save-1', 'publish-1'),
        e('l1-4', 'publish-1', 'note-1'),
        // Lane 2
        e('l2-2', 'merge-2', 'save-2'),
        e('l2-3', 'save-2', 'publish-2'),
        e('l2-4', 'publish-2', 'note-2'),
        // Lane 3
        e('l3-2', 'merge-3', 'save-3'),
        e('l3-3', 'save-3', 'publish-3'),
        e('l3-4', 'publish-3', 'note-3'),
        // Conflict branch — trigger feeds into pre-conflict check
        e('conf-0', 'trigger', 'pre-conflict'),
        e('conf-4', 'pre-conflict', 'merge-conflicts'),
        e('conf-5', 'merge-conflicts', 'conflict-resolve'),
        // Conflict resolve feeds into lane 3 (after save-3)
        e('conf-6', 'conflict-resolve', 'publish-3'),
        // Lane 3 final node drops to final note check → submit
        e('final-1', 'note-3', 'final-note-check'),
        e('final-2', 'final-note-check', 'submit-final'),
      ],
      variables: [],
    },
  },
  // ── Batch B (Commit 24) — 5 engineering/finance premium templates ────

  {
    id: 'incident-triage-root-cause',
    name: 'Incident triage → AI root-cause analysis',
    description: 'Error webhook (Sentry, PagerDuty or your own) → reads your runbook sheet → AI proposes a root cause and fix → you approve → posts to Slack and logs the incident in your sheet.',
    category: 'DevOps',
    sampleInput: { error: 'TimeoutError in checkout', service: 'checkout', env: 'production' },
    premium: true,
    definition: {
      nodes: [
        n('webhook', 'webhook_trigger', 0, 100, { label: 'Error webhook (Sentry/PagerDuty)', method: 'POST', path: 'incident' }),
        sheetRead('runbook', 250, 100, 'Read your runbook', 'Runbook!A1:D200'),
        n('ai', 'ai_agent', 500, 100, { label: 'Propose root cause', provider: 'openai', model: 'gpt-4o-mini', systemPrompt: 'You are an incident responder for this team. EDIT THESE INSTRUCTIONS to match how you work.\n\n- Read the error event and the runbook (known issues, owners and fixes).\n- If the runbook already covers this error, say so and quote the owner and fix steps.\n- Otherwise give the most likely root cause, how sure you are, and the first 3 things to check.\n- Do not invent log lines or commits you were not given. Say what is unknown.\n- Keep it under 150 words.', userMessage: 'Error event:\n{{ webhook.trigger }}\n\nRunbook:\n{{ runbook.records }}', maxTokens: 400, temperature: 0.2, credentialId: '' }),
        n('approval', 'human_approval', 750, 100, { label: 'Approve incident summary', message: 'Approve posting this root-cause summary to the incident channel and logging it?\n\nService: {{ webhook.trigger.service }} ({{ webhook.trigger.env }})\n\n{{ ai.response }}', expiresInMinutes: 60 }),
        n('slack', 'slack_message', 1000, 0, { label: 'Post to #incidents', channel: '#incidents', text: 'Incident in {{ webhook.trigger.service }} ({{ webhook.trigger.env }}):\n{{ ai.response }}', credentialId: '' }),
        sheetAppend('log', 1000, 200, 'Log incident in your sheet', 'Incident log!A:D', ['{{ webhook.trigger.service }}', '{{ webhook.trigger.env }}', '{{ webhook.trigger.error }}', '{{ ai.response }}']),
      ],
      edges: [
        e('e1', 'webhook', 'runbook'),
        e('e2', 'runbook', 'ai'),
        e('e3', 'ai', 'approval'),
        e('e4', 'approval', 'slack'),
        e('e5', 'approval', 'log'),
      ],
      variables: [],
    },
  },
  {
    id: 'security-preflight-monitor',
    name: 'Security pre-flight on PR',
    description: 'GitHub PR webhook (with "repository" and "pull_request" fields) → reads the changed files through your GitHub connection (private repositories work) → AI security review → you approve → posts it as a comment on the pull request and to Slack, and logs it in your Security reviews sheet.',
    category: 'Security',
    sampleInput: { repository: 'acme/api', pull_request: 42, branch: 'feature/login' },
    premium: true,
    definition: {
      nodes: [
        n('webhook', 'webhook_trigger', 0, 100, { label: 'PR opened webhook', method: 'POST', path: 'pr-opened' }),
        n('files', 'github', 250, 100, { label: 'Read changed files', operation: 'read_pr_files', credentialId: '', repository: '{{ webhook.trigger.repository }}', pullNumber: '{{ webhook.trigger.pull_request }}', maxFiles: 50 }),
        n('ai', 'ai_agent', 500, 100, { label: 'Security review', provider: 'openai', model: 'gpt-4o-mini', systemPrompt: 'You are a security reviewer for pull requests. EDIT THESE INSTRUCTIONS to match your stack and policy.\n\n- Read the changed files and their patches.\n- List only real security problems you can point to in the patch: injection, missing auth or permission checks, leaked secrets, unsafe deserialization, weak crypto, dependency risks.\n- For each, give the file, what is wrong, and a concrete fix. Order by severity.\n- Do not invent issues. If you see none, reply exactly: No security findings in the changed files.\n- If the patches look cut off, say what you could not review.', userMessage: 'Pull request {{ webhook.trigger.pull_request }} in {{ webhook.trigger.repository }} (branch {{ webhook.trigger.branch }}).\n\nChanged files:\n{{ files.diff }}', maxTokens: 500, temperature: 0.2, credentialId: '' }),
        n('approval', 'human_approval', 750, 100, { label: 'Approve security review', message: 'Approve posting this security review as a pull request comment and to Slack, and logging it?\n\nPR {{ webhook.trigger.pull_request }} in {{ webhook.trigger.repository }}\n\n{{ ai.response }}', expiresInMinutes: 60 }),
        n('comment', 'github', 1000, -100, { label: 'Comment on the pull request', operation: 'comment_pr', credentialId: '', repository: '{{ webhook.trigger.repository }}', pullNumber: '{{ webhook.trigger.pull_request }}', body: 'Automated security review (a person approved this before posting):\n\n{{ ai.response }}' }),
        n('slack', 'slack_message', 1000, 0, { label: 'Post to #security', channel: '#security', text: 'Security review of PR {{ webhook.trigger.pull_request }} in {{ webhook.trigger.repository }}:\n{{ ai.response }}', credentialId: '' }),
        sheetAppend('log', 1000, 200, 'Log in Security reviews sheet', 'Security reviews!A:D', ['{{ webhook.trigger.repository }}', '{{ webhook.trigger.pull_request }}', '{{ webhook.trigger.branch }}', '{{ ai.response }}']),
      ],
      edges: [
        e('e1', 'webhook', 'files'),
        e('e2', 'files', 'ai'),
        e('e3', 'ai', 'approval'),
        e('e4', 'approval', 'slack'),
        e('e5', 'approval', 'log'),
        e('e6', 'approval', 'comment'),
      ],
      variables: [],
    },
  },
  {
    id: 'cloud-budget-guardrail',
    name: 'Cloud LLM cost spike alert',
    description: 'Scheduled daily run (off until you enable it) → reads your LLM usage sheet (date, provider, cost) → AI compares the latest day to the recent average → a spike over 20% goes through an approval, then alerts Slack and is logged in your Cost alerts sheet. The AI does the arithmetic, so spot-check the first few runs.',
    category: 'DevOps',
    sampleInput: {},
    premium: true,
    definition: {
      nodes: [
        n('start', 'schedule_trigger', 0, 100, { label: 'Daily cost check', cron: '0 8 * * *', timezone: 'UTC', enabled: false }),
        sheetRead('usage', 250, 100, 'Read your LLM usage', 'LLM usage!A1:F400', 400),
        n('ai', 'ai_agent', 500, 100, { label: 'Compute cost velocity', provider: 'openai', model: 'gpt-4o-mini', systemPrompt: 'You watch LLM spend for an engineering team. EDIT THESE INSTRUCTIONS to match your sheet.\n\n- The rows are daily usage with a date, a provider and a cost in USD. Treat the most recent date in the data as today.\n- today_usd is the total cost across all providers on that date.\n- average_usd is the average daily total across the 7 dates before it (or all earlier dates if there are fewer).\n- percent_change is (today_usd - average_usd) / average_usd * 100, rounded to one decimal. Use 0 if average_usd is 0.\n- Add up carefully. Use only the rows given.\n\nReply with ONLY JSON, no other text: {"today_usd": number, "average_usd": number, "percent_change": number}', userMessage: 'Usage rows (from the spreadsheet):\n{{ usage.records }}', maxTokens: 150, temperature: 0, credentialId: '' }),
        n('parse', 'mapper', 750, 100, { label: 'Read the numbers', input: aiJson('ai'), mapping: '{"today_usd": "today_usd", "average_usd": "average_usd", "percent_change": "percent_change"}' }),
        n('cond', 'condition', 1000, 100, { label: 'Spike > 20%?', condition: 'Number($["parse"].result.percent_change) > 20' }),
        n('approval', 'human_approval', 1250, 100, { label: 'Approve alert', message: 'Approve sending the cost-spike alert to the engineering lead?\n\nToday ${{ parse.result.today_usd }} against a ${{ parse.result.average_usd }} average ({{ parse.result.percent_change }}% change).', expiresInMinutes: 60 }),
        n('slack', 'slack_message', 1500, 0, { label: 'Alert engineering lead', channel: '#eng-alerts', text: 'LLM cost spike: today ${{ parse.result.today_usd }} against a ${{ parse.result.average_usd }} average ({{ parse.result.percent_change }}% change).', credentialId: '' }),
        sheetAppend('log', 1500, 200, 'Log in Cost alerts sheet', 'Cost alerts!A:D', ['{{ parse.result.today_usd }}', '{{ parse.result.average_usd }}', '{{ parse.result.percent_change }}', 'Alert approved']),
      ],
      edges: [
        e('e1', 'start', 'usage'),
        e('e2', 'usage', 'ai'),
        e('e3', 'ai', 'parse'),
        e('e4', 'parse', 'cond'),
        e('e5', 'cond', 'approval', 'true'),
        e('e6', 'approval', 'slack'),
        e('e7', 'approval', 'log'),
      ],
      variables: [],
    },
  },
  {
    id: 'receipt-invoice-extraction',
    name: 'Receipt / invoice extraction pipeline',
    description: 'Webhook with the invoice or receipt text → AI extracts vendor, invoice number, tax ID and totals → checks that subtotal plus tax equals the total → you approve → adds the row to your Expenses sheet, or flags the mismatch in Slack and your Needs review sheet.',
    category: 'Finance',
    sampleInput: { file_name: 'invoice-1001.pdf', text: 'Acme Ltd invoice INV-1001. Subtotal 100.00 Tax 10.00 Total 110.00' },
    premium: true,
    definition: {
      nodes: [
        n('webhook', 'webhook_trigger', 0, 100, { label: 'File received webhook', method: 'POST', path: 'invoice' }),
        n('ai', 'ai_agent', 250, 100, { label: 'Extract invoice fields', provider: 'openai', model: 'gpt-4o-mini', systemPrompt: 'You read invoices and receipts for the finance team. EDIT THESE INSTRUCTIONS to match your documents.\n\n- Copy values exactly as written. Never guess a number. If a field is missing, use an empty string.\n- Amounts are plain numbers with no currency symbol or thousands separator.\n\nReply with ONLY JSON, no other text: {"vendor_name": string, "invoice_number": string, "tax_id": string, "subtotal": number, "tax": number, "total": number}', userMessage: 'Document:\n{{ webhook.trigger }}', maxTokens: 400, temperature: 0.1, credentialId: '' }),
        n('parse', 'mapper', 500, 100, { label: 'Read the fields', input: aiJson('ai'), mapping: '{"vendor_name": "vendor_name", "invoice_number": "invoice_number", "tax_id": "tax_id", "subtotal": "subtotal", "tax": "tax", "total": "total"}' }),
        n('cond', 'condition', 750, 100, { label: 'Totals match?', condition: 'Math.abs(Number($["parse"].result.subtotal) + Number($["parse"].result.tax) - Number($["parse"].result.total)) <= 0.01' }),
        n('approve-ok', 'human_approval', 1000, 0, { label: 'Approve expense row', message: 'Approve adding this invoice to your Expenses sheet?\n\n{{ parse.result.vendor_name }} {{ parse.result.invoice_number }}\nSubtotal {{ parse.result.subtotal }} + tax {{ parse.result.tax }} = total {{ parse.result.total }}', expiresInMinutes: 1440 }),
        sheetAppend('expense', 1250, 0, 'Add to Expenses sheet', 'Expenses!A:H', ['{{ webhook.trigger.file_name }}', '{{ parse.result.vendor_name }}', '{{ parse.result.invoice_number }}', '{{ parse.result.tax_id }}', '{{ parse.result.subtotal }}', '{{ parse.result.tax }}', '{{ parse.result.total }}', 'Totals match']),
        n('approve-flag', 'human_approval', 1000, 200, { label: 'Approve discrepancy alert', message: 'The totals do not add up. Approve alerting #finance and adding it to your Needs review sheet?\n\n{{ parse.result.vendor_name }} {{ parse.result.invoice_number }}\nSubtotal {{ parse.result.subtotal }} + tax {{ parse.result.tax }} but total {{ parse.result.total }}', expiresInMinutes: 60 }),
        n('alert', 'slack_message', 1250, 150, { label: 'Discrepancy alert', channel: '#finance', text: 'Invoice totals do not add up: {{ parse.result.vendor_name }} {{ parse.result.invoice_number }}. Subtotal {{ parse.result.subtotal }} + tax {{ parse.result.tax }} but total {{ parse.result.total }}.', credentialId: '' }),
        sheetAppend('review', 1250, 250, 'Add to Needs review sheet', 'Needs review!A:H', ['{{ webhook.trigger.file_name }}', '{{ parse.result.vendor_name }}', '{{ parse.result.invoice_number }}', '{{ parse.result.tax_id }}', '{{ parse.result.subtotal }}', '{{ parse.result.tax }}', '{{ parse.result.total }}', 'Totals do NOT add up']),
      ],
      edges: [
        e('e1', 'webhook', 'ai'),
        e('e2', 'ai', 'parse'),
        e('e3', 'parse', 'cond'),
        e('e4', 'cond', 'approve-ok', 'true'),
        e('e5', 'approve-ok', 'expense'),
        e('e6', 'cond', 'approve-flag', 'false'),
        e('e7', 'approve-flag', 'alert'),
        e('e8', 'approve-flag', 'review'),
      ],
      variables: [],
    },
  },
  {
    id: 'vendor-payment-approval',
    name: 'Vendor payment approval & fraud check',
    description: 'New vendor invoice webhook (with an "amount" field) → checks it against your purchase orders and payment queue sheets → AI fraud check → a human always approves first: Finance for invoices under $1k with low risk, the CFO for everything else → adds the approved invoice to your Payment queue sheet for payment. Nothing is paid by the workflow itself.',
    category: 'Finance',
    sampleInput: { vendor: 'Acme Ltd', invoice_number: 'INV-1001', amount: 450 },
    premium: true,
    definition: {
      nodes: [
        n('webhook', 'webhook_trigger', 0, 100, { label: 'New vendor invoice', method: 'POST', path: 'vendor-invoice' }),
        sheetRead('po-match', 250, 100, 'Read your purchase orders', 'Purchase orders!A1:F500'),
        sheetRead('queue', 500, 100, 'Read your payment queue', 'Payment queue!A1:F2000', 2000),
        n('ai', 'ai_agent', 750, 100, { label: 'Security check', provider: 'openai', model: 'gpt-4o-mini', systemPrompt: 'You check vendor invoices for fraud before payment. EDIT THESE INSTRUCTIONS to match your policy.\n\n- Compare the invoice with the purchase orders: vendor, amount and PO reference should match.\n- Flag a duplicate if the same vendor and invoice number is already in the payment queue.\n- Flag changed bank details, a vendor domain that does not match, or an amount well above the purchase order.\n- Use only the data given. If something cannot be checked, say so.\n\nReply with ONLY JSON, no other text: {"risk": "low" | "medium" | "high", "reasons": string}', userMessage: 'Vendor invoice:\n{{ webhook.trigger }}\n\nPurchase orders (from the spreadsheet):\n{{ po-match.records }}\n\nPayment queue so far (from the spreadsheet):\n{{ queue.records }}', maxTokens: 250, temperature: 0.1, credentialId: '' }),
        n('parse', 'mapper', 1000, 100, { label: 'Read the risk', input: aiJson('ai'), mapping: '{"risk": "risk", "reasons": "reasons"}' }),
        n('cond', 'condition', 1250, 100, { label: 'Under $1k and low risk?', condition: 'Number($["webhook"].trigger.amount) < 1000 && String($["parse"].result.risk).toLowerCase() === \'low\'' }),
        n('standard-approval', 'human_approval', 1500, 0, { label: 'Finance approval', message: 'Approve this vendor invoice for payment?\n\nInvoice:\n{{ webhook.trigger }}\n\nSecurity check: {{ parse.result.risk }}. {{ parse.result.reasons }}', expiresInMinutes: 1440 }),
        n('approval', 'human_approval', 1500, 200, { label: 'CFO approval', message: 'This invoice is $1k or more, or the security check found risk. Approve it for payment?\n\nInvoice:\n{{ webhook.trigger }}\n\nSecurity check: {{ parse.result.risk }}. {{ parse.result.reasons }}', expiresInMinutes: 1440 }),
        sheetAppend('pay', 1750, 100, 'Add to Payment queue', 'Payment queue!A:F', ['{{ webhook.trigger.vendor }}', '{{ webhook.trigger.invoice_number }}', '{{ webhook.trigger.amount }}', '{{ parse.result.risk }}', '{{ parse.result.reasons }}', 'Approved, ready to pay']),
      ],
      edges: [
        e('e1', 'webhook', 'po-match'),
        e('e2', 'po-match', 'queue'),
        e('e3', 'queue', 'ai'),
        e('e4', 'ai', 'parse'),
        e('e5', 'parse', 'cond'),
        e('e6', 'cond', 'standard-approval', 'true'),
        e('e7', 'cond', 'approval', 'false'),
        e('e8', 'standard-approval', 'pay'),
        e('e9', 'approval', 'pay'),
      ],
      variables: [],
    },
  },
  // ── Batch A (Commit 25) — 3 sales premium templates ──────────────────

  {
    id: 'ai-lead-scoring-routing',
    name: 'AI-enriched lead scoring & routing',
    description: 'Form or website webhook → reads your scoring rules from a sheet → AI scores the lead → you approve → logs it in your leads sheet and alerts a rep in Slack when it is hot.',
    category: 'Sales',
    sampleInput: { name: 'Ana', company: 'Acme Ltd', email: 'ana@acme.example', budget: '50k' },
    premium: true,
    definition: {
      nodes: [
        n('webhook', 'webhook_trigger', 0, 100, { label: 'Form submission webhook', method: 'POST', path: 'lead' }),
        sheetRead('rules', 250, 100, 'Read your scoring rules', 'Scoring rules!A1:C50'),
        n('ai', 'ai_agent', 500, 100, { label: 'Score lead', provider: 'openai', model: 'gpt-4o-mini', systemPrompt: 'You score inbound sales leads for this business. EDIT THESE INSTRUCTIONS to match how you sell.\n\n- Treat the scoring rules from the spreadsheet as the source of truth. Ignore rules that do not apply.\n- Score fit from 0 to 100. 70 or more is a hot lead.\n- Do not invent facts about the company. If something is unknown, say so in the summary.\n\nReply with ONLY JSON, no other text: {"score": number, "tier": "hot" | "warm" | "cold", "summary": string, "next_step": string}', userMessage: 'Lead:\n{{ webhook.trigger }}\n\nScoring rules (from the spreadsheet):\n{{ rules.records }}', maxTokens: 300, temperature: 0.2, credentialId: '' }),
        n('parse', 'mapper', 750, 100, { label: 'Read the score', input: aiJson('ai'), mapping: '{"score": "score", "tier": "tier", "summary": "summary", "next_step": "next_step"}' }),
        n('cond', 'condition', 1000, 100, { label: 'Hot lead?', condition: 'Number($["parse"].result.score) >= 70' }),
        n('approve-hot', 'human_approval', 1250, 0, { label: 'Approve hot lead', message: 'Hot lead. Approve to log it in your leads sheet and alert a rep in Slack.\\n\\n{{ webhook.trigger.name }} at {{ webhook.trigger.company }} ({{ webhook.trigger.email }})\\nScore {{ parse.result.score }} ({{ parse.result.tier }}): {{ parse.result.summary }}\\nNext step: {{ parse.result.next_step }}', expiresInMinutes: 1440 }),
        sheetAppend('log-hot', 1500, 0, 'Log lead in your sheet', 'Leads!A:H', ['{{ webhook.trigger.name }}', '{{ webhook.trigger.company }}', '{{ webhook.trigger.email }}', '{{ webhook.trigger.budget }}', '{{ parse.result.score }}', '{{ parse.result.tier }}', '{{ parse.result.summary }}', '{{ parse.result.next_step }}']),
        n('slack', 'slack_message', 1500, 100, { label: 'Notify sales rep', channel: '#sales', text: 'Hot lead ({{ parse.result.score }}): {{ webhook.trigger.name }} at {{ webhook.trigger.company }}\\n{{ parse.result.summary }}\\nNext step: {{ parse.result.next_step }}', credentialId: '' }),
        n('approve-cold', 'human_approval', 1250, 250, { label: 'Approve lead log', message: 'Approve logging this lead in your leads sheet?\\n\\n{{ webhook.trigger.name }} at {{ webhook.trigger.company }} ({{ webhook.trigger.email }})\\nScore {{ parse.result.score }} ({{ parse.result.tier }}): {{ parse.result.summary }}', expiresInMinutes: 1440 }),
        sheetAppend('log-cold', 1500, 250, 'Log lead in your sheet', 'Leads!A:H', ['{{ webhook.trigger.name }}', '{{ webhook.trigger.company }}', '{{ webhook.trigger.email }}', '{{ webhook.trigger.budget }}', '{{ parse.result.score }}', '{{ parse.result.tier }}', '{{ parse.result.summary }}', '{{ parse.result.next_step }}']),
      ],
      edges: [
        e('e1', 'webhook', 'rules'),
        e('e2', 'rules', 'ai'),
        e('e3', 'ai', 'parse'),
        e('e4', 'parse', 'cond'),
        e('e5', 'cond', 'approve-hot', 'true'),
        e('e6', 'approve-hot', 'log-hot'),
        e('e7', 'approve-hot', 'slack'),
        e('e8', 'cond', 'approve-cold', 'false'),
        e('e9', 'approve-cold', 'log-cold'),
      ],
      variables: [],
    },
  },
  {
    id: 'autonomous-inbound-sales-sdr',
    name: 'Inbound sales reply assistant',
    description: 'Inbound sales email webhook (with from, subject and body fields) → searches your knowledge base and reads your Sales info sheet (plans, pricing, booking link, sign-off) → AI drafts a reply using only those → you approve → sends it and logs it in your Sales replies sheet.',
    category: 'Sales',
    sampleInput: { from: 'prospect@example.com', subject: 'Pricing and SSO', body: 'Do you support SSO, and what does the team plan cost?' },
    premium: true,
    definition: {
      nodes: [
        n('webhook', 'webhook_trigger', 0, 100, { label: 'Inbound sales email webhook', method: 'POST', path: 'sales-email' }),
        n('rag', 'rag_query', 250, 100, { label: 'Query product KB', query: '{{ webhook.trigger.body }}', topK: 5, minScore: 0.5, model: 'gpt-4o-mini' }),
        sheetRead('info', 500, 100, 'Read your Sales info', 'Sales info!A1:B30', 30),
        n('ai', 'ai_agent', 750, 100, { label: 'Draft personalized reply', provider: 'openai', model: 'gpt-4o-mini', systemPrompt: 'You write first replies to inbound sales emails for this company. EDIT THESE INSTRUCTIONS to match your voice and process.\n\n- Answer the prospect\'s actual questions using ONLY the knowledge base answer and the Sales info sheet (plans, prices, booking link, sign-off).\n- If the answer is not in either, do not guess. Say a teammate will confirm and follow up.\n- Never promise discounts, custom terms or dates that are not in the Sales info.\n- Propose a 15-minute call and include the booking link from the sheet if there is one.\n- Warm and brief, under 150 words. Plain text, no placeholders. Sign off as written in the Sales info.\n- Reply with the email body only.', userMessage: 'Inbound email:\n{{ webhook.trigger }}\n\nKnowledge base answer:\n{{ rag.answer }}\n\nSales info (from the spreadsheet):\n{{ info.records }}', maxTokens: 400, temperature: 0.3, credentialId: '' }),
        n('approval', 'human_approval', 1000, 100, { label: 'Approve reply', message: 'Approve sending this reply to {{ webhook.trigger.from }}?\n\nSubject: Re: {{ webhook.trigger.subject }}\n\n{{ ai.response }}', expiresInMinutes: 1440 }),
        n('email', 'gmail_send', 1250, 100, { label: 'Send reply', to: '{{ webhook.trigger.from }}', subject: 'Re: {{ webhook.trigger.subject }}', body: '{{ ai.response }}', credentialId: '' }),
        sheetAppend('log', 1500, 100, 'Log in Sales replies sheet', 'Sales replies!A:C', ['{{ webhook.trigger.from }}', '{{ webhook.trigger.subject }}', 'Reply sent']),
      ],
      edges: [
        e('e1', 'webhook', 'rag'),
        e('e2', 'rag', 'info'),
        e('e3', 'info', 'ai'),
        e('e4', 'ai', 'approval'),
        e('e5', 'approval', 'email'),
        e('e6', 'email', 'log'),
      ],
      variables: [],
    },
  },
  {
    id: 'churn-warning-account-health',
    name: 'Churn warning & account health monitor',
    description: 'Scheduled daily run (off until you enable it) → reads your Account usage and Payment failures sheets → AI flags the accounts at high risk of churning → you approve → alerts your account managers in Slack and adds the summary to your Churn watch sheet (your task list). One run covers all accounts in the sheets.',
    category: 'Sales',
    sampleInput: {},
    premium: true,
    definition: {
      nodes: [
        n('start', 'schedule_trigger', 0, 100, { label: 'Daily account check', cron: '0 8 * * *', timezone: 'UTC', enabled: false }),
        sheetRead('usage', 250, 0, 'Read account usage', 'Account usage!A1:H500', 500),
        sheetRead('payments', 250, 200, 'Read payment failures', 'Payment failures!A1:E500', 500),
        n('ai', 'ai_agent', 500, 100, { label: 'Generate account risk scores', provider: 'openai', model: 'gpt-4o-mini', systemPrompt: 'You monitor customer accounts for churn risk. EDIT THESE INSTRUCTIONS to match your product and what counts as healthy.\n\n- Read each account\'s product usage and payment failures from the sheets.\n- An account is high risk when usage dropped sharply, the main features are no longer used, or it has repeated payment failures.\n- List only the high risk accounts, each with the account name and one short reason taken from the data. Do not guess.\n- summary is two or three plain sentences for the account managers, or "No high-risk accounts." if there are none.\n\nReply with ONLY JSON, no other text: {"high_risk": [{"account": string, "reason": string}], "summary": string}', userMessage: 'Product usage (from the spreadsheet):\n{{ usage.records }}\n\nPayment failures (from the spreadsheet):\n{{ payments.records }}', maxTokens: 600, temperature: 0.2, credentialId: '' }),
        n('parse', 'mapper', 750, 100, { label: 'Read the result', input: aiJson('ai'), mapping: '{"summary": "summary"}' }),
        n('cond', 'condition', 1000, 100, { label: 'Any high-risk accounts?', condition: `(${aiJson('ai')}.high_risk || []).length > 0` }),
        n('approval', 'human_approval', 1250, 100, { label: 'Approve churn alert', message: 'Approve alerting the account managers and adding this to your Churn watch sheet?\n\n{{ parse.result.summary }}', expiresInMinutes: 1440 }),
        n('slack', 'slack_message', 1500, 0, { label: 'Alert account managers', channel: '#account-management', text: 'Churn warning: {{ parse.result.summary }}', credentialId: '' }),
        sheetAppend('task', 1500, 200, 'Add to Churn watch sheet', 'Churn watch!A:B', ['{{ parse.result.summary }}', 'To follow up']),
      ],
      edges: [
        e('e1', 'start', 'usage'),
        e('e2', 'start', 'payments'),
        e('e3', 'usage', 'ai'),
        e('e4', 'payments', 'ai'),
        e('e5', 'ai', 'parse'),
        e('e6', 'parse', 'cond'),
        e('e7', 'cond', 'approval', 'true'),
        e('e8', 'approval', 'slack'),
        e('e9', 'approval', 'task'),
      ],
      variables: [],
    },
  },
  // ── Batch C (Commit 26) — 4 content/support premium templates ────────

  {
    id: 'multi-channel-content-atomization',
    name: 'Multi-channel content atomization (v2)',
    description: 'Webhook → guardrail (non-empty check) → AI extracts insights → retrieves brand voice → routes to LinkedIn/X/email → drafts + fetches a visual → approve/reject loop (rejected → re-draft with feedback, max 3 iterations) → Data Store insert (status: approved) → publish via connector → Data Store update (status: published). onError → Slack alert.',
    category: 'Marketing',
    sampleInput: { title: 'Launch recap', transcript: 'We shipped three features this quarter...', channel: 'twitter' },
    premium: true,
    definition: {
      nodes: [
        // ── Trigger & Guardrail ──────────────────────────────────
        n('webhook', 'webhook_trigger', 0, 100, { label: 'New content webhook', method: 'POST', path: 'content' }),
        n('guard', 'condition', 250, 100, { label: 'Non-empty guard', condition: 'String($["webhook"].trigger.title).trim().length > 0 && String($["webhook"].trigger.transcript).trim().length > 0' }),

        // ── Extraction & Context ────────────────────────────────
        n('ai-extract', 'ai_agent', 500, 100, { label: 'Extract key insights', provider: 'openai', model: 'gpt-4o-mini', systemPrompt: 'Extract 3 to 5 key insights from the title and transcript. Use only what is in it. Reply with ONLY JSON: {"insights": string[], "summary": string}.', userMessage: 'Content:\n{{ webhook.trigger }}', maxTokens: 500, temperature: 0.3, credentialId: '' }),
        n('voice', 'rag_query', 750, 100, { label: 'Retrieve brand voice', query: 'Brand style guide and top five example social posts. Match tone, sentence length, and formatting.', tags: ['brand-voice'], topK: 5, minScore: 0.25 }),
        n('router', 'router', 1000, 100, { label: 'Route to channel', expression: labelIn('$["webhook"].trigger.channel', ['linkedin', 'twitter', 'email'], 'linkedin'), defaultRoute: 'linkedin', routes: 'linkedin,twitter,email' }),

        // ── LinkedIn branch ──────────────────────────────────────
        n('linkedin', 'ai_agent', 1250, -100, { label: 'Draft LinkedIn post', provider: 'openai', model: 'gpt-4o-mini', systemPrompt: 'Write a 200-word LinkedIn post from the key insights. Hook, 3 main points, call to action. Match the brand voice examples. Avoid clichés (delve, game-changer, unlock, skyrocket). Use at most 2 hashtags.\n\n', userMessage: 'Brand voice:\n{{ voice.answer }}\n\nTitle: {{ webhook.trigger.title }}\n\nKey insights:\n{{ ai-extract.response }}', maxTokens: 300, temperature: 0.5, credentialId: '' }),
        n('approve-li', 'human_approval', 1500, -100, { label: 'Approve LinkedIn draft', message: 'Approve this LinkedIn draft?\n\n{{ linkedin.response }}', expiresInMinutes: 1440, maxIterations: 3 }),
        n('store-li', 'data_store', 1750, -100, { label: 'Data Store: Insert (approved)', operation: 'add', storeName: 'Content queue', value: { Title: '{{ webhook.trigger.title }}', Channel: 'LinkedIn', Draft: '{{ linkedin.response }}', Status: 'approved' } }),
        n('publish-li', 'integration_action', 2000, -100, { label: 'Publish to LinkedIn', integration: 'linkedin', operation: 'create_post', credentialId: '', input: { text: '{{ linkedin.response }}' } }),
        n('mark-li', 'data_store', 2250, -100, { label: 'Data Store: Update (published)', operation: 'update', storeName: 'Content queue', key: '{{ store-li.key }}', value: { Status: 'published' } }),

        // ── X (Twitter) branch ───────────────────────────────────
        n('twitter', 'ai_agent', 1250, 100, { label: 'Draft X thread', provider: 'openai', model: 'gpt-4o-mini', systemPrompt: 'Write a 5-post X thread from the key insights. Each post under 280 chars. Hook first. Match the brand voice. Avoid clichés. Use at most 1 hashtag per post.\n\n', userMessage: 'Brand voice:\n{{ voice.answer }}\n\nTitle: {{ webhook.trigger.title }}\n\nKey insights:\n{{ ai-extract.response }}', maxTokens: 400, temperature: 0.5, credentialId: '' }),
        n('approve-x', 'human_approval', 1500, 100, { label: 'Approve X draft', message: 'Approve this X thread?\n\n{{ twitter.response }}', expiresInMinutes: 1440, maxIterations: 3 }),
        n('store-x', 'data_store', 1750, 100, { label: 'Data Store: Insert (approved)', operation: 'add', storeName: 'Content queue', value: { Title: '{{ webhook.trigger.title }}', Channel: 'X', Draft: '{{ twitter.response }}', Status: 'approved' } }),
        n('publish-x', 'integration_action', 2000, 100, { label: 'Publish to X', integration: 'twitter', operation: 'create_tweet', credentialId: '', input: { text: '{{ twitter.response }}' } }),
        n('mark-x', 'data_store', 2250, 100, { label: 'Data Store: Update (published)', operation: 'update', storeName: 'Content queue', key: '{{ store-x.key }}', value: { Status: 'published' } }),

        // ── Email branch ─────────────────────────────────────────
        n('email-digest', 'ai_agent', 1250, 300, { label: 'Draft email newsletter', provider: 'openai', model: 'gpt-4o-mini', systemPrompt: 'Write a short email newsletter from the key insights: subject line, intro, 3 short sections, sign-off. Match the brand voice. Avoid clichés.\n\n', userMessage: 'Brand voice:\n{{ voice.answer }}\n\nTitle: {{ webhook.trigger.title }}\n\nKey insights:\n{{ ai-extract.response }}', maxTokens: 500, temperature: 0.4, credentialId: '' }),
        n('approve-em', 'human_approval', 1500, 300, { label: 'Approve email draft', message: 'Approve this email draft?\n\n{{ email-digest.response }}', expiresInMinutes: 1440, maxIterations: 3 }),
        n('store-em', 'data_store', 1750, 300, { label: 'Data Store: Insert (approved)', operation: 'add', storeName: 'Content queue', value: { Title: '{{ webhook.trigger.title }}', Channel: 'email', Draft: '{{ email-digest.response }}', Status: 'approved' } }),
        n('publish-em', 'gmail_send', 2000, 300, { label: 'Send via Gmail', to: '', subject: '{{ webhook.trigger.title }}', body: '{{ email-digest.response }}', credentialId: '' }),
        n('mark-em', 'data_store', 2250, 300, { label: 'Data Store: Update (published)', operation: 'update', storeName: 'Content queue', key: '{{ store-em.key }}', value: { Status: 'published' } }),

        // ── Error handling ────────────────────────────────────────
        n('fail-alert', 'slack_message', 2500, 100, { label: 'Slack failure alert', channel: '#alerts', text: 'Content atomization failed: {{ $error.message }}', credentialId: '' }),
      ],
      edges: [
        // Trigger & guardrail
        e('e0', 'webhook', 'guard'),
        e('e1', 'guard', 'ai-extract', 'true'),

        // Extraction & context
        e('e2', 'ai-extract', 'voice'),
        e('e2b', 'voice', 'router'),

        // LinkedIn branch — draft → approve → store → publish → mark published
        e('r0', 'router', 'linkedin', 'linkedin'),
        e('a0', 'linkedin', 'approve-li'),
        e('li-approve', 'approve-li', 'store-li', 'approved'),
        e('li-store', 'store-li', 'publish-li'),
        e('li-publish', 'publish-li', 'mark-li'),
        // LinkedIn rejected → loop back to drafting LLM with feedback
        // (Note: the DAG validator allows this as a revision loop via the 'rejected' handle.
        // The runtime enforces maxIterations=3 to prevent infinite loops.)
        // We omit the back-edge from the template definition to keep the topological
        // simulation working; the operator connects it manually after inserting the template.
        // e('li-reject', 'approve-li', 'linkedin', 'rejected'),

        // X branch
        e('r1', 'router', 'twitter', 'twitter'),
        e('a1', 'twitter', 'approve-x'),
        e('x-approve', 'approve-x', 'store-x', 'approved'),
        e('x-store', 'store-x', 'publish-x'),
        e('x-publish', 'publish-x', 'mark-x'),
        // X rejected → loop back (operator connects after insert)
        // e('x-reject', 'approve-x', 'twitter', 'rejected'),

        // Email branch
        e('r2', 'router', 'email-digest', 'email'),
        e('a2', 'email-digest', 'approve-em'),
        e('em-approve', 'approve-em', 'store-em', 'approved'),
        e('em-store', 'store-em', 'publish-em'),
        e('em-publish', 'publish-em', 'mark-em'),
        // Email rejected → loop back (operator connects after insert)
        // e('em-reject', 'approve-em', 'email-digest', 'rejected'),

        // Error handling — onError ports from AI + publishing nodes → Slack
        e('err-extract', 'ai-extract', 'fail-alert', 'error'),
        e('err-li', 'publish-li', 'fail-alert', 'error'),
        e('err-x', 'publish-x', 'fail-alert', 'error'),
        e('err-em', 'publish-em', 'fail-alert', 'error'),
      ],
      variables: [],
    },
  },
  {
    id: 'seo-competitor-intelligence',
    name: 'SEO & competitor intelligence monitor',
    description: 'Scheduled weekly run (off until you enable it) → fetches up to three competitor pages (you enter the page addresses) → reads last week\'s notes from your Competitor log sheet → AI summarizes pricing, features and messaging and what changed → you approve → emails the report and adds this week\'s summary to the log.',
    category: 'Marketing',
    sampleInput: {},
    premium: true,
    definition: {
      nodes: [
        n('start', 'schedule_trigger', 0, 100, { label: 'Weekly competitor scan', cron: '0 8 * * 1', timezone: 'UTC', enabled: false }),
        n('scrape-a', 'http_request', 250, 0, { label: 'Fetch competitor A page', method: 'GET', url: '', headers: {}, body: '' }),
        n('scrape-b', 'http_request', 250, 100, { label: 'Fetch competitor B page', method: 'GET', url: '', headers: {}, body: '' }),
        n('scrape-c', 'http_request', 250, 200, { label: 'Fetch competitor C page', method: 'GET', url: '', headers: {}, body: '' }),
        sheetRead('history', 500, 100, 'Read last weeks notes', 'Competitor log!A1:C60', 60),
        n('ai', 'ai_agent', 750, 100, { label: 'Diff + summarize shifts', provider: 'openai', model: 'gpt-4o-mini', systemPrompt: 'You are a competitive intelligence analyst. EDIT THESE INSTRUCTIONS to name your competitors and what you care about.\n\n- Each page below is raw page content. Ignore scripts, menus and markup. If a page is empty or blocked, say so instead of guessing.\n- For each competitor, note pricing, key features and the main message.\n- Compare with the earlier notes from the Competitor log and call out what changed. If there are no earlier notes, say this is the first scan.\n- Finish with a 4 bullet executive summary. Use only what is on the pages.', userMessage: 'Competitor A:\n{{ scrape-a.data }}\n\nCompetitor B:\n{{ scrape-b.data }}\n\nCompetitor C:\n{{ scrape-c.data }}\n\nEarlier notes (from the spreadsheet):\n{{ history.records }}', maxTokens: 700, temperature: 0.2, credentialId: '' }),
        n('approval', 'human_approval', 1000, 100, { label: 'Approve report', message: 'Approve emailing this competitor report and saving it to your Competitor log?\n\n{{ ai.response }}', expiresInMinutes: 1440 }),
        n('email', 'gmail_send', 1250, 100, { label: 'Send executive report', to: '', subject: 'Weekly competitor intelligence report', body: '{{ ai.response }}', credentialId: '' }),
        sheetAppend('log', 1500, 100, 'Add to Competitor log', 'Competitor log!A:B', ['{{ ai.response }}', 'Report sent']),
      ],
      edges: [
        e('e1', 'start', 'scrape-a'),
        e('e2', 'start', 'scrape-b'),
        e('e3', 'start', 'scrape-c'),
        e('e4', 'scrape-a', 'history'),
        e('e5', 'scrape-b', 'history'),
        e('e6', 'scrape-c', 'history'),
        e('e7', 'history', 'ai'),
        e('e8', 'ai', 'approval'),
        e('e9', 'approval', 'email'),
        e('e10', 'email', 'log'),
      ],
      variables: [],
    },
  },
  {
    id: 'smart-ticket-triage-escalation',
    name: 'Smart ticket triage & dynamic escalation',
    description: 'Zendesk ticket webhook (with "ticket_id", "email", "subject" and "body" fields) → reads your VIP customers sheet → AI rates sentiment and category → routes to a docs answer, a standard reply or a tier-3 escalation → every route waits for your approval, then goes to your Ticket queue sheet and is added to the Zendesk ticket as an internal note with tags (escalations also set the priority to high and alert Slack). Nothing is sent to the customer by the workflow: only agents see the notes.',
    category: 'Support',
    sampleInput: { ticket_id: 1234, email: 'ana@example.com', subject: 'Where is my invoice?', body: 'How do I download last month\'s invoice?' },
    premium: true,
    definition: {
      nodes: [
        n('webhook', 'webhook_trigger', 0, 150, { label: 'Support ticket webhook (Zendesk/Intercom)', method: 'POST', path: 'ticket' }),
        sheetRead('vips', 250, 150, 'Read your VIP customers', 'VIP customers!A1:B500', 500),
        n('ai', 'ai_agent', 500, 150, { label: 'Sentiment + classify', provider: 'openai', model: 'gpt-4o-mini', systemPrompt: 'You triage support tickets. EDIT THESE INSTRUCTIONS to match your support policy.\n\n- sentiment is positive, neutral, frustrated or angry, judged from the customer\'s own words.\n- category is bug, billing, feature_request or question.\n- is_vip is true only if the customer\'s email is in the VIP customers sheet. Do not guess.\n\nReply with ONLY JSON, no other text: {"sentiment": "positive" | "neutral" | "frustrated" | "angry", "category": "bug" | "billing" | "feature_request" | "question", "is_vip": true | false}', userMessage: 'Support ticket:\n{{ webhook.trigger }}\n\nVIP customers (from the spreadsheet):\n{{ vips.records }}', maxTokens: 100, temperature: 0.1, credentialId: '' }),
        n('parse', 'mapper', 750, 150, { label: 'Read the rating', input: aiJson('ai'), mapping: '{"sentiment": "sentiment", "category": "category", "is_vip": "is_vip"}' }),
        n('router', 'router', 1000, 150, { label: 'Route by classification', expression: `${aiJson('ai')}.is_vip === true || ['frustrated', 'angry'].includes(String(${aiJson('ai')}.sentiment).toLowerCase()) ? 'escalate' : String(${aiJson('ai')}.category).toLowerCase() === 'question' ? 'docs' : 'standard'`, defaultRoute: 'docs', routes: 'docs,standard,escalate' }),
        n('docs', 'rag_query', 1250, 0, { label: 'Answer from your docs', query: '{{ webhook.trigger.body }}', topK: 3, minScore: 0.5, model: 'gpt-4o-mini' }),
        n('approve-docs', 'human_approval', 1500, 0, { label: 'Approve docs answer', message: 'Approve adding this docs answer to your Ticket queue for the agent to send?\n\nTicket: {{ webhook.trigger.subject }} ({{ webhook.trigger.email }})\n\n{{ docs.answer }}', expiresInMinutes: 240 }),
        sheetAppend('queue-docs', 1750, 0, 'Add to Ticket queue', 'Ticket queue!A:F', ['{{ webhook.trigger.subject }}', '{{ webhook.trigger.email }}', '{{ parse.result.category }}', '{{ parse.result.sentiment }}', 'Docs answer: {{ docs.answer }}', 'Ready for agent']),
        n('note-docs', 'zendesk_ticket', 2000, 0, { label: 'Add docs answer as internal note', operation: 'internal_note', credentialId: '', subdomain: '', ticketId: '{{ webhook.trigger.ticket_id }}', body: 'AI draft (docs): {{ docs.answer }}', tags: 'ai_triaged' }),
        n('standard', 'ai_agent', 1250, 150, { label: 'Draft standard reply', provider: 'openai', model: 'gpt-4o-mini', systemPrompt: 'Draft a friendly reply to the customer that acknowledges their question and explains the next step. EDIT THESE INSTRUCTIONS to match your tone. Do not promise refunds, dates or fixes you were not given. Brief, plain text.', userMessage: 'Support ticket:\n{{ webhook.trigger }}', maxTokens: 250, temperature: 0.4, credentialId: '' }),
        n('approve-std', 'human_approval', 1500, 150, { label: 'Approve standard reply', message: 'Approve adding this draft to your Ticket queue for the agent to send?\n\nTicket: {{ webhook.trigger.subject }} ({{ webhook.trigger.email }})\n\n{{ standard.response }}', expiresInMinutes: 240 }),
        sheetAppend('queue-std', 1750, 150, 'Add to Ticket queue', 'Ticket queue!A:F', ['{{ webhook.trigger.subject }}', '{{ webhook.trigger.email }}', '{{ parse.result.category }}', '{{ parse.result.sentiment }}', 'Draft: {{ standard.response }}', 'Ready for agent']),
        n('note-std', 'zendesk_ticket', 2000, 150, { label: 'Add draft reply as internal note', operation: 'internal_note', credentialId: '', subdomain: '', ticketId: '{{ webhook.trigger.ticket_id }}', body: 'AI draft reply: {{ standard.response }}', tags: 'ai_triaged' }),
        n('escalate-approval', 'human_approval', 1250, 300, { label: 'Approve tier-3 escalation', message: 'A frustrated or VIP ticket needs a human. Approve alerting tier-3 support?\n\nTicket: {{ webhook.trigger.subject }} ({{ webhook.trigger.email }})\n{{ parse.result.sentiment }}, {{ parse.result.category }}, VIP: {{ parse.result.is_vip }}\n\n{{ webhook.trigger.body }}', expiresInMinutes: 60 }),
        n('slack', 'slack_message', 1500, 250, { label: 'Notify tier-3 team', channel: '#support-tier3', text: 'Ticket needs escalation: {{ webhook.trigger.subject }} from {{ webhook.trigger.email }} ({{ parse.result.sentiment }}, {{ parse.result.category }}, VIP: {{ parse.result.is_vip }}).', credentialId: '' }),
        sheetAppend('queue-esc', 1500, 350, 'Add to Ticket queue', 'Ticket queue!A:F', ['{{ webhook.trigger.subject }}', '{{ webhook.trigger.email }}', '{{ parse.result.category }}', '{{ parse.result.sentiment }}', 'Escalated to tier 3', 'Escalated']),
        n('note-esc', 'zendesk_ticket', 1750, 450, { label: 'Flag ticket as escalated', operation: 'internal_note', credentialId: '', subdomain: '', ticketId: '{{ webhook.trigger.ticket_id }}', body: 'Escalated by AI triage: {{ parse.result.sentiment }}, {{ parse.result.category }}, VIP: {{ parse.result.is_vip }}', tags: 'ai_triaged, escalated', priority: 'high' }),
      ],
      edges: [
        e('e1', 'webhook', 'vips'),
        e('e2', 'vips', 'ai'),
        e('e3', 'ai', 'parse'),
        e('e4', 'parse', 'router'),
        e('e5', 'router', 'docs', 'docs'),
        e('e6', 'docs', 'approve-docs'),
        e('e7', 'approve-docs', 'queue-docs'),
        e('e8', 'router', 'standard', 'standard'),
        e('e9', 'standard', 'approve-std'),
        e('e10', 'approve-std', 'queue-std'),
        e('e11', 'router', 'escalate-approval', 'escalate'),
        e('e12', 'escalate-approval', 'slack'),
        e('e13', 'escalate-approval', 'queue-esc'),
        e('e14', 'approve-docs', 'note-docs'),
        e('e15', 'approve-std', 'note-std'),
        e('e16', 'escalate-approval', 'note-esc'),
      ],
      variables: [],
    },
  },
  {
    id: 'knowledge-base-auto-updater',
    name: 'Knowledge base update proposals',
    description: 'Resolved Slack thread or closed issue webhook (with "title" and "resolution") → reads your KB proposals sheet → AI writes an FAQ entry and skips it if the question is already covered → you approve → adds the entry to your KB proposals sheet for your docs owner to publish.',
    category: 'Support',
    sampleInput: { title: 'Login loop on Safari', resolution: 'Cleared cookies and updated to v2.3' },
    premium: true,
    definition: {
      nodes: [
        n('webhook', 'webhook_trigger', 0, 100, { label: 'Resolved thread webhook', method: 'POST', path: 'resolved' }),
        sheetRead('existing', 250, 100, 'Read your KB proposals', 'KB proposals!A1:E500', 500),
        n('ai', 'ai_agent', 500, 100, { label: 'Synthesize resolution', provider: 'openai', model: 'gpt-4o-mini', systemPrompt: 'You turn resolved support threads into FAQ entries. EDIT THESE INSTRUCTIONS to match your docs style.\n\n- Write one entry: a clear customer-style question, a short step-by-step answer, and related links only if they appear in the thread.\n- Use only what the thread says. Do not invent steps, versions or links.\n- duplicate is true when the existing proposals already answer the same question.\n\nReply with ONLY JSON, no other text: {"question": string, "answer": string, "related": string, "duplicate": true | false}', userMessage: 'Resolved thread or issue:\n{{ webhook.trigger }}\n\nExisting proposals (from the spreadsheet):\n{{ existing.records }}', maxTokens: 600, temperature: 0.2, credentialId: '' }),
        n('parse', 'mapper', 750, 100, { label: 'Read the entry', input: aiJson('ai'), mapping: '{"question": "question", "answer": "answer", "related": "related", "duplicate": "duplicate"}' }),
        n('cond', 'condition', 1000, 100, { label: 'New question?', condition: 'String($["parse"].result.duplicate) !== \'true\'' }),
        n('approval', 'human_approval', 1250, 100, { label: 'Approve KB entry', message: 'Approve adding this FAQ entry to your KB proposals sheet?\n\nQ: {{ parse.result.question }}\n\n{{ parse.result.answer }}\n\n{{ parse.result.related }}', expiresInMinutes: 1440 }),
        sheetAppend('proposal', 1500, 100, 'Add to KB proposals sheet', 'KB proposals!A:E', ['{{ webhook.trigger.title }}', '{{ parse.result.question }}', '{{ parse.result.answer }}', '{{ parse.result.related }}', 'Proposed']),
      ],
      edges: [
        e('e1', 'webhook', 'existing'),
        e('e2', 'existing', 'ai'),
        e('e3', 'ai', 'parse'),
        e('e4', 'parse', 'cond'),
        e('e5', 'cond', 'approval', 'true'),
        e('e6', 'approval', 'proposal'),
      ],
      variables: [],
    },
  },
  // ── Batch D (Commit 27) — 4 premium e-commerce templates ────────────

  {
    id: 'abandoned-cart-recovery',
    name: 'Abandoned cart recovery',
    description: 'Cart-abandoned webhook (with the customer\'s "email") → reads your Offer sheet and Do not email list → AI writes the recovery email using your real discount code, and skips people on the list → you approve → sends it and logs it in your Recovery log sheet.',
    category: 'E-commerce',
    sampleInput: { email: 'ana@example.com', name: 'Ana', items: [{ title: 'Trail shoes', price: 89 }] },
    premium: true,
    definition: {
      nodes: [
        n('webhook', 'webhook_trigger', 0, 100, { label: 'Cart abandoned webhook (Shopify)', method: 'POST', path: 'cart-abandoned' }),
        sheetRead('offer', 250, 0, 'Read your current offer', 'Offer!A1:C10', 10),
        sheetRead('suppress', 250, 200, 'Read your Do not email list', 'Do not email!A1:A5000', 5000),
        n('ai', 'ai_agent', 500, 100, { label: 'Write personalized recovery email', provider: 'openai', model: 'gpt-4o-mini', systemPrompt: 'You write cart-recovery emails for an online store. EDIT THESE INSTRUCTIONS to match your brand voice.\n\n- If the customer\'s email is on the Do not email list, reply with send set to false and empty subject and body.\n- Otherwise write a warm, short email (120 words at most) that names the specific items left in the cart.\n- Use ONLY the discount code and terms from the Offer sheet, exactly as written. If the sheet has no offer, do not mention a discount. Never invent a code.\n- Plain text, no placeholders.\n\nReply with ONLY JSON, no other text: {"send": true | false, "subject": string, "body": string}', userMessage: 'Abandoned cart:\n{{ webhook.trigger }}\n\nOffer (from the spreadsheet):\n{{ offer.records }}\n\nDo not email list (from the spreadsheet):\n{{ suppress.records }}', maxTokens: 400, temperature: 0.4, credentialId: '' }),
        n('parse', 'mapper', 750, 100, { label: 'Read the email', input: aiJson('ai'), mapping: '{"send": "send", "subject": "subject", "body": "body"}' }),
        n('cond', 'condition', 1000, 100, { label: 'Okay to email?', condition: 'String($["parse"].result.send) === \'true\'' }),
        n('approval', 'human_approval', 1250, 100, { label: 'Approve recovery email', message: 'Approve sending this cart-recovery email to {{ webhook.trigger.email }}?\n\nSubject: {{ parse.result.subject }}\n\n{{ parse.result.body }}', expiresInMinutes: 240 }),
        n('email', 'gmail_send', 1500, 100, { label: 'Send recovery email', to: '{{ webhook.trigger.email }}', subject: '{{ parse.result.subject }}', body: '{{ parse.result.body }}', credentialId: '' }),
        sheetAppend('log', 1750, 100, 'Log in Recovery log sheet', 'Recovery log!A:C', ['{{ webhook.trigger.email }}', '{{ parse.result.subject }}', 'Sent']),
      ],
      edges: [
        e('e1', 'webhook', 'offer'),
        e('e2', 'offer', 'suppress'),
        e('e3', 'suppress', 'ai'),
        e('e4', 'ai', 'parse'),
        e('e5', 'parse', 'cond'),
        e('e6', 'cond', 'approval', 'true'),
        e('e7', 'approval', 'email'),
        e('e8', 'email', 'log'),
      ],
      variables: [],
    },
  },
  {
    id: 'order-fraud-preflight',
    name: 'Order fraud pre-flight',
    description: 'New order webhook → reads your order history sheet → AI checks fraud signals → low-risk orders are logged as cleared in your Orders cleared sheet automatically, high-risk orders wait for your approval, then alert Slack and go to your Orders held sheet. The workflow does not ship or cancel anything.',
    category: 'E-commerce',
    sampleInput: { order_id: 'A-1001', total: 129, billing_country: 'US', shipping_country: 'US', email: 'ana@example.com' },
    premium: true,
    definition: {
      nodes: [
        n('webhook', 'webhook_trigger', 0, 100, { label: 'New order webhook (Shopify/Woo)', method: 'POST', path: 'new-order' }),
        sheetRead('history', 250, 100, 'Read your order history', 'Order history!A1:G2000', 2000),
        n('ai', 'ai_agent', 500, 100, { label: 'Fraud signal check', provider: 'openai', model: 'gpt-4o-mini', systemPrompt: 'You screen new online orders for fraud. EDIT THESE INSTRUCTIONS to match your store.\n\n- Compare the order with the order history: repeat customer, many orders from the same email in a short time, and the usual countries and order sizes.\n- Look for a billing and shipping country mismatch, a high value first order, and throwaway or odd looking email addresses.\n- Use only the data given. A first time customer is not suspicious by itself.\n\nReply with ONLY JSON, no other text: {"risk": "low" | "medium" | "high", "reasons": string}', userMessage: 'New order:\n{{ webhook.trigger }}\n\nOrder history (from the spreadsheet):\n{{ history.records }}', maxTokens: 200, temperature: 0.1, credentialId: '' }),
        n('parse', 'mapper', 750, 100, { label: 'Read the risk', input: aiJson('ai'), mapping: '{"risk": "risk", "reasons": "reasons"}' }),
        n('cond', 'condition', 1000, 100, { label: 'Low-risk order?', condition: 'String($["parse"].result.risk).toLowerCase() === \'low\'' }),
        sheetAppend('cleared', 1250, 0, 'Log as cleared', 'Orders cleared!A:F', ['{{ webhook.trigger.order_id }}', '{{ webhook.trigger.email }}', '{{ webhook.trigger.total }}', '{{ parse.result.risk }}', '{{ parse.result.reasons }}', 'Cleared']),
        n('review-approval', 'human_approval', 1250, 200, { label: 'Approve hold for manual review', message: 'This order looks risky. Approve alerting the fraud team and recording it as held?\n\nOrder {{ webhook.trigger.order_id }} for {{ webhook.trigger.total }} ({{ webhook.trigger.email }})\nRisk {{ parse.result.risk }}: {{ parse.result.reasons }}', expiresInMinutes: 240 }),
        n('alert', 'slack_message', 1500, 150, { label: 'Alert fraud team', channel: '#fraud-review', text: 'Order held for review: {{ webhook.trigger.order_id }} for {{ webhook.trigger.total }}.\nRisk {{ parse.result.risk }}: {{ parse.result.reasons }}', credentialId: '' }),
        sheetAppend('held', 1500, 250, 'Log as held', 'Orders held!A:F', ['{{ webhook.trigger.order_id }}', '{{ webhook.trigger.email }}', '{{ webhook.trigger.total }}', '{{ parse.result.risk }}', '{{ parse.result.reasons }}', 'Held for review']),
      ],
      edges: [
        e('e1', 'webhook', 'history'),
        e('e2', 'history', 'ai'),
        e('e3', 'ai', 'parse'),
        e('e4', 'parse', 'cond'),
        e('e5', 'cond', 'cleared', 'true'),
        e('e6', 'cond', 'review-approval', 'false'),
        e('e7', 'review-approval', 'alert'),
        e('e8', 'review-approval', 'held'),
      ],
      variables: [],
    },
  },
  {
    id: 'product-review-summarization',
    name: 'Product review summarization',
    description: 'Reads the reviews in your sheet (put the reviews to summarize on one tab) → AI summarizes sentiment and top issues → you approve → posts the digest to Slack and emails the store manager. Run it daily from the workflow schedule.',
    category: 'E-commerce',
    sampleInput: {},
    premium: true,
    definition: {
      nodes: [
        n('start', 'schedule_trigger', 0, 100, { label: 'Daily review digest', cron: '0 8 * * *', timezone: 'UTC', enabled: false }),
        sheetRead('reviews', 250, 100, 'Read your reviews', 'Reviews!A1:F500', 200),
        n('ai', 'ai_agent', 500, 100, { label: 'Summarize sentiment + issues', provider: 'openai', model: 'gpt-4o-mini', systemPrompt: 'You summarize product reviews for a store team. EDIT THESE INSTRUCTIONS to match what your team needs.\n\n- Give overall sentiment in one line.\n- List the top 3 issues customers mention, most common first.\n- Point out any 1-star review that needs a reply, with the reviewer and product if given.\n- 6 bullets at most. Use only what is in the reviews.\n- If there are no reviews, reply exactly: No new reviews.', userMessage: 'Reviews (from the spreadsheet):\n{{ reviews.records }}', maxTokens: 300, temperature: 0.2, credentialId: '' }),
        n('approval', 'human_approval', 750, 100, { label: 'Approve digest', message: 'Approve posting this review digest to Slack and emailing the store manager?\n\n{{ ai.response }}', expiresInMinutes: 1440 }),
        n('slack', 'slack_message', 1000, 0, { label: 'Post to #reviews', channel: '#reviews', text: '{{ ai.response }}', credentialId: '' }),
        n('email', 'gmail_send', 1000, 200, { label: 'Email store manager', to: '', subject: 'Daily product review digest', body: '{{ ai.response }}', credentialId: '' }),
      ],
      edges: [
        e('e1', 'start', 'reviews'),
        e('e2', 'reviews', 'ai'),
        e('e3', 'ai', 'approval'),
        e('e4', 'approval', 'slack'),
        e('e5', 'approval', 'email'),
      ],
      variables: [],
    },
  },
  {
    id: 'low-inventory-alert',
    name: 'Low-inventory prediction alert',
    description: 'Scheduled daily run (off until you enable it) → reads your Inventory sheet (SKU, stock, recent sales) → AI predicts which SKUs run out within 7 days → if any are critical, you approve, then the buyer is alerted in Slack and it is logged in your Stock alerts sheet. The AI does the arithmetic, so spot-check the first runs.',
    category: 'E-commerce',
    sampleInput: {},
    premium: true,
    definition: {
      nodes: [
        n('start', 'schedule_trigger', 0, 100, { label: 'Daily inventory check', cron: '0 7 * * *', timezone: 'UTC', enabled: false }),
        sheetRead('inventory', 250, 100, 'Read your inventory', 'Inventory!A1:H1000', 1000),
        n('ai', 'ai_agent', 500, 100, { label: 'Predict 7-day stockout risk', provider: 'openai', model: 'gpt-4o-mini', systemPrompt: 'You forecast stockouts for an online store. EDIT THESE INSTRUCTIONS to match your sheet columns and lead times.\n\n- Each row is a SKU with its current stock and its recent sales. Work out units per day from the sales columns.\n- days_until_out is current stock divided by units per day, rounded down. critical means 7 days or fewer. warning means 8 to 14 days.\n- Skip SKUs with no sales. Use only the rows given and calculate carefully.\n- summary is one or two plain sentences naming the critical SKUs and how many days they have left, or "No critical stockouts." if there are none.\n\nReply with ONLY JSON, no other text: {"critical_skus": [{"sku": string, "days_until_out": number, "current_stock": number}], "warning_skus": [{"sku": string, "days_until_out": number, "current_stock": number}], "summary": string}', userMessage: 'Inventory rows (from the spreadsheet):\n{{ inventory.records }}', maxTokens: 700, temperature: 0, credentialId: '' }),
        n('parse', 'mapper', 750, 100, { label: 'Read the forecast', input: aiJson('ai'), mapping: '{"summary": "summary"}' }),
        n('cond', 'condition', 1000, 100, { label: 'Any critical SKUs?', condition: `(${aiJson('ai')}.critical_skus || []).length > 0` }),
        n('approval', 'human_approval', 1250, 100, { label: 'Approve buyer alert', message: 'Approve alerting the buyer about critical stockout risks?\n\n{{ parse.result.summary }}', expiresInMinutes: 60 }),
        n('slack', 'slack_message', 1500, 0, { label: 'Alert buyer', channel: '#procurement', text: 'Critical stockout risk: {{ parse.result.summary }}', credentialId: '' }),
        sheetAppend('log', 1500, 200, 'Log in Stock alerts sheet', 'Stock alerts!A:B', ['{{ parse.result.summary }}', 'Buyer alerted']),
      ],
      edges: [
        e('e1', 'start', 'inventory'),
        e('e2', 'inventory', 'ai'),
        e('e3', 'ai', 'parse'),
        e('e4', 'parse', 'cond'),
        e('e5', 'cond', 'approval', 'true'),
        e('e6', 'approval', 'slack'),
        e('e7', 'approval', 'log'),
      ],
      variables: [],
    },
  },
  // ── Batch E (Commit 28) — 4 premium HR & recruiting templates ───────

  {
    id: 'ai-resume-screening-ranking',
    name: 'AI resume screening & ranking',
    description: 'Application webhook (with "name", "email", "job_title" and "resume_text") → reads your Job descriptions sheet → AI scores fit against the role\'s requirements and summarizes skills → a recruiter approves → adds the candidate to your Candidates sheet. The AI ranks, a person decides: it never rejects anyone.',
    category: 'HR',
    sampleInput: { name: 'Ana', email: 'ana@example.com', job_title: 'Senior backend engineer', resume_text: '5 years of backend engineering with Go and Postgres' },
    premium: true,
    definition: {
      nodes: [
        n('webhook', 'webhook_trigger', 0, 100, { label: 'Application submitted webhook', method: 'POST', path: 'application' }),
        sheetRead('jobs', 250, 100, 'Read your Job descriptions', 'Job descriptions!A1:D50', 50),
        n('ai', 'ai_agent', 500, 100, { label: 'Extract skills + rank', provider: 'openai', model: 'gpt-4o-mini', systemPrompt: 'You screen job applications for a recruiter. EDIT THESE INSTRUCTIONS to match your hiring bar.\n\n- Find the role in the Job descriptions sheet that matches the applicant\'s job_title and judge the resume ONLY against its requirements and must-haves.\n- Score fit from 0 to 100. List the top skills that match the role. Write a 2 sentence assessment that cites evidence from the resume.\n- Do not use or infer name, gender, age, ethnicity, nationality, religion, disability, marital status, photo or address. They must not affect the score.\n- If the role is not in the sheet or the resume is missing, set score to 0 and say why in the assessment.\n\nReply with ONLY JSON, no other text: {"score": number, "skills": string, "assessment": string}', userMessage: 'Application:\n{{ webhook.trigger }}\n\nJob descriptions (from the spreadsheet):\n{{ jobs.records }}', maxTokens: 350, temperature: 0.1, credentialId: '' }),
        n('parse', 'mapper', 750, 100, { label: 'Read the score', input: aiJson('ai'), mapping: '{"score": "score", "skills": "skills", "assessment": "assessment"}' }),
        n('approval', 'human_approval', 1000, 100, { label: 'Recruiter review', message: 'Review this AI screening and approve adding the candidate to your Candidates sheet.\n\n{{ webhook.trigger.name }} for {{ webhook.trigger.job_title }}\nFit score: {{ parse.result.score }}\nSkills: {{ parse.result.skills }}\n{{ parse.result.assessment }}', expiresInMinutes: 1440 }),
        sheetAppend('candidate', 1250, 100, 'Add to Candidates sheet', 'Candidates!A:G', ['{{ webhook.trigger.name }}', '{{ webhook.trigger.email }}', '{{ webhook.trigger.job_title }}', '{{ parse.result.score }}', '{{ parse.result.skills }}', '{{ parse.result.assessment }}', 'Screened']),
      ],
      edges: [
        e('e1', 'webhook', 'jobs'),
        e('e2', 'jobs', 'ai'),
        e('e3', 'ai', 'parse'),
        e('e4', 'parse', 'approval'),
        e('e5', 'approval', 'candidate'),
      ],
      variables: [],
    },
  },
  {
    id: 'interview-scheduling-automation',
    name: 'Interview scheduling automation',
    description: 'Candidate reply webhook (with "email" and "message") → reads your Interviewer availability sheet (interviewer, date, start, end, timezone) → AI finds the earliest overlap → you approve → creates the Google Calendar event and invites the candidate, emails them a confirmation and logs it in your Interviews sheet. The AI converts the date and time in your sheet into the event time, so check the time shown in the approval before approving. If there is no overlap, the run ends without sending anything.',
    category: 'HR',
    sampleInput: { email: 'ana@example.com', message: 'I can do Tuesday or Thursday afternoon.' },
    premium: true,
    definition: {
      nodes: [
        n('webhook', 'webhook_trigger', 0, 100, { label: 'Candidate availability reply', method: 'POST', path: 'interview-reply' }),
        sheetRead('slots', 250, 100, 'Read interviewer availability', 'Interviewer availability!A1:E200', 200),
        n('ai', 'ai_agent', 500, 100, { label: 'Find best slot', provider: 'openai', model: 'gpt-4o-mini', systemPrompt: 'You schedule interviews. EDIT THESE INSTRUCTIONS to match your process (length, buffers, time zones).\n\n- Read the candidate\'s message and the interviewer availability rows (interviewer, date, start, end, timezone).\n- Pick the earliest 1 hour slot that fits inside an availability row and also inside what the candidate said they can do.\n- Use the dates and times in the sheet exactly as written and keep their timezone. Do not invent slots.\n- If nothing fits, set found to false and leave the other fields empty.\n\nReply with ONLY JSON, no other text: {"found": true | false, "interviewer": string, "start": string, "end": string, "startIso": string, "endIso": string, "when": string}\nstart and end are the date and time as written in the sheet. startIso and endIso are the same moments as ISO 8601 with the UTC offset of the timezone in that row, for example 2026-05-12T14:00:00+01:00. when is a plain sentence like "Tuesday 12 May, 2:00 PM to 3:00 PM (WAT)".', userMessage: 'Candidate reply:\n{{ webhook.trigger }}\n\nInterviewer availability (from the spreadsheet):\n{{ slots.records }}', maxTokens: 250, temperature: 0, credentialId: '' }),
        n('parse', 'mapper', 750, 100, { label: 'Read the slot', input: aiJson('ai'), mapping: '{"found": "found", "interviewer": "interviewer", "start": "start", "end": "end", "startIso": "startIso", "endIso": "endIso", "when": "when"}' }),
        n('cond', 'condition', 1000, 100, { label: 'Slot found?', condition: 'String($["parse"].result.found) === \'true\'' }),
        n('approval', 'human_approval', 1250, 100, { label: 'Approve interview email', message: 'Approve creating this calendar event, inviting {{ webhook.trigger.email }} and emailing them the slot?\n\n{{ parse.result.when }} with {{ parse.result.interviewer }}\nEvent time sent to the calendar: {{ parse.result.startIso }} to {{ parse.result.endIso }}', expiresInMinutes: 240 }),
        n('event', 'calendar_event', 1500, 0, { label: 'Create calendar event', credentialId: '', title: 'Interview with {{ webhook.trigger.email }}', start: '{{ parse.result.startIso }}', end: '{{ parse.result.endIso }}', attendees: '{{ webhook.trigger.email }}', description: 'Interviewer: {{ parse.result.interviewer }}', addMeet: true, sendInvites: true }),
        n('confirm', 'gmail_send', 1500, 200, { label: 'Send confirmation email', to: '{{ webhook.trigger.email }}', subject: 'Your interview is scheduled', body: 'Hello,\n\nYour interview is scheduled for {{ parse.result.when }}.\n\nPlease reply to this email if you need to change it.', credentialId: '' }),
        sheetAppend('log', 1750, 100, 'Log in Interviews sheet', 'Interviews!A:E', ['{{ webhook.trigger.email }}', '{{ parse.result.interviewer }}', '{{ parse.result.start }}', '{{ parse.result.end }}', 'Event created and confirmation sent']),
      ],
      edges: [
        e('e1', 'webhook', 'slots'),
        e('e2', 'slots', 'ai'),
        e('e3', 'ai', 'parse'),
        e('e4', 'parse', 'cond'),
        e('e5', 'cond', 'approval', 'true'),
        e('e6', 'approval', 'confirm'),
        e('e8', 'approval', 'event'),
        e('e7', 'confirm', 'log'),
      ],
      variables: [],
    },
  },
  {
    id: 'onboarding-checklist-generator',
    name: 'Onboarding checklist generator',
    description: 'New hire webhook (with "name", "role", "team" and "seniority") → reads your Onboarding standards sheet → AI builds a role-specific checklist from your own standard tasks → you approve → adds it to your Onboarding tasks sheet and tells People Ops in Slack. One row per hire.',
    category: 'HR',
    sampleInput: { name: 'Ana', role: 'Backend engineer', team: 'Platform', seniority: 'senior' },
    premium: true,
    definition: {
      nodes: [
        n('webhook', 'webhook_trigger', 0, 100, { label: 'New hire webhook (HRIS)', method: 'POST', path: 'new-hire' }),
        sheetRead('standards', 250, 100, 'Read your Onboarding standards', 'Onboarding standards!A1:D100', 100),
        n('ai', 'ai_agent', 500, 100, { label: 'Generate role-specific checklist', provider: 'openai', model: 'gpt-4o-mini', systemPrompt: 'You prepare onboarding checklists for new hires. EDIT THESE INSTRUCTIONS to match how your company onboards.\n\n- Start from the Onboarding standards sheet (tasks for everyone, and for each team or role). Include every standard task that applies to this hire.\n- Add role-specific items only where they clearly follow from the role, team and seniority. Do not invent tools, systems or people that are not in the data.\n- Group into: equipment, accounts, intro meetings, training, and 30/60/90 day milestones.\n- Write a markdown checklist with one task per line. No other text.', userMessage: 'New hire:\n{{ webhook.trigger }}\n\nOnboarding standards (from the spreadsheet):\n{{ standards.records }}', maxTokens: 700, temperature: 0.2, credentialId: '' }),
        n('approval', 'human_approval', 750, 100, { label: 'Approve checklist', message: 'Approve adding this onboarding checklist for {{ webhook.trigger.name }} ({{ webhook.trigger.role }}) to your Onboarding tasks sheet?\n\n{{ ai.response }}', expiresInMinutes: 1440 }),
        sheetAppend('tasks', 1000, 0, 'Add to Onboarding tasks sheet', 'Onboarding tasks!A:E', ['{{ webhook.trigger.name }}', '{{ webhook.trigger.role }}', '{{ webhook.trigger.team }}', '{{ ai.response }}', 'To do']),
        n('slack', 'slack_message', 1000, 200, { label: 'Tell People Ops', channel: '#people-ops', text: 'Onboarding checklist ready for {{ webhook.trigger.name }} ({{ webhook.trigger.role }}, {{ webhook.trigger.team }}). It is in the Onboarding tasks sheet.', credentialId: '' }),
      ],
      edges: [
        e('e1', 'webhook', 'standards'),
        e('e2', 'standards', 'ai'),
        e('e3', 'ai', 'approval'),
        e('e4', 'approval', 'tasks'),
        e('e5', 'approval', 'slack'),
      ],
      variables: [],
    },
  },
  {
    id: 'employee-offboarding-workflow',
    name: 'Employee offboarding workflow',
    description: 'Termination webhook (with "name", "role", "team" and "last_day") → reads your Offboarding standards sheet → AI builds the checklist (access to revoke, assets to recover, knowledge transfer, exit interview) → you approve → adds it to your Offboarding tasks sheet and notifies IT in Slack. The workflow does not revoke any access itself.',
    category: 'HR',
    sampleInput: { name: 'Ben', role: 'Support lead', team: 'Support', last_day: '2026-12-15' },
    premium: true,
    definition: {
      nodes: [
        n('webhook', 'webhook_trigger', 0, 100, { label: 'Termination webhook (HRIS)', method: 'POST', path: 'termination' }),
        sheetRead('standards', 250, 100, 'Read your Offboarding standards', 'Offboarding standards!A1:D100', 100),
        n('ai', 'ai_agent', 500, 100, { label: 'Generate offboarding checklist', provider: 'openai', model: 'gpt-4o-mini', systemPrompt: 'You prepare offboarding checklists for HR and IT. EDIT THESE INSTRUCTIONS to match your policy and the systems you use.\n\n- Start from the Offboarding standards sheet (accounts to revoke, assets to recover, knowledge transfer, exit interview, final pay steps). Include every standard item that applies to this person\'s role and team.\n- Give each item a due date relative to the last day (for example "last day" or "1 day after"). Do not invent systems that are not in the data.\n- Keep it factual and neutral. Do not mention the reason for leaving.\n- Write a markdown checklist with one task per line. No other text.', userMessage: 'Departing employee:\n{{ webhook.trigger }}\n\nOffboarding standards (from the spreadsheet):\n{{ standards.records }}', maxTokens: 700, temperature: 0.1, credentialId: '' }),
        n('approval', 'human_approval', 750, 100, { label: 'Approve offboarding tasks', message: 'Approve adding this offboarding checklist for {{ webhook.trigger.name }} (last day {{ webhook.trigger.last_day }}) to your Offboarding tasks sheet and notifying IT?\n\n{{ ai.response }}', expiresInMinutes: 1440 }),
        sheetAppend('tasks', 1000, 0, 'Add to Offboarding tasks sheet', 'Offboarding tasks!A:E', ['{{ webhook.trigger.name }}', '{{ webhook.trigger.role }}', '{{ webhook.trigger.last_day }}', '{{ ai.response }}', 'To do']),
        n('it-alert', 'slack_message', 1000, 200, { label: 'Notify IT team', channel: '#it-ops', text: 'Offboarding started for {{ webhook.trigger.name }} ({{ webhook.trigger.role }}), last day {{ webhook.trigger.last_day }}. The checklist is in the Offboarding tasks sheet.', credentialId: '' }),
      ],
      edges: [
        e('e1', 'webhook', 'standards'),
        e('e2', 'standards', 'ai'),
        e('e3', 'ai', 'approval'),
        e('e4', 'approval', 'tasks'),
        e('e5', 'approval', 'it-alert'),
      ],
      variables: [],
    },
  },

  // ── Template library expansion: Pro tier — Sales & CRM (#2-#15) ────
  // Each template is premium: true, production-ready, wired to real
  // connectors with human-approval gating on every write.

  // #2 — Facebook/Instagram Lead Ad to CRM & Sales Rep Alert
  {
    id: 'lead-ad-to-crm-alert',
    name: 'Lead ad → CRM + sales rep alert',
    description: 'Facebook/Instagram lead ad webhook → AI classifies the lead (hot, warm, cold) and extracts key fields → routes hot leads to immediate Slack + email alert, warm leads to email follow-up, cold leads to your CRM sheet → all with approval.',
    category: 'Sales',
    premium: true,
    sampleInput: { name: 'Ana Lopez', email: 'ana@x.com', phone: '+15551234567', form_name: 'Free trial signup', answers: { 'What is your team size?': '50', 'When do you need this?': 'This month' } },
    definition: {
      nodes: [
        n('webhook', 'webhook_trigger', 0, 100, { label: 'Lead ad webhook', method: 'POST', path: 'lead-ad' }),
        n('ai', 'ai_agent', 250, 100, { label: 'Classify + extract lead', provider: 'openai', model: 'gpt-4o-mini', systemPrompt: 'You are a sales lead classifier. Read the Facebook/Instagram lead ad data and classify as hot, warm, or cold. Hot = ready to buy this month + team > 10. Warm = interested but not urgent. Cold = just browsing. Extract name, email, phone, team_size, timeline. Reply with ONLY JSON: {"tier": "hot"|"warm"|"cold", "name": string, "email": string, "phone": string, "team_size": string, "timeline": string, "notes": string}.', userMessage: 'Lead ad data:\n{{ webhook.trigger }}', maxTokens: 300, temperature: 0.2, credentialId: '' }),
        n('parse', 'mapper', 500, 100, { label: 'Read lead data', input: aiJson('ai'), mapping: '{"tier": "tier", "name": "name", "email": "email", "phone": "phone", "team_size": "team_size", "timeline": "timeline", "notes": "notes"}' }),
        n('router', 'router', 750, 100, { label: 'Route by tier', expression: labelIn(`String($["parse"].result.tier)`, ['hot', 'warm', 'cold'], 'cold'), defaultRoute: 'cold', routes: 'hot,warm,cold' }),
        n('approval-hot', 'human_approval', 1000, 0, { label: 'Approve hot lead alert', message: 'HOT LEAD: {{ parse.result.name }} ({{ parse.result.email }})\nTeam size: {{ parse.result.team_size }}\nTimeline: {{ parse.result.timeline }}\nNotes: {{ parse.result.notes }}\n\nAlert sales rep immediately?', expiresInMinutes: 60 }),
        n('slack-hot', 'slack_message', 1250, 0, { label: 'Alert sales rep in Slack', channel: '#sales', text: 'HOT LEAD: {{ parse.result.name }} ({{ parse.result.email }}) - Team {{ parse.result.team_size }}, needs it {{ parse.result.timeline }}. Call now!', credentialId: '' }),
        n('email-hot', 'gmail_send', 1250, 150, { label: 'Email sales rep', to: '', subject: 'HOT LEAD: {{ parse.result.name }}', body: 'New hot lead from Facebook ad:\n\nName: {{ parse.result.name }}\nEmail: {{ parse.result.email }}\nPhone: {{ parse.result.phone }}\nTeam size: {{ parse.result.team_size }}\nTimeline: {{ parse.result.timeline }}\nNotes: {{ parse.result.notes }}\n\nFollow up immediately.', credentialId: '' }),
        n('approval-warm', 'human_approval', 1000, 300, { label: 'Approve warm follow-up', message: 'WARM LEAD: {{ parse.result.name }} ({{ parse.result.email }})\nTimeline: {{ parse.result.timeline }}\n\nSend email follow-up?', expiresInMinutes: 240 }),
        n('email-warm', 'gmail_send', 1250, 300, { label: 'Send follow-up email', to: '{{ parse.result.email }}', subject: 'Thanks for your interest!', body: 'Hi {{ parse.result.name }},\n\nThanks for your interest! Based on your answers, our team plan is a great fit for a team of {{ parse.result.team_size }}. Would you like to schedule a quick call this week?\n\nBest regards,\nThe Team', credentialId: '' }),
        n('approval-cold', 'human_approval', 1000, 500, { label: 'Approve logging cold lead', message: 'COLD LEAD: {{ parse.result.name }} ({{ parse.result.email }})\n\nLog to CRM for nurturing?', expiresInMinutes: 1440 }),
        sheetAppend('log-cold', 1250, 500, 'Log cold lead in CRM sheet', 'CRM!A:G', ['{{ parse.result.name }}', '{{ parse.result.email }}', '{{ parse.result.phone }}', '{{ parse.result.team_size }}', '{{ parse.result.timeline }}', '{{ parse.result.tier }}', 'Nurture']),
      ],
      edges: [
        e('e1', 'webhook', 'ai'),
        e('e2', 'ai', 'parse'),
        e('e3', 'parse', 'router'),
        e('e4', 'router', 'approval-hot', 'hot'),
        e('e5', 'approval-hot', 'slack-hot'),
        e('e6', 'approval-hot', 'email-hot'),
        e('e7', 'router', 'approval-warm', 'warm'),
        e('e8', 'approval-warm', 'email-warm'),
        e('e9', 'router', 'approval-cold', 'cold'),
        e('e10', 'approval-cold', 'log-cold'),
      ],
      variables: [],
    },
  },

  // #3 — AI Lead Enrichment & Company Size Scorer
  {
    id: 'ai-lead-enrichment-scorer',
    name: 'AI lead enrichment + company scorer',
    description: 'New lead webhook → AI enriches with company size estimate, industry, and buying signal score → you approve → logs the enriched lead to your CRM sheet and notifies the team in Slack.',
    category: 'Sales',
    premium: true,
    sampleInput: { name: 'Ana Lopez', email: 'ana@acme.com', company: 'Acme Corp', title: 'VP of Engineering' },
    definition: {
      nodes: [
        n('webhook', 'webhook_trigger', 0, 100, { label: 'New lead webhook', method: 'POST', path: 'new-lead' }),
        n('ai', 'ai_agent', 250, 100, { label: 'Enrich + score lead', provider: 'openai', model: 'gpt-4o-mini', systemPrompt: 'You are a lead enrichment assistant. Read the lead info and estimate: company_size (1-10, 11-50, 51-200, 201-1000, 1000+), industry, buying_signal_score (1-100, higher = more likely to buy), and a 2-sentence assessment. Reply with ONLY JSON: {"company_size": string, "industry": string, "buying_signal_score": number, "assessment": string}.', userMessage: 'Lead:\nName: {{ webhook.trigger.name }}\nEmail: {{ webhook.trigger.email }}\nCompany: {{ webhook.trigger.company }}\nTitle: {{ webhook.trigger.title }}', maxTokens: 300, temperature: 0.3, credentialId: '' }),
        n('parse', 'mapper', 500, 100, { label: 'Read enriched data', input: aiJson('ai'), mapping: '{"company_size": "company_size", "industry": "industry", "buying_signal_score": "buying_signal_score", "assessment": "assessment"}' }),
        n('approval', 'human_approval', 750, 100, { label: 'Approve enriched lead', message: 'Enriched lead:\n\nName: {{ webhook.trigger.name }}\nCompany: {{ webhook.trigger.company }}\nEstimated size: {{ parse.result.company_size }}\nIndustry: {{ parse.result.industry }}\nBuying signal: {{ parse.result.buying_signal_score }}/100\nAssessment: {{ parse.result.assessment }}\n\nLog to CRM and notify team?', expiresInMinutes: 240 }),
        sheetAppend('log', 1000, 0, 'Log enriched lead in CRM', 'Enriched leads!A:H', ['{{ webhook.trigger.name }}', '{{ webhook.trigger.email }}', '{{ webhook.trigger.company }}', '{{ parse.result.company_size }}', '{{ parse.result.industry }}', '{{ parse.result.buying_signal_score }}', '{{ parse.result.assessment }}', 'Enriched']),
        n('slack', 'slack_message', 1000, 200, { label: 'Notify team in Slack', channel: '#sales', text: 'New enriched lead: {{ webhook.trigger.name }} from {{ webhook.trigger.company }} ({{ parse.result.company_size }}) — buying signal {{ parse.result.buying_signal_score }}/100', credentialId: '' }),
      ],
      edges: [
        e('e1', 'webhook', 'ai'),
        e('e2', 'ai', 'parse'),
        e('e3', 'parse', 'approval'),
        e('e4', 'approval', 'log'),
        e('e5', 'approval', 'slack'),
      ],
      variables: [],
    },
  },

  // #5 — Calendar No-Show Auto-Rescheduler
  {
    id: 'calendar-no-show-rescheduler',
    name: 'Calendar no-show → auto reschedule',
    description: 'Meeting no-show webhook → AI generates a polite reschedule message → you approve → sends the email and logs the no-show in your sheet.',
    category: 'Sales',
    premium: true,
    sampleInput: { meeting_title: 'Product demo with Acme', attendee: 'ana@acme.com', attendee_name: 'Ana', meeting_time: '2026-11-19T14:00:00Z' },
    definition: {
      nodes: [
        n('webhook', 'webhook_trigger', 0, 100, { label: 'No-show webhook', method: 'POST', path: 'no-show' }),
        n('ai', 'ai_agent', 250, 100, { label: 'Generate reschedule message', provider: 'openai', model: 'gpt-4o-mini', systemPrompt: 'You are a scheduling assistant. Write a polite, short email to the no-show attendee offering to reschedule. Be warm, not accusatory. Reply with ONLY JSON: {"subject": string, "body": string}.', userMessage: 'Meeting: {{ webhook.trigger.meeting_title }}\nAttendee: {{ webhook.trigger.attendee_name }} ({{ webhook.trigger.attendee }})\nScheduled time: {{ webhook.trigger.meeting_time }}', maxTokens: 250, temperature: 0.4, credentialId: '' }),
        n('parse', 'mapper', 500, 100, { label: 'Read email', input: aiJson('ai'), mapping: '{"subject": "subject", "body": "body"}' }),
        n('approval', 'human_approval', 750, 100, { label: 'Approve reschedule email', message: 'Send reschedule email to {{ webhook.trigger.attendee }}?\n\nSubject: {{ parse.result.subject }}\n\n{{ parse.result.body }}', expiresInMinutes: 120 }),
        n('email', 'gmail_send', 1000, 100, { label: 'Send reschedule email', to: '{{ webhook.trigger.attendee }}', subject: '{{ parse.result.subject }}', body: '{{ parse.result.body }}', credentialId: '' }),
        sheetAppend('log', 1250, 100, 'Log no-show', 'No-shows!A:D', ['{{ webhook.trigger.attendee }}', '{{ webhook.trigger.meeting_title }}', '{{ webhook.trigger.meeting_time }}', 'Reschedule sent']),
      ],
      edges: [
        e('e1', 'webhook', 'ai'),
        e('e2', 'ai', 'parse'),
        e('e3', 'parse', 'approval'),
        e('e4', 'approval', 'email'),
        e('e5', 'email', 'log'),
      ],
      variables: [],
    },
  },

  // #6 — Stale CRM Deal 7-Day Follow-Up Nudge
  {
    id: 'stale-deal-follow-up-nudge',
    name: 'Stale deal → 7-day follow-up nudge',
    description: 'Manual trigger with stale deals from your sheet → AI prioritizes and drafts follow-up messages → you approve → sends email follow-ups and logs the nudge in Slack.',
    category: 'Sales',
    premium: true,
    sampleInput: { deals: '1. Acme Corp - 5000 USD - last contact 8 days ago. 2. Beta Inc - 3000 USD - last contact 12 days ago. 3. Gamma Co - 10000 USD - last contact 5 days ago.' },
    definition: {
      nodes: [
        n('manual', 'manual_trigger', 0, 100, { label: 'Paste stale deals' }),
        n('ai', 'ai_agent', 250, 100, { label: 'Prioritize + draft follow-ups', provider: 'openai', model: 'gpt-4o-mini', systemPrompt: 'You are a sales follow-up assistant. Read the stale deals and:\n1. Identify the top deal to follow up on (highest value + most stale).\n2. Draft a 3-sentence follow-up email for that deal.\nReply with ONLY JSON: {"top_deal": string, "draft_email_subject": string, "draft_email_body": string, "priority_reason": string}.', userMessage: 'Stale deals:\n{{ manual.trigger.deals }}', maxTokens: 400, temperature: 0.3, credentialId: '' }),
        n('parse', 'mapper', 500, 100, { label: 'Read follow-up data', input: aiJson('ai'), mapping: '{"top_deal": "top_deal", "draft_email_subject": "draft_email_subject", "draft_email_body": "draft_email_body", "priority_reason": "priority_reason"}' }),
        n('approval', 'human_approval', 750, 100, { label: 'Approve follow-up', message: 'Top stale deal to follow up:\n\n{{ parse.result.top_deal }}\nReason: {{ parse.result.priority_reason }}\n\nDraft email:\nSubject: {{ parse.result.draft_email_subject }}\n\n{{ parse.result.draft_email_body }}\n\nSend and notify team?', expiresInMinutes: 120 }),
        n('email', 'gmail_send', 1000, 0, { label: 'Send follow-up email', to: '', subject: '{{ parse.result.draft_email_subject }}', body: '{{ parse.result.draft_email_body }}', credentialId: '' }),
        n('slack', 'slack_message', 1000, 200, { label: 'Notify team in Slack', channel: '#sales', text: 'Stale deal follow-up sent for: {{ parse.result.top_deal }}. Reason: {{ parse.result.priority_reason }}', credentialId: '' }),
        sheetAppend('log', 1250, 100, 'Log nudge', 'Follow-up log!A:C', ['{{ parse.result.top_deal }}', '{{ parse.result.priority_reason }}', 'Nudge sent']),
      ],
      edges: [
        e('e1', 'manual', 'ai'),
        e('e2', 'ai', 'parse'),
        e('e3', 'parse', 'approval'),
        e('e4', 'approval', 'email'),
        e('e5', 'approval', 'slack'),
        e('e6', 'email', 'log'),
      ],
      variables: [],
    },
  },

  // #7 — LinkedIn Connection Request to Personalized Icebreaker Draft
  {
    id: 'linkedin-icebreaker-draft',
    name: 'LinkedIn connection → icebreaker draft',
    description: 'New LinkedIn connection webhook → AI generates a personalized icebreaker message based on their profile → you approve → sends the draft to your email for review before sending on LinkedIn.',
    category: 'Sales',
    premium: true,
    sampleInput: { name: 'John Smith', title: 'CTO at TechCorp', company: 'TechCorp', industry: 'SaaS', mutual_connections: 5 },
    definition: {
      nodes: [
        n('webhook', 'webhook_trigger', 0, 100, { label: 'LinkedIn connection webhook', method: 'POST', path: 'li-connect' }),
        n('ai', 'ai_agent', 250, 100, { label: 'Draft icebreaker', provider: 'openai', model: 'gpt-4o-mini', systemPrompt: 'You are a networking assistant. Read the LinkedIn connection info and draft a personalized icebreaker message (2-3 sentences) that references their role, company, or industry. Be warm and specific, not generic. Reply with ONLY JSON: {"icebreaker": string}.', userMessage: 'New connection:\nName: {{ webhook.trigger.name }}\nTitle: {{ webhook.trigger.title }}\nCompany: {{ webhook.trigger.company }}\nIndustry: {{ webhook.trigger.industry }}\nMutual connections: {{ webhook.trigger.mutual_connections }}', maxTokens: 200, temperature: 0.5, credentialId: '' }),
        n('parse', 'mapper', 500, 100, { label: 'Read icebreaker', input: aiJson('ai'), mapping: '{"icebreaker": "icebreaker"}' }),
        n('approval', 'human_approval', 750, 100, { label: 'Approve icebreaker', message: 'Icebreaker for {{ webhook.trigger.name }} ({{ webhook.trigger.title }} at {{ webhook.trigger.company }}):\n\n{{ parse.result.icebreaker }}\n\nSend draft to your email?', expiresInMinutes: 1440 }),
        n('email', 'gmail_send', 1000, 100, { label: 'Email icebreaker draft', to: '', subject: 'LinkedIn icebreaker for {{ webhook.trigger.name }}', body: 'Here is your personalized icebreaker for {{ webhook.trigger.name }} ({{ webhook.trigger.title }} at {{ webhook.trigger.company }}):\n\n{{ parse.result.icebreaker }}\n\nCopy and paste this into your LinkedIn message.', credentialId: '' }),
      ],
      edges: [
        e('e1', 'webhook', 'ai'),
        e('e2', 'ai', 'parse'),
        e('e3', 'parse', 'approval'),
        e('e4', 'approval', 'email'),
      ],
      variables: [],
    },
  },

  // #8 — Competitor Pricing Page Change Monitor
  {
    id: 'competitor-pricing-monitor',
    name: 'Competitor pricing page monitor',
    description: 'Manual trigger with competitor pricing page content → AI compares to your previous snapshot and detects price changes → you approve → alerts your team in Slack and logs the change.',
    category: 'Sales',
    premium: true,
    sampleInput: { competitor: 'Acme Competitor', current_page: 'Starter $29/mo, Pro $99/mo, Enterprise custom', previous_snapshot: 'Starter $25/mo, Pro $89/mo, Enterprise custom' },
    definition: {
      nodes: [
        n('manual', 'manual_trigger', 0, 100, { label: 'Enter competitor pricing data' }),
        n('ai', 'ai_agent', 250, 100, { label: 'Detect pricing changes', provider: 'openai', model: 'gpt-4o-mini', systemPrompt: 'You are a competitive intelligence assistant. Compare the current pricing page to the previous snapshot and identify any changes (price increases, decreases, new plans, removed plans). Reply with ONLY JSON: {"has_changes": boolean, "changes_summary": string, "recommended_action": string}.', userMessage: 'Competitor: {{ manual.trigger.competitor }}\n\nCurrent pricing page:\n{{ manual.trigger.current_page }}\n\nPrevious snapshot:\n{{ manual.trigger.previous_snapshot }}', maxTokens: 300, temperature: 0.1, credentialId: '' }),
        n('parse', 'mapper', 500, 100, { label: 'Read change analysis', input: aiJson('ai'), mapping: '{"has_changes": "has_changes", "changes_summary": "changes_summary", "recommended_action": "recommended_action"}' }),
        n('approval', 'human_approval', 750, 100, { label: 'Approve alert', message: 'Competitor pricing change detected for {{ manual.trigger.competitor }}:\n\n{{ parse.result.changes_summary }}\n\nRecommended action: {{ parse.result.recommended_action }}\n\nAlert the team?', expiresInMinutes: 240 }),
        n('slack', 'slack_message', 1000, 100, { label: 'Alert team in Slack', channel: '#competitive-intel', text: 'Pricing change at {{ manual.trigger.competitor }}: {{ parse.result.changes_summary }}. Action: {{ parse.result.recommended_action }}', credentialId: '' }),
        sheetAppend('log', 1250, 100, 'Log pricing change', 'Competitor pricing!A:D', ['{{ manual.trigger.competitor }}', '{{ parse.result.changes_summary }}', '{{ parse.result.recommended_action }}', 'Alerted']),
      ],
      edges: [
        e('e1', 'manual', 'ai'),
        e('e2', 'ai', 'parse'),
        e('e3', 'parse', 'approval'),
        e('e4', 'approval', 'slack'),
        e('e5', 'approval', 'log'),
      ],
      variables: [],
    },
  },

  // #9 — Proposal Sent to 48-Hour Follow-Up Sequence
  {
    id: 'proposal-follow-up-sequence',
    name: 'Proposal sent → 48h follow-up',
    description: 'Proposal-sent webhook → waits 48 hours → AI generates a follow-up message checking if they have questions → you approve → sends the email and logs the follow-up.',
    category: 'Sales',
    premium: true,
    sampleInput: { client_name: 'Acme Corp', client_email: 'contact@acme.com', proposal_title: 'Annual subscription - 50 seats', proposal_value: '25000', sent_at: '2026-11-17T10:00:00Z' },
    definition: {
      nodes: [
        n('webhook', 'webhook_trigger', 0, 100, { label: 'Proposal sent webhook', method: 'POST', path: 'proposal-sent' }),
        n('delay', 'delay', 250, 100, { label: 'Wait 48 hours', seconds: 172800 }),
        n('ai', 'ai_agent', 500, 100, { label: 'Generate follow-up', provider: 'openai', model: 'gpt-4o-mini', systemPrompt: 'You are a sales follow-up assistant. Write a short, friendly follow-up email checking if the client has questions about the proposal. Do not be pushy. Reply with ONLY JSON: {"subject": string, "body": string}.', userMessage: 'Client: {{ webhook.trigger.client_name }}\nProposal: {{ webhook.trigger.proposal_title }}\nValue: {{ webhook.trigger.proposal_value }}\nSent at: {{ webhook.trigger.sent_at }}', maxTokens: 200, temperature: 0.4, credentialId: '' }),
        n('parse', 'mapper', 750, 100, { label: 'Read follow-up email', input: aiJson('ai'), mapping: '{"subject": "subject", "body": "body"}' }),
        n('approval', 'human_approval', 1000, 100, { label: 'Approve follow-up', message: 'Send 48h follow-up for {{ webhook.trigger.proposal_title }} to {{ webhook.trigger.client_email }}?\n\nSubject: {{ parse.result.subject }}\n\n{{ parse.result.body }}', expiresInMinutes: 240 }),
        n('email', 'gmail_send', 1250, 100, { label: 'Send follow-up email', to: '{{ webhook.trigger.client_email }}', subject: '{{ parse.result.subject }}', body: '{{ parse.result.body }}', credentialId: '' }),
        sheetAppend('log', 1500, 100, 'Log follow-up', 'Proposal follow-ups!A:E', ['{{ webhook.trigger.client_name }}', '{{ webhook.trigger.proposal_title }}', '{{ webhook.trigger.proposal_value }}', '{{ webhook.trigger.sent_at }}', '48h follow-up sent']),
      ],
      edges: [
        e('e1', 'webhook', 'delay'),
        e('e2', 'delay', 'ai'),
        e('e3', 'ai', 'parse'),
        e('e4', 'parse', 'approval'),
        e('e5', 'approval', 'email'),
        e('e6', 'email', 'log'),
      ],
      variables: [],
    },
  },

  // #10 — Closed-Won Deal to Slack Celebration & Onboarding Trigger
  {
    id: 'closed-won-celebration',
    name: 'Closed-won → Slack celebration + onboarding',
    description: 'Deal closed-won webhook → AI generates a celebration message and onboarding checklist → you approve → posts celebration in Slack and emails the customer with next steps.',
    category: 'Sales',
    premium: true,
    sampleInput: { deal_name: 'Acme Corp annual', customer_email: 'contact@acme.com', customer_name: 'Acme Corp', value: '25000', rep: 'Sarah' },
    definition: {
      nodes: [
        n('webhook', 'webhook_trigger', 0, 100, { label: 'Deal closed-won webhook', method: 'POST', path: 'closed-won' }),
        n('ai', 'ai_agent', 250, 100, { label: 'Generate celebration + onboarding', provider: 'openai', model: 'gpt-4o-mini', systemPrompt: 'You are a sales celebration assistant. Read the closed-won deal and generate:\n1. A short Slack celebration message (mention the deal name, value, and rep).\n2. A welcome email to the customer with next onboarding steps (3 bullets).\nReply with ONLY JSON: {"slack_message": string, "email_subject": string, "email_body": string}.', userMessage: 'Deal: {{ webhook.trigger.deal_name }}\nCustomer: {{ webhook.trigger.customer_name }} ({{ webhook.trigger.customer_email }})\nValue: {{ webhook.trigger.value }}\nSales rep: {{ webhook.trigger.rep }}', maxTokens: 400, temperature: 0.5, credentialId: '' }),
        n('parse', 'mapper', 500, 100, { label: 'Read messages', input: aiJson('ai'), mapping: '{"slack_message": "slack_message", "email_subject": "email_subject", "email_body": "email_body"}' }),
        n('approval', 'human_approval', 750, 100, { label: 'Approve celebration + onboarding', message: 'Celebrate {{ webhook.trigger.deal_name }} ({{ webhook.trigger.value }}) won by {{ webhook.trigger.rep }}!\n\nSlack: {{ parse.result.slack_message }}\n\nEmail to {{ webhook.trigger.customer_email }}:\nSubject: {{ parse.result.email_subject }}\n\n{{ parse.result.email_body }}', expiresInMinutes: 120 }),
        n('slack', 'slack_message', 1000, 0, { label: 'Post celebration in Slack', channel: '#wins', text: '{{ parse.result.slack_message }}', credentialId: '' }),
        n('email', 'gmail_send', 1000, 200, { label: 'Send onboarding email', to: '{{ webhook.trigger.customer_email }}', subject: '{{ parse.result.email_subject }}', body: '{{ parse.result.email_body }}', credentialId: '' }),
        sheetAppend('log', 1250, 100, 'Log closed-won', 'Closed-won!A:E', ['{{ webhook.trigger.deal_name }}', '{{ webhook.trigger.customer_name }}', '{{ webhook.trigger.value }}', '{{ webhook.trigger.rep }}', 'Celebrated']),
      ],
      edges: [
        e('e1', 'webhook', 'ai'),
        e('e2', 'ai', 'parse'),
        e('e3', 'parse', 'approval'),
        e('e4', 'approval', 'slack'),
        e('e5', 'approval', 'email'),
        e('e6', 'slack', 'log'),
      ],
      variables: [],
    },
  },

  // #11 — Inbound Email Lead Extractor to CRM
  {
    id: 'inbound-email-lead-extractor',
    name: 'Inbound email → CRM lead extractor',
    description: 'Forward an inbound email to a webhook → AI extracts the lead name, email, company, and inquiry → you approve → logs the lead in your CRM sheet and notifies the team in Slack.',
    category: 'Sales',
    premium: true,
    sampleInput: { subject: 'Interested in your platform', from: 'prospect@newco.com', body: 'Hi, I am the Head of Ops at NewCo. We have 200 employees and need a workflow automation tool. Can we schedule a demo?' },
    definition: {
      nodes: [
        n('webhook', 'webhook_trigger', 0, 100, { label: 'Inbound email webhook', method: 'POST', path: 'inbound-email' }),
        n('ai', 'ai_agent', 250, 100, { label: 'Extract lead info', provider: 'openai', model: 'gpt-4o-mini', systemPrompt: 'You are a lead extractor. Read the inbound email and extract: lead_name, lead_email, company, inquiry_summary, urgency (high, normal, low). Reply with ONLY JSON: {"lead_name": string, "lead_email": string, "company": string, "inquiry_summary": string, "urgency": string}.', userMessage: 'Subject: {{ webhook.trigger.subject }}\nFrom: {{ webhook.trigger.from }}\nBody: {{ webhook.trigger.body }}', maxTokens: 250, temperature: 0.2, credentialId: '' }),
        n('parse', 'mapper', 500, 100, { label: 'Read lead data', input: aiJson('ai'), mapping: '{"lead_name": "lead_name", "lead_email": "lead_email", "company": "company", "inquiry_summary": "inquiry_summary", "urgency": "urgency"}' }),
        n('approval', 'human_approval', 750, 100, { label: 'Approve lead entry', message: 'New inbound lead:\n\nName: {{ parse.result.lead_name }}\nEmail: {{ parse.result.lead_email }}\nCompany: {{ parse.result.company }}\nUrgency: {{ parse.result.urgency }}\nInquiry: {{ parse.result.inquiry_summary }}\n\nLog to CRM and notify team?', expiresInMinutes: 120 }),
        sheetAppend('log', 1000, 0, 'Log lead in CRM', 'CRM!A:F', ['{{ parse.result.lead_name }}', '{{ parse.result.lead_email }}', '{{ parse.result.company }}', '{{ parse.result.urgency }}', '{{ parse.result.inquiry_summary }}', 'New']),
        n('slack', 'slack_message', 1000, 200, { label: 'Notify team in Slack', channel: '#sales', text: 'New inbound lead: {{ parse.result.lead_name }} from {{ parse.result.company }} ({{ parse.result.urgency }} urgency) — {{ parse.result.inquiry_summary }}', credentialId: '' }),
      ],
      edges: [
        e('e1', 'webhook', 'ai'),
        e('e2', 'ai', 'parse'),
        e('e3', 'parse', 'approval'),
        e('e4', 'approval', 'log'),
        e('e5', 'approval', 'slack'),
      ],
      variables: [],
    },
  },

  // #12 — Cold Outreach Reply Sentiment Classifier
  {
    id: 'cold-outreach-sentiment-classifier',
    name: 'Cold outreach reply → sentiment classifier',
    description: 'Cold outreach reply webhook → AI classifies the reply sentiment (interested, not interested, needs more info) → routes interested leads to immediate follow-up, logs the classification in your sheet.',
    category: 'Sales',
    premium: true,
    sampleInput: { reply_body: 'This looks interesting. Can you send me more details about pricing?', from: 'prospect@x.com', original_subject: 'Automate your sales follow-up' },
    definition: {
      nodes: [
        n('webhook', 'webhook_trigger', 0, 100, { label: 'Outreach reply webhook', method: 'POST', path: 'outreach-reply' }),
        n('ai', 'ai_agent', 250, 100, { label: 'Classify reply sentiment', provider: 'openai', model: 'gpt-4o-mini', systemPrompt: 'You are a sales reply classifier. Read the cold outreach reply and classify it as: interested, not_interested, needs_more_info, or out_of_office. Reply with ONLY JSON: {"sentiment": string, "suggested_reply": string, "priority": "high"|"normal"|"low"}.', userMessage: 'Reply from: {{ webhook.trigger.from }}\nOriginal subject: {{ webhook.trigger.original_subject }}\nReply body: {{ webhook.trigger.reply_body }}', maxTokens: 250, temperature: 0.2, credentialId: '' }),
        n('parse', 'mapper', 500, 100, { label: 'Read sentiment', input: aiJson('ai'), mapping: '{"sentiment": "sentiment", "suggested_reply": "suggested_reply", "priority": "priority"}' }),
        n('router', 'router', 750, 100, { label: 'Route by sentiment', expression: labelIn(`String($["parse"].result.sentiment)`, ['not_interested', 'needs_more_info', 'out_of_office', 'interested'], 'needs_more_info'), defaultRoute: 'needs_more_info', routes: 'interested,not_interested,needs_more_info,out_of_office' }),
        n('approval-int', 'human_approval', 1000, 0, { label: 'Approve interested follow-up', message: 'INTERESTED reply from {{ webhook.trigger.from }}:\n\nSuggested reply: {{ parse.result.suggested_reply }}\n\nSend?', expiresInMinutes: 60 }),
        n('email-int', 'gmail_send', 1250, 0, { label: 'Send follow-up email', to: '{{ webhook.trigger.from }}', subject: 'Re: {{ webhook.trigger.original_subject }}', body: '{{ parse.result.suggested_reply }}', credentialId: '' }),
        sheetAppend('log-int', 1500, 0, 'Log interested reply', 'Outreach replies!A:D', ['{{ webhook.trigger.from }}', '{{ parse.result.sentiment }}', '{{ parse.result.suggested_reply }}', 'Follow-up sent']),
        n('approval-other', 'human_approval', 1000, 300, { label: 'Approve logging reply', message: 'Reply from {{ webhook.trigger.from }} classified as: {{ parse.result.sentiment }}\n\nLog this reply?', expiresInMinutes: 1440 }),
        sheetAppend('log-other', 1250, 300, 'Log other reply', 'Outreach replies!A:D', ['{{ webhook.trigger.from }}', '{{ parse.result.sentiment }}', '{{ parse.result.suggested_reply }}', 'Logged']),
      ],
      edges: [
        e('e1', 'webhook', 'ai'),
        e('e2', 'ai', 'parse'),
        e('e3', 'parse', 'router'),
        e('e4', 'router', 'approval-int', 'interested'),
        e('e5', 'approval-int', 'email-int'),
        e('e6', 'email-int', 'log-int'),
        e('e7', 'router', 'approval-other', 'not_interested'),
        e('e8', 'router', 'approval-other', 'needs_more_info'),
        e('e9', 'router', 'approval-other', 'out_of_office'),
        e('e10', 'approval-other', 'log-other'),
      ],
      variables: [],
    },
  },

  // ── Pro tier batch 2: Marketing & E-commerce (#18-#27) ──────────────

  // #18 — TikTok/Reels Trend & Hashtag Daily Digest
  {
    id: 'tiktok-trend-daily-digest',
    name: 'TikTok trend → daily digest email',
    description: 'Manual trigger with trending hashtags and video titles → AI generates a trend digest with 3 actionable insights → you approve → emails the digest to your marketing team and logs it.',
    category: 'Marketing',
    premium: true,
    sampleInput: { trends: '#automation #ai #workflow - 2.5M views; #nocode - 1.8M views; #productivity - 1.2M views', team_email: 'marketing@team.com' },
    definition: {
      nodes: [
        n('manual', 'manual_trigger', 0, 100, { label: 'Paste TikTok trends' }),
        n('ai', 'ai_agent', 250, 100, { label: 'Generate trend digest', provider: 'openai', model: 'gpt-4o-mini', systemPrompt: 'You are a social media trend analyst. Read the trending hashtags and video data and generate a daily digest with 3 actionable insights for a marketing team. Reply with ONLY JSON: {"digest": string, "top_hashtag": string, "recommended_action": string}.', userMessage: 'TikTok trends:\n{{ manual.trigger.trends }}', maxTokens: 400, temperature: 0.4, credentialId: '' }),
        n('parse', 'mapper', 500, 100, { label: 'Read digest', input: aiJson('ai'), mapping: '{"digest": "digest", "top_hashtag": "top_hashtag", "recommended_action": "recommended_action"}' }),
        n('approval', 'human_approval', 750, 100, { label: 'Approve digest', message: 'TikTok trend digest:\n\nTop hashtag: {{ parse.result.top_hashtag }}\n\n{{ parse.result.digest }}\n\nRecommended action: {{ parse.result.recommended_action }}\n\nSend to marketing team?', expiresInMinutes: 120 }),
        n('email', 'gmail_send', 1000, 100, { label: 'Send digest to team', to: '{{ manual.trigger.team_email }}', subject: 'TikTok trend digest: {{ parse.result.top_hashtag }}', body: 'Daily TikTok trend digest:\n\n{{ parse.result.digest }}\n\nRecommended action: {{ parse.result.recommended_action }}', credentialId: '' }),
        sheetAppend('log', 1250, 100, 'Log trend digest', 'Trend digests!A:C', ['{{ parse.result.top_hashtag }}', '{{ parse.result.digest }}', 'Sent']),
      ],
      edges: [
        e('e1', 'manual', 'ai'),
        e('e2', 'ai', 'parse'),
        e('e3', 'parse', 'approval'),
        e('e4', 'approval', 'email'),
        e('e5', 'email', 'log'),
      ],
      variables: [],
    },
  },

  // #19 — Blog Post to AI Newsletter Draft Generator
  {
    id: 'blog-to-newsletter-draft',
    name: 'Blog post → newsletter draft',
    description: 'Paste a blog post URL or text → AI generates a newsletter draft with subject line, preview text, and body → you approve → emails the draft to yourself for review.',
    category: 'Marketing',
    premium: true,
    sampleInput: { blog_title: 'How we automated our sales pipeline', blog_text: 'We started by mapping our manual follow-up process. Then we built a 5-step automated workflow...' },
    definition: {
      nodes: [
        n('manual', 'manual_trigger', 0, 100, { label: 'Paste blog post' }),
        n('ai', 'ai_agent', 250, 100, { label: 'Generate newsletter draft', provider: 'openai', model: 'gpt-4o-mini', systemPrompt: 'You are a newsletter writer. Read the blog post and generate a newsletter draft with a catchy subject line, a 1-line preview, and a 200-word body that summarizes the key points and links to the full post. Reply with ONLY JSON: {"subject": string, "preview": string, "body": string}.', userMessage: 'Blog title: {{ manual.trigger.blog_title }}\nBlog text: {{ manual.trigger.blog_text }}', maxTokens: 500, temperature: 0.5, credentialId: '' }),
        n('parse', 'mapper', 500, 100, { label: 'Read newsletter', input: aiJson('ai'), mapping: '{"subject": "subject", "preview": "preview", "body": "body"}' }),
        n('approval', 'human_approval', 750, 100, { label: 'Approve newsletter draft', message: 'Newsletter draft:\n\nSubject: {{ parse.result.subject }}\nPreview: {{ parse.result.preview }}\n\n{{ parse.result.body }}\n\nEmail draft to yourself for review?', expiresInMinutes: 1440 }),
        n('email', 'gmail_send', 1000, 100, { label: 'Email newsletter draft', to: '', subject: 'Newsletter draft: {{ parse.result.subject }}', body: 'Subject: {{ parse.result.subject }}\nPreview: {{ parse.result.preview }}\n\n---\n\n{{ parse.result.body }}', credentialId: '' }),
      ],
      edges: [
        e('e1', 'manual', 'ai'),
        e('e2', 'ai', 'parse'),
        e('e3', 'parse', 'approval'),
        e('e4', 'approval', 'email'),
      ],
      variables: [],
    },
  },

  // #20 — Google/Meta Ad Spend Spike Auto-Pauser
  {
    id: 'ad-spend-spike-auto-pauser',
    name: 'Ad spend spike → auto-pauser alert',
    description: 'Ad spend webhook (daily spend report) → AI analyzes if spend spiked beyond normal → you approve → alerts your team in Slack with a recommendation to pause or adjust budgets.',
    category: 'Marketing',
    premium: true,
    sampleInput: { campaign: 'Black Friday - Search', today_spend: '850', average_daily_spend: '200', currency: 'USD' },
    definition: {
      nodes: [
        n('webhook', 'webhook_trigger', 0, 100, { label: 'Daily ad spend webhook', method: 'POST', path: 'ad-spend' }),
        n('ai', 'ai_agent', 250, 100, { label: 'Analyze spend spike', provider: 'openai', model: 'gpt-4o-mini', systemPrompt: 'You are an ad spend monitor. Read the daily spend and compare to the average. If the spend is more than 3x the average, flag it as a spike. Reply with ONLY JSON: {"is_spike": boolean, "spike_ratio": string, "recommendation": string}.', userMessage: 'Campaign: {{ webhook.trigger.campaign }}\nToday spend: {{ webhook.trigger.today_spend }} {{ webhook.trigger.currency }}\nAverage daily: {{ webhook.trigger.average_daily_spend }} {{ webhook.trigger.currency }}', maxTokens: 200, temperature: 0.1, credentialId: '' }),
        n('parse', 'mapper', 500, 100, { label: 'Read analysis', input: aiJson('ai'), mapping: '{"is_spike": "is_spike", "spike_ratio": "spike_ratio", "recommendation": "recommendation"}' }),
        n('cond', 'condition', 750, 100, { label: 'Is spike?', condition: "String($[\"parse\"].result.is_spike) === 'true'" }),
        n('approval', 'human_approval', 1000, 100, { label: 'Approve alert', message: 'AD SPEND SPIKE on {{ webhook.trigger.campaign }}!\n\nToday: {{ webhook.trigger.today_spend }} {{ webhook.trigger.currency }}\nAverage: {{ webhook.trigger.average_daily_spend }} {{ webhook.trigger.currency }}\nSpike ratio: {{ parse.result.spike_ratio }}\n\nRecommendation: {{ parse.result.recommendation }}\n\nAlert team?', expiresInMinutes: 30 }),
        n('slack', 'slack_message', 1250, 100, { label: 'Alert team in Slack', channel: '#marketing', text: 'AD SPEND SPIKE on {{ webhook.trigger.campaign }}: {{ webhook.trigger.today_spend }} {{ webhook.trigger.currency }} (avg {{ webhook.trigger.average_daily_spend }}). {{ parse.result.recommendation }}', credentialId: '' }),
        sheetAppend('log', 1500, 100, 'Log spike', 'Ad spend!A:F', ['{{ webhook.trigger.campaign }}', '{{ webhook.trigger.today_spend }}', '{{ webhook.trigger.average_daily_spend }}', '{{ parse.result.spike_ratio }}', '{{ parse.result.recommendation }}', 'Alerted']),
      ],
      edges: [
        e('e1', 'webhook', 'ai'),
        e('e2', 'ai', 'parse'),
        e('e3', 'parse', 'cond'),
        e('e4', 'cond', 'approval', 'true'),
        e('e5', 'approval', 'slack'),
        e('e6', 'approval', 'log'),
      ],
      variables: [],
    },
  },

  // #21 — Brand Mention Alert across Reddit and X
  {
    id: 'brand-mention-alert',
    name: 'Brand mention → alert (Reddit + X)',
    description: 'Social mention webhook (from Reddit search or X search) → AI classifies the mention as positive, negative, or neutral and assesses urgency → you approve → alerts your team in Slack with the classification and link.',
    category: 'Marketing',
    premium: true,
    sampleInput: { source: 'reddit', text: 'Has anyone tried LaylaFlow? The automation features look really good for our team.', url: 'https://reddit.com/r/productivity/comments/abc123', author: 'u/jane_doe' },
    definition: {
      nodes: [
        n('webhook', 'webhook_trigger', 0, 100, { label: 'Social mention webhook', method: 'POST', path: 'brand-mention' }),
        n('ai', 'ai_agent', 250, 100, { label: 'Classify mention', provider: 'openai', model: 'gpt-4o-mini', systemPrompt: 'You are a brand monitoring assistant. Read the social mention and classify the sentiment (positive, negative, neutral) and assess urgency (high, normal, low). High urgency = negative mention that could escalate. Reply with ONLY JSON: {"sentiment": string, "urgency": string, "summary": string, "suggested_response": string}.', userMessage: 'Source: {{ webhook.trigger.source }}\nAuthor: {{ webhook.trigger.author }}\nURL: {{ webhook.trigger.url }}\nText: {{ webhook.trigger.text }}', maxTokens: 250, temperature: 0.2, credentialId: '' }),
        n('parse', 'mapper', 500, 100, { label: 'Read classification', input: aiJson('ai'), mapping: '{"sentiment": "sentiment", "urgency": "urgency", "summary": "summary", "suggested_response": "suggested_response"}' }),
        n('approval', 'human_approval', 750, 100, { label: 'Approve alert', message: 'Brand mention on {{ webhook.trigger.source }}:\n\nSentiment: {{ parse.result.sentiment }}\nUrgency: {{ parse.result.urgency }}\nSummary: {{ parse.result.summary }}\nSuggested response: {{ parse.result.suggested_response }}\n\nURL: {{ webhook.trigger.url }}\n\nAlert team?', expiresInMinutes: 60 }),
        n('slack', 'slack_message', 1000, 100, { label: 'Alert team in Slack', channel: '#brand-monitoring', text: 'Brand mention ({{ parse.result.sentiment }}, {{ parse.result.urgency }}): {{ parse.result.summary }} - {{ webhook.trigger.url }}', credentialId: '' }),
        sheetAppend('log', 1250, 100, 'Log mention', 'Brand mentions!A:F', ['{{ webhook.trigger.source }}', '{{ webhook.trigger.author }}', '{{ parse.result.sentiment }}', '{{ parse.result.urgency }}', '{{ webhook.trigger.url }}', 'Alerted']),
      ],
      edges: [
        e('e1', 'webhook', 'ai'),
        e('e2', 'ai', 'parse'),
        e('e3', 'parse', 'approval'),
        e('e4', 'approval', 'slack'),
        e('e5', 'approval', 'log'),
      ],
      variables: [],
    },
  },

  // #22 — Webinar Registration to WhatsApp & Calendar Reminder Sequence
  {
    id: 'webinar-registration-reminders',
    name: 'Webinar registration → reminder sequence',
    description: 'Webinar registration webhook → sends an immediate WhatsApp confirmation → waits 24 hours → sends an email reminder with the webinar link → logs both. Run this on each new registration.',
    category: 'Marketing',
    premium: true,
    sampleInput: { registrant_name: 'Ana', registrant_email: 'ana@x.com', registrant_phone: '+15551234567', webinar_title: 'Scaling your sales pipeline', webinar_date: '2026-11-25T15:00:00Z', webinar_link: 'https://zoom.us/j/123' },
    definition: {
      nodes: [
        n('webhook', 'webhook_trigger', 0, 100, { label: 'Webinar registration webhook', method: 'POST', path: 'webinar-reg' }),
        n('format-wa', 'set_variable', 250, 0, { label: 'Format WhatsApp confirmation', variableName: 'wa_msg', value: `Hi {{ webhook.trigger.registrant_name }}! You are registered for "{{ webhook.trigger.webinar_title }}" on {{ webhook.trigger.webinar_date }}. We will send a reminder before it starts. See you there!` }),
        n('approval', 'human_approval', 500, 100, { label: 'Approve confirmation + reminder', message: 'Webinar registration for {{ webhook.trigger.registrant_name }}:\n\nWhatsApp: {{ format-wa.value }}\n\nEmail reminder will follow in 24h with the link.', expiresInMinutes: 60 }),
        n('whatsapp', 'whatsapp_message', 750, 0, { label: 'Send WhatsApp confirmation', to: '{{ webhook.trigger.registrant_phone }}', from: '', body: '{{ format-wa.value }}', credentialId: '' }),
        n('delay', 'delay', 1000, 0, { label: 'Wait 24 hours', seconds: 86400 }),
        n('format-email', 'set_variable', 1250, 100, { label: 'Format email reminder', variableName: 'email_body', value: `Hi {{ webhook.trigger.registrant_name }},\n\nYour webinar "{{ webhook.trigger.webinar_title }}" starts soon. Here is your link:\n\n{{ webhook.trigger.webinar_link }}\n\nJoin 5 minutes early to check your audio. See you there!` }),
        n('approval-2', 'human_approval', 1500, 100, { label: 'Approve email reminder', message: 'Send the webinar reminder email to {{ webhook.trigger.registrant_email }}?\n\n{{ format-email.value }}', expiresInMinutes: 120 }),
        n('email', 'gmail_send', 1750, 100, { label: 'Send email reminder', to: '{{ webhook.trigger.registrant_email }}', subject: 'Reminder: {{ webhook.trigger.webinar_title }} starts soon', body: '{{ format-email.value }}', credentialId: '' }),
        sheetAppend('log', 2000, 100, 'Log registration', 'Webinar!A:G', ['{{ webhook.trigger.registrant_name }}', '{{ webhook.trigger.registrant_email }}', '{{ webhook.trigger.registrant_phone }}', '{{ webhook.trigger.webinar_title }}', '{{ webhook.trigger.webinar_date }}', 'Confirmed + reminded']),
      ],
      edges: [
        e('e1', 'webhook', 'format-wa'),
        e('e2', 'format-wa', 'approval'),
        e('e3', 'approval', 'whatsapp'),
        e('e4', 'whatsapp', 'delay'),
        e('e5', 'delay', 'format-email'),
        e('e6', 'format-email', 'approval-2'),
        e('e7', 'approval-2', 'email'),
        e('e8', 'email', 'log'),
      ],
      variables: [],
    },
  },

  // #23 — Podcast Episode to Show Notes & Audiogram Script Generator
  {
    id: 'podcast-to-show-notes',
    name: 'Podcast → show notes + script',
    description: 'Paste a podcast transcript → AI generates show notes (summary, key takeaways, timestamps) and a short audiogram script → you approve → emails the show notes to yourself for posting.',
    category: 'Marketing',
    premium: true,
    sampleInput: { episode_title: 'Episode 42: The future of AI automation', transcript: 'Welcome to the show. Today we are talking about how AI is changing the way we automate our work. My first guest is Sarah from TechCorp...' },
    definition: {
      nodes: [
        n('manual', 'manual_trigger', 0, 100, { label: 'Paste podcast transcript' }),
        n('ai', 'ai_agent', 250, 100, { label: 'Generate show notes', provider: 'openai', model: 'gpt-4o-mini', systemPrompt: 'You are a podcast assistant. Read the transcript and generate show notes with: a 2-sentence summary, 3 key takeaways, 3 timestamps with topic labels, and a 2-sentence audiogram script for social media. Reply with ONLY JSON: {"summary": string, "takeaways": string, "timestamps": string, "audiogram_script": string}.', userMessage: 'Episode: {{ manual.trigger.episode_title }}\nTranscript:\n{{ manual.trigger.transcript }}', maxTokens: 600, temperature: 0.4, credentialId: '' }),
        n('parse', 'mapper', 500, 100, { label: 'Read show notes', input: aiJson('ai'), mapping: '{"summary": "summary", "takeaways": "takeaways", "timestamps": "timestamps", "audiogram_script": "audiogram_script"}' }),
        n('approval', 'human_approval', 750, 100, { label: 'Approve show notes', message: 'Show notes for {{ manual.trigger.episode_title }}:\n\nSummary: {{ parse.result.summary }}\nKey takeaways: {{ parse.result.takeaways }}\nTimestamps: {{ parse.result.timestamps }}\nAudiogram script: {{ parse.result.audiogram_script }}\n\nEmail to yourself for posting?', expiresInMinutes: 1440 }),
        n('email', 'gmail_send', 1000, 100, { label: 'Email show notes', to: '', subject: 'Show notes: {{ manual.trigger.episode_title }}', body: 'Episode: {{ manual.trigger.episode_title }}\n\nSummary: {{ parse.result.summary }}\n\nKey takeaways: {{ parse.result.takeaways }}\n\nTimestamps: {{ parse.result.timestamps }}\n\nAudiogram script: {{ parse.result.audiogram_script }}', credentialId: '' }),
      ],
      edges: [
        e('e1', 'manual', 'ai'),
        e('e2', 'ai', 'parse'),
        e('e3', 'parse', 'approval'),
        e('e4', 'approval', 'email'),
      ],
      variables: [],
    },
  },

  // #24 — Competitor Social Media Post Analyzer
  {
    id: 'competitor-social-analyzer',
    name: 'Competitor social post → analyzer',
    description: 'Paste a competitor social media post → AI analyzes the content strategy, tone, and engagement tactics → you approve → sends the analysis to your marketing team in Slack.',
    category: 'Marketing',
    premium: true,
    sampleInput: { competitor: 'AcmeTools', platform: 'LinkedIn', post_text: 'We just launched our new automation builder! Here are 3 things you can do with it: 1. Drag-and-drop workflows 2. AI-powered suggestions 3. One-click deploy. Try it free today!', likes: 450, comments: 82 },
    definition: {
      nodes: [
        n('manual', 'manual_trigger', 0, 100, { label: 'Paste competitor post' }),
        n('ai', 'ai_agent', 250, 100, { label: 'Analyze competitor post', provider: 'openai', model: 'gpt-4o-mini', systemPrompt: 'You are a social media competitive analyst. Read the competitor post and analyze: content strategy (what hooks they use), tone (professional, casual, urgent), engagement tactics (CTAs, questions, emojis), and a 1-sentence takeaway for our team. Reply with ONLY JSON: {"strategy": string, "tone": string, "tactics": string, "takeaway": string}.', userMessage: 'Competitor: {{ manual.trigger.competitor }}\nPlatform: {{ manual.trigger.platform }}\nPost: {{ manual.trigger.post_text }}\nLikes: {{ manual.trigger.likes }}\nComments: {{ manual.trigger.comments }}', maxTokens: 350, temperature: 0.3, credentialId: '' }),
        n('parse', 'mapper', 500, 100, { label: 'Read analysis', input: aiJson('ai'), mapping: '{"strategy": "strategy", "tone": "tone", "tactics": "tactics", "takeaway": "takeaway"}' }),
        n('approval', 'human_approval', 750, 100, { label: 'Approve analysis', message: 'Competitor post analysis for {{ manual.trigger.competitor }} on {{ manual.trigger.platform }}:\n\nStrategy: {{ parse.result.strategy }}\nTone: {{ parse.result.tone }}\nTactics: {{ parse.result.tactics }}\nTakeaway: {{ parse.result.takeaway }}\n\nShare with marketing team?', expiresInMinutes: 240 }),
        n('slack', 'slack_message', 1000, 100, { label: 'Share analysis in Slack', channel: '#marketing', text: 'Competitor analysis: {{ manual.trigger.competitor }} on {{ manual.trigger.platform }} - Strategy: {{ parse.result.strategy }}. Takeaway: {{ parse.result.takeaway }}', credentialId: '' }),
      ],
      edges: [
        e('e1', 'manual', 'ai'),
        e('e2', 'ai', 'parse'),
        e('e3', 'parse', 'approval'),
        e('e4', 'approval', 'slack'),
      ],
      variables: [],
    },
  },

  // #25 — UTM Link Generator & Campaign Tracker Logger
  {
    id: 'utm-link-generator',
    name: 'UTM link generator + campaign log',
    description: 'Manual trigger with campaign details → AI generates a properly formatted UTM link → you approve → logs the campaign in your tracking sheet and emails the link to your team.',
    category: 'Marketing',
    premium: true,
    sampleInput: { base_url: 'https://your-site.com/landing', source: 'newsletter', medium: 'email', campaign: 'black_friday_2026', team_email: 'marketing@team.com' },
    definition: {
      nodes: [
        n('manual', 'manual_trigger', 0, 100, { label: 'Enter campaign details' }),
        n('set-utm', 'set_variable', 250, 100, { label: 'Generate UTM link', variableName: 'utm_link', value: '{{ manual.trigger.base_url }}?utm_source={{ manual.trigger.source }}&utm_medium={{ manual.trigger.medium }}&utm_campaign={{ manual.trigger.campaign }}' }),
        n('approval', 'human_approval', 500, 100, { label: 'Approve UTM link', message: 'Generated UTM link:\n\n{{ set-utm.value }}\n\nLog this campaign and email to your team?', expiresInMinutes: 120 }),
        sheetAppend('log', 750, 0, 'Log campaign in tracking sheet', 'Campaigns!A:E', ['{{ manual.trigger.campaign }}', '{{ manual.trigger.source }}', '{{ manual.trigger.medium }}', '{{ set-utm.value }}', 'Active']),
        n('email', 'gmail_send', 750, 200, { label: 'Email UTM link to team', to: '{{ manual.trigger.team_email }}', subject: 'UTM link for {{ manual.trigger.campaign }}', body: 'Here is your UTM link for the {{ manual.trigger.campaign }} campaign:\n\n{{ set-utm.value }}\n\nUse this in your {{ manual.trigger.source }} {{ manual.trigger.medium }} posts.', credentialId: '' }),
      ],
      edges: [
        e('e1', 'manual', 'set-utm'),
        e('e2', 'set-utm', 'approval'),
        e('e3', 'approval', 'log'),
        e('e4', 'approval', 'email'),
      ],
      variables: [],
    },
  },

  // #26 — Content Calendar Deadline Reminder to Writers/Designers
  {
    id: 'content-calendar-deadline-reminder',
    name: 'Content calendar → deadline reminder',
    description: 'Manual trigger with upcoming content deadlines → AI generates a reminder message for each writer/designer → you approve → sends reminders via email and logs the notification.',
    category: 'Marketing',
    premium: true,
    sampleInput: { deadlines: '1. Blog post on AI trends - due Friday - assigned to Ana (ana@x.com). 2. Social graphics for launch - due Wednesday - assigned to Ben (ben@y.com).' },
    definition: {
      nodes: [
        n('manual', 'manual_trigger', 0, 100, { label: 'Paste upcoming deadlines' }),
        n('ai', 'ai_agent', 250, 100, { label: 'Generate deadline reminders', provider: 'openai', model: 'gpt-4o-mini', systemPrompt: 'You are a content project manager. Read the upcoming deadlines and generate a friendly but firm reminder for each person. Reply with ONLY JSON: {"reminders": string, "summary": string}. The reminders should be formatted as a single text block, one reminder per person.', userMessage: 'Content calendar deadlines:\n{{ manual.trigger.deadlines }}', maxTokens: 300, temperature: 0.4, credentialId: '' }),
        n('parse', 'mapper', 500, 100, { label: 'Read reminders', input: aiJson('ai'), mapping: '{"reminders": "reminders", "summary": "summary"}' }),
        n('approval', 'human_approval', 750, 100, { label: 'Approve reminders', message: 'Content deadline reminders:\n\n{{ parse.result.reminders }}\n\nSummary: {{ parse.result.summary }}\n\nSend reminders?', expiresInMinutes: 120 }),
        n('email', 'gmail_send', 1000, 100, { label: 'Send reminder email', to: '', subject: 'Content deadline reminder', body: 'Hi team,\n\nHere are the upcoming content deadlines:\n\n{{ parse.result.reminders }}\n\nPlease reach out if you need support.\n\nThe Team', credentialId: '' }),
        sheetAppend('log', 1250, 100, 'Log reminders sent', 'Content reminders!A:B', ['{{ parse.result.summary }}', 'Sent']),
      ],
      edges: [
        e('e1', 'manual', 'ai'),
        e('e2', 'ai', 'parse'),
        e('e3', 'parse', 'approval'),
        e('e4', 'approval', 'email'),
        e('e5', 'email', 'log'),
      ],
      variables: [],
    },
  },

  // #27 — AI SEO Keyword Brief Generator from Search Queries
  {
    id: 'seo-keyword-brief-generator',
    name: 'SEO keyword → content brief',
    description: 'Manual trigger with target keywords and search intent → AI generates a content brief with title, H2 headings, word count, and related keywords → you approve → emails the brief to your content team.',
    category: 'Marketing',
    premium: true,
    sampleInput: { keywords: 'sales automation, workflow automation, CRM automation', intent: 'informational', target_audience: 'B2B sales managers', team_email: 'content@team.com' },
    definition: {
      nodes: [
        n('manual', 'manual_trigger', 0, 100, { label: 'Enter SEO keywords' }),
        n('ai', 'ai_agent', 250, 100, { label: 'Generate content brief', provider: 'openai', model: 'gpt-4o-mini', systemPrompt: 'You are an SEO content strategist. Read the keywords and generate a content brief with: a suggested title, 5 H2 headings, a recommended word count, 5 related keywords, and a 1-sentence meta description. Reply with ONLY JSON: {"title": string, "headings": string, "word_count": string, "related_keywords": string, "meta_description": string}.', userMessage: 'Keywords: {{ manual.trigger.keywords }}\nIntent: {{ manual.trigger.intent }}\nTarget audience: {{ manual.trigger.target_audience }}', maxTokens: 400, temperature: 0.3, credentialId: '' }),
        n('parse', 'mapper', 500, 100, { label: 'Read brief', input: aiJson('ai'), mapping: '{"title": "title", "headings": "headings", "word_count": "word_count", "related_keywords": "related_keywords", "meta_description": "meta_description"}' }),
        n('approval', 'human_approval', 750, 100, { label: 'Approve content brief', message: 'SEO content brief:\n\nTitle: {{ parse.result.title }}\nWord count: {{ parse.result.word_count }}\nHeadings: {{ parse.result.headings }}\nRelated keywords: {{ parse.result.related_keywords }}\nMeta: {{ parse.result.meta_description }}\n\nEmail to content team?', expiresInMinutes: 240 }),
        n('email', 'gmail_send', 1000, 100, { label: 'Email brief to content team', to: '{{ manual.trigger.team_email }}', subject: 'Content brief: {{ parse.result.title }}', body: 'Content brief:\n\nTitle: {{ parse.result.title }}\nWord count: {{ parse.result.word_count }}\n\nHeadings:\n{{ parse.result.headings }}\n\nRelated keywords: {{ parse.result.related_keywords }}\nMeta description: {{ parse.result.meta_description }}', credentialId: '' }),
      ],
      edges: [
        e('e1', 'manual', 'ai'),
        e('e2', 'ai', 'parse'),
        e('e3', 'parse', 'approval'),
        e('e4', 'approval', 'email'),
      ],
      variables: [],
    },
  },

  // ── Pro tier batch 3: E-commerce & Customer Support (#33-#45, #61-#65) ─

  // #33 — Low Inventory Alert to Supplier Purchase Order Draft
  {
    id: 'low-inventory-supplier-alert',
    name: 'Low inventory → supplier PO draft',
    description: 'Low-stock webhook (from Shopify or your sheet) → AI drafts a purchase order email to your supplier with the items that need reordering → you approve → sends the email and logs the PO.',
    category: 'E-commerce',
    premium: true,
    sampleInput: { supplier_email: 'orders@supplier.com', low_stock_items: 'SKU-A1 Cotton T-shirt - 5 left (reorder at 20), SKU-B2 Blue Hoodie - 2 left (reorder at 15)', store_name: 'MyStore' },
    definition: {
      nodes: [
        n('webhook', 'webhook_trigger', 0, 100, { label: 'Low stock webhook', method: 'POST', path: 'low-stock' }),
        n('inventory', 'integration_action', 250, 100, { label: 'Get product details (Shopify)', integration: 'shopify', operation: 'get_product', credentialId: '', input: { product_id: '{{ webhook.trigger.product_id }}' } }),
        n('ai', 'ai_agent', 500, 100, { label: 'Draft purchase order email', provider: 'openai', model: 'gpt-4o-mini', systemPrompt: 'You are a procurement assistant. Read the low-stock items and draft a professional purchase order email to the supplier. List each item that needs reordering with the current stock and suggested reorder quantity. Reply with ONLY JSON: {"subject": string, "body": string, "items_summary": string}.', userMessage: 'Supplier email: {{ webhook.trigger.supplier_email }}\nStore: {{ webhook.trigger.store_name }}\nLow stock items:\n{{ webhook.trigger.low_stock_items }}', maxTokens: 400, temperature: 0.3, credentialId: '' }),
        n('parse', 'mapper', 500, 100, { label: 'Read PO email', input: aiJson('ai'), mapping: '{"subject": "subject", "body": "body", "items_summary": "items_summary"}' }),
        n('approval', 'human_approval', 750, 100, { label: 'Approve PO email', message: 'Purchase order to {{ webhook.trigger.supplier_email }}:\n\nSubject: {{ parse.result.subject }}\n\n{{ parse.result.body }}\n\nSend?', expiresInMinutes: 240 }),
        n('email', 'gmail_send', 1000, 100, { label: 'Send PO email to supplier', to: '{{ webhook.trigger.supplier_email }}', subject: '{{ parse.result.subject }}', body: '{{ parse.result.body }}', credentialId: '' }),
        sheetAppend('log', 1250, 100, 'Log PO sent', 'Purchase orders!A:D', ['{{ webhook.trigger.supplier_email }}', '{{ parse.result.items_summary }}', 'Sent', '{{ webhook.trigger.store_name }}']),
      ],
      edges: [
        e('e1', 'webhook', 'inventory'),
        e('e2', 'inventory', 'ai'),
        e('e3', 'ai', 'parse'),
        e('e4', 'parse', 'approval'),
        e('e5', 'approval', 'email'),
        e('e6', 'email', 'log'),
      ],
      variables: [],
    },
  },

  // #34 — Post-Delivery 5-Star Review Request & Negative Feedback Filter
  {
    id: 'post-delivery-review-request',
    name: 'Post-delivery → review request',
    description: 'Order delivered webhook → AI generates a personalized review request email → you approve → sends the email to the customer and logs the request. If they reply negatively, route to support.',
    category: 'E-commerce',
    premium: true,
    sampleInput: { customer_name: 'Ana', customer_email: 'ana@x.com', order_id: '#1001', items: 'Cotton T-shirt, Blue Hoodie', delivery_date: '2026-11-18' },
    definition: {
      nodes: [
        n('webhook', 'webhook_trigger', 0, 100, { label: 'Order delivered webhook', method: 'POST', path: 'delivered' }),
        n('ai', 'ai_agent', 250, 100, { label: 'Generate review request', provider: 'openai', model: 'gpt-4o-mini', systemPrompt: 'You are a customer feedback assistant. Write a short, warm email asking the customer to leave a review for their recent order. Mention the specific items they bought. Reply with ONLY JSON: {"subject": string, "body": string}.', userMessage: 'Customer: {{ webhook.trigger.customer_name }} ({{ webhook.trigger.customer_email }})\nOrder: {{ webhook.trigger.order_id }}\nItems: {{ webhook.trigger.items }}\nDelivered: {{ webhook.trigger.delivery_date }}', maxTokens: 250, temperature: 0.4, credentialId: '' }),
        n('parse', 'mapper', 500, 100, { label: 'Read email', input: aiJson('ai'), mapping: '{"subject": "subject", "body": "body"}' }),
        n('approval', 'human_approval', 750, 100, { label: 'Approve review request', message: 'Send review request to {{ webhook.trigger.customer_email }}?\n\nSubject: {{ parse.result.subject }}\n\n{{ parse.result.body }}', expiresInMinutes: 240 }),
        n('email', 'gmail_send', 1000, 100, { label: 'Send review request', to: '{{ webhook.trigger.customer_email }}', subject: '{{ parse.result.subject }}', body: '{{ parse.result.body }}', credentialId: '' }),
        sheetAppend('log', 1250, 100, 'Log review request', 'Review requests!A:E', ['{{ webhook.trigger.order_id }}', '{{ webhook.trigger.customer_name }}', '{{ webhook.trigger.customer_email }}', '{{ webhook.trigger.items }}', 'Request sent']),
      ],
      edges: [
        e('e1', 'webhook', 'ai'),
        e('e2', 'ai', 'parse'),
        e('e3', 'parse', 'approval'),
        e('e4', 'approval', 'email'),
        e('e5', 'email', 'log'),
      ],
      variables: [],
    },
  },

  // #36 — Order Shipped to Live Tracking Link Broadcaster
  {
    id: 'order-shipped-tracking-broadcast',
    name: 'Order shipped → tracking link broadcast',
    description: 'Order shipped webhook → formats a WhatsApp and email with the tracking link → you approve → sends both to the customer and logs the shipment.',
    category: 'E-commerce',
    premium: true,
    sampleInput: { customer_name: 'Ana', customer_email: 'ana@x.com', customer_phone: '+15551234567', order_id: '#1001', tracking_number: 'TRK123456', tracking_url: 'https://t.co/TRK123456' },
    definition: {
      nodes: [
        n('webhook', 'webhook_trigger', 0, 100, { label: 'Order shipped webhook', method: 'POST', path: 'shipped' }),
        n('order', 'integration_action', 250, 200, { label: 'Get order details (Shopify)', integration: 'shopify', operation: 'get_order', credentialId: '', input: { order_id: '{{ webhook.trigger.order_id }}' } }),
        n('format-wa', 'set_variable', 500, 0, { label: 'Format WhatsApp message', variableName: 'wa_msg', value: `Hi {{ webhook.trigger.customer_name }}! Your order {{ webhook.trigger.order_id }} has shipped. Track it here: {{ webhook.trigger.tracking_url }}` }),
        n('format-email', 'set_variable', 250, 200, { label: 'Format email', variableName: 'email_body', value: `Hi {{ webhook.trigger.customer_name }},\n\nYour order {{ webhook.trigger.order_id }} has been shipped!\n\nTracking number: {{ webhook.trigger.tracking_number }}\nTrack your package: {{ webhook.trigger.tracking_url }}\n\nThank you for shopping with us!` }),
        n('approval', 'human_approval', 500, 100, { label: 'Approve tracking broadcast', message: 'Send tracking link for order {{ webhook.trigger.order_id }} to {{ webhook.trigger.customer_name }}?\n\nWhatsApp: {{ format-wa.value }}\n\nEmail: {{ format-email.value }}', expiresInMinutes: 60 }),
        n('whatsapp', 'whatsapp_message', 750, 0, { label: 'Send WhatsApp tracking', to: '{{ webhook.trigger.customer_phone }}', from: '', body: '{{ format-wa.value }}', credentialId: '' }),
        n('email', 'gmail_send', 750, 200, { label: 'Send tracking email', to: '{{ webhook.trigger.customer_email }}', subject: 'Your order {{ webhook.trigger.order_id }} has shipped!', body: '{{ format-email.value }}', credentialId: '' }),
        sheetAppend('log', 1000, 100, 'Log shipment broadcast', 'Shipments!A:F', ['{{ webhook.trigger.order_id }}', '{{ webhook.trigger.customer_name }}', '{{ webhook.trigger.tracking_number }}', 'WhatsApp sent', 'Email sent', 'Broadcast complete']),
      ],
      edges: [
        e('e1', 'webhook', 'order'),
        e('e2', 'webhook', 'format-wa'),
        e('e3', 'webhook', 'format-email'),
        e('e4', 'format-wa', 'approval'),
        e('e5', 'format-email', 'approval'),
        e('e6', 'approval', 'whatsapp'),
        e('e7', 'approval', 'email'),
        e('e8', 'whatsapp', 'log'),
      ],
      variables: [],
    },
  },

  // #37 — High-Value VIP Customer Tagging & Loyalty Gift Trigger
  {
    id: 'vip-customer-loyalty-trigger',
    name: 'VIP customer → loyalty gift trigger',
    description: 'High-value order webhook (order above threshold) → AI generates a loyalty gift suggestion and a personal thank-you message → you approve → sends the thank-you email and notifies your team in Slack to arrange the gift.',
    category: 'E-commerce',
    premium: true,
    sampleInput: { customer_name: 'Ana', customer_email: 'ana@x.com', customer_phone: '+15551234567', order_value: '2500', currency: 'USD', order_count: 15, threshold: '1000' },
    definition: {
      nodes: [
        n('webhook', 'webhook_trigger', 0, 100, { label: 'High-value order webhook', method: 'POST', path: 'vip-order' }),
        n('ai', 'ai_agent', 250, 100, { label: 'Generate loyalty gift + thank-you', provider: 'openai', model: 'gpt-4o-mini', systemPrompt: 'You are a customer loyalty assistant. Read the customer order history and generate: 1. A gift suggestion appropriate for their spend level (under $50). 2. A warm thank-you email. Reply with ONLY JSON: {"gift_suggestion": string, "email_subject": string, "email_body": string}.', userMessage: 'Customer: {{ webhook.trigger.customer_name }} ({{ webhook.trigger.customer_email }})\nThis order: {{ webhook.trigger.order_value }} {{ webhook.trigger.currency }}\nTotal orders: {{ webhook.trigger.order_count }}\nVIP threshold: {{ webhook.trigger.threshold }} {{ webhook.trigger.currency }}', maxTokens: 300, temperature: 0.4, credentialId: '' }),
        n('parse', 'mapper', 500, 100, { label: 'Read loyalty data', input: aiJson('ai'), mapping: '{"gift_suggestion": "gift_suggestion", "email_subject": "email_subject", "email_body": "email_body"}' }),
        n('approval', 'human_approval', 750, 100, { label: 'Approve VIP thank-you', message: 'VIP customer {{ webhook.trigger.customer_name }}!\n\nGift suggestion: {{ parse.result.gift_suggestion }}\n\nThank-you email:\nSubject: {{ parse.result.email_subject }}\n\n{{ parse.result.email_body }}\n\nSend email and arrange gift?', expiresInMinutes: 240 }),
        n('email', 'gmail_send', 1000, 0, { label: 'Send thank-you email', to: '{{ webhook.trigger.customer_email }}', subject: '{{ parse.result.email_subject }}', body: '{{ parse.result.email_body }}', credentialId: '' }),
        n('slack', 'slack_message', 1000, 200, { label: 'Notify team to arrange gift', channel: '#customer-success', text: 'VIP gift for {{ webhook.trigger.customer_name }} ({{ webhook.trigger.order_value }} {{ webhook.trigger.currency }}, {{ webhook.trigger.order_count }} orders). Gift: {{ parse.result.gift_suggestion }}', credentialId: '' }),
        sheetAppend('log', 1250, 100, 'Log VIP loyalty action', 'VIP log!A:F', ['{{ webhook.trigger.customer_name }}', '{{ webhook.trigger.customer_email }}', '{{ webhook.trigger.order_value }}', '{{ webhook.trigger.order_count }}', '{{ parse.result.gift_suggestion }}', 'Actioned']),
      ],
      edges: [
        e('e1', 'webhook', 'ai'),
        e('e2', 'ai', 'parse'),
        e('e3', 'parse', 'approval'),
        e('e4', 'approval', 'email'),
        e('e5', 'approval', 'slack'),
        e('e6', 'email', 'log'),
      ],
      variables: [],
    },
  },

  // #38 — Return & Refund Request Auto-Approval & Label Generator
  {
    id: 'return-refund-auto-approval',
    name: 'Return/refund → auto-approval + label',
    description: 'Return request webhook → AI classifies the return (auto-approve for low-value, manual review for high-value) → you approve → sends the return instructions email and logs the return.',
    category: 'E-commerce',
    premium: true,
    sampleInput: { customer_name: 'Ana', customer_email: 'ana@x.com', order_id: '#1001', item: 'Cotton T-shirt', reason: 'Wrong size', item_value: '25', currency: 'USD' },
    definition: {
      nodes: [
        n('webhook', 'webhook_trigger', 0, 100, { label: 'Return request webhook', method: 'POST', path: 'return-request' }),
        n('ai', 'ai_agent', 250, 100, { label: 'Classify return', provider: 'openai', model: 'gpt-4o-mini', systemPrompt: 'You are a returns assistant. Read the return request and classify it: auto_approve (item value under $50, valid reason like wrong size or defect), manual_review (value over $50 or suspicious reason). Generate return instructions with a return address. Reply with ONLY JSON: {"classification": "auto_approve"|"manual_review", "instructions": string, "email_subject": string, "email_body": string}.', userMessage: 'Customer: {{ webhook.trigger.customer_name }} ({{ webhook.trigger.customer_email }})\nOrder: {{ webhook.trigger.order_id }}\nItem: {{ webhook.trigger.item }}\nReason: {{ webhook.trigger.reason }}\nValue: {{ webhook.trigger.item_value }} {{ webhook.trigger.currency }}', maxTokens: 350, temperature: 0.2, credentialId: '' }),
        n('parse', 'mapper', 500, 100, { label: 'Read return data', input: aiJson('ai'), mapping: '{"classification": "classification", "instructions": "instructions", "email_subject": "email_subject", "email_body": "email_body"}' }),
        n('approval', 'human_approval', 750, 100, { label: 'Approve return', message: 'Return request for {{ webhook.trigger.order_id }}:\n\nClassification: {{ parse.result.classification }}\nItem: {{ webhook.trigger.item }} ({{ webhook.trigger.item_value }} {{ webhook.trigger.currency }})\nReason: {{ webhook.trigger.reason }}\n\nInstructions: {{ parse.result.instructions }}\n\nSend return email to customer?', expiresInMinutes: 240 }),
        n('email', 'gmail_send', 1000, 100, { label: 'Send return instructions', to: '{{ webhook.trigger.customer_email }}', subject: '{{ parse.result.email_subject }}', body: '{{ parse.result.email_body }}', credentialId: '' }),
        sheetAppend('log', 1250, 100, 'Log return', 'Returns!A:G', ['{{ webhook.trigger.order_id }}', '{{ webhook.trigger.customer_name }}', '{{ webhook.trigger.item }}', '{{ webhook.trigger.reason }}', '{{ parse.result.classification }}', 'Instructions sent']),
      ],
      edges: [
        e('e1', 'webhook', 'ai'),
        e('e2', 'ai', 'parse'),
        e('e3', 'parse', 'approval'),
        e('e4', 'approval', 'email'),
        e('e5', 'email', 'log'),
      ],
      variables: [],
    },
  },

  // #40 — Daily Shopify/WooCommerce Sales & Profit Margin Digest
  {
    id: 'daily-sales-profit-digest',
    name: 'Daily sales → profit margin digest',
    description: 'Manual trigger with the days sales summary → AI generates a digest with total revenue, top products, and profit margin → you approve → emails the digest to yourself and logs it.',
    category: 'E-commerce',
    premium: true,
    sampleInput: { sales_summary: 'Order 1: T-shirt $29 (cost $12). Order 2: Hoodie $59 (cost $25). Order 3: 2x T-shirts $58 (cost $24). Total orders: 3. Total revenue: $146.' },
    definition: {
      nodes: [
        n('manual', 'manual_trigger', 0, 100, { label: 'Paste daily sales' }),
        n('ai', 'ai_agent', 250, 100, { label: 'Generate profit digest', provider: 'openai', model: 'gpt-4o-mini', systemPrompt: 'You are a sales analytics assistant. Read the days sales summary and calculate: total_revenue, total_cost, gross_profit, profit_margin_percent, top_selling_product. Reply with ONLY JSON: {"digest": string, "total_revenue": string, "profit_margin": string, "top_product": string}.', userMessage: 'Daily sales summary:\n{{ manual.trigger.sales_summary }}', maxTokens: 300, temperature: 0.1, credentialId: '' }),
        n('parse', 'mapper', 500, 100, { label: 'Read digest', input: aiJson('ai'), mapping: '{"digest": "digest", "total_revenue": "total_revenue", "profit_margin": "profit_margin", "top_product": "top_product"}' }),
        n('approval', 'human_approval', 750, 100, { label: 'Approve digest', message: 'Daily sales digest:\n\n{{ parse.result.digest }}\n\nTotal revenue: {{ parse.result.total_revenue }}\nProfit margin: {{ parse.result.profit_margin }}\nTop product: {{ parse.result.top_product }}\n\nEmail to yourself?', expiresInMinutes: 120 }),
        n('email', 'gmail_send', 1000, 100, { label: 'Email digest', to: '', subject: 'Daily sales digest: {{ parse.result.total_revenue }} revenue, {{ parse.result.profit_margin }} margin', body: 'Daily sales digest:\n\n{{ parse.result.digest }}\n\nTotal revenue: {{ parse.result.total_revenue }}\nProfit margin: {{ parse.result.profit_margin }}\nTop product: {{ parse.result.top_product }}', credentialId: '' }),
        sheetAppend('log', 1250, 100, 'Log daily digest', 'Sales digests!A:D', ['{{ parse.result.total_revenue }}', '{{ parse.result.profit_margin }}', '{{ parse.result.top_product }}', 'Sent']),
      ],
      edges: [
        e('e1', 'manual', 'ai'),
        e('e2', 'ai', 'parse'),
        e('e3', 'parse', 'approval'),
        e('e4', 'approval', 'email'),
        e('e5', 'email', 'log'),
      ],
      variables: [],
    },
  },

  // #61 — AI Support Ticket Sentiment & Urgency Router
  {
    id: 'support-ticket-sentiment-router',
    name: 'Support ticket → sentiment + urgency router',
    description: 'New support ticket webhook → AI classifies sentiment (angry, neutral, happy) and urgency → routes angry or VIP tickets to immediate Slack alert, others to auto-reply with FAQ → you approve → sends alert or email.',
    category: 'Customer Support',
    premium: true,
    sampleInput: { ticket_id: 'TKT-001', customer_email: 'ana@x.com', customer_name: 'Ana', subject: 'My order is 5 days late and nobody is responding!', body: 'This is unacceptable. I want a refund immediately.', is_vip: false },
    definition: {
      nodes: [
        n('webhook', 'webhook_trigger', 0, 100, { label: 'Support ticket webhook', method: 'POST', path: 'support-ticket' }),
        n('ai', 'ai_agent', 250, 100, { label: 'Classify ticket', provider: 'openai', model: 'gpt-4o-mini', systemPrompt: 'You are a support ticket classifier. Read the ticket and classify: sentiment (angry, neutral, happy), urgency (high, normal, low), category (billing, bug, shipping, general). Also generate a draft auto-reply for non-urgent tickets. Reply with ONLY JSON: {"sentiment": string, "urgency": string, "category": string, "auto_reply": string, "needs_escalation": boolean}.', userMessage: 'Ticket: {{ webhook.trigger.ticket_id }}\nFrom: {{ webhook.trigger.customer_name }} ({{ webhook.trigger.customer_email }})\nSubject: {{ webhook.trigger.subject }}\nBody: {{ webhook.trigger.body }}\nVIP: {{ webhook.trigger.is_vip }}', maxTokens: 350, temperature: 0.2, credentialId: '' }),
        n('parse', 'mapper', 500, 100, { label: 'Read classification', input: aiJson('ai'), mapping: '{"sentiment": "sentiment", "urgency": "urgency", "category": "category", "auto_reply": "auto_reply", "needs_escalation": "needs_escalation"}' }),
        n('cond', 'condition', 750, 100, { label: 'Needs escalation?', condition: "String($[\"parse\"].result.needs_escalation) === 'true'" }),
        n('approval-escalate', 'human_approval', 1000, 0, { label: 'Approve escalation alert', message: 'ESCALATE ticket {{ webhook.trigger.ticket_id }} ({{ parse.result.sentiment }}, {{ parse.result.urgency }}):\n\n{{ webhook.trigger.subject }}\n\n{{ webhook.trigger.body }}\n\nAlert team?', expiresInMinutes: 30 }),
        n('slack', 'slack_message', 1250, 0, { label: 'Alert support team in Slack', channel: '#support', text: 'ESCALATED: {{ webhook.trigger.ticket_id }} from {{ webhook.trigger.customer_name }} - {{ parse.result.sentiment }}, {{ parse.result.urgency }}. {{ webhook.trigger.subject }}', credentialId: '' }),
        n('approval-reply', 'human_approval', 1000, 200, { label: 'Approve auto-reply', message: 'Auto-reply to {{ webhook.trigger.customer_name }} for ticket {{ webhook.trigger.ticket_id }}:\n\n{{ parse.result.auto_reply }}\n\nSend?', expiresInMinutes: 60 }),
        n('email', 'gmail_send', 1250, 200, { label: 'Send auto-reply email', to: '{{ webhook.trigger.customer_email }}', subject: 'Re: {{ webhook.trigger.subject }}', body: '{{ parse.result.auto_reply }}', credentialId: '' }),
        sheetAppend('log', 1500, 100, 'Log ticket routing', 'Support tickets!A:F', ['{{ webhook.trigger.ticket_id }}', '{{ webhook.trigger.customer_name }}', '{{ parse.result.sentiment }}', '{{ parse.result.urgency }}', '{{ parse.result.category }}', 'Routed']),
      ],
      edges: [
        e('e1', 'webhook', 'ai'),
        e('e2', 'ai', 'parse'),
        e('e3', 'parse', 'cond'),
        e('e4', 'cond', 'approval-escalate', 'true'),
        e('e5', 'approval-escalate', 'slack'),
        e('e6', 'approval-escalate', 'log'),
        e('e7', 'cond', 'approval-reply', 'false'),
        e('e8', 'approval-reply', 'email'),
        e('e9', 'email', 'log'),
      ],
      variables: [],
    },
  },

  // #63 — SLA Breach 30-Minute Warning Escalation
  {
    id: 'sla-breach-escalation',
    name: 'SLA breach → 30-min warning escalation',
    description: 'SLA warning webhook (ticket approaching breach) → AI generates an escalation message → you approve → alerts the support manager in Slack and logs the escalation.',
    category: 'Customer Support',
    premium: true,
    sampleInput: { ticket_id: 'TKT-055', customer_name: 'Acme Corp', sla_deadline: '2026-11-19T16:00:00Z', minutes_remaining: '25', priority: 'high', agent: 'Sarah' },
    definition: {
      nodes: [
        n('webhook', 'webhook_trigger', 0, 100, { label: 'SLA warning webhook', method: 'POST', path: 'sla-warning' }),
        n('ai', 'ai_agent', 250, 100, { label: 'Generate escalation message', provider: 'openai', model: 'gpt-4o-mini', systemPrompt: 'You are a support SLA monitor. Read the SLA warning and generate a concise escalation message for the support manager. Reply with ONLY JSON: {"escalation_message": string, "recommended_action": string}.', userMessage: 'Ticket: {{ webhook.trigger.ticket_id }}\nCustomer: {{ webhook.trigger.customer_name }}\nSLA deadline: {{ webhook.trigger.sla_deadline }}\nMinutes remaining: {{ webhook.trigger.minutes_remaining }}\nPriority: {{ webhook.trigger.priority }}\nAssigned agent: {{ webhook.trigger.agent }}', maxTokens: 200, temperature: 0.2, credentialId: '' }),
        n('parse', 'mapper', 500, 100, { label: 'Read escalation', input: aiJson('ai'), mapping: '{"escalation_message": "escalation_message", "recommended_action": "recommended_action"}' }),
        n('approval', 'human_approval', 750, 100, { label: 'Approve escalation', message: 'SLA BREACH WARNING: {{ webhook.trigger.ticket_id }} for {{ webhook.trigger.customer_name }}\n\nMinutes remaining: {{ webhook.trigger.minutes_remaining }}\nAgent: {{ webhook.trigger.agent }}\n\n{{ parse.result.escalation_message }}\nRecommended: {{ parse.result.recommended_action }}\n\nEscalate to manager?', expiresInMinutes: 15 }),
        n('slack', 'slack_message', 1000, 100, { label: 'Alert support manager', channel: '#support-managers', text: 'SLA BREACH: {{ webhook.trigger.ticket_id }} ({{ webhook.trigger.customer_name }}) - {{ webhook.trigger.minutes_remaining }} min left. Agent: {{ webhook.trigger.agent }}. {{ parse.result.escalation_message }}', credentialId: '' }),
        sheetAppend('log', 1250, 100, 'Log SLA escalation', 'SLA escalations!A:F', ['{{ webhook.trigger.ticket_id }}', '{{ webhook.trigger.customer_name }}', '{{ webhook.trigger.minutes_remaining }}', '{{ webhook.trigger.agent }}', 'Escalated']),
      ],
      edges: [
        e('e1', 'webhook', 'ai'),
        e('e2', 'ai', 'parse'),
        e('e3', 'parse', 'approval'),
        e('e4', 'approval', 'slack'),
        e('e5', 'approval', 'log'),
      ],
      variables: [],
    },
  },

  // #64 — Negative CSAT/NPS Score Immediate Manager Alert
  {
    id: 'negative-csat-manager-alert',
    name: 'Negative CSAT → manager alert',
    description: 'Low CSAT/NPS score webhook → AI generates a summary and a suggested recovery action → you approve → alerts the customer success manager in Slack and logs the score.',
    category: 'Customer Support',
    premium: true,
    sampleInput: { customer_name: 'Acme Corp', score: '2', feedback: 'The product is too slow and the support takes too long to respond.', survey_type: 'CSAT', manager_channel: '#cs-managers' },
    definition: {
      nodes: [
        n('webhook', 'webhook_trigger', 0, 100, { label: 'Low CSAT webhook', method: 'POST', path: 'low-csat' }),
        n('ai', 'ai_agent', 250, 100, { label: 'Generate recovery action', provider: 'openai', model: 'gpt-4o-mini', systemPrompt: 'You are a customer success assistant. Read the low CSAT score and feedback. Generate: 1. A concise summary of the issue. 2. A recommended recovery action. Reply with ONLY JSON: {"summary": string, "recovery_action": string, "slack_message": string}.', userMessage: 'Customer: {{ webhook.trigger.customer_name }}\nScore: {{ webhook.trigger.score }}/5\nSurvey: {{ webhook.trigger.survey_type }}\nFeedback: {{ webhook.trigger.feedback }}', maxTokens: 250, temperature: 0.3, credentialId: '' }),
        n('parse', 'mapper', 500, 100, { label: 'Read recovery data', input: aiJson('ai'), mapping: '{"summary": "summary", "recovery_action": "recovery_action", "slack_message": "slack_message"}' }),
        n('approval', 'human_approval', 750, 100, { label: 'Approve manager alert', message: 'Negative CSAT from {{ webhook.trigger.customer_name }} ({{ webhook.trigger.score }}/5):\n\nSummary: {{ parse.result.summary }}\nFeedback: {{ webhook.trigger.feedback }}\n\nRecovery action: {{ parse.result.recovery_action }}\n\nAlert CS manager?', expiresInMinutes: 30 }),
        n('slack', 'slack_message', 1000, 100, { label: 'Alert CS manager in Slack', channel: '{{ webhook.trigger.manager_channel }}', text: '{{ parse.result.slack_message }}', credentialId: '' }),
        sheetAppend('log', 1250, 100, 'Log negative CSAT', 'CSAT alerts!A:E', ['{{ webhook.trigger.customer_name }}', '{{ webhook.trigger.score }}', '{{ webhook.trigger.feedback }}', '{{ parse.result.recovery_action }}', 'Alerted']),
      ],
      edges: [
        e('e1', 'webhook', 'ai'),
        e('e2', 'ai', 'parse'),
        e('e3', 'parse', 'approval'),
        e('e4', 'approval', 'slack'),
        e('e5', 'approval', 'log'),
      ],
      variables: [],
    },
  },

  // #65 — Inactive User 14-Day Churn Prevention Check-In
  {
    id: 'inactive-user-churn-checkin',
    name: 'Inactive user → 14-day churn check-in',
    description: 'Inactive user webhook (no login in 14 days) → AI generates a personalized re-engagement email → you approve → sends the email and logs the check-in.',
    category: 'Customer Success',
    premium: true,
    sampleInput: { user_name: 'Ana', user_email: 'ana@x.com', last_login: '2026-11-05', days_inactive: '14', features_used: 'workflow builder, Slack integration', plan: 'Pro' },
    definition: {
      nodes: [
        n('webhook', 'webhook_trigger', 0, 100, { label: 'Inactive user webhook', method: 'POST', path: 'inactive-user' }),
        n('ai', 'ai_agent', 250, 100, { label: 'Generate re-engagement email', provider: 'openai', model: 'gpt-4o-mini', systemPrompt: 'You are a customer success assistant. Read the inactive user data and write a warm, personalized re-engagement email that references the features they used. Do not be pushy. Offer help. Reply with ONLY JSON: {"subject": string, "body": string}.', userMessage: 'User: {{ webhook.trigger.user_name }} ({{ webhook.trigger.user_email }})\nLast login: {{ webhook.trigger.last_login }}\nDays inactive: {{ webhook.trigger.days_inactive }}\nFeatures used: {{ webhook.trigger.features_used }}\nPlan: {{ webhook.trigger.plan }}', maxTokens: 300, temperature: 0.4, credentialId: '' }),
        n('parse', 'mapper', 500, 100, { label: 'Read email', input: aiJson('ai'), mapping: '{"subject": "subject", "body": "body"}' }),
        n('approval', 'human_approval', 750, 100, { label: 'Approve check-in email', message: 'Re-engagement email for {{ webhook.trigger.user_name }} ({{ webhook.trigger.days_inactive }} days inactive):\n\nSubject: {{ parse.result.subject }}\n\n{{ parse.result.body }}\n\nSend?', expiresInMinutes: 120 }),
        n('email', 'gmail_send', 1000, 100, { label: 'Send re-engagement email', to: '{{ webhook.trigger.user_email }}', subject: '{{ parse.result.subject }}', body: '{{ parse.result.body }}', credentialId: '' }),
        sheetAppend('log', 1250, 100, 'Log churn check-in', 'Churn check-ins!A:E', ['{{ webhook.trigger.user_name }}', '{{ webhook.trigger.user_email }}', '{{ webhook.trigger.days_inactive }}', '{{ webhook.trigger.plan }}', 'Check-in sent']),
      ],
      edges: [
        e('e1', 'webhook', 'ai'),
        e('e2', 'ai', 'parse'),
        e('e3', 'parse', 'approval'),
        e('e4', 'approval', 'email'),
        e('e5', 'email', 'log'),
      ],
      variables: [],
    },
  },

  // ── Pro tier batch 4: HR, Real Estate, Healthcare, Legal, Education,
  //    Hospitality, IT/DevOps (#73-#78, #83-#90, #107-#114, #115-#122,
  //    #123-#129, #130-#136) ──────────────────────────────────────────

  // #73 — AI Resume Screener & Top Candidate Ranker
  {
    id: 'resume-screener-ranker',
    name: 'Resume → AI screener + ranker',
    description: 'Job application webhook (with resume text) → AI scores the candidate against the job description, generates a 3-bullet assessment → you approve → shortlists top candidates by emailing the hiring manager and logging the score.',
    category: 'HR & Recruiting',
    premium: true,
    sampleInput: { candidate_name: 'Ana Lopez', candidate_email: 'ana@x.com', resume_text: '5 years Go, Postgres, Kubernetes. Led a team of 3. Built a distributed task queue.', job_title: 'Senior Backend Engineer', job_description: 'Go, Postgres, distributed systems, team leadership' },
    definition: {
      nodes: [
        n('webhook', 'webhook_trigger', 0, 100, { label: 'Job application webhook', method: 'POST', path: 'job-app' }),
        n('ai', 'ai_agent', 250, 100, { label: 'Score + assess candidate', provider: 'openai', model: 'gpt-4o-mini', systemPrompt: 'You are a technical recruiter. Read the resume and job description. Score the candidate 1-100 against the job requirements. Generate a 3-bullet assessment (strengths, gaps, recommendation). Reply with ONLY JSON: {"score": number, "assessment": string, "recommendation": "shortlist"|"pass"|"strong_pass", "skills_match": string}.', userMessage: 'Candidate: {{ webhook.trigger.candidate_name }} ({{ webhook.trigger.candidate_email }})\nJob: {{ webhook.trigger.job_title }}\nJob description: {{ webhook.trigger.job_description }}\nResume:\n{{ webhook.trigger.resume_text }}', maxTokens: 300, temperature: 0.2, credentialId: '' }),
        n('parse', 'mapper', 500, 100, { label: 'Read score', input: aiJson('ai'), mapping: '{"score": "score", "assessment": "assessment", "recommendation": "recommendation", "skills_match": "skills_match"}' }),
        n('cond', 'condition', 750, 100, { label: 'Score above 80?', condition: "Number($[\"parse\"].result.score) >= 80" }),
        n('approval', 'human_approval', 1000, 0, { label: 'Approve shortlist', message: 'SHORTLIST: {{ webhook.trigger.candidate_name }} scored {{ parse.result.score }}/100\n\nRecommendation: {{ parse.result.recommendation }}\nSkills: {{ parse.result.skills_match }}\nAssessment: {{ parse.result.assessment }}\n\nEmail hiring manager?', expiresInMinutes: 240 }),
        n('email', 'gmail_send', 1250, 0, { label: 'Email hiring manager', to: '', subject: 'Shortlist: {{ webhook.trigger.candidate_name }} ({{ parse.result.score }}/100) for {{ webhook.trigger.job_title }}', body: 'A new candidate has been shortlisted:\n\nName: {{ webhook.trigger.candidate_name }}\nEmail: {{ webhook.trigger.candidate_email }}\nScore: {{ parse.result.score }}/100\nRecommendation: {{ parse.result.recommendation }}\n\nAssessment:\n{{ parse.result.assessment }}\n\nSkills match: {{ parse.result.skills_match }}', credentialId: '' }),
        sheetAppend('log', 1500, 100, 'Log candidate score', 'Candidates!A:G', ['{{ webhook.trigger.candidate_name }}', '{{ webhook.trigger.candidate_email }}', '{{ webhook.trigger.job_title }}', '{{ parse.result.score }}', '{{ parse.result.recommendation }}', '{{ parse.result.assessment }}', 'Scored']),
      ],
      edges: [
        e('e1', 'webhook', 'ai'),
        e('e2', 'ai', 'parse'),
        e('e3', 'parse', 'cond'),
        e('e4', 'cond', 'approval', 'true'),
        e('e5', 'approval', 'email'),
        e('e6', 'approval', 'log'),
      ],
      variables: [],
    },
  },

  // #76 — Signed Offer Letter to New Hire IT & Slack Provisioning
  {
    id: 'offer-letter-provisioning',
    name: 'Offer signed → IT + Slack provisioning',
    description: 'Offer-signed webhook → AI generates an IT provisioning checklist and a Slack welcome message → you approve → emails IT and posts in the new hires Slack channel.',
    category: 'HR & Recruiting',
    premium: true,
    sampleInput: { hire_name: 'Ana Lopez', hire_email: 'ana@x.com', role: 'Senior Backend Engineer', start_date: '2026-12-01', department: 'Engineering', manager: 'Sarah' },
    definition: {
      nodes: [
        n('webhook', 'webhook_trigger', 0, 100, { label: 'Offer signed webhook', method: 'POST', path: 'offer-signed' }),
        n('ai', 'ai_agent', 250, 100, { label: 'Generate provisioning checklist', provider: 'openai', model: 'gpt-4o-mini', systemPrompt: 'You are an IT onboarding assistant. Read the new hire details and generate: 1. An IT provisioning email with a checklist (laptop, accounts, access). 2. A Slack welcome message. Reply with ONLY JSON: {"it_email_subject": string, "it_email_body": string, "slack_message": string}.', userMessage: 'New hire: {{ webhook.trigger.hire_name }} ({{ webhook.trigger.hire_email }})\nRole: {{ webhook.trigger.role }}\nDepartment: {{ webhook.trigger.department }}\nStart date: {{ webhook.trigger.start_date }}\nManager: {{ webhook.trigger.manager }}', maxTokens: 400, temperature: 0.3, credentialId: '' }),
        n('parse', 'mapper', 500, 100, { label: 'Read provisioning data', input: aiJson('ai'), mapping: '{"it_email_subject": "it_email_subject", "it_email_body": "it_email_body", "slack_message": "slack_message"}' }),
        n('approval', 'human_approval', 750, 100, { label: 'Approve provisioning', message: 'Provisioning for {{ webhook.trigger.hire_name }} ({{ webhook.trigger.role }}):\n\nIT email: {{ parse.result.it_email_subject }}\n{{ parse.result.it_email_body }}\n\nSlack: {{ parse.result.slack_message }}\n\nSend?', expiresInMinutes: 240 }),
        n('email', 'gmail_send', 1000, 0, { label: 'Email IT provisioning', to: '', subject: '{{ parse.result.it_email_subject }}', body: '{{ parse.result.it_email_body }}', credentialId: '' }),
        n('slack', 'slack_message', 1000, 200, { label: 'Post welcome in Slack', channel: '#new-hires', text: '{{ parse.result.slack_message }}', credentialId: '' }),
        sheetAppend('log', 1250, 100, 'Log provisioning', 'Onboarding!A:F', ['{{ webhook.trigger.hire_name }}', '{{ webhook.trigger.hire_email }}', '{{ webhook.trigger.role }}', '{{ webhook.trigger.start_date }}', 'Provisioned']),
      ],
      edges: [
        e('e1', 'webhook', 'ai'),
        e('e2', 'ai', 'parse'),
        e('e3', 'parse', 'approval'),
        e('e4', 'approval', 'email'),
        e('e5', 'approval', 'slack'),
        e('e6', 'email', 'log'),
      ],
      variables: [],
    },
  },

  // #83 — Property Portal Inquiry to 24/7 Viewing Scheduler
  {
    id: 'property-inquiry-viewing-scheduler',
    name: 'Property inquiry → viewing scheduler',
    description: 'Property inquiry webhook → AI generates a personalized viewing offer message → you approve → sends a WhatsApp message with the viewing link and logs the inquiry.',
    category: 'Real Estate',
    premium: true,
    sampleInput: { inquirer_name: 'John', inquirer_phone: '+15551234567', inquirer_email: 'john@x.com', property_title: '3-bed apartment in Lekki Phase 1', property_price: '450,000 NGN/year' },
    definition: {
      nodes: [
        n('webhook', 'webhook_trigger', 0, 100, { label: 'Property inquiry webhook', method: 'POST', path: 'property-inquiry' }),
        n('ai', 'ai_agent', 250, 100, { label: 'Generate viewing offer', provider: 'openai', model: 'gpt-4o-mini', systemPrompt: 'You are a real estate assistant. Read the property inquiry and generate a warm WhatsApp message offering a viewing appointment. Include the property title and price. Reply with ONLY JSON: {"message": string, "email_subject": string, "email_body": string}.', userMessage: 'Inquirer: {{ webhook.trigger.inquirer_name }} ({{ webhook.trigger.inquirer_phone }}, {{ webhook.trigger.inquirer_email }})\nProperty: {{ webhook.trigger.property_title }}\nPrice: {{ webhook.trigger.property_price }}', maxTokens: 200, temperature: 0.4, credentialId: '' }),
        n('parse', 'mapper', 500, 100, { label: 'Read messages', input: aiJson('ai'), mapping: '{"message": "message", "email_subject": "email_subject", "email_body": "email_body"}' }),
        n('approval', 'human_approval', 750, 100, { label: 'Approve viewing offer', message: 'Property viewing offer for {{ webhook.trigger.inquirer_name }}:\n\nWhatsApp: {{ parse.result.message }}\n\nEmail: {{ parse.result.email_subject }}\n\nSend?', expiresInMinutes: 120 }),
        n('whatsapp', 'whatsapp_message', 1000, 0, { label: 'Send WhatsApp viewing offer', to: '{{ webhook.trigger.inquirer_phone }}', from: '', body: '{{ parse.result.message }}', credentialId: '' }),
        n('email', 'gmail_send', 1000, 200, { label: 'Send email viewing offer', to: '{{ webhook.trigger.inquirer_email }}', subject: '{{ parse.result.email_subject }}', body: '{{ parse.result.email_body }}', credentialId: '' }),
        sheetAppend('log', 1250, 100, 'Log inquiry', 'Property inquiries!A:E', ['{{ webhook.trigger.inquirer_name }}', '{{ webhook.trigger.inquirer_phone }}', '{{ webhook.trigger.property_title }}', '{{ webhook.trigger.property_price }}', 'Viewing offered']),
      ],
      edges: [
        e('e1', 'webhook', 'ai'),
        e('e2', 'ai', 'parse'),
        e('e3', 'parse', 'approval'),
        e('e4', 'approval', 'whatsapp'),
        e('e5', 'approval', 'email'),
        e('e6', 'whatsapp', 'log'),
      ],
      variables: [],
    },
  },

  // #84 — Tenant Maintenance Photo Report to Artisan Dispatcher
  {
    id: 'tenant-maintenance-dispatcher',
    name: 'Tenant maintenance → artisan dispatcher',
    description: 'Tenant maintenance report webhook (with photo URL and description) → AI identifies the issue category and severity → you approve → sends WhatsApp to the matched artisan and notifies the tenant.',
    category: 'Real Estate',
    premium: true,
    sampleInput: { tenant_name: 'John', tenant_phone: '+15551234567', property_address: '12 Marina Road, Apt 4B', issue_description: 'Leaking kitchen pipe under the sink, water on the floor', photo_url: 'https://example.com/leak.jpg' },
    definition: {
      nodes: [
        n('webhook', 'webhook_trigger', 0, 100, { label: 'Maintenance report webhook', method: 'POST', path: 'maintenance' }),
        n('ai', 'ai_agent', 250, 100, { label: 'Classify issue + suggest artisan', provider: 'openai', model: 'gpt-4o-mini', systemPrompt: 'You are a property maintenance dispatcher. Read the maintenance report and identify: category (plumbing, electrical, hvac, carpentry, general), severity (emergency, high, normal), and a 1-sentence dispatch message for the artisan. Reply with ONLY JSON: {"category": string, "severity": string, "dispatch_message": string, "tenant_notification": string}.', userMessage: 'Tenant: {{ webhook.trigger.tenant_name }}\nPhone: {{ webhook.trigger.tenant_phone }}\nProperty: {{ webhook.trigger.property_address }}\nIssue: {{ webhook.trigger.issue_description }}\nPhoto: {{ webhook.trigger.photo_url }}', maxTokens: 250, temperature: 0.2, credentialId: '' }),
        n('parse', 'mapper', 500, 100, { label: 'Read classification', input: aiJson('ai'), mapping: '{"category": "category", "severity": "severity", "dispatch_message": "dispatch_message", "tenant_notification": "tenant_notification"}' }),
        n('approval', 'human_approval', 750, 100, { label: 'Approve dispatch', message: 'Maintenance issue at {{ webhook.trigger.property_address }}:\n\nCategory: {{ parse.result.category }}\nSeverity: {{ parse.result.severity }}\n\nDispatch to artisan: {{ parse.result.dispatch_message }}\n\nNotify tenant: {{ parse.result.tenant_notification }}', expiresInMinutes: 30 }),
        n('artisan-wa', 'whatsapp_message', 1000, 0, { label: 'WhatsApp artisan', to: '', from: '', body: '{{ parse.result.dispatch_message }}', credentialId: '' }),
        n('tenant-wa', 'whatsapp_message', 1000, 200, { label: 'WhatsApp tenant', to: '{{ webhook.trigger.tenant_phone }}', from: '', body: '{{ parse.result.tenant_notification }}', credentialId: '' }),
        sheetAppend('log', 1250, 100, 'Log dispatch', 'Maintenance!A:G', ['{{ webhook.trigger.tenant_name }}', '{{ webhook.trigger.property_address }}', '{{ parse.result.category }}', '{{ parse.result.severity }}', '{{ parse.result.dispatch_message }}', 'Dispatched']),
      ],
      edges: [
        e('e1', 'webhook', 'ai'),
        e('e2', 'ai', 'parse'),
        e('e3', 'parse', 'approval'),
        e('e4', 'approval', 'artisan-wa'),
        e('e5', 'approval', 'tenant-wa'),
        e('e6', 'artisan-wa', 'log'),
      ],
      variables: [],
    },
  },

  // #108 — Court Hearing & Statutory Filing Deadline Countdown
  {
    id: 'court-filing-deadline-countdown',
    name: 'Court filing → deadline countdown alert',
    description: 'New filing deadline webhook → AI generates a countdown alert with days remaining and recommended actions → you approve → alerts your legal team in Slack and logs the deadline.',
    category: 'Legal',
    premium: true,
    sampleInput: { case_name: 'Acme Corp v. Beta Inc', filing_type: 'Motion to Dismiss', deadline: '2026-12-01', days_remaining: '12', assigned_attorney: 'Jane Doe' },
    definition: {
      nodes: [
        n('webhook', 'webhook_trigger', 0, 100, { label: 'Filing deadline webhook', method: 'POST', path: 'filing-deadline' }),
        n('ai', 'ai_agent', 250, 100, { label: 'Generate countdown alert', provider: 'openai', model: 'gpt-4o-mini', systemPrompt: 'You are a legal deadline tracker. Read the filing deadline and generate a countdown alert with the days remaining and 2 recommended actions. Reply with ONLY JSON: {"alert_message": string, "actions": string, "slack_message": string}.', userMessage: 'Case: {{ webhook.trigger.case_name }}\nFiling: {{ webhook.trigger.filing_type }}\nDeadline: {{ webhook.trigger.deadline }}\nDays remaining: {{ webhook.trigger.days_remaining }}\nAttorney: {{ webhook.trigger.assigned_attorney }}', maxTokens: 250, temperature: 0.2, credentialId: '' }),
        n('parse', 'mapper', 500, 100, { label: 'Read alert', input: aiJson('ai'), mapping: '{"alert_message": "alert_message", "actions": "actions", "slack_message": "slack_message"}' }),
        n('approval', 'human_approval', 750, 100, { label: 'Approve alert', message: 'FILING DEADLINE for {{ webhook.trigger.case_name }}:\n\n{{ parse.result.alert_message }}\nDays remaining: {{ webhook.trigger.days_remaining }}\nAttorney: {{ webhook.trigger.assigned_attorney }}\n\nActions: {{ parse.result.actions }}\n\nAlert legal team?', expiresInMinutes: 120 }),
        n('slack', 'slack_message', 1000, 100, { label: 'Alert legal team in Slack', channel: '#legal', text: '{{ parse.result.slack_message }}', credentialId: '' }),
        sheetAppend('log', 1250, 100, 'Log filing deadline', 'Legal deadlines!A:F', ['{{ webhook.trigger.case_name }}', '{{ webhook.trigger.filing_type }}', '{{ webhook.trigger.deadline }}', '{{ webhook.trigger.days_remaining }}', 'Alerted']),
      ],
      edges: [
        e('e1', 'webhook', 'ai'),
        e('e2', 'ai', 'parse'),
        e('e3', 'parse', 'approval'),
        e('e4', 'approval', 'slack'),
        e('e5', 'approval', 'log'),
      ],
      variables: [],
    },
  },

  // #115 — Course Purchase to LMS Unlock & Private Community Invite
  {
    id: 'course-purchase-lms-unlock',
    name: 'Course purchase → LMS unlock + community',
    description: 'Course purchase webhook → AI generates a personalized welcome message with the LMS link and community invite → you approve → sends the email and logs the enrollment.',
    category: 'Education',
    premium: true,
    sampleInput: { student_name: 'Ana', student_email: 'ana@x.com', course_title: 'Mastering Workflow Automation', course_price: '99', community_link: 'https://discord.com/invite/your-community', lms_link: 'https://learn.yoursite.com/courses/automation' },
    definition: {
      nodes: [
        n('webhook', 'webhook_trigger', 0, 100, { label: 'Course purchase webhook', method: 'POST', path: 'course-purchase' }),
        n('ai', 'ai_agent', 250, 100, { label: 'Generate welcome email', provider: 'openai', model: 'gpt-4o-mini', systemPrompt: 'You are a course onboarding assistant. Read the purchase details and write a warm welcome email that includes the LMS link and community invite. Reply with ONLY JSON: {"subject": string, "body": string}.', userMessage: 'Student: {{ webhook.trigger.student_name }} ({{ webhook.trigger.student_email }})\nCourse: {{ webhook.trigger.course_title }}\nPrice: {{ webhook.trigger.course_price }}\nLMS link: {{ webhook.trigger.lms_link }}\nCommunity: {{ webhook.trigger.community_link }}', maxTokens: 300, temperature: 0.4, credentialId: '' }),
        n('parse', 'mapper', 500, 100, { label: 'Read email', input: aiJson('ai'), mapping: '{"subject": "subject", "body": "body"}' }),
        n('approval', 'human_approval', 750, 100, { label: 'Approve welcome email', message: 'Welcome email for {{ webhook.trigger.student_name }}:\n\nSubject: {{ parse.result.subject }}\n\n{{ parse.result.body }}\n\nSend?', expiresInMinutes: 60 }),
        n('email', 'gmail_send', 1000, 100, { label: 'Send welcome email', to: '{{ webhook.trigger.student_email }}', subject: '{{ parse.result.subject }}', body: '{{ parse.result.body }}', credentialId: '' }),
        sheetAppend('log', 1250, 100, 'Log enrollment', 'Enrollments!A:F', ['{{ webhook.trigger.student_name }}', '{{ webhook.trigger.student_email }}', '{{ webhook.trigger.course_title }}', '{{ webhook.trigger.course_price }}', 'Welcome sent']),
      ],
      edges: [
        e('e1', 'webhook', 'ai'),
        e('e2', 'ai', 'parse'),
        e('e3', 'parse', 'approval'),
        e('e4', 'approval', 'email'),
        e('e5', 'email', 'log'),
      ],
      variables: [],
    },
  },

  // #118 — Course Completion to Personalized PDF Certificate Generator
  {
    id: 'course-completion-certificate',
    name: 'Course completion → certificate email',
    description: 'Course completion webhook → AI generates a personalized congratulations email with the certificate details → you approve → sends the email and logs the completion.',
    category: 'Education',
    premium: true,
    sampleInput: { student_name: 'Ana', student_email: 'ana@x.com', course_title: 'Mastering Workflow Automation', completion_date: '2026-11-19', score: '95', certificate_url: 'https://learn.yoursite.com/cert/abc123' },
    definition: {
      nodes: [
        n('webhook', 'webhook_trigger', 0, 100, { label: 'Course completion webhook', method: 'POST', path: 'course-complete' }),
        n('ai', 'ai_agent', 250, 100, { label: 'Generate certificate email', provider: 'openai', model: 'gpt-4o-mini', systemPrompt: 'You are a course completion assistant. Read the completion data and write a personalized congratulations email that includes the certificate link and score. Reply with ONLY JSON: {"subject": string, "body": string}.', userMessage: 'Student: {{ webhook.trigger.student_name }} ({{ webhook.trigger.student_email }})\nCourse: {{ webhook.trigger.course_title }}\nScore: {{ webhook.trigger.score }}\nCompleted: {{ webhook.trigger.completion_date }}\nCertificate: {{ webhook.trigger.certificate_url }}', maxTokens: 250, temperature: 0.5, credentialId: '' }),
        n('parse', 'mapper', 500, 100, { label: 'Read email', input: aiJson('ai'), mapping: '{"subject": "subject", "body": "body"}' }),
        n('approval', 'human_approval', 750, 100, { label: 'Approve certificate email', message: 'Certificate email for {{ webhook.trigger.student_name }} (score: {{ webhook.trigger.score }}):\n\nSubject: {{ parse.result.subject }}\n\n{{ parse.result.body }}\n\nSend?', expiresInMinutes: 120 }),
        n('email', 'gmail_send', 1000, 100, { label: 'Send certificate email', to: '{{ webhook.trigger.student_email }}', subject: '{{ parse.result.subject }}', body: '{{ parse.result.body }}', credentialId: '' }),
        sheetAppend('log', 1250, 100, 'Log completion', 'Course completions!A:F', ['{{ webhook.trigger.student_name }}', '{{ webhook.trigger.student_email }}', '{{ webhook.trigger.course_title }}', '{{ webhook.trigger.score }}', 'Certificate sent']),
      ],
      edges: [
        e('e1', 'webhook', 'ai'),
        e('e2', 'ai', 'parse'),
        e('e3', 'parse', 'approval'),
        e('e4', 'approval', 'email'),
        e('e5', 'email', 'log'),
      ],
      variables: [],
    },
  },

  // #130 — GitHub Pull Request Summary to Slack Code Reviewer Alert
  {
    id: 'pr-summary-slack-alert',
    name: 'PR summary → Slack code review alert',
    description: 'GitHub PR webhook → AI generates a concise summary of what changed and what to review → you approve → posts the summary in your code-review Slack channel.',
    category: 'IT & DevOps',
    premium: true,
    sampleInput: { repository: 'acme/api', pr_number: '42', pr_title: 'Add payment retry logic', pr_author: 'sarah', changed_files: 'src/payment.ts, src/retry.ts, tests/payment.test.ts', additions: '120', deletions: '15' },
    definition: {
      nodes: [
        n('webhook', 'webhook_trigger', 0, 100, { label: 'GitHub PR webhook', method: 'POST', path: 'pr-opened' }),
        n('ai', 'ai_agent', 250, 100, { label: 'Summarize PR', provider: 'openai', model: 'gpt-4o-mini', systemPrompt: 'You are a code review assistant. Read the PR details and generate a concise summary for a Slack alert: what changed, what to focus on when reviewing, and any risk areas. Reply with ONLY JSON: {"summary": string, "review_focus": string, "slack_message": string}.', userMessage: 'Repo: {{ webhook.trigger.repository }}\nPR: #{{ webhook.trigger.pr_number }} - {{ webhook.trigger.pr_title }}\nAuthor: {{ webhook.trigger.pr_author }}\nChanged files: {{ webhook.trigger.changed_files }}\n+{{ webhook.trigger.additions }} -{{ webhook.trigger.deletions }}', maxTokens: 300, temperature: 0.3, credentialId: '' }),
        n('parse', 'mapper', 500, 100, { label: 'Read summary', input: aiJson('ai'), mapping: '{"summary": "summary", "review_focus": "review_focus", "slack_message": "slack_message"}' }),
        n('approval', 'human_approval', 750, 100, { label: 'Approve Slack alert', message: 'PR summary for #{{ webhook.trigger.pr_number }}:\n\n{{ parse.result.summary }}\n\nReview focus: {{ parse.result.review_focus }}\n\nPost in #code-review?', expiresInMinutes: 60 }),
        n('slack', 'slack_message', 1000, 100, { label: 'Post PR summary in Slack', channel: '#code-review', text: '{{ parse.result.slack_message }}', credentialId: '' }),
      ],
      edges: [
        e('e1', 'webhook', 'ai'),
        e('e2', 'ai', 'parse'),
        e('e3', 'parse', 'approval'),
        e('e4', 'approval', 'slack'),
      ],
      variables: [],
    },
  },

  // #132 — SSL Certificate & Domain Expiry 30-Day Warning
  {
    id: 'ssl-domain-expiry-warning',
    name: 'SSL/domain expiry → 30-day warning',
    description: 'SSL or domain expiry webhook → AI generates a renewal reminder with the exact expiry date and days remaining → you approve → alerts your IT team in Slack and logs the warning.',
    category: 'IT & DevOps',
    premium: true,
    sampleInput: { domain: 'api.yoursite.com', cert_type: 'SSL certificate', expiry_date: '2026-12-19', days_remaining: '30', issuer: 'Let us Encrypt' },
    definition: {
      nodes: [
        n('webhook', 'webhook_trigger', 0, 100, { label: 'Expiry warning webhook', method: 'POST', path: 'cert-expiry' }),
        n('ai', 'ai_agent', 250, 100, { label: 'Generate renewal reminder', provider: 'openai', model: 'gpt-4o-mini', systemPrompt: 'You are an IT infrastructure assistant. Read the expiry warning and generate a renewal reminder with the exact date, days remaining, and a 1-sentence action item. Reply with ONLY JSON: {"reminder": string, "action_item": string, "slack_message": string}.', userMessage: 'Domain: {{ webhook.trigger.domain }}\nType: {{ webhook.trigger.cert_type }}\nExpiry: {{ webhook.trigger.expiry_date }}\nDays remaining: {{ webhook.trigger.days_remaining }}\nIssuer: {{ webhook.trigger.issuer }}', maxTokens: 200, temperature: 0.2, credentialId: '' }),
        n('parse', 'mapper', 500, 100, { label: 'Read reminder', input: aiJson('ai'), mapping: '{"reminder": "reminder", "action_item": "action_item", "slack_message": "slack_message"}' }),
        n('approval', 'human_approval', 750, 100, { label: 'Approve alert', message: 'Expiry warning for {{ webhook.trigger.domain }}:\n\n{{ parse.result.reminder }}\nAction: {{ parse.result.action_item }}\n\nAlert IT team?', expiresInMinutes: 120 }),
        n('slack', 'slack_message', 1000, 100, { label: 'Alert IT team in Slack', channel: '#it-ops', text: '{{ parse.result.slack_message }}', credentialId: '' }),
        sheetAppend('log', 1250, 100, 'Log expiry warning', 'Cert expiry!A:E', ['{{ webhook.trigger.domain }}', '{{ webhook.trigger.cert_type }}', '{{ webhook.trigger.expiry_date }}', '{{ webhook.trigger.days_remaining }}', 'Alerted']),
      ],
      edges: [
        e('e1', 'webhook', 'ai'),
        e('e2', 'ai', 'parse'),
        e('e3', 'parse', 'approval'),
        e('e4', 'approval', 'slack'),
        e('e5', 'approval', 'log'),
      ],
      variables: [],
    },
  },

  // ── Enterprise tier: High-security, IoT/SLA, DevOps incident (#50, #51,
  //    #55, #67, #71, #82, #99-#106, #131-#136) ──────────────────────────

  // #50 — High-Value Bank Transfer Fraud & 2FA Approval Alert
  {
    id: 'high-value-transfer-fraud-alert',
    name: 'High-value transfer → fraud + 2FA alert',
    description: 'High-value bank transfer webhook → AI assesses fraud risk based on amount, recipient, and transfer history → you approve → alerts your finance team in Slack and sends a 2FA confirmation email to the account holder.',
    category: 'Enterprise',
    premium: true,
    sampleInput: { transfer_id: 'TXF-001', amount: '50000', currency: 'USD', from_account: 'Acme Corp Main', to_account: 'Unknown Beneficiary XYZ', to_bank: 'Offshore Bank Ltd', customer_email: 'cfo@acme.com', customer_phone: '+15551234567' },
    definition: {
      nodes: [
        n('webhook', 'webhook_trigger', 0, 100, { label: 'High-value transfer webhook', method: 'POST', path: 'high-value-transfer' }),
        n('ai', 'ai_agent', 250, 100, { label: 'Assess fraud risk', provider: 'openai', model: 'gpt-4o-mini', systemPrompt: 'You are a fraud detection assistant. Read the transfer details and assess the fraud risk. High risk indicators: large amount, unknown beneficiary, offshore bank, unusual timing. Reply with ONLY JSON: {"risk_level": "high"|"medium"|"low", "risk_factors": string, "recommended_action": string, "requires_2fa": boolean}.', userMessage: 'Transfer ID: {{ webhook.trigger.transfer_id }}\nAmount: {{ webhook.trigger.amount }} {{ webhook.trigger.currency }}\nFrom: {{ webhook.trigger.from_account }}\nTo: {{ webhook.trigger.to_account }}\nBank: {{ webhook.trigger.to_bank }}\nCustomer: {{ webhook.trigger.customer_email }}', maxTokens: 300, temperature: 0.1, credentialId: '' }),
        n('parse', 'mapper', 500, 100, { label: 'Read risk assessment', input: aiJson('ai'), mapping: '{"risk_level": "risk_level", "risk_factors": "risk_factors", "recommended_action": "recommended_action", "requires_2fa": "requires_2fa"}' }),
        n('cond', 'condition', 750, 100, { label: 'Requires 2FA?', condition: "String($[\"parse\"].result.requires_2fa) === 'true'" }),
        n('approval', 'human_approval', 1000, 0, { label: 'Approve fraud alert', message: 'HIGH-VALUE TRANSFER FRAUD CHECK:\n\nTransfer: {{ webhook.trigger.amount }} {{ webhook.trigger.currency }} to {{ webhook.trigger.to_account }}\nRisk: {{ parse.result.risk_level }}\nFactors: {{ parse.result.risk_factors }}\nAction: {{ parse.result.recommended_action }}\n\nAlert finance team and send 2FA email?', expiresInMinutes: 15 }),
        n('slack', 'slack_message', 1250, 0, { label: 'Alert finance team', channel: '#finance-alerts', text: 'FRAUD CHECK: {{ webhook.trigger.amount }} {{ webhook.trigger.currency }} to {{ webhook.trigger.to_account }} ({{ webhook.trigger.to_bank }}). Risk: {{ parse.result.risk_level }}. {{ parse.result.recommended_action }}', credentialId: '' }),
        n('email', 'gmail_send', 1250, 200, { label: 'Send 2FA confirmation email', to: '{{ webhook.trigger.customer_email }}', subject: 'ACTION REQUIRED: Confirm high-value transfer of {{ webhook.trigger.amount }} {{ webhook.trigger.currency }}', body: 'A high-value transfer of {{ webhook.trigger.amount }} {{ webhook.trigger.currency }} to {{ webhook.trigger.to_account }} ({{ webhook.trigger.to_bank }}) has been initiated.\n\nRisk assessment: {{ parse.result.risk_level }}\nFactors: {{ parse.result.risk_factors }}\n\nIf you authorized this transfer, please confirm by replying to this email. If you did NOT authorize this transfer, contact your bank immediately.', credentialId: '' }),
        sheetAppend('log', 1500, 100, 'Log fraud check', 'Fraud checks!A:H', ['{{ webhook.trigger.transfer_id }}', '{{ webhook.trigger.amount }}', '{{ webhook.trigger.currency }}', '{{ webhook.trigger.to_account }}', '{{ parse.result.risk_level }}', '{{ parse.result.risk_factors }}', '{{ parse.result.recommended_action }}', 'Alerted']),
      ],
      edges: [
        e('e1', 'webhook', 'ai'),
        e('e2', 'ai', 'parse'),
        e('e3', 'parse', 'cond'),
        e('e4', 'cond', 'approval', 'true'),
        e('e5', 'approval', 'slack'),
        e('e6', 'approval', 'email'),
        e('e7', 'approval', 'log'),
      ],
      variables: [],
    },
  },

  // #67 — Bug Report to Jira/Linear Ticket Creator with Duplicate Check
  {
    id: 'bug-report-jira-creator',
    name: 'Bug report → Jira ticket (with duplicate check)',
    description: 'Bug report webhook → AI checks for duplicates against your existing issues sheet → if unique, generates a Jira-formatted bug ticket → you approve → logs the ticket draft in your sheet and alerts the dev team in Slack.',
    category: 'Enterprise',
    premium: true,
    sampleInput: { bug_title: 'Payment fails on Safari with Stripe', bug_description: 'When using Safari 17 and clicking pay, the Stripe checkout modal does not open. Console shows a CSP error.', reporter: 'ana@x.com', severity: 'high', component: 'Payments' },
    definition: {
      nodes: [
        n('webhook', 'webhook_trigger', 0, 100, { label: 'Bug report webhook', method: 'POST', path: 'bug-report' }),
        sheetRead('existing', 250, 0, 'Read existing bug issues', 'Bugs!A1:D500', 500),
        n('ai', 'ai_agent', 500, 100, { label: 'Check duplicate + format ticket', provider: 'openai', model: 'gpt-4o-mini', systemPrompt: 'You are a bug triage assistant. Read the bug report and the list of existing issues. If the bug is a duplicate of an existing issue, set is_duplicate to true and reference the existing issue. Otherwise, format a proper bug ticket with: summary, steps to reproduce, expected behavior, actual behavior, suggested priority. Reply with ONLY JSON: {"is_duplicate": boolean, "duplicate_of": string, "summary": string, "steps_to_reproduce": string, "expected": string, "actual": string, "priority": string}.', userMessage: 'Bug report:\nTitle: {{ webhook.trigger.bug_title }}\nDescription: {{ webhook.trigger.bug_description }}\nReporter: {{ webhook.trigger.reporter }}\nSeverity: {{ webhook.trigger.severity }}\nComponent: {{ webhook.trigger.component }}\n\nExisting issues:\n{{ existing.records }}', maxTokens: 500, temperature: 0.2, credentialId: '' }),
        n('parse', 'mapper', 750, 100, { label: 'Read ticket data', input: aiJson('ai'), mapping: '{"is_duplicate": "is_duplicate", "duplicate_of": "duplicate_of", "summary": "summary", "steps_to_reproduce": "steps_to_reproduce", "expected": "expected", "actual": "actual", "priority": "priority"}' }),
        n('cond', 'condition', 1000, 100, { label: 'Is duplicate?', condition: "String($[\"parse\"].result.is_duplicate) === 'true'" }),
        n('approval-new', 'human_approval', 1250, 0, { label: 'Approve new ticket', message: 'New bug ticket:\n\nSummary: {{ parse.result.summary }}\nPriority: {{ parse.result.priority }}\nComponent: {{ webhook.trigger.component }}\n\nSteps to reproduce:\n{{ parse.result.steps_to_reproduce }}\n\nExpected: {{ parse.result.expected }}\nActual: {{ parse.result.actual }}\n\nLog ticket and alert team?', expiresInMinutes: 120 }),
        n('slack', 'slack_message', 1500, 0, { label: 'Alert dev team in Slack', channel: '#engineering', text: 'New bug: {{ parse.result.summary }} ({{ parse.result.priority }}) in {{ webhook.trigger.component }}. Reported by {{ webhook.trigger.reporter }}.', credentialId: '' }),
        n('jira', 'integration_action', 1750, -100, { label: 'Create Jira issue', integration: 'jira', operation: 'create_issue', credentialId: '', input: { project_key: '{{ webhook.trigger.component }}', summary: '{{ parse.result.summary }}', issue_type: 'Bug', description: '{{ parse.result.steps_to_reproduce }}' } }),
        sheetAppend('log-new', 2000, 0, 'Log new bug ticket', 'Bug tickets!A:H', ['{{ parse.result.summary }}', '{{ webhook.trigger.severity }}', '{{ webhook.trigger.component }}', '{{ webhook.trigger.reporter }}', '{{ parse.result.priority }}', 'New ticket', '{{ jira.key }}']),
        n('set-dup', 'set_variable', 1250, 200, { label: 'Mark as duplicate', variableName: 'duplicate_status', value: 'Duplicate of {{ parse.result.duplicate_of }}' }),
        n('approval-dup', 'human_approval', 1500, 200, { label: 'Approve logging duplicate', message: 'DUPLICATE bug: {{ webhook.trigger.bug_title }}\n\nMatches existing issue: {{ parse.result.duplicate_of }}\n\nLog as duplicate?', expiresInMinutes: 1440 }),
        sheetAppend('log-dup', 1750, 200, 'Log duplicate bug', 'Bug tickets!A:G', ['{{ webhook.trigger.bug_title }}', '{{ webhook.trigger.severity }}', '{{ webhook.trigger.component }}', '{{ webhook.trigger.reporter }}', 'duplicate', 'Duplicate of {{ parse.result.duplicate_of }}']),
      ],
      edges: [
        e('e1', 'webhook', 'existing'),
        e('e2', 'existing', 'ai'),
        e('e3', 'ai', 'parse'),
        e('e4', 'parse', 'cond'),
        e('e5', 'cond', 'approval-new', 'false'),
        e('e6', 'approval-new', 'slack'),
        e('e7', 'approval-new', 'jira'),
        e('e11', 'jira', 'log-new'),
        e('e8', 'cond', 'set-dup', 'true'),
        e('e9', 'set-dup', 'approval-dup'),
        e('e10', 'approval-dup', 'log-dup'),
      ],
      variables: [],
    },
  },

  // #99 — Signed Waybill Photo OCR to Customer Delivery Portal
  {
    id: 'signed-waybill-ocr-delivery',
    name: 'Signed waybill → OCR delivery confirmation',
    description: 'Dispatch rider uploads a signed waybill photo URL → AI reads the tracking ID, receiver name, and signature presence → you approve → logs the delivery confirmation and notifies the sender via email.',
    category: 'Enterprise',
    premium: true,
    sampleInput: { photo_url: 'https://example.com/waybill-123.jpg', rider_name: 'Sam', sender_email: 'sender@x.com', tracking_id_hint: 'TRK-789' },
    definition: {
      nodes: [
        n('webhook', 'webhook_trigger', 0, 100, { label: 'Waybill photo webhook', method: 'POST', path: 'waybill' }),
        n('ai', 'ai_agent', 250, 100, { label: 'OCR waybill details', provider: 'openai', model: 'gpt-4o-mini', systemPrompt: 'You are a delivery document reader. Read the signed waybill photo and extract: tracking_id, receiver_name, signature_present (true/false), delivery_date. If you cannot read the image, say so. Reply with ONLY JSON: {"tracking_id": string, "receiver_name": string, "signature_present": boolean, "delivery_date": string, "notes": string}.', userMessage: 'Waybill photo: {{ webhook.trigger.photo_url }}\nRider: {{ webhook.trigger.rider_name }}\nTracking ID hint: {{ webhook.trigger.tracking_id_hint }}', maxTokens: 250, temperature: 0.1, credentialId: '' }),
        n('parse', 'mapper', 500, 100, { label: 'Read waybill data', input: aiJson('ai'), mapping: '{"tracking_id": "tracking_id", "receiver_name": "receiver_name", "signature_present": "signature_present", "delivery_date": "delivery_date", "notes": "notes"}' }),
        n('approval', 'human_approval', 750, 100, { label: 'Approve delivery confirmation', message: 'Delivery confirmation:\n\nTracking: {{ parse.result.tracking_id }}\nReceiver: {{ parse.result.receiver_name }}\nSignature: {{ parse.result.signature_present }}\nDate: {{ parse.result.delivery_date }}\nNotes: {{ parse.result.notes }}\n\nLog delivery and notify sender?', expiresInMinutes: 60 }),
        n('email', 'gmail_send', 1000, 0, { label: 'Notify sender', to: '{{ webhook.trigger.sender_email }}', subject: 'Delivery confirmed: {{ parse.result.tracking_id }}', body: 'Your package has been delivered.\n\nTracking: {{ parse.result.tracking_id }}\nReceiver: {{ parse.result.receiver_name }}\nSigned: {{ parse.result.signature_present }}\nDelivered on: {{ parse.result.delivery_date }}\n\nThank you for shipping with us!', credentialId: '' }),
        sheetAppend('log', 1250, 100, 'Log delivery confirmation', 'Deliveries!A:G', ['{{ parse.result.tracking_id }}', '{{ parse.result.receiver_name }}', '{{ parse.result.signature_present }}', '{{ parse.result.delivery_date }}', '{{ webhook.trigger.rider_name }}', 'Delivered']),
      ],
      edges: [
        e('e1', 'webhook', 'ai'),
        e('e2', 'ai', 'parse'),
        e('e3', 'parse', 'approval'),
        e('e4', 'approval', 'email'),
        e('e5', 'approval', 'log'),
      ],
      variables: [],
    },
  },

  // #131 — Website/Server Downtime Incident Channel & On-Call Pager
  {
    id: 'downtime-incident-pager',
    name: 'Downtime → incident channel + on-call pager',
    description: 'Server downtime webhook → AI classifies the incident severity and generates an incident summary → you approve → posts an incident alert in your #incidents Slack channel with the on-call responder tagged.',
    category: 'Enterprise',
    premium: true,
    sampleInput: { service: 'api.yoursite.com', status: 'down', error: '503 Service Unavailable', duration: '5 minutes', region: 'us-east-1', on_call: '@sarah' },
    definition: {
      nodes: [
        n('webhook', 'webhook_trigger', 0, 100, { label: 'Downtime alert webhook', method: 'POST', path: 'downtime' }),
        n('ai', 'ai_agent', 250, 100, { label: 'Classify incident', provider: 'openai', model: 'gpt-4o-mini', systemPrompt: 'You are an incident response assistant. Read the downtime alert and classify: severity (sev1, sev2, sev3), generate a concise incident summary, and recommend immediate first steps. Reply with ONLY JSON: {"severity": string, "summary": string, "first_steps": string, "slack_message": string}.', userMessage: 'Service: {{ webhook.trigger.service }}\nStatus: {{ webhook.trigger.status }}\nError: {{ webhook.trigger.error }}\nDuration: {{ webhook.trigger.duration }}\nRegion: {{ webhook.trigger.region }}\nOn-call: {{ webhook.trigger.on_call }}', maxTokens: 300, temperature: 0.2, credentialId: '' }),
        n('parse', 'mapper', 500, 100, { label: 'Read incident data', input: aiJson('ai'), mapping: '{"severity": "severity", "summary": "summary", "first_steps": "first_steps", "slack_message": "slack_message"}' }),
        n('approval', 'human_approval', 750, 100, { label: 'Approve incident alert', message: 'INCIDENT: {{ webhook.trigger.service }} is {{ webhook.trigger.status }}\n\nSeverity: {{ parse.result.severity }}\nSummary: {{ parse.result.summary }}\nFirst steps: {{ parse.result.first_steps }}\nOn-call: {{ webhook.trigger.on_call }}\n\nPage on-call responder?', expiresInMinutes: 5 }),
        n('slack', 'slack_message', 1000, 100, { label: 'Post incident alert in Slack', channel: '#incidents', text: '{{ webhook.trigger.on_call }} {{ parse.result.slack_message }}', credentialId: '' }),
        sheetAppend('log', 1250, 100, 'Log incident', 'Incidents!A:G', ['{{ webhook.trigger.service }}', '{{ parse.result.severity }}', '{{ webhook.trigger.error }}', '{{ webhook.trigger.duration }}', '{{ webhook.trigger.on_call }}', 'Paged']),
      ],
      edges: [
        e('e1', 'webhook', 'ai'),
        e('e2', 'ai', 'parse'),
        e('e3', 'parse', 'approval'),
        e('e4', 'approval', 'slack'),
        e('e5', 'approval', 'log'),
      ],
      variables: [],
    },
  },

  // #134 — New SaaS Trial User 24-Hour Activation Tracker
  {
    id: 'saas-trial-activation-tracker',
    name: 'SaaS trial → 24h activation tracker',
    description: 'New trial signup webhook → AI generates a personalized onboarding email with the top 3 features to try → you approve → sends the email and logs the trial. Run again at 24h to check if they activated.',
    category: 'Enterprise',
    premium: true,
    sampleInput: { user_name: 'Ana', user_email: 'ana@x.com', company: 'Acme Corp', plan: 'Pro Trial', signup_source: 'Website', features: 'Workflow builder, AI automation, Slack integration' },
    definition: {
      nodes: [
        n('webhook', 'webhook_trigger', 0, 100, { label: 'Trial signup webhook', method: 'POST', path: 'trial-signup' }),
        n('ai', 'ai_agent', 250, 100, { label: 'Generate onboarding email', provider: 'openai', model: 'gpt-4o-mini', systemPrompt: 'You are a SaaS onboarding assistant. Read the trial signup data and write a short, actionable onboarding email that recommends the top 3 features to try in the first 24 hours. Reply with ONLY JSON: {"subject": string, "body": string, "top_features": string}.', userMessage: 'User: {{ webhook.trigger.user_name }} ({{ webhook.trigger.user_email }})\nCompany: {{ webhook.trigger.company }}\nPlan: {{ webhook.trigger.plan }}\nSource: {{ webhook.trigger.signup_source }}\nAvailable features: {{ webhook.trigger.features }}', maxTokens: 300, temperature: 0.4, credentialId: '' }),
        n('parse', 'mapper', 500, 100, { label: 'Read onboarding email', input: aiJson('ai'), mapping: '{"subject": "subject", "body": "body", "top_features": "top_features"}' }),
        n('approval', 'human_approval', 750, 100, { label: 'Approve onboarding email', message: 'Trial onboarding for {{ webhook.trigger.user_name }} ({{ webhook.trigger.company }}):\n\nSubject: {{ parse.result.subject }}\n\n{{ parse.result.body }}\n\nTop features: {{ parse.result.top_features }}\n\nSend?', expiresInMinutes: 60 }),
        n('email', 'gmail_send', 1000, 100, { label: 'Send onboarding email', to: '{{ webhook.trigger.user_email }}', subject: '{{ parse.result.subject }}', body: '{{ parse.result.body }}', credentialId: '' }),
        sheetAppend('log', 1250, 100, 'Log trial signup', 'Trials!A:G', ['{{ webhook.trigger.user_name }}', '{{ webhook.trigger.user_email }}', '{{ webhook.trigger.company }}', '{{ webhook.trigger.plan }}', '{{ parse.result.top_features }}', 'Onboarded']),
      ],
      edges: [
        e('e1', 'webhook', 'ai'),
        e('e2', 'ai', 'parse'),
        e('e3', 'parse', 'approval'),
        e('e4', 'approval', 'email'),
        e('e5', 'email', 'log'),
      ],
      variables: [],
    },
  },

  // #135 — Automated Database & Workflow JSON Nightly Backup
  {
    id: 'nightly-backup-confirmation',
    name: 'Nightly backup → confirmation alert',
    description: 'Backup completion webhook → AI verifies the backup status and generates a summary → you approve → posts the backup status in your IT Slack channel and logs it.',
    category: 'Enterprise',
    premium: true,
    sampleInput: { backup_type: 'Database + Workflow JSON', status: 'success', size: '2.4 GB', duration: '12 minutes', destination: 's3://backups/2026-11-19/', timestamp: '2026-11-19T02:00:00Z' },
    definition: {
      nodes: [
        n('webhook', 'webhook_trigger', 0, 100, { label: 'Backup completion webhook', method: 'POST', path: 'backup-done' }),
        n('ai', 'ai_agent', 250, 100, { label: 'Verify backup status', provider: 'openai', model: 'gpt-4o-mini', systemPrompt: 'You are a backup verification assistant. Read the backup completion data and generate a concise status summary. If the backup failed or is incomplete, flag it as a warning. Reply with ONLY JSON: {"status_summary": string, "is_healthy": boolean, "slack_message": string}.', userMessage: 'Backup type: {{ webhook.trigger.backup_type }}\nStatus: {{ webhook.trigger.status }}\nSize: {{ webhook.trigger.size }}\nDuration: {{ webhook.trigger.duration }}\nDestination: {{ webhook.trigger.destination }}\nTimestamp: {{ webhook.trigger.timestamp }}', maxTokens: 200, temperature: 0.1, credentialId: '' }),
        n('parse', 'mapper', 500, 100, { label: 'Read backup status', input: aiJson('ai'), mapping: '{"status_summary": "status_summary", "is_healthy": "is_healthy", "slack_message": "slack_message"}' }),
        n('approval', 'human_approval', 750, 100, { label: 'Approve backup report', message: 'Backup report:\n\n{{ parse.result.status_summary }}\nHealthy: {{ parse.result.is_healthy }}\n\nPost in IT Slack?', expiresInMinutes: 60 }),
        n('slack', 'slack_message', 1000, 100, { label: 'Post backup status in Slack', channel: '#it-ops', text: '{{ parse.result.slack_message }}', credentialId: '' }),
        sheetAppend('log', 1250, 100, 'Log backup', 'Backups!A:F', ['{{ webhook.trigger.backup_type }}', '{{ webhook.trigger.status }}', '{{ webhook.trigger.size }}', '{{ webhook.trigger.destination }}', 'Reported']),
      ],
      edges: [
        e('e1', 'webhook', 'ai'),
        e('e2', 'ai', 'parse'),
        e('e3', 'parse', 'approval'),
        e('e4', 'approval', 'slack'),
        e('e5', 'approval', 'log'),
      ],
      variables: [],
    },
  },

  // #136 — Security Audit Log Anomaly & Failed Login Spike Alert
  {
    id: 'security-anomaly-login-spike-alert',
    name: 'Security anomaly → login spike alert',
    description: 'Security audit webhook (failed login spike or anomaly) → AI assesses the threat level and recommends a response → you approve → alerts your security team in Slack and logs the incident.',
    category: 'Enterprise',
    premium: true,
    sampleInput: { anomaly_type: 'Failed login spike', count: '145', normal_baseline: '5', time_window: '15 minutes', source_ips: '192.168.1.50, 10.0.0.15, 172.16.0.8', affected_accounts: 'admin@acme.com, dev@acme.com' },
    definition: {
      nodes: [
        n('webhook', 'webhook_trigger', 0, 100, { label: 'Security anomaly webhook', method: 'POST', path: 'security-anomaly' }),
        n('ai', 'ai_agent', 250, 100, { label: 'Assess threat level', provider: 'openai', model: 'gpt-4o-mini', systemPrompt: 'You are a security incident responder. Read the anomaly data and assess: threat_level (critical, high, medium, low), likely_cause (brute_force, credential_stuffing, misconfigured_app, other), and a 1-sentence recommended response. Reply with ONLY JSON: {"threat_level": string, "likely_cause": string, "recommended_response": string, "slack_message": string}.', userMessage: 'Anomaly: {{ webhook.trigger.anomaly_type }}\nCount: {{ webhook.trigger.count }} (normal: {{ webhook.trigger.normal_baseline }})\nTime window: {{ webhook.trigger.time_window }}\nSource IPs: {{ webhook.trigger.source_ips }}\nAffected accounts: {{ webhook.trigger.affected_accounts }}', maxTokens: 300, temperature: 0.1, credentialId: '' }),
        n('parse', 'mapper', 500, 100, { label: 'Read threat assessment', input: aiJson('ai'), mapping: '{"threat_level": "threat_level", "likely_cause": "likely_cause", "recommended_response": "recommended_response", "slack_message": "slack_message"}' }),
        n('approval', 'human_approval', 750, 100, { label: 'Approve security alert', message: 'SECURITY ANOMALY: {{ webhook.trigger.anomaly_type }}\n\nThreat level: {{ parse.result.threat_level }}\nLikely cause: {{ parse.result.likely_cause }}\nCount: {{ webhook.trigger.count }} (baseline: {{ webhook.trigger.normal_baseline }})\nSource IPs: {{ webhook.trigger.source_ips }}\nAffected: {{ webhook.trigger.affected_accounts }}\n\nRecommended: {{ parse.result.recommended_response }}\n\nAlert security team?', expiresInMinutes: 5 }),
        n('slack', 'slack_message', 1000, 100, { label: 'Alert security team', channel: '#security', text: '{{ parse.result.slack_message }}', credentialId: '' }),
        sheetAppend('log', 1250, 100, 'Log security incident', 'Security incidents!A:G', ['{{ webhook.trigger.anomaly_type }}', '{{ parse.result.threat_level }}', '{{ parse.result.likely_cause }}', '{{ webhook.trigger.count }}', '{{ webhook.trigger.source_ips }}', 'Alerted']),
      ],
      edges: [
        e('e1', 'webhook', 'ai'),
        e('e2', 'ai', 'parse'),
        e('e3', 'parse', 'approval'),
        e('e4', 'approval', 'slack'),
        e('e5', 'approval', 'log'),
      ],
      variables: [],
    },
  },

  // ── Gap-fill batch 1: remaining 150-list templates ────────────────────

  // #13 — Daily Sales Pipeline Summary to Executive Email
  {
    id: 'daily-pipeline-summary-executive',
    name: 'Daily pipeline → executive email',
    description: 'Manual trigger with the days pipeline activity → AI generates an executive summary with total deals, value, stage breakdown, and at-risk deals → you approve → emails the summary to your executives.',
    category: 'Sales',
    premium: true,
    sampleInput: { pipeline_data: '10 deals in progress, 3 new, 2 closed-won, 1 lost. Total value: $45,000. At risk: Acme Corp (stalled 14 days), Beta Inc (no response 7 days).', exec_email: 'cfo@acme.com' },
    definition: {
      nodes: [
        n('manual', 'manual_trigger', 0, 100, { label: 'Paste pipeline data' }),
        n('ai', 'ai_agent', 250, 100, { label: 'Generate executive summary', provider: 'openai', model: 'gpt-4o-mini', systemPrompt: 'You are a sales analytics assistant. Read the pipeline data and generate a concise executive summary with: total deals, total value, stage breakdown, at-risk deals, and 1 recommended action. Reply with ONLY JSON: {"summary": string, "total_value": string, "at_risk": string, "recommendation": string}.', userMessage: 'Pipeline data:\n{{ manual.trigger.pipeline_data }}', maxTokens: 300, temperature: 0.2, credentialId: '' }),
        n('parse', 'mapper', 500, 100, { label: 'Read summary', input: aiJson('ai'), mapping: '{"summary": "summary", "total_value": "total_value", "at_risk": "at_risk", "recommendation": "recommendation"}' }),
        n('approval', 'human_approval', 750, 100, { label: 'Approve executive summary', message: 'Daily pipeline summary:\n\n{{ parse.result.summary }}\n\nTotal value: {{ parse.result.total_value }}\nAt risk: {{ parse.result.at_risk }}\nRecommendation: {{ parse.result.recommendation }}\n\nEmail to executives?', expiresInMinutes: 120 }),
        n('email', 'gmail_send', 1000, 100, { label: 'Send executive summary', to: '{{ manual.trigger.exec_email }}', subject: 'Daily pipeline summary: {{ parse.result.total_value }} in progress', body: 'Daily sales pipeline summary:\n\n{{ parse.result.summary }}\n\nTotal value: {{ parse.result.total_value }}\nAt risk: {{ parse.result.at_risk }}\n\nRecommendation: {{ parse.result.recommendation }}', credentialId: '' }),
      ],
      edges: [
        e('e1', 'manual', 'ai'),
        e('e2', 'ai', 'parse'),
        e('e3', 'parse', 'approval'),
        e('e4', 'approval', 'email'),
      ],
      variables: [],
    },
  },

  // #35 — Back-in-Stock Waitlist SMS/WhatsApp Blast
  {
    id: 'back-in-stock-whatsapp-blast',
    name: 'Back-in-stock → WhatsApp blast',
    description: 'Restock webhook (product back in stock) → reads your waitlist sheet → AI generates a restock alert message → you approve → sends WhatsApp to each waitlisted customer.',
    category: 'E-commerce',
    premium: true,
    sampleInput: { product_name: 'Blue Hoodie', sku: 'BH-001', stock_count: '50', restock_date: '2026-11-19' },
    definition: {
      nodes: [
        n('webhook', 'webhook_trigger', 0, 100, { label: 'Restock webhook', method: 'POST', path: 'restock' }),
        sheetRead('waitlist', 250, 100, 'Read waitlist sheet', 'Waitlist!A1:C500', 500),
        n('ai', 'ai_agent', 500, 100, { label: 'Generate restock message', provider: 'openai', model: 'gpt-4o-mini', systemPrompt: 'You are a restock notification assistant. Read the product and waitlist data and generate a short, exciting WhatsApp message announcing the product is back in stock. Reply with ONLY JSON: {"message": string, "recipient_count": string}.', userMessage: 'Product: {{ webhook.trigger.product_name }} ({{ webhook.trigger.sku }})\nStock: {{ webhook.trigger.stock_count }}\nRestocked: {{ webhook.trigger.restock_date }}\n\nWaitlist:\n{{ waitlist.records }}', maxTokens: 200, temperature: 0.4, credentialId: '' }),
        n('parse', 'mapper', 750, 100, { label: 'Read message', input: aiJson('ai'), mapping: '{"message": "message", "recipient_count": "recipient_count"}' }),
        n('approval', 'human_approval', 1000, 100, { label: 'Approve restock blast', message: 'Back-in-stock alert for {{ webhook.trigger.product_name }}:\n\nMessage: {{ parse.result.message }}\nRecipients: {{ parse.result.recipient_count }}\n\nSend WhatsApp blast?', expiresInMinutes: 120 }),
        n('whatsapp', 'whatsapp_message', 1250, 100, { label: 'Send WhatsApp restock alert', to: '', from: '', body: '{{ parse.result.message }}', credentialId: '' }),
        sheetAppend('log', 1500, 100, 'Log restock blast', 'Restock alerts!A:D', ['{{ webhook.trigger.product_name }}', '{{ webhook.trigger.sku }}', '{{ parse.result.recipient_count }}', 'Blast sent']),
      ],
      edges: [
        e('e1', 'webhook', 'waitlist'),
        e('e2', 'waitlist', 'ai'),
        e('e3', 'ai', 'parse'),
        e('e4', 'parse', 'approval'),
        e('e5', 'approval', 'whatsapp'),
        e('e6', 'approval', 'log'),
      ],
      variables: [],
    },
  },

  // #45 — Birthday & Anniversary Automated Voucher Sender
  {
    id: 'birthday-anniversary-voucher',
    name: 'Birthday/anniversary → voucher email',
    description: 'Birthday webhook (customer birthday or signup anniversary) → AI generates a personalized birthday email with a discount code → you approve → sends the email and logs the voucher.',
    category: 'E-commerce',
    premium: true,
    sampleInput: { customer_name: 'Ana', customer_email: 'ana@x.com', occasion: 'Birthday', discount_code: 'BDAY20', discount_value: '20% off', years_as_customer: '3' },
    definition: {
      nodes: [
        n('webhook', 'webhook_trigger', 0, 100, { label: 'Birthday/anniversary webhook', method: 'POST', path: 'birthday' }),
        n('ai', 'ai_agent', 250, 100, { label: 'Generate birthday email', provider: 'openai', model: 'gpt-4o-mini', systemPrompt: 'You are a customer delight assistant. Read the occasion and customer data and write a warm, personalized birthday or anniversary email that includes the discount code. Reply with ONLY JSON: {"subject": string, "body": string}.', userMessage: 'Customer: {{ webhook.trigger.customer_name }} ({{ webhook.trigger.customer_email }})\nOccasion: {{ webhook.trigger.occasion }}\nYears as customer: {{ webhook.trigger.years_as_customer }}\nDiscount: {{ webhook.trigger.discount_code }} ({{ webhook.trigger.discount_value }})', maxTokens: 250, temperature: 0.5, credentialId: '' }),
        n('parse', 'mapper', 500, 100, { label: 'Read email', input: aiJson('ai'), mapping: '{"subject": "subject", "body": "body"}' }),
        n('approval', 'human_approval', 750, 100, { label: 'Approve voucher email', message: 'Birthday voucher for {{ webhook.trigger.customer_name }}:\n\nSubject: {{ parse.result.subject }}\n\n{{ parse.result.body }}\n\nSend?', expiresInMinutes: 240 }),
        n('email', 'gmail_send', 1000, 100, { label: 'Send birthday email', to: '{{ webhook.trigger.customer_email }}', subject: '{{ parse.result.subject }}', body: '{{ parse.result.body }}', credentialId: '' }),
        sheetAppend('log', 1250, 100, 'Log voucher sent', 'Vouchers!A:F', ['{{ webhook.trigger.customer_name }}', '{{ webhook.trigger.customer_email }}', '{{ webhook.trigger.occasion }}', '{{ webhook.trigger.discount_code }}', 'Sent']),
      ],
      edges: [
        e('e1', 'webhook', 'ai'),
        e('e2', 'ai', 'parse'),
        e('e3', 'parse', 'approval'),
        e('e4', 'approval', 'email'),
        e('e5', 'email', 'log'),
      ],
      variables: [],
    },
  },

  // #48 — Overdue Invoice Chaser (3, 7, and 14-Day Escalation)
  {
    id: 'overdue-invoice-chaser',
    name: 'Overdue invoice → escalation chaser',
    description: 'Overdue invoice webhook → AI generates an escalation-level reminder based on days overdue → you approve → sends the email and logs the chase. 3 days = gentle, 7 days = firm, 14 days = final notice.',
    category: 'Finance',
    premium: true,
    sampleInput: { client_name: 'Acme Corp', client_email: 'billing@acme.com', invoice_id: 'INV-2026-042', amount: '5000', currency: 'USD', days_overdue: '7' },
    definition: {
      nodes: [
        n('webhook', 'webhook_trigger', 0, 100, { label: 'Overdue invoice webhook', method: 'POST', path: 'overdue-invoice' }),
        n('ai', 'ai_agent', 250, 100, { label: 'Generate escalation email', provider: 'openai', model: 'gpt-4o-mini', systemPrompt: 'You are an accounts receivable assistant. Read the overdue invoice data and generate an escalation-level reminder email. 3 days = gentle reminder, 7 days = firm reminder, 14 days = final notice. Reply with ONLY JSON: {"escalation_level": string, "subject": string, "body": string}.', userMessage: 'Client: {{ webhook.trigger.client_name }} ({{ webhook.trigger.client_email }})\nInvoice: {{ webhook.trigger.invoice_id }}\nAmount: {{ webhook.trigger.amount }} {{ webhook.trigger.currency }}\nDays overdue: {{ webhook.trigger.days_overdue }}', maxTokens: 300, temperature: 0.3, credentialId: '' }),
        n('parse', 'mapper', 500, 100, { label: 'Read email', input: aiJson('ai'), mapping: '{"escalation_level": "escalation_level", "subject": "subject", "body": "body"}' }),
        n('approval', 'human_approval', 750, 100, { label: 'Approve chase email', message: 'Overdue invoice chase ({{ parse.result.escalation_level }}):\n\nInvoice: {{ webhook.trigger.invoice_id }}\nAmount: {{ webhook.trigger.amount }} {{ webhook.trigger.currency }}\nDays overdue: {{ webhook.trigger.days_overdue }}\n\nSubject: {{ parse.result.subject }}\n\n{{ parse.result.body }}\n\nSend?', expiresInMinutes: 60 }),
        n('email', 'gmail_send', 1000, 100, { label: 'Send chase email', to: '{{ webhook.trigger.client_email }}', subject: '{{ parse.result.subject }}', body: '{{ parse.result.body }}', credentialId: '' }),
        sheetAppend('log', 1250, 100, 'Log chase', 'Invoice chases!A:F', ['{{ webhook.trigger.invoice_id }}', '{{ webhook.trigger.client_name }}', '{{ webhook.trigger.amount }}', '{{ webhook.trigger.days_overdue }}', '{{ parse.result.escalation_level }}', 'Sent']),
      ],
      edges: [
        e('e1', 'webhook', 'ai'),
        e('e2', 'ai', 'parse'),
        e('e3', 'parse', 'approval'),
        e('e4', 'approval', 'email'),
        e('e5', 'email', 'log'),
      ],
      variables: [],
    },
  },

  // #53 — Recurring Subscription & Free Trial Expiry Warning Bot
  {
    id: 'subscription-trial-expiry-warning',
    name: 'Subscription/trial → expiry warning',
    description: 'Trial or subscription expiring webhook → AI generates a renewal reminder with the plan details → you approve → sends the email and logs the warning.',
    category: 'Finance',
    premium: true,
    sampleInput: { customer_name: 'Ana', customer_email: 'ana@x.com', plan: 'Pro Monthly', expiry_date: '2026-12-01', days_remaining: '3', price: '49', currency: 'USD' },
    definition: {
      nodes: [
        n('webhook', 'webhook_trigger', 0, 100, { label: 'Trial/sub expiry webhook', method: 'POST', path: 'trial-expiry' }),
        n('ai', 'ai_agent', 250, 100, { label: 'Generate renewal reminder', provider: 'openai', model: 'gpt-4o-mini', systemPrompt: 'You are a subscription retention assistant. Read the expiry data and write a short, warm reminder email about the upcoming expiry. Include the plan, price, and renewal link. Reply with ONLY JSON: {"subject": string, "body": string}.', userMessage: 'Customer: {{ webhook.trigger.customer_name }} ({{ webhook.trigger.customer_email }})\nPlan: {{ webhook.trigger.plan }}\nExpiry: {{ webhook.trigger.expiry_date }}\nDays remaining: {{ webhook.trigger.days_remaining }}\nPrice: {{ webhook.trigger.price }} {{ webhook.trigger.currency }}', maxTokens: 250, temperature: 0.4, credentialId: '' }),
        n('parse', 'mapper', 500, 100, { label: 'Read email', input: aiJson('ai'), mapping: '{"subject": "subject", "body": "body"}' }),
        n('approval', 'human_approval', 750, 100, { label: 'Approve reminder', message: 'Expiry reminder for {{ webhook.trigger.customer_name }} ({{ webhook.trigger.plan }}):\n\n{{ webhook.trigger.days_remaining }} days left (expires {{ webhook.trigger.expiry_date }})\n\nSubject: {{ parse.result.subject }}\n\n{{ parse.result.body }}\n\nSend?', expiresInMinutes: 60 }),
        n('email', 'gmail_send', 1000, 100, { label: 'Send renewal reminder', to: '{{ webhook.trigger.customer_email }}', subject: '{{ parse.result.subject }}', body: '{{ parse.result.body }}', credentialId: '' }),
        sheetAppend('log', 1250, 100, 'Log expiry warning', 'Expiry warnings!A:G', ['{{ webhook.trigger.customer_name }}', '{{ webhook.trigger.customer_email }}', '{{ webhook.trigger.plan }}', '{{ webhook.trigger.expiry_date }}', '{{ webhook.trigger.days_remaining }}', 'Sent']),
      ],
      edges: [
        e('e1', 'webhook', 'ai'),
        e('e2', 'ai', 'parse'),
        e('e3', 'parse', 'approval'),
        e('e4', 'approval', 'email'),
        e('e5', 'email', 'log'),
      ],
      variables: [],
    },
  },

  // #69 — Subscription Cancellation Reason Survey & Win-Back Offer
  {
    id: 'cancellation-survey-winback',
    name: 'Cancellation → survey + win-back',
    description: 'Cancellation webhook → AI generates a survey email asking for the reason and including a win-back offer → you approve → sends the email and logs the cancellation.',
    category: 'Customer Success',
    premium: true,
    sampleInput: { customer_name: 'Ana', customer_email: 'ana@x.com', plan: 'Pro Monthly', cancel_date: '2026-11-19', winback_offer: '50% off next 3 months', usage_last_30_days: '2 logins' },
    definition: {
      nodes: [
        n('webhook', 'webhook_trigger', 0, 100, { label: 'Cancellation webhook', method: 'POST', path: 'cancelled' }),
        n('ai', 'ai_agent', 250, 100, { label: 'Generate win-back email', provider: 'openai', model: 'gpt-4o-mini', systemPrompt: 'You are a retention assistant. Read the cancellation data and write a warm email that asks for feedback and presents the win-back offer. Do not be pushy. Reply with ONLY JSON: {"subject": string, "body": string, "survey_link": string}.', userMessage: 'Customer: {{ webhook.trigger.customer_name }} ({{ webhook.trigger.customer_email }})\nPlan: {{ webhook.trigger.plan }}\nCancelled: {{ webhook.trigger.cancel_date }}\nWin-back: {{ webhook.trigger.winback_offer }}\nUsage (30d): {{ webhook.trigger.usage_last_30_days }}', maxTokens: 300, temperature: 0.4, credentialId: '' }),
        n('parse', 'mapper', 500, 100, { label: 'Read email', input: aiJson('ai'), mapping: '{"subject": "subject", "body": "body", "survey_link": "survey_link"}' }),
        n('approval', 'human_approval', 750, 100, { label: 'Approve win-back email', message: 'Win-back for {{ webhook.trigger.customer_name }} (cancelled {{ webhook.trigger.plan }}):\n\nSubject: {{ parse.result.subject }}\n\n{{ parse.result.body }}\n\nSend?', expiresInMinutes: 120 }),
        n('email', 'gmail_send', 1000, 100, { label: 'Send win-back email', to: '{{ webhook.trigger.customer_email }}', subject: '{{ parse.result.subject }}', body: '{{ parse.result.body }}', credentialId: '' }),
        sheetAppend('log', 1250, 100, 'Log cancellation + win-back', 'Cancellations!A:G', ['{{ webhook.trigger.customer_name }}', '{{ webhook.trigger.customer_email }}', '{{ webhook.trigger.plan }}', '{{ webhook.trigger.cancel_date }}', '{{ webhook.trigger.winback_offer }}', 'Win-back sent']),
      ],
      edges: [
        e('e1', 'webhook', 'ai'),
        e('e2', 'ai', 'parse'),
        e('e3', 'parse', 'approval'),
        e('e4', 'approval', 'email'),
        e('e5', 'email', 'log'),
      ],
      variables: [],
    },
  },

  // #77 — New Employee 30-60-90 Day Check-In Bot
  {
    id: 'new-employee-30-60-90-checkin',
    name: 'New hire → 30-60-90 day check-in',
    description: 'New hire milestone webhook (30, 60, or 90 days) → AI generates a check-in email asking about their experience → you approve → sends the email to the new hire and their manager.',
    category: 'HR & Recruiting',
    premium: true,
    sampleInput: { employee_name: 'Ana', employee_email: 'ana@x.com', manager_email: 'sarah@x.com', role: 'Backend Engineer', milestone: '30', start_date: '2026-11-01' },
    definition: {
      nodes: [
        n('webhook', 'webhook_trigger', 0, 100, { label: 'Milestone webhook (30/60/90)', method: 'POST', path: 'milestone' }),
        n('ai', 'ai_agent', 250, 100, { label: 'Generate check-in email', provider: 'openai', model: 'gpt-4o-mini', systemPrompt: 'You are an HR onboarding assistant. Read the milestone data and write a warm check-in email asking how the new hire is doing at this milestone. Reply with ONLY JSON: {"subject": string, "body": string}.', userMessage: 'Employee: {{ webhook.trigger.employee_name }} ({{ webhook.trigger.employee_email }})\nRole: {{ webhook.trigger.role }}\nMilestone: {{ webhook.trigger.milestone }} days\nStart date: {{ webhook.trigger.start_date }}\nManager: {{ webhook.trigger.manager_email }}', maxTokens: 250, temperature: 0.4, credentialId: '' }),
        n('parse', 'mapper', 500, 100, { label: 'Read email', input: aiJson('ai'), mapping: '{"subject": "subject", "body": "body"}' }),
        n('approval', 'human_approval', 750, 100, { label: 'Approve check-in', message: 'Check-in for {{ webhook.trigger.employee_name }} ({{ webhook.trigger.milestone }} days):\n\nSubject: {{ parse.result.subject }}\n\n{{ parse.result.body }}\n\nSend to employee and manager?', expiresInMinutes: 240 }),
        n('email', 'gmail_send', 1000, 0, { label: 'Send to employee', to: '{{ webhook.trigger.employee_email }}', subject: '{{ parse.result.subject }}', body: '{{ parse.result.body }}', credentialId: '' }),
        n('email-cc', 'gmail_send', 1000, 200, { label: 'Send to manager', to: '{{ webhook.trigger.manager_email }}', subject: 'Check-in sent to {{ webhook.trigger.employee_name }} ({{ webhook.trigger.milestone }} days)', body: 'A {{ webhook.trigger.milestone }}-day check-in email has been sent to {{ webhook.trigger.employee_name }}. Please follow up if they raise any concerns.', credentialId: '' }),
        sheetAppend('log', 1250, 100, 'Log check-in', 'Onboarding check-ins!A:F', ['{{ webhook.trigger.employee_name }}', '{{ webhook.trigger.role }}', '{{ webhook.trigger.milestone }}', 'Sent']),
      ],
      edges: [
        e('e1', 'webhook', 'ai'),
        e('e2', 'ai', 'parse'),
        e('e3', 'parse', 'approval'),
        e('e4', 'approval', 'email'),
        e('e5', 'approval', 'email-cc'),
        e('e6', 'email', 'log'),
      ],
      variables: [],
    },
  },

  // #79 — Leave & PTO Request Approval & Team Calendar Sync
  {
    id: 'leave-pto-approval-calendar',
    name: 'Leave/PTO → approval + calendar',
    description: 'Leave request webhook → AI generates an approval message with the dates and coverage plan → you approve → creates a calendar event and notifies the team in Slack.',
    category: 'HR & Recruiting',
    premium: true,
    sampleInput: { employee_name: 'Ana', employee_email: 'ana@x.com', start_date: '2026-12-15', end_date: '2026-12-22', reason: 'Family vacation', coverage: 'Ben will cover urgent issues', manager_channel: '#engineering' },
    definition: {
      nodes: [
        n('webhook', 'webhook_trigger', 0, 100, { label: 'Leave request webhook', method: 'POST', path: 'leave-request' }),
        n('ai', 'ai_agent', 250, 100, { label: 'Generate approval message', provider: 'openai', model: 'gpt-4o-mini', systemPrompt: 'You are an HR assistant. Read the leave request and generate a concise approval message with the dates, reason, and coverage. Reply with ONLY JSON: {"approval_message": string, "calendar_title": string, "slack_message": string}.', userMessage: 'Employee: {{ webhook.trigger.employee_name }}\nLeave: {{ webhook.trigger.start_date }} to {{ webhook.trigger.end_date }}\nReason: {{ webhook.trigger.reason }}\nCoverage: {{ webhook.trigger.coverage }}', maxTokens: 200, temperature: 0.3, credentialId: '' }),
        n('parse', 'mapper', 500, 100, { label: 'Read approval data', input: aiJson('ai'), mapping: '{"approval_message": "approval_message", "calendar_title": "calendar_title", "slack_message": "slack_message"}' }),
        n('approval', 'human_approval', 750, 100, { label: 'Approve leave', message: 'Leave request from {{ webhook.trigger.employee_name }}:\n\n{{ parse.result.approval_message }}\n\nCreate calendar event and notify team?', expiresInMinutes: 240 }),
        n('calendar', 'calendar_event', 1000, 0, { label: 'Create OOO calendar event', credentialId: '', title: '{{ parse.result.calendar_title }}', start: '{{ webhook.trigger.start_date }}T00:00:00', end: '{{ webhook.trigger.end_date }}T23:59:59', description: '{{ webhook.trigger.employee_name }} on leave. Coverage: {{ webhook.trigger.coverage }}', addMeet: false, sendInvites: false }),
        n('slack', 'slack_message', 1000, 200, { label: 'Notify team in Slack', channel: '{{ webhook.trigger.manager_channel }}', text: '{{ parse.result.slack_message }}', credentialId: '' }),
        sheetAppend('log', 1250, 100, 'Log leave approval', 'Leave log!A:G', ['{{ webhook.trigger.employee_name }}', '{{ webhook.trigger.start_date }}', '{{ webhook.trigger.end_date }}', '{{ webhook.trigger.reason }}', '{{ webhook.trigger.coverage }}', 'Approved']),
      ],
      edges: [
        e('e1', 'webhook', 'ai'),
        e('e2', 'ai', 'parse'),
        e('e3', 'parse', 'approval'),
        e('e4', 'approval', 'calendar'),
        e('e5', 'approval', 'slack'),
        e('e6', 'calendar', 'log'),
      ],
      variables: [],
    },
  },

  // #80 — Employee Work Anniversary & Birthday Shoutout Bot
  {
    id: 'employee-anniversary-birthday-shoutout',
    name: 'Anniversary/birthday → Slack shoutout',
    description: 'Employee anniversary or birthday webhook → AI generates a warm shoutout message → you approve → posts the shoutout in your team Slack channel and logs it.',
    category: 'HR & Recruiting',
    premium: true,
    sampleInput: { employee_name: 'Ana', occasion: 'Work Anniversary', years: '3', team_channel: '#general', fun_fact: 'Ana loves hiking and has climbed 5 mountains this year' },
    definition: {
      nodes: [
        n('webhook', 'webhook_trigger', 0, 100, { label: 'Anniversary/birthday webhook', method: 'POST', path: 'anniversary' }),
        n('ai', 'ai_agent', 250, 100, { label: 'Generate shoutout', provider: 'openai', model: 'gpt-4o-mini', systemPrompt: 'You are a team culture assistant. Read the occasion and employee data and generate a warm, fun Slack shoutout message. Include the fun fact if provided. Reply with ONLY JSON: {"slack_message": string}.', userMessage: 'Employee: {{ webhook.trigger.employee_name }}\nOccasion: {{ webhook.trigger.occasion }}\nYears: {{ webhook.trigger.years }}\nFun fact: {{ webhook.trigger.fun_fact }}', maxTokens: 200, temperature: 0.6, credentialId: '' }),
        n('parse', 'mapper', 500, 100, { label: 'Read shoutout', input: aiJson('ai'), mapping: '{"slack_message": "slack_message"}' }),
        n('approval', 'human_approval', 750, 100, { label: 'Approve shoutout', message: 'Shoutout for {{ webhook.trigger.employee_name }} ({{ webhook.trigger.occasion }}):\n\n{{ parse.result.slack_message }}\n\nPost in Slack?', expiresInMinutes: 240 }),
        n('slack', 'slack_message', 1000, 100, { label: 'Post shoutout in Slack', channel: '{{ webhook.trigger.team_channel }}', text: '{{ parse.result.slack_message }}', credentialId: '' }),
        sheetAppend('log', 1250, 100, 'Log shoutout', 'Shoutouts!A:E', ['{{ webhook.trigger.employee_name }}', '{{ webhook.trigger.occasion }}', '{{ webhook.trigger.years }}', 'Posted']),
      ],
      edges: [
        e('e1', 'webhook', 'ai'),
        e('e2', 'ai', 'parse'),
        e('e3', 'parse', 'approval'),
        e('e4', 'approval', 'slack'),
        e('e5', 'approval', 'log'),
      ],
      variables: [],
    },
  },

  // #87 — New Property Listing to Investor WhatsApp Broadcast
  {
    id: 'property-listing-investor-broadcast',
    name: 'New listing → investor WhatsApp',
    description: 'New property listing webhook → AI generates an investor broadcast message with key property metrics → you approve → sends WhatsApp to investors and logs the broadcast.',
    category: 'Real Estate',
    premium: true,
    sampleInput: { property_title: 'Luxury 4-bed villa with pool', location: 'Lekki Phase 1, Lagos', price: '150,000,000 NGN', roi_estimate: '12% annually', key_features: '4 bedrooms, 3 bathrooms, swimming pool, 2-car garage, 600 sqm', investor_phone: '+15551234567' },
    definition: {
      nodes: [
        n('webhook', 'webhook_trigger', 0, 100, { label: 'New listing webhook', method: 'POST', path: 'new-listing' }),
        n('ai', 'ai_agent', 250, 100, { label: 'Generate investor broadcast', provider: 'openai', model: 'gpt-4o-mini', systemPrompt: 'You are a real estate investment assistant. Read the property listing and generate a concise, professional WhatsApp message for investors highlighting the key metrics (price, ROI, location, features). Reply with ONLY JSON: {"message": string, "email_subject": string, "email_body": string}.', userMessage: 'Property: {{ webhook.trigger.property_title }}\nLocation: {{ webhook.trigger.location }}\nPrice: {{ webhook.trigger.price }}\nROI: {{ webhook.trigger.roi_estimate }}\nFeatures: {{ webhook.trigger.key_features }}', maxTokens: 300, temperature: 0.3, credentialId: '' }),
        n('parse', 'mapper', 500, 100, { label: 'Read broadcast', input: aiJson('ai'), mapping: '{"message": "message", "email_subject": "email_subject", "email_body": "email_body"}' }),
        n('approval', 'human_approval', 750, 100, { label: 'Approve investor broadcast', message: 'Investor broadcast for {{ webhook.trigger.property_title }}:\n\nWhatsApp: {{ parse.result.message }}\n\nEmail: {{ parse.result.email_subject }}\n\nSend?', expiresInMinutes: 120 }),
        n('whatsapp', 'whatsapp_message', 1000, 0, { label: 'Send WhatsApp to investors', to: '{{ webhook.trigger.investor_phone }}', from: '', body: '{{ parse.result.message }}', credentialId: '' }),
        sheetAppend('log', 1250, 100, 'Log listing broadcast', 'Listing broadcasts!A:F', ['{{ webhook.trigger.property_title }}', '{{ webhook.trigger.location }}', '{{ webhook.trigger.price }}', '{{ webhook.trigger.roi_estimate }}', 'Broadcast sent']),
      ],
      edges: [
        e('e1', 'webhook', 'ai'),
        e('e2', 'ai', 'parse'),
        e('e3', 'parse', 'approval'),
        e('e4', 'approval', 'whatsapp'),
        e('e5', 'approval', 'log'),
      ],
      variables: [],
    },
  },

  // ── Gap-fill batch 2: remaining 150-list templates ────────────────────

  // #46 — Failed Subscription Payment Recovery Flow
  {
    id: 'failed-payment-recovery-flow',
    name: 'Failed payment → recovery flow',
    description: 'Failed payment webhook (Paystack/Flutterwave/Stripe) → AI generates a fresh payment link and a recovery message → you approve → sends the link via email and WhatsApp and logs the recovery attempt.',
    category: 'Finance',
    premium: true,
    sampleInput: { customer_name: 'Ana', customer_email: 'ana@x.com', customer_phone: '+15551234567', amount: '49', currency: 'USD', failure_reason: 'Insufficient funds', subscription: 'Pro Monthly', new_payment_link: 'https://pay.yoursite.com/retry/abc123' },
    definition: {
      nodes: [
        n('webhook', 'webhook_trigger', 0, 100, { label: 'Failed payment webhook', method: 'POST', path: 'payment-failed' }),
        n('verify', 'integration_action', 250, 100, { label: 'Verify transaction (Paystack)', integration: 'paystack', operation: 'verify_transaction', credentialId: '', input: { reference: '{{ webhook.trigger.reference }}' } }),
        n('ai', 'ai_agent', 500, 100, { label: 'Generate recovery message', provider: 'openai', model: 'gpt-4o-mini', systemPrompt: 'You are a subscription recovery assistant. Read the failed payment data and write a short, friendly recovery message that includes the new payment link. Do not be pushy. Reply with ONLY JSON: {"email_subject": string, "email_body": string, "whatsapp_message": string}.', userMessage: 'Customer: {{ webhook.trigger.customer_name }} ({{ webhook.trigger.customer_email }}, {{ webhook.trigger.customer_phone }})\nAmount: {{ webhook.trigger.amount }} {{ webhook.trigger.currency }}\nReason: {{ webhook.trigger.failure_reason }}\nSubscription: {{ webhook.trigger.subscription }}\nNew payment link: {{ webhook.trigger.new_payment_link }}', maxTokens: 300, temperature: 0.4, credentialId: '' }),
        n('parse', 'mapper', 500, 100, { label: 'Read recovery messages', input: aiJson('ai'), mapping: '{"email_subject": "email_subject", "email_body": "email_body", "whatsapp_message": "whatsapp_message"}' }),
        n('approval', 'human_approval', 750, 100, { label: 'Approve recovery', message: 'Failed payment recovery for {{ webhook.trigger.customer_name }}:\n\nEmail: {{ parse.result.email_subject }}\n\nWhatsApp: {{ parse.result.whatsapp_message }}\n\nSend?', expiresInMinutes: 60 }),
        n('email', 'gmail_send', 1000, 0, { label: 'Send recovery email', to: '{{ webhook.trigger.customer_email }}', subject: '{{ parse.result.email_subject }}', body: '{{ parse.result.email_body }}', credentialId: '' }),
        n('whatsapp', 'whatsapp_message', 1000, 200, { label: 'Send WhatsApp recovery', to: '{{ webhook.trigger.customer_phone }}', from: '', body: '{{ parse.result.whatsapp_message }}', credentialId: '' }),
        sheetAppend('log', 1250, 100, 'Log recovery attempt', 'Payment recovery!A:G', ['{{ webhook.trigger.customer_name }}', '{{ webhook.trigger.customer_email }}', '{{ webhook.trigger.amount }}', '{{ webhook.trigger.failure_reason }}', 'Recovery sent']),
      ],
      edges: [
        e('e1', 'webhook', 'verify'),
        e('e2', 'verify', 'ai'),
        e('e3', 'ai', 'parse'),
        e('e4', 'parse', 'approval'),
        e('e5', 'approval', 'email'),
        e('e6', 'approval', 'whatsapp'),
        e('e7', 'approval', 'log'),
      ],
      variables: [],
    },
  },

  // #52 — Employee Expense Claim Receipt Scanner & Manager Approval Gate
  {
    id: 'expense-claim-manager-approval',
    name: 'Expense claim → manager approval',
    description: 'Expense claim webhook (with receipt URL) → AI extracts the expense details → you (manager) approve → appends the expense to the Expense Claims sheet and notifies the employee.',
    category: 'Finance',
    premium: true,
    sampleInput: { employee_name: 'Ana', employee_email: 'ana@x.com', receipt_url: 'https://example.com/receipt.jpg', expense_type: 'Travel', amount: '350', currency: 'USD', description: 'Flight to London for client meeting' },
    definition: {
      nodes: [
        n('webhook', 'webhook_trigger', 0, 100, { label: 'Expense claim webhook', method: 'POST', path: 'expense-claim' }),
        n('ai', 'ai_agent', 250, 100, { label: 'Extract expense details', provider: 'openai', model: 'gpt-4o-mini', systemPrompt: 'You are an expense claim processor. Read the expense claim data and extract/verify: vendor, date, amount, currency, category, and whether it looks reasonable. Reply with ONLY JSON: {"vendor": string, "date": string, "amount": string, "currency": string, "category": string, "reasonable": boolean, "notes": string}.', userMessage: 'Employee: {{ webhook.trigger.employee_name }} ({{ webhook.trigger.employee_email }})\nReceipt: {{ webhook.trigger.receipt_url }}\nType: {{ webhook.trigger.expense_type }}\nAmount: {{ webhook.trigger.amount }} {{ webhook.trigger.currency }}\nDescription: {{ webhook.trigger.description }}', maxTokens: 250, temperature: 0.1, credentialId: '' }),
        n('parse', 'mapper', 500, 100, { label: 'Read expense data', input: aiJson('ai'), mapping: '{"vendor": "vendor", "date": "date", "amount": "amount", "currency": "currency", "category": "category", "reasonable": "reasonable", "notes": "notes"}' }),
        n('approval', 'human_approval', 750, 100, { label: 'Approve expense claim', message: 'Expense claim from {{ webhook.trigger.employee_name }}:\n\nVendor: {{ parse.result.vendor }}\nAmount: {{ parse.result.amount }} {{ parse.result.currency }}\nCategory: {{ parse.result.category }}\nReasonable: {{ parse.result.reasonable }}\nNotes: {{ parse.result.notes }}\nDescription: {{ webhook.trigger.description }}\n\nApprove and log?', expiresInMinutes: 240 }),
        sheetAppend('log', 1000, 0, 'Log approved expense', 'Expense claims!A:H', ['{{ webhook.trigger.employee_name }}', '{{ parse.result.vendor }}', '{{ parse.result.amount }}', '{{ parse.result.currency }}', '{{ parse.result.category }}', '{{ parse.result.date }}', 'Approved']),
        n('email', 'gmail_send', 1000, 200, { label: 'Notify employee', to: '{{ webhook.trigger.employee_email }}', subject: 'Expense claim approved: {{ parse.result.amount }} {{ parse.result.currency }}', body: 'Hi {{ webhook.trigger.employee_name }}, your expense claim for {{ parse.result.amount }} {{ parse.result.currency }} ({{ parse.result.category }}) has been approved.', credentialId: '' }),
      ],
      edges: [
        e('e1', 'webhook', 'ai'),
        e('e2', 'ai', 'parse'),
        e('e3', 'parse', 'approval'),
        e('e4', 'approval', 'log'),
        e('e5', 'approval', 'email'),
      ],
      variables: [],
    },
  },

  // #54 — Monthly Profit & Loss Summary Generator for Founders
  {
    id: 'monthly-pnl-summary-founders',
    name: 'Monthly P&L → founders email',
    description: 'Manual trigger with the months revenue and expense data → AI generates a profit & loss summary with key metrics → you approve → emails the P&L to the founders.',
    category: 'Finance',
    premium: true,
    sampleInput: { month: 'November 2026', revenue: '45,000', expenses: '32,000', top_expenses: 'Salaries $20,000, Cloud $5,000, Marketing $4,000, Office $3,000', top_revenue_sources: 'Subscriptions $30,000, Services $15,000', founders_email: 'founders@acme.com' },
    definition: {
      nodes: [
        n('manual', 'manual_trigger', 0, 100, { label: 'Enter monthly data' }),
        n('ai', 'ai_agent', 250, 100, { label: 'Generate P&L summary', provider: 'openai', model: 'gpt-4o-mini', systemPrompt: 'You are a financial analyst. Read the monthly data and generate a concise P&L summary with: total_revenue, total_expenses, net_profit, profit_margin, and 2 insights. Reply with ONLY JSON: {"summary": string, "net_profit": string, "profit_margin": string, "insights": string}.', userMessage: 'Month: {{ manual.trigger.month }}\nRevenue: ${{ manual.trigger.revenue }}\nExpenses: ${{ manual.trigger.expenses }}\n\nTop expenses: {{ manual.trigger.top_expenses }}\nTop revenue: {{ manual.trigger.top_revenue_sources }}', maxTokens: 400, temperature: 0.2, credentialId: '' }),
        n('parse', 'mapper', 500, 100, { label: 'Read P&L', input: aiJson('ai'), mapping: '{"summary": "summary", "net_profit": "net_profit", "profit_margin": "profit_margin", "insights": "insights"}' }),
        n('approval', 'human_approval', 750, 100, { label: 'Approve P&L summary', message: 'Monthly P&L for {{ manual.trigger.month }}:\n\n{{ parse.result.summary }}\n\nNet profit: {{ parse.result.net_profit }}\nMargin: {{ parse.result.profit_margin }}\n\nInsights: {{ parse.result.insights }}\n\nEmail to founders?', expiresInMinutes: 120 }),
        n('email', 'gmail_send', 1000, 100, { label: 'Send P&L to founders', to: '{{ manual.trigger.founders_email }}', subject: 'P&L Summary: {{ manual.trigger.month }} — Net profit {{ parse.result.net_profit }}', body: 'Monthly P&L Summary for {{ manual.trigger.month }}:\n\n{{ parse.result.summary }}\n\nNet profit: {{ parse.result.net_profit }}\nProfit margin: {{ parse.result.profit_margin }}\n\nKey insights:\n{{ parse.result.insights }}', credentialId: '' }),
      ],
      edges: [
        e('e1', 'manual', 'ai'),
        e('e2', 'ai', 'parse'),
        e('e3', 'parse', 'approval'),
        e('e4', 'approval', 'email'),
      ],
      variables: [],
    },
  },

  // #55 — Vendor Bank Detail Change Security Verification Flow
  {
    id: 'vendor-bank-detail-verification',
    name: 'Vendor bank detail change → security verify',
    description: 'Vendor bank detail change webhook → AI flags the risk level and generates a verification email → you approve → alerts your finance team in Slack and sends a verification email to the vendor.',
    category: 'Enterprise',
    premium: true,
    sampleInput: { vendor_name: 'Acme Supplier', vendor_email: 'billing@acme-supplier.com', old_account: '1234567890', new_account: '9876543210', old_bank: 'GTBank', new_bank: 'Unknown Bank Ltd', changed_by: 'vendor_portal', amount_at_risk: '15,000', currency: 'USD' },
    definition: {
      nodes: [
        n('webhook', 'webhook_trigger', 0, 100, { label: 'Bank detail change webhook', method: 'POST', path: 'bank-change' }),
        n('ai', 'ai_agent', 250, 100, { label: 'Assess risk + generate verification', provider: 'openai', model: 'gpt-4o-mini', systemPrompt: 'You are a vendor security assistant. Read the bank detail change and assess the risk (high if bank changed to unknown, account changed completely). Generate a verification email to the vendor asking them to confirm the change. Reply with ONLY JSON: {"risk_level": string, "risk_factors": string, "email_subject": string, "email_body": string, "slack_message": string}.', userMessage: 'Vendor: {{ webhook.trigger.vendor_name }} ({{ webhook.trigger.vendor_email }})\nOld: {{ webhook.trigger.old_account }} ({{ webhook.trigger.old_bank }})\nNew: {{ webhook.trigger.new_account }} ({{ webhook.trigger.new_bank }})\nChanged by: {{ webhook.trigger.changed_by }}\nAmount at risk: {{ webhook.trigger.amount_at_risk }} {{ webhook.trigger.currency }}', maxTokens: 300, temperature: 0.1, credentialId: '' }),
        n('parse', 'mapper', 500, 100, { label: 'Read risk + email', input: aiJson('ai'), mapping: '{"risk_level": "risk_level", "risk_factors": "risk_factors", "email_subject": "email_subject", "email_body": "email_body", "slack_message": "slack_message"}' }),
        n('approval', 'human_approval', 750, 100, { label: 'Approve verification', message: 'VENDOR BANK DETAIL CHANGE for {{ webhook.trigger.vendor_name }}:\n\nRisk: {{ parse.result.risk_level }}\nFactors: {{ parse.result.risk_factors }}\nAmount at risk: {{ webhook.trigger.amount_at_risk }} {{ webhook.trigger.currency }}\n\nSend verification email and alert finance?', expiresInMinutes: 15 }),
        n('slack', 'slack_message', 1000, 0, { label: 'Alert finance team', channel: '#finance-alerts', text: '{{ parse.result.slack_message }}', credentialId: '' }),
        n('email', 'gmail_send', 1000, 200, { label: 'Send verification email to vendor', to: '{{ webhook.trigger.vendor_email }}', subject: '{{ parse.result.email_subject }}', body: '{{ parse.result.email_body }}', credentialId: '' }),
        sheetAppend('log', 1250, 100, 'Log bank detail change', 'Bank changes!A:H', ['{{ webhook.trigger.vendor_name }}', '{{ webhook.trigger.old_account }}', '{{ webhook.trigger.new_account }}', '{{ parse.result.risk_level }}', '{{ parse.result.risk_factors }}', 'Verified']),
      ],
      edges: [
        e('e1', 'webhook', 'ai'),
        e('e2', 'ai', 'parse'),
        e('e3', 'parse', 'approval'),
        e('e4', 'approval', 'slack'),
        e('e5', 'approval', 'email'),
        e('e6', 'approval', 'log'),
      ],
      variables: [],
    },
  },

  // #70 — Weekly Support Ticket Volume & Top Issues Report
  {
    id: 'weekly-support-report',
    name: 'Weekly support → volume + top issues report',
    description: 'Manual trigger with the weeks support ticket summary → AI generates a weekly report with ticket volume, top issues, and trends → you approve → emails the report to your support managers.',
    category: 'Customer Support',
    premium: true,
    sampleInput: { week: 'Nov 13-19', total_tickets: '145', resolved: '120', open: '25', top_issues: '1. Login issues (35 tickets) 2. Payment errors (28) 3. Feature requests (22) 4. Bug reports (18)', avg_resolution: '4.5 hours', manager_email: 'support-managers@acme.com' },
    definition: {
      nodes: [
        n('manual', 'manual_trigger', 0, 100, { label: 'Paste weekly support data' }),
        n('ai', 'ai_agent', 250, 100, { label: 'Generate weekly report', provider: 'openai', model: 'gpt-4o-mini', systemPrompt: 'You are a support analytics assistant. Read the weekly ticket data and generate a concise weekly report with: ticket summary, top issues, trends, and 1 recommended action. Reply with ONLY JSON: {"report": string, "resolution_rate": string, "top_issue": string, "recommendation": string}.', userMessage: 'Week: {{ manual.trigger.week }}\nTotal tickets: {{ manual.trigger.total_tickets }}\nResolved: {{ manual.trigger.resolved }}\nOpen: {{ manual.trigger.open }}\nAvg resolution: {{ manual.trigger.avg_resolution }}\nTop issues: {{ manual.trigger.top_issues }}', maxTokens: 400, temperature: 0.2, credentialId: '' }),
        n('parse', 'mapper', 500, 100, { label: 'Read report', input: aiJson('ai'), mapping: '{"report": "report", "resolution_rate": "resolution_rate", "top_issue": "top_issue", "recommendation": "recommendation"}' }),
        n('approval', 'human_approval', 750, 100, { label: 'Approve weekly report', message: 'Weekly support report for {{ manual.trigger.week }}:\n\n{{ parse.result.report }}\n\nResolution rate: {{ parse.result.resolution_rate }}\nTop issue: {{ parse.result.top_issue }}\nRecommendation: {{ parse.result.recommendation }}\n\nEmail to managers?', expiresInMinutes: 120 }),
        n('email', 'gmail_send', 1000, 100, { label: 'Send weekly report', to: '{{ manual.trigger.manager_email }}', subject: 'Weekly support report: {{ manual.trigger.week }} — {{ parse.result.resolution_rate }} resolved', body: 'Weekly Support Report for {{ manual.trigger.week }}:\n\n{{ parse.result.report }}\n\nResolution rate: {{ parse.result.resolution_rate }}\nTop issue: {{ parse.result.top_issue }}\n\nRecommendation: {{ parse.result.recommendation }}', credentialId: '' }),
      ],
      edges: [
        e('e1', 'manual', 'ai'),
        e('e2', 'ai', 'parse'),
        e('e3', 'parse', 'approval'),
        e('e4', 'approval', 'email'),
      ],
      variables: [],
    },
  },

  // #78 — Daily Remote Team Standup & End-of-Day Digest
  {
    id: 'daily-remote-standup-digest',
    name: 'Daily standup → Slack digest',
    description: 'Manual trigger with team standup updates → AI generates a formatted standup digest → you approve → posts the digest in your team Slack channel and logs it.',
    category: 'HR & Recruiting',
    premium: true,
    sampleInput: { standup_data: 'Ana: Yesterday finished the API refactor. Today: working on tests. Blockers: none. Ben: Yesterday deployed the dashboard. Today: fixing CSS bugs. Blockers: waiting on design review.', team_channel: '#engineering' },
    definition: {
      nodes: [
        n('manual', 'manual_trigger', 0, 100, { label: 'Paste standup updates' }),
        n('ai', 'ai_agent', 250, 100, { label: 'Format standup digest', provider: 'openai', model: 'gpt-4o-mini', systemPrompt: 'You are a team standup formatter. Read the raw standup updates and format them into a clean, readable Slack message organized by team member. Reply with ONLY JSON: {"slack_message": string, "blockers_summary": string}.', userMessage: 'Standup data:\n{{ manual.trigger.standup_data }}', maxTokens: 400, temperature: 0.3, credentialId: '' }),
        n('parse', 'mapper', 500, 100, { label: 'Read digest', input: aiJson('ai'), mapping: '{"slack_message": "slack_message", "blockers_summary": "blockers_summary"}' }),
        n('approval', 'human_approval', 750, 100, { label: 'Approve standup digest', message: 'Daily standup digest:\n\n{{ parse.result.slack_message }}\n\nBlockers: {{ parse.result.blockers_summary }}\n\nPost in Slack?', expiresInMinutes: 30 }),
        n('slack', 'slack_message', 1000, 100, { label: 'Post standup digest in Slack', channel: '{{ manual.trigger.team_channel }}', text: '{{ parse.result.slack_message }}', credentialId: '' }),
      ],
      edges: [
        e('e1', 'manual', 'ai'),
        e('e2', 'ai', 'parse'),
        e('e3', 'parse', 'approval'),
        e('e4', 'approval', 'slack'),
      ],
      variables: [],
    },
  },

  // #81 — Contract & Probation Period Expiry Reminder
  {
    id: 'contract-probation-expiry-reminder',
    name: 'Contract/probation → expiry reminder',
    description: 'Contract or probation period expiry webhook → AI generates a reminder email to HR with the employee details → you approve → sends the email and logs the reminder.',
    category: 'HR & Recruiting',
    premium: true,
    sampleInput: { employee_name: 'Ana', employee_email: 'ana@x.com', manager_email: 'sarah@x.com', contract_type: 'Probation', expiry_date: '2026-12-01', days_remaining: '12', action_needed: 'Confirm permanent hire or extend probation' },
    definition: {
      nodes: [
        n('webhook', 'webhook_trigger', 0, 100, { label: 'Contract expiry webhook', method: 'POST', path: 'contract-expiry' }),
        n('ai', 'ai_agent', 250, 100, { label: 'Generate reminder email', provider: 'openai', model: 'gpt-4o-mini', systemPrompt: 'You are an HR contract assistant. Read the contract expiry data and write a concise reminder email to the HR manager. Reply with ONLY JSON: {"subject": string, "body": string}.', userMessage: 'Employee: {{ webhook.trigger.employee_name }} ({{ webhook.trigger.employee_email }})\nManager: {{ webhook.trigger.manager_email }}\nContract: {{ webhook.trigger.contract_type }}\nExpiry: {{ webhook.trigger.expiry_date }}\nDays remaining: {{ webhook.trigger.days_remaining }}\nAction needed: {{ webhook.trigger.action_needed }}', maxTokens: 200, temperature: 0.2, credentialId: '' }),
        n('parse', 'mapper', 500, 100, { label: 'Read email', input: aiJson('ai'), mapping: '{"subject": "subject", "body": "body"}' }),
        n('approval', 'human_approval', 750, 100, { label: 'Approve reminder', message: 'Contract expiry reminder for {{ webhook.trigger.employee_name }} ({{ webhook.trigger.contract_type }}):\n\n{{ webhook.trigger.days_remaining }} days left (expires {{ webhook.trigger.expiry_date }})\nAction: {{ webhook.trigger.action_needed }}\n\nSubject: {{ parse.result.subject }}\n\n{{ parse.result.body }}\n\nSend?', expiresInMinutes: 240 }),
        n('email', 'gmail_send', 1000, 100, { label: 'Send reminder to HR', to: '{{ webhook.trigger.manager_email }}', subject: '{{ parse.result.subject }}', body: '{{ parse.result.body }}', credentialId: '' }),
        sheetAppend('log', 1250, 100, 'Log contract expiry', 'Contract expiry!A:G', ['{{ webhook.trigger.employee_name }}', '{{ webhook.trigger.contract_type }}', '{{ webhook.trigger.expiry_date }}', '{{ webhook.trigger.days_remaining }}', 'Reminded']),
      ],
      edges: [
        e('e1', 'webhook', 'ai'),
        e('e2', 'ai', 'parse'),
        e('e3', 'parse', 'approval'),
        e('e4', 'approval', 'email'),
        e('e5', 'email', 'log'),
      ],
      variables: [],
    },
  },

  // #82 — Exit Interview Form to IT Access Revocation Checklist
  {
    id: 'exit-interview-access-revocation',
    name: 'Exit interview → IT access revocation',
    description: 'Exit interview webhook → AI generates an IT access revocation checklist based on the employee role and systems → you approve → emails IT and notifies the team in Slack.',
    category: 'Enterprise',
    premium: true,
    sampleInput: { employee_name: 'Ana', employee_email: 'ana@x.com', role: 'Backend Engineer', last_day: '2026-12-15', department: 'Engineering', systems_used: 'GitHub, AWS, Slack, Gmail, VPN, Postgres' },
    definition: {
      nodes: [
        n('webhook', 'webhook_trigger', 0, 100, { label: 'Exit interview webhook', method: 'POST', path: 'exit-interview' }),
        n('ai', 'ai_agent', 250, 100, { label: 'Generate revocation checklist', provider: 'openai', model: 'gpt-4o-mini', systemPrompt: 'You are an IT offboarding assistant. Read the employee exit data and generate an access revocation checklist listing each system and the action needed. Reply with ONLY JSON: {"checklist": string, "email_subject": string, "email_body": string, "slack_message": string}.', userMessage: 'Employee: {{ webhook.trigger.employee_name }} ({{ webhook.trigger.employee_email }})\nRole: {{ webhook.trigger.role }}\nDepartment: {{ webhook.trigger.department }}\nLast day: {{ webhook.trigger.last_day }}\nSystems: {{ webhook.trigger.systems_used }}', maxTokens: 350, temperature: 0.2, credentialId: '' }),
        n('parse', 'mapper', 500, 100, { label: 'Read checklist', input: aiJson('ai'), mapping: '{"checklist": "checklist", "email_subject": "email_subject", "email_body": "email_body", "slack_message": "slack_message"}' }),
        n('approval', 'human_approval', 750, 100, { label: 'Approve revocation', message: 'Access revocation for {{ webhook.trigger.employee_name }} ({{ webhook.trigger.role }}, last day {{ webhook.trigger.last_day }}):\n\nChecklist:\n{{ parse.result.checklist }}\n\nSend to IT and notify team?', expiresInMinutes: 60 }),
        n('email', 'gmail_send', 1000, 0, { label: 'Email IT revocation checklist', to: '', subject: '{{ parse.result.email_subject }}', body: '{{ parse.result.email_body }}', credentialId: '' }),
        n('slack', 'slack_message', 1000, 200, { label: 'Notify team in Slack', channel: '#engineering', text: '{{ parse.result.slack_message }}', credentialId: '' }),
        sheetAppend('log', 1250, 100, 'Log offboarding', 'Offboarding!A:F', ['{{ webhook.trigger.employee_name }}', '{{ webhook.trigger.role }}', '{{ webhook.trigger.last_day }}', 'Revocation sent']),
      ],
      edges: [
        e('e1', 'webhook', 'ai'),
        e('e2', 'ai', 'parse'),
        e('e3', 'parse', 'approval'),
        e('e4', 'approval', 'email'),
        e('e5', 'approval', 'slack'),
        e('e6', 'email', 'log'),
      ],
      variables: [],
    },
  },

  // #93 — Lab Result Ready Secure Patient Notification
  {
    id: 'lab-result-patient-notification',
    name: 'Lab result → patient notification',
    description: 'Lab result ready webhook → AI generates a secure patient notification email (no medical details in the message) → you approve → sends the email and logs the notification.',
    category: 'Healthcare',
    premium: true,
    sampleInput: { patient_name: 'Ana', patient_email: 'ana@x.com', patient_phone: '+15551234567', test_name: 'Complete Blood Count', result_url: 'https://portal.clinic.com/results/abc123', doctor: 'Dr. Sam' },
    definition: {
      nodes: [
        n('webhook', 'webhook_trigger', 0, 100, { label: 'Lab result ready webhook', method: 'POST', path: 'lab-result' }),
        n('ai', 'ai_agent', 250, 100, { label: 'Generate notification', provider: 'openai', model: 'gpt-4o-mini', systemPrompt: 'You are a clinic assistant. Write a short email notifying the patient that their lab results are ready. Do NOT include any medical details in the email — just direct them to the secure portal. Reply with ONLY JSON: {"email_subject": string, "email_body": string, "whatsapp_message": string}.', userMessage: 'Patient: {{ webhook.trigger.patient_name }} ({{ webhook.trigger.patient_email }}, {{ webhook.trigger.patient_phone }})\nTest: {{ webhook.trigger.test_name }}\nResults portal: {{ webhook.trigger.result_url }}\nDoctor: {{ webhook.trigger.doctor }}', maxTokens: 200, temperature: 0.3, credentialId: '' }),
        n('parse', 'mapper', 500, 100, { label: 'Read notification', input: aiJson('ai'), mapping: '{"email_subject": "email_subject", "email_body": "email_body", "whatsapp_message": "whatsapp_message"}' }),
        n('approval', 'human_approval', 750, 100, { label: 'Approve notification', message: 'Lab result notification for {{ webhook.trigger.patient_name }} ({{ webhook.trigger.test_name }}):\n\nEmail: {{ parse.result.email_subject }}\n\n{{ parse.result.email_body }}\n\nWhatsApp: {{ parse.result.whatsapp_message }}\n\nSend?', expiresInMinutes: 60 }),
        n('email', 'gmail_send', 1000, 0, { label: 'Send patient email', to: '{{ webhook.trigger.patient_email }}', subject: '{{ parse.result.email_subject }}', body: '{{ parse.result.email_body }}', credentialId: '' }),
        n('whatsapp', 'whatsapp_message', 1000, 200, { label: 'Send patient WhatsApp', to: '{{ webhook.trigger.patient_phone }}', from: '', body: '{{ parse.result.whatsapp_message }}', credentialId: '' }),
        sheetAppend('log', 1250, 100, 'Log lab notification', 'Lab notifications!A:F', ['{{ webhook.trigger.patient_name }}', '{{ webhook.trigger.test_name }}', '{{ webhook.trigger.doctor }}', 'Notified']),
      ],
      edges: [
        e('e1', 'webhook', 'ai'),
        e('e2', 'ai', 'parse'),
        e('e3', 'parse', 'approval'),
        e('e4', 'approval', 'email'),
        e('e5', 'approval', 'whatsapp'),
        e('e6', 'email', 'log'),
      ],
      variables: [],
    },
  },

  // #124 — Restaurant Table Reservation & Pre-Order Menu Link
  {
    id: 'restaurant-reservation-preorder',
    name: 'Reservation → pre-order menu link',
    description: 'Table reservation webhook → AI generates a confirmation message with a pre-order menu link → you approve → sends WhatsApp and email to the diner and logs the reservation.',
    category: 'Hospitality',
    premium: true,
    sampleInput: { diner_name: 'John', diner_email: 'john@x.com', diner_phone: '+15551234567', party_size: '4', reservation_time: '2026-11-20T19:00:00Z', table: 'T12', menu_link: 'https://menu.yoursite.com/preorder' },
    definition: {
      nodes: [
        n('webhook', 'webhook_trigger', 0, 100, { label: 'Reservation webhook', method: 'POST', path: 'reservation' }),
        n('ai', 'ai_agent', 250, 100, { label: 'Generate confirmation', provider: 'openai', model: 'gpt-4o-mini', systemPrompt: 'You are a restaurant reservation assistant. Write a warm confirmation message that includes the reservation details and a pre-order menu link. Reply with ONLY JSON: {"whatsapp_message": string, "email_subject": string, "email_body": string}.', userMessage: 'Diner: {{ webhook.trigger.diner_name }} ({{ webhook.trigger.diner_phone }}, {{ webhook.trigger.diner_email }})\nParty: {{ webhook.trigger.party_size }}\nTime: {{ webhook.trigger.reservation_time }}\nTable: {{ webhook.trigger.table }}\nMenu link: {{ webhook.trigger.menu_link }}', maxTokens: 250, temperature: 0.4, credentialId: '' }),
        n('parse', 'mapper', 500, 100, { label: 'Read confirmation', input: aiJson('ai'), mapping: '{"whatsapp_message": "whatsapp_message", "email_subject": "email_subject", "email_body": "email_body"}' }),
        n('approval', 'human_approval', 750, 100, { label: 'Approve confirmation', message: 'Reservation confirmation for {{ webhook.trigger.diner_name }} (party of {{ webhook.trigger.party_size }}, table {{ webhook.trigger.table }}):\n\nWhatsApp: {{ parse.result.whatsapp_message }}\n\nEmail: {{ parse.result.email_subject }}\n\nSend?', expiresInMinutes: 60 }),
        n('whatsapp', 'whatsapp_message', 1000, 0, { label: 'Send WhatsApp confirmation', to: '{{ webhook.trigger.diner_phone }}', from: '', body: '{{ parse.result.whatsapp_message }}', credentialId: '' }),
        n('email', 'gmail_send', 1000, 200, { label: 'Send email confirmation', to: '{{ webhook.trigger.diner_email }}', subject: '{{ parse.result.email_subject }}', body: '{{ parse.result.email_body }}', credentialId: '' }),
        sheetAppend('log', 1250, 100, 'Log reservation', 'Reservations!A:G', ['{{ webhook.trigger.diner_name }}', '{{ webhook.trigger.party_size }}', '{{ webhook.trigger.reservation_time }}', '{{ webhook.trigger.table }}', 'Confirmed']),
      ],
      edges: [
        e('e1', 'webhook', 'ai'),
        e('e2', 'ai', 'parse'),
        e('e3', 'parse', 'approval'),
        e('e4', 'approval', 'whatsapp'),
        e('e5', 'approval', 'email'),
        e('e6', 'whatsapp', 'log'),
      ],
      variables: [],
    },
  },
  {
    id: 'construction-daily-progress-report',
    name: 'Construction site → daily progress report',
    description: 'Site bot webhook (photos + the engineer\'s notes) → AI structures the day into Work completed, Materials used and Blockers → you approve → emails the report to stakeholders, WhatsApps the summary to the project owner and logs the day. Have the bot upload before 6 PM so the report lands the same evening; connect a document connector to the email step if you also need a branded PDF.',
    category: 'Construction',
    premium: true,
    sampleInput: { site_name: 'Lekki Towers Block B', engineer: 'Tunde', notes: 'Second floor slab poured and curing. Two cement pallets left. Waiting on the crane spare part.', photos: 'https://photos.example.com/lekki/day41-1.jpg, https://photos.example.com/lekki/day41-2.jpg', weather: 'Light rain in the afternoon' },
    definition: {
      nodes: [
        n('webhook', 'webhook_trigger', 0, 100, { label: 'Site progress webhook', method: 'POST', path: 'site-progress' }),
        n('ai', 'ai_agent', 250, 100, { label: 'Structure the day', provider: 'openai', model: 'gpt-4o-mini', systemPrompt: 'You are a site engineer\'s reporting assistant. Read one construction day\'s notes and photo links and structure them. EDIT THESE INSTRUCTIONS to match how your sites report.\n\n- work_completed: what was actually done today as short sentences. Use only what the notes and photos support; never invent progress.\n- materials_used: materials consumed or delivered today, with quantities where the notes give them.\n- blockers: anything stopping progress (weather, missing parts, approvals), or the exact word None.\n- report_body: a plain-text daily report for stakeholders: the site name as the header, then Work completed, Materials used, Blockers and Photo evidence listing the photo URLs.\n\nReply with ONLY JSON: {"work_completed": string, "materials_used": string, "blockers": string, "report_body": string}.', userMessage: 'Site: {{ webhook.trigger.site_name }}\nEngineer: {{ webhook.trigger.engineer }}\nWeather: {{ webhook.trigger.weather }}\nNotes: {{ webhook.trigger.notes }}\nPhotos:\n{{ webhook.trigger.photos }}', maxTokens: 700, temperature: 0.3, credentialId: '' }),
        n('parse', 'mapper', 500, 100, { label: 'Read the report', input: aiJson('ai'), mapping: '{"work_completed": "work_completed", "materials_used": "materials_used", "blockers": "blockers", "report_body": "report_body"}' }),
        n('approval', 'human_approval', 750, 100, { label: 'Approve the daily report', message: 'Daily progress report for {{ webhook.trigger.site_name }} (by {{ webhook.trigger.engineer }}):\n\nWork completed: {{ parse.result.work_completed }}\nMaterials used: {{ parse.result.materials_used }}\nBlockers: {{ parse.result.blockers }}\n\nSend to stakeholders?', expiresInMinutes: 60 }),
        n('email', 'gmail_send', 1000, 0, { label: 'Email the report', to: '', subject: 'Daily progress — {{ webhook.trigger.site_name }}', body: '{{ parse.result.report_body }}', credentialId: '' }),
        n('whatsapp', 'whatsapp_message', 1000, 200, { label: 'WhatsApp the owner summary', to: '', from: '', body: '{{ webhook.trigger.site_name }} daily update:\n{{ parse.result.work_completed }}\nBlockers: {{ parse.result.blockers }}', credentialId: '' }),
        sheetAppend('log', 1250, 100, 'Log the day', 'Site progress!A:F', ['{{ webhook.trigger.site_name }}', '{{ webhook.trigger.engineer }}', '{{ parse.result.work_completed }}', '{{ parse.result.materials_used }}', '{{ parse.result.blockers }}', 'Report sent']),
      ],
      edges: [
        e('e1', 'webhook', 'ai'),
        e('e2', 'ai', 'parse'),
        e('e3', 'parse', 'approval'),
        e('e4', 'approval', 'email'),
        e('e5', 'approval', 'whatsapp'),
        e('e6', 'whatsapp', 'log'),
      ],
      variables: [],
    },
  },
  {
    id: 'weekly-client-ads-kpi-report',
    name: 'Weekly client → ads KPI report',
    description: 'Friday manual run (schedule the workflow for 4 PM) → reads your ads sheet (one row per channel and campaign for this week and last) → AI compares week over week, names the top campaign and writes a 3-sentence executive summary → you approve → emails the report to the client, posts the summary in their Slack channel and logs the send.',
    category: 'Marketing',
    premium: true,
    sampleInput: { client_name: 'Acme Retail', client_email: 'marketing@acme.com', slack_channel: '#acme-updates', week_label: 'Week 47' },
    definition: {
      nodes: [
        n('start', 'manual_trigger', 0, 100, { label: 'Run Friday 4 PM (schedule this workflow)' }),
        sheetRead('metrics', 250, 100, 'Read this and last week\'s ads metrics', 'Ads metrics!A1:H400', 400),
        n('ai', 'ai_agent', 500, 100, { label: 'Compare week over week', provider: 'openai', model: 'gpt-4o-mini', systemPrompt: 'You are a performance-marketing analyst writing for a client. EDIT THESE INSTRUCTIONS to match your reporting style.\n\n- The rows are weekly ads metrics with a week label, channel, campaign, spend, impressions, clicks, conversions and revenue. The input says which week is being reported.\n- Compare the reported week to the previous week: total spend, conversions and revenue, and what changed. Use only the rows given and 0-safe arithmetic.\n- top_campaign: the single best campaign this week by conversions or revenue, with its numbers.\n- spend_change: total spend this week versus last week, for example "up 12% (450 to 505 USD)".\n- executive_summary: exactly 3 sentences a busy owner can act on.\n- report_body: the full client-facing report: header with the client name and week, then one line per channel, the top campaign, the week-over-week changes and 2 recommended next steps. Plain text only.\n\nReply with ONLY JSON: {"executive_summary": string, "top_campaign": string, "spend_change": string, "report_body": string}.', userMessage: 'Client: {{ start.trigger.client_name }}\nWeek to report: {{ start.trigger.week_label }}\nMetrics rows:\n{{ metrics.records }}', maxTokens: 900, temperature: 0.3, credentialId: '' }),
        n('parse', 'mapper', 750, 100, { label: 'Read the report', input: aiJson('ai'), mapping: '{"executive_summary": "executive_summary", "top_campaign": "top_campaign", "spend_change": "spend_change", "report_body": "report_body"}' }),
        n('approval', 'human_approval', 1000, 100, { label: 'Approve the client report', message: 'Ads report for {{ start.trigger.client_name }} ({{ start.trigger.week_label }}):\n\n{{ parse.result.executive_summary }}\n\nTop campaign: {{ parse.result.top_campaign }}\nSpend: {{ parse.result.spend_change }}\n\nEmail {{ start.trigger.client_email }} and post to {{ start.trigger.slack_channel }}?', expiresInMinutes: 60 }),
        n('email', 'gmail_send', 1250, 0, { label: 'Email the client', to: '{{ start.trigger.client_email }}', subject: 'Your weekly ads report — {{ start.trigger.week_label }}', body: '{{ parse.result.report_body }}', credentialId: '' }),
        n('slack', 'slack_message', 1250, 200, { label: 'Post in the client channel', channel: '{{ start.trigger.slack_channel }}', text: '{{ parse.result.executive_summary }}', credentialId: '' }),
        sheetAppend('log', 1500, 100, 'Log the send', 'Client reports!A:E', ['{{ start.trigger.client_name }}', '{{ start.trigger.week_label }}', '{{ parse.result.top_campaign }}', '{{ parse.result.spend_change }}', 'Sent']),
      ],
      edges: [
        e('e1', 'start', 'metrics'),
        e('e2', 'metrics', 'ai'),
        e('e3', 'ai', 'parse'),
        e('e4', 'parse', 'approval'),
        e('e5', 'approval', 'email'),
        e('e6', 'approval', 'slack'),
        e('e7', 'email', 'log'),
      ],
      variables: [],
    },
  },
  {
    id: 'cold-chain-temperature-breach-escalation',
    name: 'Cold-chain breach → supervisor alert + escalation',
    description: 'IoT temperature webhook (over the limit for 10+ minutes) → urgent WhatsApp alert to the supervisor → 5-minute delay → the sensor API is re-checked over HTTP → AI judges whether the breach persists → if it does, you approve escalating to the operations director (WhatsApp + Slack); either way the outcome is logged in your sheet.',
    category: 'Logistics',
    premium: true,
    sampleInput: { sensor_id: 'CC-WH-07', location: 'Cold store A, rack 3', current_temp: '9.4', max_limit: '8', breach_minutes: '12', supervisor_phone: '+2348012345678', sensor_url: 'https://sensors.example.com/api/readings/CC-WH-07' },
    definition: {
      nodes: [
        n('webhook', 'webhook_trigger', 0, 100, { label: 'Temperature breach webhook', method: 'POST', path: 'temp-breach' }),
        n('format', 'set_variable', 250, 100, { label: 'Format the alert', variableName: 'alert_text', value: 'COLD CHAIN BREACH: {{ webhook.trigger.location }} is at {{ webhook.trigger.current_temp }}C (limit {{ webhook.trigger.max_limit }}C) for {{ webhook.trigger.breach_minutes }} minutes.' }),
        n('approval-supervisor', 'human_approval', 500, 100, { label: 'Approve supervisor alert', message: 'Breach at {{ webhook.trigger.location }} ({{ webhook.trigger.current_temp }}C, limit {{ webhook.trigger.max_limit }}C, {{ webhook.trigger.breach_minutes }} min).\n\nSend the urgent WhatsApp to the supervisor now?', expiresInMinutes: 5 }),
        n('wa-supervisor', 'whatsapp_message', 750, 100, { label: 'Alert the supervisor', to: '{{ webhook.trigger.supervisor_phone }}', from: '', body: '{{ format.value }}', credentialId: '' }),
        n('delay', 'delay', 1000, 100, { label: 'Wait 5 minutes', seconds: 300 }),
        n('recheck', 'http_request', 1250, 100, { label: 'Re-check the sensor', method: 'GET', url: '{{ webhook.trigger.sensor_url }}', headers: {}, body: '' }),
        n('ai-judge', 'ai_agent', 1500, 100, { label: 'Judge the fresh reading', provider: 'openai', model: 'gpt-4o-mini', systemPrompt: 'You monitor cold-chain safety. Compare the fresh sensor reading against the limit and decide. EDIT THESE INSTRUCTIONS if your sensors report differently.\n\n- still_breaching: true only if the fresh reading is above the limit, or the sensor failed to answer.\n- reading: the fresh reading exactly as reported, or unknown.\n- advice: one sentence for the operations team.\n\nReply with ONLY JSON: {"still_breaching": boolean, "reading": string, "advice": string}.', userMessage: 'Location: {{ webhook.trigger.location }}\nLimit: {{ webhook.trigger.max_limit }}C\nReading at the original alert: {{ webhook.trigger.current_temp }}C\nFresh sensor data:\n{{ recheck.data }}', maxTokens: 150, temperature: 0, credentialId: '' }),
        n('parse', 'mapper', 1750, 100, { label: 'Read the verdict', input: aiJson('ai-judge'), mapping: '{"still_breaching": "still_breaching", "reading": "reading", "advice": "advice"}' }),
        n('cond', 'condition', 2000, 100, { label: 'Breach persists?', condition: 'String($["parse"].result.still_breaching) === \'true\'' }),
        n('approval-escalate', 'human_approval', 2250, 0, { label: 'Approve director escalation', message: 'Breach STILL active at {{ webhook.trigger.location }}: {{ parse.result.reading }}C (limit {{ webhook.trigger.max_limit }}C).\n{{ parse.result.advice }}\n\nEscalate to the operations director (WhatsApp + #operations)?', expiresInMinutes: 5 }),
        n('wa-director', 'whatsapp_message', 2500, -100, { label: 'Escalate to the director', to: '', from: '', body: 'ESCALATION: cold-chain breach persists at {{ webhook.trigger.location }} — {{ parse.result.reading }}C (limit {{ webhook.trigger.max_limit }}C). {{ parse.result.advice }}', credentialId: '' }),
        n('slack', 'slack_message', 2500, 0, { label: 'Post in #operations', channel: '#operations', text: 'Cold-chain escalation at {{ webhook.trigger.location }}: {{ parse.result.reading }}C (limit {{ webhook.trigger.max_limit }}C). {{ parse.result.advice }}', credentialId: '' }),
        n('approval-close', 'human_approval', 2250, 300, { label: 'Confirm recovery', message: 'Fresh reading {{ parse.result.reading }}C is back under {{ webhook.trigger.max_limit }}C at {{ webhook.trigger.location }}.\n\nConfirm and log the recovery?', expiresInMinutes: 30 }),
        sheetAppend('log', 2750, 100, 'Log the outcome', 'Cold chain!A:G', ['{{ webhook.trigger.sensor_id }}', '{{ webhook.trigger.location }}', '{{ webhook.trigger.current_temp }}', '{{ parse.result.reading }}', '{{ webhook.trigger.breach_minutes }}', '{{ parse.result.advice }}', 'Logged']),
      ],
      edges: [
        e('e1', 'webhook', 'format'),
        e('e2', 'format', 'approval-supervisor'),
        e('e3', 'approval-supervisor', 'wa-supervisor'),
        e('e4', 'wa-supervisor', 'delay'),
        e('e5', 'delay', 'recheck'),
        e('e6', 'recheck', 'ai-judge'),
        e('e7', 'ai-judge', 'parse'),
        e('e8', 'parse', 'cond'),
        e('e9', 'cond', 'approval-escalate', 'true'),
        e('e10', 'approval-escalate', 'wa-director'),
        e('e11', 'approval-escalate', 'slack'),
        e('e12', 'cond', 'approval-close', 'false'),
        e('e13', 'slack', 'log'),
        e('e14', 'approval-close', 'log'),
      ],
      variables: [],
    },
  },

  // Batch 2 spec #11 — Abandoned Cart WhatsApp Recovery, the delayed /
  // value-gated / unique-code variant. Mechanically distinct from the two
  // abandoned-cart templates that already existed: starter #31
  // abandoned-cart-whatsapp-recovery and premium abandoned-cart-recovery
  // both message immediately using a FIXED code read from the user's Offer
  // sheet; this one waits 45 minutes first, re-checks the store's
  // order-status URL and stops when the customer already paid, only fires
  // above the offer floor (₦50,000 for NGN stores, $50 otherwise), builds
  // its own unique single-use 10% code per cart, and hands back a 1-click
  // checkout link with the code applied.
  {
    id: 'high-value-cart-rescue',
    name: 'High-value cart rescue (45-min WhatsApp, unique code)',
    description: 'Shopify/WooCommerce cart-abandoned webhook → waits 45 minutes → checks your order-status URL and stops if the customer already paid → carts above ₦50,000 (or $50) only → builds a unique single-use 10% code → you approve → sends a WhatsApp with the cart summary, product link and a 1-click checkout URL with the code applied, then logs it. Configure the code as single-use in your store admin.',
    category: 'E-commerce',
    premium: true,
    sampleInput: { email: 'ana@example.com', phone: '+2348012345678', first_name: 'Ana', cart_id: '8F3A91', cart_value: 63500, currency: 'NGN', checkout_url: 'https://store.example.com/cart/8f3a91', order_status_url: 'https://store.example.com/orders/8f3a91/status.json', item_summary: '2 × Trail shoes, 1 × Rain jacket', image_url: 'https://cdn.example.com/trail-shoes.jpg' },
    definition: {
      nodes: [
        n('webhook', 'webhook_trigger', 0, 100, { label: 'Cart abandoned webhook (Shopify / WooCommerce)', method: 'POST', path: 'cart-rescue-45m' }),
        n('wait', 'delay', 250, 100, { label: 'Wait 45 minutes (recovery window)', seconds: 2700 }),
        n('order-check', 'http_request', 500, 100, { label: 'Did they pay meanwhile? (order-status check)', method: 'GET', url: '{{ webhook.trigger.order_status_url }}', headers: {}, body: '' }),
        n('gate', 'condition', 750, 100, { label: 'Still unpaid and above the offer floor?', condition: 'String($["order-check"].data.status || \'\') !== \'completed\' && Number($["webhook"].trigger.cart_value || 0) > (String($["webhook"].trigger.currency || \'NGN\') === \'NGN\' ? 50000 : 50)' }),
        n('code', 'set_variable', 1000, 100, { label: 'Build the unique 10% code', variableName: 'discount_code', value: 'SAVE10-{{ webhook.trigger.cart_id }}' }),
        n('compose', 'set_variable', 1250, 100, { label: 'Compose the recovery message', variableName: 'message', value: 'Hi {{ webhook.trigger.first_name }}! Your cart is still saved: {{ webhook.trigger.item_summary }}. A look at what you picked: {{ webhook.trigger.image_url }}. Here is 10% off, single-use, valid for 24 hours: {{ code.value }}. Finish in one click: {{ webhook.trigger.checkout_url }}?discount={{ code.value }}' }),
        n('approve', 'human_approval', 1500, 100, { label: 'Approve the rescue send', message: 'Send the cart rescue to {{ webhook.trigger.phone }}?\n\nCart: {{ webhook.trigger.item_summary }} ({{ webhook.trigger.currency }} {{ webhook.trigger.cart_value }})\nUnique code: {{ code.value }}\n\n{{ compose.value }}', expiresInMinutes: 60 }),
        n('send', 'whatsapp_message', 1750, 100, { label: 'Send WhatsApp rescue', to: '{{ webhook.trigger.phone }}', from: '', body: '{{ compose.value }}', credentialId: '' }),
        sheetAppend('log', 2000, 100, 'Log the rescue', 'Cart rescue!A:E', ['{{ webhook.trigger.email }}', '{{ webhook.trigger.phone }}', '{{ code.value }}', '{{ webhook.trigger.cart_value }}', 'Sent']),
      ],
      edges: [
        e('e1', 'webhook', 'wait'),
        e('e2', 'wait', 'order-check'),
        e('e3', 'order-check', 'gate'),
        e('e4', 'gate', 'code', 'true'),
        e('e5', 'code', 'compose'),
        e('e6', 'compose', 'approve'),
        e('e7', 'approve', 'send'),
        e('e8', 'send', 'log'),
      ],
      variables: [],
    },
  },

  // ── Batch 2 gap-builds: the five specs whose defining mechanics were NOT
  //    covered by the templates the earlier library batch skipped as
  //    "already exist". Each is a spec-faithful variant with a distinct id
  //    so nothing is duplicated. ──────────────────────────────────────────

  // Batch 2 spec #14 — Post-Delivery 5-Star Review & Negative Feedback Filter.
  // The skipped post-delivery-review-request only emails a generic review
  // request: no rating poll, no 4/5 vs 1/2/3 router, no support escalation.
  // This variant is the routing brain: it starts from the rating your
  // WhatsApp/SMS poll collected (the poll itself is one WhatsApp node or your
  // provider's poll feature), then 4-5 stars get the public review link while
  // 1-3 stars never see it — they get an apology, a priority support ticket
  // and a manager alert instead.
  {
    id: 'delivery-rating-router',
    name: 'Delivery rating → review link or support ticket',
    description: 'Rating webhook from your post-delivery poll → 4-5 stars: you approve, then a thank-you WhatsApp plus an email with the public Google/Trustpilot review link → 1-3 stars: the review link is withheld — you approve, then an apology WhatsApp, a priority row in your Support tickets sheet and an alert to the support manager in Slack. Both outcomes are logged.',
    category: 'E-commerce',
    premium: true,
    sampleInput: { order_id: '#2041', customer_name: 'Ana', customer_email: 'ana@x.com', customer_phone: '+2348012345678', items: 'Trail shoes, Rain jacket', rating: '5', review_url: 'https://g.page/r/your-store/review', support_slack: '#customer-support' },
    definition: {
      nodes: [
        n('webhook', 'webhook_trigger', 0, 100, { label: 'Rating received (from your delivery poll)', method: 'POST', path: 'delivery-rating' }),
        n('cond', 'condition', 250, 100, { label: '4 or 5 stars?', condition: 'Number($["webhook"].trigger.rating || 0) >= 4' }),
        n('approve-happy', 'human_approval', 500, 0, { label: 'Approve thank-you + public review invite', message: '{{ webhook.trigger.customer_name }} rated order {{ webhook.trigger.order_id }} {{ webhook.trigger.rating }}/5.\n\nSend the thank-you WhatsApp and the public review invitation ({{ webhook.trigger.review_url }})?', expiresInMinutes: 60 }),
        n('wa-thanks', 'whatsapp_message', 750, 0, { label: 'WhatsApp thank-you', to: '{{ webhook.trigger.customer_phone }}', from: '', body: 'Thank you, {{ webhook.trigger.customer_name }}! We are glad you love your order ({{ webhook.trigger.items }}). Would you share that with other shoppers? It takes one minute: {{ webhook.trigger.review_url }}', credentialId: '' }),
        n('email-review', 'gmail_send', 750, 200, { label: 'Email the review link', to: '{{ webhook.trigger.customer_email }}', subject: 'Thank you for your {{ webhook.trigger.rating }}-star review!', body: 'Hi {{ webhook.trigger.customer_name }},\n\nThank you for rating your order {{ webhook.trigger.order_id }} {{ webhook.trigger.rating }}/5. If you have one more minute, a public review helps other shoppers a lot: {{ webhook.trigger.review_url }}\n\nThank you for shopping with us!', credentialId: '' }),
        sheetAppend('log-happy', 1000, 100, 'Log the public review invite', 'Review requests!A:D', ['{{ webhook.trigger.order_id }}', '{{ webhook.trigger.customer_name }}', '{{ webhook.trigger.rating }}', 'Public review link sent']),
        n('approve-fix', 'human_approval', 500, 400, { label: 'Approve recovery outreach', message: '{{ webhook.trigger.customer_name }} rated order {{ webhook.trigger.order_id }} only {{ webhook.trigger.rating }}/5 ({{ webhook.trigger.items }}).\n\nSend the apology WhatsApp, open a priority support ticket and alert {{ webhook.trigger.support_slack }}? The public review link is NOT sent.', expiresInMinutes: 30 }),
        n('wa-apology', 'whatsapp_message', 750, 400, { label: 'WhatsApp apology', to: '{{ webhook.trigger.customer_phone }}', from: '', body: 'Hi {{ webhook.trigger.customer_name }}, thank you for the honest feedback on order {{ webhook.trigger.order_id }}. We are sorry it was not a {{ webhook.trigger.rating }}/5 experience — our support team will reach out shortly to make it right.', credentialId: '' }),
        sheetAppend('ticket', 750, 600, 'Open priority support ticket', 'Support tickets!A:E', ['{{ webhook.trigger.order_id }}', '{{ webhook.trigger.customer_name }}', 'Rating {{ webhook.trigger.rating }}/5', '{{ webhook.trigger.items }}', 'Priority — reach out today']),
        n('slack-alert', 'slack_message', 750, 800, { label: 'Alert the support manager', channel: '{{ webhook.trigger.support_slack }}', text: 'LOW RATING: order {{ webhook.trigger.order_id }} from {{ webhook.trigger.customer_name }} scored {{ webhook.trigger.rating }}/5 ({{ webhook.trigger.items }}). Priority ticket opened; public review link withheld.', credentialId: '' }),
        sheetAppend('log-fix', 1000, 600, 'Log the support escalation', 'Review requests!A:D', ['{{ webhook.trigger.order_id }}', '{{ webhook.trigger.customer_name }}', '{{ webhook.trigger.rating }}', 'Support ticket opened, review link withheld']),
      ],
      edges: [
        e('e1', 'webhook', 'cond'),
        e('e2', 'cond', 'approve-happy', 'true'),
        e('e3', 'approve-happy', 'wa-thanks'),
        e('e4', 'approve-happy', 'email-review'),
        e('e5', 'wa-thanks', 'log-happy'),
        e('e6', 'email-review', 'log-happy'),
        e('e7', 'cond', 'approve-fix', 'false'),
        e('e8', 'approve-fix', 'wa-apology'),
        e('e9', 'approve-fix', 'ticket'),
        e('e10', 'approve-fix', 'slack-alert'),
        e('e11', 'wa-apology', 'log-fix'),
        e('e12', 'ticket', 'log-fix'),
        e('e13', 'slack-alert', 'log-fix'),
      ],
      variables: [],
    },
  },

  // Batch 2 spec #15 — High-Value Bank Transfer Fraud & 2FA Approval.
  // The skipped high-value-transfer-fraud-alert runs EVERY transfer through
  // AI risk scoring and an alert; it has no whitelist lookup and no
  // auto-clear path. This variant is the deterministic gate from the spec:
  // recipients on your pre-approved vendor whitelist are auto-cleared to
  // your ledger sheet with no human ping, while anything unrecognized is
  // placed on hold until the finance director approves (a rejection keeps
  // the payout on hold, and the approval record itself is that audit
  // trail). LaylaFlow never touches the funds — the release happens in your
  // banking system; this workflow gates and records the decision.
  {
    id: 'transfer-whitelist-gate',
    name: 'Payout → whitelist gate (auto-clear or director hold)',
    description: 'Payout-initiated webhook → checks the recipient account against your pre-approved Vendor whitelist sheet (or a preapproved=true flag your own system computed) → whitelisted: the clearance is written straight to your Transfer ledger sheet, no human ping → new/unrecognized: the payout is held until the finance director approves; on approval an audit row and a #finance-ops Slack notice record who released it, and a rejected approval keeps the hold (the approval record is the audit trail).',
    category: 'Enterprise',
    premium: true,
    sampleInput: { payout_id: 'PO-2026-118', amount: '12500', currency: 'USD', vendor: 'Acme Logistics Ltd', to_account: '0123456789', to_bank: 'GTBank', declared_by: 'ops-api', finance_slack: '#finance-ops' },
    definition: {
      nodes: [
        n('webhook', 'webhook_trigger', 0, 100, { label: 'Payout initiated webhook', method: 'POST', path: 'payout-initiated' }),
        sheetRead('whitelist', 250, 100, 'Read the pre-approved vendor whitelist', 'Vendor whitelist!A1:C2000', 2000),
        n('cond', 'condition', 500, 100, { label: 'Recipient on the whitelist?', condition: '($["whitelist"].records || []).some(r => String(r.account || r.value) === String($["webhook"].trigger.to_account || \'\')) || String($["webhook"].trigger.preapproved) === \'true\'' }),
        sheetAppend('ledger', 750, 0, 'Log the auto-cleared payout to your ledger', 'Transfer ledger!A:F', ['{{ webhook.trigger.payout_id }}', '{{ webhook.trigger.vendor }}', '{{ webhook.trigger.to_account }}', '{{ webhook.trigger.amount }} {{ webhook.trigger.currency }}', 'Auto-cleared on whitelist', '{{ webhook.trigger.declared_by }}']),
        n('approve', 'human_approval', 750, 400, { label: 'Finance director decision — approve or block', message: 'UNRECOGNIZED PAYOUT ON HOLD:\n\n{{ webhook.trigger.payout_id }} — {{ webhook.trigger.amount }} {{ webhook.trigger.currency }}\nTo: {{ webhook.trigger.vendor }} ({{ webhook.trigger.to_account }}, {{ webhook.trigger.to_bank }})\nDeclared by: {{ webhook.trigger.declared_by }}\n\nApproving releases the payout in your banking system and writes the audit row + Slack notice. Rejecting keeps the payout on hold; the approval record itself is the audit trail.', expiresInMinutes: 60 }),
        n('slack', 'slack_message', 1000, 400, { label: 'Post the release notice in #finance-ops', channel: '{{ webhook.trigger.finance_slack }}', text: 'PAYOUT APPROVED: {{ webhook.trigger.payout_id }} — {{ webhook.trigger.amount }} {{ webhook.trigger.currency }} to {{ webhook.trigger.vendor }} ({{ webhook.trigger.to_account }}) released by the finance director via LaylaFlow approval.', credentialId: '' }),
        sheetAppend('audit', 1000, 600, 'Write the audit row', 'Transfer ledger!A:F', ['{{ webhook.trigger.payout_id }}', '{{ webhook.trigger.vendor }}', '{{ webhook.trigger.to_account }}', '{{ webhook.trigger.amount }} {{ webhook.trigger.currency }}', 'Director approved via LaylaFlow', '{{ webhook.trigger.declared_by }}']),
      ],
      edges: [
        e('e1', 'webhook', 'whitelist'),
        e('e2', 'whitelist', 'cond'),
        e('e3', 'cond', 'ledger', 'true'),
        e('e4', 'cond', 'approve', 'false'),
        e('e5', 'approve', 'slack'),
        e('e6', 'approve', 'audit'),
      ],
      variables: [],
    },
  },

  // Batch 2 spec #17 — Property Portal Inquiry to 24/7 Viewing Scheduler.
  // The skipped property-inquiry-viewing-scheduler offers a viewing for
  // every inquiry: no availability lookup and no sold-branch. This variant
  // checks your Listings sheet first: an available property gets the
  // brochure and your inspection slots, while a sold/rented one never gets
  // a false offer — the buyer gets the two most similar available listings
  // in the same neighborhood instead.
  {
    id: 'property-availability-router',
    name: 'Property inquiry → availability router (brochure or similar)',
    description: 'Property inquiry webhook → reads your Listings sheet → AI checks whether the requested reference is still Available and, when it is not, picks the two most similar available listings in the same area and price band → available: you approve, then the buyer gets a WhatsApp with the brochure link and your inspection slots → sold/rented: you approve, then the buyer gets the two recommended alternatives instead. Every inquiry is logged.',
    category: 'Real Estate',
    premium: true,
    sampleInput: { inquirer_name: 'John', inquirer_phone: '+2348012345678', property_ref: 'LKK-102', budget: '2,500,000 NGN / year', brochure_url: 'https://cdn.example.com/brochures/LKK-102.pdf', slots: 'Tue 10am, Wed 2pm, Sat 11am' },
    definition: {
      nodes: [
        n('webhook', 'webhook_trigger', 0, 100, { label: 'Property inquiry webhook', method: 'POST', path: 'property-inquiry-availability' }),
        sheetRead('listings', 250, 100, 'Read your Listings sheet', 'Listings!A1:H500', 500),
        n('ai', 'ai_agent', 500, 100, { label: 'Check availability + pick alternatives', provider: 'openai', model: 'gpt-4o-mini', systemPrompt: 'You are a rental agent\'s assistant. Read the inquiry and the listings rows. EDIT THESE INSTRUCTIONS to match your sheet columns.\n\n- Decide whether the requested property reference is still available: its status column must say Available. If the reference is missing from the rows, treat it as NOT available.\n- If it IS available: message is a short warm WhatsApp text offering the brochure link and the inspection slots, exactly as given. recommendations is the empty string.\n- If it is NOT available: pick the 2 most similar AVAILABLE listings — same neighborhood, price within the stated budget — and message is a short WhatsApp text recommending them by title and price. recommendations names the two picks with their prices.\n- Never invent listings that are not in the rows.\n\nReply with ONLY JSON: {"available": boolean, "recommendations": string, "message": string}.', userMessage: 'Inquiry: {{ webhook.trigger.inquirer_name }} asked about {{ webhook.trigger.property_ref }} (budget {{ webhook.trigger.budget }}).\nBrochure: {{ webhook.trigger.brochure_url }}\nInspection slots: {{ webhook.trigger.slots }}\nListings rows:\n{{ listings.records }}', maxTokens: 300, temperature: 0.2, credentialId: '' }),
        n('parse', 'mapper', 750, 100, { label: 'Read the verdict', input: aiJson('ai'), mapping: '{"available": "available", "recommendations": "recommendations", "message": "message"}' }),
        n('cond', 'condition', 1000, 100, { label: 'Property still available?', condition: 'String($["parse"].result.available) === \'true\'' }),
        n('approve-va', 'human_approval', 1250, 0, { label: 'Approve brochure + viewing offer', message: '{{ webhook.trigger.property_ref }} IS available. Send {{ webhook.trigger.inquirer_name }} the brochure and the inspection slots?\n\n{{ parse.result.message }}', expiresInMinutes: 120 }),
        n('wa-va', 'whatsapp_message', 1500, 0, { label: 'WhatsApp brochure + slots', to: '{{ webhook.trigger.inquirer_phone }}', from: '', body: '{{ parse.result.message }}', credentialId: '' }),
        sheetAppend('log-va', 1750, 0, 'Log the viewing offer', 'Property inquiries!A:E', ['{{ webhook.trigger.inquirer_name }}', '{{ webhook.trigger.property_ref }}', '{{ webhook.trigger.budget }}', 'Available', 'Brochure + slots sent']),
        n('approve-alt', 'human_approval', 1250, 400, { label: 'Approve similar-listing recommendations', message: '{{ webhook.trigger.property_ref }} is NOT available. Send {{ webhook.trigger.inquirer_name }} the two alternatives?\n\n{{ parse.result.recommendations }}\n\n{{ parse.result.message }}', expiresInMinutes: 120 }),
        n('wa-alt', 'whatsapp_message', 1500, 400, { label: 'WhatsApp the alternatives', to: '{{ webhook.trigger.inquirer_phone }}', from: '', body: '{{ parse.result.message }}', credentialId: '' }),
        sheetAppend('log-alt', 1750, 400, 'Log the alternatives', 'Property inquiries!A:E', ['{{ webhook.trigger.inquirer_name }}', '{{ webhook.trigger.property_ref }}', '{{ webhook.trigger.budget }}', 'Sold/rented', '{{ parse.result.recommendations }}']),
      ],
      edges: [
        e('e1', 'webhook', 'listings'),
        e('e2', 'listings', 'ai'),
        e('e3', 'ai', 'parse'),
        e('e4', 'parse', 'cond'),
        e('e5', 'cond', 'approve-va', 'true'),
        e('e6', 'approve-va', 'wa-va'),
        e('e7', 'wa-va', 'log-va'),
        e('e8', 'cond', 'approve-alt', 'false'),
        e('e9', 'approve-alt', 'wa-alt'),
        e('e10', 'wa-alt', 'log-alt'),
      ],
      variables: [],
    },
  },

  // Batch 2 spec #20 — Court Hearing & Statutory Filing Deadline Countdown.
  // The skipped court-filing-deadline-countdown assumes the webhook already
  // supplies days_remaining and only posts an alert: no date arithmetic and
  // no calendar. This variant computes the 14/7/2-day filing milestones
  // from the hearing date, creates three calendar holds for counsel, and
  // emails the court-process checklist. Spot-check the AI-computed dates
  // on the approval card before sending.
  {
    id: 'court-milestone-calendar',
    name: 'Court hearing → 14/7/2-day milestone calendar',
    description: 'New hearing date webhook → AI computes the filing-preparation milestones at hearing date minus 14, 7 and 2 days, each with a one-line goal → you approve (the card shows all three computed dates to verify) → creates three calendar holds and emails the counsel checklist of required court processes. Schedule a follow-up run of the countdown webhook per case if you also want reminders as each milestone approaches.',
    category: 'Legal',
    premium: true,
    sampleInput: { case_name: 'Acme Corp v. Beta Inc', hearing_date: '2026-12-15', hearing_time: '09:00', filing_type: 'Respondent Brief', counsel_email: 'jane@lawfirm.com', checklist: 'File respondent brief at the registry; serve copies on all parties; confirm witness availability' },
    definition: {
      nodes: [
        n('webhook', 'webhook_trigger', 0, 100, { label: 'Hearing date webhook (case management)', method: 'POST', path: 'hearing-scheduled' }),
        n('ai', 'ai_agent', 250, 100, { label: 'Compute 14/7/2-day milestones', provider: 'openai', model: 'gpt-4o-mini', systemPrompt: 'You are a litigation support assistant. Given a hearing date in YYYY-MM-DD, compute three filing-preparation milestone dates: hearing date minus 14 days, minus 7 days and minus 2 days. Return each as YYYY-MM-DD with a one-line goal for that milestone tied to the filing type. Then write email_body: a short plain-text checklist email for the lead counsel listing the three milestone dates with their goals and the required court processes given. Use only the data given; if the hearing date cannot be parsed, say so in every goal field. Reply with ONLY JSON: {"milestone_14": string, "goal_14": string, "milestone_7": string, "goal_7": string, "milestone_2": string, "goal_2": string, "email_body": string}.', userMessage: 'Case: {{ webhook.trigger.case_name }}\nHearing date: {{ webhook.trigger.hearing_date }} at {{ webhook.trigger.hearing_time }}\nFiling type: {{ webhook.trigger.filing_type }}\nRequired processes: {{ webhook.trigger.checklist }}', maxTokens: 400, temperature: 0, credentialId: '' }),
        n('parse', 'mapper', 500, 100, { label: 'Read the milestones', input: aiJson('ai'), mapping: '{"milestone_14": "milestone_14", "goal_14": "goal_14", "milestone_7": "milestone_7", "goal_7": "goal_7", "milestone_2": "milestone_2", "goal_2": "goal_2", "email_body": "email_body"}' }),
        n('approve', 'human_approval', 750, 100, { label: 'Verify the dates, then approve', message: 'Milestones for {{ webhook.trigger.case_name }} (hearing {{ webhook.trigger.hearing_date }}):\n\n−14 days: {{ parse.result.milestone_14 }} — {{ parse.result.goal_14 }}\n−7 days: {{ parse.result.milestone_7 }} — {{ parse.result.goal_7 }}\n−2 days: {{ parse.result.milestone_2 }} — {{ parse.result.goal_2 }}\n\nCheck the computed dates, then create the three calendar holds and email the checklist?', expiresInMinutes: 240 }),
        n('cal-14', 'calendar_event', 1000, 0, { label: 'Calendar hold: −14 days', credentialId: '', title: '{{ webhook.trigger.case_name }}: {{ parse.result.goal_14 }}', start: '{{ parse.result.milestone_14 }}T09:00:00', end: '{{ parse.result.milestone_14 }}T10:00:00', description: '14 days before the {{ webhook.trigger.filing_type }} hearing on {{ webhook.trigger.hearing_date }}. Attach attendees (lead counsel + paralegal) in Google Calendar.', addMeet: false, sendInvites: false }),
        n('cal-7', 'calendar_event', 1000, 200, { label: 'Calendar hold: −7 days', credentialId: '', title: '{{ webhook.trigger.case_name }}: {{ parse.result.goal_7 }}', start: '{{ parse.result.milestone_7 }}T09:00:00', end: '{{ parse.result.milestone_7 }}T10:00:00', description: '7 days before the {{ webhook.trigger.filing_type }} hearing on {{ webhook.trigger.hearing_date }}. Attach attendees (lead counsel + paralegal) in Google Calendar.', addMeet: false, sendInvites: false }),
        n('cal-2', 'calendar_event', 1000, 400, { label: 'Calendar hold: −2 days', credentialId: '', title: '{{ webhook.trigger.case_name }}: {{ parse.result.goal_2 }}', start: '{{ parse.result.milestone_2 }}T09:00:00', end: '{{ parse.result.milestone_2 }}T10:00:00', description: '2 days before the {{ webhook.trigger.filing_type }} hearing on {{ webhook.trigger.hearing_date }}. Attach attendees (lead counsel + paralegal) in Google Calendar.', addMeet: false, sendInvites: false }),
        n('email', 'gmail_send', 1250, 100, { label: 'Email the checklist to counsel', to: '{{ webhook.trigger.counsel_email }}', subject: 'Filing milestones for {{ webhook.trigger.case_name }} (hearing {{ webhook.trigger.hearing_date }})', body: '{{ parse.result.email_body }}', credentialId: '' }),
        sheetAppend('log', 1500, 100, 'Log the milestones', 'Legal milestones!A:E', ['{{ webhook.trigger.case_name }}', '{{ webhook.trigger.hearing_date }}', '{{ webhook.trigger.filing_type }}', '{{ parse.result.milestone_2 }}', 'Calendar + checklist sent']),
      ],
      edges: [
        e('e1', 'webhook', 'ai'),
        e('e2', 'ai', 'parse'),
        e('e3', 'parse', 'approve'),
        e('e4', 'approve', 'cal-14'),
        e('e5', 'approve', 'cal-7'),
        e('e6', 'approve', 'cal-2'),
        e('e7', 'approve', 'email'),
        e('e8', 'email', 'log'),
      ],
      variables: [],
    },
  },

  // Batch 2 spec #23 — New SaaS Trial User 24-Hour Activation Tracker.
  // The skipped saas-trial-activation-tracker only sends the day-0
  // onboarding email; its own description says to "run again at 24h to
  // check" with no such check. This variant IS the 24-hour step: fire it
  // from your app's 24h job (or a daily schedule over your signup sheet) —
  // users who hit the activation event get advanced pro tips, users who
  // did not get a plain-text founder email offering a 10-minute setup call
  // or a 1-click starter template.
  {
    id: 'trial-activation-router',
    name: 'Trial 24h check → pro tips or founder email',
    description: '24-hour activation check webhook (schedule it daily, or fire it per user from your app) → users who completed the core activation event get a pro-tip email on advanced features → users who did not get a plain-text founder email offering a free 10-minute setup call or a 1-click starter template. Both sends are approval-gated and logged so you can see activation at a glance.',
    category: 'SaaS',
    premium: true,
    sampleInput: { user_name: 'Ana', user_email: 'ana@x.com', company: 'Acme Corp', activated: 'true', activation_event: 'created_first_workflow', tip: 'Connect Slack, then run the AI support triage starter — it drafts replies from your knowledge base', starter_link: 'https://app.example.com/templates', booking_link: 'https://cal.com/founder/10min' },
    definition: {
      nodes: [
        n('webhook', 'webhook_trigger', 0, 100, { label: '24-hour activation check webhook', method: 'POST', path: 'trial-24h-check' }),
        n('cond', 'condition', 250, 100, { label: 'Activated within 24 hours?', condition: 'String($["webhook"].trigger.activated) === \'true\'' }),
        n('approve-pro', 'human_approval', 500, 0, { label: 'Approve pro-tip email', message: '{{ webhook.trigger.user_name }} ({{ webhook.trigger.company }}) activated ({{ webhook.trigger.activation_event }}).\n\nSend the advanced pro-tip email?\n\nTip: {{ webhook.trigger.tip }}', expiresInMinutes: 60 }),
        n('email-pro', 'gmail_send', 750, 0, { label: 'Send pro-tip email', to: '{{ webhook.trigger.user_email }}', subject: 'You are off to a great start, {{ webhook.trigger.user_name }} — level these up', body: 'Hi {{ webhook.trigger.user_name }},\n\nYour first workflow ran — nice. Two advanced features most teams miss at this stage: scheduled triggers (run any workflow on a timetable) and human approval steps (park risky sends behind one click).\n\nNext move: {{ webhook.trigger.tip }}\n\n— The team', credentialId: '' }),
        sheetAppend('log-pro', 1000, 0, 'Log the activation', 'Trials!A:D', ['{{ webhook.trigger.user_name }}', '{{ webhook.trigger.company }}', 'Activated ({{ webhook.trigger.activation_event }})', 'Pro tips sent']),
        n('approve-founder', 'human_approval', 500, 400, { label: 'Approve founder email', message: '{{ webhook.trigger.user_name }} ({{ webhook.trigger.company }}) has NOT activated after 24 hours.\n\nSend the plain-text founder email (10-minute call or 1-click starter template)?\n\nCall link: {{ webhook.trigger.booking_link }}\nStarter link: {{ webhook.trigger.starter_link }}', expiresInMinutes: 60 }),
        n('email-founder', 'gmail_send', 750, 400, { label: 'Send founder email', to: '{{ webhook.trigger.user_email }}', subject: 'Quick question about your trial, {{ webhook.trigger.user_name }}', body: 'Hi {{ webhook.trigger.user_name }},\n\nI noticed {{ webhook.trigger.company }} signed up yesterday but has not built a workflow yet. Two ways I can fix that in under 10 minutes: grab a slot on my calendar ({{ webhook.trigger.booking_link }}), or start from a 1-click template and tell me what you needed ({{ webhook.trigger.starter_link }}).\n\nEither works — reply and tell me which.\n\n— Founder', credentialId: '' }),
        sheetAppend('log-inactive', 1000, 400, 'Log the inactivity', 'Trials!A:D', ['{{ webhook.trigger.user_name }}', '{{ webhook.trigger.company }}', 'Not activated after 24h', 'Founder email sent']),
      ],
      edges: [
        e('e1', 'webhook', 'cond'),
        e('e2', 'cond', 'approve-pro', 'true'),
        e('e3', 'approve-pro', 'email-pro'),
        e('e4', 'email-pro', 'log-pro'),
        e('e5', 'cond', 'approve-founder', 'false'),
        e('e6', 'approve-founder', 'email-founder'),
        e('e7', 'email-founder', 'log-inactive'),
      ],
      variables: [],
    },
  },

  // Batch 3 spec #38 — Common FAQ Auto-Responder via Knowledge Base AI (library #62).
  // The skipped rag-knowledge-lookup only stores an answer; nothing routes on
  // confidence. This variant is the spec's full loop: KB search → answer +
  // 0-100 confidence → 85%+ goes to the customer, below goes to a human
  // agent with the draft. Platform notes: the spec's "send automatically" is
  // approval-gated like every outbound send in this library, and the reply
  // goes out over WhatsApp (the built-in messaging connector).
  {
    id: 'faq-confidence-router',
    name: 'FAQ → KB AI confidence router',
    description: 'Inbound support message → searches your knowledge base → AI answers strictly from the KB text and scores its own confidence 0-100 → at 85% or higher you approve, then the answer goes to the customer on WhatsApp; below 85% the answer is withheld — you approve, then the draft goes to your support Slack with the question, and the ask is queued in your sheet. Both outcomes are logged.',
    category: 'Customer Support',
    premium: true,
    sampleInput: { customer_name: 'Ana', customer_phone: '+2348012345678', question: 'Can I return an opened item within 30 days?', support_slack: '#customer-support' },
    definition: {
      nodes: [
        n('webhook', 'webhook_trigger', 0, 100, { label: 'Inbound support message (live chat / WhatsApp / email relay)', method: 'POST', path: 'support-inbox-message' }),
        n('kb', 'rag_query', 250, 100, { label: 'Search the knowledge base', query: '{{ webhook.trigger.question }}', topK: 5, minScore: 0.5, model: 'gpt-4o-mini' }),
        n('ai', 'ai_agent', 500, 100, { label: 'Answer + score confidence', provider: 'openai', model: 'gpt-4o-mini', systemPrompt: 'You answer customer questions using ONLY the knowledge base context given.\n\n- If the context contains the answer, write a short friendly reply (under 120 words, no markdown).\n- If the context does not fully cover the question, still draft the best reply you can, but score confidence below 50.\n- confidence is 0-100: how sure you are that the draft is correct and complete per the docs.\n- Never invent policy, prices or dates that are not in the context.\n\nReply with ONLY JSON: {"answer": string, "confidence": number}.', userMessage: 'Customer: {{ webhook.trigger.customer_name }}\nQuestion: {{ webhook.trigger.question }}\n\nKnowledge base context:\n{{ kb.answer }}', maxTokens: 300, temperature: 0, credentialId: '' }),
        n('parse', 'mapper', 750, 100, { label: 'Read answer + confidence', input: aiJson('ai'), mapping: '{"answer": "answer", "confidence": "confidence"}' }),
        n('cond', 'condition', 1000, 100, { label: 'Confidence >= 85%?', condition: 'Number($["parse"].result.confidence || 0) >= 85' }),
        n('approve-auto', 'human_approval', 1250, 0, { label: 'Approve the auto-reply', message: 'KB answer for {{ webhook.trigger.customer_name }} (confidence {{ parse.result.confidence }}/100):\n\n{{ parse.result.answer }}\n\nSend to {{ webhook.trigger.customer_phone }} on WhatsApp?', expiresInMinutes: 60 }),
        n('wa-answer', 'whatsapp_message', 1500, 0, { label: 'WhatsApp the answer', to: '{{ webhook.trigger.customer_phone }}', from: '', body: 'Hi {{ webhook.trigger.customer_name }}! You asked: {{ webhook.trigger.question }}\n\n{{ parse.result.answer }}', credentialId: '' }),
        sheetAppend('log-auto', 1750, 0, 'Log the auto-answer', 'Support answers!A:E', ['{{ webhook.trigger.customer_name }}', '{{ webhook.trigger.question }}', '{{ parse.result.confidence }}', '{{ parse.result.answer }}', 'Answered from KB']),
        n('approve-handoff', 'human_approval', 1250, 400, { label: 'Approve the agent handoff', message: 'LOW CONFIDENCE ({{ parse.result.confidence }}/100) for {{ webhook.trigger.customer_name }}:\n\nQ: {{ webhook.trigger.question }}\nDraft: {{ parse.result.answer }}\n\nForward the draft to {{ webhook.trigger.support_slack }} and queue it? The customer has NOT been answered yet.', expiresInMinutes: 30 }),
        n('slack-handoff', 'slack_message', 1500, 400, { label: 'Draft to the support agent', channel: '{{ webhook.trigger.support_slack }}', text: 'Needs a human (confidence {{ parse.result.confidence }}/100): {{ webhook.trigger.customer_name }} asked: "{{ webhook.trigger.question }}"\nAI draft: {{ parse.result.answer }}\nReply to {{ webhook.trigger.customer_phone }} once confirmed.', credentialId: '' }),
        sheetAppend('queue', 1750, 400, 'Queue the ask', 'Support answers!A:E', ['{{ webhook.trigger.customer_name }}', '{{ webhook.trigger.question }}', '{{ parse.result.confidence }}', '{{ parse.result.answer }}', 'Queued for agent']),
      ],
      edges: [
        e('e1', 'webhook', 'kb'),
        e('e2', 'kb', 'ai'),
        e('e3', 'ai', 'parse'),
        e('e4', 'parse', 'cond'),
        e('e5', 'cond', 'approve-auto', 'true'),
        e('e6', 'approve-auto', 'wa-answer'),
        e('e7', 'wa-answer', 'log-auto'),
        e('e8', 'cond', 'approve-handoff', 'false'),
        e('e9', 'approve-handoff', 'slack-handoff'),
        e('e10', 'slack-handoff', 'queue'),
      ],
      variables: [],
    },
  },

  // Batch 3 spec #44 — Vehicle Odometer Log to Preventative Maintenance Alert (library #101).
  // Nothing in the library touches vehicles (tenant-maintenance-dispatcher
  // is property upkeep). This is the spec's deterministic gate: end-of-shift
  // odometer webhook → kilometres since last service computed in the
  // condition → at or past the interval the fleet manager approves a
  // WhatsApp service alert and the booking link goes out; under the
  // interval nothing is written, so the maintenance sheet only holds real
  // due items. The spec's SMS alert maps to the WhatsApp connector.
  {
    id: 'odometer-maintenance-alert',
    name: 'Odometer log → service due alert',
    description: 'Driver end-of-shift odometer webhook → the condition computes kilometres since last service and compares them to the vehicle interval (default 5,000 km) → due: you approve, then a WhatsApp goes to the fleet manager with the plate, readings and workshop booking link, and the vehicle is logged for servicing; not due: the run ends quietly with nothing written.',
    category: 'Logistics',
    premium: true,
    sampleInput: { plate: 'LAG-472-KJA', driver_name: 'Ben', odometer_km: '45200', last_service_km: '40000', service_interval_km: '5000', fleet_phone: '+2348030001111', workshop_link: 'https://garage.example.com/book' },
    definition: {
      nodes: [
        n('webhook', 'webhook_trigger', 0, 100, { label: 'End-of-shift odometer reading (form / WhatsApp bot)', method: 'POST', path: 'odometer-reading' }),
        n('cond', 'condition', 250, 100, { label: 'Service interval reached?', condition: 'Number($["webhook"].trigger.odometer_km || 0) - Number($["webhook"].trigger.last_service_km || 0) >= Number($["webhook"].trigger.service_interval_km || 5000)' }),
        n('approve', 'human_approval', 500, 0, { label: 'Approve the service alert', message: '{{ webhook.trigger.plate }} (driver {{ webhook.trigger.driver_name }}) is at {{ webhook.trigger.odometer_km }} km — last service {{ webhook.trigger.last_service_km }} km, interval {{ webhook.trigger.service_interval_km }} km.\n\nSend the service-due WhatsApp to the fleet manager?', expiresInMinutes: 120 }),
        n('wa-fleet', 'whatsapp_message', 750, 0, { label: 'WhatsApp the fleet manager', to: '{{ webhook.trigger.fleet_phone }}', from: '', body: 'SERVICE DUE: {{ webhook.trigger.plate }} (driver {{ webhook.trigger.driver_name }}) at {{ webhook.trigger.odometer_km }} km — {{ webhook.trigger.service_interval_km }} km since the last service at {{ webhook.trigger.last_service_km }} km. Book the slot: {{ webhook.trigger.workshop_link }}', credentialId: '' }),
        sheetAppend('log', 1000, 0, 'Log the vehicle for servicing', 'Fleet maintenance!A:E', ['{{ webhook.trigger.plate }}', '{{ webhook.trigger.driver_name }}', '{{ webhook.trigger.odometer_km }}', '{{ webhook.trigger.last_service_km }}', 'Service alert sent']),
      ],
      edges: [
        e('e1', 'webhook', 'cond'),
        e('e2', 'cond', 'approve', 'true'),
        e('e3', 'approve', 'wa-fleet'),
        e('e4', 'wa-fleet', 'log'),
      ],
      variables: [],
    },
  },

  // Batch 3 spec #47 — First-Time Church/Community Visitor Welcome & Leader Assignment (library #119).
  // Nothing in the library covers weekend visitors. Spec mapping: the QR
  // connect card is the webhook; the "location router" becomes your
  // Fellowship leaders sheet (zone, leader, phone) read live, with the AI
  // matching the visitor's zone and drafting the welcome — no hardcoded
  // leader list inside the workflow. The 2-hour delay lands after service;
  // welcome WhatsApp + leader handoff share one approval, per library law.
  {
    id: 'visitor-welcome-zone-router',
    name: 'First-time visitor → welcome + leader handoff',
    description: 'QR connect-card webhook → reads your Fellowship leaders sheet (zone, leader name, WhatsApp) → waits 2 hours so the message lands after service → AI matches the visitor\'s zone to the closest leader and drafts the welcome (replay link included) → you approve, then the visitor gets the welcome WhatsApp, the matched leader gets the contact for a personal check-in, and the visit is logged.',
    category: 'Community',
    premium: true,
    sampleInput: { church_name: 'Grace Chapel', visitor_name: 'Tunde', visitor_phone: '+2348012345678', zone: 'Yaba', service_replay_link: 'https://youtube.com/live/replay' },
    definition: {
      nodes: [
        n('webhook', 'webhook_trigger', 0, 100, { label: 'Connect card webhook (QR form)', method: 'POST', path: 'connect-card' }),
        sheetRead('leaders', 250, 100, 'Read the Fellowship leaders roster', 'Fellowship leaders!A1:C100'),
        n('wait', 'delay', 500, 100, { label: 'Wait 2 hours (service ends)', seconds: 7200 }),
        n('ai', 'ai_agent', 750, 100, { label: 'Match zone + draft the welcome', provider: 'openai', model: 'gpt-4o-mini', systemPrompt: 'You help a church welcome first-time visitors.\n\n- The roster lists fellowship zones with a leader name and WhatsApp number.\n- Match the visitor\'s zone to the closest roster zone (same name, or the nearest area). If nothing is close, pick the leader whose zone covers it and say so in the handoff.\n- welcome_message: warm, short (under 90 words), from the host team, greets the visitor by name and mentions the replay link.\n- leader_phone must be copied EXACTLY from the roster.\n\nReply with ONLY JSON: {"leader_name": string, "leader_phone": string, "welcome_message": string}.', userMessage: 'Church: {{ webhook.trigger.church_name }}\nVisitor: {{ webhook.trigger.visitor_name }} ({{ webhook.trigger.visitor_phone }}), zone: {{ webhook.trigger.zone }}\nReplay link: {{ webhook.trigger.service_replay_link }}\n\nLeader roster:\n{{ leaders.records }}', maxTokens: 250, temperature: 0.2, credentialId: '' }),
        n('parse', 'mapper', 1000, 100, { label: 'Read the match', input: aiJson('ai'), mapping: '{"leader_name": "leader_name", "leader_phone": "leader_phone", "welcome_message": "welcome_message"}' }),
        n('approve', 'human_approval', 1250, 100, { label: 'Approve welcome + handoff', message: 'Visitor {{ webhook.trigger.visitor_name }} (zone {{ webhook.trigger.zone }}) matched to {{ parse.result.leader_name }}.\n\nWelcome: {{ parse.result.welcome_message }}\n\nSend the welcome to the visitor and the handoff to {{ parse.result.leader_name }}?', expiresInMinutes: 240 }),
        n('wa-welcome', 'whatsapp_message', 1500, 0, { label: 'WhatsApp the visitor', to: '{{ webhook.trigger.visitor_phone }}', from: '', body: '{{ parse.result.welcome_message }}', credentialId: '' }),
        n('wa-leader', 'whatsapp_message', 1500, 200, { label: 'WhatsApp the zone leader', to: '{{ parse.result.leader_phone }}', from: '', body: 'Hi {{ parse.result.leader_name }} — new visitor {{ webhook.trigger.visitor_name }} ({{ webhook.trigger.visitor_phone }}) from your zone ({{ webhook.trigger.zone }}) joined {{ webhook.trigger.church_name }} today. A personal check-in this week would mean a lot.', credentialId: '' }),
        sheetAppend('log', 1750, 100, 'Log the visit', 'Visitor welcome!A:E', ['{{ webhook.trigger.visitor_name }}', '{{ webhook.trigger.visitor_phone }}', '{{ webhook.trigger.zone }}', '{{ parse.result.leader_name }}', 'Welcome + handoff sent']),
      ],
      edges: [
        e('e1', 'webhook', 'leaders'),
        e('e2', 'leaders', 'wait'),
        e('e3', 'wait', 'ai'),
        e('e4', 'ai', 'parse'),
        e('e5', 'parse', 'approve'),
        e('e6', 'approve', 'wa-welcome'),
        e('e7', 'approve', 'wa-leader'),
        e('e8', 'wa-welcome', 'log'),
        e('e9', 'wa-leader', 'log'),
      ],
      variables: [],
    },
  },

  // Batch 3 spec #48 — Hotel Pre-Arrival Digital Check-In & Airport Pickup Upsell (library #123).
  // No hotel template exists. Spec mapping: the PMS "48 hours before
  // check-in" job fires the webhook; the interactive upsell buttons become
  // plain-text reply keywords (PICKUP / EARLY / BASKET) because the built-in
  // WhatsApp connector sends text only — guest replies are handled by your
  // front-desk flow posting them back as a webhook. The concierge alert and
  // the guest-services log are approval-gated per library law.
  {
    id: 'hotel-prearrival-upsell',
    name: 'Hotel pre-arrival → check-in link + add-ons',
    description: 'PMS pre-arrival webhook (48 hours before check-in) → AI composes the guest WhatsApp: the digital registration form link (skip the front-desk queue) plus three add-ons as reply keywords — PICKUP for airport transfer, EARLY for early check-in, BASKET for the welcome fruit basket → you approve, then the guest gets the message, the concierge team gets the summary in Slack, and the touchpoint is logged in your Guest services sheet.',
    category: 'Hospitality',
    premium: true,
    sampleInput: { hotel_name: 'Lagoon Suites', guest_name: 'Mrs. Bello', guest_phone: '+2348012345678', room: 'Deluxe 402', check_in_date: '2026-12-01', reg_form_link: 'https://forms.example.com/checkin/402', pickup_link: 'https://pay.example.com/pickup', early_checkin_link: 'https://forms.example.com/early', concierge_slack: '#concierge' },
    definition: {
      nodes: [
        n('webhook', 'webhook_trigger', 0, 100, { label: 'Pre-arrival webhook (PMS, 48h before check-in)', method: 'POST', path: 'prearrival-48h' }),
        n('ai', 'ai_agent', 250, 100, { label: 'Compose the pre-arrival message', provider: 'openai', model: 'gpt-4o-mini', systemPrompt: 'You write hotel guest messages. EDIT THESE INSTRUCTIONS to match your property.\n\n- Compose one warm WhatsApp message (under 150 words) for the guest checking in on the date given.\n- Include the digital registration form link (finish check-in before arrival, skip the queue), then the three add-ons as reply keywords on separate lines:\n  Reply PICKUP to book an airport pickup.\n  Reply EARLY to request early check-in.\n  Reply BASKET to order the welcome fruit basket.\n- Keep prices out unless they are in the input.\n- concierge_note: one line for the concierge team summarizing this touchpoint.\n\nReply with ONLY JSON: {"message": string, "concierge_note": string}.', userMessage: 'Hotel: {{ webhook.trigger.hotel_name }}\nGuest: {{ webhook.trigger.guest_name }} ({{ webhook.trigger.guest_phone }})\nRoom: {{ webhook.trigger.room }}\nCheck-in: {{ webhook.trigger.check_in_date }}\nRegistration form: {{ webhook.trigger.reg_form_link }}\nAirport pickup: {{ webhook.trigger.pickup_link }}\nEarly check-in: {{ webhook.trigger.early_checkin_link }}', maxTokens: 300, temperature: 0.4, credentialId: '' }),
        n('parse', 'mapper', 500, 100, { label: 'Read the message', input: aiJson('ai'), mapping: '{"message": "message", "concierge_note": "concierge_note"}' }),
        n('approve', 'human_approval', 750, 100, { label: 'Approve guest send + concierge note', message: 'Pre-arrival for {{ webhook.trigger.guest_name }} ({{ webhook.trigger.room }}, check-in {{ webhook.trigger.check_in_date }}):\n\n{{ parse.result.message }}\n\nSend to the guest and post the summary to {{ webhook.trigger.concierge_slack }}?', expiresInMinutes: 120 }),
        n('wa-guest', 'whatsapp_message', 1000, 100, { label: 'WhatsApp the guest', to: '{{ webhook.trigger.guest_phone }}', from: '', body: '{{ parse.result.message }}', credentialId: '' }),
        n('slack-concierge', 'slack_message', 1000, 300, { label: 'Notify the concierge team', channel: '{{ webhook.trigger.concierge_slack }}', text: '{{ parse.result.concierge_note }} ({{ webhook.trigger.guest_name }}, {{ webhook.trigger.room }}, arrives {{ webhook.trigger.check_in_date }})', credentialId: '' }),
        sheetAppend('log', 1250, 200, 'Log the touchpoint', 'Guest services!A:F', ['{{ webhook.trigger.guest_name }}', '{{ webhook.trigger.room }}', '{{ webhook.trigger.check_in_date }}', 'Pre-arrival sent', 'Add-ons pending guest reply', '{{ webhook.trigger.guest_phone }}']),
      ],
      edges: [
        e('e1', 'webhook', 'ai'),
        e('e2', 'ai', 'parse'),
        e('e3', 'parse', 'approve'),
        e('e4', 'approve', 'wa-guest'),
        e('e5', 'approve', 'slack-concierge'),
        e('e6', 'wa-guest', 'log'),
        e('e7', 'slack-concierge', 'log'),
      ],
      variables: [],
    },
  },

  // Batch 3 spec #50 — Freelancer Time-Tracker to Monthly Client Invoice Builder (library #149).
  // The library chases invoices (overdue-invoice-chaser) and kicks off work
  // on payment (client-paid-invoice-kickoff) but nothing BUILDS an invoice
  // from hours. Spec mapping: the "last day of month, 5pm" schedule becomes
  // the library's manual monthly trigger (fire it from your calendar or a
  // cron outside — templates never hardcode schedules); the time-tracker
  // API becomes the Billable hours sheet (export from Toggl/Clockify, or
  // let the tracker's integration write it). One run builds one client's
  // invoice — run per client. The freelancer approves the draft before it
  // goes out (library law), and the Paystack/Stripe link is your own link
  // passed in the input.
  {
    id: 'timesheet-monthly-invoice',
    name: 'Monthly timesheet → client invoice draft',
    description: 'Monthly manual run → reads your Billable hours sheet (client, date, task, hours, rate — export from Toggl/Clockify) → AI groups the month\'s rows for the client you name, builds itemized lines and totals hours × rate → you approve the draft, then the invoice email goes to the client with your payment link, and the send is logged in your Invoices sent sheet.',
    category: 'Finance',
    premium: true,
    sampleInput: { client_name: 'Acme Ltd', client_email: 'accounts@acme.com', freelancer_name: 'Ada', payment_link: 'https://paystack.com/pay/ada-acme-nov' },
    definition: {
      nodes: [
        n('manual', 'manual_trigger', 0, 100, { label: 'Monthly invoice run (last day of the month)' }),
        sheetRead('hours', 250, 100, 'Read billable hours', 'Billable hours!A1:E600', 600),
        n('ai', 'ai_agent', 500, 100, { label: 'Build the invoice draft', provider: 'openai', model: 'gpt-4o-mini', systemPrompt: 'You build a monthly freelance invoice.\n\n- The rows are billable hours: client, date, task, hours, rate. Work ONLY with rows whose client matches the client named in the input (case-insensitive).\n- Group the rows by task, total the hours per task, multiply by that row\'s rate, and round money to 2 decimals.\n- lines: one bullet per task in plain text, like "- Landing page build: 36 h x $70 = $2,520.00".\n- total_hours is the summed hours; total_amount is the summed money.\n- period: the month most rows fall in, as "Month YYYY".\n- subject: "Invoice — <period> (<client>)".\n- invoice_body: a short plain-text email: greeting, the itemized lines, a total line ("Total: 42 hours — $2,940.00"), and "Payment details are in the payment link below."\n- If no rows match the client, set total_amount to 0 and say so in invoice_body.\n\nReply with ONLY JSON: {"period": string, "total_hours": number, "total_amount": number, "lines": string, "subject": string, "invoice_body": string}.', userMessage: 'Freelancer: {{ manual.trigger.freelancer_name }}\nClient to invoice: {{ manual.trigger.client_name }}\n\nBillable rows:\n{{ hours.records }}', maxTokens: 500, temperature: 0, credentialId: '' }),
        n('parse', 'mapper', 750, 100, { label: 'Read the invoice', input: aiJson('ai'), mapping: '{"period": "period", "total_hours": "total_hours", "total_amount": "total_amount", "lines": "lines", "subject": "subject", "invoice_body": "invoice_body"}' }),
        n('approve', 'human_approval', 1000, 100, { label: 'Approve the invoice draft', message: 'Draft invoice for {{ manual.trigger.client_name }} ({{ parse.result.period }}):\n\n{{ parse.result.lines }}\n\nTotal: {{ parse.result.total_hours }} hours — ${{ parse.result.total_amount }}\n\nSend to {{ manual.trigger.client_email }} with payment link {{ manual.trigger.payment_link }}?', expiresInMinutes: 240 }),
        n('email-client', 'gmail_send', 1250, 100, { label: 'Email the invoice', to: '{{ manual.trigger.client_email }}', subject: '{{ parse.result.subject }}', body: '{{ parse.result.invoice_body }}\n\nPay here: {{ manual.trigger.payment_link }}\n\n— {{ manual.trigger.freelancer_name }}', credentialId: '' }),
        sheetAppend('log', 1500, 100, 'Log the invoice send', 'Invoices sent!A:F', ['{{ manual.trigger.client_name }}', '{{ parse.result.period }}', '{{ parse.result.total_hours }}', '{{ parse.result.total_amount }}', '{{ manual.trigger.payment_link }}', 'Invoice emailed']),
      ],
      edges: [
        e('e1', 'manual', 'hours'),
        e('e2', 'hours', 'ai'),
        e('e3', 'ai', 'parse'),
        e('e4', 'parse', 'approve'),
        e('e5', 'approve', 'email-client'),
        e('e6', 'email-client', 'log'),
      ],
      variables: [],
    },
  },

  // ── Batch 5 gap-builds (specs #76-#100) ─────────────────────────────
  // Audit verdict: 13 of the 25 are already covered by existing templates
  // whose mechanics match the spec within platform limits —
  // ai-lead-enrichment-scorer (#76/#3), cold-outreach-sentiment-classifier
  // (#77/#12), daily-pipeline-summary-executive (#78/#13),
  // tiktok-trend-daily-digest (#79/#18), competitor-social-analyzer
  // (#80/#24), utm-link-generator (#81/#25), return-refund-auto-approval
  // (#82/#38), vendor-bank-detail-verification (#89/#55),
  // negative-csat-manager-alert (#90/#64), cancellation-survey-winback
  // (#92/#69), new-employee-30-60-90-checkin (#94/#77),
  // contract-probation-expiry-reminder (#95/#81), and the starter
  // voice-note-to-todo-list (#100/#137) — skipped to avoid duplicates.
  //
  // The 12 specs below had their defining mechanics genuinely missing.

  // Batch 5 spec #83 (library #39) — Chargeback & Dispute Evidence Compiler.
  // Nothing in the library compiles dispute evidence or drafts a rebuttal.
  // Platform notes: the gateway's evidence arrives via your own endpoints
  // (the signed proof-of-delivery is fetched over HTTP from a URL the
  // trigger carries); the 48-hour-before-deadline alert becomes the
  // approval's 48h expiry window; the evidence bundle is the dispute row.
  {
    id: 'chargeback-dispute-evidence-compiler',
    name: 'Chargeback → evidence + rebuttal compiler',
    description: 'charge.dispute.created webhook → fetches the signed courier proof-of-delivery from your own endpoint → AI drafts a factual rebuttal citing the delivery confirmation and your terms (never inventing facts) → you approve within the 48-hour window → finance is alerted in Slack and the evidence bundle is logged for the dispute folder.',
    category: 'E-Commerce',
    premium: true,
    sampleInput: { dispute_id: 'DP-2026-014', charge_ref: 'TXN-88213', customer_name: 'Ana Lopez', amount: '82500', currency: 'NGN', reason: 'fraudulent', deadline_date: '2026-11-26', pod_url: 'https://courier.example.com/pod/TXN-88213' },
    definition: {
      nodes: [
        n('webhook', 'webhook_trigger', 0, 100, { label: 'Dispute created webhook', method: 'POST', path: 'dispute-created' }),
        n('pod', 'http_request', 250, 100, { label: 'Fetch signed proof-of-delivery', method: 'GET', url: '{{ webhook.trigger.pod_url }}', headers: {}, body: '' }),
        n('ai', 'ai_agent', 500, 100, { label: 'Draft the rebuttal letter', provider: 'openai', model: 'gpt-4o-mini', systemPrompt: 'You are a payments disputes assistant. Using ONLY the dispute data and the proof-of-delivery document provided, draft a clear, factual rebuttal letter for the card network. Cite the delivery confirmation (waybill reference, delivery timestamp, signed-by when present) and the store terms of service the customer accepted. Never invent facts that are not in the data; if a detail is missing from the proof of delivery, say it is pending rather than guessing.\n\nReply with ONLY JSON: {"rebuttal_letter": string, "evidence_summary": string}. evidence_summary is a 2-sentence plain-text recap of what evidence exists.', userMessage: 'Dispute: {{ webhook.trigger.dispute_id }}\nCharge: {{ webhook.trigger.charge_ref }}\nCustomer: {{ webhook.trigger.customer_name }}\nAmount: {{ webhook.trigger.amount }} {{ webhook.trigger.currency }}\nClaimed reason: {{ webhook.trigger.reason }}\nDispute deadline: {{ webhook.trigger.deadline_date }}\n\nProof-of-delivery document:\n{{ pod.data }}', maxTokens: 500, temperature: 0, credentialId: '' }),
        n('parse', 'mapper', 750, 100, { label: 'Read the rebuttal', input: aiJson('ai'), mapping: '{"rebuttal_letter": "rebuttal_letter", "evidence_summary": "evidence_summary"}' }),
        n('approve', 'human_approval', 1000, 100, { label: 'Approve the evidence bundle (48h to deadline)', message: 'Dispute {{ webhook.trigger.dispute_id }} on charge {{ webhook.trigger.charge_ref }} — {{ webhook.trigger.amount }} {{ webhook.trigger.currency }} ({{ webhook.trigger.reason }}).\nDeadline: {{ webhook.trigger.deadline_date }}.\n\nEvidence: {{ parse.result.evidence_summary }}\n\nRebuttal letter:\n{{ parse.result.rebuttal_letter }}\n\nAlert finance and log the bundle?', expiresInMinutes: 2880 }),
        n('slack', 'slack_message', 1250, 100, { label: 'Alert finance in Slack', channel: '#finance-disputes', text: 'Dispute {{ webhook.trigger.dispute_id }} ({{ webhook.trigger.amount }} {{ webhook.trigger.currency }}, reason: {{ webhook.trigger.reason }}) — evidence compiled: {{ parse.result.evidence_summary }} Deadline: {{ webhook.trigger.deadline_date }}.', credentialId: '' }),
        sheetAppend('log', 1500, 100, 'Log the evidence bundle', 'Dispute evidence!A:G', ['{{ webhook.trigger.dispute_id }}', '{{ webhook.trigger.charge_ref }}', '{{ webhook.trigger.customer_name }}', '{{ webhook.trigger.amount }} {{ webhook.trigger.currency }}', '{{ webhook.trigger.reason }}', '{{ parse.result.evidence_summary }}', 'Rebuttal drafted — pending submission']),
      ],
      edges: [
        e('e1', 'webhook', 'pod'),
        e('e2', 'pod', 'ai'),
        e('e3', 'ai', 'parse'),
        e('e4', 'parse', 'approve'),
        e('e5', 'approve', 'slack'),
        e('e6', 'slack', 'log'),
      ],
      variables: [],
    },
  },

  // Batch 5 spec #84 (library #41) — Bundle & Upsell Post-Purchase Sequence.
  // No library template sends a complementary add-on offer after delivery.
  // Platform notes: the recommendation engine is your catalog mapping (the
  // trigger carries the complementary add-on for the purchased SKU) with AI
  // composing the offer; the delay node declares the real 5-day wait.
  {
    id: 'bundle-upsell-post-purchase',
    name: 'Order delivered → 5-day complementary upsell',
    description: 'Order-delivered webhook → waits 5 days → AI matches the purchased product to its complementary add-on and writes the cross-sell message ("Loving your X? Complete your setup with Y at 15% off") → you approve → the offer goes out on WhatsApp and email and the send is logged.',
    category: 'E-Commerce',
    premium: true,
    sampleInput: { customer_name: 'Ana Lopez', customer_phone: '+2348022223333', customer_email: 'ana@x.com', product_name: 'Aurora Espresso Machine', add_on_name: 'Descaler kit + 200 filters', offer_text: '15% off with code SETUP15', offer_link: 'https://store.example.com/addons/descaler' },
    definition: {
      nodes: [
        n('webhook', 'webhook_trigger', 0, 100, { label: 'Order delivered webhook', method: 'POST', path: 'order-delivered' }),
        n('wait', 'delay', 250, 100, { label: 'Wait 5 days after delivery', seconds: 432000 }),
        n('ai', 'ai_agent', 500, 100, { label: 'Match add-on + write the offer', provider: 'openai', model: 'gpt-4o-mini', systemPrompt: 'You are an e-commerce retention copywriter. Write ONE short, friendly cross-sell message that references the product the customer just received and presents its complementary add-on with the offer details. Plain text, at most 90 words, no emojis. Format: one WhatsApp-length paragraph, then a one-line call to action with the offer link.\n\nReply with ONLY JSON: {"wa_message": string, "subject": string, "email_body": string}.', userMessage: 'Customer: {{ webhook.trigger.customer_name }}\nPurchased: {{ webhook.trigger.product_name }}\nComplementary add-on: {{ webhook.trigger.add_on_name }}\nOffer: {{ webhook.trigger.offer_text }}\nOffer link: {{ webhook.trigger.offer_link }}', maxTokens: 300, temperature: 0.5, credentialId: '' }),
        n('parse', 'mapper', 750, 100, { label: 'Read the offer', input: aiJson('ai'), mapping: '{"wa_message": "wa_message", "subject": "subject", "email_body": "email_body"}' }),
        n('approve', 'human_approval', 1000, 100, { label: 'Approve the upsell send', message: 'Post-purchase upsell for {{ webhook.trigger.customer_name }} (bought {{ webhook.trigger.product_name }}):\n\n{{ parse.result.wa_message }}\n\nSend on WhatsApp + email?', expiresInMinutes: 120 }),
        n('wa', 'whatsapp_message', 1250, 0, { label: 'WhatsApp the offer', to: '{{ webhook.trigger.customer_phone }}', body: 'Hi {{ webhook.trigger.customer_name }}! {{ parse.result.wa_message }}', credentialId: '' }),
        n('email', 'gmail_send', 1250, 200, { label: 'Email the offer', to: '{{ webhook.trigger.customer_email }}', subject: '{{ parse.result.subject }}', body: '{{ parse.result.email_body }}', credentialId: '' }),
        sheetAppend('log', 1500, 100, 'Log the upsell send', 'Upsell sends!A:F', ['{{ webhook.trigger.customer_name }}', '{{ webhook.trigger.product_name }}', '{{ webhook.trigger.add_on_name }}', '{{ webhook.trigger.offer_text }}', '{{ webhook.trigger.offer_link }}', 'Offer sent']),
      ],
      edges: [
        e('e1', 'webhook', 'wait'),
        e('e2', 'wait', 'ai'),
        e('e3', 'ai', 'parse'),
        e('e4', 'parse', 'approve'),
        e('e5', 'approve', 'wa'),
        e('e6', 'wa', 'log'),
        e('e7', 'approve', 'email'),
      ],
      variables: [],
    },
  },

  // Batch 5 spec #85 (library #42) — Out-of-Stock Product Auto-Hider.
  // low-inventory-alert / low-inventory-supplier-alert / back-in-stock-blast
  // only alert or announce; nothing hides a storefront product or pauses its
  // ads. The spec's backorder check is the condition; hide + ad-pause are two
  // HTTP calls to YOUR storefront/ads endpoints (URLs ride on the trigger).
  // Products that allow backorders exit quietly — nothing hidden, no writes.
  {
    id: 'outofstock-storefront-hider',
    name: 'Stock zero → hide product + pause its ads',
    description: 'Inventory-zero webhook → if the product does not allow backorders, your storefront API sets it to hidden and your ads API pauses its active product ads so budget is not wasted → you confirm → the inventory manager is alerted in Slack and the change is logged. Backorder-enabled products are left visible with no writes.',
    category: 'E-Commerce',
    premium: true,
    sampleInput: { sku: 'AUR-ESP-001', product_name: 'Aurora Espresso Machine', backorder_allowed: 'false', storefront_hide_url: 'https://api.store.example.com/products/AUR-ESP-001/visibility', ads_pause_url: 'https://ads-api.example.com/campaigns/pause-by-sku' },
    definition: {
      nodes: [
        n('webhook', 'webhook_trigger', 0, 100, { label: 'Inventory zero webhook', method: 'POST', path: 'inventory-zero' }),
        n('cond', 'condition', 250, 100, { label: 'No backorders allowed?', condition: 'String($["webhook"].trigger.backorder_allowed) !== \'true\'' }),
        n('hide', 'http_request', 500, 0, { label: 'Hide the product on the storefront', method: 'POST', url: '{{ webhook.trigger.storefront_hide_url }}', headers: {}, body: '{"visibility": "hidden", "reason": "out_of_stock"}' }),
        n('pause', 'http_request', 750, 0, { label: 'Pause the product ads', method: 'POST', url: '{{ webhook.trigger.ads_pause_url }}', headers: {}, body: '{"sku": "{{ webhook.trigger.sku }}", "action": "pause"}' }),
        n('approve', 'human_approval', 1000, 0, { label: 'Confirm the hide + ad pause', message: '{{ webhook.trigger.product_name }} ({{ webhook.trigger.sku }}) hit zero stock and was hidden on the storefront; its product ads were paused.\n\nAlert the inventory manager and log the change?', expiresInMinutes: 60 }),
        n('slack', 'slack_message', 1250, 0, { label: 'Alert the inventory manager', channel: '#inventory', text: 'OUT OF STOCK: {{ webhook.trigger.product_name }} ({{ webhook.trigger.sku }}) — product hidden on the storefront, product ads paused. Restock needed.', credentialId: '' }),
        sheetAppend('log', 1500, 0, 'Log the storefront change', 'Storefront changes!A:F', ['{{ webhook.trigger.sku }}', '{{ webhook.trigger.product_name }}', 'Hidden', 'Ads paused', 'Restock alert sent', 'Manager confirmed']),
      ],
      edges: [
        e('e1', 'webhook', 'cond'),
        e('e2', 'cond', 'hide', 'true'),
        e('e3', 'hide', 'pause'),
        e('e4', 'pause', 'approve'),
        e('e5', 'approve', 'slack'),
        e('e6', 'slack', 'log'),
      ],
      variables: [],
    },
  },

  // Batch 5 spec #86 (library #43) — Wholesale Inquiry → B2B Price List.
  // No wholesale/distributor template exists. Platform notes: the business
  // verification is AI over the registration fields you collect (no registry
  // API in the platform); the tiered price sheet PDF becomes your hosted
  // price-sheet link plus inline tiers in the email; the CRM record is the
  // Wholesale leads sheet row.
  {
    id: 'wholesale-b2b-price-list-sender',
    name: 'B2B application → verify + wholesale pack',
    description: 'B2B/distributor application webhook → AI verifies the business registration details and estimates the order-volume tier → you approve → the wholesale price sheet link, the MOQ guide and your B2B manager\'s direct WhatsApp line go to the applicant by email, and the lead is logged in your Wholesale leads sheet.',
    category: 'Sales',
    premium: true,
    sampleInput: { company: 'Kaduna Fresh Mart', contact_name: 'Bala Musa', email: 'bala@kadunafresh.ng', reg_number: 'RC-482911', monthly_volume: '350 units', city: 'Kaduna', price_sheet_link: 'https://sales.example.com/wholesale-prices-2026', manager_name: 'Ngozi', manager_whatsapp: '+2348011112222' },
    definition: {
      nodes: [
        n('webhook', 'webhook_trigger', 0, 100, { label: 'B2B application webhook', method: 'POST', path: 'b2b-application' }),
        n('ai', 'ai_agent', 250, 100, { label: 'Verify + tier the applicant', provider: 'openai', model: 'gpt-4o-mini', systemPrompt: 'You are a wholesale sales qualifier. Read the distributor application and judge whether the business looks legitimate (registration number format, complete fields) and which tier its estimated monthly order volume fits: Starter (10-50 units), Growth (51-200 units), or Wholesale (200+ units). Write the MOQ guidance line for that tier. Be conservative: if the application is incomplete or looks fake, say so in qualifies.\n\nReply with ONLY JSON: {"qualifies": string ("true" or "false"), "tier": string, "moq_guide": string, "subject": string, "email_body": string}. email_body is a short plain-text email to the applicant: thank them, state the tier, include the price sheet link, the MOQ guide, and the B2B manager\'s name + WhatsApp line.', userMessage: 'Company: {{ webhook.trigger.company }}\nContact: {{ webhook.trigger.contact_name }}\nEmail: {{ webhook.trigger.email }}\nRegistration number: {{ webhook.trigger.reg_number }}\nCity: {{ webhook.trigger.city }}\nEstimated monthly volume: {{ webhook.trigger.monthly_volume }}\nPrice sheet link: {{ webhook.trigger.price_sheet_link }}\nB2B manager: {{ webhook.trigger.manager_name }} (WhatsApp {{ webhook.trigger.manager_whatsapp }})', maxTokens: 400, temperature: 0.2, credentialId: '' }),
        n('parse', 'mapper', 500, 100, { label: 'Read the qualification', input: aiJson('ai'), mapping: '{"qualifies": "qualifies", "tier": "tier", "moq_guide": "moq_guide", "subject": "subject", "email_body": "email_body"}' }),
        n('approve', 'human_approval', 750, 100, { label: 'Approve the wholesale pack', message: 'B2B application from {{ webhook.trigger.company }} ({{ webhook.trigger.contact_name }}, {{ webhook.trigger.city }}):\n\nQualifies: {{ parse.result.qualifies }} — tier {{ parse.result.tier }}\nMOQ: {{ parse.result.moq_guide }}\n\n{{ parse.result.email_body }}\n\nSend the pack and log the lead?', expiresInMinutes: 240 }),
        n('email', 'gmail_send', 1000, 100, { label: 'Email the wholesale pack', to: '{{ webhook.trigger.email }}', subject: '{{ parse.result.subject }}', body: '{{ parse.result.email_body }}', credentialId: '' }),
        sheetAppend('log', 1250, 100, 'Log the wholesale lead', 'Wholesale leads!A:G', ['{{ webhook.trigger.company }}', '{{ webhook.trigger.contact_name }}', '{{ webhook.trigger.email }}', '{{ webhook.trigger.reg_number }}', '{{ webhook.trigger.monthly_volume }}', '{{ parse.result.tier }}', 'Pack sent']),
      ],
      edges: [
        e('e1', 'webhook', 'ai'),
        e('e2', 'ai', 'parse'),
        e('e3', 'parse', 'approve'),
        e('e4', 'approve', 'email'),
        e('e5', 'email', 'log'),
      ],
      variables: [],
    },
  },

  // Batch 5 spec #87 (library #49) — Instant Payment → Branded PDF Receipt.
  // The starter payment-confirmation-email sends a plain formatted email
  // only: no sequential receipt number, no amount-in-words, no WhatsApp
  // copy, no archive. Platform notes: the platform has no PDF generator, so
  // the branded receipt ships as formatted text on WhatsApp + email and the
  // Receipts sheet row is the archive (point a Drive custom connector at it
  // if you want PDF storage); the sequential number is minted by AI from
  // the transaction reference and year.
  {
    id: 'branded-receipt-whatsapp-email',
    name: 'Payment success → branded receipt on WhatsApp + email',
    description: 'Payment-success webhook → AI mints the sequential receipt number (RCP-YYYY-XXXX), writes the amount in words and figures and formats the branded receipt → you approve → the receipt goes instantly to the customer on WhatsApp and email, and a copy is archived in your Receipts sheet.',
    category: 'Finance',
    premium: true,
    sampleInput: { reference: 'TXN-88213', amount: '82500', currency: 'NGN', customer_name: 'Ana Lopez', customer_email: 'ana@x.com', customer_phone: '+2348022223333', business_name: 'Aurora Stores', receipt_year: '2026' },
    definition: {
      nodes: [
        n('webhook', 'webhook_trigger', 0, 100, { label: 'Payment success webhook', method: 'POST', path: 'payment-success' }),
        n('ai', 'ai_agent', 250, 100, { label: 'Mint receipt number + format the receipt', provider: 'openai', model: 'gpt-4o-mini', systemPrompt: 'You are a receipts clerk for {{ webhook.trigger.business_name }}.\n\n- receipt_number: "RCP-" + the receipt year + "-" + the last four digits of the transaction reference, zero-padded (e.g. RCP-2026-8213). If the reference is shorter than four digits, use the full reference.\n- amount_words: the amount spelled out in words followed by the currency in uppercase (e.g. "Eighty-Two Thousand, Five Hundred Naira only").\n- receipt_body: a clean plain-text receipt: business name on top, then RECEIPT, the receipt number, amount in figures and in words, the transaction reference, the customer name, a thank-you line, and a signature line for the business. No emojis, no markdown.\n\nReply with ONLY JSON: {"receipt_number": string, "amount_words": string, "receipt_body": string}.', userMessage: 'Business: {{ webhook.trigger.business_name }}\nReceipt year: {{ webhook.trigger.receipt_year }}\nReference: {{ webhook.trigger.reference }}\nAmount: {{ webhook.trigger.amount }} {{ webhook.trigger.currency }}\nCustomer: {{ webhook.trigger.customer_name }}', maxTokens: 400, temperature: 0, credentialId: '' }),
        n('parse', 'mapper', 500, 100, { label: 'Read the receipt', input: aiJson('ai'), mapping: '{"receipt_number": "receipt_number", "amount_words": "amount_words", "receipt_body": "receipt_body"}' }),
        n('approve', 'human_approval', 750, 100, { label: 'Approve the receipt', message: 'Receipt {{ parse.result.receipt_number }} for {{ webhook.trigger.customer_name }} — {{ webhook.trigger.amount }} {{ webhook.trigger.currency }} ({{ parse.result.amount_words }}).\n\n{{ parse.result.receipt_body }}\n\nSend on WhatsApp + email?', expiresInMinutes: 60 }),
        n('wa', 'whatsapp_message', 1000, 0, { label: 'WhatsApp the receipt', to: '{{ webhook.trigger.customer_phone }}', body: '{{ parse.result.receipt_body }}', credentialId: '' }),
        n('email', 'gmail_send', 1000, 200, { label: 'Email the receipt', to: '{{ webhook.trigger.customer_email }}', subject: 'Receipt {{ parse.result.receipt_number }} — {{ webhook.trigger.business_name }}', body: '{{ parse.result.receipt_body }}', credentialId: '' }),
        sheetAppend('log', 1250, 100, 'Archive the receipt copy', 'Receipts!A:G', ['{{ parse.result.receipt_number }}', '{{ webhook.trigger.reference }}', '{{ webhook.trigger.amount }} {{ webhook.trigger.currency }}', '{{ parse.result.amount_words }}', '{{ webhook.trigger.customer_name }}', '{{ webhook.trigger.business_name }}', 'Sent via WhatsApp + email']),
      ],
      edges: [
        e('e1', 'webhook', 'ai'),
        e('e2', 'ai', 'parse'),
        e('e3', 'parse', 'approve'),
        e('e4', 'approve', 'wa'),
        e('e5', 'wa', 'log'),
        e('e6', 'approve', 'email'),
      ],
      variables: [],
    },
  },

  // Batch 5 spec #88 (library #51) — Daily Multi-Currency FX Rate Updater.
  // No FX template exists. Platform notes: rates come from your FX provider
  // over HTTP (the trigger carries the endpoint); the buy/sell spread rules
  // ride on the trigger; the "master pricing table update" is the FX rates
  // sheet row; schedules are fired outside templates (library convention).
  {
    id: 'daily-fx-rate-card',
    name: 'Weekday 8am → FX rate card + pricing update',
    description: 'Manual weekday 8:00 run (schedule it daily) → fetches live rates from your FX provider endpoint → AI formats the morning rate card for your currency pairs with your buy/sell spreads and a pricing note → you approve → the card is posted to the finance channel and the conversion rates are logged in your FX rates sheet.',
    category: 'Finance',
    premium: true,
    sampleInput: { pairs: 'NGN, GBP, EUR, GHS, KES', buy_spread: '1.5%', sell_spread: '2%', rates_url: 'https://open.er-api.com/v6/latest/USD', team_channel: '#finance' },
    definition: {
      nodes: [
        n('manual', 'manual_trigger', 0, 100, { label: 'Weekday 8:00 FX run (schedule it daily)' }),
        n('fx', 'http_request', 250, 100, { label: 'Fetch live FX rates', method: 'GET', url: '{{ manual.trigger.rates_url }}', headers: {}, body: '' }),
        n('ai', 'ai_agent', 500, 100, { label: 'Format the morning rate card', provider: 'openai', model: 'gpt-4o-mini', systemPrompt: 'You are a treasury assistant. From the live rates document and the buy/sell spreads, format the morning rate card: one line per currency pair in the requested list, showing the mid rate, the buy rate (mid minus buy spread) and the sell rate (mid plus sell spread), rounded to 2 decimals. Then one short pricing_note line telling procurement which rate to use today for international invoices. Use ONLY the rates in the document; if a pair is missing from it, write "n/a" for its line instead of guessing.\n\nReply with ONLY JSON: {"rate_card": string, "pricing_note": string, "slack_message": string}. slack_message is a 2-sentence finance-channel summary.', userMessage: 'Currency pairs needed: {{ manual.trigger.pairs }}\nBuy spread: {{ manual.trigger.buy_spread }}\nSell spread: {{ manual.trigger.sell_spread }}\n\nLive rates document:\n{{ fx.data }}', maxTokens: 450, temperature: 0, credentialId: '' }),
        n('parse', 'mapper', 750, 100, { label: 'Read the rate card', input: aiJson('ai'), mapping: '{"rate_card": "rate_card", "pricing_note": "pricing_note", "slack_message": "slack_message"}' }),
        n('approve', 'human_approval', 1000, 100, { label: 'Approve the rate card', message: 'Morning FX card for {{ manual.trigger.pairs }} (buy {{ manual.trigger.buy_spread }} / sell {{ manual.trigger.sell_spread }}):\n\n{{ parse.result.rate_card }}\n\n{{ parse.result.pricing_note }}\n\nPost to {{ manual.trigger.team_channel }} and log the rates?', expiresInMinutes: 60 }),
        n('slack', 'slack_message', 1250, 100, { label: 'Post the rate card', channel: '{{ manual.trigger.team_channel }}', text: '{{ parse.result.slack_message }}\n\n{{ parse.result.rate_card }}', credentialId: '' }),
        sheetAppend('log', 1500, 100, 'Log the FX rates', 'FX rates!A:E', ['{{ manual.trigger.pairs }}', '{{ manual.trigger.buy_spread }}', '{{ manual.trigger.sell_spread }}', '{{ parse.result.pricing_note }}', 'Rate card posted']),
      ],
      edges: [
        e('e1', 'manual', 'fx'),
        e('e2', 'fx', 'ai'),
        e('e3', 'ai', 'parse'),
        e('e4', 'parse', 'approve'),
        e('e5', 'approve', 'slack'),
        e('e6', 'slack', 'log'),
      ],
      variables: [],
    },
  },

  // Batch 5 spec #91 (library #65) — Onboarding Milestone & Adoption Tracker.
  // saas-trial-activation-tracker is a signup email; trial-activation-router
  // is a binary 24h activated/not check. Neither tracks multi-step
  // milestones with stuck-detection. Platform notes: your product fires the
  // webhook per milestone with the progress step and how long the user has
  // been stuck; the progress-percentage write happens in your analytics DB
  // (this flow handles the coaching sends); bonus credits unlock via the
  // link in the congrats email.
  {
    id: 'onboarding-milestone-adoption-router',
    name: 'Onboarding milestones → congrats or 48h rescue',
    description: 'Product-event webhook per onboarding step → completed all steps: AI writes the congratulatory email with the bonus-credits unlock → approved, sent and logged → stuck 48h+ on an early step: AI writes the walkthrough rescue email with the step video link → approved, sent and logged → progressing normally: quiet exit, nothing sent.',
    category: 'SaaS',
    premium: true,
    sampleInput: { user_name: 'Ana', user_email: 'ana@x.com', step: '1', stuck_hours: '52', walkthrough_link: 'https://app.example.com/walkthrough/step2', credits_link: 'https://app.example.com/rewards' },
    definition: {
      nodes: [
        n('webhook', 'webhook_trigger', 0, 100, { label: 'Onboarding step webhook', method: 'POST', path: 'onboarding-step' }),
        n('cond-done', 'condition', 250, 100, { label: 'Completed all milestones?', condition: 'Number($["webhook"].trigger.step || 0) >= 3' }),
        n('ai-congrats', 'ai_agent', 500, 0, { label: 'Write the congrats + bonus email', provider: 'openai', model: 'gpt-4o-mini', systemPrompt: 'You are a customer success writer. Write a short congratulatory email for a user who finished every onboarding milestone: celebrate the achievement in one line, explain the bonus credits reward, and give the unlock link. Plain text, at most 90 words.\n\nReply with ONLY JSON: {"subject": string, "body": string}.', userMessage: 'User: {{ webhook.trigger.user_name }}\nAll onboarding milestones completed.\nBonus credits unlock link: {{ webhook.trigger.credits_link }}', maxTokens: 250, temperature: 0.5, credentialId: '' }),
        n('parse-congrats', 'mapper', 750, 0, { label: 'Read the congrats email', input: aiJson('ai-congrats'), mapping: '{"subject": "subject", "body": "body"}' }),
        n('approve-congrats', 'human_approval', 1000, 0, { label: 'Approve the congrats email', message: '{{ webhook.trigger.user_name }} completed 100% of onboarding.\n\nSubject: {{ parse-congrats.result.subject }}\n\n{{ parse-congrats.result.body }}\n\nSend and log the bonus unlock?', expiresInMinutes: 120 }),
        n('email-congrats', 'gmail_send', 1250, 0, { label: 'Email the congrats', to: '{{ webhook.trigger.user_email }}', subject: '{{ parse-congrats.result.subject }}', body: '{{ parse-congrats.result.body }}', credentialId: '' }),
        sheetAppend('log-congrats', 1500, 0, 'Log the 100% milestone', 'Onboarding!A:E', ['{{ webhook.trigger.user_name }}', '{{ webhook.trigger.user_email }}', '100%', 'Bonus credits unlock sent', '{{ webhook.trigger.credits_link }}']),
        n('cond-stuck', 'condition', 500, 300, { label: 'Stuck for 48h+?', condition: 'Number($["webhook"].trigger.stuck_hours || 0) >= 48' }),
        n('ai-nudge', 'ai_agent', 750, 300, { label: 'Write the walkthrough rescue email', provider: 'openai', model: 'gpt-4o-mini', systemPrompt: 'You are a customer success writer. A user has been stuck on an early onboarding step for 48 hours or more. Write a short, kind rescue email: acknowledge they may be busy, give them the one-step walkthrough video link, and promise the payoff of finishing setup. Plain text, at most 90 words.\n\nReply with ONLY JSON: {"subject": string, "body": string}.', userMessage: 'User: {{ webhook.trigger.user_name }}\nStuck at step {{ webhook.trigger.step }} for {{ webhook.trigger.stuck_hours }} hours.\nWalkthrough link: {{ webhook.trigger.walkthrough_link }}', maxTokens: 250, temperature: 0.5, credentialId: '' }),
        n('parse-nudge', 'mapper', 1000, 300, { label: 'Read the rescue email', input: aiJson('ai-nudge'), mapping: '{"subject": "subject", "body": "body"}' }),
        n('approve-nudge', 'human_approval', 1250, 300, { label: 'Approve the rescue email', message: '{{ webhook.trigger.user_name }} stuck at step {{ webhook.trigger.step }} for {{ webhook.trigger.stuck_hours }}h.\n\nSubject: {{ parse-nudge.result.subject }}\n\n{{ parse-nudge.result.body }}\n\nSend and log?', expiresInMinutes: 120 }),
        n('email-nudge', 'gmail_send', 1500, 300, { label: 'Email the walkthrough', to: '{{ webhook.trigger.user_email }}', subject: '{{ parse-nudge.result.subject }}', body: '{{ parse-nudge.result.body }}', credentialId: '' }),
        sheetAppend('log-nudge', 1750, 300, 'Log the rescue send', 'Onboarding!A:E', ['{{ webhook.trigger.user_name }}', '{{ webhook.trigger.user_email }}', 'Stuck at step {{ webhook.trigger.step }} ({{ webhook.trigger.stuck_hours }}h)', 'Walkthrough email sent', '{{ webhook.trigger.walkthrough_link }}']),
      ],
      edges: [
        e('e1', 'webhook', 'cond-done'),
        e('e2', 'cond-done', 'ai-congrats', 'true'),
        e('e3', 'ai-congrats', 'parse-congrats'),
        e('e4', 'parse-congrats', 'approve-congrats'),
        e('e5', 'approve-congrats', 'email-congrats'),
        e('e6', 'email-congrats', 'log-congrats'),
        e('e7', 'cond-done', 'cond-stuck', 'false'),
        e('e8', 'cond-stuck', 'ai-nudge', 'true'),
        e('e9', 'ai-nudge', 'parse-nudge'),
        e('e10', 'parse-nudge', 'approve-nudge'),
        e('e11', 'approve-nudge', 'email-nudge'),
        e('e12', 'email-nudge', 'log-nudge'),
      ],
      variables: [],
    },
  },

  // Batch 5 spec #93 (library #75) — Interviewer Feedback Scorecard Collector.
  // interview-scheduling-automation books interviews; nothing collects the
  // post-interview scorecard. Platform notes: the rating/notes write-back
  // happens when the interviewer replies (your reply webhook updates the
  // same ATS sheet) — this flow is the 30-minute-fresh collection step.
  {
    id: 'interviewer-feedback-scorecard-collector',
    name: 'Interview ended → 30-min scorecard prompt',
    description: 'Interview-ended webhook → waits 30 minutes → AI writes the scorecard prompt for the interviewer while impressions are fresh → you approve → the scorecard goes to the interviewer\'s channel in Slack and the collection is logged in your ATS feedback sheet (the rating and notes are written back when the interviewer responds).',
    category: 'HR',
    premium: true,
    sampleInput: { candidate_name: 'Chidi Okafor', role: 'Senior Backend Engineer', interviewer_name: 'Tolu', interviewer_channel: '#interview-panel', scorecard_url: 'https://ats.example.com/scorecards/CHD-2026-11', interview_date: '2026-11-19' },
    definition: {
      nodes: [
        n('webhook', 'webhook_trigger', 0, 100, { label: 'Interview ended webhook', method: 'POST', path: 'interview-ended' }),
        n('wait', 'delay', 250, 100, { label: 'Wait 30 minutes', seconds: 1800 }),
        n('ai', 'ai_agent', 500, 100, { label: 'Write the scorecard prompt', provider: 'openai', model: 'gpt-4o-mini', systemPrompt: 'You are a recruiting coordinator. Write a short Slack message prompting an interviewer to fill the scorecard right after an interview: greet them by name, name the candidate and role, one line on why freshness matters, then the scorecard link and the rating scale to pick from (Strong Hire / Hire / No Hire). Plain text, at most 80 words.\n\nReply with ONLY JSON: {"slack_text": string}.', userMessage: 'Interviewer: {{ webhook.trigger.interviewer_name }}\nCandidate: {{ webhook.trigger.candidate_name }}\nRole: {{ webhook.trigger.role }}\nInterview date: {{ webhook.trigger.interview_date }}\nScorecard link: {{ webhook.trigger.scorecard_url }}', maxTokens: 200, temperature: 0.4, credentialId: '' }),
        n('parse', 'mapper', 750, 100, { label: 'Read the prompt', input: aiJson('ai'), mapping: '{"slack_text": "slack_text"}' }),
        n('approve', 'human_approval', 1000, 100, { label: 'Approve the scorecard prompt', message: 'Scorecard prompt for {{ webhook.trigger.interviewer_name }} ({{ webhook.trigger.candidate_name }} — {{ webhook.trigger.role }}):\n\n{{ parse.result.slack_text }}\n\nPost it?', expiresInMinutes: 60 }),
        n('slack', 'slack_message', 1250, 100, { label: 'DM the interviewer', channel: '{{ webhook.trigger.interviewer_channel }}', text: '{{ parse.result.slack_text }}', credentialId: '' }),
        sheetAppend('log', 1500, 100, 'Log the collection in the ATS sheet', 'ATS feedback!A:F', ['{{ webhook.trigger.candidate_name }}', '{{ webhook.trigger.role }}', '{{ webhook.trigger.interviewer_name }}', '{{ webhook.trigger.interview_date }}', 'Scorecard sent — awaiting rating', '{{ webhook.trigger.scorecard_url }}']),
      ],
      edges: [
        e('e1', 'webhook', 'wait'),
        e('e2', 'wait', 'ai'),
        e('e3', 'ai', 'parse'),
        e('e4', 'parse', 'approve'),
        e('e5', 'approve', 'slack'),
        e('e6', 'slack', 'log'),
      ],
      variables: [],
    },
  },

  // Batch 5 spec #96 (library #86) — Lease Expiry 60-Day Renewal & Notice.
  // The property templates cover viewings, maintenance, availability and
  // investor broadcasts; nothing runs the lease-expiry renewal conversation.
  // Platform notes: the two decision buttons become plain-text keywords
  // (RENEW / VACATE — the WhatsApp connector is text-only); the vacate
  // reply routing (relist + move-out inspection) fires from your reply
  // webhook, same pattern as hotel-prearrival-upsell. Your daily schedule
  // fires the webhook for leases exactly 60 days from expiry.
  {
    id: 'lease-expiry-renewal-router',
    name: 'Lease expiry 60-day → renewal notice',
    description: 'Lease-check webhook (fire it daily for leases 60 days from expiry) → AI drafts the formal renewal notice with the updated rent terms and the two reply options (RENEW or VACATE) → you approve → the notice goes to the tenant on WhatsApp and email and the outreach is logged in your Lease renewals sheet. Tenant replies come back via your own reply webhook to trigger the vacate relist + inspection flow.',
    category: 'Real Estate',
    premium: true,
    sampleInput: { tenant_name: 'Mrs. Bello', tenant_phone: '+2348033334444', tenant_email: 'bello@x.com', property_address: '12B Admiralty Way, Lekki', lease_end_date: '2027-01-18', old_rent: '2500000', new_rent: '2750000', agency_name: 'Lekki Lettings' },
    definition: {
      nodes: [
        n('webhook', 'webhook_trigger', 0, 100, { label: 'Lease expiry check webhook', method: 'POST', path: 'lease-expiry-check' }),
        n('ai', 'ai_agent', 250, 100, { label: 'Draft the renewal notice', provider: 'openai', model: 'gpt-4o-mini', systemPrompt: 'You are a property management assistant. Draft the formal 60-day renewal notice for a tenant: state the property, the current lease end date, the expiring rent and the new rent plainly, then present exactly two reply options — reply RENEW to confirm renewal, or reply VACATE to confirm they are leaving at lease end. Keep it firm, polite and short. Plain text, no markdown, no emojis.\n\nReply with ONLY JSON: {"subject": string, "notice_text": string, "wa_text": string}. wa_text is a 2-sentence WhatsApp version pointing at the full notice.', userMessage: 'Agency: {{ webhook.trigger.agency_name }}\nTenant: {{ webhook.trigger.tenant_name }}\nProperty: {{ webhook.trigger.property_address }}\nLease ends: {{ webhook.trigger.lease_end_date }}\nCurrent rent: {{ webhook.trigger.old_rent }}\nRenewal rent: {{ webhook.trigger.new_rent }}', maxTokens: 400, temperature: 0.4, credentialId: '' }),
        n('parse', 'mapper', 500, 100, { label: 'Read the notice', input: aiJson('ai'), mapping: '{"subject": "subject", "notice_text": "notice_text", "wa_text": "wa_text"}' }),
        n('approve', 'human_approval', 750, 100, { label: 'Approve the renewal notice', message: '60-day renewal notice for {{ webhook.trigger.tenant_name }} ({{ webhook.trigger.property_address }}, lease ends {{ webhook.trigger.lease_end_date }}):\n\n{{ parse.result.notice_text }}\n\nSend on WhatsApp + email?', expiresInMinutes: 240 }),
        n('wa', 'whatsapp_message', 1000, 0, { label: 'WhatsApp the tenant', to: '{{ webhook.trigger.tenant_phone }}', body: 'Hello {{ webhook.trigger.tenant_name }} — {{ parse.result.wa_text }}', credentialId: '' }),
        n('email', 'gmail_send', 1000, 200, { label: 'Email the formal notice', to: '{{ webhook.trigger.tenant_email }}', subject: '{{ parse.result.subject }}', body: '{{ parse.result.notice_text }}\n\n— {{ webhook.trigger.agency_name }}', credentialId: '' }),
        sheetAppend('log', 1250, 100, 'Log the renewal outreach', 'Lease renewals!A:G', ['{{ webhook.trigger.tenant_name }}', '{{ webhook.trigger.property_address }}', '{{ webhook.trigger.lease_end_date }}', '{{ webhook.trigger.old_rent }}', '{{ webhook.trigger.new_rent }}', 'Notice sent (RENEW / VACATE)', 'Awaiting tenant reply']),
      ],
      edges: [
        e('e1', 'webhook', 'ai'),
        e('e2', 'ai', 'parse'),
        e('e3', 'parse', 'approve'),
        e('e4', 'approve', 'wa'),
        e('e5', 'wa', 'log'),
        e('e6', 'approve', 'email'),
      ],
      variables: [],
    },
  },

  // Batch 5 spec #97 (library #92) — Patient Intake Form → Clinic EHR Sync.
  // lab-result-patient-notification handles outgoing results; nothing
  // structures INCOMING intake data for doctors. Platform notes: the clinic
  // EHR is your appointment sheet (the row carries the SOAP summary + the
  // insurance card URL); the AI structurer never invents clinical facts.
  {
    id: 'patient-intake-ehr-sync',
    name: 'Patient intake → SOAP summary → EHR row',
    description: 'Pre-arrival intake webhook → AI structures the patient\'s answers into a clean clinical SOAP-note summary (working strictly from the submitted answers, never inventing findings) → clinic staff approve → the structured summary, allergies and insurance card image link attach to the patient\'s appointment row in your EHR sheet, saving the doctor minutes per consultation.',
    category: 'Healthcare',
    premium: true,
    sampleInput: { patient_name: 'Ana Lopez', appointment_id: 'APT-2026-0142', allergies: 'Penicillin', symptoms: 'Persistent dry cough for 10 days, mild fever at night', history: 'Asthma since childhood; uses an inhaler occasionally', insurance_card_url: 'https://intake.example.com/cards/APT-2026-0142.jpg', clinic_email: 'records@clinic.ng' },
    definition: {
      nodes: [
        n('webhook', 'webhook_trigger', 0, 100, { label: 'Intake submitted webhook', method: 'POST', path: 'intake-submitted' }),
        n('ai', 'ai_agent', 250, 100, { label: 'Structure the SOAP summary', provider: 'openai', model: 'gpt-4o-mini', systemPrompt: 'You are a medical scribe. Structure the patient\'s pre-arrival intake answers into a clean SOAP-note summary. Use ONLY the information provided — never invent findings, vitals or diagnoses. Format: S (subjective: reported symptoms in the patient\'s words, condensed), O (objective: only what was submitted, e.g. insurance/HMO details — write "none submitted" if absent), A (assessment: the patient\'s stated concerns only, clearly labelled as self-reported), P (plan: what the doctor should confirm at the visit).\n\nReply with ONLY JSON: {"soap_summary": string}.', userMessage: 'Patient: {{ webhook.trigger.patient_name }}\nAppointment: {{ webhook.trigger.appointment_id }}\nAllergies: {{ webhook.trigger.allergies }}\nSymptoms: {{ webhook.trigger.symptoms }}\nMedical history: {{ webhook.trigger.history }}\nInsurance card image: {{ webhook.trigger.insurance_card_url }}', maxTokens: 450, temperature: 0, credentialId: '' }),
        n('parse', 'mapper', 500, 100, { label: 'Read the SOAP summary', input: aiJson('ai'), mapping: '{"soap_summary": "soap_summary"}' }),
        n('approve', 'human_approval', 750, 100, { label: 'Approve the EHR attachment', message: 'Intake for {{ webhook.trigger.patient_name }} ({{ webhook.trigger.appointment_id }}):\n\n{{ parse.result.soap_summary }}\n\nAllergies on file: {{ webhook.trigger.allergies }}\nInsurance card: {{ webhook.trigger.insurance_card_url }}\n\nAttach to the appointment record?', expiresInMinutes: 120 }),
        sheetAppend('log', 1000, 100, 'Attach to the EHR appointment row', 'EHR intake!A:G', ['{{ webhook.trigger.appointment_id }}', '{{ webhook.trigger.patient_name }}', '{{ webhook.trigger.allergies }}', '{{ webhook.trigger.symptoms }}', '{{ parse.result.soap_summary }}', '{{ webhook.trigger.insurance_card_url }}', 'Attached — ready for doctor']),
      ],
      edges: [
        e('e1', 'webhook', 'ai'),
        e('e2', 'ai', 'parse'),
        e('e3', 'parse', 'approve'),
        e('e4', 'approve', 'log'),
      ],
      variables: [],
    },
  },

  // Batch 5 spec #98 (library #94) — Prescription Refill & Pharmacy Routing.
  // No prescription/pharmacy template exists. Platform notes: refill validity
  // is checked from the fields your clinic system sends (refills remaining +
  // checkup overdue); the partner pharmacy is reached on WhatsApp; the
  // mandatory-checkup branch routes to your telehealth booking link.
  {
    id: 'prescription-refill-pharmacy-router',
    name: 'Refill request → pharmacy or checkup router',
    description: 'Clinic refill-request webhook → valid refills left and no overdue checkup: AI writes the pharmacy order and the patient confirmation → you approve → the order goes to the partner pharmacy on WhatsApp with the patient address and payment link, the patient gets the confirmation, and the fulfilment is logged → otherwise: the patient gets the telehealth renewal booking link after approval, and the renewal prompt is logged.',
    category: 'Healthcare',
    premium: true,
    sampleInput: { patient_name: 'Ana Lopez', patient_phone: '+2348022223333', prescription_id: 'RX-2026-0417', medication: 'Salbutamol inhaler 100mcg', refills_remaining: '2', checkup_overdue: 'false', mode: 'Delivery', address: '12B Admiralty Way, Lekki', pharmacy_phone: '+2348044445555', payment_link: 'https://pay.example.com/rx-0417', telehealth_link: 'https://clinic.example.com/telehealth' },
    definition: {
      nodes: [
        n('webhook', 'webhook_trigger', 0, 100, { label: 'Refill request webhook', method: 'POST', path: 'refill-request' }),
        n('cond', 'condition', 250, 100, { label: 'Valid refill and no overdue checkup?', condition: 'Number($["webhook"].trigger.refills_remaining || 0) > 0 && String($["webhook"].trigger.checkup_overdue) !== \'true\'' }),
        n('ai', 'ai_agent', 500, 0, { label: 'Write the pharmacy order', provider: 'openai', model: 'gpt-4o-mini', systemPrompt: 'You are a clinic pharmacy coordinator. Write a short pharmacy order message: prescription ID, medication, patient name, delivery or pickup mode, the delivery address when the mode is delivery, and the payment link. Plain text, factual, no medical advice.\n\nReply with ONLY JSON: {"order_text": string}.', userMessage: 'Prescription: {{ webhook.trigger.prescription_id }}\nMedication: {{ webhook.trigger.medication }}\nPatient: {{ webhook.trigger.patient_name }}\nMode: {{ webhook.trigger.mode }}\nAddress: {{ webhook.trigger.address }}\nPayment link: {{ webhook.trigger.payment_link }}', maxTokens: 250, temperature: 0, credentialId: '' }),
        n('parse', 'mapper', 750, 0, { label: 'Read the order', input: aiJson('ai'), mapping: '{"order_text": "order_text"}' }),
        n('approve', 'human_approval', 1000, 0, { label: 'Approve the pharmacy order', message: 'Refill {{ webhook.trigger.prescription_id }} for {{ webhook.trigger.patient_name }} ({{ webhook.trigger.refills_remaining }} refills left):\n\n{{ parse.result.order_text }}\n\nSend to the pharmacy and confirm to the patient?', expiresInMinutes: 120 }),
        n('wa-pharmacy', 'whatsapp_message', 1250, 0, { label: 'WhatsApp the pharmacy', to: '{{ webhook.trigger.pharmacy_phone }}', body: '{{ parse.result.order_text }}', credentialId: '' }),
        n('wa-patient', 'whatsapp_message', 1250, 200, { label: 'Confirm to the patient', to: '{{ webhook.trigger.patient_phone }}', body: 'Hi {{ webhook.trigger.patient_name }}, your refill for {{ webhook.trigger.medication }} ({{ webhook.trigger.prescription_id }}) is being prepared — pay here: {{ webhook.trigger.payment_link }}. You chose {{ webhook.trigger.mode }}.', credentialId: '' }),
        sheetAppend('log', 1500, 0, 'Log the fulfilment', 'Refills!A:F', ['{{ webhook.trigger.prescription_id }}', '{{ webhook.trigger.patient_name }}', '{{ webhook.trigger.medication }}', '{{ webhook.trigger.mode }}', '{{ webhook.trigger.refills_remaining }} refills left', 'Routed to pharmacy']),
        n('approve-renew', 'human_approval', 750, 300, { label: 'Approve the renewal prompt', message: '{{ webhook.trigger.patient_name }} has {{ webhook.trigger.refills_remaining }} refills left (checkup overdue: {{ webhook.trigger.checkup_overdue }}).\n\nSend the telehealth renewal booking link?', expiresInMinutes: 120 }),
        n('wa-renew', 'whatsapp_message', 1000, 300, { label: 'WhatsApp the booking link', to: '{{ webhook.trigger.patient_phone }}', body: 'Hi {{ webhook.trigger.patient_name }}, your prescription {{ webhook.trigger.prescription_id }} needs a quick doctor renewal before we can refill {{ webhook.trigger.medication }}. Book a telehealth slot here: {{ webhook.trigger.telehealth_link }}', credentialId: '' }),
        sheetAppend('log-renew', 1250, 300, 'Log the renewal prompt', 'Refills!A:F', ['{{ webhook.trigger.prescription_id }}', '{{ webhook.trigger.patient_name }}', '{{ webhook.trigger.medication }}', '{{ webhook.trigger.mode }}', 'Checkup required', 'Telehealth link sent']),
      ],
      edges: [
        e('e1', 'webhook', 'cond'),
        e('e2', 'cond', 'ai', 'true'),
        e('e3', 'ai', 'parse'),
        e('e4', 'parse', 'approve'),
        e('e5', 'approve', 'wa-pharmacy'),
        e('e6', 'wa-pharmacy', 'log'),
        e('e7', 'approve', 'wa-patient'),
        e('e8', 'cond', 'approve-renew', 'false'),
        e('e9', 'approve-renew', 'wa-renew'),
        e('e10', 'wa-renew', 'log-renew'),
      ],
      variables: [],
    },
  },

  // Batch 5 spec #99 (library #104) — Customs & Import Clearance Checklist.
  // signed-waybill-ocr-delivery is proof-of-delivery OCR; nothing tracks
  // import clearance documents. Platform notes: the daily escalation is
  // your schedule re-firing this webhook each morning until the AI verdict
  // is 100% complete (schedules fire outside templates); the missing-doc
  // chase goes to the forwarder on WhatsApp and the supplier on email.
  {
    id: 'customs-clearance-doc-checklist',
    name: 'Shipment logged → clearance doc checklist',
    description: 'New-shipment webhook (re-fire it daily until complete) → AI checks the uploaded documents against the mandatory clearance set (Bill of Lading, Commercial Invoice, Packing List, Form M/PAAR) and writes the chase checklist → complete: you approve the clearance confirmation to the forwarder and the verified row is logged → incomplete: you approve the chase, the forwarder gets the WhatsApp checklist and the supplier gets the email, and the chase is logged — before vessel arrival, preventing demurrage.',
    category: 'Supply Chain',
    premium: true,
    sampleInput: { shipment_ref: 'IMP-2026-118', port: 'Apapa', vessel_eta: '2026-11-30', docs_uploaded: 'Bill of Lading, Commercial Invoice', forwarder_name: 'Emeka', forwarder_phone: '+2348055556666', supplier_email: 'export@supplier.cn' },
    definition: {
      nodes: [
        n('webhook', 'webhook_trigger', 0, 100, { label: 'Shipment logged webhook', method: 'POST', path: 'shipment-logged' }),
        n('ai', 'ai_agent', 250, 100, { label: 'Check the mandatory documents', provider: 'openai', model: 'gpt-4o-mini', systemPrompt: 'You are a customs clearance coordinator for Nigerian imports. The mandatory clearance document set is exactly: Bill of Lading, Commercial Invoice, Packing List, Form M/PAAR. Compare the uploaded documents list against it (match loosely — "PAAR" covers "Form M/PAAR"). List every missing document plainly. Write the chase checklist message for the forwarder: shipment reference, port, vessel ETA, the missing documents as a numbered list, and a line that demurrage risk starts at vessel arrival.\n\nReply with ONLY JSON: {"complete": string ("true" or "false"), "missing_docs": string, "checklist_message": string}. missing_docs is a plain-text comma list (empty string when nothing is missing).', userMessage: 'Shipment: {{ webhook.trigger.shipment_ref }}\nPort: {{ webhook.trigger.port }}\nVessel ETA: {{ webhook.trigger.vessel_eta }}\nUploaded documents: {{ webhook.trigger.docs_uploaded }}', maxTokens: 350, temperature: 0, credentialId: '' }),
        n('parse', 'mapper', 500, 100, { label: 'Read the checklist verdict', input: aiJson('ai'), mapping: '{"complete": "complete", "missing_docs": "missing_docs", "checklist_message": "checklist_message"}' }),
        n('cond', 'condition', 750, 100, { label: 'All mandatory docs verified?', condition: 'String($["parse"].result.complete) === \'true\'' }),
        n('approve-clear', 'human_approval', 1000, 0, { label: 'Approve the clearance confirmation', message: 'Shipment {{ webhook.trigger.shipment_ref }} ({{ webhook.trigger.port }}, ETA {{ webhook.trigger.vessel_eta }}) has ALL mandatory clearance documents verified.\n\nConfirm to the forwarder and log the clearance?', expiresInMinutes: 240 }),
        n('wa-clear', 'whatsapp_message', 1250, 0, { label: 'Confirm clearance to the forwarder', to: '{{ webhook.trigger.forwarder_phone }}', body: 'Hi {{ webhook.trigger.forwarder_name }}, shipment {{ webhook.trigger.shipment_ref }} has all mandatory clearance documents verified (Bill of Lading, Commercial Invoice, Packing List, Form M/PAAR). Clear it for vessel arrival on {{ webhook.trigger.vessel_eta }}.', credentialId: '' }),
        sheetAppend('log-clear', 1500, 0, 'Log the verified clearance', 'Customs docs!A:G', ['{{ webhook.trigger.shipment_ref }}', '{{ webhook.trigger.port }}', '{{ webhook.trigger.vessel_eta }}', '{{ webhook.trigger.docs_uploaded }}', 'Complete', 'Clearance confirmed', 'Verified']),
        n('approve-chase', 'human_approval', 1000, 300, { label: 'Approve the daily chase', message: 'Shipment {{ webhook.trigger.shipment_ref }} is MISSING: {{ parse.result.missing_docs }}\n\n{{ parse.result.checklist_message }}\n\nSend the chase to the forwarder (WhatsApp) and the supplier (email)?', expiresInMinutes: 240 }),
        n('wa-chase', 'whatsapp_message', 1250, 300, { label: 'WhatsApp the forwarder checklist', to: '{{ webhook.trigger.forwarder_phone }}', body: '{{ parse.result.checklist_message }}', credentialId: '' }),
        n('email-supplier', 'gmail_send', 1250, 500, { label: 'Email the supplier the missing list', to: '{{ webhook.trigger.supplier_email }}', subject: 'Shipment {{ webhook.trigger.shipment_ref }} — missing clearance documents: {{ parse.result.missing_docs }}', body: '{{ parse.result.checklist_message }}\n\nPlease send the missing documents before vessel arrival ({{ webhook.trigger.vessel_eta }}).', credentialId: '' }),
        sheetAppend('log-chase', 1500, 300, 'Log the chase', 'Customs docs!A:G', ['{{ webhook.trigger.shipment_ref }}', '{{ webhook.trigger.port }}', '{{ webhook.trigger.vessel_eta }}', '{{ webhook.trigger.docs_uploaded }}', 'Missing: {{ parse.result.missing_docs }}', 'Chase sent', 'Open']),
      ],
      edges: [
        e('e1', 'webhook', 'ai'),
        e('e2', 'ai', 'parse'),
        e('e3', 'parse', 'cond'),
        e('e4', 'cond', 'approve-clear', 'true'),
        e('e5', 'approve-clear', 'wa-clear'),
        e('e6', 'wa-clear', 'log-clear'),
        e('e7', 'cond', 'approve-chase', 'false'),
        e('e8', 'approve-chase', 'wa-chase'),
        e('e9', 'wa-chase', 'log-chase'),
        e('e10', 'approve-chase', 'email-supplier'),
      ],
      variables: [],
    },
  },

  // ── Batch 6 (specs #101-#125) — competitor-gap expansion: 25 premium
  // templates covering the categories the big galleries carry that this
  // library did not: events, meetings, documents/e-sign, finance ops,
  // insurance, lending/compliance, manufacturing/QC, education, nonprofit,
  // logistics dispatch and WhatsApp loyalty. Every mechanic below was checked
  // against the existing 112 premium + 42 starter templates first — none of
  // them duplicates an existing mechanic (audit recorded in the commit body).

  // Batch 6 spec #101 — Event registration confirmation. Distinct from
  // webinar-registration-reminders (pre-event reminders): this confirms a NEW
  // registration the moment it lands, on WhatsApp and email, and files the
  // attendee row.
  {
    id: 'event-registration-confirmation',
    name: 'Registration in → confirmation out + attendee row',
    description: 'Event registration webhook → AI writes a personalised confirmation (what, where, when, their ticket type) → you approve → the attendee gets it on WhatsApp and email and their row is filed in your attendees sheet, so nobody waits days for a confirmation.',
    category: 'Events',
    premium: true,
    sampleInput: { event_name: 'Lagos Growth Summit 2026', attendee_name: 'Ana Lopez', attendee_email: 'ana@x.com', attendee_phone: '+2348011112222', ticket_type: 'VIP', event_date: '2026-12-10', event_venue: 'Landmark Centre, Victoria Island' },
    definition: {
      nodes: [
        n('webhook', 'webhook_trigger', 0, 100, { label: 'Registration webhook', method: 'POST', path: 'event-registration' }),
        n('ai', 'ai_agent', 250, 100, { label: 'Write the confirmation', provider: 'openai', model: 'gpt-4o-mini', systemPrompt: 'You are an event coordinator. Write a warm confirmation for a new event registration: greet the attendee by name, confirm the event name, date, venue and their ticket type, tell them a reminder will follow closer to the date. Plain text, no markdown, no emojis.\n\nReply with ONLY JSON: {"subject": string, "email_body": string, "wa_text": string}. wa_text is a 2-sentence WhatsApp version.', userMessage: 'Event: {{ webhook.trigger.event_name }}\nDate: {{ webhook.trigger.event_date }}\nVenue: {{ webhook.trigger.event_venue }}\nAttendee: {{ webhook.trigger.attendee_name }}\nTicket type: {{ webhook.trigger.ticket_type }}', maxTokens: 300, temperature: 0.4, credentialId: '' }),
        n('parse', 'mapper', 500, 100, { label: 'Read the confirmation', input: aiJson('ai'), mapping: '{"subject": "subject", "email_body": "email_body", "wa_text": "wa_text"}' }),
        n('approve', 'human_approval', 750, 100, { label: 'Approve the confirmation', message: 'Registration for {{ webhook.trigger.attendee_name }} ({{ webhook.trigger.ticket_type }}):\n\n{{ parse.result.email_body }}\n\nSend on WhatsApp + email?', expiresInMinutes: 120 }),
        n('wa', 'whatsapp_message', 1000, 0, { label: 'WhatsApp the attendee', to: '{{ webhook.trigger.attendee_phone }}', body: 'Hi {{ webhook.trigger.attendee_name }} — {{ parse.result.wa_text }}', credentialId: '' }),
        n('email', 'gmail_send', 1000, 200, { label: 'Email the confirmation', to: '{{ webhook.trigger.attendee_email }}', subject: '{{ parse.result.subject }}', body: '{{ parse.result.email_body }}', credentialId: '' }),
        sheetAppend('log', 1250, 100, 'File the attendee row', 'Event attendees!A:F', ['{{ webhook.trigger.event_name }}', '{{ webhook.trigger.attendee_name }}', '{{ webhook.trigger.attendee_email }}', '{{ webhook.trigger.attendee_phone }}', '{{ webhook.trigger.ticket_type }}', 'Confirmed']),
      ],
      edges: [
        e('e1', 'webhook', 'ai'),
        e('e2', 'ai', 'parse'),
        e('e3', 'parse', 'approve'),
        e('e4', 'approve', 'wa'),
        e('e5', 'wa', 'log'),
        e('e6', 'approve', 'email'),
      ],
      variables: [],
    },
  },

  // Batch 6 spec #102 — QR check-in router. No check-in mechanic existed.
  // No AI: the gate reads the already_checked_in field your scanner sends.
  {
    id: 'event-checkin-qr-router',
    name: 'QR scan → welcome or duplicate alert',
    description: 'Check-in scan webhook → first scan: the attendee gets a WhatsApp welcome with their badge/seat line and the check-in is filed → duplicate scan: your organiser gets the alert with the ticket code so badge sharing is caught at the door.',
    category: 'Events',
    premium: true,
    sampleInput: { event_name: 'Lagos Growth Summit 2026', attendee_name: 'Ana Lopez', attendee_phone: '+2348011112222', ticket_code: 'VIP-0142', already_checked_in: 'false', organiser_phone: '+2348077776666' },
    definition: {
      nodes: [
        n('webhook', 'webhook_trigger', 0, 100, { label: 'Check-in scan webhook', method: 'POST', path: 'attendee-checkin' }),
        n('cond', 'condition', 250, 100, { label: 'First scan?', condition: 'String($["webhook"].trigger.already_checked_in) !== \'true\'' }),
        n('approve-in', 'human_approval', 500, 0, { label: 'Approve the check-in', message: 'First scan for {{ webhook.trigger.attendee_name }} (ticket {{ webhook.trigger.ticket_code }}) at {{ webhook.trigger.event_name }}.\n\nWelcome them on WhatsApp and file the check-in?', expiresInMinutes: 60 }),
        n('wa-welcome', 'whatsapp_message', 750, 0, { label: 'Welcome the attendee', to: '{{ webhook.trigger.attendee_phone }}', body: 'Welcome to {{ webhook.trigger.event_name }}, {{ webhook.trigger.attendee_name }}! Badge {{ webhook.trigger.ticket_code }} confirmed — you are checked in. Enjoy the summit!', credentialId: '' }),
        sheetAppend('log-in', 1000, 0, 'File the check-in', 'Event check-ins!A:E', ['{{ webhook.trigger.event_name }}', '{{ webhook.trigger.attendee_name }}', '{{ webhook.trigger.ticket_code }}', 'Checked in', '{{ webhook.trigger.already_checked_in }}']),
        n('approve-dup', 'human_approval', 500, 300, { label: 'Flag the duplicate scan', message: 'Duplicate scan: ticket {{ webhook.trigger.ticket_code }} ({{ webhook.trigger.attendee_name }}) was already checked in at {{ webhook.trigger.event_name }}.\n\nAlert the organiser and log it?', expiresInMinutes: 60 }),
        n('wa-dup', 'whatsapp_message', 750, 300, { label: 'Alert the organiser', to: '{{ webhook.trigger.organiser_phone }}', body: 'Duplicate scan at {{ webhook.trigger.event_name }}: ticket {{ webhook.trigger.ticket_code }} ({{ webhook.trigger.attendee_name }}) was already checked in. Check the badge holder at the gate.', credentialId: '' }),
        sheetAppend('log-dup', 1000, 300, 'Log the duplicate scan', 'Event check-ins!A:E', ['{{ webhook.trigger.event_name }}', '{{ webhook.trigger.attendee_name }}', '{{ webhook.trigger.ticket_code }}', 'Duplicate scan', 'Organiser alerted']),
      ],
      edges: [
        e('e1', 'webhook', 'cond'),
        e('e2', 'cond', 'approve-in', 'true'),
        e('e3', 'approve-in', 'wa-welcome'),
        e('e4', 'wa-welcome', 'log-in'),
        e('e5', 'cond', 'approve-dup', 'false'),
        e('e6', 'approve-dup', 'wa-dup'),
        e('e7', 'wa-dup', 'log-dup'),
      ],
      variables: [],
    },
  },

  // Batch 6 spec #103 — Post-event NPS router. Distinct from
  // delivery-rating-router (delivery ratings) and negative-csat-manager-alert
  // (ticket CSAT): this reads free-text event feedback and routes promoters,
  // passives and detractors.
  {
    id: 'post-event-feedback-nps',
    name: 'Event feedback → thank-you or recovery router',
    description: 'Post-event feedback webhook → AI grades the free-text feedback into promoter / passive / detractor, flags testimonial candidates and writes the right reply → detractor: the organiser gets a Slack recovery alert and the row is flagged → promoter or passive: the attendee gets the thank-you on WhatsApp and the row is filed with the testimonial flag.',
    category: 'Events',
    premium: true,
    sampleInput: { event_name: 'Lagos Growth Summit 2026', attendee_name: 'Ana Lopez', attendee_phone: '+2348011112222', rating: '9', feedback_text: 'The automation track alone was worth the ticket — already building my first workflow.', organiser_slack: '#events' },
    definition: {
      nodes: [
        n('webhook', 'webhook_trigger', 0, 100, { label: 'Feedback webhook', method: 'POST', path: 'event-feedback' }),
        n('ai', 'ai_agent', 250, 100, { label: 'Grade the feedback', provider: 'openai', model: 'gpt-4o-mini', systemPrompt: 'You are an event community manager. Grade the feedback: nps_bucket is "promoter" (9-10 or glowing text), "passive" (7-8 or mixed) or "detractor" (0-6 or complaints). testimonial is "true" when the text is quotable marketing material, else "false". For promoters and passives write a short thank-you reply; for detractors write an apology that promises a call within 24 hours. Never promise a refund.\n\nReply with ONLY JSON: {"nps_bucket": string, "testimonial": string ("true"/"false"), "reply_text": string}.', userMessage: 'Event: {{ webhook.trigger.event_name }}\nAttendee: {{ webhook.trigger.attendee_name }}\nRating: {{ webhook.trigger.rating }}/10\nFeedback: {{ webhook.trigger.feedback_text }}', maxTokens: 300, temperature: 0.3, credentialId: '' }),
        n('parse', 'mapper', 500, 100, { label: 'Read the grade', input: aiJson('ai'), mapping: '{"nps_bucket": "nps_bucket", "testimonial": "testimonial", "reply_text": "reply_text"}' }),
        n('cond', 'condition', 750, 100, { label: 'Detractor?', condition: 'String($["parse"].result.nps_bucket) === \'detractor\'' }),
        n('approve-recovery', 'human_approval', 1000, 0, { label: 'Approve the recovery alert', message: 'Detractor at {{ webhook.trigger.event_name }}: {{ webhook.trigger.attendee_name }} ({{ webhook.trigger.rating }}/10) — "{{ webhook.trigger.feedback_text }}"\n\n{{ parse.result.reply_text }}\n\nAlert the organiser and flag the row?', expiresInMinutes: 120 }),
        n('slack', 'slack_message', 1250, 0, { label: 'Alert the organiser', channel: '{{ webhook.trigger.organiser_slack }}', text: 'Detractor feedback at {{ webhook.trigger.event_name }} from {{ webhook.trigger.attendee_name }} ({{ webhook.trigger.rating }}/10): "{{ webhook.trigger.feedback_text }}". AI reply drafted: {{ parse.result.reply_text }} — call them within 24 hours.', credentialId: '' }),
        sheetAppend('log-detractor', 1500, 0, 'Flag the recovery row', 'Event feedback!A:G', ['{{ webhook.trigger.event_name }}', '{{ webhook.trigger.attendee_name }}', '{{ webhook.trigger.rating }}', '{{ parse.result.nps_bucket }}', '{{ webhook.trigger.feedback_text }}', 'Recovery in progress', 'No']),
        n('approve-thanks', 'human_approval', 1000, 300, { label: 'Approve the thank-you', message: '{{ parse.result.nps_bucket }} feedback from {{ webhook.trigger.attendee_name }} ({{ webhook.trigger.rating }}/10):\n\n{{ parse.result.reply_text }}\n\nSend on WhatsApp?', expiresInMinutes: 120 }),
        n('wa', 'whatsapp_message', 1250, 300, { label: 'Thank the attendee', to: '{{ webhook.trigger.attendee_phone }}', body: 'Hi {{ webhook.trigger.attendee_name }} — {{ parse.result.reply_text }}', credentialId: '' }),
        sheetAppend('log-thanks', 1500, 300, 'File the feedback row', 'Event feedback!A:G', ['{{ webhook.trigger.event_name }}', '{{ webhook.trigger.attendee_name }}', '{{ webhook.trigger.rating }}', '{{ parse.result.nps_bucket }}', '{{ webhook.trigger.feedback_text }}', 'Thanked', '{{ parse.result.testimonial }}']),
      ],
      edges: [
        e('e1', 'webhook', 'ai'),
        e('e2', 'ai', 'parse'),
        e('e3', 'parse', 'cond'),
        e('e4', 'cond', 'approve-recovery', 'true'),
        e('e5', 'approve-recovery', 'slack'),
        e('e6', 'slack', 'log-detractor'),
        e('e7', 'cond', 'approve-thanks', 'false'),
        e('e8', 'approve-thanks', 'wa'),
        e('e9', 'wa', 'log-thanks'),
      ],
      variables: [],
    },
  },

  // Batch 6 spec #104 — Meeting notes → decisions + action items. Distinct
  // from podcast-to-show-notes (show notes) and daily-remote-standup-digest
  // (standup round-up): this turns a meeting transcript into filed decisions
  // and owned action items.
  {
    id: 'meeting-notes-action-items',
    name: 'Meeting notes → decisions + action items digest',
    description: 'Meeting-notes webhook (paste the transcript or your raw notes) → AI extracts the decisions made and the action items with owners and due dates → everything is filed in your decisions sheet and a digest posts to the team Slack channel, so the meeting survives past the meeting.',
    category: 'Productivity',
    premium: true,
    sampleInput: { meeting_title: 'Weekly growth review', team: '#growth', meeting_date: '2026-11-19', lead_name: 'Sarah', notes: 'Discussed the Q4 pipeline. Decision: shift 10% of ad budget to search. Ana to draft the new ad set by Friday. Ben to fix the checkout timeout before Monday. Next review Monday.' },
    definition: {
      nodes: [
        n('webhook', 'webhook_trigger', 0, 100, { label: 'Meeting notes webhook', method: 'POST', path: 'meeting-notes' }),
        n('ai', 'ai_agent', 250, 100, { label: 'Extract decisions and actions', provider: 'openai', model: 'gpt-4o-mini', systemPrompt: 'You are a chief of staff. Read the meeting notes and extract ONLY what was actually said — never invent decisions or owners. Format: decisions as a short list of what was agreed; action_items as lines of "owner — task — due" (write "unassigned" when no owner was named; "no due date" when none was given).\n\nReply with ONLY JSON: {"summary": string, "decisions": string, "action_items": string}.', userMessage: 'Meeting: {{ webhook.trigger.meeting_title }} ({{ webhook.trigger.meeting_date }})\nLead: {{ webhook.trigger.lead_name }}\nNotes/transcript:\n{{ webhook.trigger.notes }}', maxTokens: 450, temperature: 0.2, credentialId: '' }),
        n('parse', 'mapper', 500, 100, { label: 'Read the extraction', input: aiJson('ai'), mapping: '{"summary": "summary", "decisions": "decisions", "action_items": "action_items"}' }),
        n('approve', 'human_approval', 750, 100, { label: 'Approve the digest', message: '{{ webhook.trigger.meeting_title }} ({{ webhook.trigger.meeting_date }}):\n\n{{ parse.result.summary }}\n\nDecisions: {{ parse.result.decisions }}\n\nAction items:\n{{ parse.result.action_items }}\n\nFile and post to {{ webhook.trigger.team }}?', expiresInMinutes: 120 }),
        sheetAppend('log', 1000, 100, 'File the meeting row', 'Meeting decisions!A:E', ['{{ webhook.trigger.meeting_date }}', '{{ webhook.trigger.meeting_title }}', '{{ parse.result.decisions }}', '{{ parse.result.action_items }}', 'Filed']),
        n('slack', 'slack_message', 1250, 100, { label: 'Post the digest', channel: '{{ webhook.trigger.team }}', text: '{{ webhook.trigger.meeting_title }} ({{ webhook.trigger.meeting_date }}) — {{ parse.result.summary }}\n\nDecisions: {{ parse.result.decisions }}\n\nAction items:\n{{ parse.result.action_items }}', credentialId: '' }),
      ],
      edges: [
        e('e1', 'webhook', 'ai'),
        e('e2', 'ai', 'parse'),
        e('e3', 'parse', 'approve'),
        e('e4', 'approve', 'log'),
        e('e5', 'approve', 'slack'),
      ],
      variables: [],
    },
  },

  // Batch 6 spec #105 — RFP intake router. Distinct from
  // proposal-follow-up-sequence (chasing a sent proposal): this triages a NEW
  // inbound RFP into pursue / pass before anyone burns a day on the draft.
  {
    id: 'ai-rfp-requirement-extractor',
    name: 'RFP in → go / no-go triage',
    description: 'RFP webhook → AI pulls out the requirements, scores the fit against your strengths and returns go or no-go with reasons → go: you approve the pursuit, #sales gets the brief and the pursuit is filed → no-go: the pass decision and reasons go to #sales and the RFP is archived in the sheet.',
    category: 'Sales',
    premium: true,
    sampleInput: { company: 'Meridian Retail Group', contact_email: 'procurement@meridian.example', rfp_summary: 'Retail group of 40 stores wants automated stock reorder alerts and a supplier follow-up bot across 3 countries.', budget: '60000', deadline: '2026-12-15' },
    definition: {
      nodes: [
        n('webhook', 'webhook_trigger', 0, 100, { label: 'RFP received webhook', method: 'POST', path: 'rfp-received' }),
        n('ai', 'ai_agent', 250, 100, { label: 'Triage the RFP', provider: 'openai', model: 'gpt-4o-mini', systemPrompt: 'You are a salesops triage analyst. Read the RFP summary and decide: decision is "go" when the ask is automation/workflow work with a plausible budget and deadline, "no-go" when it is out of scope, unserious or underspecified with no way to qualify it. List the concrete requirements you can see, the reasons for your decision, and — for a go — the first three things to put in the proposal. Never invent requirements that are not in the summary.\n\nReply with ONLY JSON: {"decision": string ("go" or "no-go"), "requirements": string, "reasons": string, "first_draft_sections": string}.', userMessage: 'Company: {{ webhook.trigger.company }}\nRFP summary: {{ webhook.trigger.rfp_summary }}\nBudget: {{ webhook.trigger.budget }}\nDeadline: {{ webhook.trigger.deadline }}', maxTokens: 400, temperature: 0.2, credentialId: '' }),
        n('parse', 'mapper', 500, 100, { label: 'Read the triage', input: aiJson('ai'), mapping: '{"decision": "decision", "requirements": "requirements", "reasons": "reasons", "first_draft_sections": "first_draft_sections"}' }),
        n('cond', 'condition', 750, 100, { label: 'Go?', condition: 'String($["parse"].result.decision) === \'go\'' }),
        n('approve', 'human_approval', 1000, 0, { label: 'Approve the pursuit', message: 'RFP from {{ webhook.trigger.company }} (budget {{ webhook.trigger.budget }}, due {{ webhook.trigger.deadline }}):\n\nRequirements: {{ parse.result.requirements }}\n\nWhy go: {{ parse.result.reasons }}\n\nSuggested sections: {{ parse.result.first_draft_sections }}\n\nStart the pursuit?', expiresInMinutes: 240 }),
        n('slack-go', 'slack_message', 1250, 0, { label: 'Brief #sales', channel: '#sales', text: 'RFP GO — {{ webhook.trigger.company }} (budget {{ webhook.trigger.budget }}, due {{ webhook.trigger.deadline }}). Requirements: {{ parse.result.requirements }}. Draft sections: {{ parse.result.first_draft_sections }}. Owner approved this pursuit.', credentialId: '' }),
        sheetAppend('log-go', 1500, 0, 'File the pursuit', 'RFP pursuits!A:G', ['{{ webhook.trigger.company }}', '{{ webhook.trigger.deadline }}', '{{ webhook.trigger.budget }}', '{{ parse.result.requirements }}', 'Go', 'Pursuit approved', '{{ webhook.trigger.contact_email }}']),
        n('approve-pass', 'human_approval', 1000, 300, { label: 'Approve the pass decision', message: 'RFP NO-GO — {{ webhook.trigger.company }}.\n\nReasons: {{ parse.result.reasons }}\n\nArchive and flag the pass on #sales?', expiresInMinutes: 240 }),
        n('slack-pass', 'slack_message', 1250, 300, { label: 'Flag the pass', channel: '#sales', text: 'RFP NO-GO — {{ webhook.trigger.company }}. Reasons: {{ parse.result.reasons }}. Archived in the pursuits sheet; reply there within 24h if you disagree.', credentialId: '' }),
        sheetAppend('log-pass', 1500, 300, 'Archive the RFP', 'RFP pursuits!A:G', ['{{ webhook.trigger.company }}', '{{ webhook.trigger.deadline }}', '{{ webhook.trigger.budget }}', '{{ parse.result.requirements }}', 'No-go: {{ parse.result.reasons }}', 'Archived', '{{ webhook.trigger.contact_email }}']),
      ],
      edges: [
        e('e1', 'webhook', 'ai'),
        e('e2', 'ai', 'parse'),
        e('e3', 'parse', 'cond'),
        e('e4', 'cond', 'approve', 'true'),
        e('e5', 'approve', 'slack-go'),
        e('e6', 'slack-go', 'log-go'),
        e('e7', 'cond', 'approve-pass', 'false'),
        e('e8', 'approve-pass', 'slack-pass'),
        e('e9', 'slack-pass', 'log-pass'),
      ],
      variables: [],
    },
  },

  // Batch 6 spec #106 — Sales call notes → CRM + follow-up. Distinct from
  // linkedin-icebreaker-draft / stale-deal-follow-up-nudge (prospecting
  // nudges): this files a COMPLETED call and drafts the follow-up from what
  // was actually said.
  {
    id: 'sales-call-notes-crm-sync',
    name: 'Call transcript → CRM row + follow-up draft',
    description: 'Call-logged webhook → AI extracts the outcome (won / advanced / stalled / lost), the objections raised, the agreed next step and drafts the follow-up email from the transcript → you approve → the email goes to the contact, the call is filed in your CRM sheet and #sales gets the pipeline note.',
    category: 'Sales',
    premium: true,
    sampleInput: { rep_name: 'Sarah', company: 'Beta Logistics', contact_name: 'Tunde', contact_email: 'tunde@beta.example', call_date: '2026-11-19', transcript: 'Tunde loved the WhatsApp order verifier but pushed back on price for 12 seats. Asked for a case study from another logistics client. Agreed to send it and a 10-seat quote by Friday.' },
    definition: {
      nodes: [
        n('webhook', 'webhook_trigger', 0, 100, { label: 'Call logged webhook', method: 'POST', path: 'call-logged' }),
        n('ai', 'ai_agent', 250, 100, { label: 'Extract the call', provider: 'openai', model: 'gpt-4o-mini', systemPrompt: 'You are a sales enablement assistant. Read the call transcript and extract ONLY what was said: outcome is "won", "advanced", "stalled" or "lost"; objections are the pushbacks in the buyer\'s words; next_step is the agreed next action with its date; draft the follow-up email the rep should send (short, specific, no invented pricing or promises — quote only what the transcript supports).\n\nReply with ONLY JSON: {"outcome": string, "objections": string, "next_step": string, "followup_subject": string, "followup_body": string}.', userMessage: 'Rep: {{ webhook.trigger.rep_name }}\nCompany: {{ webhook.trigger.company }}\nContact: {{ webhook.trigger.contact_name }}\nCall date: {{ webhook.trigger.call_date }}\nTranscript:\n{{ webhook.trigger.transcript }}', maxTokens: 450, temperature: 0.3, credentialId: '' }),
        n('parse', 'mapper', 500, 100, { label: 'Read the extraction', input: aiJson('ai'), mapping: '{"outcome": "outcome", "objections": "objections", "next_step": "next_step", "followup_subject": "followup_subject", "followup_body": "followup_body"}' }),
        n('approve', 'human_approval', 750, 100, { label: 'Approve the follow-up', message: 'Call with {{ webhook.trigger.contact_name }} ({{ webhook.trigger.company }}): {{ parse.result.outcome }}\n\nObjections: {{ parse.result.objections }}\nNext step: {{ parse.result.next_step }}\n\nSend this follow-up?\n\n{{ parse.result.followup_body }}', expiresInMinutes: 120 }),
        n('email', 'gmail_send', 1000, 0, { label: 'Send the follow-up', to: '{{ webhook.trigger.contact_email }}', subject: '{{ parse.result.followup_subject }}', body: '{{ parse.result.followup_body }}\n\n— {{ webhook.trigger.rep_name }}', credentialId: '' }),
        sheetAppend('log', 1000, 200, 'File the CRM row', 'Call log!A:H', ['{{ webhook.trigger.call_date }}', '{{ webhook.trigger.company }}', '{{ webhook.trigger.contact_name }}', '{{ webhook.trigger.rep_name }}', '{{ parse.result.outcome }}', '{{ parse.result.objections }}', '{{ parse.result.next_step }}', 'Follow-up sent']),
        n('slack', 'slack_message', 1250, 100, { label: 'Post the pipeline note', channel: '#sales', text: '{{ webhook.trigger.rep_name }} × {{ webhook.trigger.company }}: {{ parse.result.outcome }}. Objections: {{ parse.result.objections }}. Next: {{ parse.result.next_step }}.', credentialId: '' }),
      ],
      edges: [
        e('e1', 'webhook', 'ai'),
        e('e2', 'ai', 'parse'),
        e('e3', 'parse', 'approve'),
        e('e4', 'approve', 'email'),
        e('e5', 'email', 'log'),
        e('e6', 'approve', 'slack'),
      ],
      variables: [],
    },
  },

  // Batch 6 spec #107 — Vendor contract expiry router. Distinct from
  // contract-probation-expiry-reminder (HR probation) and
  // lease-expiry-renewal-router (tenant leases): this watches VENDOR
  // contracts and routes the renewal decision before auto-renewal traps fire.
  {
    id: 'contract-expiry-vendor-router',
    name: 'Vendor contract check → renewal router',
    description: 'Contract-check webhook (fire it daily per contract, it carries days_left) → inside 90 days: AI drafts the renewal/renegotiation notice → you approve → the vendor gets the email, the owner gets the WhatsApp and the decision is filed → outside 90 days: the row is filed as "no action yet", nothing bothers anyone.',
    category: 'Legal',
    premium: true,
    sampleInput: { contract_name: 'Cleaning services MSA', vendor_name: 'SparkleServe Ltd', vendor_email: 'accounts@sparkleserve.example', owner_name: 'Sarah', owner_phone: '+2348099998888', expiry_date: '2027-01-15', days_left: '57', contract_value: '1800000' },
    definition: {
      nodes: [
        n('webhook', 'webhook_trigger', 0, 100, { label: 'Contract check webhook', method: 'POST', path: 'contract-check' }),
        n('cond', 'condition', 250, 100, { label: 'Inside 90 days?', condition: 'Number($["webhook"].trigger.days_left || 0) <= 90' }),
        n('ai', 'ai_agent', 500, 0, { label: 'Draft the renewal notice', provider: 'openai', model: 'gpt-4o-mini', systemPrompt: 'You are a procurement assistant. Draft a renewal notice email for an expiring vendor contract: state the contract, the expiry date and the current value, ask the vendor to confirm renewal terms or submit a revised proposal, set a 14-day reply window. Plain text, firm and polite.\n\nReply with ONLY JSON: {"subject": string, "notice_text": string, "wa_text": string}. wa_text is a 2-sentence WhatsApp version for the internal owner.', userMessage: 'Contract: {{ webhook.trigger.contract_name }}\nVendor: {{ webhook.trigger.vendor_name }}\nExpiry: {{ webhook.trigger.expiry_date }} ({{ webhook.trigger.days_left }} days left)\nValue: {{ webhook.trigger.contract_value }}', maxTokens: 350, temperature: 0.3, credentialId: '' }),
        n('parse', 'mapper', 750, 0, { label: 'Read the notice', input: aiJson('ai'), mapping: '{"subject": "subject", "notice_text": "notice_text", "wa_text": "wa_text"}' }),
        n('approve', 'human_approval', 1000, 0, { label: 'Approve the renewal notice', message: '{{ webhook.trigger.contract_name }} expires {{ webhook.trigger.expiry_date }} ({{ webhook.trigger.days_left }} days):\n\n{{ parse.result.notice_text }}\n\nSend to the vendor and alert the owner?', expiresInMinutes: 240 }),
        n('email', 'gmail_send', 1250, 0, { label: 'Email the vendor', to: '{{ webhook.trigger.vendor_email }}', subject: '{{ parse.result.subject }}', body: '{{ parse.result.notice_text }}', credentialId: '' }),
        n('wa', 'whatsapp_message', 1250, 200, { label: 'WhatsApp the owner', to: '{{ webhook.trigger.owner_phone }}', body: '{{ webhook.trigger.owner_name }}, {{ webhook.trigger.contract_name }} ({{ webhook.trigger.vendor_name }}) expires {{ webhook.trigger.expiry_date }} — renewal notice sent. {{ parse.result.wa_text }}', credentialId: '' }),
        sheetAppend('log-act', 1500, 100, 'File the renewal decision', 'Contract renewals!A:G', ['{{ webhook.trigger.contract_name }}', '{{ webhook.trigger.vendor_name }}', '{{ webhook.trigger.expiry_date }}', '{{ webhook.trigger.days_left }} days left', 'Renewal notice sent', 'Awaiting vendor reply', '{{ webhook.trigger.owner_name }}']),
        n('set-quiet', 'set_variable', 500, 300, { label: 'Mark as monitored', variableName: 'disposition', value: '{{ webhook.trigger.contract_name }} ({{ webhook.trigger.vendor_name }}) has {{ webhook.trigger.days_left }} days left — no action yet, monitored.' }),
      ],
      edges: [
        e('e1', 'webhook', 'cond'),
        e('e2', 'cond', 'ai', 'true'),
        e('e3', 'ai', 'parse'),
        e('e4', 'parse', 'approve'),
        e('e5', 'approve', 'email'),
        e('e6', 'email', 'wa'),
        e('e7', 'wa', 'log-act'),
        e('e8', 'cond', 'set-quiet', 'false'),
      ],
      variables: [],
    },
  },

  // Batch 6 spec #108 — NDA dispatch. No signature mechanic existed (the
  // platform has no e-sign node — the flow uses your e-sign tool's link).
  {
    id: 'nda-signature-dispatch',
    name: 'New vendor → NDA sign request',
    description: 'New-vendor webhook → AI writes the NDA sign request with what data the vendor will touch and why the NDA matters → you approve → the vendor gets the sign-request email with your e-sign link and a WhatsApp heads-up, and the dispatch is tracked in your NDA sheet.',
    category: 'Legal',
    premium: true,
    sampleInput: { vendor_name: 'Kudi Analytics Ltd', vendor_contact_person: 'Ngozi', vendor_email: 'ngozi@kudi.example', vendor_phone: '+2348033332222', company_name: 'Acme Ltd', data_scope: 'Will receive monthly purchase ledgers to build the spend dashboard', signature_link: 'https://sign.acme.example/nda/kudi-2026' },
    definition: {
      nodes: [
        n('webhook', 'webhook_trigger', 0, 100, { label: 'New vendor webhook', method: 'POST', path: 'new-vendor' }),
        n('ai', 'ai_agent', 250, 100, { label: 'Write the sign request', provider: 'openai', model: 'gpt-4o-mini', systemPrompt: 'You are a legal operations assistant. Write an NDA sign request email: greet the contact, name the two companies, state plainly what data the vendor will touch and why the mutual NDA is required before any data moves, point at the sign link, give a 5-business-day window. Plain text, courteous, no legalese beyond the essential.\n\nReply with ONLY JSON: {"subject": string, "email_body": string, "wa_text": string}. wa_text is a 1-sentence WhatsApp heads-up with the sign link.', userMessage: 'Company: {{ webhook.trigger.company_name }}\nVendor: {{ webhook.trigger.vendor_name }}\nContact: {{ webhook.trigger.vendor_contact_person }}\nData the vendor will touch: {{ webhook.trigger.data_scope }}\nSign link: {{ webhook.trigger.signature_link }}', maxTokens: 350, temperature: 0.3, credentialId: '' }),
        n('parse', 'mapper', 500, 100, { label: 'Read the request', input: aiJson('ai'), mapping: '{"subject": "subject", "email_body": "email_body", "wa_text": "wa_text"}' }),
        n('approve', 'human_approval', 750, 100, { label: 'Approve the sign request', message: 'NDA dispatch to {{ webhook.trigger.vendor_name }} ({{ webhook.trigger.vendor_contact_person }}):\n\n{{ parse.result.email_body }}\n\nSend the sign request?', expiresInMinutes: 240 }),
        n('email', 'gmail_send', 1000, 0, { label: 'Email the sign request', to: '{{ webhook.trigger.vendor_email }}', subject: '{{ parse.result.subject }}', body: '{{ parse.result.email_body }}', credentialId: '' }),
        n('wa', 'whatsapp_message', 1000, 200, { label: 'WhatsApp the heads-up', to: '{{ webhook.trigger.vendor_phone }}', body: 'Hi {{ webhook.trigger.vendor_contact_person }} — {{ parse.result.wa_text }}', credentialId: '' }),
        sheetAppend('log', 1250, 100, 'Track the dispatch', 'NDA tracking!A:F', ['{{ webhook.trigger.vendor_name }}', '{{ webhook.trigger.vendor_contact_person }}', '{{ webhook.trigger.data_scope }}', 'Request sent', '{{ webhook.trigger.signature_link }}', 'Awaiting signature']),
      ],
      edges: [
        e('e1', 'webhook', 'ai'),
        e('e2', 'ai', 'parse'),
        e('e3', 'parse', 'approve'),
        e('e4', 'approve', 'email'),
        e('e5', 'email', 'wa'),
        e('e6', 'wa', 'log'),
      ],
      variables: [],
    },
  },

  // Batch 6 spec #109 — Paid order → invoice doc. Distinct from
  // timesheet-monthly-invoice (consulting timesheet billing) and
  // overdue-invoice-chaser (chasing unpaid ones): this issues the billing
  // document the moment a payment lands.
  {
    id: 'invoice-paid-billing-doc',
    name: 'Payment in → itemised invoice doc',
    description: 'Payment-received webhook → AI writes the itemised invoice summary from what was actually bought (it never invents line items or amounts) → you approve → the customer gets the invoice on email and WhatsApp and the issued row is filed in your revenue sheet.',
    category: 'Finance',
    premium: true,
    sampleInput: { company_name: 'Acme Ltd', customer_name: 'Ana Lopez', customer_email: 'ana@x.com', customer_phone: '+2348011112222', order_ref: 'ORD-2026-0771', amount: '145000', currency: 'NGN', items_purchased: 'Pro plan × 12 months (120,000); onboarding pack × 1 (25,000)', payment_date: '2026-11-19' },
    definition: {
      nodes: [
        n('webhook', 'webhook_trigger', 0, 100, { label: 'Payment received webhook', method: 'POST', path: 'payment-received' }),
        n('ai', 'ai_agent', 250, 100, { label: 'Write the invoice summary', provider: 'openai', model: 'gpt-4o-mini', systemPrompt: 'You are a billing assistant. Write an itemised invoice summary from the payment data. Use ONLY the items and amounts provided — never invent or reprice line items. Sum the provided items; if the sum does not equal the total, say so in a "discrepancy" line instead of adjusting anything. Plain text, ready to paste into the invoice doc.\n\nReply with ONLY JSON: {"summary_lines": string, "email_body": string}.', userMessage: 'Company: {{ webhook.trigger.company_name }}\nCustomer: {{ webhook.trigger.customer_name }}\nOrder ref: {{ webhook.trigger.order_ref }}\nAmount: {{ webhook.trigger.amount }} {{ webhook.trigger.currency }}\nItems: {{ webhook.trigger.items_purchased }}\nPayment date: {{ webhook.trigger.payment_date }}', maxTokens: 400, temperature: 0, credentialId: '' }),
        n('parse', 'mapper', 500, 100, { label: 'Read the summary', input: aiJson('ai'), mapping: '{"summary_lines": "summary_lines", "email_body": "email_body"}' }),
        n('approve', 'human_approval', 750, 100, { label: 'Approve the invoice', message: 'Invoice {{ webhook.trigger.order_ref }} for {{ webhook.trigger.customer_name }} ({{ webhook.trigger.amount }} {{ webhook.trigger.currency }}):\n\n{{ parse.result.summary_lines }}\n\nIssue to the customer on email + WhatsApp?', expiresInMinutes: 120 }),
        n('email', 'gmail_send', 1000, 0, { label: 'Email the invoice', to: '{{ webhook.trigger.customer_email }}', subject: 'Invoice {{ webhook.trigger.order_ref }} — {{ webhook.trigger.amount }} {{ webhook.trigger.currency }} paid', body: '{{ parse.result.email_body }}\n\n— {{ webhook.trigger.company_name }}', credentialId: '' }),
        n('wa', 'whatsapp_message', 1000, 200, { label: 'WhatsApp the invoice', to: '{{ webhook.trigger.customer_phone }}', body: 'Hi {{ webhook.trigger.customer_name }}, payment confirmed for {{ webhook.trigger.order_ref }} ({{ webhook.trigger.amount }} {{ webhook.trigger.currency }}). Your itemised invoice is in your email. Thank you!', credentialId: '' }),
        sheetAppend('log', 1250, 100, 'File the issued invoice', 'Invoices issued!A:G', ['{{ webhook.trigger.payment_date }}', '{{ webhook.trigger.order_ref }}', '{{ webhook.trigger.customer_name }}', '{{ webhook.trigger.amount }} {{ webhook.trigger.currency }}', '{{ parse.result.summary_lines }}', 'Issued', '{{ webhook.trigger.company_name }}']),
      ],
      edges: [
        e('e1', 'webhook', 'ai'),
        e('e2', 'ai', 'parse'),
        e('e3', 'parse', 'approve'),
        e('e4', 'approve', 'email'),
        e('e5', 'email', 'wa'),
        e('e6', 'wa', 'log'),
      ],
      variables: [],
    },
  },

  // Batch 6 spec #110 — Statement-line reconciliation. Distinct from starter
  // bank-alert-to-expense-sheet (logging spend rows): this MATCHES incoming
  // statement lines against open invoices so receivables clear themselves.
  {
    id: 'bank-statement-recon-matcher',
    name: 'Statement line → open-invoice matcher',
    description: 'Bank statement webhook → reads your open-invoices sheet → AI matches the payment to the right invoice (amount, payer and reference together) → matched: the reconciled row is filed and your accountant is emailed → unmatched: the exception is filed and #finance gets the alert, so nothing sits unapplied.',
    category: 'Finance',
    premium: true,
    sampleInput: { bank: 'GTBank', amount: '2500000', currency: 'NGN', payer_name: 'Meridian Retail Group', payment_date: '2026-11-19', reference: 'INV-2026-0341 TRF', accountant_email: 'finance@acme.example' },
    definition: {
      nodes: [
        n('webhook', 'webhook_trigger', 0, 100, { label: 'Statement line webhook', method: 'POST', path: 'statement-line' }),
        sheetRead('invoices', 250, 100, 'Read open invoices', 'Open invoices!A1:H300'),
        n('ai', 'ai_agent', 500, 100, { label: 'Match the payment', provider: 'openai', model: 'gpt-4o-mini', systemPrompt: 'You are an accounts-receivable reconciler. Match the statement line against the open invoices using amount, payer name and reference together — never on one field alone. matched is "true" only when one invoice clearly matches; if two invoices could match, or the amount is a partial payment, matched is "false" and you say why. Never invent an invoice number.\n\nReply with ONLY JSON: {"matched": string ("true"/"false"), "invoice_ref": string, "match_reason": string}.', userMessage: 'Statement line: {{ webhook.trigger.amount }} {{ webhook.trigger.currency }} from {{ webhook.trigger.payer_name }} on {{ webhook.trigger.payment_date }}, reference: {{ webhook.trigger.reference }}\n\nOpen invoices:\n{{ invoices.records }}', maxTokens: 300, temperature: 0, credentialId: '' }),
        n('parse', 'mapper', 750, 100, { label: 'Read the match', input: aiJson('ai'), mapping: '{"matched": "matched", "invoice_ref": "invoice_ref", "match_reason": "match_reason"}' }),
        n('cond', 'condition', 1000, 100, { label: 'Clear match?', condition: 'String($["parse"].result.matched) === \'true\'' }),
        n('approve-clear', 'human_approval', 1250, 0, { label: 'Approve the reconciliation', message: 'Match found: {{ webhook.trigger.amount }} {{ webhook.trigger.currency }} from {{ webhook.trigger.payer_name }} → {{ parse.result.invoice_ref }}\n\n{{ parse.result.match_reason }}\n\nFile the reconciliation and email the accountant?', expiresInMinutes: 240 }),
        n('email-clear', 'gmail_send', 1500, 0, { label: 'Email the accountant', to: '{{ webhook.trigger.accountant_email }}', subject: 'Reconciled: {{ webhook.trigger.amount }} {{ webhook.trigger.currency }} → {{ parse.result.invoice_ref }}', body: 'Statement line {{ webhook.trigger.amount }} {{ webhook.trigger.currency }} from {{ webhook.trigger.payer_name }} ({{ webhook.trigger.reference }}) matched {{ parse.result.invoice_ref }}. Reason: {{ parse.result.match_reason }}. Filed in Reconciled payments.', credentialId: '' }),
        sheetAppend('log-clear', 1750, 0, 'File the reconciliation', 'Reconciled payments!A:G', ['{{ webhook.trigger.payment_date }}', '{{ webhook.trigger.bank }}', '{{ webhook.trigger.amount }} {{ webhook.trigger.currency }}', '{{ webhook.trigger.payer_name }}', '{{ parse.result.invoice_ref }}', 'Matched', '{{ parse.result.match_reason }}']),
        n('approve-open', 'human_approval', 1250, 300, { label: 'Approve the exception alert', message: 'UNMATCHED statement line: {{ webhook.trigger.amount }} {{ webhook.trigger.currency }} from {{ webhook.trigger.payer_name }} ({{ webhook.trigger.reference }}).\n\n{{ parse.result.match_reason }}\n\nAlert #finance and file the exception?', expiresInMinutes: 240 }),
        n('slack-open', 'slack_message', 1500, 300, { label: 'Alert #finance', channel: '#finance', text: 'UNMATCHED statement line: {{ webhook.trigger.amount }} {{ webhook.trigger.currency }} from {{ webhook.trigger.payer_name }} (ref {{ webhook.trigger.reference }}). {{ parse.result.match_reason }}. Please apply it manually — exception filed.', credentialId: '' }),
        sheetAppend('log-open', 1750, 300, 'File the exception', 'Reconciled payments!A:G', ['{{ webhook.trigger.payment_date }}', '{{ webhook.trigger.bank }}', '{{ webhook.trigger.amount }} {{ webhook.trigger.currency }}', '{{ webhook.trigger.payer_name }}', 'Unmatched', 'Exception', '{{ parse.result.match_reason }}']),
      ],
      edges: [
        e('e1', 'webhook', 'invoices'),
        e('e2', 'invoices', 'ai'),
        e('e3', 'ai', 'parse'),
        e('e4', 'parse', 'cond'),
        e('e5', 'cond', 'approve-clear', 'true'),
        e('e6', 'approve-clear', 'email-clear'),
        e('e7', 'email-clear', 'log-clear'),
        e('e8', 'cond', 'approve-open', 'false'),
        e('e9', 'approve-open', 'slack-open'),
        e('e10', 'slack-open', 'log-open'),
      ],
      variables: [],
    },
  },

  // Batch 6 spec #111 — Payroll cutoff approval. Distinct from
  // expense-claim-manager-approval (single claims): this is the payroll RUN
  // gate — timesheets in, variance summary out, owner approves before money
  // moves.
  {
    id: 'payroll-cutoff-approval',
    name: 'Payroll cutoff → variance check + approval',
    description: 'Payroll-cutoff webhook → reads your timesheet-totals sheet → AI sums the totals, flags anomalies (missing hours, overtime spikes, ghost rows) and states whether the run is ready → you approve with the anomalies in front of you → finance gets the payroll summary email and the run is filed. Payroll never moves on a bad sheet again.',
    category: 'HR',
    premium: true,
    sampleInput: { period: 'November 2026 (1st half)', cutoff_date: '2026-11-24', staff_count: '14', finance_email: 'payroll@acme.example', finance_phone: '+2348055554444' },
    definition: {
      nodes: [
        n('webhook', 'webhook_trigger', 0, 100, { label: 'Payroll cutoff webhook', method: 'POST', path: 'payroll-cutoff' }),
        sheetRead('totals', 250, 100, 'Read timesheet totals', 'Timesheet totals!A1:H300'),
        n('ai', 'ai_agent', 500, 100, { label: 'Check the run', provider: 'openai', model: 'gpt-4o-mini', systemPrompt: 'You are a payroll controller. Read the timesheet totals for the run: sum the payable totals, flag anomalies (zero hours, unrealistic overtime, duplicate rows, missing staff vs the expected headcount), and state ready as "true" only when the numbers add up cleanly. Show your working — list what you summed and every anomaly.\n\nReply with ONLY JSON: {"ready": string ("true"/"false"), "totals_summary": string, "anomalies_text": string}.', userMessage: 'Period: {{ webhook.trigger.period }}\nExpected staff: {{ webhook.trigger.staff_count }}\nCutoff: {{ webhook.trigger.cutoff_date }}\n\nTimesheet totals:\n{{ totals.records }}', maxTokens: 450, temperature: 0, credentialId: '' }),
        n('parse', 'mapper', 750, 100, { label: 'Read the check', input: aiJson('ai'), mapping: '{"ready": "ready", "totals_summary": "totals_summary", "anomalies_text": "anomalies_text"}' }),
        n('approve', 'human_approval', 1000, 100, { label: 'Approve the payroll run', message: 'Payroll {{ webhook.trigger.period }} ({{ webhook.trigger.staff_count }} staff):\n\n{{ parse.result.totals_summary }}\n\nAnomalies: {{ parse.result.anomalies_text }}\n\nAI readiness: {{ parse.result.ready }}\n\nRelease to finance?', expiresInMinutes: 240 }),
        n('email', 'gmail_send', 1250, 100, { label: 'Email finance the run', to: '{{ webhook.trigger.finance_email }}', subject: 'Payroll {{ webhook.trigger.period }} — approved for processing', body: '{{ parse.result.totals_summary }}\n\nAnomalies noted at approval: {{ parse.result.anomalies_text }}\n\nApproved by the owner before release.', credentialId: '' }),
        n('wa', 'whatsapp_message', 1500, 100, { label: 'Confirm to finance', to: '{{ webhook.trigger.finance_phone }}', body: 'Payroll {{ webhook.trigger.period }} approved — {{ parse.result.totals_summary }}. Full breakdown is in finance email.', credentialId: '' }),
        sheetAppend('log', 1750, 100, 'File the run', 'Payroll runs!A:F', ['{{ webhook.trigger.period }}', '{{ webhook.trigger.cutoff_date }}', '{{ parse.result.totals_summary }}', '{{ parse.result.anomalies_text }}', 'Approved and released', '{{ webhook.trigger.staff_count }} staff']),
      ],
      edges: [
        e('e1', 'webhook', 'totals'),
        e('e2', 'totals', 'ai'),
        e('e3', 'ai', 'parse'),
        e('e4', 'parse', 'approve'),
        e('e5', 'approve', 'email'),
        e('e6', 'email', 'wa'),
        e('e7', 'wa', 'log'),
      ],
      variables: [],
    },
  },

  // Batch 6 spec #112 — Insurance FNOL intake. No insurance mechanic existed;
  // this is the first insurance template (claims intake + adjuster routing).
  {
    id: 'insurance-claim-intake-router',
    name: 'Claim submitted → FNOL check + adjuster router',
    description: 'Claim-submission webhook → AI checks the first notice of loss against the mandatory intake set (policy, incident date, description, supporting docs), grades severity and writes the customer acknowledgement → complete: the customer gets the ack on WhatsApp, the adjuster is emailed and the claim is filed → incomplete: the customer gets exactly what is missing on WhatsApp and the claim is filed open.',
    category: 'Insurance',
    premium: true,
    sampleInput: { policy_number: 'POL-2026-8842', customer_name: 'Ana Lopez', customer_phone: '+2348011112222', customer_email: 'ana@x.com', claim_type: 'Motor — rear-end collision', incident_date: '2026-11-17', description: 'Rear-ended at a light on Lekki-Epe; bumper and boot damaged; no injuries.', docs_provided: 'Driver licence, photos of damage', adjuster_email: 'claims@insure.example' },
    definition: {
      nodes: [
        n('webhook', 'webhook_trigger', 0, 100, { label: 'Claim submitted webhook', method: 'POST', path: 'claim-submitted' }),
        n('ai', 'ai_agent', 250, 100, { label: 'Check the FNOL', provider: 'openai', model: 'gpt-4o-mini', systemPrompt: 'You are a claims intake checker. A complete motor/property FNOL needs: policy number, incident date, loss description and at least one supporting document (photos, licence, police report). Check the submission: complete is "true" only when all four are present; missing_docs lists exactly what is absent (empty when complete). Grade severity from the description: "high" (injury, theft, write-off language), "medium" (significant damage), "low" (cosmetic). Write a short customer acknowledgement that states the claim reference and the next step — never admit liability or promise a payout.\n\nReply with ONLY JSON: {"complete": string ("true"/"false"), "missing_docs": string, "severity": string ("low"/"medium"/"high"), "ack_text": string}.', userMessage: 'Policy: {{ webhook.trigger.policy_number }}\nClaim type: {{ webhook.trigger.claim_type }}\nIncident date: {{ webhook.trigger.incident_date }}\nDescription: {{ webhook.trigger.description }}\nDocs provided: {{ webhook.trigger.docs_provided }}\nCustomer: {{ webhook.trigger.customer_name }}', maxTokens: 350, temperature: 0, credentialId: '' }),
        n('parse', 'mapper', 500, 100, { label: 'Read the FNOL check', input: aiJson('ai'), mapping: '{"complete": "complete", "missing_docs": "missing_docs", "severity": "severity", "ack_text": "ack_text"}' }),
        n('cond', 'condition', 750, 100, { label: 'FNOL complete?', condition: 'String($["parse"].result.complete) === \'true\'' }),
        n('approve-ack', 'human_approval', 1000, 0, { label: 'Approve the acknowledgement', message: 'FNOL complete for {{ webhook.trigger.customer_name }} ({{ webhook.trigger.policy_number }}, severity {{ parse.result.severity }}):\n\n{{ parse.result.ack_text }}\n\nAcknowledge the customer and route to the adjuster?', expiresInMinutes: 120 }),
        n('wa-ack', 'whatsapp_message', 1250, 0, { label: 'Acknowledge to the customer', to: '{{ webhook.trigger.customer_phone }}', body: 'Hi {{ webhook.trigger.customer_name }}, {{ parse.result.ack_text }}', credentialId: '' }),
        n('email-adjuster', 'gmail_send', 1250, 200, { label: 'Route to the adjuster', to: '{{ webhook.trigger.adjuster_email }}', subject: 'New {{ parse.result.severity }}-severity claim — policy {{ webhook.trigger.policy_number }}', body: 'Claim type: {{ webhook.trigger.claim_type }}\nIncident: {{ webhook.trigger.incident_date }}\nDescription: {{ webhook.trigger.description }}\nDocs: {{ webhook.trigger.docs_provided }}\n\nFNOL complete. Customer acknowledged. Please pick up the file.', credentialId: '' }),
        sheetAppend('log-complete', 1500, 100, 'File the claim', 'Claims register!A:H', ['{{ webhook.trigger.policy_number }}', '{{ webhook.trigger.customer_name }}', '{{ webhook.trigger.claim_type }}', '{{ webhook.trigger.incident_date }}', '{{ parse.result.severity }}', 'FNOL complete', 'Adjuster routed', '{{ webhook.trigger.customer_phone }}']),
        n('approve-request', 'human_approval', 1000, 400, { label: 'Approve the docs request', message: 'Claim for {{ webhook.trigger.customer_name }} ({{ webhook.trigger.policy_number }}) is incomplete — missing: {{ parse.result.missing_docs }}\n\nRequest the missing documents?', expiresInMinutes: 120 }),
        n('wa-missing', 'whatsapp_message', 1250, 400, { label: 'Request the missing docs', to: '{{ webhook.trigger.customer_phone }}', body: 'Hi {{ webhook.trigger.customer_name }}, your claim for policy {{ webhook.trigger.policy_number }} needs: {{ parse.result.missing_docs }}. Reply here or upload in the portal and we will pick it up immediately.', credentialId: '' }),
        sheetAppend('log-open', 1500, 400, 'File the open claim', 'Claims register!A:H', ['{{ webhook.trigger.policy_number }}', '{{ webhook.trigger.customer_name }}', '{{ webhook.trigger.claim_type }}', '{{ webhook.trigger.incident_date }}', '{{ parse.result.severity }}', 'Docs requested', 'Open', '{{ webhook.trigger.customer_phone }}']),
      ],
      edges: [
        e('e1', 'webhook', 'ai'),
        e('e2', 'ai', 'parse'),
        e('e3', 'parse', 'cond'),
        e('e4', 'cond', 'approve-ack', 'true'),
        e('e5', 'approve-ack', 'wa-ack'),
        e('e6', 'approve-ack', 'email-adjuster'),
        e('e7', 'wa-ack', 'log-complete'),
        e('e8', 'email-adjuster', 'log-complete'),
        e('e9', 'cond', 'approve-request', 'false'),
        e('e10', 'approve-request', 'wa-missing'),
        e('e11', 'wa-missing', 'log-open'),
      ],
      variables: [],
    },
  },

  // Batch 6 spec #113 — Policy renewal router. Distinct from
  // lease-expiry-renewal-router (property leases): this is the insurance
  // renewal gate with a lapse-risk branch (multi-claim policies get the
  // manager approval instead of the standard reminder).
  {
    id: 'policy-renewal-retention-router',
    name: 'Policy renewal due → standard or retention router',
    description: 'Policy-renewal webhook → AI writes the renewal reminder with the premium and what happens if it lapses → low-risk policies (no claims in the last year): you approve the standard reminder → the customer gets it on email and WhatsApp → multi-claim policies: you approve the retention offer instead and the account manager gets the save-call task — the renewal is filed either way.',
    category: 'Insurance',
    premium: true,
    sampleInput: { policy_number: 'POL-2026-2210', policy_type: 'Motor comprehensive', customer_name: 'Ben Adisa', customer_phone: '+2348022223333', customer_email: 'ben@x.com', renewal_date: '2026-12-09', premium: '310000', currency: 'NGN', claims_last_year: '2', account_manager_phone: '+2348066665555' },
    definition: {
      nodes: [
        n('webhook', 'webhook_trigger', 0, 100, { label: 'Policy renewal webhook', method: 'POST', path: 'policy-renewal-due' }),
        n('ai', 'ai_agent', 250, 100, { label: 'Write the renewal reminder', provider: 'openai', model: 'gpt-4o-mini', systemPrompt: 'You are an insurance renewals assistant. Write a renewal reminder: policy type, renewal date, premium, and one plain line on the cover the customer loses if it lapses (state it factually, never scare or threaten). For a customer with claims in the last year, add one respectful line acknowledging the relationship. Plain text.\n\nReply with ONLY JSON: {"subject": string, "email_body": string, "wa_text": string}.', userMessage: 'Policy: {{ webhook.trigger.policy_number }} ({{ webhook.trigger.policy_type }})\nCustomer: {{ webhook.trigger.customer_name }}\nRenewal date: {{ webhook.trigger.renewal_date }}\nPremium: {{ webhook.trigger.premium }} {{ webhook.trigger.currency }}\nClaims in the last year: {{ webhook.trigger.claims_last_year }}', maxTokens: 350, temperature: 0.3, credentialId: '' }),
        n('parse', 'mapper', 500, 100, { label: 'Read the reminder', input: aiJson('ai'), mapping: '{"subject": "subject", "email_body": "email_body", "wa_text": "wa_text"}' }),
        n('cond', 'condition', 750, 100, { label: 'Lapse risk (claims last year)?', condition: 'Number($["webhook"].trigger.claims_last_year || 0) >= 2' }),
        n('approve-retain', 'human_approval', 1000, 0, { label: 'Approve the retention offer', message: '{{ webhook.trigger.customer_name }} ({{ webhook.trigger.policy_number }}) has {{ webhook.trigger.claims_last_year }} claims in the last year — lapse risk.\n\n{{ parse.result.email_body }}\n\nSend the retention reminder and open the save-call task?', expiresInMinutes: 240 }),
        n('email-retain', 'gmail_send', 1250, 0, { label: 'Email the retention reminder', to: '{{ webhook.trigger.customer_email }}', subject: '{{ parse.result.subject }}', body: '{{ parse.result.email_body }}', credentialId: '' }),
        n('wa-retain', 'whatsapp_message', 1250, 200, { label: 'WhatsApp the reminder', to: '{{ webhook.trigger.customer_phone }}', body: 'Hi {{ webhook.trigger.customer_name }} — {{ parse.result.wa_text }}', credentialId: '' }),
        sheetAppend('task-retain', 1500, 0, 'Open the save-call task', 'Renewal saves!A:E', ['{{ webhook.trigger.policy_number }}', '{{ webhook.trigger.customer_name }}', '{{ webhook.trigger.renewal_date }}', 'Save call needed — {{ webhook.trigger.claims_last_year }} claims last year', 'Open']),
        n('approve-std', 'human_approval', 1000, 400, { label: 'Approve the standard reminder', message: '{{ webhook.trigger.customer_name }} ({{ webhook.trigger.policy_number }}) renews {{ webhook.trigger.renewal_date }} ({{ webhook.trigger.premium }} {{ webhook.trigger.currency }}):\n\n{{ parse.result.email_body }}\n\nSend the reminder?', expiresInMinutes: 240 }),
        n('email-std', 'gmail_send', 1250, 400, { label: 'Email the reminder', to: '{{ webhook.trigger.customer_email }}', subject: '{{ parse.result.subject }}', body: '{{ parse.result.email_body }}', credentialId: '' }),
        n('wa-std', 'whatsapp_message', 1250, 600, { label: 'WhatsApp the reminder', to: '{{ webhook.trigger.customer_phone }}', body: 'Hi {{ webhook.trigger.customer_name }} — {{ parse.result.wa_text }}', credentialId: '' }),
        sheetAppend('log-std', 1500, 400, 'File the renewal', 'Policy renewals!A:G', ['{{ webhook.trigger.policy_number }}', '{{ webhook.trigger.customer_name }}', '{{ webhook.trigger.renewal_date }}', '{{ webhook.trigger.premium }} {{ webhook.trigger.currency }}', 'Reminder sent', 'Standard', 'No claims flag']),
      ],
      edges: [
        e('e1', 'webhook', 'ai'),
        e('e2', 'ai', 'parse'),
        e('e3', 'parse', 'cond'),
        e('e4', 'cond', 'approve-retain', 'true'),
        e('e5', 'approve-retain', 'email-retain'),
        e('e6', 'email-retain', 'wa-retain'),
        e('e7', 'wa-retain', 'task-retain'),
        e('e8', 'cond', 'approve-std', 'false'),
        e('e9', 'approve-std', 'email-std'),
        e('e10', 'email-std', 'wa-std'),
        e('e11', 'wa-std', 'log-std'),
      ],
      variables: [],
    },
  },

  // Batch 6 spec #114 — Loan application triage. Distinct from
  // high-value-transfer-fraud-alert / transfer-whitelist-gate (moving money):
  // this triages NEW credit applications into approve / review / decline
  // bands from the data the applicant actually submitted.
  {
    id: 'loan-application-triage-router',
    name: 'Loan application → approve / review / decline router',
    description: 'Loan-application webhook → AI assesses the submitted data into a credit band (approve / review / decline) with the reasons spelled out → approve: the offer email is drafted for your approval and the decision is filed → review: the underwriters get the file on Slack → decline: you approve the respectful decline notice → every band is filed in the decisions sheet.',
    category: 'Finance',
    premium: true,
    sampleInput: { applicant_name: 'Chidi Okafor', applicant_email: 'chidi@x.com', applicant_phone: '+2348044443333', loan_amount: '1500000', currency: 'NGN', purpose: 'Delivery van repair + working capital', income_monthly: '420000', employment_type: 'Sole trader (3 years trading)', branch_email: 'loans@acme.example' },
    definition: {
      nodes: [
        n('webhook', 'webhook_trigger', 0, 100, { label: 'Loan application webhook', method: 'POST', path: 'loan-application' }),
        n('ai', 'ai_agent', 250, 100, { label: 'Assess the application', provider: 'openai', model: 'gpt-4o-mini', systemPrompt: 'You are a credit analyst doing first-pass triage. band is "approve" only when the monthly obligation (amount / 12) is comfortably under a third of declared monthly income AND the purpose is concrete; "review" when the numbers are borderline, the purpose is vague or the employment type needs verification; "decline" when the obligation plainly exceeds what the income can carry. State the arithmetic in your assessment — never invent data that was not submitted.\n\nReply with ONLY JSON: {"band": string ("approve"/"review"/"decline"), "assessment": string, "conditions_text": string}.', userMessage: 'Applicant: {{ webhook.trigger.applicant_name }}\nAmount: {{ webhook.trigger.loan_amount }} {{ webhook.trigger.currency }}\nPurpose: {{ webhook.trigger.purpose }}\nMonthly income (declared): {{ webhook.trigger.income_monthly }}\nEmployment: {{ webhook.trigger.employment_type }}', maxTokens: 350, temperature: 0, credentialId: '' }),
        n('parse', 'mapper', 500, 100, { label: 'Read the assessment', input: aiJson('ai'), mapping: '{"band": "band", "assessment": "assessment", "conditions_text": "conditions_text"}' }),
        n('router', 'router', 750, 100, { label: 'Route by credit band', expression: aiLabel('ai', ['review', 'decline', 'approve'], 'review'), defaultRoute: 'review', routes: 'approve,review,decline' }),
        n('approve-offer', 'human_approval', 1000, 0, { label: 'Approve the offer email', message: 'Band: APPROVE — {{ webhook.trigger.applicant_name }} ({{ webhook.trigger.loan_amount }} {{ webhook.trigger.currency }})\n\n{{ parse.result.assessment }}\n\nConditions: {{ parse.result.conditions_text }}\n\nSend the offer email?', expiresInMinutes: 240 }),
        n('email-offer', 'gmail_send', 1250, 0, { label: 'Email the offer', to: '{{ webhook.trigger.applicant_email }}', subject: 'Your loan application — approved in principle', body: 'Hi {{ webhook.trigger.applicant_name }},\n\n{{ parse.result.assessment }}\n\nConditions: {{ parse.result.conditions_text }}\n\nOur loans team will call you to finalise documentation.', credentialId: '' }),
        sheetAppend('log-approve', 1500, 0, 'File the approval', 'Loan decisions!A:G', ['{{ webhook.trigger.applicant_name }}', '{{ webhook.trigger.loan_amount }} {{ webhook.trigger.currency }}', '{{ webhook.trigger.purpose }}', 'Approve', '{{ parse.result.assessment }}', 'Offer sent', '{{ webhook.trigger.applicant_phone }}']),
        n('approve-review', 'human_approval', 1000, 200, { label: 'Approve the underwriter hand-off', message: 'Band: REVIEW — {{ webhook.trigger.applicant_name }}\n\n{{ parse.result.assessment }}\n\nConditions: {{ parse.result.conditions_text }}\n\nHand to underwriting on Slack and file?', expiresInMinutes: 240 }),
        n('slack-review', 'slack_message', 1000, 200, { label: 'Send to underwriters', channel: '#underwriting', text: 'REVIEW — {{ webhook.trigger.applicant_name }} ({{ webhook.trigger.loan_amount }} {{ webhook.trigger.currency }}): {{ parse.result.assessment }} Conditions: {{ parse.result.conditions_text }}', credentialId: '' }),
        sheetAppend('log-review', 1250, 200, 'File the review', 'Loan decisions!A:G', ['{{ webhook.trigger.applicant_name }}', '{{ webhook.trigger.loan_amount }} {{ webhook.trigger.currency }}', '{{ webhook.trigger.purpose }}', 'Review', '{{ parse.result.assessment }}', 'With underwriters', '{{ webhook.trigger.applicant_phone }}']),
        n('approve-decline', 'human_approval', 1000, 400, { label: 'Approve the decline notice', message: 'Band: DECLINE — {{ webhook.trigger.applicant_name }}\n\n{{ parse.result.assessment }}\n\nSend the respectful decline?', expiresInMinutes: 240 }),
        n('email-decline', 'gmail_send', 1250, 400, { label: 'Email the decline', to: '{{ webhook.trigger.applicant_email }}', subject: 'Your loan application — outcome', body: 'Hi {{ webhook.trigger.applicant_name }},\n\nThank you for your application. After review we are unable to offer the requested amount at this time. {{ parse.result.assessment }}\n\nYou are welcome to reapply with updated details.', credentialId: '' }),
        sheetAppend('log-decline', 1500, 400, 'File the decline', 'Loan decisions!A:G', ['{{ webhook.trigger.applicant_name }}', '{{ webhook.trigger.loan_amount }} {{ webhook.trigger.currency }}', '{{ webhook.trigger.purpose }}', 'Decline', '{{ parse.result.assessment }}', 'Notice sent', '{{ webhook.trigger.applicant_phone }}']),
      ],
      edges: [
        e('e1', 'webhook', 'ai'),
        e('e2', 'ai', 'parse'),
        e('e3', 'parse', 'router'),
        e('e4', 'router', 'approve-offer', 'approve'),
        e('e5', 'approve-offer', 'email-offer'),
        e('e6', 'email-offer', 'log-approve'),
        e('e7', 'router', 'approve-review', 'review'),
        e('e8', 'approve-review', 'slack-review'),
        e('e9', 'slack-review', 'log-review'),
        e('e10', 'router', 'approve-decline', 'decline'),
        e('e11', 'approve-decline', 'email-decline'),
        e('e12', 'email-decline', 'log-decline'),
      ],
      variables: [],
    },
  },

  // Batch 6 spec #115 — KYC document gate. Distinct from
  // vendor-bank-detail-verification (verifying a vendor's bank change): this
  // is customer onboarding KYC completeness before an account activates.
  {
    id: 'kyc-doc-checklist-gate',
    name: 'KYC submitted → doc checklist gate',
    description: 'KYC-submission webhook → AI checks the documents against the required set (government ID, proof of address, selfie/liveness, bank verification) → complete: you approve the activation, the customer gets the welcome email and the register is updated → incomplete: the customer gets exactly what is missing on WhatsApp and the register holds the case open.',
    category: 'Finance',
    premium: true,
    sampleInput: { applicant_name: 'Chidi Okafor', applicant_phone: '+2348044443333', applicant_email: 'chidi@x.com', account_type: 'Business current account', docs_provided: 'National ID, utility bill ( Ikeja, Oct 2026 ), selfie liveness', compliance_email: 'compliance@acme.example' },
    definition: {
      nodes: [
        n('webhook', 'webhook_trigger', 0, 100, { label: 'KYC submitted webhook', method: 'POST', path: 'kyc-submitted' }),
        n('ai', 'ai_agent', 250, 100, { label: 'Check the document set', provider: 'openai', model: 'gpt-4o-mini', systemPrompt: 'You are a KYC onboarding checker. The required set is exactly: government ID, proof of address (dated within 3 months), selfie/liveness, and bank verification (bank statement or BVN). Compare the provided documents loosely ("National ID", "Voter card", "Passport" all cover government ID; "BVN" covers bank verification). complete is "true" only when all four are present. missing_docs lists exactly what is absent, as a comma list (empty when complete). Never declare a document valid that was not provided.\n\nReply with ONLY JSON: {"complete": string ("true"/"false"), "missing_docs": string}.', userMessage: 'Applicant: {{ webhook.trigger.applicant_name }}\nAccount type: {{ webhook.trigger.account_type }}\nDocuments provided: {{ webhook.trigger.docs_provided }}', maxTokens: 200, temperature: 0, credentialId: '' }),
        n('parse', 'mapper', 500, 100, { label: 'Read the verdict', input: aiJson('ai'), mapping: '{"complete": "complete", "missing_docs": "missing_docs"}' }),
        n('cond', 'condition', 750, 100, { label: 'KYC complete?', condition: 'String($["parse"].result.complete) === \'true\'' }),
        n('approve', 'human_approval', 1000, 0, { label: 'Approve the activation', message: 'KYC for {{ webhook.trigger.applicant_name }} ({{ webhook.trigger.account_type }}) is complete: {{ webhook.trigger.docs_provided }}\n\nActivate the account and send the welcome email?', expiresInMinutes: 240 }),
        n('email', 'gmail_send', 1250, 0, { label: 'Email the activation', to: '{{ webhook.trigger.applicant_email }}', subject: 'Your {{ webhook.trigger.account_type }} is active', body: 'Hi {{ webhook.trigger.applicant_name }},\n\nYour KYC is verified and your {{ webhook.trigger.account_type }} is active. Welcome aboard — your account details are in the portal.', credentialId: '' }),
        sheetAppend('log-clear', 1500, 0, 'Update the register', 'KYC register!A:G', ['{{ webhook.trigger.applicant_name }}', '{{ webhook.trigger.account_type }}', '{{ webhook.trigger.docs_provided }}', 'Complete', 'Activated', 'Cleared', '{{ webhook.trigger.applicant_email }}']),
        n('approve-request', 'human_approval', 1000, 300, { label: 'Approve the docs request', message: 'KYC for {{ webhook.trigger.applicant_name }} is missing: {{ parse.result.missing_docs }}\n\nRequest the missing documents on WhatsApp?', expiresInMinutes: 120 }),
        n('wa-missing', 'whatsapp_message', 1250, 300, { label: 'WhatsApp the missing docs', to: '{{ webhook.trigger.applicant_phone }}', body: 'Hi {{ webhook.trigger.applicant_name }}, your {{ webhook.trigger.account_type }} application is missing: {{ parse.result.missing_docs }}. Send them here or upload in the portal and we will finish verification right away.', credentialId: '' }),
        sheetAppend('log-open', 1500, 300, 'Hold the case open', 'KYC register!A:G', ['{{ webhook.trigger.applicant_name }}', '{{ webhook.trigger.account_type }}', '{{ webhook.trigger.docs_provided }}', 'Missing: {{ parse.result.missing_docs }}', 'Docs requested', 'Open', '{{ webhook.trigger.applicant_email }}']),
      ],
      edges: [
        e('e1', 'webhook', 'ai'),
        e('e2', 'ai', 'parse'),
        e('e3', 'parse', 'cond'),
        e('e4', 'cond', 'approve', 'true'),
        e('e5', 'approve', 'email'),
        e('e6', 'email', 'log-clear'),
        e('e7', 'cond', 'approve-request', 'false'),
        e('e8', 'approve-request', 'wa-missing'),
        e('e9', 'wa-missing', 'log-open'),
      ],
      variables: [],
    },
  },

  // Batch 6 spec #116 — Machine downtime ticket. Distinct from
  // downtime-incident-pager (SaaS/IT sev1 pages) and
  // odometer-maintenance-alert (vehicle odometers): this is factory-floor
  // equipment with a severity gate and an escalation path to the plant
  // manager.
  {
    id: 'machine-downtime-maintenance-ticket',
    name: 'Machine alert → maintenance ticket + escalation',
    description: 'Machine-sensor webhook → AI grades the downtime severity from the alert and the minutes already lost, writes the ticket and the first checks → critical: you approve, the technician gets the urgent WhatsApp, the plant manager is emailed and the ticket is filed → non-critical: the ticket is filed and the technician gets the standard WhatsApp.',
    category: 'Manufacturing',
    premium: true,
    sampleInput: { machine_id: 'LINE-2-EXTRUDER', machine_name: 'Extruder 2', site: 'Ikeja plant', alert_type: 'Temperature out of range', downtime_minutes: '35', technician_name: 'Emeka', technician_phone: '+2348055556666', manager_email: 'plant.manager@acme.example' },
    definition: {
      nodes: [
        n('webhook', 'webhook_trigger', 0, 100, { label: 'Machine alert webhook', method: 'POST', path: 'machine-alert' }),
        n('ai', 'ai_agent', 250, 100, { label: 'Grade and write the ticket', provider: 'openai', model: 'gpt-4o-mini', systemPrompt: 'You are a maintenance planner. severity is "critical" when the alert stops the line or is a safety risk (fire, overheat, jam at speed) or downtime is already past 30 minutes; otherwise "major"/"minor" per the alert. Write the ticket summary (machine, alert, downtime so far) and 3 concrete first checks the technician should run — checks must fit the alert type, no generic filler.\n\nReply with ONLY JSON: {"severity": string ("critical"/"major"/"minor"), "ticket_summary": string, "first_checks": string}.', userMessage: 'Machine: {{ webhook.trigger.machine_name }} ({{ webhook.trigger.machine_id }})\nSite: {{ webhook.trigger.site }}\nAlert: {{ webhook.trigger.alert_type }}\nDowntime so far: {{ webhook.trigger.downtime_minutes }} minutes', maxTokens: 300, temperature: 0, credentialId: '' }),
        n('parse', 'mapper', 500, 100, { label: 'Read the ticket', input: aiJson('ai'), mapping: '{"severity": "severity", "ticket_summary": "ticket_summary", "first_checks": "first_checks"}' }),
        n('cond', 'condition', 750, 100, { label: 'Critical severity?', condition: 'String($["parse"].result.severity) === \'critical\'' }),
        n('approve', 'human_approval', 1000, 0, { label: 'Approve the urgent dispatch', message: 'CRITICAL — {{ webhook.trigger.machine_name }} ({{ webhook.trigger.machine_id }}): {{ webhook.trigger.alert_type }}, {{ webhook.trigger.downtime_minutes }} min down.\n\n{{ parse.result.ticket_summary }}\n\nFirst checks: {{ parse.result.first_checks }}\n\nDispatch the technician and alert the plant manager?', expiresInMinutes: 60 }),
        n('wa-urgent', 'whatsapp_message', 1250, 0, { label: 'Page the technician', to: '{{ webhook.trigger.technician_phone }}', body: 'URGENT {{ webhook.trigger.site }}: {{ webhook.trigger.machine_name }} — {{ webhook.trigger.alert_type }} ({{ webhook.trigger.downtime_minutes }} min down). {{ parse.result.ticket_summary }} First checks: {{ parse.result.first_checks }}', credentialId: '' }),
        n('email-manager', 'gmail_send', 1250, 200, { label: 'Email the plant manager', to: '{{ webhook.trigger.manager_email }}', subject: 'CRITICAL downtime: {{ webhook.trigger.machine_name }} ({{ webhook.trigger.downtime_minutes }} min)', body: '{{ parse.result.ticket_summary }}\n\nFirst checks: {{ parse.result.first_checks }}\n\nTechnician {{ webhook.trigger.technician_name }} dispatched.', credentialId: '' }),
        sheetAppend('log-critical', 1500, 100, 'File the critical ticket', 'Maintenance tickets!A:G', ['{{ webhook.trigger.machine_id }}', '{{ webhook.trigger.site }}', '{{ webhook.trigger.alert_type }}', '{{ webhook.trigger.downtime_minutes }} min', '{{ parse.result.severity }}', 'Technician dispatched', 'Manager emailed']),
        n('approve-standard', 'human_approval', 1000, 400, { label: 'Approve the ticket', message: 'Severity {{ parse.result.severity }} — {{ webhook.trigger.machine_name }} ({{ webhook.trigger.machine_id }}): {{ webhook.trigger.alert_type }}, {{ webhook.trigger.downtime_minutes }} min down.\n\n{{ parse.result.ticket_summary }}\n\nFirst checks: {{ parse.result.first_checks }}\n\nNotify the technician and file?', expiresInMinutes: 240 }),
        n('wa-standard', 'whatsapp_message', 1250, 400, { label: 'WhatsApp the technician', to: '{{ webhook.trigger.technician_phone }}', body: '{{ webhook.trigger.site }}: {{ webhook.trigger.machine_name }} — {{ webhook.trigger.alert_type }} ({{ webhook.trigger.downtime_minutes }} min down). {{ parse.result.ticket_summary }} First checks: {{ parse.result.first_checks }}', credentialId: '' }),
        sheetAppend('log-standard', 1500, 400, 'File the ticket', 'Maintenance tickets!A:G', ['{{ webhook.trigger.machine_id }}', '{{ webhook.trigger.site }}', '{{ webhook.trigger.alert_type }}', '{{ webhook.trigger.downtime_minutes }} min', '{{ parse.result.severity }}', 'Technician notified', 'Within shift']),
      ],
      edges: [
        e('e1', 'webhook', 'ai'),
        e('e2', 'ai', 'parse'),
        e('e3', 'parse', 'cond'),
        e('e4', 'cond', 'approve', 'true'),
        e('e5', 'approve', 'wa-urgent'),
        e('e6', 'approve', 'email-manager'),
        e('e7', 'wa-urgent', 'log-critical'),
        e('e8', 'email-manager', 'log-critical'),
        e('e9', 'cond', 'approve-standard', 'false'),
        e('e10', 'approve-standard', 'wa-standard'),
        e('e11', 'wa-standard', 'log-standard'),
      ],
      variables: [],
    },
  },

  // Batch 6 spec #117 — Production shift handover. Distinct from
  // daily-remote-standup-digest (software standups) and
  // construction-daily-progress-report (site progress): this is the factory
  // shift-to-shift handover built from the day's production rows.
  {
    id: 'production-shift-handover-digest',
    name: 'Shift end → handover digest to the next lead',
    description: 'Shift-end webhook → reads your production-log sheet for the day → AI writes the handover: output vs target, scrap/quality notes, machine status, what the next shift must pick up → the next shift lead gets it on WhatsApp, the plant manager gets the email copy and the handover is filed.',
    category: 'Manufacturing',
    premium: true,
    sampleInput: { site: 'Ikeja plant', shift: 'Morning (6am-2pm)', shift_lead_name: 'Emeka', next_lead_name: 'Fatima', next_lead_phone: '+2348033332222', manager_email: 'plant.manager@acme.example', handover_date: '2026-11-19' },
    definition: {
      nodes: [
        n('webhook', 'webhook_trigger', 0, 100, { label: 'Shift end webhook', method: 'POST', path: 'shift-end' }),
        sheetRead('rows', 250, 100, 'Read the production log', 'Production log!A1:H300'),
        n('ai', 'ai_agent', 500, 100, { label: 'Write the handover', provider: 'openai', model: 'gpt-4o-mini', systemPrompt: 'You are a production planner writing a shift handover from the day\'s log rows. Use ONLY the rows provided — never invent output numbers. Summarise: total output per product vs any targets visible, scrap or quality events, machine/equipment notes, and "carry-over" — the specific things the next shift must pick up first. Keep it under 200 words.\n\nReply with ONLY JSON: {"handover_text": string}.', userMessage: 'Site: {{ webhook.trigger.site }}\nShift: {{ webhook.trigger.shift }} ({{ webhook.trigger.handover_date }})\nOutgoing lead: {{ webhook.trigger.shift_lead_name }}\n\nProduction log rows:\n{{ rows.records }}', maxTokens: 400, temperature: 0.2, credentialId: '' }),
        n('parse', 'mapper', 750, 100, { label: 'Read the handover', input: aiJson('ai'), mapping: '{"handover_text": "handover_text"}' }),
        n('approve', 'human_approval', 1000, 100, { label: 'Approve the handover', message: '{{ webhook.trigger.site }} — {{ webhook.trigger.shift }} handover:\n\n{{ parse.result.handover_text }}\n\nSend to {{ webhook.trigger.next_lead_name }} and the plant manager?', expiresInMinutes: 120 }),
        n('wa', 'whatsapp_message', 1250, 100, { label: 'WhatsApp the next lead', to: '{{ webhook.trigger.next_lead_phone }}', body: '{{ webhook.trigger.next_lead_name }}, handover for {{ webhook.trigger.site }} ({{ webhook.trigger.shift }}):\n\n{{ parse.result.handover_text }}\n\n— {{ webhook.trigger.shift_lead_name }}', credentialId: '' }),
        n('email', 'gmail_send', 1500, 100, { label: 'Email the manager', to: '{{ webhook.trigger.manager_email }}', subject: 'Shift handover — {{ webhook.trigger.site }} {{ webhook.trigger.shift }}', body: '{{ parse.result.handover_text }}', credentialId: '' }),
        sheetAppend('log', 1750, 100, 'File the handover', 'Shift handovers!A:F', ['{{ webhook.trigger.handover_date }}', '{{ webhook.trigger.site }}', '{{ webhook.trigger.shift }}', '{{ parse.result.handover_text }}', 'Delivered to {{ webhook.trigger.next_lead_name }}', 'Filed']),
      ],
      edges: [
        e('e1', 'webhook', 'rows'),
        e('e2', 'rows', 'ai'),
        e('e3', 'ai', 'parse'),
        e('e4', 'parse', 'approve'),
        e('e5', 'approve', 'wa'),
        e('e6', 'approve', 'email'),
        e('e7', 'wa', 'log'),
        e('e8', 'email', 'log'),
      ],
      variables: [],
    },
  },

  // Batch 6 spec #118 — QC defect router. Distinct from
  // delivery-rating-router (customer ratings): this is incoming-goods /
  // in-process quality control with quarantine and supplier-claim routing.
  {
    id: 'qc-defect-router',
    name: 'QC inspection → quarantine or rework router',
    description: 'QC-inspection webhook → AI classifies the defect and its severity → critical (safety or full-batch): you approve the quarantine, QA gets the WhatsApp, the supplier gets the quality-claim email and the batch is filed → minor: the rework task is filed and QA gets the standard WhatsApp.',
    category: 'Manufacturing',
    premium: true,
    sampleInput: { batch_ref: 'BATCH-2026-0918', product_name: 'Bottled 500ml x 2400', inspector_name: 'Ngozi', defect_description: 'Caps not sealed on the top row of 3 pallets; leakage visible.', quantity_defective: '360', supplier_email: 'quality@capsupplier.example', qa_phone: '+2348099998888' },
    definition: {
      nodes: [
        n('webhook', 'webhook_trigger', 0, 100, { label: 'QC inspection webhook', method: 'POST', path: 'qc-inspection' }),
        n('ai', 'ai_agent', 250, 100, { label: 'Classify the defect', provider: 'openai', model: 'gpt-4o-mini', systemPrompt: 'You are a quality control lead. severity is "critical" when the defect is a safety issue (contamination, leakage of chemicals, sharp edges), makes the whole batch unusable, or the defective quantity is more than 10% of the batch; otherwise "minor". disposition is one concrete action for this defect (quarantine, rework, scrap, supplier claim). Keep the classification strictly from the description.\n\nReply with ONLY JSON: {"severity": string ("critical"/"minor"), "defect_class": string, "disposition": string}.', userMessage: 'Batch: {{ webhook.trigger.batch_ref }}\nProduct: {{ webhook.trigger.product_name }}\nInspector: {{ webhook.trigger.inspector_name }}\nDefect: {{ webhook.trigger.defect_description }}\nQuantity defective: {{ webhook.trigger.quantity_defective }}', maxTokens: 250, temperature: 0, credentialId: '' }),
        n('parse', 'mapper', 500, 100, { label: 'Read the classification', input: aiJson('ai'), mapping: '{"severity": "severity", "defect_class": "defect_class", "disposition": "disposition"}' }),
        n('cond', 'condition', 750, 100, { label: 'Critical severity?', condition: 'String($["parse"].result.severity) === \'critical\'' }),
        n('approve', 'human_approval', 1000, 0, { label: 'Approve the quarantine', message: 'CRITICAL defect — {{ webhook.trigger.batch_ref }} ({{ webhook.trigger.product_name }})\n\n{{ webhook.trigger.defect_description }}\nClass: {{ parse.result.defect_class }} · Disposition: {{ parse.result.disposition }}\n\nQuarantine, alert QA and claim to the supplier?', expiresInMinutes: 60 }),
        n('wa-critical', 'whatsapp_message', 1250, 0, { label: 'WhatsApp QA the quarantine', to: '{{ webhook.trigger.qa_phone }}', body: 'QUARANTINE {{ webhook.trigger.batch_ref }} ({{ webhook.trigger.product_name }}): {{ parse.result.defect_class }} — {{ parse.result.disposition }}. Defective qty: {{ webhook.trigger.quantity_defective }}. Hold the batch and tag the pallets.', credentialId: '' }),
        n('email-supplier', 'gmail_send', 1250, 200, { label: 'Email the supplier claim', to: '{{ webhook.trigger.supplier_email }}', subject: 'Quality claim — {{ webhook.trigger.batch_ref }} ({{ webhook.trigger.quantity_defective }} units affected)', body: 'During inspection of batch {{ webhook.trigger.batch_ref }} ({{ webhook.trigger.product_name }}) we found: {{ webhook.trigger.defect_description }}\n\nAffected quantity: {{ webhook.trigger.quantity_defective }}. Classification: {{ parse.result.defect_class }}. Disposition: {{ parse.result.disposition }}.\n\nPlease acknowledge within 2 business days with your corrective action.', credentialId: '' }),
        sheetAppend('log-critical', 1500, 100, 'File the quarantine', 'QC log!A:H', ['{{ webhook.trigger.batch_ref }}', '{{ webhook.trigger.product_name }}', '{{ webhook.trigger.inspector_name }}', '{{ parse.result.defect_class }}', '{{ webhook.trigger.quantity_defective }}', 'Critical — quarantined', 'Supplier claimed', '{{ parse.result.disposition }}']),
        n('approve-minor', 'human_approval', 1000, 400, { label: 'Approve the rework task', message: 'Minor defect — {{ webhook.trigger.batch_ref }} ({{ webhook.trigger.product_name }}): {{ parse.result.defect_class }} ({{ webhook.trigger.quantity_defective }} units affected).\n\nDisposition: {{ parse.result.disposition }}\n\nNotify QA and file the rework task?', expiresInMinutes: 240 }),
        n('wa-minor', 'whatsapp_message', 1250, 400, { label: 'WhatsApp QA the rework', to: '{{ webhook.trigger.qa_phone }}', body: '{{ webhook.trigger.batch_ref }} ({{ webhook.trigger.product_name }}): {{ parse.result.defect_class }} — {{ parse.result.disposition }}. Affected: {{ webhook.trigger.quantity_defective }}. Please schedule the rework this shift.', credentialId: '' }),
        sheetAppend('log-minor', 1500, 400, 'File the rework task', 'QC log!A:H', ['{{ webhook.trigger.batch_ref }}', '{{ webhook.trigger.product_name }}', '{{ webhook.trigger.inspector_name }}', '{{ parse.result.defect_class }}', '{{ webhook.trigger.quantity_defective }}', 'Minor — rework', 'Task filed', '{{ parse.result.disposition }}']),
      ],
      edges: [
        e('e1', 'webhook', 'ai'),
        e('e2', 'ai', 'parse'),
        e('e3', 'parse', 'cond'),
        e('e4', 'cond', 'approve', 'true'),
        e('e5', 'approve', 'wa-critical'),
        e('e6', 'approve', 'email-supplier'),
        e('e7', 'wa-critical', 'log-critical'),
        e('e8', 'email-supplier', 'log-critical'),
        e('e9', 'cond', 'approve-minor', 'false'),
        e('e10', 'approve-minor', 'wa-minor'),
        e('e11', 'wa-minor', 'log-minor'),
      ],
      variables: [],
    },
  },

  // Batch 6 spec #119 — Student progress nudge. Distinct from
  // saas-trial-activation-tracker (product onboarding) and
  // course-completion-certificate (graduation): this re-engages STALLED
  // learners mid-course.
  {
    id: 'student-progress-nudge-router',
    name: 'Stalled learner → tutor nudge router',
    description: 'LMS progress webhook → learners idle 7+ days: AI writes the personal nudge (which lesson they stopped at, one concrete reason to finish) → you approve → they get it on WhatsApp and email and the nudge is filed → learners on track: the row is filed quietly, nothing is sent.',
    category: 'Education',
    premium: true,
    sampleInput: { student_name: 'Ana Lopez', student_phone: '+2348011112222', student_email: 'ana@x.com', course_name: 'WhatsApp Automation Bootcamp', lessons_done: '6', lessons_total: '18', days_idle: '9', tutor_name: 'Mr. Ade', tutor_phone: '+2348077776666' },
    definition: {
      nodes: [
        n('webhook', 'webhook_trigger', 0, 100, { label: 'Progress check webhook', method: 'POST', path: 'progress-check' }),
        n('cond', 'condition', 250, 100, { label: 'Idle 7+ days?', condition: 'Number($["webhook"].trigger.days_idle || 0) >= 7' }),
        n('ai', 'ai_agent', 500, 0, { label: 'Write the nudge', provider: 'openai', model: 'gpt-4o-mini', systemPrompt: 'You are a course tutor. Write a short, warm nudge for a stalled learner: name the lesson they stopped at (from lessons_done), one concrete benefit of finishing the next lesson, and one small ask (finish one lesson today). Never guilt-trip, never invent course content. Plain text.\n\nReply with ONLY JSON: {"subject": string, "nudge_text": string}.', userMessage: 'Student: {{ webhook.trigger.student_name }}\nCourse: {{ webhook.trigger.course_name }}\nProgress: {{ webhook.trigger.lessons_done }} of {{ webhook.trigger.lessons_total }} lessons\nIdle days: {{ webhook.trigger.days_idle }}\nTutor: {{ webhook.trigger.tutor_name }}', maxTokens: 250, temperature: 0.4, credentialId: '' }),
        n('parse', 'mapper', 750, 0, { label: 'Read the nudge', input: aiJson('ai'), mapping: '{"subject": "subject", "nudge_text": "nudge_text"}' }),
        n('approve', 'human_approval', 1000, 0, { label: 'Approve the nudge', message: '{{ webhook.trigger.student_name }} is {{ webhook.trigger.days_idle }} days idle on {{ webhook.trigger.course_name }} ({{ webhook.trigger.lessons_done }}/{{ webhook.trigger.lessons_total }}):\n\n{{ parse.result.nudge_text }}\n\nSend on WhatsApp + email?', expiresInMinutes: 240 }),
        n('wa', 'whatsapp_message', 1250, 0, { label: 'WhatsApp the learner', to: '{{ webhook.trigger.student_phone }}', body: 'Hi {{ webhook.trigger.student_name }} — {{ parse.result.nudge_text }}', credentialId: '' }),
        n('email', 'gmail_send', 1250, 200, { label: 'Email the learner', to: '{{ webhook.trigger.student_email }}', subject: '{{ parse.result.subject }}', body: '{{ parse.result.nudge_text }}\n\n— {{ webhook.trigger.tutor_name }}', credentialId: '' }),
        sheetAppend('log-nudge', 1500, 100, 'File the nudge', 'Student nudges!A:G', ['{{ webhook.trigger.course_name }}', '{{ webhook.trigger.student_name }}', '{{ webhook.trigger.lessons_done }}/{{ webhook.trigger.lessons_total }}', '{{ webhook.trigger.days_idle }} days idle', 'Nudge sent', 'Awaiting progress', '{{ webhook.trigger.tutor_name }}']),
        n('set-track', 'set_variable', 500, 300, { label: 'Mark as on track', variableName: 'disposition', value: '{{ webhook.trigger.student_name }} is on track on {{ webhook.trigger.course_name }} ({{ webhook.trigger.days_idle }} days idle) — no nudge needed.' }),
      ],
      edges: [
        e('e1', 'webhook', 'cond'),
        e('e2', 'cond', 'ai', 'true'),
        e('e3', 'ai', 'parse'),
        e('e4', 'parse', 'approve'),
        e('e5', 'approve', 'wa'),
        e('e6', 'approve', 'email'),
        e('e7', 'wa', 'log-nudge'),
        e('e8', 'email', 'log-nudge'),
        e('e9', 'cond', 'set-track', 'false'),
      ],
      variables: [],
    },
  },

  // Batch 6 spec #120 — Quiz grading router. Distinct from
  // course-purchase-lms-unlock (access) and
  // course-completion-certificate (graduation): this GRADES a submission —
  // MCQ score from your LMS, short answers by AI — and routes pass vs
  // remedial.
  {
    id: 'quiz-grade-result-router',
    name: 'Quiz submission → graded pass / remedial router',
    description: 'Quiz-submission webhook → AI grades the short answers against the MCQ score your LMS already produced and rules pass or fail → pass: the student gets the congratulation email with their score and the result is filed → fail: the student gets the specific feedback + remedial links on WhatsApp and the result is filed with the re-take flag.',
    category: 'Education',
    premium: true,
    sampleInput: { student_name: 'Ana Lopez', student_email: 'ana@x.com', student_phone: '+2348011112222', course_name: 'WhatsApp Automation Bootcamp', quiz_title: 'Module 2 — Flow builders', mcq_score: '7', mcq_total: '10', short_answers: 'Q1 (why use a condition before sending): "So we only message customers who match the rule." Q2 (name two WhatsApp recovery triggers): "Cart abandoned, payment failed."' },
    definition: {
      nodes: [
        n('webhook', 'webhook_trigger', 0, 100, { label: 'Quiz submission webhook', method: 'POST', path: 'quiz-submitted' }),
        n('ai', 'ai_agent', 250, 100, { label: 'Grade the short answers', provider: 'openai', model: 'gpt-4o-mini', systemPrompt: 'You are a course grader. Grade each short answer on correctness and completeness (credit partially correct answers proportionally). Combine with the MCQ percentage your LMS produced: passed is "true" only when the overall grade reaches 70%. feedback names exactly which short answers lost marks and why — no invented questions. short_score is the short-answer points out of 10.\n\nReply with ONLY JSON: {"passed": string ("true"/"false"), "short_score": string, "overall_percent": string, "feedback": string}.', userMessage: 'Student: {{ webhook.trigger.student_name }}\nCourse: {{ webhook.trigger.course_name }}\nQuiz: {{ webhook.trigger.quiz_title }}\nMCQ: {{ webhook.trigger.mcq_score }}/{{ webhook.trigger.mcq_total }}\n\nShort answers:\n{{ webhook.trigger.short_answers }}', maxTokens: 400, temperature: 0, credentialId: '' }),
        n('parse', 'mapper', 500, 100, { label: 'Read the grade', input: aiJson('ai'), mapping: '{"passed": "passed", "short_score": "short_score", "overall_percent": "overall_percent", "feedback": "feedback"}' }),
        n('cond', 'condition', 750, 100, { label: 'Passed (70%+)?', condition: 'String($["parse"].result.passed) === \'true\'' }),
        n('approve-pass', 'human_approval', 1000, 0, { label: 'Approve the pass result', message: '{{ webhook.trigger.student_name }} passed {{ webhook.trigger.quiz_title }} ({{ parse.result.overall_percent }}%).\n\n{{ parse.result.feedback }}\n\nSend the congratulation email and file the pass?', expiresInMinutes: 240 }),
        n('email-pass', 'gmail_send', 1250, 0, { label: 'Email the pass', to: '{{ webhook.trigger.student_email }}', subject: 'Passed: {{ webhook.trigger.quiz_title }} ({{ parse.result.overall_percent }}%)', body: 'Hi {{ webhook.trigger.student_name }},\n\nYou passed {{ webhook.trigger.quiz_title }} with {{ parse.result.overall_percent }}% (MCQ {{ webhook.trigger.mcq_score }}/{{ webhook.trigger.mcq_total }}, short answers {{ parse.result.short_score }}/10).\n\n{{ parse.result.feedback }}\n\nOn to the next module!', credentialId: '' }),
        sheetAppend('log-pass', 1500, 0, 'File the pass', 'Quiz results!A:H', ['{{ webhook.trigger.course_name }}', '{{ webhook.trigger.quiz_title }}', '{{ webhook.trigger.student_name }}', '{{ webhook.trigger.mcq_score }}/{{ webhook.trigger.mcq_total }}', '{{ parse.result.short_score }}/10', '{{ parse.result.overall_percent }}%', 'Pass', 'Next module']),
        n('approve-retake', 'human_approval', 1000, 300, { label: 'Approve the re-take plan', message: '{{ webhook.trigger.student_name }} scored {{ parse.result.overall_percent }}% on {{ webhook.trigger.quiz_title }} — below the 70% pass mark.\n\n{{ parse.result.feedback }}\n\nSend the feedback + re-take links and file?', expiresInMinutes: 240 }),
        n('wa-fail', 'whatsapp_message', 1250, 300, { label: 'WhatsApp the remedial plan', to: '{{ webhook.trigger.student_phone }}', body: 'Hi {{ webhook.trigger.student_name }}, {{ webhook.trigger.quiz_title }} came in at {{ parse.result.overall_percent }}% — just short this time. {{ parse.result.feedback }} Re-take links are in your email; review first, you have this.', credentialId: '' }),
        n('email-fail', 'gmail_send', 1250, 500, { label: 'Email the re-take', to: '{{ webhook.trigger.student_email }}', subject: '{{ webhook.trigger.quiz_title }} — feedback and re-take', body: 'Hi {{ webhook.trigger.student_name }},\n\nOverall: {{ parse.result.overall_percent }}% (MCQ {{ webhook.trigger.mcq_score }}/{{ webhook.trigger.mcq_total }}, short answers {{ parse.result.short_score }}/10).\n\n{{ parse.result.feedback }}\n\nRe-take link: https://learn.example.com/{{ webhook.trigger.quiz_title }}/retake', credentialId: '' }),
        sheetAppend('log-fail', 1500, 300, 'File the re-take', 'Quiz results!A:H', ['{{ webhook.trigger.course_name }}', '{{ webhook.trigger.quiz_title }}', '{{ webhook.trigger.student_name }}', '{{ webhook.trigger.mcq_score }}/{{ webhook.trigger.mcq_total }}', '{{ parse.result.short_score }}/10', '{{ parse.result.overall_percent }}%', 'Re-take', 'Remedial sent']),
      ],
      edges: [
        e('e1', 'webhook', 'ai'),
        e('e2', 'ai', 'parse'),
        e('e3', 'parse', 'cond'),
        e('e4', 'cond', 'approve-pass', 'true'),
        e('e5', 'approve-pass', 'email-pass'),
        e('e6', 'email-pass', 'log-pass'),
        e('e7', 'cond', 'approve-retake', 'false'),
        e('e8', 'approve-retake', 'wa-fail'),
        e('e9', 'approve-retake', 'email-fail'),
        e('e10', 'wa-fail', 'log-fail'),
        e('e11', 'email-fail', 'log-fail'),
      ],
      variables: [],
    },
  },

  // Batch 6 spec #121 — Donation thank-you + stewardship. No donation
  // mechanic existed; the major-donor gate opens the stewardship task while
  // every donor gets the receipt.
  {
    id: 'donation-thankyou-receipt',
    name: 'Donation in → thank-you + major-donor router',
    description: 'Donation webhook → AI writes the personal thank-you (their campaign, what it funds) → you approve → the donor gets the receipt on email and WhatsApp and the gift is filed in your donations sheet → gifts of NGN 100,000+ also open the stewardship task row so a human calls the major donor within 48 hours.',
    category: 'Community',
    premium: true,
    sampleInput: { nonprofit_name: 'Bright Futures Foundation', donor_name: 'Ana Lopez', donor_email: 'ana@x.com', donor_phone: '+2348011112222', amount: '150000', currency: 'NGN', campaign_name: 'Girls-in-STEM scholarship 2026', payment_ref: 'DON-2026-0332', steward_name: 'Sarah', steward_phone: '+2348066665555' },
    definition: {
      nodes: [
        n('webhook', 'webhook_trigger', 0, 100, { label: 'Donation received webhook', method: 'POST', path: 'donation-received' }),
        n('ai', 'ai_agent', 250, 100, { label: 'Write the thank-you', provider: 'openai', model: 'gpt-4o-mini', systemPrompt: 'You are a donor-relations writer. Write a warm personal thank-you: name the campaign, one line on what the gift funds (only what the campaign name supports — never invent programmes), and the receipt confirmation. Plain text, no guilt, no upsell.\n\nReply with ONLY JSON: {"subject": string, "email_body": string, "wa_text": string}.', userMessage: 'Nonprofit: {{ webhook.trigger.nonprofit_name }}\nDonor: {{ webhook.trigger.donor_name }}\nAmount: {{ webhook.trigger.amount }} {{ webhook.trigger.currency }}\nCampaign: {{ webhook.trigger.campaign_name }}\nReceipt ref: {{ webhook.trigger.payment_ref }}', maxTokens: 300, temperature: 0.4, credentialId: '' }),
        n('parse', 'mapper', 500, 100, { label: 'Read the thank-you', input: aiJson('ai'), mapping: '{"subject": "subject", "email_body": "email_body", "wa_text": "wa_text"}' }),
        n('approve', 'human_approval', 750, 100, { label: 'Approve the receipt', message: 'Donation from {{ webhook.trigger.donor_name }} ({{ webhook.trigger.amount }} {{ webhook.trigger.currency }}, {{ webhook.trigger.campaign_name }}):\n\n{{ parse.result.email_body }}\n\nSend the thank-you + receipt?', expiresInMinutes: 120 }),
        n('email', 'gmail_send', 1000, 0, { label: 'Email the receipt', to: '{{ webhook.trigger.donor_email }}', subject: '{{ parse.result.subject }}', body: '{{ parse.result.email_body }}\n\nReceipt: {{ webhook.trigger.payment_ref }} — {{ webhook.trigger.amount }} {{ webhook.trigger.currency }}', credentialId: '' }),
        n('wa', 'whatsapp_message', 1000, 200, { label: 'WhatsApp the donor', to: '{{ webhook.trigger.donor_phone }}', body: 'Hi {{ webhook.trigger.donor_name }} — {{ parse.result.wa_text }}', credentialId: '' }),
        n('cond', 'condition', 1250, 100, { label: 'Major donor (100k+)?', condition: 'Number($["webhook"].trigger.amount || 0) >= 100000' }),
        sheetAppend('log', 1500, 100, 'File the gift', 'Donations!A:G', ['{{ webhook.trigger.payment_ref }}', '{{ webhook.trigger.donor_name }}', '{{ webhook.trigger.amount }} {{ webhook.trigger.currency }}', '{{ webhook.trigger.campaign_name }}', 'Receipt sent', 'Thanked', 'Filed']),
        sheetAppend('steward', 1500, 300, 'Open the stewardship task', 'Major donor calls!A:E', ['{{ webhook.trigger.payment_ref }}', '{{ webhook.trigger.donor_name }}', '{{ webhook.trigger.amount }} {{ webhook.trigger.currency }}', 'Call within 48h — {{ webhook.trigger.campaign_name }}', 'Open for {{ webhook.trigger.steward_name }}']),
      ],
      edges: [
        e('e1', 'webhook', 'ai'),
        e('e2', 'ai', 'parse'),
        e('e3', 'parse', 'approve'),
        e('e4', 'approve', 'email'),
        e('e5', 'email', 'wa'),
        e('e6', 'wa', 'cond'),
        e('e7', 'cond', 'log', 'false'),
        e('e8', 'cond', 'steward', 'true'),
      ],
      variables: [],
    },
  },

  // Batch 6 spec #122 — Volunteer shift router. No volunteer mechanic
  // existed; no AI — the gate reads the shift_filled field your signup form
  // sends.
  {
    id: 'volunteer-shift-reminder-router',
    name: 'Volunteer signup → confirm or waitlist router',
    description: 'Shift-signup webhook → slot open: the volunteer gets the WhatsApp confirmation with the date, time and role, and the roster row is filed → slot already filled: the coordinator gets the alert, the volunteer is waitlisted on WhatsApp and the waitlist row is filed.',
    category: 'Community',
    premium: true,
    sampleInput: { event_name: 'Community STEM fair', volunteer_name: 'Ben Adisa', volunteer_phone: '+2348022223333', volunteer_email: 'ben@x.com', shift_date: '2026-11-28', shift_time: '9am-1pm', role: 'Registration desk', shift_filled: 'false', coordinator_phone: '+2348055554444' },
    definition: {
      nodes: [
        n('webhook', 'webhook_trigger', 0, 100, { label: 'Shift signup webhook', method: 'POST', path: 'shift-signup' }),
        n('cond', 'condition', 250, 100, { label: 'Slot still open?', condition: 'String($["webhook"].trigger.shift_filled) !== \'true\'' }),
        n('approve-confirm', 'human_approval', 500, 0, { label: 'Approve the confirmation', message: '{{ webhook.trigger.volunteer_name }} signed up for {{ webhook.trigger.role }} at {{ webhook.trigger.event_name }} ({{ webhook.trigger.shift_date }}, {{ webhook.trigger.shift_time }}).\n\nConfirm on WhatsApp and file the roster row?', expiresInMinutes: 240 }),
        n('wa-confirm', 'whatsapp_message', 750, 0, { label: 'Confirm to the volunteer', to: '{{ webhook.trigger.volunteer_phone }}', body: 'Hi {{ webhook.trigger.volunteer_name }}, you are confirmed for {{ webhook.trigger.role }} at {{ webhook.trigger.event_name }} on {{ webhook.trigger.shift_date }}, {{ webhook.trigger.shift_time }}. A 24-hour reminder will reach you here. Thank you for volunteering!', credentialId: '' }),
        sheetAppend('log-roster', 1000, 0, 'File the roster row', 'Volunteer roster!A:G', ['{{ webhook.trigger.event_name }}', '{{ webhook.trigger.shift_date }}', '{{ webhook.trigger.shift_time }}', '{{ webhook.trigger.role }}', '{{ webhook.trigger.volunteer_name }}', 'Confirmed', '{{ webhook.trigger.volunteer_phone }}']),
        n('approve-waitlist', 'human_approval', 500, 300, { label: 'Approve the waitlist', message: 'The {{ webhook.trigger.role }} slot for {{ webhook.trigger.event_name }} is already filled — {{ webhook.trigger.volunteer_name }} signed up after capacity.\n\nWaitlist them on WhatsApp and alert the coordinator?', expiresInMinutes: 240 }),
        n('wa-waitlist', 'whatsapp_message', 750, 300, { label: 'Waitlist the volunteer', to: '{{ webhook.trigger.volunteer_phone }}', body: 'Hi {{ webhook.trigger.volunteer_name }}, the {{ webhook.trigger.role }} slot for {{ webhook.trigger.event_name }} ({{ webhook.trigger.shift_date }}, {{ webhook.trigger.shift_time }}) just filled — you are first on the waitlist and we will message you the moment a spot opens.', credentialId: '' }),
        n('wa-coordinator', 'whatsapp_message', 1000, 300, { label: 'Alert the coordinator', to: '{{ webhook.trigger.coordinator_phone }}', body: '{{ webhook.trigger.event_name }}: {{ webhook.trigger.role }} slot ({{ webhook.trigger.shift_date }}, {{ webhook.trigger.shift_time }}) is over capacity — {{ webhook.trigger.volunteer_name }} went to the waitlist.', credentialId: '' }),
        sheetAppend('log-waitlist', 1250, 300, 'File the waitlist row', 'Volunteer roster!A:G', ['{{ webhook.trigger.event_name }}', '{{ webhook.trigger.shift_date }}', '{{ webhook.trigger.shift_time }}', '{{ webhook.trigger.role }}', '{{ webhook.trigger.volunteer_name }}', 'Waitlisted', '{{ webhook.trigger.volunteer_phone }}']),
      ],
      edges: [
        e('e1', 'webhook', 'cond'),
        e('e2', 'cond', 'approve-confirm', 'true'),
        e('e3', 'approve-confirm', 'wa-confirm'),
        e('e4', 'wa-confirm', 'log-roster'),
        e('e5', 'cond', 'approve-waitlist', 'false'),
        e('e6', 'approve-waitlist', 'wa-waitlist'),
        e('e7', 'wa-waitlist', 'wa-coordinator'),
        e('e8', 'wa-coordinator', 'log-waitlist'),
      ],
      variables: [],
    },
  },

  // Batch 6 spec #123 — Shipment delay notifier. Distinct from
  // order-shipped-tracking-broadcast (routine broadcasts): this handles the
  // EXCEPTION — carrier delay, apology + revised ETA, with a second-delay
  // escalation branch that doubles the AI prompt.
  {
    id: 'shipment-delay-customer-notifier',
    name: 'Carrier delay → apology + revised ETA (repeat escalates)',
    description: 'Carrier-exception webhook → AI writes the apology with the carrier\'s revised ETA (no invented dates) → you approve → the customer gets it on email and WhatsApp and the exception is filed → a REPEAT delay routes the same apology but also escalates to #support with the repeat flag so CS calls the customer.',
    category: 'Logistics',
    premium: true,
    sampleInput: { order_ref: 'ORD-2026-0912', customer_name: 'Ana Lopez', customer_phone: '+2348011112222', customer_email: 'ana@x.com', carrier_name: 'GIG Logistics', tracking_id: 'GIG-88421', exception_type: 'Vehicle breakdown on the Lagos-Ibadan leg', revised_eta: '2026-11-21', repeat_delay: 'false', support_email: 'care@acme.example' },
    definition: {
      nodes: [
        n('webhook', 'webhook_trigger', 0, 100, { label: 'Carrier exception webhook', method: 'POST', path: 'carrier-exception' }),
        n('ai', 'ai_agent', 250, 0, { label: 'Write the delay apology', provider: 'openai', model: 'gpt-4o-mini', systemPrompt: 'You are a customer-care writer. Write a delivery-delay apology: own the delay plainly, state the carrier\'s revised ETA exactly as given (never invent or round dates), and one line on what the customer should do if the new ETA also slips. No coupons, no fake cheer.\n\nReply with ONLY JSON: {"subject": string, "email_body": string, "wa_text": string}.', userMessage: 'Order: {{ webhook.trigger.order_ref }}\nCarrier: {{ webhook.trigger.carrier_name }} (tracking {{ webhook.trigger.tracking_id }})\nWhat happened: {{ webhook.trigger.exception_type }}\nRevised ETA: {{ webhook.trigger.revised_eta }}\nCustomer: {{ webhook.trigger.customer_name }}', maxTokens: 300, temperature: 0.4, credentialId: '' }),
        n('parse', 'mapper', 500, 0, { label: 'Read the apology', input: aiJson('ai'), mapping: '{"subject": "subject", "email_body": "email_body", "wa_text": "wa_text"}' }),
        n('approve', 'human_approval', 750, 0, { label: 'Approve the delay notice', message: 'Delay on {{ webhook.trigger.order_ref }} ({{ webhook.trigger.carrier_name }}, new ETA {{ webhook.trigger.revised_eta }}):\n\n{{ parse.result.email_body }}\n\nSend to the customer?', expiresInMinutes: 120 }),
        n('email', 'gmail_send', 1000, 0, { label: 'Email the apology', to: '{{ webhook.trigger.customer_email }}', subject: '{{ parse.result.subject }}', body: '{{ parse.result.email_body }}', credentialId: '' }),
        n('wa', 'whatsapp_message', 1000, 200, { label: 'WhatsApp the apology', to: '{{ webhook.trigger.customer_phone }}', body: 'Hi {{ webhook.trigger.customer_name }} — {{ parse.result.wa_text }}', credentialId: '' }),
        sheetAppend('log', 1250, 100, 'File the exception', 'Delivery exceptions!A:H', ['{{ webhook.trigger.order_ref }}', '{{ webhook.trigger.carrier_name }}', '{{ webhook.trigger.tracking_id }}', '{{ webhook.trigger.exception_type }}', '{{ webhook.trigger.revised_eta }}', '{{ webhook.trigger.repeat_delay }}', 'Customer notified', 'Filed']),
        n('slack-repeat', 'slack_message', 1250, 300, { label: 'Escalate to #support', channel: '#support', text: 'Delivery exception on {{ webhook.trigger.order_ref }} ({{ webhook.trigger.customer_name }}): {{ webhook.trigger.exception_type }}, revised ETA {{ webhook.trigger.revised_eta }}. Apology sent. Repeat flag: {{ webhook.trigger.repeat_delay }} — please CALL the customer today when it is true. ({{ webhook.trigger.support_email }})', credentialId: '' }),
      ],
      edges: [
        e('e1', 'webhook', 'ai'),
        e('e2', 'ai', 'parse'),
        e('e3', 'parse', 'approve'),
        e('e4', 'approve', 'email'),
        e('e5', 'email', 'wa'),
        e('e6', 'approve', 'slack-repeat'),
        e('e7', 'wa', 'log'),
      ],
      variables: [],
    },
  },

  // Batch 6 spec #124 — Daily driver dispatch. Distinct from
  // signed-waybill-ocr-delivery (proof of delivery): this plans the DAY —
  // pending deliveries in, AI route assignment out, driver gets the sheet on
  // WhatsApp.
  {
    id: 'driver-daily-dispatch-sheet',
    name: 'Morning dispatch → route sheet to the driver',
    description: 'Dispatch-morning webhook → reads your pending-deliveries sheet → AI assigns the stops into a route order (nearest-zone clustering from the addresses given, hardest windows first) and writes the driver sheet → you approve → the driver gets the route sheet on WhatsApp, dispatch is filed and the depot manager gets the summary email.',
    category: 'Logistics',
    premium: true,
    sampleInput: { depot: 'Ikeja depot', dispatch_date: '2026-11-19', driver_name: 'Kunle', driver_phone: '+2348088887777', manager_email: 'depot@acme.example' },
    definition: {
      nodes: [
        n('webhook', 'webhook_trigger', 0, 100, { label: 'Dispatch morning webhook', method: 'POST', path: 'dispatch-morning' }),
        sheetRead('orders', 250, 100, 'Read pending deliveries', 'Pending deliveries!A1:H300'),
        n('ai', 'ai_agent', 500, 100, { label: 'Build the route sheet', provider: 'openai', model: 'gpt-4o-mini', systemPrompt: 'You are a dispatch planner. Order the pending deliveries into a practical route: cluster stops by zone from the addresses given, tight delivery windows first, COD payments flagged so the driver collects. Use ONLY the rows provided — never invent stops or addresses. route_summary is one line; assignment_text is the numbered stop list with zone, address, order ref, window and payment type.\n\nReply with ONLY JSON: {"route_summary": string, "assignment_text": string, "total_stops": string}.', userMessage: 'Depot: {{ webhook.trigger.depot }}\nDate: {{ webhook.trigger.dispatch_date }}\n\nPending deliveries:\n{{ orders.records }}', maxTokens: 600, temperature: 0.2, credentialId: '' }),
        n('parse', 'mapper', 750, 100, { label: 'Read the route sheet', input: aiJson('ai'), mapping: '{"route_summary": "route_summary", "assignment_text": "assignment_text", "total_stops": "total_stops"}' }),
        n('approve', 'human_approval', 1000, 100, { label: 'Approve the dispatch', message: '{{ webhook.trigger.depot }} — {{ webhook.trigger.dispatch_date }}: {{ parse.result.total_stops }} stops. {{ parse.result.route_summary }}\n\n{{ parse.result.assignment_text }}\n\nSend to the driver?', expiresInMinutes: 120 }),
        n('wa', 'whatsapp_message', 1250, 100, { label: 'WhatsApp the driver', to: '{{ webhook.trigger.driver_phone }}', body: '{{ webhook.trigger.driver_name }}, route sheet for {{ webhook.trigger.dispatch_date }} ({{ parse.result.total_stops }} stops):\n\n{{ parse.result.assignment_text }}\n\nCollect PODs for every stop.', credentialId: '' }),
        n('email', 'gmail_send', 1500, 100, { label: 'Email the depot manager', to: '{{ webhook.trigger.manager_email }}', subject: 'Dispatch {{ webhook.trigger.dispatch_date }} — {{ parse.result.total_stops }} stops dispatched', body: '{{ parse.result.route_summary }}\n\n{{ parse.result.assignment_text }}', credentialId: '' }),
        sheetAppend('log', 1750, 100, 'File the dispatch', 'Dispatch log!A:F', ['{{ webhook.trigger.dispatch_date }}', '{{ webhook.trigger.depot }}', '{{ webhook.trigger.driver_name }}', '{{ parse.result.total_stops }} stops', '{{ parse.result.route_summary }}', 'Dispatched']),
      ],
      edges: [
        e('e1', 'webhook', 'orders'),
        e('e2', 'orders', 'ai'),
        e('e3', 'ai', 'parse'),
        e('e4', 'parse', 'approve'),
        e('e5', 'approve', 'wa'),
        e('e6', 'approve', 'email'),
        e('e7', 'wa', 'log'),
        e('e8', 'email', 'log'),
      ],
      variables: [],
    },
  },

  // Batch 6 spec #125 — WhatsApp loyalty points. Distinct from
  // vip-customer-loyalty-trigger (one-off VIP gifts) and
  // birthday-anniversary-voucher (calendar treats): this is a persistent
  // POINTS programme — accrual, tier gate, voucher at the threshold.
  {
    id: 'whatsapp-loyalty-points-tier',
    name: 'Order paid → loyalty points + tier reward',
    description: 'Order-paid webhook → AI writes the points update in the customer\'s balance terms → under the reward threshold: you approve the balance update and the customer gets it on WhatsApp → crossing the threshold: the same update plus their earned reward voucher goes out and the reward is filed — the points ledger row lands either way.',
    category: 'E-commerce',
    premium: true,
    sampleInput: { store_name: 'Naija Threads', customer_name: 'Ana Lopez', customer_phone: '+2348011112222', order_ref: 'ORD-2026-1021', order_total: '62000', points_earned: '620', points_balance_before: '410', tier_threshold: '1000', reward_code: 'GOLD-50-OFF' },
    definition: {
      nodes: [
        n('webhook', 'webhook_trigger', 0, 100, { label: 'Order paid webhook', method: 'POST', path: 'order-paid' }),
        n('ai', 'ai_agent', 250, 100, { label: 'Write the points update', provider: 'openai', model: 'gpt-4o-mini', systemPrompt: 'You are a loyalty programme assistant. Write the WhatsApp points update for the customer: points earned on this order, the NEW total balance (add the provided numbers exactly — never recompute wrongly), and how many more points to the next reward when they have not crossed the threshold; when they HAVE crossed it, congratulate them and name the reward code from the data. Keep it under 4 sentences.\n\nReply with ONLY JSON: {"wa_text": string}.', userMessage: 'Store: {{ webhook.trigger.store_name }}\nCustomer: {{ webhook.trigger.customer_name }}\nOrder: {{ webhook.trigger.order_ref }} ({{ webhook.trigger.order_total }})\nPoints earned: {{ webhook.trigger.points_earned }}\nBalance before: {{ webhook.trigger.points_balance_before }}\nReward threshold: {{ webhook.trigger.tier_threshold }}\nReward code: {{ webhook.trigger.reward_code }}', maxTokens: 200, temperature: 0.4, credentialId: '' }),
        n('parse', 'mapper', 500, 100, { label: 'Read the update', input: aiJson('ai'), mapping: '{"wa_text": "wa_text"}' }),
        n('cond', 'condition', 750, 100, { label: 'Reward threshold crossed?', condition: 'Number($["webhook"].trigger.points_balance_before || 0) + Number($["webhook"].trigger.points_earned || 0) >= Number($["webhook"].trigger.tier_threshold || 1000000)' }),
        n('approve-reward', 'human_approval', 1000, 0, { label: 'Approve the reward', message: '{{ webhook.trigger.customer_name }} crossed the {{ webhook.trigger.tier_threshold }}-point threshold ({{ webhook.trigger.points_balance_before }} + {{ webhook.trigger.points_earned }}):\n\n{{ parse.result.wa_text }}\n\nSend the reward + balance update?', expiresInMinutes: 120 }),
        n('wa-reward', 'whatsapp_message', 1250, 0, { label: 'WhatsApp the reward', to: '{{ webhook.trigger.customer_phone }}', body: 'Hi {{ webhook.trigger.customer_name }} — {{ parse.result.wa_text }}', credentialId: '' }),
        sheetAppend('log-reward', 1500, 0, 'File the reward', 'Points ledger!A:G', ['{{ webhook.trigger.order_ref }}', '{{ webhook.trigger.customer_name }}', '+{{ webhook.trigger.points_earned }} points', 'Balance: {{ webhook.trigger.points_balance_before }} → reward tier', '{{ webhook.trigger.reward_code }}', 'Reward sent', '{{ webhook.trigger.store_name }}']),
        n('approve-points', 'human_approval', 1000, 300, { label: 'Approve the balance update', message: '{{ webhook.trigger.customer_name }}: +{{ webhook.trigger.points_earned }} points (balance {{ webhook.trigger.points_balance_before }}):\n\n{{ parse.result.wa_text }}\n\nSend?', expiresInMinutes: 120 }),
        n('wa-points', 'whatsapp_message', 1250, 300, { label: 'WhatsApp the balance', to: '{{ webhook.trigger.customer_phone }}', body: 'Hi {{ webhook.trigger.customer_name }} — {{ parse.result.wa_text }}', credentialId: '' }),
        sheetAppend('log-points', 1500, 300, 'File the points row', 'Points ledger!A:G', ['{{ webhook.trigger.order_ref }}', '{{ webhook.trigger.customer_name }}', '+{{ webhook.trigger.points_earned }} points', 'Balance: {{ webhook.trigger.points_balance_before }}', 'No reward yet', 'Updated', '{{ webhook.trigger.store_name }}']),
      ],
      edges: [
        e('e1', 'webhook', 'ai'),
        e('e2', 'ai', 'parse'),
        e('e3', 'parse', 'cond'),
        e('e4', 'cond', 'approve-reward', 'true'),
        e('e5', 'approve-reward', 'wa-reward'),
        e('e6', 'wa-reward', 'log-reward'),
        e('e7', 'cond', 'approve-points', 'false'),
        e('e8', 'approve-points', 'wa-points'),
        e('e9', 'wa-points', 'log-points'),
      ],
      variables: [],
    },
  },

  // ── Tier 1/2/3 connector templates — one per new connector ─────────────

  {
    id: 'teams-incident-broadcast',
    name: 'Teams incident broadcast',
    description: 'Webhook (Sentry, custom monitor) → AI writes a one-paragraph summary and impact list → you approve → posts the message to a Microsoft Teams channel via the Graph API. Set the team_id and channel_id on the Teams step before running.',
    category: 'DevOps',
    sampleInput: { error: 'DB connection failed', service: 'orders-api', env: 'production', team_id: '02bd9466-aaaa-bbbb-cccc-123456789012', channel_id: '19:abc123@thread.skypev2' },
    premium: true,
    definition: {
      nodes: [
        n('webhook', 'webhook_trigger', 0, 100, { label: 'Incident webhook', method: 'POST', path: 'teams-incident' }),
        n('ai', 'ai_agent', 250, 100, { label: 'Summarize incident', provider: 'openai', model: 'gpt-4o-mini', systemPrompt: 'You are an incident responder. Read the error event and write a short, calm summary plus the likely blast radius (which teams or services are impacted). Be specific; do not invent data. Under 120 words.', userMessage: 'Incident:\n{{ webhook.trigger }}', maxTokens: 300, temperature: 0.2, credentialId: '' }),
        n('approval', 'human_approval', 500, 100, { label: 'Approve Teams broadcast', message: 'Approve posting this incident summary to Microsoft Teams?\n\n{{ ai.response }}', expiresInMinutes: 30 }),
        n('teams', 'integration_action', 750, 100, { label: 'Post to Teams channel — set team_id and channel_id!', integration: 'teams', operation: 'send_message', credentialId: '', input: { team_id: '{{ webhook.trigger.team_id }}', channel_id: '{{ webhook.trigger.channel_id }}', body: 'Incident in {{ webhook.trigger.service }} ({{ webhook.trigger.env }}):\n\n{{ ai.response }}' } }),
      ],
      edges: [
        e('e1', 'webhook', 'ai'),
        e('e2', 'ai', 'approval'),
        e('e3', 'approval', 'teams'),
      ],
      variables: [],
    },
  },
  {
    id: 'discord-new-member-welcome',
    name: 'Discord new member welcome',
    description: 'Manual trigger (run on join) → looks up the new member by ID → AI writes a personalized welcome message → you approve → posts it to a Discord channel via the bot.',
    category: 'Community',
    sampleInput: { user_id: '1234', username: 'newbie', joined_channel_id: '9876' },
    premium: true,
    definition: {
      nodes: [
        n('start', 'manual_trigger', 0, 100, { label: 'New member joined' }),
        n('ai', 'ai_agent', 250, 100, { label: 'Write welcome message', provider: 'openai', model: 'gpt-4o-mini', systemPrompt: 'Write a warm, brief welcome message for a new Discord member. Mention the rules channel and a getting-started tip. Under 80 words.', userMessage: 'Username: {{ start.trigger.username }}\nUser ID: {{ start.trigger.user_id }}\nChannel: {{ start.trigger.joined_channel_id }}', maxTokens: 200, temperature: 0.5, credentialId: '' }),
        n('approval', 'human_approval', 500, 100, { label: 'Approve welcome message', message: 'Approve posting this welcome to channel {{ start.trigger.joined_channel_id }}?\n\n{{ ai.response }}', expiresInMinutes: 60 }),
        n('discord', 'integration_action', 750, 100, { label: 'Send to Discord', integration: 'discord', operation: 'send_message', credentialId: '', input: { channel_id: '{{ start.trigger.joined_channel_id }}', content: '{{ ai.response }}' } }),
      ],
      edges: [
        e('e1', 'start', 'ai'),
        e('e2', 'ai', 'approval'),
        e('e3', 'approval', 'discord'),
      ],
      variables: [],
    },
  },
  {
    id: 'telegram-customer-reply',
    name: 'Telegram customer reply assistant',
    description: 'Webhook (your bot forwards incoming Telegram messages) → AI drafts a polite reply → you approve → sends the reply to the same chat through the Telegram Bot API.',
    category: 'Customer Support',
    sampleInput: { chat_id: '987654', from: 'alice', text: 'Where is my order?' },
    premium: true,
    definition: {
      nodes: [
        n('webhook', 'webhook_trigger', 0, 100, { label: 'Incoming Telegram message', method: 'POST', path: 'tg-in' }),
        n('ai', 'ai_agent', 250, 100, { label: 'Draft reply', provider: 'openai', model: 'gpt-4o-mini', systemPrompt: 'You are a customer support agent replying on Telegram. Be concise, friendly, and on-brand. If you need an order ID or another detail to proceed, ask for it. Under 60 words.', userMessage: 'From: {{ webhook.trigger.from }}\nMessage: {{ webhook.trigger.text }}', maxTokens: 200, temperature: 0.4, credentialId: '' }),
        n('approval', 'human_approval', 500, 100, { label: 'Approve reply', message: 'Send this reply to chat {{ webhook.trigger.chat_id }}?\n\n{{ ai.response }}', expiresInMinutes: 30 }),
        n('tg', 'integration_action', 750, 100, { label: 'Send Telegram reply', integration: 'telegram', operation: 'send_message', credentialId: '', input: { chat_id: '{{ webhook.trigger.chat_id }}', text: '{{ ai.response }}' } }),
      ],
      edges: [
        e('e1', 'webhook', 'ai'),
        e('e2', 'ai', 'approval'),
        e('e3', 'approval', 'tg'),
      ],
      variables: [],
    },
  },
  {
    id: 'gdrive-folder-on-deal-won',
    name: 'Google Drive folder on deal won',
    description: 'Webhook (CRM fires when a deal is won) → you approve → creates a project folder in Google Drive → you approve again → shares it with the account manager → logs the link in your Sheet.',
    category: 'Sales',
    sampleInput: { deal_id: 'D-100', customer: 'Acme Inc', owner_email: 'am@company.com' },
    premium: true,
    definition: {
      nodes: [
        n('webhook', 'webhook_trigger', 0, 100, { label: 'Deal won webhook', method: 'POST', path: 'deal-won' }),
        n('approval-folder', 'human_approval', 250, 100, { label: 'Approve folder creation', message: 'Approve creating a Google Drive folder for {{ webhook.trigger.customer }}?', expiresInMinutes: 60 }),
        n('folder', 'integration_action', 500, 100, { label: 'Create project folder', integration: 'google_drive', operation: 'create_folder', credentialId: '', input: { name: '{{ webhook.trigger.customer }} — {{ webhook.trigger.deal_id }}' } }),
        n('approval-share', 'human_approval', 750, 100, { label: 'Approve sharing with owner', message: 'Folder created ({{ folder.id }}). Approve sharing it with {{ webhook.trigger.owner_email }}?', expiresInMinutes: 60 }),
        n('share', 'integration_action', 1000, 100, { label: 'Share with owner', integration: 'google_drive', operation: 'share_file', credentialId: '', input: { file_id: '{{ folder.id }}', role: 'writer', type: 'user', email_address: '{{ webhook.trigger.owner_email }}' } }),
        sheetAppend('log', 1250, 100, 'Log folder link', 'Deal folders!A:D', ['{{ webhook.trigger.deal_id }}', '{{ webhook.trigger.customer }}', '{{ folder.id }}', '{{ share.permission }}']),
      ],
      edges: [
        e('e1', 'webhook', 'approval-folder'),
        e('e2', 'approval-folder', 'folder'),
        e('e3', 'folder', 'approval-share'),
        e('e4', 'approval-share', 'share'),
        e('e5', 'share', 'log'),
      ],
      variables: [],
    },
  },
  {
    id: 'paypal-refund-on-approval',
    name: 'PayPal refund on approval',
    description: 'Webhook (your support tool escalates a refund request) → looks up the PayPal capture → you approve the refund amount → issues the refund through PayPal and logs it in your Sheet.',
    category: 'Ecommerce',
    sampleInput: { capture_id: 'CAP-123', reason: 'Damaged goods', max_amount: '49.99' },
    premium: true,
    definition: {
      nodes: [
        n('webhook', 'webhook_trigger', 0, 100, { label: 'Refund request webhook', method: 'POST', path: 'refund' }),
        n('approval', 'human_approval', 250, 100, { label: 'Approve refund', message: 'Approve refunding PayPal capture {{ webhook.trigger.capture_id }} up to ${{ webhook.trigger.max_amount }}?\nReason: {{ webhook.trigger.reason }}', expiresInMinutes: 60 }),
        n('refund', 'integration_action', 500, 100, { label: 'Issue PayPal refund', integration: 'paypal', operation: 'refund_payment', credentialId: '', input: { capture_id: '{{ webhook.trigger.capture_id }}', amount: '{{ webhook.trigger.max_amount }}', currency: 'USD' } }),
        sheetAppend('log', 750, 100, 'Log refund', 'Refunds!A:E', ['{{ webhook.trigger.capture_id }}', '{{ webhook.trigger.reason }}', '{{ refund.id }}', '{{ refund.refund.status || "issued" }}', '{{ webhook.trigger.max_amount }}']),
      ],
      edges: [
        e('e1', 'webhook', 'approval'),
        e('e2', 'approval', 'refund'),
        e('e3', 'refund', 'log'),
      ],
      variables: [],
    },
  },
  {
    id: 'activecampaign-welcome-on-signup',
    name: 'ActiveCampaign welcome on signup',
    description: 'Webhook (your form sends a new signup with `welcome_list_id`) → AI drafts a welcome subject and body → you approve → creates the contact in ActiveCampaign → you approve again → adds them to the welcome list. Set the welcome_list_id on the webhook payload, or hardcode the list_id on the Add step.',
    category: 'Marketing',
    sampleInput: { email: 'new@example.com', first_name: 'Sam', source: 'lead-magnet-pdf', welcome_list_id: '42' },
    premium: true,
    definition: {
      nodes: [
        n('webhook', 'webhook_trigger', 0, 100, { label: 'New signup webhook', method: 'POST', path: 'signup' }),
        n('ai', 'ai_agent', 250, 100, { label: 'Draft welcome email', provider: 'openai', model: 'gpt-4o-mini', systemPrompt: 'You write onboarding emails. Reply with ONLY JSON: {"subject": string, "body": string}. Body is plain text, under 100 words, references the signup source.', userMessage: 'Email: {{ webhook.trigger.email }}\nFirst name: {{ webhook.trigger.first_name }}\nSource: {{ webhook.trigger.source }}', maxTokens: 300, temperature: 0.4, credentialId: '' }),
        n('approval-contact', 'human_approval', 500, 0, { label: 'Approve contact creation', message: 'Approve creating this ActiveCampaign contact for {{ webhook.trigger.email }}?', expiresInMinutes: 60 }),
        n('contact', 'integration_action', 750, 0, { label: 'Create contact in ActiveCampaign', integration: 'activecampaign', operation: 'create_contact', credentialId: '', input: { email: '{{ webhook.trigger.email }}', first_name: '{{ webhook.trigger.first_name }}' } }),
        n('approval-list', 'human_approval', 1000, 0, { label: 'Approve adding to welcome list', message: 'Contact created ({{ contact.contact.id }}). Approve adding them to welcome list {{ webhook.trigger.welcome_list_id }}?', expiresInMinutes: 60 }),
        n('add', 'integration_action', 1250, 0, { label: 'Add to welcome list', integration: 'activecampaign', operation: 'add_contact_to_list', credentialId: '', input: { list_id: '{{ webhook.trigger.welcome_list_id }}', contact_id: '{{ contact.contact.id }}' } }),
        sheetAppend('log', 1500, 0, 'Log signup', 'Signups!A:E', ['{{ webhook.trigger.email }}', '{{ webhook.trigger.first_name }}', '{{ webhook.trigger.source }}', '{{ contact.contact.id }}', 'Welcome sent']),
      ],
      edges: [
        e('e1', 'webhook', 'ai'),
        e('e2', 'ai', 'approval-contact'),
        e('e3', 'approval-contact', 'contact'),
        e('e4', 'contact', 'approval-list'),
        e('e5', 'approval-list', 'add'),
        e('e6', 'add', 'log'),
      ],
      variables: [],
    },
  },
  {
    id: 'convertkit-tag-on-purchase',
    name: 'ConvertKit tag on purchase',
    description: 'Webhook (your checkout fires on purchase with `tag_ids` array — the ConvertKit tag IDs to apply) → you approve → applies each tag to the subscriber in ConvertKit. AI suggests which tags to apply from your catalog; the webhook author picks the tag_ids.',
    category: 'Marketing',
    sampleInput: { email: 'buyer@example.com', product: 'Course: SEO Foundations', tag_ids: ['12345', '67890'] },
    premium: true,
    definition: {
      nodes: [
        n('webhook', 'webhook_trigger', 0, 100, { label: 'Purchase webhook', method: 'POST', path: 'purchase' }),
        n('ai', 'ai_agent', 250, 100, { label: 'Suggest tags', provider: 'openai', model: 'gpt-4o-mini', systemPrompt: 'You tag email subscribers based on what they bought. Reply with ONLY JSON: {"tags": ["tag1", "tag2", "tag3"]}. Pick from common interests implied by the product. No more than 3 tags.', userMessage: 'Product: {{ webhook.trigger.product }}', maxTokens: 100, temperature: 0.3, credentialId: '' }),
        n('approval', 'human_approval', 500, 100, { label: 'Approve tags', message: 'Approve applying these ConvertKit tag_ids to {{ webhook.trigger.email }}?\n\nAI suggested: {{ ai.response }}\nWebhook tag_ids: {{ webhook.trigger.tag_ids }}', expiresInMinutes: 60 }),
        n('tag1', 'integration_action', 750, 0, { label: 'Apply first tag', integration: 'convertkit', operation: 'add_tag', credentialId: '', input: { tag_id: '{{ webhook.trigger.tag_ids[0] }}', email: '{{ webhook.trigger.email }}' } }),
        n('tag2', 'integration_action', 750, 100, { label: 'Apply second tag (optional)', integration: 'convertkit', operation: 'add_tag', credentialId: '', input: { tag_id: '{{ webhook.trigger.tag_ids[1] }}', email: '{{ webhook.trigger.email }}' } }),
        sheetAppend('log', 1000, 100, 'Log purchase', 'Purchases!A:D', ['{{ webhook.trigger.email }}', '{{ webhook.trigger.product }}', '{{ webhook.trigger.tag_ids }}', 'Tagged']),
      ],
      edges: [
        e('e1', 'webhook', 'ai'),
        e('e2', 'ai', 'approval'),
        e('e3', 'approval', 'tag1'),
        e('e4', 'approval', 'tag2'),
        e('e5', 'tag1', 'log'),
      ],
      variables: [],
    },
  },
  {
    id: 'razorpay-capture-on-approval',
    name: 'Razorpay capture on approval',
    description: 'Webhook (Razorpay authorization webhook) → you approve the final amount → captures the payment in Razorpay and logs the result in your Sheet.',
    category: 'Ecommerce',
    sampleInput: { payment_id: 'pay_123', amount: '49900', currency: 'INR', order: 'ORD-100' },
    premium: true,
    definition: {
      nodes: [
        n('webhook', 'webhook_trigger', 0, 100, { label: 'Payment authorized webhook', method: 'POST', path: 'rzp-auth' }),
        n('approval', 'human_approval', 250, 100, { label: 'Approve capture', message: 'Approve capturing Razorpay payment {{ webhook.trigger.payment_id }} for ₹{{ webhook.trigger.amount }} ({{ webhook.trigger.currency }})?\nOrder: {{ webhook.trigger.order }}', expiresInMinutes: 30 }),
        n('capture', 'integration_action', 500, 100, { label: 'Capture payment', integration: 'razorpay', operation: 'capture_payment', credentialId: '', input: { payment_id: '{{ webhook.trigger.payment_id }}', amount: '{{ webhook.trigger.amount }}', currency: '{{ webhook.trigger.currency }}' } }),
        sheetAppend('log', 750, 100, 'Log capture', 'Razorpay captures!A:E', ['{{ webhook.trigger.order }}', '{{ webhook.trigger.payment_id }}', '{{ webhook.trigger.amount }}', '{{ webhook.trigger.currency }}', '{{ capture.payment.status || "captured" }}']),
      ],
      edges: [
        e('e1', 'webhook', 'approval'),
        e('e2', 'approval', 'capture'),
        e('e3', 'capture', 'log'),
      ],
      variables: [],
    },
  },
  {
    id: 'square-order-on-webhook',
    name: 'Square order on webhook',
    description: 'Webhook (your storefront order event — sends location_id and items array) → you approve → creates an order in Square for the same items and logs the order ID in your Sheet.',
    category: 'Ecommerce',
    sampleInput: { location_id: 'LBX123', items: [{ name: 'T-Shirt', quantity: '2', base_price_money: { amount: 2000, currency: 'USD' } }] },
    premium: true,
    definition: {
      nodes: [
        n('webhook', 'webhook_trigger', 0, 100, { label: 'Storefront order webhook', method: 'POST', path: 'sq-order' }),
        n('approval', 'human_approval', 250, 100, { label: 'Approve Square order', message: 'Approve creating a Square order at location {{ webhook.trigger.location_id }} for the items in this event?', expiresInMinutes: 60 }),
        n('order', 'integration_action', 500, 100, { label: 'Create Square order', integration: 'square', operation: 'create_order', credentialId: '', input: { location_id: '{{ webhook.trigger.location_id }}', line_items: '{{ webhook.trigger.items }}' } }),
        sheetAppend('log', 750, 100, 'Log Square order', 'Square orders!A:C', ['{{ webhook.trigger.location_id }}', '{{ order.order.id }}', '{{ order.order.total_money.amount }}']),
      ],
      edges: [
        e('e1', 'webhook', 'approval'),
        e('e2', 'approval', 'order'),
        e('e3', 'order', 'log'),
      ],
      variables: [],
    },
  },
  {
    id: 'woocommerce-order-status-update',
    name: 'WooCommerce order status update',
    description: 'Webhook (your fulfillment tool marks an order shipped) → you approve → updates the WooCommerce order status to "completed" and logs the change.',
    category: 'Ecommerce',
    sampleInput: { order_id: '12345', status: 'completed', tracking: 'TRK999' },
    premium: true,
    definition: {
      nodes: [
        n('webhook', 'webhook_trigger', 0, 100, { label: 'Fulfillment webhook', method: 'POST', path: 'wc-shipped' }),
        n('approval', 'human_approval', 250, 100, { label: 'Approve status update', message: 'Approve updating WooCommerce order {{ webhook.trigger.order_id }} to "{{ webhook.trigger.status }}"?\nTracking: {{ webhook.trigger.tracking }}', expiresInMinutes: 30 }),
        n('update', 'integration_action', 500, 100, { label: 'Update WooCommerce order', integration: 'woocommerce', operation: 'update_order', credentialId: '', input: { order_id: '{{ webhook.trigger.order_id }}', status: '{{ webhook.trigger.status }}', note: 'Tracking: {{ webhook.trigger.tracking }}' } }),
        sheetAppend('log', 750, 100, 'Log status update', 'Woo orders!A:C', ['{{ webhook.trigger.order_id }}', '{{ webhook.trigger.status }}', '{{ webhook.trigger.tracking }}']),
      ],
      edges: [
        e('e1', 'webhook', 'approval'),
        e('e2', 'approval', 'update'),
        e('e3', 'update', 'log'),
      ],
      variables: [],
    },
  },
  {
    id: 'pipedrive-deal-on-form',
    name: 'Pipedrive deal on form submission',
    description: 'Webhook (your Typeform or webform) → AI classifies the lead and suggests a deal title, value and confidence in a free-text reply → you approve → creates the deal in Pipedrive and logs it.',
    category: 'Sales',
    sampleInput: { name: 'Jordan Lee', email: 'jordan@example.com', company: 'Acme', message: 'Looking for 50 licenses' },
    premium: true,
    definition: {
      nodes: [
        n('webhook', 'webhook_trigger', 0, 100, { label: 'Form submission webhook', method: 'POST', path: 'lead-form' }),
        n('ai', 'ai_agent', 250, 100, { label: 'Score the lead', provider: 'openai', model: 'gpt-4o-mini', systemPrompt: 'You triage inbound leads for a sales team. Reply with a short free-text summary that names the deal, suggests a value, and rates your confidence (high/medium/low). Under 60 words.', userMessage: 'Name: {{ webhook.trigger.name }}\nEmail: {{ webhook.trigger.email }}\nCompany: {{ webhook.trigger.company }}\nMessage: {{ webhook.trigger.message }}', maxTokens: 200, temperature: 0.3, credentialId: '' }),
        n('approval', 'human_approval', 500, 100, { label: 'Approve Pipedrive deal', message: 'Approve creating this Pipedrive deal?\n\nLead: {{ webhook.trigger.name }} ({{ webhook.trigger.company }})\n\nAI summary: {{ ai.response }}', expiresInMinutes: 60 }),
        n('deal', 'integration_action', 750, 100, { label: 'Create Pipedrive deal', integration: 'pipedrive', operation: 'create_deal', credentialId: '', input: { title: '{{ webhook.trigger.company }} — {{ webhook.trigger.name }}', value: '0' } }),
        sheetAppend('log', 1000, 100, 'Log deal', 'Pipedrive deals!A:F', ['{{ webhook.trigger.email }}', '{{ webhook.trigger.company }}', '{{ ai.response }}', '{{ deal.deal.id }}', 'Created', '{{ webhook.trigger.name }}']),
      ],
      edges: [
        e('e1', 'webhook', 'ai'),
        e('e2', 'ai', 'approval'),
        e('e3', 'approval', 'deal'),
        e('e4', 'deal', 'log'),
      ],
      variables: [],
    },
  },
  {
    id: 'zoho-lead-on-event',
    name: 'Zoho CRM lead from event webhook',
    description: 'Webhook (webinar or download event) → AI drafts a one-line follow-up note → you approve → creates the lead in Zoho CRM and logs it.',
    category: 'Sales',
    sampleInput: { last_name: 'Patel', email: 'patel@example.com', company: 'Patel Inc', event: 'AI Summit 2025' },
    premium: true,
    definition: {
      nodes: [
        n('webhook', 'webhook_trigger', 0, 100, { label: 'Event webhook', method: 'POST', path: 'event-lead' }),
        n('ai', 'ai_agent', 250, 100, { label: 'Draft follow-up note', provider: 'openai', model: 'gpt-4o-mini', systemPrompt: 'Write a single sentence follow-up note for a new CRM lead referencing the event they attended. No more than 25 words.', userMessage: 'Name: {{ webhook.trigger.last_name }}\nEvent: {{ webhook.trigger.event }}', maxTokens: 80, temperature: 0.4, credentialId: '' }),
        n('approval', 'human_approval', 500, 100, { label: 'Approve Zoho lead', message: 'Approve creating this Zoho CRM lead?\n\n{{ webhook.trigger.last_name }} @ {{ webhook.trigger.company }}\nNote: {{ ai.response }}', expiresInMinutes: 60 }),
        n('lead', 'integration_action', 750, 100, { label: 'Create Zoho lead', integration: 'zoho_crm', operation: 'create_lead', credentialId: '', input: { last_name: '{{ webhook.trigger.last_name }}', email: '{{ webhook.trigger.email }}', company: '{{ webhook.trigger.company }}' } }),
        sheetAppend('log', 1000, 100, 'Log lead', 'Zoho leads!A:E', ['{{ webhook.trigger.email }}', '{{ webhook.trigger.company }}', '{{ webhook.trigger.event }}', '{{ lead.lead.id || "created" }}', '{{ ai.response }}']),
      ],
      edges: [
        e('e1', 'webhook', 'ai'),
        e('e2', 'ai', 'approval'),
        e('e3', 'approval', 'lead'),
        e('e4', 'lead', 'log'),
      ],
      variables: [],
    },
  },
  {
    id: 'intercom-message-on-flag',
    name: 'Intercom message on flagged conversation',
    description: 'Webhook (your triage tool flags a conversation) → AI drafts a customer reply → you approve → sends the message through Intercom to the same contact.',
    category: 'Customer Support',
    sampleInput: { contact_id: 'ic_1', admin_id: 'ic_admin_1', conversation_summary: 'Customer wants a refund and is upset' },
    premium: true,
    definition: {
      nodes: [
        n('webhook', 'webhook_trigger', 0, 100, { label: 'Flagged conversation webhook', method: 'POST', path: 'ic-flag' }),
        n('ai', 'ai_agent', 250, 100, { label: 'Draft Intercom reply', provider: 'openai', model: 'gpt-4o-mini', systemPrompt: 'You reply on behalf of a customer support team in Intercom. Be calm and specific. Offer the next concrete step. Under 80 words.', userMessage: 'Summary: {{ webhook.trigger.conversation_summary }}', maxTokens: 200, temperature: 0.4, credentialId: '' }),
        n('approval', 'human_approval', 500, 100, { label: 'Approve reply', message: 'Approve sending this Intercom reply to contact {{ webhook.trigger.contact_id }}?\n\n{{ ai.response }}', expiresInMinutes: 30 }),
        n('msg', 'integration_action', 750, 100, { label: 'Send Intercom message', integration: 'intercom', operation: 'send_message', credentialId: '', input: { contact_id: '{{ webhook.trigger.contact_id }}', admin_id: '{{ webhook.trigger.admin_id }}', body: '{{ ai.response }}' } }),
        sheetAppend('log', 1000, 100, 'Log reply', 'Intercom replies!A:C', ['{{ webhook.trigger.contact_id }}', '{{ ai.response }}', 'Sent']),
      ],
      edges: [
        e('e1', 'webhook', 'ai'),
        e('e2', 'ai', 'approval'),
        e('e3', 'approval', 'msg'),
        e('e4', 'msg', 'log'),
      ],
      variables: [],
    },
  },
  {
    id: 'sentry-resolve-on-deploy',
    name: 'Sentry resolve issue on deploy',
    description: 'Webhook (your deploy webhook) → AI matches the deployed commit to recent Sentry issues → you approve → marks the matched issues as resolved in Sentry.',
    category: 'DevOps',
    sampleInput: { version: 'v1.2.3', organization_slug: 'my-org', matched_issue_ids: ['123', '456'] },
    premium: true,
    definition: {
      nodes: [
        n('webhook', 'webhook_trigger', 0, 100, { label: 'Deploy webhook', method: 'POST', path: 'deploy' }),
        n('approval', 'human_approval', 250, 100, { label: 'Approve resolve', message: 'Approve marking these Sentry issues as resolved in org {{ webhook.trigger.organization_slug }}?\n\nIssues: {{ webhook.trigger.matched_issue_ids }}\nRelease: {{ webhook.trigger.version }}', expiresInMinutes: 30 }),
        n('resolve', 'integration_action', 500, 100, { label: 'Resolve issues in Sentry', integration: 'sentry', operation: 'resolve_issue', credentialId: '', input: { issue_id: '{{ webhook.trigger.matched_issue_ids[0] }}' } }),
        sheetAppend('log', 750, 100, 'Log resolved issues', 'Sentry resolves!A:D', ['{{ webhook.trigger.organization_slug }}', '{{ webhook.trigger.version }}', '{{ webhook.trigger.matched_issue_ids }}', '{{ resolve.issue.status || "resolved" }}']),
      ],
      edges: [
        e('e1', 'webhook', 'approval'),
        e('e2', 'approval', 'resolve'),
        e('e3', 'resolve', 'log'),
      ],
      variables: [],
    },
  },
  {
    id: 'twilio-voice-emergency-call',
    name: 'Twilio Voice emergency call',
    description: 'Webhook (your alerting tool fires a P1) → AI writes a short script for the call → you approve → places an outbound Twilio voice call that reads the script and notifies the on-call engineer.',
    category: 'DevOps',
    sampleInput: { incident: 'DB down', on_call_number: '+15551234567', twilio_number: '+15550000000' },
    premium: true,
    definition: {
      nodes: [
        n('webhook', 'webhook_trigger', 0, 100, { label: 'P1 incident webhook', method: 'POST', path: 'p1' }),
        n('ai', 'ai_agent', 250, 100, { label: 'Write call script', provider: 'openai', model: 'gpt-4o-mini', systemPrompt: 'Write a 2-sentence voice call script for an on-call engineer about an incident. Plain text, no special characters.', userMessage: 'Incident: {{ webhook.trigger.incident }}', maxTokens: 80, temperature: 0.3, credentialId: '' }),
        n('approval', 'human_approval', 500, 100, { label: 'Approve voice call', message: 'Approve placing a Twilio voice call to {{ webhook.trigger.on_call_number }}?\n\nScript: {{ ai.response }}', expiresInMinutes: 10 }),
        n('call', 'integration_action', 750, 100, { label: 'Place Twilio call', integration: 'twilio_voice', operation: 'make_call', credentialId: '', input: { to: '{{ webhook.trigger.on_call_number }}', from: '{{ webhook.trigger.twilio_number }}', twiml: '<Response><Say voice="alice">{{ ai.response }}</Say></Response>' } }),
        sheetAppend('log', 1000, 100, 'Log voice call', 'Voice alerts!A:D', ['{{ webhook.trigger.incident }}', '{{ webhook.trigger.on_call_number }}', '{{ call.call.sid }}', 'Placed']),
      ],
      edges: [
        e('e1', 'webhook', 'ai'),
        e('e2', 'ai', 'approval'),
        e('e3', 'approval', 'call'),
        e('e4', 'call', 'log'),
      ],
      variables: [],
    },
  },
  {
    id: 'basecamp-todo-on-issue',
    name: 'Basecamp to-do on issue',
    description: 'Webhook (GitHub issue or your bug tracker) → AI summarizes the issue into a single-line to-do → you approve → creates the to-do in a Basecamp to-do list.',
    category: 'Productivity',
    sampleInput: { project_id: '123', todolist_id: '456', issue_title: 'Login button broken on Safari', body: 'Steps to reproduce…' },
    premium: true,
    definition: {
      nodes: [
        n('webhook', 'webhook_trigger', 0, 100, { label: 'Issue webhook', method: 'POST', path: 'issue' }),
        n('ai', 'ai_agent', 250, 100, { label: 'Summarize to one line', provider: 'openai', model: 'gpt-4o-mini', systemPrompt: 'Summarize a bug report into a single line that fits in a to-do. Under 12 words.', userMessage: 'Title: {{ webhook.trigger.issue_title }}\nBody: {{ webhook.trigger.body }}', maxTokens: 50, temperature: 0.3, credentialId: '' }),
        n('approval', 'human_approval', 500, 100, { label: 'Approve to-do', message: 'Approve adding this Basecamp to-do?\n\n{{ ai.response }}', expiresInMinutes: 60 }),
        n('todo', 'integration_action', 750, 100, { label: 'Create Basecamp to-do', integration: 'basecamp', operation: 'create_todo', credentialId: '', input: { project_id: '{{ webhook.trigger.project_id }}', todolist_id: '{{ webhook.trigger.todolist_id }}', content: '{{ ai.response }}' } }),
        sheetAppend('log', 1000, 100, 'Log to-do', 'Basecamp to-dos!A:C', ['{{ webhook.trigger.issue_title }}', '{{ ai.response }}', '{{ todo.todo.id }}']),
      ],
      edges: [
        e('e1', 'webhook', 'ai'),
        e('e2', 'ai', 'approval'),
        e('e3', 'approval', 'todo'),
        e('e4', 'todo', 'log'),
      ],
      variables: [],
    },
  },
  {
    id: 'brevo-transactional-email',
    name: 'Brevo transactional email',
    description: 'Webhook (your product event) → AI drafts a transactional email subject and body → you approve → sends the email through the Brevo SMTP API. The webhook must include a verified `from_email` sender address.',
    category: 'Marketing',
    sampleInput: { to_email: 'user@example.com', to_name: 'Sam', from_email: 'product@yourcompany.com', from_name: 'Product', event: 'trial_ending', days_left: 3 },
    premium: true,
    definition: {
      nodes: [
        n('webhook', 'webhook_trigger', 0, 100, { label: 'Product event webhook', method: 'POST', path: 'product-event' }),
        n('ai', 'ai_agent', 250, 100, { label: 'Draft email', provider: 'openai', model: 'gpt-4o-mini', systemPrompt: 'You write transactional product emails. Reply with ONLY JSON: {"subject": string, "html": string}. Plain, professional tone. HTML body under 150 words.', userMessage: 'Event: {{ webhook.trigger.event }}\nName: {{ webhook.trigger.to_name }}\nDays left: {{ webhook.trigger.days_left }}', maxTokens: 300, temperature: 0.4, credentialId: '' }),
        n('approval', 'human_approval', 500, 100, { label: 'Approve email', message: 'Approve sending this Brevo email to {{ webhook.trigger.to_email }} from {{ webhook.trigger.from_email }}?\n\n{{ ai.response }}', expiresInMinutes: 30 }),
        n('send', 'integration_action', 750, 100, { label: 'Send via Brevo', integration: 'brevo', operation: 'send_email', credentialId: '', input: { to: { email: '{{ webhook.trigger.to_email }}', name: '{{ webhook.trigger.to_name }}' }, sender: { email: '{{ webhook.trigger.from_email }}', name: '{{ webhook.trigger.from_name || "Product" }}' }, subject: '{{ JSON.parse(ai.response).subject }}', html_content: '{{ JSON.parse(ai.response).html }}' } }),
        sheetAppend('log', 1000, 100, 'Log email', 'Brevo emails!A:D', ['{{ webhook.trigger.to_email }}', '{{ webhook.trigger.event }}', '{{ send.id }}', 'Sent']),
      ],
      edges: [
        e('e1', 'webhook', 'ai'),
        e('e2', 'ai', 'approval'),
        e('e3', 'approval', 'send'),
        e('e4', 'send', 'log'),
      ],
      variables: [],
    },
  },
  {
    id: 'constant-contact-signup',
    name: 'Constant Contact signup pipeline',
    description: 'Webhook (your signup form) → AI suggests a list to add the contact to → you approve → creates the contact in Constant Contact and adds them to that list.',
    category: 'Marketing',
    sampleInput: { email: 'new@example.com', first_name: 'Sam', source: 'newsletter-popup' },
    premium: true,
    definition: {
      nodes: [
        n('webhook', 'webhook_trigger', 0, 100, { label: 'Signup webhook', method: 'POST', path: 'ctct-signup' }),
        n('ai', 'ai_agent', 250, 100, { label: 'Suggest a list', provider: 'openai', model: 'gpt-4o-mini', systemPrompt: 'Suggest one Constant Contact list name based on the signup source. Reply with ONLY JSON: {"list_name": string}.', userMessage: 'Source: {{ webhook.trigger.source }}', maxTokens: 60, temperature: 0.3, credentialId: '' }),
        n('approval', 'human_approval', 500, 100, { label: 'Approve signup', message: 'Approve adding {{ webhook.trigger.email }} to Constant Contact?\nSuggested list: {{ JSON.parse(ai.response).list_name }}', expiresInMinutes: 60 }),
        n('contact', 'integration_action', 750, 100, { label: 'Create contact in Constant Contact', integration: 'constant_contact', operation: 'create_contact', credentialId: '', input: { email: '{{ webhook.trigger.email }}', first_name: '{{ webhook.trigger.first_name }}', list_ids: [] } }),
        sheetAppend('log', 1000, 100, 'Log signup', 'CTCT signups!A:D', ['{{ webhook.trigger.email }}', '{{ webhook.trigger.first_name }}', '{{ webhook.trigger.source }}', '{{ contact.contact.contact_id }}']),
      ],
      edges: [
        e('e1', 'webhook', 'ai'),
        e('e2', 'ai', 'approval'),
        e('e3', 'approval', 'contact'),
        e('e4', 'contact', 'log'),
      ],
      variables: [],
    },
  },
  {
    id: 'greenhouse-candidate-from-form',
    name: 'Greenhouse candidate from application form',
    description: 'Webhook (your careers form) → AI extracts structured candidate fields → you approve → creates the candidate in Greenhouse with the parsed fields.',
    category: 'HR',
    sampleInput: { first_name: 'Alex', last_name: 'Chen', email: 'alex@example.com', phone: '+15551234567', resume_url: 'https://example.com/r.pdf', role: 'Backend Engineer' },
    premium: true,
    definition: {
      nodes: [
        n('webhook', 'webhook_trigger', 0, 100, { label: 'Application form webhook', method: 'POST', path: 'apply' }),
        n('ai', 'ai_agent', 250, 100, { label: 'Parse candidate fields', provider: 'openai', model: 'gpt-4o-mini', systemPrompt: 'You parse job applications. Reply with ONLY JSON: {"first_name": string, "last_name": string, "email": string, "phone": string, "summary": string}.', userMessage: 'Raw form data:\n{{ webhook.trigger }}', maxTokens: 200, temperature: 0.1, credentialId: '' }),
        n('approval', 'human_approval', 500, 100, { label: 'Approve candidate', message: 'Approve creating this Greenhouse candidate for "{{ webhook.trigger.role }}"?\n\n{{ ai.response }}', expiresInMinutes: 1440 }),
        n('candidate', 'integration_action', 750, 100, { label: 'Add candidate to Greenhouse', integration: 'greenhouse', operation: 'add_candidate', credentialId: '', input: { first_name: '{{ webhook.trigger.first_name }}', last_name: '{{ webhook.trigger.last_name }}', email: '{{ webhook.trigger.email }}', phone: '{{ webhook.trigger.phone }}', resume_url: '{{ webhook.trigger.resume_url }}' } }),
        sheetAppend('log', 1000, 100, 'Log candidate', 'Greenhouse candidates!A:F', ['{{ webhook.trigger.email }}', '{{ webhook.trigger.first_name }}', '{{ webhook.trigger.last_name }}', '{{ webhook.trigger.role }}', '{{ candidate.candidate.id || "added" }}', '{{ webhook.trigger.resume_url }}']),
      ],
      edges: [
        e('e1', 'webhook', 'ai'),
        e('e2', 'ai', 'approval'),
        e('e3', 'approval', 'candidate'),
        e('e4', 'candidate', 'log'),
      ],
      variables: [],
    },
  },
  {
    id: 'lever-candidate-from-referral',
    name: 'Lever candidate from referral',
    description: 'Webhook (your employee referral form) → AI drafts a brief note about why the candidate is a fit → you approve creating the candidate → creates it in Lever → you approve the note → adds the note to the candidate.',
    category: 'HR',
    sampleInput: { name: 'Jordan Smith', email: 'jordan@example.com', referrer: 'Pat', role: 'Sales Lead' },
    premium: true,
    definition: {
      nodes: [
        n('webhook', 'webhook_trigger', 0, 100, { label: 'Referral form webhook', method: 'POST', path: 'refer' }),
        n('ai', 'ai_agent', 250, 100, { label: 'Draft referral note', provider: 'openai', model: 'gpt-4o-mini', systemPrompt: 'Write a 2-sentence internal note for a referred candidate. Plain text. Under 50 words.', userMessage: 'Name: {{ webhook.trigger.name }}\nRole: {{ webhook.trigger.role }}\nReferrer: {{ webhook.trigger.referrer }}', maxTokens: 120, temperature: 0.4, credentialId: '' }),
        n('approval-candidate', 'human_approval', 500, 100, { label: 'Approve Lever candidate', message: 'Approve creating this Lever candidate?\n\n{{ webhook.trigger.name }} → {{ webhook.trigger.role }}\nNote draft: {{ ai.response }}', expiresInMinutes: 1440 }),
        n('candidate', 'integration_action', 750, 100, { label: 'Create Lever candidate', integration: 'lever', operation: 'create_candidate', credentialId: '', input: { name: '{{ webhook.trigger.name }}', emails: [{ email: '{{ webhook.trigger.email }}' }], tags: ['referral', '{{ webhook.trigger.role }}'] } }),
        n('approval-note', 'human_approval', 1000, 100, { label: 'Approve adding note', message: 'Candidate created ({{ candidate.candidate.id }}). Approve attaching the referral note?', expiresInMinutes: 1440 }),
        n('note', 'integration_action', 1250, 100, { label: 'Add referral note', integration: 'lever', operation: 'add_candidate_note', credentialId: '', input: { candidate_id: '{{ candidate.candidate.id }}', note: 'Referred by {{ webhook.trigger.referrer }} for {{ webhook.trigger.role }}. {{ ai.response }}' } }),
        sheetAppend('log', 1500, 100, 'Log referral', 'Lever referrals!A:E', ['{{ webhook.trigger.email }}', '{{ webhook.trigger.name }}', '{{ webhook.trigger.role }}', '{{ webhook.trigger.referrer }}', '{{ candidate.candidate.id }}']),
      ],
      edges: [
        e('e1', 'webhook', 'ai'),
        e('e2', 'ai', 'approval-candidate'),
        e('e3', 'approval-candidate', 'candidate'),
        e('e4', 'candidate', 'approval-note'),
        e('e5', 'approval-note', 'note'),
        e('e6', 'note', 'log'),
      ],
      variables: [],
    },
  },
  {
    id: 'bamboohr-time-off-reminder',
    name: 'BambooHR time-off reminder',
    description: 'Manual run (schedule this workflow for Monday 9 AM) → lists BambooHR time-off requests open this week → AI writes a one-line Slack reminder → you approve → posts to the team channel so people know who is out.',
    category: 'HR',
    sampleInput: { run_at: 'Monday 9 AM', week: '2025-W47' },
    premium: true,
    definition: {
      nodes: [
        n('start', 'manual_trigger', 0, 100, { label: 'Weekly reminder (schedule this workflow for Monday 9 AM)' }),
        n('requests', 'integration_action', 250, 100, { label: 'List BambooHR time-off', integration: 'bamboohr', operation: 'list_time_off_requests', credentialId: '', input: { limit: 50 } }),
        n('ai', 'ai_agent', 500, 100, { label: 'Draft reminder', provider: 'openai', model: 'gpt-4o-mini', systemPrompt: 'Read the time-off requests and write a single Slack message listing who is out this week. Plain text, bullet lines, under 80 words.', userMessage: 'Time-off requests:\n{{ requests.requests }}', maxTokens: 200, temperature: 0.2, credentialId: '' }),
        n('approval', 'human_approval', 750, 100, { label: 'Approve reminder', message: 'Approve posting this out-of-office reminder to Slack?\n\n{{ ai.response }}', expiresInMinutes: 60 }),
        n('slack', 'slack_message', 1000, 100, { label: 'Post to #team', channel: '#team', text: '{{ ai.response }}', credentialId: '' }),
      ],
      edges: [
        e('e1', 'start', 'requests'),
        e('e2', 'requests', 'ai'),
        e('e3', 'ai', 'approval'),
        e('e4', 'approval', 'slack'),
      ],
      variables: [],
    },
  },
  {
    id: 'gusto-new-employee-on-hire',
    name: 'Gusto new employee on hire',
    description: 'Webhook (your HR tool fires on hire) → AI drafts a welcome message and equipment list → you approve → creates the employee in Gusto and logs the equipment request.',
    category: 'HR',
    sampleInput: { company_id: '123', first_name: 'Sam', last_name: 'Tanaka', email: 'sam@example.com', role: 'Engineer' },
    premium: true,
    definition: {
      nodes: [
        n('webhook', 'webhook_trigger', 0, 100, { label: 'Hire webhook', method: 'POST', path: 'hire' }),
        n('ai', 'ai_agent', 250, 100, { label: 'Draft onboarding note', provider: 'openai', model: 'gpt-4o-mini', systemPrompt: 'Write a short welcome and a 3-item equipment list for a new hire. Reply with ONLY JSON: {"welcome": string, "equipment": [string, string, string]}.', userMessage: 'Name: {{ webhook.trigger.first_name }} {{ webhook.trigger.last_name }}\nRole: {{ webhook.trigger.role }}', maxTokens: 200, temperature: 0.4, credentialId: '' }),
        n('approval', 'human_approval', 500, 100, { label: 'Approve Gusto create', message: 'Approve creating this Gusto employee?\n\n{{ webhook.trigger.first_name }} {{ webhook.trigger.last_name }} @ {{ webhook.trigger.role }}\n{{ ai.response }}', expiresInMinutes: 1440 }),
        n('emp', 'integration_action', 750, 100, { label: 'Create Gusto employee', integration: 'gusto', operation: 'create_employee', credentialId: '', input: { company_id: '{{ webhook.trigger.company_id }}', first_name: '{{ webhook.trigger.first_name }}', last_name: '{{ webhook.trigger.last_name }}', email: '{{ webhook.trigger.email }}', job_title: '{{ webhook.trigger.role }}' } }),
        sheetAppend('log', 1000, 100, 'Log hire', 'Gusto hires!A:G', ['{{ webhook.trigger.email }}', '{{ webhook.trigger.first_name }}', '{{ webhook.trigger.last_name }}', '{{ webhook.trigger.role }}', '{{ emp.employee.id || "added" }}', '{{ ai.response }}', 'Onboarding']),
      ],
      edges: [
        e('e1', 'webhook', 'ai'),
        e('e2', 'ai', 'approval'),
        e('e3', 'approval', 'emp'),
        e('e4', 'emp', 'log'),
      ],
      variables: [],
    },
  },
  {
    id: 'mixpanel-track-on-event',
    name: 'Mixpanel track on product event',
    description: 'Webhook (your product event) → you approve → tracks the event in Mixpanel with the supplied properties, so you can measure it without instrumenting the client.',
    category: 'Analytics',
    sampleInput: { event: 'signup_completed', distinct_id: 'user_42', properties: { plan: 'pro', source: 'email' } },
    premium: true,
    definition: {
      nodes: [
        n('webhook', 'webhook_trigger', 0, 100, { label: 'Product event webhook', method: 'POST', path: 'mixpanel-event' }),
        n('approval', 'human_approval', 250, 100, { label: 'Approve Mixpanel track', message: 'Approve tracking this event in Mixpanel?\n\nEvent: {{ webhook.trigger.event }}\nUser: {{ webhook.trigger.distinct_id }}\nProperties: {{ webhook.trigger.properties }}', expiresInMinutes: 30 }),
        n('track', 'integration_action', 500, 100, { label: 'Track Mixpanel event', integration: 'mixpanel', operation: 'track_event', credentialId: '', input: { event: '{{ webhook.trigger.event }}', distinct_id: '{{ webhook.trigger.distinct_id }}', properties: '{{ webhook.trigger.properties }}' } }),
        sheetAppend('log', 750, 100, 'Log tracked event', 'Mixpanel tracks!A:D', ['{{ webhook.trigger.event }}', '{{ webhook.trigger.distinct_id }}', '{{ webhook.trigger.properties }}', '{{ track.result || "tracked" }}']),
      ],
      edges: [
        e('e1', 'webhook', 'approval'),
        e('e2', 'approval', 'track'),
        e('e3', 'track', 'log'),
      ],
      variables: [],
    },
  },
  {
    id: 'box-share-on-approval',
    name: 'Box share file on approval',
    description: 'Webhook (your request tool) → you approve → shares the requested Box file by creating an open shared link and logs the link in your Sheet.',
    category: 'Productivity',
    sampleInput: { file_id: 'f_123', requester: 'jordan@example.com', reason: 'External audit' },
    premium: true,
    definition: {
      nodes: [
        n('webhook', 'webhook_trigger', 0, 100, { label: 'Share request webhook', method: 'POST', path: 'box-share' }),
        n('approval', 'human_approval', 250, 100, { label: 'Approve Box share', message: 'Approve sharing Box file {{ webhook.trigger.file_id }}?\n\nRequester: {{ webhook.trigger.requester }}\nReason: {{ webhook.trigger.reason }}', expiresInMinutes: 30 }),
        n('share', 'integration_action', 500, 100, { label: 'Create Box shared link', integration: 'box', operation: 'share_file', credentialId: '', input: { file_id: '{{ webhook.trigger.file_id }}' } }),
        sheetAppend('log', 750, 100, 'Log share', 'Box shares!A:E', ['{{ webhook.trigger.file_id }}', '{{ webhook.trigger.requester }}', '{{ webhook.trigger.reason }}', '{{ share.shared_link.url || "shared" }}', '{{ share.shared_link.id }}']),
      ],
      edges: [
        e('e1', 'webhook', 'approval'),
        e('e2', 'approval', 'share'),
        e('e3', 'share', 'log'),
      ],
      variables: [],
    },
  },
  {
    id: 'monday-create-item-on-form',
    name: 'Monday.com create item on form submission',
    description: 'Webhook (your intake form) → AI classifies the request and suggests an item name and priority → you approve → creates the item on a Monday.com board (set the board_id when you wire this up).',
    category: 'Productivity',
    sampleInput: { request: 'Need new laptop — broken screen', team: 'IT' },
    premium: true,
    definition: {
      nodes: [
        n('webhook', 'webhook_trigger', 0, 100, { label: 'Intake form webhook', method: 'POST', path: 'monday-intake' }),
        n('ai', 'ai_agent', 250, 100, { label: 'Suggest Monday fields', provider: 'openai', model: 'gpt-4o-mini', systemPrompt: 'You triage intake requests. Reply with ONLY JSON: {"item_name": string, "column_values": {"text": string, "priority": "Low"|"Medium"|"High"}}.', userMessage: 'Request: {{ webhook.trigger.request }}\nTeam: {{ webhook.trigger.team }}', maxTokens: 150, temperature: 0.3, credentialId: '' }),
        n('approval', 'human_approval', 500, 100, { label: 'Approve Monday item', message: 'Approve creating this Monday.com item?\n\n{{ ai.response }}\n\nMake sure the board_id on the Create Monday item step is set to your board (the step will refuse to run until you fill it in).', expiresInMinutes: 60 }),
        n('item', 'integration_action', 750, 100, { label: 'Create Monday item — set board_id!', integration: 'monday', operation: 'create_item', credentialId: '', input: { board_id: '', item_name: '{{ JSON.parse(ai.response).item_name }}' } }),
        sheetAppend('log', 1000, 100, 'Log item', 'Monday items!A:C', ['{{ webhook.trigger.request }}', '{{ webhook.trigger.team }}', '{{ item.result.create_item.id || "created" }}']),
      ],
      edges: [
        e('e1', 'webhook', 'ai'),
        e('e2', 'ai', 'approval'),
        e('e3', 'approval', 'item'),
        e('e4', 'item', 'log'),
      ],
      variables: [],
    },
  },

  // ── Wave 5 connector templates — one per new connector ──────────────

  {
    id: 'docusign-send-contract-on-approval',
    name: 'DocuSign send contract on approval',
    description: 'Webhook (your CRM fires when a deal closes with `signer_email`, `signer_name`, `document_id`, `document_name`, `document_extension`) → you approve → creates and sends a DocuSign envelope for the signer. The webhook must carry document details (documentId, name, fileExtension) — DocuSign needs those to attach the file.',
    category: 'Sales',
    sampleInput: { signer_email: 'contractor@example.com', signer_name: 'Sam Tanaka', document_id: '1', document_name: 'MSA-2024-Q1', document_extension: 'pdf', email_subject: 'Please sign the MSA' },
    premium: true,
    definition: {
      nodes: [
        n('webhook', 'webhook_trigger', 0, 100, { label: 'Deal closed webhook', method: 'POST', path: 'contract-sign' }),
        n('approval', 'human_approval', 250, 100, { label: 'Approve contract send', message: 'Approve sending a DocuSign envelope to {{ webhook.trigger.signer_name }} ({{ webhook.trigger.signer_email }})?\n\nDocument: {{ webhook.trigger.document_name }}.{{ webhook.trigger.document_extension }}', expiresInMinutes: 1440 }),
        n('envelope', 'integration_action', 500, 100, { label: 'Send DocuSign envelope', integration: 'docusign', operation: 'send_envelope', credentialId: '', input: { email_subject: '{{ webhook.trigger.email_subject || "Please sign this document" }}', signers: [{ email: '{{ webhook.trigger.signer_email }}', name: '{{ webhook.trigger.signer_name }}', recipientId: 'signer-1' }], documents: [{ documentId: '{{ webhook.trigger.document_id }}', name: '{{ webhook.trigger.document_name }}', fileExtension: '{{ webhook.trigger.document_extension }}' }] } }),
        sheetAppend('log', 750, 100, 'Log sent contract', 'Sent contracts!A:F', ['{{ webhook.trigger.signer_email }}', '{{ webhook.trigger.signer_name }}', '{{ webhook.trigger.document_name }}', '{{ envelope.envelopeId }}', 'Sent', '{{ webhook.trigger.email_subject }}']),
      ],
      edges: [
        e('e1', 'webhook', 'approval'),
        e('e2', 'approval', 'envelope'),
        e('e3', 'envelope', 'log'),
      ],
      variables: [],
    },
  },
  {
    id: 'mailgun-welcome-on-signup',
    name: 'Mailgun welcome on signup',
    description: 'Webhook (your form sends a new signup with `from_email`, `from_name`, `to_email`, `to_name`) → AI drafts a welcome subject and body → you approve → sends the email via Mailgun.',
    category: 'Marketing',
    sampleInput: { from_email: 'hello@mg.example.com', from_name: 'Acme', to_email: 'new@example.com', to_name: 'Sam', signup_source: 'lead-magnet-pdf' },
    premium: true,
    definition: {
      nodes: [
        n('webhook', 'webhook_trigger', 0, 100, { label: 'New signup webhook', method: 'POST', path: 'mailgun-welcome' }),
        n('ai', 'ai_agent', 250, 100, { label: 'Draft welcome email', provider: 'openai', model: 'gpt-4o-mini', systemPrompt: 'You write onboarding emails. Reply with ONLY JSON: {"subject": string, "html": string}. HTML body under 100 words, references the signup source.', userMessage: 'From: {{ webhook.trigger.from_name }} ({{ webhook.trigger.from_email }})\nTo: {{ webhook.trigger.to_name }}\nSource: {{ webhook.trigger.signup_source }}', maxTokens: 300, temperature: 0.4, credentialId: '' }),
        n('approval', 'human_approval', 500, 100, { label: 'Approve welcome email', message: 'Approve sending this welcome email to {{ webhook.trigger.to_email }}?\n\n{{ ai.response }}', expiresInMinutes: 60 }),
        n('send', 'integration_action', 750, 100, { label: 'Send via Mailgun', integration: 'mailgun', operation: 'send_email', credentialId: '', input: { from: '{{ webhook.trigger.from_name }} <{{ webhook.trigger.from_email }}>', to: '{{ webhook.trigger.to_name }} <{{ webhook.trigger.to_email }}>', subject: '{{ JSON.parse(ai.response).subject }}', html: '{{ JSON.parse(ai.response).html }}' } }),
        sheetAppend('log', 1000, 100, 'Log signup', 'Mailgun signups!A:E', ['{{ webhook.trigger.to_email }}', '{{ webhook.trigger.to_name }}', '{{ webhook.trigger.signup_source }}', '{{ send.id }}', 'Sent']),
      ],
      edges: [
        e('e1', 'webhook', 'ai'),
        e('e2', 'ai', 'approval'),
        e('e3', 'approval', 'send'),
        e('e4', 'send', 'log'),
      ],
      variables: [],
    },
  },
  {
    id: 'postmark-bounce-alert',
    name: 'Postmark bounce alert on webhook',
    description: 'Webhook (your delivery monitor sends a bounce event with `email`, `subject`, `type`, `bounce_id`) → AI drafts a short alert → you approve → posts to Slack and logs the bounce.',
    category: 'Marketing',
    sampleInput: { email: 'bounced@example.com', subject: 'Newsletter #5', type: 'HardBounce', bounce_id: 12345 },
    premium: true,
    definition: {
      nodes: [
        n('webhook', 'webhook_trigger', 0, 100, { label: 'Bounce event webhook', method: 'POST', path: 'postmark-bounce' }),
        n('ai', 'ai_agent', 250, 100, { label: 'Draft alert', provider: 'openai', model: 'gpt-4o-mini', systemPrompt: 'You are a deliverability monitor. Write a short Slack alert naming the bounced email, the bounce type, and the suggested action. Under 50 words.', userMessage: 'Bounced email: {{ webhook.trigger.email }}\nSubject: {{ webhook.trigger.subject }}\nType: {{ webhook.trigger.type }}', maxTokens: 100, temperature: 0.2, credentialId: '' }),
        n('approval', 'human_approval', 500, 100, { label: 'Approve alert', message: 'Approve posting this bounce alert to Slack?\n\n{{ ai.response }}', expiresInMinutes: 30 }),
        n('slack', 'slack_message', 750, 0, { label: 'Post to #deliverability', channel: '#deliverability', text: 'Postmark bounce: {{ webhook.trigger.type }} on {{ webhook.trigger.email }} (subject: {{ webhook.trigger.subject }}).\n\n{{ ai.response }}', credentialId: '' }),
        sheetAppend('log', 750, 200, 'Log bounce', 'Postmark bounces!A:E', ['{{ webhook.trigger.email }}', '{{ webhook.trigger.subject }}', '{{ webhook.trigger.type }}', '{{ webhook.trigger.bounce_id }}', 'Alerted']),
      ],
      edges: [
        e('e1', 'webhook', 'ai'),
        e('e2', 'ai', 'approval'),
        e('e3', 'approval', 'slack'),
        e('e4', 'approval', 'log'),
      ],
      variables: [],
    },
  },
  {
    id: 'ga4-traffic-anomaly-alert',
    name: 'Google Analytics 4 traffic anomaly alert',
    description: 'Schedule (run daily at 9 AM) → runs a GA4 report for yesterday with a `property_id`, `dimensions` and `metrics` → AI compares the row to the previous week → you approve → posts the anomaly alert to Slack and logs it.',
    category: 'Analytics',
    sampleInput: { property_id: '123', run_at: 'Daily 9 AM' },
    premium: true,
    definition: {
      nodes: [
        n('start', 'manual_trigger', 0, 100, { label: 'Daily traffic check (schedule this workflow for 9 AM)' }),
        n('report', 'integration_action', 250, 100, { label: 'Run GA4 report (yesterday)', integration: 'google_analytics_4', operation: 'run_report', credentialId: '', input: { property_id: '{{ start.trigger.property_id }}', dimensions: [{ name: 'date' }], metrics: [{ name: 'sessions' }, { name: 'screenPageViews' }], start_date: 'yesterday', end_date: 'yesterday' } }),
        n('ai', 'ai_agent', 500, 100, { label: 'Analyze for anomalies', provider: 'openai', model: 'gpt-4o-mini', systemPrompt: 'You are a traffic analyst. Read the GA4 report rows (date, sessions, page views). Compare to your general knowledge of "normal" for a web app. Flag only genuinely anomalous rows (a 3x spike or drop). Reply with a short Slack message under 80 words, or exactly "No anomalies detected." if everything is normal.', userMessage: 'GA4 rows for yesterday:\n{{ report.rows }}', maxTokens: 200, temperature: 0.2, credentialId: '' }),
        n('approval', 'human_approval', 750, 100, { label: 'Approve alert', message: 'Approve posting this GA4 anomaly alert to Slack?\n\n{{ ai.response }}', expiresInMinutes: 60 }),
        n('slack', 'slack_message', 1000, 0, { label: 'Post to #growth', channel: '#growth', text: '{{ ai.response }}', credentialId: '' }),
        sheetAppend('log', 1000, 200, 'Log report', 'GA4 daily reports!A:C', ['{{ start.trigger.property_id }}', '{{ report.rowCount }}', '{{ ai.response }}']),
      ],
      edges: [
        e('e1', 'start', 'report'),
        e('e2', 'report', 'ai'),
        e('e3', 'ai', 'approval'),
        e('e4', 'approval', 'slack'),
        e('e5', 'approval', 'log'),
      ],
      variables: [],
    },
  },
  {
    id: 'plaid-transaction-alert',
    name: 'Plaid transaction alert on large spend',
    description: 'Webhook (your Plaid webhook fires on a new transaction with `transaction_id`, `access_token`, `account_id`, `amount`, `name`, `date`) → AI classifies whether the amount is suspicious → you approve → posts an alert to Slack and logs the transaction.',
    category: 'Finance',
    sampleInput: { transaction_id: 'tx-001', access_token: 'access-prod-xxx', account_id: 'acc-1', amount: -2500, name: 'WIRE TRANSFER', date: '2024-06-01' },
    premium: true,
    definition: {
      nodes: [
        n('webhook', 'webhook_trigger', 0, 100, { label: 'Plaid transaction webhook', method: 'POST', path: 'plaid-tx' }),
        n('ai', 'ai_agent', 250, 100, { label: 'Classify spend', provider: 'openai', model: 'gpt-4o-mini', systemPrompt: 'You are a fraud monitor. Read the transaction amount (negative = spend). Flag amounts below -$1000 as suspicious for a typical consumer account. Reply with a short Slack message under 60 words, or exactly "No alert." if the amount is normal.', userMessage: 'Transaction:\nID: {{ webhook.trigger.transaction_id }}\nName: {{ webhook.trigger.name }}\nAmount: {{ webhook.trigger.amount }}\nDate: {{ webhook.trigger.date }}', maxTokens: 100, temperature: 0.1, credentialId: '' }),
        n('approval', 'human_approval', 500, 100, { label: 'Approve alert', message: 'Approve posting this Plaid transaction alert to Slack?\n\n{{ ai.response }}', expiresInMinutes: 30 }),
        n('slack', 'slack_message', 750, 0, { label: 'Post to #finance-alerts', channel: '#finance-alerts', text: 'Plaid transaction alert: {{ webhook.trigger.name }} ({{ webhook.trigger.amount }}) on {{ webhook.trigger.date }}.\n\n{{ ai.response }}', credentialId: '' }),
        sheetAppend('log', 750, 200, 'Log transaction', 'Plaid alerts!A:E', ['{{ webhook.trigger.transaction_id }}', '{{ webhook.trigger.name }}', '{{ webhook.trigger.amount }}', '{{ webhook.trigger.date }}', '{{ ai.response }}']),
      ],
      edges: [
        e('e1', 'webhook', 'ai'),
        e('e2', 'ai', 'approval'),
        e('e3', 'approval', 'slack'),
        e('e4', 'approval', 'log'),
      ],
      variables: [],
    },
  },
  {
    id: 'gitlab-issue-on-bug-report',
    name: 'GitLab issue on bug report',
    description: 'Webhook (your support tool forwards a bug report with `project_id`, `title`, `description`, `severity`) → AI summarizes the report into a GitLab-friendly issue body → you approve → creates the issue in GitLab.',
    category: 'DevOps',
    sampleInput: { project_id: '42', title: 'Login page 500s on Safari', description: 'Steps to reproduce: 1. Open login page 2. Click Sign In 3. Get a 500', severity: 'high' },
    premium: true,
    definition: {
      nodes: [
        n('webhook', 'webhook_trigger', 0, 100, { label: 'Bug report webhook', method: 'POST', path: 'gitlab-bug' }),
        n('ai', 'ai_agent', 250, 100, { label: 'Summarize for GitLab', provider: 'openai', model: 'gpt-4o-mini', systemPrompt: 'You format bug reports for GitLab. Rewrite the description in Markdown with sections: Summary, Steps to Reproduce, Expected, Actual, Severity. Under 200 words.', userMessage: 'Title: {{ webhook.trigger.title }}\nDescription: {{ webhook.trigger.description }}\nSeverity: {{ webhook.trigger.severity }}', maxTokens: 300, temperature: 0.2, credentialId: '' }),
        n('approval', 'human_approval', 500, 100, { label: 'Approve GitLab issue', message: 'Approve creating this GitLab issue in project {{ webhook.trigger.project_id }}?\n\nTitle: {{ webhook.trigger.title }}\n\n{{ ai.response }}', expiresInMinutes: 60 }),
        n('issue', 'integration_action', 750, 100, { label: 'Create GitLab issue', integration: 'gitlab', operation: 'create_issue', credentialId: '', input: { project_id: '{{ webhook.trigger.project_id }}', title: '[Bug] {{ webhook.trigger.title }}', description: '{{ ai.response }}' } }),
        sheetAppend('log', 1000, 100, 'Log issue', 'GitLab issues!A:E', ['{{ webhook.trigger.project_id }}', '{{ webhook.trigger.title }}', '{{ webhook.trigger.severity }}', '{{ issue.issue.iid }}', 'Created']),
      ],
      edges: [
        e('e1', 'webhook', 'ai'),
        e('e2', 'ai', 'approval'),
        e('e3', 'approval', 'issue'),
        e('e4', 'issue', 'log'),
      ],
      variables: [],
    },
  },
  {
    id: 'vercel-rollback-on-failure',
    name: 'Vercel rollback on deployment failure',
    description: 'Webhook (your monitoring tool fires when the latest production deployment is erroring with `project_id`, `deployment_id`, `team_id`, `error_rate`) → you approve → cancels the deployment and logs the rollback.',
    category: 'DevOps',
    sampleInput: { project_id: 'prj_abc', deployment_id: 'dpl_xyz', team_id: 'team_123', error_rate: '12.5%' },
    premium: true,
    definition: {
      nodes: [
        n('webhook', 'webhook_trigger', 0, 100, { label: 'Deployment failure webhook', method: 'POST', path: 'vercel-failure' }),
        n('approval', 'human_approval', 250, 100, { label: 'Approve rollback', message: 'Approve cancelling Vercel deployment {{ webhook.trigger.deployment_id }} (project {{ webhook.trigger.project_id }}, team {{ webhook.trigger.team_id }})?\n\nError rate: {{ webhook.trigger.error_rate }}', expiresInMinutes: 10 }),
        n('cancel', 'integration_action', 500, 100, { label: 'Cancel Vercel deployment', integration: 'vercel', operation: 'cancel_deployment', credentialId: '', input: { deployment_id: '{{ webhook.trigger.deployment_id }}', teamId: '{{ webhook.trigger.team_id }}' } }),
        sheetAppend('log', 750, 100, 'Log rollback', 'Vercel rollbacks!A:E', ['{{ webhook.trigger.project_id }}', '{{ webhook.trigger.deployment_id }}', '{{ webhook.trigger.team_id }}', '{{ webhook.trigger.error_rate }}', 'Cancelled']),
      ],
      edges: [
        e('e1', 'webhook', 'approval'),
        e('e2', 'approval', 'cancel'),
        e('e3', 'cancel', 'log'),
      ],
      variables: [],
    },
  },
  {
    id: 'wise-transfer-on-approval',
    name: 'Wise transfer on approval',
    description: 'Webhook (your payout tool requests a Wise transfer with `transfer_id`, `profile_id`) → you approve → cancels the transfer if it was misrouted (Wise transfers cannot be created via the API; this template demonstrates the cancel operation).',
    category: 'Finance',
    sampleInput: { transfer_id: '301', profile_id: '999' },
    premium: true,
    definition: {
      nodes: [
        n('webhook', 'webhook_trigger', 0, 100, { label: 'Payout request webhook', method: 'POST', path: 'wise-payout' }),
        n('approval', 'human_approval', 250, 100, { label: 'Approve transfer cancellation', message: 'Approve cancelling Wise transfer {{ webhook.trigger.transfer_id }} (profile {{ webhook.trigger.profile_id }})?', expiresInMinutes: 10 }),
        n('cancel', 'integration_action', 500, 100, { label: 'Cancel Wise transfer', integration: 'wise', operation: 'cancel_transfer', credentialId: '', input: { transfer_id: '{{ webhook.trigger.transfer_id }}', profile_id: '{{ webhook.trigger.profile_id }}' } }),
        sheetAppend('log', 750, 100, 'Log cancellation', 'Wise cancellations!A:C', ['{{ webhook.trigger.transfer_id }}', '{{ webhook.trigger.profile_id }}', '{{ cancel.canceled }}']),
      ],
      edges: [
        e('e1', 'webhook', 'approval'),
        e('e2', 'approval', 'cancel'),
        e('e3', 'cancel', 'log'),
      ],
      variables: [],
    },
  },
  {
    id: 'amplitude-track-on-purchase',
    name: 'Amplitude track on purchase',
    description: 'Webhook (your checkout fires on purchase with `user_id`, `event_type`, `event_properties`) → you approve → tracks the event in Amplitude and logs it.',
    category: 'Analytics',
    sampleInput: { user_id: 'u123', event_type: 'purchase_completed', event_properties: { product: 'Course: SEO Foundations', revenue: 49.99 } },
    premium: true,
    definition: {
      nodes: [
        n('webhook', 'webhook_trigger', 0, 100, { label: 'Purchase webhook', method: 'POST', path: 'amp-track' }),
        n('approval', 'human_approval', 250, 100, { label: 'Approve track event', message: 'Approve tracking this event in Amplitude?\n\nEvent: {{ webhook.trigger.event_type }}\nUser: {{ webhook.trigger.user_id }}\nProperties: {{ webhook.trigger.event_properties }}', expiresInMinutes: 30 }),
        n('track', 'integration_action', 500, 100, { label: 'Track Amplitude event', integration: 'amplitude', operation: 'track_event', credentialId: '', input: { user_id: '{{ webhook.trigger.user_id }}', event_type: '{{ webhook.trigger.event_type }}', event_properties: '{{ webhook.trigger.event_properties }}' } }),
        sheetAppend('log', 750, 100, 'Log tracked event', 'Amplitude tracks!A:D', ['{{ webhook.trigger.user_id }}', '{{ webhook.trigger.event_type }}', '{{ webhook.trigger.event_properties }}', '{{ track.ok || "tracked" }}']),
      ],
      edges: [
        e('e1', 'webhook', 'approval'),
        e('e2', 'approval', 'track'),
        e('e3', 'track', 'log'),
      ],
      variables: [],
    },
  },
  {
    id: 'miro-sticky-note-on-feedback',
    name: 'Miro sticky note on customer feedback',
    description: 'Webhook (your feedback tool forwards a customer quote with `board_id`, `content`) → AI formats it as a short sticky note → you approve → creates a sticky note on the Miro board.',
    category: 'Productivity',
    sampleInput: { board_id: 'uXjVP2n0Q2Y=', content: 'The new onboarding flow took me 30 minutes instead of 5. Please simplify.' },
    premium: true,
    definition: {
      nodes: [
        n('webhook', 'webhook_trigger', 0, 100, { label: 'Customer feedback webhook', method: 'POST', path: 'miro-feedback' }),
        n('ai', 'ai_agent', 250, 100, { label: 'Format sticky note', provider: 'openai', model: 'gpt-4o-mini', systemPrompt: 'You format customer feedback as a Miro sticky note. Rewrite the feedback as a single sentence under 20 words. Keep the customer voice.', userMessage: 'Feedback: {{ webhook.trigger.content }}', maxTokens: 60, temperature: 0.3, credentialId: '' }),
        n('approval', 'human_approval', 500, 100, { label: 'Approve sticky note', message: 'Approve adding this sticky note to Miro board {{ webhook.trigger.board_id }}?\n\n{{ ai.response }}', expiresInMinutes: 60 }),
        n('sticky', 'integration_action', 750, 100, { label: 'Create Miro sticky note', integration: 'miro', operation: 'create_sticky_note', credentialId: '', input: { board_id: '{{ webhook.trigger.board_id }}', content: '{{ ai.response }}', shape: 'square' } }),
        sheetAppend('log', 1000, 100, 'Log feedback', 'Miro feedback!A:C', ['{{ webhook.trigger.board_id }}', '{{ webhook.trigger.content }}', '{{ sticky.id }}']),
      ],
      edges: [
        e('e1', 'webhook', 'ai'),
        e('e2', 'ai', 'approval'),
        e('e3', 'approval', 'sticky'),
        e('e4', 'sticky', 'log'),
      ],
      variables: [],
    },
  },

  // ── Wave 6/7 connector templates — one per new connector ──────────

  {
    id: 'segment-track-on-purchase',
    name: 'Segment track on purchase',
    description: 'Webhook (your checkout fires on purchase with `user_id`, `event_name`, `properties`) → you approve → tracks the event in Segment.',
    category: 'Analytics',
    sampleInput: { user_id: 'u123', event_name: 'purchase_completed', properties: { revenue: 49.99, product: 'SEO Course' } },
    premium: true,
    definition: {
      nodes: [
        n('webhook', 'webhook_trigger', 0, 100, { label: 'Purchase webhook', method: 'POST', path: 'segment-track' }),
        n('approval', 'human_approval', 250, 100, { label: 'Approve track', message: 'Approve tracking this event in Segment?\n\nUser: {{ webhook.trigger.user_id }}\nEvent: {{ webhook.trigger.event_name }}\nProperties: {{ webhook.trigger.properties }}', expiresInMinutes: 30 }),
        n('track', 'integration_action', 500, 100, { label: 'Track Segment event', integration: 'segment', operation: 'track_event', credentialId: '', input: { user_id: '{{ webhook.trigger.user_id }}', event: '{{ webhook.trigger.event_name }}', properties: '{{ webhook.trigger.properties }}' } }),
        sheetAppend('log', 750, 100, 'Log tracked event', 'Segment tracks!A:D', ['{{ webhook.trigger.user_id }}', '{{ webhook.trigger.event_name }}', '{{ webhook.trigger.properties }}', 'Tracked']),
      ],
      edges: [
        e('e1', 'webhook', 'approval'),
        e('e2', 'approval', 'track'),
        e('e3', 'track', 'log'),
      ],
      variables: [],
    },
  },
  {
    id: 'cloudinary-upload-on-form',
    name: 'Cloudinary upload on form submission',
    description: 'Webhook (your form sends `file_url` and optional `public_id`) → you approve → uploads the image to Cloudinary.',
    category: 'Marketing',
    sampleInput: { file_url: 'https://example.com/image.png', public_id: 'campaign-2024-hero' },
    premium: true,
    definition: {
      nodes: [
        n('webhook', 'webhook_trigger', 0, 100, { label: 'Form submission webhook', method: 'POST', path: 'cloudinary-upload' }),
        n('approval', 'human_approval', 250, 100, { label: 'Approve upload', message: 'Approve uploading {{ webhook.trigger.file_url }} to Cloudinary?', expiresInMinutes: 30 }),
        n('upload', 'integration_action', 500, 100, { label: 'Upload to Cloudinary', integration: 'cloudinary', operation: 'upload_resource', credentialId: '', input: { file_url: '{{ webhook.trigger.file_url }}', public_id: '{{ webhook.trigger.public_id }}' } }),
        sheetAppend('log', 750, 100, 'Log upload', 'Cloudinary uploads!A:C', ['{{ webhook.trigger.file_url }}', '{{ upload.public_id }}', '{{ upload.url }}']),
      ],
      edges: [
        e('e1', 'webhook', 'approval'),
        e('e2', 'approval', 'upload'),
        e('e3', 'upload', 'log'),
      ],
      variables: [],
    },
  },
  {
    id: 'bigcommerce-fulfill-order',
    name: 'BigCommerce fulfill order on webhook',
    description: 'Webhook (your fulfillment tool sends `order_id` and `status`) → you approve → updates the BigCommerce order status.',
    category: 'Ecommerce',
    sampleInput: { order_id: '1001', status: 'Shipped' },
    premium: true,
    definition: {
      nodes: [
        n('webhook', 'webhook_trigger', 0, 100, { label: 'Fulfillment webhook', method: 'POST', path: 'bigcommerce-fulfill' }),
        n('approval', 'human_approval', 250, 100, { label: 'Approve status update', message: 'Approve updating BigCommerce order {{ webhook.trigger.order_id }} to "{{ webhook.trigger.status }}"?', expiresInMinutes: 30 }),
        n('update', 'integration_action', 500, 100, { label: 'Update BigCommerce order', integration: 'bigcommerce', operation: 'update_order_status', credentialId: '', input: { order_id: '{{ webhook.trigger.order_id }}', status: '{{ webhook.trigger.status }}' } }),
        sheetAppend('log', 750, 100, 'Log fulfillment', 'BigCommerce orders!A:C', ['{{ webhook.trigger.order_id }}', '{{ webhook.trigger.status }}', 'Updated']),
      ],
      edges: [
        e('e1', 'webhook', 'approval'),
        e('e2', 'approval', 'update'),
        e('e3', 'update', 'log'),
      ],
      variables: [],
    },
  },
  {
    id: 'mailerlite-welcome-on-signup',
    name: 'MailerLite welcome on signup',
    description: 'Webhook (your form sends a new signup with `email`, `name`, `group_id`) → you approve → adds the subscriber to a MailerLite group.',
    category: 'Marketing',
    sampleInput: { email: 'new@example.com', name: 'Sam', group_id: '12345' },
    premium: true,
    definition: {
      nodes: [
        n('webhook', 'webhook_trigger', 0, 100, { label: 'Signup webhook', method: 'POST', path: 'mailerlite-signup' }),
        n('approval', 'human_approval', 250, 100, { label: 'Approve subscriber', message: 'Approve adding {{ webhook.trigger.email }} to MailerLite group {{ webhook.trigger.group_id }}?', expiresInMinutes: 60 }),
        n('add', 'integration_action', 500, 100, { label: 'Add to MailerLite group', integration: 'mailerlite', operation: 'add_subscriber_to_group', credentialId: '', input: { group_id: '{{ webhook.trigger.group_id }}', email: '{{ webhook.trigger.email }}', name: '{{ webhook.trigger.name }}' } }),
        sheetAppend('log', 750, 100, 'Log signup', 'MailerLite signups!A:D', ['{{ webhook.trigger.email }}', '{{ webhook.trigger.name }}', '{{ webhook.trigger.group_id }}', 'Added']),
      ],
      edges: [
        e('e1', 'webhook', 'approval'),
        e('e2', 'approval', 'add'),
        e('e3', 'add', 'log'),
      ],
      variables: [],
    },
  },
  {
    id: 'close-crm-lead-on-form',
    name: 'Close CRM lead on form submission',
    description: 'Webhook (your Typeform or webform sends `company_name`, `contact_email`, `contact_name`) → you approve → creates a lead in Close CRM with a contact.',
    category: 'Sales',
    sampleInput: { company_name: 'Acme Inc', contact_email: 'lead@example.com', contact_name: 'Jordan Lee' },
    premium: true,
    definition: {
      nodes: [
        n('webhook', 'webhook_trigger', 0, 100, { label: 'Form submission webhook', method: 'POST', path: 'close-lead' }),
        n('approval', 'human_approval', 250, 100, { label: 'Approve lead', message: 'Approve creating a Close CRM lead for {{ webhook.trigger.company_name }}?\n\nContact: {{ webhook.trigger.contact_name }} ({{ webhook.trigger.contact_email }})', expiresInMinutes: 60 }),
        n('lead', 'integration_action', 500, 100, { label: 'Create Close CRM lead', integration: 'close_crm', operation: 'create_lead', credentialId: '', input: { name: '{{ webhook.trigger.company_name }}', contacts: [{ email: '{{ webhook.trigger.contact_email }}', name: '{{ webhook.trigger.contact_name }}' }] } }),
        sheetAppend('log', 750, 100, 'Log lead', 'Close CRM leads!A:D', ['{{ webhook.trigger.company_name }}', '{{ webhook.trigger.contact_email }}', '{{ webhook.trigger.contact_name }}', '{{ lead.lead.id || "created" }}']),
      ],
      edges: [
        e('e1', 'webhook', 'approval'),
        e('e2', 'approval', 'lead'),
        e('e3', 'lead', 'log'),
      ],
      variables: [],
    },
  },
  {
    id: 'workable-candidate-from-referral',
    name: 'Workable candidate from referral',
    description: 'Webhook (your referral form sends `job_shortcode`, `name`, `email`, `resume_url`) → you approve → creates a candidate in Workable.',
    category: 'HR',
    sampleInput: { job_shortcode: 'ENG-1', name: 'Sam Tanaka', email: 'sam@example.com', resume_url: 'https://example.com/resume.pdf' },
    premium: true,
    definition: {
      nodes: [
        n('webhook', 'webhook_trigger', 0, 100, { label: 'Referral webhook', method: 'POST', path: 'workable-referral' }),
        n('approval', 'human_approval', 250, 100, { label: 'Approve candidate', message: 'Approve adding {{ webhook.trigger.name }} as a Workable candidate for {{ webhook.trigger.job_shortcode }}?', expiresInMinutes: 1440 }),
        n('candidate', 'integration_action', 500, 100, { label: 'Create Workable candidate', integration: 'workable', operation: 'create_candidate', credentialId: '', input: { job_shortcode: '{{ webhook.trigger.job_shortcode }}', name: '{{ webhook.trigger.name }}', email: '{{ webhook.trigger.email }}', resume_url: '{{ webhook.trigger.resume_url }}' } }),
        sheetAppend('log', 750, 100, 'Log referral', 'Workable referrals!A:E', ['{{ webhook.trigger.email }}', '{{ webhook.trigger.name }}', '{{ webhook.trigger.job_shortcode }}', '{{ webhook.trigger.resume_url }}', '{{ candidate.candidate.id || "added" }}']),
      ],
      edges: [
        e('e1', 'webhook', 'approval'),
        e('e2', 'approval', 'candidate'),
        e('e3', 'candidate', 'log'),
      ],
      variables: [],
    },
  },
  {
    id: 'deel-payment-on-approval',
    name: 'Deel payment on approval',
    description: 'Webhook (your payroll tool sends `contract_id`, `amount`, `currency`) → you approve → creates a Deel payment.',
    category: 'Finance',
    sampleInput: { contract_id: 'ctr_abc123', amount: '5000', currency: 'USD' },
    premium: true,
    definition: {
      nodes: [
        n('webhook', 'webhook_trigger', 0, 100, { label: 'Payroll webhook', method: 'POST', path: 'deel-payment' }),
        n('approval', 'human_approval', 250, 100, { label: 'Approve payment', message: 'Approve creating a Deel payment of {{ webhook.trigger.amount }} {{ webhook.trigger.currency }} for contract {{ webhook.trigger.contract_id }}?', expiresInMinutes: 30 }),
        n('payment', 'integration_action', 500, 100, { label: 'Create Deel payment', integration: 'deel', operation: 'create_payment', credentialId: '', input: { contract_id: '{{ webhook.trigger.contract_id }}', amount: '{{ webhook.trigger.amount }}', currency: '{{ webhook.trigger.currency }}' } }),
        sheetAppend('log', 750, 100, 'Log payment', 'Deel payments!A:D', ['{{ webhook.trigger.contract_id }}', '{{ webhook.trigger.amount }}', '{{ webhook.trigger.currency }}', '{{ payment.payment.id || "created" }}']),
      ],
      edges: [
        e('e1', 'webhook', 'approval'),
        e('e2', 'approval', 'payment'),
        e('e3', 'payment', 'log'),
      ],
      variables: [],
    },
  },
  {
    id: 'stripe-billing-cancel-on-churn',
    name: 'Stripe Billing cancel on churn signal',
    description: 'Webhook (your analytics tool fires a churn signal with `subscription_id`) → you approve → cancels the Stripe subscription.',
    category: 'Ecommerce',
    sampleInput: { subscription_id: 'sub_abc123', reason: 'Customer cancelled via email' },
    premium: true,
    definition: {
      nodes: [
        n('webhook', 'webhook_trigger', 0, 100, { label: 'Churn signal webhook', method: 'POST', path: 'stripe-churn' }),
        n('approval', 'human_approval', 250, 100, { label: 'Approve cancellation', message: 'Approve cancelling Stripe subscription {{ webhook.trigger.subscription_id }}?\n\nReason: {{ webhook.trigger.reason }}', expiresInMinutes: 30 }),
        n('cancel', 'integration_action', 500, 100, { label: 'Cancel Stripe subscription', integration: 'stripe_billing', operation: 'cancel_subscription', credentialId: '', input: { subscription_id: '{{ webhook.trigger.subscription_id }}' } }),
        sheetAppend('log', 750, 100, 'Log cancellation', 'Stripe cancellations!A:C', ['{{ webhook.trigger.subscription_id }}', '{{ webhook.trigger.reason }}', 'Cancelled']),
      ],
      edges: [
        e('e1', 'webhook', 'approval'),
        e('e2', 'approval', 'cancel'),
        e('e3', 'cancel', 'log'),
      ],
      variables: [],
    },
  },
  {
    id: 'supabase-insert-on-webhook',
    name: 'Supabase insert row on webhook',
    description: 'Webhook (your external tool sends `table` and `row` data) → you approve → inserts the row into a Supabase table.',
    category: 'Database',
    sampleInput: { table: 'leads', row: { name: 'Sam', email: 'sam@example.com', source: 'webinar' } },
    premium: true,
    definition: {
      nodes: [
        n('webhook', 'webhook_trigger', 0, 100, { label: 'External webhook', method: 'POST', path: 'supabase-insert' }),
        n('approval', 'human_approval', 250, 100, { label: 'Approve insert', message: 'Approve inserting a row into Supabase table {{ webhook.trigger.table }}?\n\nData: {{ webhook.trigger.row }}', expiresInMinutes: 30 }),
        n('insert', 'integration_action', 500, 100, { label: 'Insert Supabase row', integration: 'supabase', operation: 'insert_row', credentialId: '', input: { table: '{{ webhook.trigger.table }}', row: '{{ webhook.trigger.row }}' } }),
        sheetAppend('log', 750, 100, 'Log insert', 'Supabase inserts!A:B', ['{{ webhook.trigger.table }}', '{{ insert.row.id || "inserted" }}']),
      ],
      edges: [
        e('e1', 'webhook', 'approval'),
        e('e2', 'approval', 'insert'),
        e('e3', 'insert', 'log'),
      ],
      variables: [],
    },
  },
  {
    id: 'smartsheet-add-row-on-form',
    name: 'Smartsheet add row on form submission',
    description: 'Webhook (your form sends `sheet_id` and `cells` array with columnId/value pairs) → you approve → adds the row to Smartsheet.',
    category: 'Productivity',
    sampleInput: { sheet_id: '123456', cells: [{ columnId: '123', value: 'New task' }, { columnId: '456', value: 'High' }] },
    premium: true,
    definition: {
      nodes: [
        n('webhook', 'webhook_trigger', 0, 100, { label: 'Form webhook', method: 'POST', path: 'smartsheet-row' }),
        n('approval', 'human_approval', 250, 100, { label: 'Approve row', message: 'Approve adding a row to Smartsheet {{ webhook.trigger.sheet_id }}?', expiresInMinutes: 60 }),
        n('row', 'integration_action', 500, 100, { label: 'Add Smartsheet row', integration: 'smartsheet', operation: 'add_row', credentialId: '', input: { sheet_id: '{{ webhook.trigger.sheet_id }}', cells: '{{ webhook.trigger.cells }}' } }),
        sheetAppend('log', 750, 100, 'Log row', 'Smartsheet rows!A:B', ['{{ webhook.trigger.sheet_id }}', '{{ row.row.id || "added" }}']),
      ],
      edges: [
        e('e1', 'webhook', 'approval'),
        e('e2', 'approval', 'row'),
        e('e3', 'row', 'log'),
      ],
      variables: [],
    },
  },
  {
    id: 'coda-add-row-on-task',
    name: 'Coda add row on task creation',
    description: 'Webhook (your task tool sends `doc_id`, `table_id`, and `row` data) → you approve → inserts the row into a Coda table.',
    category: 'Productivity',
    sampleInput: { doc_id: 'doc-abc', table_id: 'grid-xyz', row: { name: 'New feature', status: 'Backlog', owner: 'Sam' } },
    premium: true,
    definition: {
      nodes: [
        n('webhook', 'webhook_trigger', 0, 100, { label: 'Task webhook', method: 'POST', path: 'coda-row' }),
        n('approval', 'human_approval', 250, 100, { label: 'Approve row', message: 'Approve adding a row to Coda table {{ webhook.trigger.table_id }}?', expiresInMinutes: 60 }),
        n('row', 'integration_action', 500, 100, { label: 'Insert Coda row', integration: 'coda', operation: 'insert_row', credentialId: '', input: { doc_id: '{{ webhook.trigger.doc_id }}', table_id: '{{ webhook.trigger.table_id }}', row: '{{ webhook.trigger.row }}' } }),
        sheetAppend('log', 750, 100, 'Log row', 'Coda rows!A:C', ['{{ webhook.trigger.doc_id }}', '{{ webhook.trigger.table_id }}', '{{ row.row.id || "inserted" }}']),
      ],
      edges: [
        e('e1', 'webhook', 'approval'),
        e('e2', 'approval', 'row'),
        e('e3', 'row', 'log'),
      ],
      variables: [],
    },
  },
  {
    id: 'onesignal-push-on-alert',
    name: 'OneSignal push on alert',
    description: 'Webhook (your monitoring tool sends `title`, `body`, `included_segments`) → you approve → sends a push notification via OneSignal.',
    category: 'DevOps',
    sampleInput: { title: 'Service degraded', body: 'API latency above 5s threshold', included_segments: ['Subscribed Users'] },
    premium: true,
    definition: {
      nodes: [
        n('webhook', 'webhook_trigger', 0, 100, { label: 'Alert webhook', method: 'POST', path: 'onesignal-push' }),
        n('approval', 'human_approval', 250, 100, { label: 'Approve push', message: 'Approve sending this OneSignal push notification?\n\nTitle: {{ webhook.trigger.title }}\nBody: {{ webhook.trigger.body }}', expiresInMinutes: 10 }),
        n('push', 'integration_action', 500, 100, { label: 'Send OneSignal push', integration: 'onesignal', operation: 'create_notification', credentialId: '', input: { title: '{{ webhook.trigger.title }}', body: '{{ webhook.trigger.body }}', included_segments: '{{ webhook.trigger.included_segments }}' } }),
        sheetAppend('log', 750, 100, 'Log push', 'OneSignal pushes!A:C', ['{{ webhook.trigger.title }}', '{{ webhook.trigger.body }}', '{{ push.notification.id || "sent" }}']),
      ],
      edges: [
        e('e1', 'webhook', 'approval'),
        e('e2', 'approval', 'push'),
        e('e3', 'push', 'log'),
      ],
      variables: [],
    },
  },
  {
    id: 'customer-io-identify-on-signup',
    name: 'Customer.io identify on signup',
    description: 'Webhook (your form sends `customer_id`, `email`, `name`, `traits`) → you approve → creates/updates the customer in Customer.io.',
    category: 'Marketing',
    sampleInput: { customer_id: 'u123', email: 'new@example.com', name: 'Sam', traits: { plan: 'free', source: 'organic' } },
    premium: true,
    definition: {
      nodes: [
        n('webhook', 'webhook_trigger', 0, 100, { label: 'Signup webhook', method: 'POST', path: 'cio-identify' }),
        n('approval', 'human_approval', 250, 100, { label: 'Approve identify', message: 'Approve identifying {{ webhook.trigger.email }} in Customer.io?', expiresInMinutes: 30 }),
        n('identify', 'integration_action', 500, 100, { label: 'Identify Customer.io customer', integration: 'customer_io', operation: 'identify_customer', credentialId: '', input: { customer_id: '{{ webhook.trigger.customer_id }}', attributes: '{{ webhook.trigger.traits }}' } }),
        sheetAppend('log', 750, 100, 'Log identify', 'Customer.io identifies!A:B', ['{{ webhook.trigger.customer_id }}', 'Identified']),
      ],
      edges: [
        e('e1', 'webhook', 'approval'),
        e('e2', 'approval', 'identify'),
        e('e3', 'identify', 'log'),
      ],
      variables: [],
    },
  },
  {
    id: 'pandadoc-send-on-deal-close',
    name: 'PandaDoc send on deal close',
    description: 'Webhook (your CRM fires when a deal closes with `template_id`, `document_name`, `recipient_email`, `recipient_name`) → you approve → creates and sends a PandaDoc document for e-signature.',
    category: 'Sales',
    sampleInput: { template_id: 'tpl_abc123', document_name: 'MSA - Acme Inc', recipient_email: 'signer@example.com', recipient_name: 'Jordan Lee' },
    premium: true,
    definition: {
      nodes: [
        n('webhook', 'webhook_trigger', 0, 100, { label: 'Deal closed webhook', method: 'POST', path: 'pandadoc-send' }),
        n('approval-create', 'human_approval', 250, 100, { label: 'Approve document creation', message: 'Approve creating a PandaDoc document from template {{ webhook.trigger.template_id }} for {{ webhook.trigger.recipient_name }}?', expiresInMinutes: 60 }),
        n('doc', 'integration_action', 500, 100, { label: 'Create PandaDoc document', integration: 'pandadoc', operation: 'create_document_from_template', credentialId: '', input: { template_id: '{{ webhook.trigger.template_id }}', name: '{{ webhook.trigger.document_name }}', recipients: [{ email: '{{ webhook.trigger.recipient_email }}', first_name: '{{ webhook.trigger.recipient_name }}' }] } }),
        n('approval-send', 'human_approval', 750, 100, { label: 'Approve sending', message: 'Document created ({{ doc.document.id }}). Approve sending for signature?', expiresInMinutes: 60 }),
        n('send', 'integration_action', 1000, 100, { label: 'Send PandaDoc document', integration: 'pandadoc', operation: 'send_document', credentialId: '', input: { document_id: '{{ doc.document.id }}' } }),
        sheetAppend('log', 1250, 100, 'Log sent doc', 'PandaDoc sent!A:E', ['{{ webhook.trigger.template_id }}', '{{ webhook.trigger.document_name }}', '{{ webhook.trigger.recipient_email }}', '{{ doc.document.id }}', 'Sent']),
      ],
      edges: [
        e('e1', 'webhook', 'approval-create'),
        e('e2', 'approval-create', 'doc'),
        e('e3', 'doc', 'approval-send'),
        e('e4', 'approval-send', 'send'),
        e('e5', 'send', 'log'),
      ],
      variables: [],
    },
  },
  {
    id: 'webflow-publish-on-update',
    name: 'Webflow publish CMS item on update',
    description: 'Webhook (your content tool sends `collection_id` and `fields`) → you approve → creates a new CMS collection item in Webflow.',
    category: 'Ecommerce',
    sampleInput: { collection_id: 'col_abc123', fields: { name: 'New blog post', slug: 'new-blog-post', _archived: false, _draft: false } },
    premium: true,
    definition: {
      nodes: [
        n('webhook', 'webhook_trigger', 0, 100, { label: 'Content update webhook', method: 'POST', path: 'webflow-publish' }),
        n('approval', 'human_approval', 250, 100, { label: 'Approve publish', message: 'Approve publishing a new Webflow CMS item in collection {{ webhook.trigger.collection_id }}?', expiresInMinutes: 30 }),
        n('item', 'integration_action', 500, 100, { label: 'Create Webflow CMS item', integration: 'webflow', operation: 'create_collection_item', credentialId: '', input: { collection_id: '{{ webhook.trigger.collection_id }}', fields: '{{ webhook.trigger.fields }}' } }),
        sheetAppend('log', 750, 100, 'Log publish', 'Webflow items!A:B', ['{{ webhook.trigger.collection_id }}', '{{ item.item._id || "published" }}']),
      ],
      edges: [
        e('e1', 'webhook', 'approval'),
        e('e2', 'approval', 'item'),
        e('e3', 'item', 'log'),
      ],
      variables: [],
    },
  },
]

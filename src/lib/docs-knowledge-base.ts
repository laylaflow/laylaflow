/**
 * AI Docs Chatbot knowledge base — LaylaFlow's built-in documentation
 * embedded as a static knowledge base for the AI docs chatbot.
 *
 * Strictly additive: a new file. No existing code is modified.
 *
 * The knowledge base is a static array of documents (title + content)
 * that describe LaylaFlow's features, API, and troubleshooting. The
 * AI docs chatbot endpoint uses this as the system prompt context.
 *
 * No vector database needed — the knowledge base is small enough
 * (~20 documents) that we can include it all in the prompt. This is
 * simpler and more reliable than RAG for a fixed documentation set.
 */

export interface DocEntry {
  id: string
  title: string
  category: 'getting-started' | 'canvas' | 'nodes' | 'api' | 'troubleshooting' | 'billing' | 'security'
  content: string
}

export const FLOWPILOT_DOCS: DocEntry[] = [
  {
    id: 'getting-started',
    title: 'Getting Started with LaylaFlow',
    category: 'getting-started',
    content: `LaylaFlow is a multi-tenant, AI-native workflow automation platform. To get started:
1. Create a project, then create a workflow inside it.
2. Drag nodes from the left palette onto the canvas, or use the Simple Workflow Wizard (click "Simple" in the toolbar).
3. Connect nodes by dragging from one node's output handle to another's input handle.
4. Click "Run" to test your workflow.
5. Toggle "Active" to enable webhook and schedule triggers.

Alternatively, use the AI Chat Mode (from the dashboard) to describe your automation in plain English — the AI builds it for you.

Or browse 40+ premium templates by clicking "Templates" in the toolbar.`,
  },
  {
    id: 'command-palette',
    title: '⌘K Command Palette',
    category: 'canvas',
    content: `Press Ctrl/Cmd+K anywhere on the canvas to open the command palette. It lets you:
- Fuzzy-search any node type and add it instantly
- Jump to any node on the canvas
- Run editor actions (undo, redo, auto-layout, fit view)
- Toggle panels (node palette, execution logs)

This is unique to LaylaFlow — n8n, Make, and Zapier have no equivalent.`,
  },
  {
    id: 'inline-editor',
    title: 'Inline Node Editor',
    category: 'canvas',
    content: `Double-click any node on the canvas to open its configuration inline — no sidebar context-switching. The inline editor shows the same fields as the right-side property panel, positioned next to the node.

Press Escape or click outside to close. This is unique to LaylaFlow — n8n and Zapier require switching to a sidebar to configure nodes.`,
  },
  {
    id: 'typed-ports',
    title: 'Typed Ports and Type Mismatch Detection',
    category: 'canvas',
    content: `LaylaFlow checks types on every edge. When you connect incompatible nodes (e.g., a webhook that emits an event to an iterator that expects an array), a red "Mismatch" chip appears on the edge.

Click the chip to open the Auto-Fix modal:
- Auto-Fix (Recommended): inserts a transform node to bridge the type gap
- Ask AI: uses AI to suggest a context-aware bridge node
- Manual Fix: opens the field mapper

Type checking is unique to LaylaFlow — n8n, Make, and Zapier have no type validation on the canvas.`,
  },
  {
    id: 'cost-overlay',
    title: 'AI Cost Overlay',
    category: 'canvas',
    content: `Every AI node on the canvas shows a small cost badge with the worst-case USD per run. The bottom-left of the canvas shows the total workflow cost.

Cost is computed from LaylaFlow's integer-micro-USD pricing catalog (the same catalog the billing system uses). Unknown models show "unpriced" — we never invent a number.

This is unique to LaylaFlow — no competitor shows per-run AI cost on the editor surface.`,
  },
  {
    id: 'execution-status',
    title: 'On-Canvas Execution Status',
    category: 'canvas',
    content: `After running a workflow, click an execution in the log panel. Each node on the canvas shows a status badge:
- ✓ green = success
- ✗ red = error
- ● amber = running (pulsing)
- ⊘ slate = skipped
- ⏱ orange = timeout

This is unique to LaylaFlow — n8n, Make, and Zapier show status in a side panel, not on the canvas.`,
  },
  {
    id: 'failure-simulator',
    title: 'Failure Simulator (Blast Radius)',
    category: 'canvas',
    content: `Select a node, then click "Simulate failure" in the blast radius toolbar (top-left, second row). The canvas highlights every downstream node that would be affected if that node fails. Human approval gates stop the blast radius — the highlight doesn't propagate past them.

Use this to understand your workflow's resilience before running it. No competitor has this feature.`,
  },
  {
    id: 'data-pinning',
    title: 'Data Pinning',
    category: 'canvas',
    content: `Pinning keeps a step's output so you can build and test later steps without running the earlier step again. Select a step, open its test panel, run "Test step" and click "Pin this output", or click "Pin output from the viewed run" to keep what that step produced in a real run. A pinned step shows a pinned badge.

Other steps you test then use the pinned output as their input. Pinning only affects testing: a real workflow run always runs every step for real. Click "Unpin" to remove it. The pinned output is stored on the step and travels with the workflow when it is exported.`,
  },
  {
    id: 'workflow-doctor',
    title: 'Workflow Doctor',
    category: 'canvas',
    content: `Click the "Doctor" button (bottom-right of canvas) to scan your workflow for problems. The doctor checks:
- Structural errors (cycles, missing triggers, broken connections)
- Type mismatches on edges
- High per-run AI cost
- Side-effect nodes missing human approval gates

Each finding has a severity (critical/warning/info/ok) and a "Fix" button where applicable. Click "Ask AI for deeper review" for AI-augmented analysis.

No competitor has a workflow scanner like this.`,
  },
  {
    id: 'sketch-to-workflow',
    title: 'Sketch-to-Workflow AI Authoring',
    category: 'canvas',
    content: `Click the "Sketch" button (top-right) to open a panel where you describe your workflow in plain English. LaylaFlow's AI generates a complete workflow draft that you can review and apply to the canvas.

Example: "When a Stripe payment over $1000 succeeds, post in #oncall and create a Jira ticket"

The AI draft is NOT executed automatically — you review it first. Side-effect actions are gated by human approval nodes.`,
  },
  {
    id: 'co-editing',
    title: 'Figma-Style Co-Editing',
    category: 'canvas',
    content: `When multiple users open the same workflow, they see each other's cursors in real time. A presence chip at the top-right shows who's online.

In the Virtual Office, click "Join live" on a teammate's desk to open their workflow canvas with co-editing active. Your cursor syncs with theirs.

Co-editing uses Supabase Realtime channels. No competitor has canvas-level co-editing.`,
  },
  {
    id: 'per-node-comments',
    title: 'Per-Node Comments',
    category: 'canvas',
    content: `Click on a node to see its comments panel (bottom-right). Add comments, resolve them, or delete them. A 💬 badge appears on nodes with open comments.

Comments are scoped to the workflow and support threading (replies). Resolved comments are hidden from the badge count.

No competitor (n8n, Make, Zapier, Workato) supports per-node comments on the canvas.`,
  },
  {
    id: 'n8n-import',
    title: 'Import from n8n',
    category: 'getting-started',
    content: `Click the "Import" button (bottom of canvas) to open the import modal. Paste your n8n workflow JSON (export from n8n → ⋮ → Download). LaylaFlow converts:
- 20+ n8n node types to LaylaFlow node types
- Positions from [x,y] arrays to {x,y} objects
- Name-based connections to id-based edges
- Parameters to LaylaFlow data fields
- IF node branches to true/false handles

Unknown node types are mapped to HTTP Request with a warning. A manual trigger is auto-inserted if none found. Click "Apply to canvas" or "Save as new workflow".`,
  },
  {
    id: 'templates',
    title: 'Workflow Templates',
    category: 'getting-started',
    content: `Click "Templates" (top-center) to browse 40 templates across 8 categories: Sales, DevOps, Security, Finance, Marketing, Support, E-commerce, HR, AI, Logic, Productivity.

20 templates are marked "Premium" — they use AI agents, human approval gates, and multi-step patterns.

Click a template card to insert it onto the canvas. Edit the placeholder fields (URLs, channels, credentials) before running.`,
  },
  {
    id: 'billing',
    title: 'Billing and Plans',
    category: 'billing',
    content: `LaylaFlow offers three plans:
- Free: 100 executions/month, 50K AI tokens, 3 active workflows, 5 members
- Pro ($20/mo): 10,000 executions, 2M AI tokens, 50 workflows, 25 members, all features
- Enterprise ($200/mo): unlimited everything, priority support, SSO

Billing is per-execution (not per-task like Zapier). The cost widget on the canvas shows the worst-case $/run before you save.

Payment via Paystack (NGN, USD, mobile money, bank transfer).`,
  },
  {
    id: 'sso',
    title: 'SSO and Authentication',
    category: 'security',
    content: `LaylaFlow supports:
- Email/password login
- Magic link (passwordless) — enter your email, click the link
- OAuth: Google, GitHub, Microsoft, GitLab, Bitbucket

OAuth providers must be configured in the Supabase dashboard (Authentication → Providers).

Enterprise SSO (SAML/OIDC) is available via Supabase's built-in SAML support.`,
  },
  {
    id: 'api-reference',
    title: 'API Reference',
    category: 'api',
    content: `LaylaFlow's REST API is at /api/v1. The OpenAPI spec is served at /api/v1/docs.

Key endpoints:
- GET/POST /api/v1/workflows — list/create workflows
- POST /api/v1/workflows/[id]/execute — run a workflow
- GET /api/v1/executions — list executions
- POST /api/v1/workflows/[id]/tests — run with assertions
- GET/api/v1/billing/usage — current plan + usage
- GET/POST /api/v1/feature-flags — the per-org execution kill switch (execution_enabled); owners and admins can switch running workflows off
- GET /api/v1/metrics — Prometheus scrape endpoint
- POST /api/v1/workflows/import — import from n8n JSON

Authentication: Bearer token (API Tokens page) or session cookie.

Rate limits: 20 executions/min per user, 5 AI requests/min, configurable via env vars.`,
  },
  {
    id: 'troubleshooting-failures',
    title: 'Troubleshooting: Workflow Failures',
    category: 'troubleshooting',
    content: `If your workflow fails:
1. Check the on-canvas status badges (✓/✗/●) to see which node failed
2. Click the failed execution in the log panel to highlight status on the canvas
3. Hover the edge before the failed node to see the data shape (schema preview)
4. Run the Workflow Doctor to scan for structural issues
5. Use the Failure Simulator to test what happens if a node fails

LaylaFlow automatically sends a Slack alert when a workflow fails (if Slack credentials are configured). The alert includes the workflow name, error message, and execution ID.

Check the circuit breaker badge (⚡) on nodes — if a connector has tripped the breaker, all requests are failing fast. Wait for the breaker to reset (30s default) or fix the upstream issue.`,
  },
  {
    id: 'troubleshooting-webhooks',
    title: 'Troubleshooting: Webhook Triggers',
    category: 'troubleshooting',
    content: `If your webhook trigger isn't firing:
1. Verify the webhook path in the trigger node's configuration
2. Ensure the workflow is "Active" (toggle in the top bar)
3. Check that the webhook URL is publicly accessible (not behind a firewall)
4. Use the Webhook Health Monitor — it alerts you if a webhook hasn't fired in 24 hours
5. Check the webhook's trigger_count and last_triggered_at in the webhooks table

Common issues:
- Workflow is inactive (webhooks only fire on active workflows)
- Webhook path has a typo or doesn't match the external service's URL
- The external service changed its API and stopped sending webhooks
- Network/firewall blocking the webhook URL`,
  },
  {
    id: 'troubleshooting-types',
    title: 'Troubleshooting: Type Mismatches',
    category: 'troubleshooting',
    content: `If you see a red "Mismatch" chip on an edge:
1. Hover the edge to see the data shape (schema preview)
2. Click the chip to open the Auto-Fix modal
3. Choose Auto-Fix (deterministic) or Ask AI (context-aware)
4. The fix inserts a transform node (set_variable, mapper, or iterator) between the incompatible nodes

Common mismatches:
- webhook event → iterator (event is an object, iterator needs an array) → insert an iterator
- AI response → Slack message (ai_response is an object, Slack needs a string) → insert a mapper to extract .text
- HTTP response → set_variable (object → any) → usually compatible, no fix needed

Type checking is LaylaFlow-exclusive — n8n and Make don't detect mismatches until runtime.`,
  },
]

/** Get the full knowledge base as a single text block for the system prompt. */
export function getDocsAsContext(): string {
  return FLOWPILOT_DOCS.map(d => `## ${d.title}\n${d.content}`).join('\n\n---\n\n')
}

/** Search the docs by keyword. Returns matching entries. Pure function. */
export function searchDocs(query: string, limit = 5): DocEntry[] {
  const q = query.toLowerCase()
  return FLOWPILOT_DOCS
    .map(d => {
      const text = `${d.title} ${d.content}`.toLowerCase()
      let score = 0
      for (const word of q.split(/\s+/)) {
        if (text.includes(word)) score += 1
      }
      return { entry: d, score }
    })
    .filter(r => r.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map(r => r.entry)
}

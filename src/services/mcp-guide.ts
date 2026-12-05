/**
 * What an AI assistant is told about LaylaFlow when it connects: the server instructions, a short
 * building guide it can read as resources, ready-made prompts, and the safety hints each tool carries.
 * Plain data and small functions, so it can be tested without a database.
 */

export const MCP_SERVER_INSTRUCTIONS = [
  'LaylaFlow runs automations (workflows) for one organization. You can design, test and debug them; people decide when they go live.',
  'Start with describe_building_blocks (what steps exist) and list_credentials (which accounts are connected), or list_templates / get_template to start from a proven shape.',
  'Build loop: create_workflow or update_workflow -> validate_workflow -> test_node for one step or test_workflow for the whole draft -> get_execution with includeSteps to see what each step received and returned -> fix and repeat.',
  'Rules that always hold: you can only edit workflows that are switched off; a test run refuses steps that write to other apps; secrets show as "[REDACTED]" and must never be saved back; publishing and live runs may wait for a person to approve.',
  'Read the resource laylaflow://guide/building for the definition format, and laylaflow://guide/safety for what needs a person.',
].join('\n')

export interface McpResource { uri: string; name: string; title: string; description: string; mimeType: 'text/markdown'; text: string }

const BUILDING = `# Building workflows in LaylaFlow

A workflow definition is JSON: { "nodes": [...], "edges": [...], "variables": [] }.
- Each node: { id, type, position: {x, y}, data: {...settings} }. Exactly one trigger node starts it (manual_trigger, webhook_trigger, schedule_trigger...).
- Each edge: { id, source, target } and optionally a branch handle for conditions.
- Use describe_building_blocks for the exact node types and their settings. Do not invent types or fields.
- Reference earlier results with {{nodeId.field}}; organization variables are {{vars.NAME}}; the trigger payload is on the trigger node.

## How things start
- webhook_trigger: path + optional form (fields become a public page at /f/<path>). Read the live address with get_workflow_triggers.
- schedule_trigger: cron + timezone. It syncs when the workflow is validated.
- A person switches a workflow on; until then nothing fires.

## Data and files
- Data Store steps read and write small key-value tables (list_data_stores, create_data_store).
- Files move between steps as file references, never raw bytes (list_files shows what exists).
- Variables hold non-secret settings (list_variables, set_variable).

## Keeping workflows in GitHub
- get_git_sync_status shows the linked repository. export_to_git commits workflows (no secrets) for review; preview_git_import then import_from_git bring changes back in.
- Imports create switched-off workflows and never replace one that is switched on.

## Debugging
- get_execution with includeSteps shows each step's input, output and error. failedStep points to the first failure.
- get_token_usage shows what this connection has been calling.
- list_executions finds recent runs. diff_workflow_versions and rollback_workflow undo a bad change.

## Writing code and apps
- The javascript step runs real JavaScript in an isolated sandbox: no network, no files, about 3 seconds, JSON in and out. Use it for logic and reshaping data; use other steps to call apps. Test it with test_node and realistic input before wiring it in.
- Anything bigger than a step (a service, a UI you host yourself) belongs outside LaylaFlow: call it from a workflow with an HTTP step, and let a webhook trigger call the workflow back.
- A "web app" on LaylaFlow is a workflow with a form trigger (public page) plus data stores for state and steps that act on submissions.
`

const SAFETY = `# What needs a person

- Switching a workflow on or off, and approving publish or live runs, is a person's decision.
- Python steps, HTTP Request steps and file downloads cannot be tested through an assistant connection (test_node and test_workflow refuse them, naming the step), because they can send data to an address typed into the step; a person tests those in LaylaFlow. test_workflow only works on a workflow that is switched off.
- Test runs and test_node never send, post or write to other apps. If a draft has such a step, the test is refused and the step is named.
- Connecting accounts and entering secrets happens in LaylaFlow. Variables with secret-looking names are refused.
- Everything you do is logged against the token's owner. Owner or admin rights are needed for changes to workflows, variables and data stores.
- Large results are shortened; ask for less (a smaller limit, one step) when you see a "_truncated" note.
`

export const MCP_RESOURCES: readonly McpResource[] = [
  { uri: 'laylaflow://guide/building', name: 'building-guide', title: 'Building workflows', description: 'Definition format, triggers, data, files, debugging and apps.', mimeType: 'text/markdown', text: BUILDING },
  { uri: 'laylaflow://guide/safety', name: 'safety-guide', title: 'What needs a person', description: 'What assistants may and may not do, and why.', mimeType: 'text/markdown', text: SAFETY },
]

export interface McpPromptArgument { name: string; description: string; required: boolean }
export interface McpPrompt { name: string; title: string; description: string; arguments: McpPromptArgument[]; render(args: Record<string, string>): string }

export const MCP_PROMPTS: readonly McpPrompt[] = [
  {
    name: 'build_automation', title: 'Build an automation', description: 'Design, test and refine a new workflow from a goal.',
    arguments: [{ name: 'goal', description: 'What the automation should do, in plain words.', required: true }],
    render: a => `Build a LaylaFlow workflow for this goal: ${a.goal}\n\nFirst read laylaflow://guide/building, then search list_templates for a close match (get_template shows its steps), and call describe_building_blocks and list_credentials. Draft with create_workflow, run validate_workflow, and try it with test_workflow or test_node using realistic sample input. Fix every problem the tests show. Do not try to switch it on: tell me what a person must connect or approve, and summarize what you built.`,
  },
  {
    name: 'start_from_template', title: 'Start from a template', description: 'Adapt a starter template to what the person needs and prove it works.',
    arguments: [{ name: 'need', description: 'What the person wants, in plain words.', required: true }, { name: 'templateId', description: 'A template id from list_templates, if known.', required: false }],
    render: a => `Adapt a LaylaFlow starter template for this need: ${a.need}\n\n${a.templateId ? `Start with get_template for ${a.templateId}.` : 'Use list_templates with a search word to find the closest one, then get_template.'} Create the workflow with create_workflow, change only what the need requires, run validate_workflow, and prove it with test_workflow using the template's sample input adjusted to the need. List the accounts a person must connect and the steps they should review before switching it on.`,
  },
  {
    name: 'debug_failed_run', title: 'Debug a failed run', description: 'Find why an execution failed and propose a fix.',
    arguments: [{ name: 'executionId', description: 'The failed execution.', required: true }],
    render: a => `Find out why execution ${a.executionId} failed. Call get_execution with includeSteps, look at failedStep and the input that reached it, then get_workflow for that workflow. Explain the cause in plain words. If the workflow is switched off, fix it with update_workflow and prove the fix with test_workflow; if it is live, describe the change a person should make.`,
  },
  {
    name: 'review_workflow', title: 'Review a workflow', description: 'Check a workflow for mistakes, risk and missing error handling.',
    arguments: [{ name: 'workflowId', description: 'The workflow to review.', required: true }],
    render: a => `Review workflow ${a.workflowId}. Call get_workflow, get_workflow_triggers and validate_workflow. Report: what it does, steps that write to other apps, missing error handling or retries, hard-coded values that should be variables, and anything fragile. Do not change it unless I ask.`,
  },
]

export function getPrompt(name: string, args: Record<string, unknown>): { description: string; messages: Array<{ role: 'user'; content: { type: 'text'; text: string } }> } | { error: string } {
  const prompt = MCP_PROMPTS.find(p => p.name === name)
  if (!prompt) return { error: `Unknown prompt: ${name.slice(0, 64)}` }
  const clean: Record<string, string> = {}
  for (const arg of prompt.arguments) {
    const raw = args[arg.name]
    if (typeof raw !== 'string' || !raw.trim()) {
      if (arg.required) return { error: `Missing argument: ${arg.name}` }
      continue
    }
    clean[arg.name] = raw.trim().slice(0, 2000)
  }
  return { description: prompt.description, messages: [{ role: 'user', content: { type: 'text', text: prompt.render(clean) } }] }
}

export interface McpToolAnnotations { readOnlyHint: boolean; destructiveHint: boolean; idempotentHint: boolean; openWorldHint: boolean }

const DESTRUCTIVE = new Set(['export_to_git', 'import_from_git', 'update_workflow', 'rollback_workflow', 'cancel_execution', 'publish_workflow', 'set_variable'])
const OPEN_WORLD = new Set(['run_workflow', 'publish_workflow', 'export_to_git', 'import_from_git', 'preview_git_import'])
const WRITE_SCOPES = ['workflows:write', 'mcp:execute']

/** Hints that let a client decide when to ask a person first. Read-only is derived from the scopes a tool needs. */
export function annotationsFor(tool: { name: string; requiredScopes: readonly string[] }): McpToolAnnotations {
  const readOnly = !tool.requiredScopes.some(s => WRITE_SCOPES.includes(s)) && !['test_node', 'test_workflow'].includes(tool.name)
  return { readOnlyHint: readOnly, destructiveHint: !readOnly && DESTRUCTIVE.has(tool.name), idempotentHint: readOnly, openWorldHint: OPEN_WORLD.has(tool.name) }
}

/**
 * Shorten an oversized result instead of failing it: the longest lists are halved until it fits,
 * with a note saying so. Returns null when even that cannot make it fit.
 */
export function fitToolResult(data: unknown, maxBytes: number): { text: string; truncated: boolean } | null {
  const size = (v: unknown) => Buffer.byteLength(JSON.stringify(v ?? null), 'utf8')
  const originalBytes = size(data)
  if (originalBytes <= maxBytes) return { text: JSON.stringify(data ?? null), truncated: false }
  if (!data || typeof data !== 'object' || Array.isArray(data)) return null
  const work = structuredClone(data) as Record<string, unknown>
  const trimmed: Record<string, { from: number; to: number }> = {}
  const note = () => ({ note: 'Result shortened to fit. Ask for less (a smaller limit, a prefix or one step) to see the rest.', originalBytes, lists: trimmed })
  for (let pass = 0; pass < 40; pass++) {
    work._truncated = note()
    if (size(work) <= maxBytes) return { text: JSON.stringify(work), truncated: true }
    let target: string | null = null
    let largest = 0
    for (const [key, value] of Object.entries(work)) {
      if (Array.isArray(value) && value.length > 1) { const s = size(value); if (s > largest) { largest = s; target = key } }
    }
    if (!target) return null
    const list = work[target] as unknown[]
    const next = Math.max(1, Math.floor(list.length / 2))
    trimmed[target] = { from: trimmed[target]?.from ?? list.length, to: next }
    work[target] = list.slice(0, next)
  }
  return null
}

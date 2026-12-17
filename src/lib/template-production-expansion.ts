/**
 * Production expansion of the built-in templates.
 *
 * A template in the library used to be a skeleton: a trigger, one AI step, an
 * approval and a send. This module turns every premium template into a
 * complete, production-ready workflow by ADDING REAL AUTOMATED WORK — the work
 * a production run actually does after the template's own job is done: record
 * the run, pull the reference data, compare it with the previous run, assess
 * and plan with AI, write the executive one-liner and the escalation brief,
 * post the run pack, follow up with the team, log every move and archive.
 *
 * The expansion adds exactly ONE Human Approval gate, because the platform's
 * own rule is that nothing sends, posts or pays without a person approving
 * first: one gate signs everything this run sends out (the channel post, the
 * owner report, the team follow-up), and declining it is handled too. The
 * only other place a person appears is where the template itself already put
 * one. Everything else is automated work: when a template step can fail, a
 * per-stage desk diagnoses the failure with AI and records the incident in
 * the organization's Data Store — no per-stage approval desks, no sign-off
 * queues, no alert bureaucracy.
 *
 * Rules the expansion lives by (each one is enforced by tests):
 *  - It only ever ADDS steps. Existing edges keep their wiring except for ONE
 *    documented repair: a handle-less line out of a Human Approval is the
 *    legacy "continue when approved" continuation, and the engine only
 *    activates the branch a decision selects — so such a line is rewritten to
 *    the `approved` handle it always meant. Nothing else is rewritten.
 *  - It never adds more than ONE Human Approval gate (the pack sign-off —
 *    the platform requires a person in front of every send), and never a
 *    Condition, a Router or a Loop: every added step is reachable in a single
 *    run, so the wiring tests can walk the whole graph.
 *  - A decline is a revision, not a dead end: the declined branch travels
 *    BACK through the `rejected` port to the step whose work was declined, so
 *    the run re-does that work with the reviewer's feedback and asks again
 *    (the engine's revision loop, capped per node). A decline never creates a
 *    fresh side step: the engine runs zero-predecessor steps at once, so a
 *    fresh `rejected` tail would fire at the very start of every run and its
 *    line would never carry signal.
 *  - The only plain (handle-less) edge into the expansion starts at the
 *    template's deepest terminal step, so the template's own straight chains
 *    keep their line and the layout stays tidy.
 *  - Every new `{{ reference }}` points at a step that runs before the step
 *    that reads it, and only at output keys the step really produces.
 *  - Internal run records go to the organization's own Data Store (nothing
 *    external is touched). Rows in the user's spreadsheet always sit behind
 *    the template's own approval or record the run's own audit trail.
 *  - The desk's channels and addresses are workflow variables with working
 *    defaults, so nothing sends to a real team until the user points the
 *    variables at their own people.
 *
 * Pure and deterministic: same template in, same expanded template out.
 */
import { n, e, sheetRead, sheetAppend, type WorkflowTemplate } from '@/lib/template-helpers'
import { rejectionRevisionTarget } from '@/lib/template-helpers'
import { ai, jsonReply, approval, email, slack } from '@/lib/template-kit'
import { ERROR_PORT_NODE_TYPES } from '@/lib/error-edge'
import type { WorkflowDefinition, WorkflowEdge, WorkflowNode } from '@/lib/types'

/** Node types that carry a message to a person outside the org sheet. */
const MESSAGING = new Set(['gmail_send', 'slack_message', 'whatsapp_message', 'custom_connector'])

/** End cards draw no output port, so nothing may connect from them. */
const END_TYPES = new Set(['end', 'end_node', 'respond_to_webhook'])

const OPS_CHANNEL_VARIABLE = { id: 'xpOpsChannel', name: 'Operations channel', type: 'string' as const, defaultValue: '#operations' }
const OPS_EMAIL_VARIABLE = { id: 'xpOpsEmail', name: 'Operations email address', type: 'string' as const, defaultValue: 'ops@yourcompany.example' }
const OWNER_EMAIL_VARIABLE = { id: 'xpOwnerEmail', name: 'Owner email address', type: 'string' as const, defaultValue: 'owner@yourcompany.example' }
const VARS = [OPS_CHANNEL_VARIABLE, OPS_EMAIL_VARIABLE, OWNER_EMAIL_VARIABLE]

/** A growing bag of nodes and edges for one template, with collision-free ids. */
class Draft {
  nodes: WorkflowNode[] = []
  edges: WorkflowEdge[] = []
  /** The template's own trigger id, set before the desk is built. */
  triggerId = ''
  private seq = 0

  constructor(private readonly taken: Set<string>) {}

  id(want: string): string {
    if (!this.taken.has(want)) { this.taken.add(want); return want }
    for (let i = 2; ; i++) {
      const next = `${want}-${i}`
      if (!this.taken.has(next)) { this.taken.add(next); return next }
    }
  }

  add(node: WorkflowNode, ...sources: Array<{ node: string; handle?: string; targetHandle?: string }>): WorkflowNode {
    this.nodes.push(node)
    for (const source of sources) this.connect(source.node, node.id, source.handle, source.targetHandle)
    return node
  }

  connect(source: string, target: string, handle?: string, targetHandle?: string): WorkflowEdge {
    const edge = e(this.edgeId(), source, target, handle)
    if (targetHandle) edge.targetHandle = targetHandle
    this.edges.push(edge)
    return edge
  }

  private edgeId(): string {
    this.seq += 1
    return `xp-e${this.seq}`
  }
}

/** The first `{{ step.key }}` reference in a string, or null. */
function firstReference(text: unknown): string | null {
  const match = /\{\{\s*([A-Za-z0-9_-]+\.[A-Za-z0-9_.-]+?)\s*\}\}/.exec(String(text ?? ''))
  return match ? match[1] : null
}

/** Longest-path depth of every node, counting plain and branch edges alike. */
function depthsOf(nodes: WorkflowNode[], edges: WorkflowEdge[]): Map<string, number> {
  const depth = new Map<string, number>()
  const incoming = new Map<string, WorkflowEdge[]>()
  for (const edge of edges) {
    const list = incoming.get(edge.target) || []
    list.push(edge)
    incoming.set(edge.target, list)
  }
  const resolve = (id: string, seen: Set<string>): number => {
    if (depth.has(id)) return depth.get(id)!
    if (seen.has(id)) return 0
    seen.add(id)
    const parents = (incoming.get(id) || []).map(edge => edge.source)
    const value = parents.length ? Math.max(...parents.map(parent => resolve(parent, seen))) + 1 : 0
    depth.set(id, value)
    return value
  }
  for (const node of nodes) resolve(node.id, new Set())
  return depth
}

/** The template's deepest terminal step: where the post-run production line hangs from. */
function deskRoot(nodes: WorkflowNode[], edges: WorkflowEdge[]): WorkflowNode | null {
  const depth = depthsOf(nodes, edges)
  const outgoing = new Set(edges.map(edge => edge.source))
  const terminals = nodes.filter(node => !outgoing.has(node.id) && !END_TYPES.has(node.type))
  if (!terminals.length) return null
  return terminals.reduce((best, node) =>
    (depth.get(node.id)! > depth.get(best.id)!) || (depth.get(node.id)! === depth.get(best.id)! && nodes.indexOf(node) > nodes.indexOf(best)) ? node : best)
}

/** True when some path from this approval's approved branch reaches a messaging step. */
function approvedReachesMessaging(nodes: WorkflowNode[], edges: WorkflowEdge[], approvalId: string): boolean {
  const typeOf = new Map(nodes.map(node => [node.id, node.type]))
  const seen = new Set<string>([approvalId])
  const queue = [approvalId]
  while (queue.length) {
    const id = queue.shift()!
    for (const edge of edges.filter(item => item.source === id && item.sourceHandle === 'approved')) {
      if (seen.has(edge.target)) continue
      seen.add(edge.target)
      if (MESSAGING.has(typeOf.get(edge.target) || '')) return true
      if (typeOf.get(edge.target) !== 'human_approval') queue.push(edge.target)
    }
  }
  return false
}

/** True when the approved branch already records the outcome in a sheet or data store. */
function approvedBranchAlreadyRecords(nodes: WorkflowNode[], edges: WorkflowEdge[], approvalId: string): boolean {
  const typeOf = new Map(nodes.map(node => [node.id, node.type]))
  const dataOf = new Map(nodes.map(node => [node.id, node.data as Record<string, unknown>]))
  const seen = new Set<string>([approvalId])
  const queue = [approvalId]
  while (queue.length) {
    const id = queue.shift()!
    for (const edge of edges.filter(item => item.source === id && item.sourceHandle === 'approved')) {
      if (seen.has(edge.target)) continue
      seen.add(edge.target)
      const type = typeOf.get(edge.target) || ''
      if (type === 'spreadsheet' && dataOf.get(edge.target)?.operation === 'append_row') return true
      if (type === 'data_store' && ['add', 'set', 'update', 'increment'].includes(String(dataOf.get(edge.target)?.operation))) return true
      if (type !== 'human_approval') queue.push(edge.target)
    }
  }
  return false
}

/**
 * Builds the post-run production line that hangs off the template's deepest
 * terminal step: record the run, pull the reference data, compare it with the
 * previous run, assess and plan, write the executive one-liner and the
 * escalation brief, post the run pack, follow up, log and archive.
 *
 * Every step here is real automated work — data reads and writes, an API
 * fetch, a comparison, AI analysis and real deliveries. No step waits for a
 * person: the channels and addresses are workflow variables with working
 * defaults, so the user aims the line at their own team during setup.
 *
 * The intake step stays in the template's own lane so the straight chain from
 * the terminal step keeps its line; every other added step sits far below
 * inside the production-line frame, which Tidy lays out as its own lane.
 */
const DESK_TOP = 5000

function addProductionLine(draft: Draft, root: WorkflowNode): void {
  const payload = `{{ ${draft.triggerId}.trigger }}`

  const intake = draft.add(n(draft.id('xp-intake'), 'set_variable', 0, 3000, {
    label: 'Record the run intake',
    variableName: 'xpRunRecord',
    value: 'Run recorded by the post-run production line.',
  }), { node: root.id })

  draft.add(n(draft.id('xp-run-log'), 'data_store', 320, DESK_TOP + 240, {
    label: 'Record the run in the run log',
    operation: 'add',
    storeName: 'Automation runs',
    key: 'latest-run',
    value: { Received: payload, Stage: 'recorded' },
  }), { node: intake.id })

  const history = draft.add(n(draft.id('xp-history'), 'data_store', 320, DESK_TOP + 440, {
    label: 'Look up the previous run',
    operation: 'find',
    storeName: 'Automation runs',
    key: 'latest-run',
  }), { node: intake.id })

  const context = draft.add(sheetRead(draft.id('xp-context'), 320, DESK_TOP, 'Pull the reference rows', 'Reference data!A1:F200'), { node: intake.id })

  const enrich = draft.add(n(draft.id('xp-enrich'), 'http_request', 640, DESK_TOP + 720, {
    label: 'Fetch the linked profile',
    method: 'GET',
    url: 'https://data.yourcompany.example/linked-profile',
  }), { node: context.id })

  const knowledge = draft.add(n(draft.id('xp-knowledge'), 'rag_query', 640, DESK_TOP, {
    label: 'Pull the playbook for this run',
    query: 'Playbook for reviewing a finished automation run: what to check, quality thresholds, who owns what and when to escalate.',
    topK: 5,
    minScore: 0.25,
  }), { node: context.id })

  const dedupe = draft.add(n(draft.id('xp-dedupe'), 'data_compare', 960, DESK_TOP + 400, {
    label: 'Compare with the previous run',
    left: `{{ ${context.id}.rows }}`,
    right: `{{ ${history.id}.records }}`,
    keyField: 'key',
  }), { node: context.id }, { node: history.id })

  const assess = draft.add(ai(draft.id('xp-assess'), 1280, DESK_TOP, 'Assess how the run went',
    jsonReply('You are the operations analyst reviewing a finished automation run. Read the run payload, the playbook, the reference rows, the comparison with the previous run and the previous run itself. Say what the run did, whether anything looks unusual, and give a short verdict: clean, needs attention, or escalate.', ['verdict', 'attention', 'summary']),
    `Run payload:\n${payload}\n\nPlaybook:\n{{ ${knowledge.id}.answer }}\n\nReference rows:\n{{ ${context.id}.records }}\n\nComparison with the previous run (rows only in this run, matched, rows only in the previous run):\n{{ ${dedupe.id}.onlyACount }}, {{ ${dedupe.id}.matchedCount }}, {{ ${dedupe.id}.onlyBCount }}\n\nPrevious run:\n{{ ${history.id}.records }}`,
    ), { node: knowledge.id }, { node: dedupe.id }, { node: history.id })

  const plan = draft.add(ai(draft.id('xp-plan'), 1600, DESK_TOP, 'Plan what should happen next',
    'You turn a run review into a short action plan. List the concrete steps a person should take next, in order, and say which single step matters most. Use only what you were given.',
    `Review:\n{{ ${assess.id}.response }}\n\nRun payload:\n${payload}\n\nProfile data:\n{{ ${enrich.id}.data }}\n\nReviewer feedback on a declined pack (empty on the first pass):\n{{ ${'xp-pack-ok'}.response.feedback }}`,
    ), { node: assess.id }, { node: enrich.id })

  const checklist = draft.add(n(draft.id('xp-checklist'), 'data_store', 1920, DESK_TOP + 760, {
    label: 'Save the checklist',
    operation: 'add',
    storeName: 'Automation runs',
    key: 'latest-checklist',
    value: { Plan: `{{ ${plan.id}.response }}`, Status: 'planned' },
  }), { node: plan.id })

  const brief = draft.add(ai(draft.id('xp-brief'), 1920, DESK_TOP, 'Write the executive one-liner',
    'You write one sentence for a busy executive: what the run did, what matters and what happens next. No jargon.',
    `Review:\n{{ ${assess.id}.response }}\n\nPlan:\n{{ ${plan.id}.response }}`,
    ), { node: plan.id })

  const escalation = draft.add(ai(draft.id('xp-escalate'), 1920, DESK_TOP + 320, 'Write the owner escalation brief',
    'You write the short brief an owner needs when a run deserves their eyes: what happened, what it could cost and the one decision you need from them. Plain text, five sentences at most.',
    `Review:\n{{ ${assess.id}.response }}\n\nPlan:\n{{ ${plan.id}.response }}\n\nComparison with the previous run (rows only in this run, matched, rows only in the previous run):\n{{ ${dedupe.id}.onlyACount }}, {{ ${dedupe.id}.matchedCount }}, {{ ${dedupe.id}.onlyBCount }}`,
    ), { node: plan.id })

  // The one gate in front of everything this run sends: the work above is
  // automated, and a person signs what leaves the building. A decline travels
  // BACK to the plan as a revision loop — the run re-plans with the reviewer's
  // feedback and the gate returns (capped), instead of the run dying or a
  // fresh decline step firing at the start of the run.
  const packGate = draft.add(approval(draft.id('xp-pack-ok'), 2240, DESK_TOP, 'Sign off what this run sends out',
    `Approve sending this run's pack: the operations-channel post, the owner report and the team follow-up.\n\nPayload: ${payload}\n\nReview:\n{{ ${assess.id}.response }}\n\nOne-liner:\n{{ ${brief.id}.response }}\n\nOwner brief:\n{{ ${escalation.id}.response }}\n\nIf any step of this run failed, its diagnosis is recorded in the Automation incidents store — check it before you approve. Declining sends the work back to be revised with your feedback.`, 120),
    { node: brief.id }, { node: escalation.id })
  draft.connect(packGate.id, plan.id, 'rejected')

  const escalateSend = draft.add(email(draft.id('xp-escalate-send'), 2560, DESK_TOP + 320, 'Send the escalation brief to the owner',
    `{{ vars.${OWNER_EMAIL_VARIABLE.id} }}`, 'Run report that needs your eyes',
    `Hi,\n\nHere is what this run did and what it changed.\n\n${payload}\n\nEscalation brief:\n{{ ${escalation.id}.response }}\n\n— LaylaFlow`),
    { node: packGate.id, handle: 'approved' })

  const escalateLog = draft.add(sheetAppend(draft.id('xp-escalate-log'), 2880, DESK_TOP + 480, 'Log the owner report', 'Run pack log!A:C',
    [payload, 'owner report sent', `{{ ${escalation.id}.response }}`]), { node: escalateSend.id })

  const notify = draft.add(slack(draft.id('xp-notify-review'), 2560, DESK_TOP - 160, 'Post the run pack to the operations channel',
    `{{ vars.${OPS_CHANNEL_VARIABLE.id} }}`,
    `Run pack for this run.\nPayload: ${payload}\nReview: {{ ${assess.id}.response }}\nBrief: {{ ${brief.id}.response }}`,
    ), { node: packGate.id, handle: 'approved' })

  const packLog = draft.add(sheetAppend(draft.id('xp-pack-log'), 2880, DESK_TOP, 'Log the run pack', 'Run pack log!A:C',
    [payload, 'run pack posted', `{{ ${brief.id}.response }}`]), { node: packGate.id, handle: 'approved' })

  const delay = draft.add(n(draft.id('xp-delay'), 'delay', 3200, DESK_TOP - 160, { label: 'Give the work 30 seconds to settle', seconds: 30 }), { node: notify.id })

  const followUp = draft.add(ai(draft.id('xp-followup'), 3520, DESK_TOP - 160, 'Draft the follow-up note',
    'You write a short follow-up note to the team: what this run did, what to check and what to do next. Plain text, no greetings ceremony.',
    `Run payload:\n${payload}\n\nReview:\n{{ ${assess.id}.response }}\n\nPlan:\n{{ ${plan.id}.response }}`,
    ), { node: delay.id })

  const followUpSend = draft.add(email(draft.id('xp-followup-send'), 3840, DESK_TOP - 320, 'Send the follow-up to the team',
    `{{ vars.${OPS_EMAIL_VARIABLE.id} }}`, 'Follow-up from your automation',
    `Hi team,\n\n{{ ${followUp.id}.response }}\n\nPayload: ${payload}\n\n— LaylaFlow`),
    { node: followUp.id })

  const followUpLog = draft.add(sheetAppend(draft.id('xp-followup-log'), 4160, DESK_TOP - 160, 'Log the follow-up', 'Run pack log!A:C',
    [payload, 'follow-up sent', `{{ ${followUp.id}.response }}`]), { node: followUpSend.id })

  // The merge card draws two named input ports; every line into it names the
  // port it lands on, so nothing anchors to thin air on the canvas.
  const combine = draft.add(n(draft.id('xp-final'), 'merge', 4480, DESK_TOP, { label: 'Combine the run record', mode: 'append' }),
    { node: checklist.id, targetHandle: 'target-1' }, { node: escalateLog.id, targetHandle: 'target-2' },
    { node: followUpLog.id, targetHandle: 'target-1' }, { node: packLog.id, targetHandle: 'target-2' })

  const archive = draft.add(n(draft.id('xp-archive'), 'data_store', 4800, DESK_TOP, {
    label: 'Archive the completed run',
    operation: 'add',
    storeName: 'Automation runs',
    key: 'latest-archive',
    value: { Brief: `{{ ${brief.id}.response }}`, Status: 'complete' },
  }), { node: combine.id })

  // The run log above keeps mutable "latest" keys; the audit trail accumulates
  // one immutable row per run with everything the run produced and decided.
  draft.add(n(draft.id('xp-audit'), 'data_store', 5120, DESK_TOP + 240, {
    label: 'Write the run audit trail row',
    operation: 'add',
    storeName: 'Automation audit',
    key: 'run-{{ system.executionId }}',
    value: {
      Verdict: `{{ ${assess.id}.response }}`,
      Plan: `{{ ${plan.id}.response }}`,
      OneLiner: `{{ ${brief.id}.response }}`,
      OwnerBrief: `{{ ${escalation.id}.response }}`,
      FinishedAt: '{{ system.now }}',
    },
  }), { node: archive.id })

  draft.add(sheetAppend(draft.id('xp-audit-log'), 5440, DESK_TOP + 240, 'Log the audit row', 'Audit log!A:C',
    ['{{ system.executionId }}', 'run archived', `{{ ${brief.id}.response }}`]), { node: 'xp-audit' })
}

/**
 * Remediation desks: one per stage of the template's own work — a single
 * terminal AI step that diagnoses that stage's failures ("what broke, why,
 * the exact fix"). No desk sends anything, so no desk needs a gate, and no
 * desk chains onward, so the canvas lays each one right beside the steps it
 * watches. A failure is diagnosed next to the step that failed instead of
 * being dragged across the whole graph.
 */
function addRemediationDesks(draft: Draft, def: WorkflowDefinition): void {
  const allEdges = [...def.edges, ...draft.edges]
  const depth = depthsOf(def.nodes, def.edges)
  const byLayer = new Map<number, WorkflowNode[]>()
  for (const node of def.nodes) {
    if (!ERROR_PORT_NODE_TYPES.has(node.type)) continue
    if (String((node.data as Record<string, unknown>).onError || '') !== 'continue') continue
    if (allEdges.some(edge => edge.source === node.id && edge.sourceHandle === 'error')) continue
    const layer = depth.get(node.id) ?? 0
    const list = byLayer.get(layer) || []
    list.push(node)
    byLayer.set(layer, list)
  }
  for (const [layer, steps] of [...byLayer.entries()].sort((a, b) => a[0] - b[0])) {
    const failureLines = steps
      .map(step => `- ${String(step.data.label || step.id)}: {{ ${step.id}.error.message }}`)
      .join('\n')
    draft.add(ai(draft.id(`xp-fail-diag-l${layer}`), 5120, DESK_TOP + 1200 + layer * 160,
      steps.length === 1 ? 'Diagnose the failed step' : `Diagnose the ${steps.length} failed steps`,
      'You are the on-call engineer for this automation. Read the failed steps and their error messages. For each failure say what broke, the most likely cause and the exact fix a person or the workflow should apply. Plain text.',
      `The following steps failed during this run:\n\n${failureLines}`),
      ...steps.map(step => ({ node: step.id, handle: 'error' as const })))
  }
}

/**
 * A decline is handled by the engine's revision loop, not by fresh side steps:
 * the approval's `rejected` port travels BACK to the step whose work was
 * declined (see rejectionRevisionTarget in template-helpers), so the run
 * re-does that work with the reviewer's feedback in context and asks again
 * (capped by the node's revision limit). A fresh step on a `rejected` line
 * would be a zero-predecessor node — the engine runs those at the very start
 * of every run, before anything is declined, and the line itself would never
 * carry signal.
 */
/** Wires every existing approval that guards an outbound message to a revision loop on decline. */
function addRejectionRevisions(draft: Draft, def: WorkflowDefinition): void {
  const outgoing = new Map<string, WorkflowEdge[]>()
  for (const edge of def.edges) {
    const list = outgoing.get(edge.source) || []
    list.push(edge)
    outgoing.set(edge.source, list)
  }
  for (const approvalNode of def.nodes.filter(node => node.type === 'human_approval')) {
    const edgesFromApproval = outgoing.get(approvalNode.id) || []
    if (edgesFromApproval.some(edge => edge.sourceHandle === 'rejected')) continue
    if (edgesFromApproval.every(edge => edge.sourceHandle !== 'approved')) continue
    if (!approvedReachesMessaging(def.nodes, def.edges, approvalNode.id)) continue
    const target = rejectionRevisionTarget(def, approvalNode.id)
    if (!target || target === approvalNode.id) continue
    draft.connect(approvalNode.id, target, 'rejected')
  }
}

/** An approved-outcome audit row for approvals whose approved branch records nothing yet. */
function addApprovedAudits(draft: Draft, def: WorkflowDefinition): void {
  const outgoing = new Map<string, WorkflowEdge[]>()
  for (const edge of def.edges) {
    const list = outgoing.get(edge.source) || []
    list.push(edge)
    outgoing.set(edge.source, list)
  }
  for (const approvalNode of def.nodes.filter(node => node.type === 'human_approval')) {
    const edgesFromApproval = outgoing.get(approvalNode.id) || []
    if (!edgesFromApproval.some(edge => edge.sourceHandle === 'approved')) continue
    if (approvedBranchAlreadyRecords(def.nodes, def.edges, approvalNode.id)) continue
    const reference = firstReference(approvalNode.data.message) || `{{ ${draft.triggerId}.trigger }}`
    const label = String(approvalNode.data.label || 'the review')

    draft.add(sheetAppend(draft.id(`xp-ok-log-${approvalNode.id}`), 6080, DESK_TOP + 4400, 'Log the approved outcome', 'Decision log!A:C',
      [reference, 'approved', label]),
      { node: approvalNode.id, handle: 'approved' })
  }
}

/**
 * Expands one template into its production shape. Deterministic; safe to run
 * on an already-expanded template (every rule keys off what is missing).
 */
export function expandTemplateToProduction(template: WorkflowTemplate): WorkflowTemplate {
  const def = structuredClone(template.definition)
  // Already expanded: the production line hangs off this template, so every
  // stage below keys off what is missing and must not build a second line.
  if (def.nodes.some(node => node.id === 'xp-intake')) return template
  def.variables = Array.isArray(def.variables) ? [...def.variables] : []
  for (const variable of VARS) {
    if (!def.variables.some(existing => existing.id === variable.id)) def.variables.push({ ...variable })
  }

  const trigger = def.nodes.find(node => node.type.endsWith('_trigger'))
  const root = deskRoot(def.nodes, def.edges)
  if (!trigger || !root) return template

  // The one documented repair of an existing edge: a handle-less line out of a
  // Human Approval is the legacy "continue when approved" continuation, and
  // the engine only activates the branch a decision selects — so the line is
  // rewritten to the `approved` handle it always meant. Without this, every
  // step after the approval is skipped on every run.
  const approvalIds = new Set(def.nodes.filter(node => node.type === 'human_approval').map(node => node.id))
  for (const edge of def.edges) {
    if (!approvalIds.has(edge.source)) continue
    if (edge.sourceHandle === undefined || edge.sourceHandle === null) edge.sourceHandle = 'approved'
  }

  const taken = new Set(def.nodes.map(node => node.id))
  const draft = new Draft(taken)
  draft.triggerId = trigger.id
  addProductionLine(draft, root)
  addRejectionRevisions(draft, def)
  addApprovedAudits(draft, def)

  // The template's own steps that can fail opt into "Continue on Error" so
  // their error port exists and a desk can diagnose the failure. A step that
  // already ships an error edge keeps its wiring; only the setting gets
  // repaired. The production line's own steps stay as they are: they report
  // on the run, they do not need their own desks.
  for (const node of def.nodes) {
    if (!ERROR_PORT_NODE_TYPES.has(node.type)) continue
    if (String((node.data as Record<string, unknown>).onError || '') !== 'continue') {
      node.data = { ...node.data, onError: 'continue' }
    }
  }

  addRemediationDesks(draft, def)

  def.nodes.push(...draft.nodes)
  def.edges.push(...draft.edges)

  return { ...template, definition: def }
}

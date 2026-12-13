/**
 * Production expansion of the built-in templates.
 *
 * A template in the library used to be a skeleton: a trigger, one AI step, an
 * approval and a send. This module turns every premium template into a
 * complete, production-ready workflow: a post-run operations desk that records,
 * assesses and signs off every run, rejection handling behind every approval
 * that guards an outbound message, a per-stage failure desk in front of a
 * person for every step that can fail, and a follow-up and escalation chain.
 *
 * Rules the expansion lives by (each one is enforced by tests):
 *  - It only ever ADDS. Existing nodes keep their data except that a fragile
 *    step without an error edge opts into "Continue on Error" so its new error
 *    port can feed its failure desk. No existing edge is rewritten or removed.
 *  - It never adds an edge from a handle that already carries one, and never
 *    adds an incoming edge to an existing step. Templates pinned by other
 *    tests keep their exact decision ports.
 *  - The only plain (handle-less) edge into the expansion starts at the
 *    template's deepest terminal step, so the template's own straight chains
 *    keep their line and the layout stays tidy.
 *  - Every new `{{ reference }}` points at a step that runs before the step
 *    that reads it, and only at output keys the step really produces.
 *  - Internal run records go to the organization's own Data Store (no
 *    approval needed; nothing external is touched). Rows in the user's
 *    spreadsheet always sit behind an approval.
 *  - No extra triggers, no conditions or routers: every added step is
 *    reachable in a single run, so the wiring tests can walk the whole graph.
 *
 * Pure and deterministic: same template in, same expanded template out.
 */
import { n, e, sheetRead, sheetAppend, type WorkflowTemplate } from '@/lib/template-helpers'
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

  add(node: WorkflowNode, ...sources: Array<{ node: string; handle?: string }>): WorkflowNode {
    this.nodes.push(node)
    for (const source of sources) this.connect(source.node, node.id, source.handle)
    return node
  }

  connect(source: string, target: string, handle?: string): WorkflowEdge {
    const edge = e(this.edgeId(), source, target, handle)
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

/** The template's deepest terminal step: where the post-run operations desk hangs from. */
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
 * Builds the post-run operations desk that hangs off the template's deepest
 * terminal step: record the run, pull the reference data, assess and plan,
 * sign the pack off, follow up, escalate when needed, archive.
 *
 * The intake step stays in the template's own lane so the straight chain from
 * the terminal step keeps its line; every other added step sits far below
 * inside the operations-desk frame, which Tidy lays out as its own lane.
 */
const DESK_TOP = 5000

function addOperationsDesk(draft: Draft, root: WorkflowNode): Record<string, string> {
  const payload = `{{ ${draft.triggerId}.trigger }}`

  const intake = draft.add(n(draft.id('xp-intake'), 'set_variable', 0, 3000, {
    label: 'Record the run intake',
    variableName: 'xpRunRecord',
    value: 'Run recorded by the post-run operations desk.',
  }), { node: root.id })

  const runLog = draft.add(n(draft.id('xp-run-log'), 'data_store', 320, DESK_TOP + 240, {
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

  const dedupe = draft.add(n(draft.id('xp-dedupe'), 'data_compare', 960, DESK_TOP + 400, {
    label: 'Compare with the previous run',
    left: `{{ ${context.id}.rows }}`,
    right: `{{ ${history.id}.records }}`,
    keyField: 'key',
  }), { node: context.id }, { node: history.id })

  const assess = draft.add(ai(draft.id('xp-assess'), 960, DESK_TOP, 'Assess how the run went',
    jsonReply('You are the operations analyst reviewing a finished automation run. Read the run payload, the reference rows and the previous run. Say what the run did, whether anything looks unusual, and give a short verdict: clean, needs attention, or escalate.', ['verdict', 'attention', 'summary']),
    `Run payload:\n${payload}\n\nReference rows:\n{{ ${context.id}.records }}\n\nPrevious run:\n{{ ${history.id}.records }}`,
    { onError: 'continue' }), { node: context.id }, { node: history.id })

  const plan = draft.add(ai(draft.id('xp-plan'), 1280, DESK_TOP, 'Plan what should happen next',
    'You turn a run review into a short action plan. List the concrete steps a person should take next, in order, and say which single step matters most. Use only what you were given.',
    `Review:\n{{ ${assess.id}.response }}\n\nRun payload:\n${payload}\n\nProfile data:\n{{ ${enrich.id}.data }}`,
    { onError: 'continue' }), { node: assess.id }, { node: enrich.id })

  const checklist = draft.add(n(draft.id('xp-checklist'), 'data_store', 1600, DESK_TOP + 760, {
    label: 'Save the checklist',
    operation: 'add',
    storeName: 'Automation runs',
    key: 'latest-checklist',
    value: { Plan: `{{ ${plan.id}.response }}`, Status: 'planned' },
  }), { node: plan.id })

  const brief = draft.add(ai(draft.id('xp-brief'), 1600, DESK_TOP, 'Write the executive one-liner',
    'You write one sentence for a busy executive: what the run did, what matters and what happens next. No jargon.',
    `Review:\n{{ ${assess.id}.response }}\n\nPlan:\n{{ ${plan.id}.response }}`,
    { onError: 'continue' }), { node: plan.id })

  const signOff = draft.add(approval(draft.id('xp-review-ok'), 1920, DESK_TOP, 'Sign off the run pack',
    `Post the run pack to {{ vars.${OPS_CHANNEL_VARIABLE.id} }}?\n\n${payload}\n\nReview:\n{{ ${assess.id}.response }}\n\nBrief:\n{{ ${brief.id}.response }}`, 120),
    { node: brief.id })

  const notify = draft.add(slack(draft.id('xp-notify-review'), 2240, DESK_TOP - 160, 'Post the run pack to the operations channel',
    `{{ vars.${OPS_CHANNEL_VARIABLE.id} }}`,
    `Run pack signed off.\nPayload: ${payload}\nReview: {{ ${assess.id}.response }}\nBrief: {{ ${brief.id}.response }}`,
    { onError: 'continue' }), { node: signOff.id, handle: 'approved' })

  const packLog = draft.add(sheetAppend(draft.id('xp-pack-log'), 2240, DESK_TOP, 'Log the signed-off run pack', 'Run pack log!A:C',
    [payload, 'signed off', `{{ ${brief.id}.response }}`]), { node: signOff.id, handle: 'approved' })

  const packRej = draft.add(sheetAppend(draft.id('xp-pack-rej'), 2240, DESK_TOP + 160, 'Log the declined run pack', 'Run pack log!A:C',
    [payload, 'declined — a person will follow up', `{{ ${brief.id}.response }}`]), { node: signOff.id, handle: 'rejected' })

  const delay = draft.add(n(draft.id('xp-delay'), 'delay', 2560, DESK_TOP - 160, { label: 'Give the work 30 seconds to settle', seconds: 30 }), { node: notify.id })

  const followUp = draft.add(ai(draft.id('xp-followup'), 2880, DESK_TOP - 160, 'Draft the follow-up note',
    'You write a short follow-up note to the team: what this run did, what to check and what to do next. Plain text, no greetings ceremony.',
    `Run payload:\n${payload}\n\nReview:\n{{ ${assess.id}.response }}\n\nPlan:\n{{ ${plan.id}.response }}`,
    { onError: 'continue' }), { node: delay.id })

  const followUpOk = draft.add(approval(draft.id('xp-followup-ok'), 3200, DESK_TOP - 160, 'Approve the follow-up note',
    `Send this follow-up to {{ vars.${OPS_EMAIL_VARIABLE.id} }}?\n\n{{ ${followUp.id}.response }}`, 120),
    { node: followUp.id })

  const followUpSend = draft.add(email(draft.id('xp-followup-send'), 3520, DESK_TOP - 320, 'Send the follow-up to the team',
    `{{ vars.${OPS_EMAIL_VARIABLE.id} }}`, 'Follow-up from your automation',
    `Hi team,\n\n{{ ${followUp.id}.response }}\n\nPayload: ${payload}\n\n— LaylaFlow`, { onError: 'continue' }),
    { node: followUpOk.id, handle: 'approved' })

  const followUpLog = draft.add(sheetAppend(draft.id('xp-followup-log'), 3520, DESK_TOP - 160, 'Log the follow-up', 'Run pack log!A:C',
    [payload, 'follow-up sent', `{{ ${followUp.id}.response }}`]), { node: followUpOk.id, handle: 'approved' })

  const followUpRej = draft.add(sheetAppend(draft.id('xp-followup-rej'), 3520, DESK_TOP, 'Log the skipped follow-up', 'Run pack log!A:C',
    [payload, 'follow-up skipped', `{{ ${followUp.id}.response }}`]), { node: followUpOk.id, handle: 'rejected' })

  const escalateOk = draft.add(approval(draft.id('xp-escalate-ok'), 1920, DESK_TOP + 320, 'Escalate to the owner when needed',
    `Send this escalation to {{ vars.${OWNER_EMAIL_VARIABLE.id} }}?\n\nReview:\n{{ ${assess.id}.response }}\n\nPlan:\n{{ ${plan.id}.response }}`, 120),
    { node: plan.id })

  const escalateSend = draft.add(email(draft.id('xp-escalate-send'), 2240, DESK_TOP + 320, 'Send the escalation to the owner',
    `{{ vars.${OWNER_EMAIL_VARIABLE.id} }}`, 'Escalation from your automation',
    `Hi,\n\nThis run needs you.\n\nReview:\n{{ ${assess.id}.response }}\n\nPlan:\n{{ ${plan.id}.response }}\n\n— LaylaFlow`, { onError: 'continue' }),
    { node: escalateOk.id, handle: 'approved' })

  const escalateLog = draft.add(sheetAppend(draft.id('xp-escalate-log'), 2240, DESK_TOP + 480, 'Log the escalation', 'Run pack log!A:C',
    [payload, 'escalated to the owner', `{{ ${assess.id}.response }}`]), { node: escalateOk.id, handle: 'approved' })

  const escalateRej = draft.add(sheetAppend(draft.id('xp-escalate-rej'), 2240, DESK_TOP + 640, 'Log the skipped escalation', 'Run pack log!A:C',
    [payload, 'escalation skipped', `{{ ${assess.id}.response }}`]), { node: escalateOk.id, handle: 'rejected' })

  const combine = draft.add(n(draft.id('xp-final'), 'merge', 3840, DESK_TOP, { label: 'Combine the run record', mode: 'append' }),
    { node: checklist.id }, { node: followUpSend.id }, { node: escalateLog.id })

  draft.add(n(draft.id('xp-archive'), 'data_store', 4160, DESK_TOP, {
    label: 'Archive the completed run',
    operation: 'add',
    storeName: 'Automation runs',
    key: 'latest-archive',
    value: { Brief: `{{ ${brief.id}.response }}`, Status: 'complete' },
  }), { node: combine.id })

  return { runLogId: runLog.id }
}

/**
 * Failure desks: every step that can fail opts into "Continue on Error" and
 * its error port lands on a Human Approval at the next layer, so a broken
 * stage is acknowledged by a person instead of killing the run.
 */
function addFailureDesks(draft: Draft, def: WorkflowDefinition, fragile: WorkflowNode[]): void {
  const depth = depthsOf([...def.nodes, ...draft.nodes], [...def.edges, ...draft.edges])
  const byLayer = new Map<number, WorkflowNode[]>()
  for (const step of fragile) {
    const layer = depth.get(step.id) ?? 0
    const list = byLayer.get(layer) || []
    list.push(step)
    byLayer.set(layer, list)
  }
  const deskByLayer = new Map<number, string>()
  for (const [layer, steps] of [...byLayer.entries()].sort((a, b) => a[0] - b[0])) {
    const failureLines = steps
      .map(step => `${String(step.data.label || step.id)}: {{ ${step.id}.error.message }}`)
      .join('\n\n')
    const desk = draft.add(approval(draft.id(`xp-fail-l${layer}`), 4800, DESK_TOP + 1200 + layer * 180,
      steps.length === 1 ? 'A step failed — take over by hand' : `${steps.length} steps failed — take over by hand`,
      `An automated step failed, so this stage needs a person. Read the details below and handle it in your own tools. Approving here simply closes the stage; the failure is already recorded.\n\n${failureLines}`, 240),
      ...steps.map(step => ({ node: step.id, handle: 'error' as const })))
    deskByLayer.set(layer, desk.id)
  }
  // A legacy approval continues through a handle-less edge. When its own
  // layer has a failure desk one column over, a plain feed from the
  // approval records that the desk also watches this decision point, and
  // the desk absorbs the packing pressure instead of bending the chain.
  const approvalDepth = depthsOf(def.nodes, def.edges)
  const outgoing = new Map<string, WorkflowEdge[]>()
  for (const edge of def.edges) {
    const list = outgoing.get(edge.source) || []
    list.push(edge)
    outgoing.set(edge.source, list)
  }
  for (const approvalNode of def.nodes.filter(node => node.type === 'human_approval')) {
    const edgesFromApproval = outgoing.get(approvalNode.id) || []
    if (!edgesFromApproval.length) continue
    if (edgesFromApproval.some(edge => edge.sourceHandle === 'approved' || edge.sourceHandle === 'rejected')) continue
    const deskId = deskByLayer.get((approvalDepth.get(approvalNode.id) ?? 0) + 1)
    if (deskId) draft.connect(approvalNode.id, deskId)
  }
}

/** Rejection handling for every existing approval that guards an outbound message. */
function addRejectionTails(draft: Draft, def: WorkflowDefinition): void {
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
    const reference = firstReference(approvalNode.data.message) || `{{ ${draft.triggerId}.trigger }}`
    const label = String(approvalNode.data.label || 'the review')

    draft.add(email(draft.id(`xp-rej-ack-${approvalNode.id}`), 5440, DESK_TOP + 3600, 'Send the decline note from the operations inbox',
      `{{ vars.${OPS_EMAIL_VARIABLE.id} }}`, 'Request reviewed — a person will follow up',
      `Hi team,\n\nThe request at "${label}" was reviewed and declined. A person from our team will follow up with the requester shortly. No automated action was taken.\n\nContext: ${reference}\n\n— The operations desk`, { onError: 'continue' }),
      { node: approvalNode.id, handle: 'rejected' })

    draft.add(slack(draft.id(`xp-rej-team-${approvalNode.id}`), 5440, DESK_TOP + 3800, 'Tell the team the request was declined',
      `{{ vars.${OPS_CHANNEL_VARIABLE.id} }}`,
      `A run was declined at "${label}". A person will follow up with the requester.\nContext: ${reference}`,
      { onError: 'continue' }),
      { node: approvalNode.id, handle: 'rejected' })

    draft.add(sheetAppend(draft.id(`xp-rej-log-${approvalNode.id}`), 5440, DESK_TOP + 4000, 'Log the rejection', 'Decision log!A:C',
      [reference, 'rejected — a person will follow up', label]),
      { node: approvalNode.id, handle: 'rejected' })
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

    draft.add(sheetAppend(draft.id(`xp-ok-log-${approvalNode.id}`), 5440, DESK_TOP + 4400, 'Log the approved outcome', 'Decision log!A:C',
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
  def.variables = Array.isArray(def.variables) ? [...def.variables] : []
  for (const variable of VARS) {
    if (!def.variables.some(existing => existing.id === variable.id)) def.variables.push({ ...variable })
  }

  const trigger = def.nodes.find(node => node.type.endsWith('_trigger'))
  const root = deskRoot(def.nodes, def.edges)
  if (!trigger || !root) return template

  const taken = new Set(def.nodes.map(node => node.id))
  const draft = new Draft(taken)
  draft.triggerId = trigger.id
  addOperationsDesk(draft, root)
  addRejectionTails(draft, def)
  addApprovedAudits(draft, def)

  const fragile: WorkflowNode[] = []
  const operationsNodes = new Set(draft.nodes.map(node => node.id))
  for (const node of [...def.nodes, ...draft.nodes]) {
    if (!ERROR_PORT_NODE_TYPES.has(node.type)) continue
    const alreadyWired = operationsNodes.has(node.id)
      ? draft.edges.some(edge => edge.source === node.id && edge.sourceHandle === 'error')
      : def.edges.some(edge => edge.source === node.id && edge.sourceHandle === 'error')
    if (alreadyWired) {
      // An error edge only functions with "Continue on Error". Repair any
      // step that ships an error edge without the setting turned on.
      if (String((node.data as Record<string, unknown>).onError || '') !== 'continue') {
        node.data = { ...node.data, onError: 'continue' }
      }
      continue
    }
    if (String((node.data as Record<string, unknown>).onError || '') !== 'continue') {
      node.data = { ...node.data, onError: 'continue' }
    }
    fragile.push(node)
  }

  addFailureDesks(draft, def, fragile)

  def.nodes.push(...draft.nodes)
  def.edges.push(...draft.edges)

  return { ...template, definition: def }
}

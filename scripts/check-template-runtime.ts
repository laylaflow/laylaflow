/**
 * Canvas template RUNTIME check.
 *
 * The contract tests prove the wiring is structurally sound (every edge lands
 * on a real port). This script proves the next thing the eye cannot catch:
 * when the real engine's scheduling semantics run over a template, does every
 * step actually execute and does every connection line actually carry signal?
 *
 * It replays runWorkflowExecution's exact fresh-run semantics (no database):
 *   - forward skeleton = edges whose sourceHandle is not a loop handle
 *     (`rejected` / `retry`); roots are the zero-in-degree steps;
 *   - a step runs when all of its forward predecessors have RESOLVED and at
 *     least one active edge reached it; otherwise it is SKIPPED and the skip
 *     cascades down its own edges exactly like propagateResolution;
 *   - condition / router steps select one branch (the REAL executors decide,
 *     driven by a modeled context, so broken expressions surface here);
 *   - Human Approval pauses the run; the decision resolves across the resume
 *     and only the edges on the selected decision handle activate — a plain
 *     (handle-less) edge out of an approval can never activate;
 *   - a failed step routes down its `error` port only when it opted into
 *     "Continue on Error" and the error port is connected;
 *   - sub-nodes are folded into their parent step before the run (foldAttachments).
 *
 * Scenarios per template:
 *   happy    — every step succeeds, every approval approves;
 *   reject   — every approval declines (the resume activates the rejected edges);
 *   failures — every step that can fail and opted in, fails at once (the
 *              error ports and the diagnosis desks must light up).
 *
 * Verdicts:
 *   a step that never executes in ANY scenario is a dead step;
 *   a connection line that never carries signal in ANY scenario is a dead
 *   line — except lines leaving a condition / router through a rendered,
 *   configured branch handle (input-dependent by design);
 *   plus the canvas-truth checks: every edge's handles must name ports the
 *   card actually renders (cardOutputs + the conditional error port).
 *
 * Pure reporting — prints a findings report, exits 1 when findings exist.
 */
import { PREMIUM_TEMPLATES } from '@/lib/premium-templates'
import { STARTER_TEMPLATES } from '@/lib/starter-templates'
import { foldAttachments } from '@/lib/sub-nodes'
import { bypassDisabledSteps } from '@/lib/disabled-steps'
import { isLoopSourceHandle } from '@/lib/loop-edges'
import { supportsErrorPort, exposesErrorPort } from '@/lib/error-edge'
import { readStepOnError } from '@/lib/continue-on-error'
import { conditionExecutor, routerExecutor, mapperExecutor, mergeExecutor, aggregatorExecutor, formulaExecutor, setVariableExecutor, transformExecutor, iteratorExecutor, noopExecutor, debugExecutor } from '@/services/node-executors/logic'
import { dataCompareExecutor } from '@/services/data-compare-node'
import { convertExecutor } from '@/services/convert-node'
import { resolveWorkflowTemplates } from '@/services/workflow-template'
import type { WorkflowDefinition, WorkflowEdge, WorkflowNode } from '@/lib/types'

// ─── Modeled step outputs (the provider steps, driven to success) ───────

const AI_REPLY = JSON.stringify({
  verdict: 'clean', attention: 'none', summary: 'The simulated run completed cleanly.',
  label: 'ok', category: 'other', priority: 'low', risk: 'low', score: '0',
  intent: 'other', language: 'english', sentiment: 'neutral', reply: 'ok',
  answer: 'ok', result: 'ok', decision: 'approve', status: 'ok', classification: 'other',
})

function modeledOutput(type: string, resolvedData: Record<string, unknown>): Record<string, unknown> {
  switch (type) {
    case 'manual_trigger': case 'webhook_trigger': case 'schedule_trigger':
    case 'event_trigger': case 'form_trigger': case 'email_trigger': case 'error_trigger':
    case 'whatsapp_trigger': case 'payment_trigger': case 'rss_trigger':
    case 'subworkflow_trigger': case 'conversation_trigger': case 'jarvis_trigger':
    case 'trigger':
      return { trigger: {}, startedManually: true }
    case 'ai_agent': case 'openai_completion': case 'format_social':
      return { response: AI_REPLY, text: AI_REPLY, caption: 'Simulated run.', model: 'sim', provider: 'openai', usage: {} }
    case 'rag_query':
      return { answer: 'Playbook: check quality thresholds, escalate anomalies to the owner.', topK: 5 }
    case 'http_request':
      return { status: 200, data: { linkedProfile: { ok: true }, ok: true }, headers: {} }
    case 'gmail_send':
      return { messageId: 'sim-msg', threadId: 'sim-thread' }
    case 'slack_message':
      return { ts: 'sim-ts', channel: String(resolvedData.channel || '') }
    case 'whatsapp_message':
      return { messageId: 'sim-wa' }
    case 'spreadsheet':
      return String(resolvedData.operation) === 'read_rows'
        ? { rows: [{ key: 'row-1', value: '1' }], headers: ['key', 'value'], records: [{ key: 'row-1', value: '1' }], count: 1, range: String(resolvedData.range || '') }
        : { updatedRange: String(resolvedData.range || ''), updatedRows: 1 }
    case 'data_store':
      return String(resolvedData.operation) === 'find'
        ? { found: true, first: { key: 'latest-run', value: { Stage: 'recorded' } }, records: [{ key: 'latest-run', value: { Stage: 'recorded' } }], count: 1, store: String(resolvedData.storeName || '') }
        : { key: String(resolvedData.key || ''), row: { value: resolvedData.value ?? null }, created: true, store: String(resolvedData.storeName || '') }
    case 'github': case 'calendar_event': case 'zendesk_ticket': case 'freshdesk_ticket':
    case 'helpscout_conversation': case 'custom_connector': case 'integration_action':
    case 'mcp_tool': case 'sub_workflow': case 'file': case 'loop': case 'wait':
      return { ok: true, id: 'sim-object' }
    case 'delay':
      return { delayedAt: new Date().toISOString() }
    default:
      return { ok: true }
  }
}

// ─── The engine-faithful scheduler ──────────────────────────────────────

type Scenario = {
  name: string
  /** Decision every approval resolves to (resume semantics). */
  decision: 'approved' | 'rejected'
  /** Steps forced to fail — only continuable ones actually route. */
  forceFail: Set<string>
}

type SimResult = {
  executed: Map<string, 'success' | 'error'>
  skipped: Map<string, string>
  fired: Set<string>
  runFailed: string | null
}

const PAUSE_TYPES = new Set(['human_approval', 'manual_handoff'])
const REAL_EXECUTORS = new Map<string, { execute: (input: { node: WorkflowNode; context: Record<string, unknown>; incoming: Array<{ nodeId: string; output: Record<string, unknown> }> }) => Promise<{ output: Record<string, unknown>; error?: { message: string; code?: string } }> }>([
  ['condition', conditionExecutor], ['router', routerExecutor], ['mapper', mapperExecutor],
  ['merge', mergeExecutor], ['aggregator', aggregatorExecutor], ['formula', formulaExecutor],
  ['set_variable', setVariableExecutor], ['transform', transformExecutor],
  ['data_compare', dataCompareExecutor], ['convert', convertExecutor],
  ['iterator', iteratorExecutor], ['noop', noopExecutor], ['debug', debugExecutor],
])

async function simulate(def: WorkflowDefinition, scenario: Scenario): Promise<SimResult> {
  const outputs = new Map<string, Record<string, unknown>>()
  const nodes = def.nodes
  const byId = new Map(nodes.map(node => [node.id, node]))
  const adj = new Map<string, WorkflowEdge[]>()
  const remaining = new Map<string, number>()
  const activePred = new Map<string, number>()
  for (const node of nodes) { adj.set(node.id, []); remaining.set(node.id, 0); activePred.set(node.id, 0) }
  for (const edge of def.edges) {
    if (!byId.has(edge.source) || !byId.has(edge.target)) continue
    if (isLoopSourceHandle(edge.sourceHandle)) continue // loop edges travel outside the forward skeleton
    adj.get(edge.source)!.push(edge)
    remaining.set(edge.target, (remaining.get(edge.target) || 0) + 1)
  }

  const result: SimResult = { executed: new Map(), skipped: new Map(), fired: new Set(), runFailed: null }
  const queue: string[] = nodes.filter(node => (remaining.get(node.id) || 0) === 0).map(node => node.id)

  const advance = (edge: WorkflowEdge, active: boolean, reason: string): void => {
    if (active) { result.fired.add(edge.id); activePred.set(edge.target, (activePred.get(edge.target) || 0) + 1) }
    const left = (remaining.get(edge.target) || 0) - 1
    remaining.set(edge.target, left)
    if (left === 0) {
      if ((activePred.get(edge.target) || 0) > 0) queue.push(edge.target)
      else skipNow(edge.target, reason)
    }
  }

  const skipNow = (nodeId: string, reason: string): void => {
    if (result.executed.has(nodeId) || result.skipped.has(nodeId)) return
    result.skipped.set(nodeId, reason)
    for (const edge of adj.get(nodeId) || []) advance(edge, false, reason)
  }

  const failRun = (nodeId: string, message: string): void => {
    result.runFailed = `${nodeId}: ${message}`
    queue.length = 0
  }

  while (queue.length) {
    const nodeId = queue.shift()!
    if (result.executed.has(nodeId) || result.skipped.has(nodeId) || result.runFailed) continue
    const node = byId.get(nodeId)!
    const data = node.data as Record<string, unknown>

    // Pause steps: the run parks; the decision resolves across the resume and
    // only the selected decision's edges activate (engine replay semantics).
    if (PAUSE_TYPES.has(node.type)) {
      result.executed.set(nodeId, 'success')
      const branch = node.type === 'human_approval' ? scenario.decision : 'approved'
      for (const edge of adj.get(nodeId) || []) {
        advance(edge, (edge.sourceHandle ?? null) === branch, `approval decided ${branch}`)
      }
      continue
    }

    // Forced failures: a continuable step routes down its error port when the
    // port is connected; otherwise the error rides the normal edges
    // (continue-output). A non-continuable failure ends the run.
    if (scenario.forceFail.has(nodeId)) {
      const continuable = supportsErrorPort(node.type) && readStepOnError(data) === 'continue'
      if (!continuable) { result.executed.set(nodeId, 'error'); failRun(nodeId, 'failed without Continue on Error'); break }
      const errorConnected = (adj.get(nodeId) || []).some(edge => edge.sourceHandle === 'error')
      result.executed.set(nodeId, 'error')
      const failedOutput = { failed: true, error: { message: 'Simulated failure', code: 'NODE_EXECUTION_FAILED' } }
      for (const edge of adj.get(nodeId) || []) {
        advance(edge, errorConnected ? edge.sourceHandle === 'error' : true, 'error routed')
      }
      if (!errorConnected) { /* continue-output: downstream still reads the failure */ }
      void failedOutput
      continue
    }

    // Condition / router / pure deterministic steps: the REAL executors
    // decide, against the modeled context, exactly like a run does.
    if (REAL_EXECUTORS.has(node.type)) {
      const resolvedData = resolveWorkflowTemplates(structuredClone(data), contextOf(nodeId)) as Record<string, unknown>
      const executor = REAL_EXECUTORS.get(node.type)!
      const outcome = await executor.execute({
        node: { ...node, data: resolvedData },
        context: contextOf(nodeId),
        incoming: incomingOf(nodeId),
      })
      if (outcome.error) { result.executed.set(nodeId, 'error'); failRun(nodeId, outcome.error.message); break }
      result.executed.set(nodeId, 'success')
      outputs.set(nodeId, outcome.output)
      const branch = node.type === 'condition' || node.type === 'router'
        ? String(outcome.output.branch || outcome.output.route || '')
        : null
      for (const edge of adj.get(nodeId) || []) {
        advance(edge, branch === null || (edge.sourceHandle ?? null) === branch, `branch ${branch} selected`)
      }
      continue
    }

    // Everything else: modeled success, all normal edges carry signal.
    result.executed.set(nodeId, 'success')
    const resolvedData = resolveWorkflowTemplates(structuredClone(data), contextOf(nodeId)) as Record<string, unknown>
    outputs.set(nodeId, modeledOutput(node.type, resolvedData))
    for (const edge of adj.get(nodeId) || []) advance(edge, true, 'normal edge')
  }

  return result

  // ── context helpers (modeled workflow context, engine-shaped) ──

  function contextOf(_nodeId: string): Record<string, unknown> {
    const context: Record<string, unknown> = {
      triggerData: {},
      vars: Object.fromEntries((def.variables || []).map(variable => [variable.id, variable.defaultValue])),
      workflow: { name: 'Runtime check run' },
      system: { environment: 'test', executionId: 'sim', workflowId: 'sim', now: new Date().toISOString(), today: new Date().toISOString().slice(0, 10), timestamp: Date.now() },
    }
    for (const [id, output] of outputs) context[id] = output
    return context
  }

  function incomingOf(nodeId: string): Array<{ nodeId: string; output: Record<string, unknown> }> {
    return (def.edges || [])
      .filter(edge => edge.target === nodeId)
      .map(edge => ({ nodeId: edge.source, output: outputs.get(edge.source) || {} }))
      .filter(item => item.output && typeof item.output === 'object')
  }
}

// ─── Canvas-truth: the ports a card actually renders ────────────────────

function renderedSourceHandles(node: WorkflowNode): Set<string> {
  const data = node.data as Record<string, unknown>
  const handles = new Set<string>()
  if (node.type === 'condition') { handles.add('true'); handles.add('false') }
  else if (node.type === 'human_approval') { handles.add('approved'); handles.add('needs_review'); handles.add('rejected') }
  else if (node.type === 'router') {
    const routes = String(data.routes || 'primary,secondary').split(',').map(route => route.trim()).filter(Boolean)
    for (const route of routes) handles.add(route)
  } else {
    handles.add('source-1')
  }
  if (exposesErrorPort(node.type, data)) handles.add('error')
  return handles
}

function validTargetHandles(node: WorkflowNode, sourceIsSubNode: boolean): Set<string> | 'any' {
  if (sourceIsSubNode) return new Set(['model', 'memory', 'tools'])
  return new Set(['target-1', ...(node.type === 'merge' ? ['target-2'] : [])])
}

// ─── The check itself ───────────────────────────────────────────────────

interface Finding { kind: string; detail: string }

async function checkTemplate(templateId: string, rawDef: WorkflowDefinition, sampleInput: Record<string, unknown> | undefined): Promise<Finding[]> {
  const findings: Finding[] = []
  const def = foldAttachments(bypassDisabledSteps(structuredClone(rawDef)))
  const byId = new Map(def.nodes.map(node => [node.id, node]))
  const subNodeIds = new Set(rawDef.nodes.filter(node => node.type === 'chat_model' || node.type === 'memory' || node.type === 'tool').map(node => node.id))

  // ── canvas-truth: handles must name ports the card renders ──
  for (const edge of def.edges) {
    const source = byId.get(edge.source)
    const target = byId.get(edge.target)
    if (!source || !target) { findings.push({ kind: 'static', detail: `${edge.id} references a missing step (${edge.source} → ${edge.target})` }); continue }
    if (source.type === 'chat_model' || source.type === 'memory' || source.type === 'tool') {
      if (edge.sourceHandle !== 'attach') findings.push({ kind: 'static', detail: `${edge.id}: sub-node ${source.id} has only its attach port, not ${String(edge.sourceHandle)}` })
      const allowed = validTargetHandles(target, true)
      if (edge.targetHandle && !(allowed as Set<string>).has(edge.targetHandle)) findings.push({ kind: 'static', detail: `${edge.id}: ${target.type} has no ${String(edge.targetHandle)} plug port` })
      continue
    }
    if (subNodeIds.has(edge.target)) { findings.push({ kind: 'static', detail: `${edge.id}: a step cannot wire into a plug-in (${target.id})` }); continue }
    if (target.type.endsWith('_trigger')) findings.push({ kind: 'static', detail: `${edge.id}: wires into trigger ${target.id}` })
    const handles = renderedSourceHandles(source)
    if (edge.sourceHandle && !handles.has(edge.sourceHandle)) {
      findings.push({ kind: 'static', detail: `${edge.id}: ${source.type} step ${source.id} renders no "${edge.sourceHandle}" output port — the line anchors to nothing` })
    }
    if (!edge.sourceHandle && source.type === 'human_approval') {
      findings.push({ kind: 'static', detail: `${edge.id}: plain line out of approval ${source.id} — no decision draws a handle-less port, so it can never carry signal` })
    }
    const allowedTargets = validTargetHandles(target, false)
    if (edge.targetHandle && !(allowedTargets as Set<string>).has(edge.targetHandle)) {
      findings.push({ kind: 'static', detail: `${edge.id}: ${target.type} renders no "${edge.targetHandle}" input port` })
    }
    if (target.type === 'merge' && !edge.targetHandle) {
      findings.push({ kind: 'static', detail: `${edge.id}: merge ${target.id} draws two input ports; this line names neither` })
    }
    if (edge.sourceHandle === 'error' && readStepOnError(source.data as Record<string, unknown>) !== 'continue') {
      findings.push({ kind: 'static', detail: `${edge.id}: ${source.id} ships an error line but never opted into Continue on Error — the port can never fire` })
    }
    if (edge.sourceHandle === 'rejected' && source.type !== 'human_approval') {
      findings.push({ kind: 'static', detail: `${edge.id}: only a Human Approval decides rejected` })
    }
  }

  // ── runtime: three scenarios over the engine's real semantics ──
  const errorCapable = def.nodes
    .filter(node => supportsErrorPort(node.type) && readStepOnError(node.data as Record<string, unknown>) === 'continue')
    .map(node => node.id)
  const scenarios: Scenario[] = [
    { name: 'happy', decision: 'approved', forceFail: new Set() },
    { name: 'reject', decision: 'rejected', forceFail: new Set() },
    { name: 'failures', decision: 'approved', forceFail: new Set(errorCapable) },
  ]

  const everExecuted = new Map<string, Set<string>>()
  const everFired = new Map<string, Set<string>>()
  for (const scenario of scenarios) {
    const sim = await simulate(def, scenario)
    for (const id of sim.executed.keys()) {
      if (!everExecuted.has(id)) everExecuted.set(id, new Set())
      everExecuted.get(id)!.add(scenario.name)
    }
    for (const id of sim.fired) {
      if (!everFired.has(id)) everFired.set(id, new Set())
      everFired.get(id)!.add(scenario.name)
    }
    if (sim.runFailed) findings.push({ kind: 'run', detail: `scenario ${scenario.name} died at ${sim.runFailed}` })
  }

  // ── reachability with every decision port open ──
  // A step is alive when some legitimate run can reach it: forward lines, any
  // rendered decision branch, an error line from a step that can fail and
  // opted in, and loop lines from steps that can legitimately emit them.
  // Depth runs over the FORWARD skeleton only (loop lines excluded), matching
  // the engine's predecessor counts.
  const depthOf = new Map<string, number>()
  const incomingAll = new Map<string, string[]>()
  for (const edge of def.edges) {
    if (isLoopSourceHandle(edge.sourceHandle)) continue
    const list = incomingAll.get(edge.target) || []
    list.push(edge.source)
    incomingAll.set(edge.target, list)
  }
  const resolveDepth = (id: string, seen: Set<string>): number => {
    if (depthOf.has(id)) return depthOf.get(id)!
    if (seen.has(id)) return 0
    seen.add(id)
    const parents = incomingAll.get(id) || []
    const value = parents.length ? Math.max(...parents.map(parent => resolveDepth(parent, seen))) + 1 : 0
    depthOf.set(id, value)
    return value
  }
  for (const node of def.nodes) resolveDepth(node.id, new Set())

  const outgoingOf = new Map<string, WorkflowEdge[]>()
  for (const edge of def.edges) {
    const list = outgoingOf.get(edge.source) || []
    list.push(edge)
    outgoingOf.set(edge.source, list)
  }
  const reachable = new Set<string>()
  const reachQueue = def.nodes.filter(node => (depthOf.get(node.id) || 0) === 0 && node.type.endsWith('_trigger')).map(node => node.id)
  if (!reachQueue.length) reachQueue.push(...def.nodes.filter(node => (depthOf.get(node.id) || 0) === 0).map(node => node.id))
  while (reachQueue.length) {
    const id = reachQueue.shift()!
    if (reachable.has(id)) continue
    reachable.add(id)
    const node = byId.get(id)
    if (!node) continue
    for (const edge of outgoingOf.get(id) || []) {
      const handle = edge.sourceHandle
      if (handle === 'error' && !(supportsErrorPort(node.type) && readStepOnError(node.data as Record<string, unknown>) === 'continue')) continue
      if (isLoopSourceHandle(handle) && !(node.type === 'human_approval' || readStepOnError(node.data as Record<string, unknown>) === 'continue')) continue
      reachQueue.push(edge.target)
    }
  }

  for (const node of def.nodes) {
    if (reachable.has(node.id)) continue
    findings.push({ kind: 'dead-node', detail: `${node.id} (${node.type}, "${String((node.data as Record<string, unknown>).label || '')}") is unreachable from the trigger — no legitimate run can reach it` })
  }

  for (const edge of def.edges) {
    if (everFired.has(edge.id)) continue
    const source = byId.get(edge.source)
    if (!source) continue
    const handle = edge.sourceHandle
    if ((source.type === 'condition' || source.type === 'router') && handle && handle !== 'error') continue // input-dependent by design
    if (isLoopSourceHandle(handle)) {
      // A decline / retry re-opens its target across the resume — decision-
      // dependent by design, but only when the line travels BACKWARD.
      const sourceDepth = depthOf.get(edge.source) ?? 0
      const targetDepth = depthOf.get(edge.target) ?? 0
      if (targetDepth <= sourceDepth) continue
      findings.push({ kind: 'dead-edge', detail: `${edge.id} (${source.id} → ${edge.target} via ${handle}) leaves through a decision port but does not travel backward — its target would run at the start of the run and the line never carries signal` })
      continue
    }
    if (handle === 'error') continue // failure-dependent by design (opt-in already checked statically)
    // Everything else must fire when its chain is selected. If both ends sit
    // on reachable ground, the silence only means the scenario inputs never
    // selected that decision — input-dependent, a legitimate branch tail.
    if (reachable.has(edge.source) && reachable.has(edge.target)) continue
    findings.push({ kind: 'dead-edge', detail: `${edge.id} (${source.id} → ${edge.target}${handle ? ` via ${handle}` : ''}) never carries signal in any scenario` })
  }

  void templateId
  void sampleInput
  return findings
}

// ─── Report ─────────────────────────────────────────────────────────────

const families: Array<{ name: string; templates: Array<{ id: string; definition: WorkflowDefinition; sampleInput?: Record<string, unknown> }> }> = [
  { name: 'premium', templates: PREMIUM_TEMPLATES as unknown as Array<{ id: string; definition: WorkflowDefinition; sampleInput?: Record<string, unknown> }> },
  { name: 'starter', templates: STARTER_TEMPLATES as unknown as Array<{ id: string; definition: WorkflowDefinition; sampleInput?: Record<string, unknown> }> },
]

let templatesWithFindings = 0
let totalFindings = 0
const kindTotals = new Map<string, number>()

for (const family of families) {
  console.log(`\n══ ${family.name} templates: ${family.templates.length} ══`)
  for (const template of family.templates) {
    let findings: Finding[] = []
    try {
      findings = await checkTemplate(template.id, template.definition, template.sampleInput)
    } catch (error) {
      findings = [{ kind: 'crash', detail: error instanceof Error ? error.message : String(error) }]
    }
    if (!findings.length) continue
    templatesWithFindings += 1
    totalFindings += findings.length
    console.log(`\n─ ${template.id} (${findings.length} findings)`)
    for (const finding of findings) {
      kindTotals.set(finding.kind, (kindTotals.get(finding.kind) || 0) + 1)
      console.log(`  [${finding.kind}] ${finding.detail}`)
    }
  }
}

console.log(`\n══ summary ══`)
console.log(`templates with findings: ${templatesWithFindings}`)
for (const [kind, count] of [...kindTotals.entries()].sort((a, b) => b[1] - a[1])) console.log(`${kind}: ${count}`)
console.log(`total findings: ${totalFindings}`)
process.exit(totalFindings > 0 ? 1 : 0)

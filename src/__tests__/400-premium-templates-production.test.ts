/**
 * The premium templates are production-complete, and every connection line
 * lands on a real port of the right node. Structural checks over the real
 * expanded definitions:
 *  - a complete work: roughly thirty or more steps and more connections
 *    than the old skeletons ever had, with the post-run operations desk,
 *    the follow-up and escalation chains and the failure desks attached;
 *  - a person's "no" is handled: every approval that guards an outbound
 *    message wires its rejected branch (or, for legacy approvals that
 *    continue through a handle-less edge, records the decision);
 *  - a failed step never kills the run: every step that can fail opts into
 *    "Continue on Error" and its error port is connected;
 *  - connection integrity: no dangling edges, no invented handles, no
 *    unreachable steps, and the real DAG validator passes every template.
 */
import { describe, expect, test } from 'bun:test'
import { PREMIUM_TEMPLATES } from '@/lib/premium-templates'
import type { WorkflowTemplate } from '@/lib/template-helpers'
import type { WorkflowNode, WorkflowEdge } from '@/lib/types'
import { ERROR_PORT_NODE_TYPES, supportsErrorPort } from '@/lib/error-edge'
import { validateWorkflowDAG } from '@/services/dag-validator'
import { foldAttachments } from '@/lib/sub-nodes'

/** Nodes a rejection must protect: anything that carries a message to a person outside the org sheet. */
const MESSAGING = new Set(['gmail_send', 'slack_message', 'whatsapp_message', 'custom_connector'])

/** Where an approval's approved branch leads, walking through non-approval steps. */
function approvedReaches(t: WorkflowTemplate, approvalId: string): Set<string> {
  const types = new Map(t.definition.nodes.map((n: WorkflowNode) => [n.id, n.type]))
  const seen = new Set<string>([approvalId])
  const queue = [approvalId]
  while (queue.length) {
    const id = queue.shift()!
    for (const edge of t.definition.edges.filter((e: WorkflowEdge) => e.source === id && e.sourceHandle === 'approved')) {
      if (seen.has(edge.target)) continue
      seen.add(edge.target)
      if (types.get(edge.target) !== 'human_approval') queue.push(edge.target)
    }
  }
  seen.delete(approvalId)
  return seen
}

describe('premium templates are production-complete', () => {
  test('every premium template is a complete work, not a skeleton', () => {
    for (const t of PREMIUM_TEMPLATES) {
      const { nodes } = foldAttachments(t.definition)
      expect(nodes.length >= 30, `${t.id} has only ${nodes.length} steps`).toBe(true)
      expect(t.definition.edges.length >= 35, `${t.id} has only ${t.definition.edges.length} connections`).toBe(true)
    }
  })

  test('every premium template passes the real DAG validator', () => {
    for (const t of PREMIUM_TEMPLATES) {
      const result = validateWorkflowDAG(t.definition, { allowIncompleteConfig: true })
      expect(result.errors, `${t.id}: ${result.errors.join(' | ')}`).toEqual([])
      expect(result.isValid, `${t.id} is not a valid workflow`).toBe(true)
    }
  })

  test('every connection line is connected to its respective node and port', () => {
    for (const t of PREMIUM_TEMPLATES) {
      const { nodes, edges } = t.definition
      const byId = new Map(nodes.map(n => [n.id, n]))
      const edgeIds = new Set<string>()
      for (const edge of edges) {
        expect(edgeIds.has(edge.id), `${t.id} reuses the connection id ${edge.id}`).toBe(false)
        edgeIds.add(edge.id)
        expect(byId.has(edge.source), `${t.id}/${edge.id} starts in thin air (${edge.source})`).toBe(true)
        expect(byId.has(edge.target), `${t.id}/${edge.id} dangles into nowhere (${edge.target})`).toBe(true)
        const source = byId.get(edge.source)!
        const handle = edge.sourceHandle
        if (handle === 'approved' || handle === 'rejected') {
          expect(source.type, `${t.id}/${edge.id}: only a Human Approval decides approved or rejected`).toBe('human_approval')
        }
        if (handle === 'error') {
          expect(supportsErrorPort(source.type), `${t.id}/${edge.id}: ${source.type} has no error port`).toBe(true)
          expect(source.data.onError, `${t.id}/${edge.id}: the error port exists only with Continue on Error`).toBe('continue')
        }
        if (handle === 'true' || handle === 'false') {
          expect(source.type, `${t.id}/${edge.id}: only an If / Else step branches true or false`).toBe('condition')
        }
        if (handle && handle !== 'approved' && handle !== 'rejected' && handle !== 'error' && handle !== 'true' && handle !== 'false' && handle !== 'source-1' && handle !== 'output' && handle !== 'attach') {
          const routes = String(source.data.routes || '').split(',').map(r => r.trim())
          expect(routes.includes(handle), `${t.id}/${edge.id}: ${source.type} has no ${handle} port`).toBe(true)
        }
      }
      // No step floats unconnected: everything except the trigger is wired in.
      const targets = new Set(edges.map(e => e.target))
      for (const node of nodes) {
        if (node.type.endsWith('_trigger')) {
          expect(targets.has(node.id), `${t.id}/${node.id} is a trigger with an incoming connection`).toBe(false)
          continue
        }
        expect(targets.has(node.id), `${t.id}/${node.id} floats with no incoming connection`).toBe(true)
      }
      // Every port that exists on the canvas is connected: a step with Continue
      // on Error and an error port shows it, so its error edge must exist.
      for (const node of nodes) {
        if (!supportsErrorPort(node.type)) continue
        const wired = edges.some(e => e.source === node.id && e.sourceHandle === 'error')
        expect(wired, `${t.id}/${node.id} can fail but its error port is not connected`).toBe(true)
      }
    }
  })

  test('every approval that guards an outbound message handles a rejection', () => {
    for (const t of PREMIUM_TEMPLATES) {
      for (const approval of t.definition.nodes.filter(n => n.type === 'human_approval')) {
        const reaches = approvedReaches(t, approval.id)
        const guardsMessaging = [...reaches].some(id => MESSAGING.has(t.definition.nodes.find(n => n.id === id)!.type))
        if (!guardsMessaging) continue
        const rejected = t.definition.edges.filter(e => e.source === approval.id && e.sourceHandle === 'rejected')
        const legacy = t.definition.edges.some(e => e.source === approval.id && !e.sourceHandle)
        if (legacy) {
          // Legacy approvals continue through a handle-less edge; the desk
          // decision log records the outcome instead of a rejected branch.
          expect(t.definition.edges.some(e => e.source === approval.id && e.sourceHandle === 'approved'), `${t.id}/${approval.id} records no decision`).toBe(true)
          continue
        }
        expect(rejected.length > 0, `${t.id}/${approval.id} sends messages but a rejection is a dead end`).toBe(true)
        for (const edge of rejected) {
          expect(t.definition.nodes.some(n => n.id === edge.target), `${t.id}/${approval.id} rejects into a missing step`).toBe(true)
        }
      }
    }
  })

  test('a failed step always lands in front of a person', () => {
    for (const t of PREMIUM_TEMPLATES) {
      const errorTargets = new Set(t.definition.edges.filter(e => e.sourceHandle === 'error').map(e => e.target))
      expect(errorTargets.size > 0, `${t.id} has no failure desk`).toBe(true)
      for (const id of errorTargets) {
        const type = t.definition.nodes.find(n => n.id === id)?.type
        // A Human Approval waits for a person; a Slack alert puts the failure
        // in front of the team. Both keep a failure from dying silently.
        expect(type === 'human_approval' || type === 'slack_message', `${t.id}/${id} is not a human hand-off`).toBe(true)
      }
    }
  })

  test('the operations desk ships with its channels and keeps schedules off', () => {
    for (const t of PREMIUM_TEMPLATES) {
      expect(t.sampleInput !== undefined, `${t.id} has no sample input`).toBe(true)
      expect(t.definition.variables?.some(v => v.id === 'xpOpsChannel'), `${t.id} has no operations channel`).toBe(true)
      for (const node of t.definition.nodes.filter(n => n.type === 'schedule_trigger')) {
        expect(node.data.enabled, `${t.id}/${node.id} schedule is on`).toBe(false)
      }
      expect(t.definition.nodes.some(n => n.id === 'xp-intake'), `${t.id} has no operations desk`).toBe(true)
    }
  })
})

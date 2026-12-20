/**
 * The free starters are production-complete, not skeletons. A person's "no"
 * is handled, a failed step never kills the run, and the escalation branch
 * exists where the data carries a signal. Structural checks over the real
 * definitions; the full run contract (every branch reachable on the sample
 * input, references point upstream) lives in 139-workflow-templates-wired.
 */
import { describe, expect, test } from 'bun:test'
import { STARTER_TEMPLATES } from '@/lib/starter-templates'
import type { WorkflowTemplate } from '@/lib/template-helpers'
import type { WorkflowNode, WorkflowEdge } from '@/lib/types'
import { supportsErrorPort } from '@/lib/error-edge'
import { checkTemplateRuntimeWiring } from '@/lib/template-runtime-wiring'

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

describe('starter templates are production-complete', () => {
  test('every approval that guards an outbound message handles a rejection', () => {
    for (const t of STARTER_TEMPLATES) {
      for (const approval of t.definition.nodes.filter(n => n.type === 'human_approval')) {
        const reaches = approvedReaches(t, approval.id)
        const guardsMessaging = [...reaches].some(id => MESSAGING.has(t.definition.nodes.find(n => n.id === id)!.type))
        if (!guardsMessaging) continue
        const rejected = t.definition.edges.filter(e => e.source === approval.id && e.sourceHandle === 'rejected')
        expect(rejected.length > 0, `${t.id}/${approval.id} sends messages but a rejection is a dead end`).toBe(true)
        for (const edge of rejected) {
          expect(t.definition.nodes.some(n => n.id === edge.target), `${t.id}/${approval.id} rejects into a missing step`).toBe(true)
        }
      }
    }
  })

  test('every starter survives a failed step — the error port is wired', () => {
    for (const t of STARTER_TEMPLATES) {
      const errorEdges = t.definition.edges.filter(e => e.sourceHandle === 'error')
      expect(errorEdges.length > 0, `${t.id} dies when a step fails`).toBe(true)
      for (const edge of errorEdges) {
        const source = t.definition.nodes.find(n => n.id === edge.source)!
        expect(supportsErrorPort(source.type), `${t.id}/${source.id} cannot expose an error port`).toBe(true)
        expect(source.data.onError, `${t.id}/${source.id} has an error edge but stops on error`).toBe('continue')
        expect(t.definition.nodes.some(n => n.id === edge.target), `${t.id}/${source.id} fails into a missing step`).toBe(true)
      }
    }
  })

  test('a failed AI step lands in front of a person, not a dead run', () => {
    for (const t of STARTER_TEMPLATES) {
      expect(t.definition.nodes.some(n => n.type === 'ai_agent'), `${t.id} has no AI step`).toBe(true)
      const errorTargets = new Set(t.definition.edges.filter(e => e.sourceHandle === 'error').map(e => e.target))
      const humanFallback = [...errorTargets].some(id => t.definition.nodes.find(n => n.id === id)?.type === 'human_approval')
      expect(humanFallback, `${t.id} has no human fallback for a failed step`).toBe(true)
    }
  })

  test('every starter keeps its sample input and its schedule triggers stay off', () => {
    for (const t of STARTER_TEMPLATES) {
      expect(t.sampleInput !== undefined, `${t.id} has no sample input`).toBe(true)
      for (const node of t.definition.nodes.filter(n => n.type === 'schedule_trigger')) {
        expect(node.data.enabled, `${t.id}/${node.id} schedule is on`).toBe(false)
      }
    }
  })

  test('every step runs and every line carries signal on a real run', () => {
    for (const t of STARTER_TEMPLATES) {
      const findings = checkTemplateRuntimeWiring(t.definition)
      expect(findings, `${t.id}: ${findings.join(' | ')}`).toEqual([])
    }
  })
})

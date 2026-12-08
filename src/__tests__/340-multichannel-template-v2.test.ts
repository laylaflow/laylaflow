/**
 * The upgraded multi-channel content template, end to end: a non-empty guard
 * before AI spend, parallel copy + visual per channel merged before review,
 * a two-way approval loop (rejected edges carry reviewer feedback back to
 * the drafting step, capped at 3 revisions), native Data Store persistence
 * (insert "approved" → publish → update "published"), and error ports
 * feeding a Slack failure alert. Validates the full graph with the real DAG
 * validator and walks one rejected-then-approved round trip through the
 * shared loop primitives.
 */
import { describe, expect, test } from 'bun:test'
import { WORKFLOW_TEMPLATES } from '@/lib/workflow-templates'
import { validateWorkflowDAG } from '@/services/dag-validator'
import {
  approvalBranchFromOutput,
  computeLoopReopen,
  loopEdgeIsActive,
  loopReopenAllowed,
  readLoopIteration,
  readLoopMaxIterations,
  withLoopIteration,
} from '@/lib/loop-edges'

const template = WORKFLOW_TEMPLATES.find(item => item.id === 'multi-channel-content-atomization')

const node = (id: string) => template!.definition.nodes.find(candidate => candidate.id === id)
const edgesFrom = (id: string, handle?: string) =>
  template!.definition.edges.filter(edge => edge.source === id && (handle === undefined || edge.sourceHandle === handle))

describe('multi-channel template — guardrail and structure', () => {
  test('exists and passes the real DAG validator (loop edges included)', () => {
    expect(template).toBeDefined()
    const result = validateWorkflowDAG(template!.definition, { allowIncompleteConfig: true })
    expect(result.errors).toEqual([])
    expect(result.isValid).toBe(true)
    expect(result.warnings.some(warning => warning.includes('unreachable'))).toBe(false)
  })

  test('a non-empty guard condition sits between the trigger and the AI spend', () => {
    const guard = node('guard')
    expect(guard?.type).toBe('condition')
    const expression = String(guard?.data.condition)
    expect(expression).toContain('$[')
    expect(expression).toContain('transcript')
    expect(template!.definition.edges.some(edge => edge.source === 'webhook' && edge.target === 'guard')).toBe(true)
    expect(template!.definition.edges.some(edge => edge.source === 'guard' && edge.target === 'ai-extract' && edge.sourceHandle === 'true')).toBe(true)
    // The false branch is intentionally quiet (no downstream spend either way).
    expect(edgesFrom('guard', 'false')).toHaveLength(0)
  })

  test('extracts insights and retrieves the brand voice before routing', () => {
    expect(node('ai-extract')?.type).toBe('ai_agent')
    expect(node('voice')?.type).toBe('rag_query')
    expect(node('voice')?.data.tags).toContain('brand-voice')
    expect(template!.definition.edges.some(edge => edge.source === 'ai-extract' && edge.target === 'voice')).toBe(true)
    expect(template!.definition.edges.some(edge => edge.source === 'voice' && edge.target === 'router')).toBe(true)
  })
})

describe('multi-channel template — parallel copy + media and the approval loop', () => {
  test('each channel drafts copy and fetches a visual in parallel, merged before review', () => {
    for (const [draft, visual, merge] of [['linkedin', 'visual-li', 'merge-li'], ['twitter', 'visual-x', 'merge-x'], ['email-digest', 'visual-em', 'merge-em']] as const) {
      expect(node(draft)?.type).toBe('ai_agent')
      expect(node(visual)?.type).toBe('http_request')
      expect(String(node(visual)?.data.method).toUpperCase()).toBe('GET')
      expect(node(merge)?.type).toBe('merge')
      expect(node(merge)?.data.mode).toBe('merge')
      expect(template!.definition.edges.some(edge => edge.source === draft && edge.target === merge)).toBe(true)
      expect(template!.definition.edges.some(edge => edge.source === visual && edge.target === merge)).toBe(true)
      expect(template!.definition.edges.some(edge => edge.source === merge && edge.target === draft.slice(0, 4) === undefined)).toBe(false)
    }
  })

  test('every approval has exactly two decision outputs: approved → save, rejected → back to the draft, capped at 3', () => {
    for (const [approval, draft, save] of [['approve-li', 'linkedin', 'save-li'], ['approve-x', 'twitter', 'save-x'], ['approve-em', 'email-digest', 'save-em']] as const) {
      const approvalNode = node(approval)
      expect(approvalNode?.type).toBe('human_approval')
      expect(readLoopMaxIterations(approvalNode?.data)).toBe(3)
      const approvedEdges = edgesFrom(approval, 'approved')
      const rejectedEdges = edgesFrom(approval, 'rejected')
      expect(approvedEdges).toHaveLength(1)
      expect(approvedEdges[0].target).toBe(save)
      expect(rejectedEdges).toHaveLength(1)
      expect(rejectedEdges[0].target).toBe(draft)
      // The drafting step reads the reviewer feedback from the approval payload.
      const message = String(node(draft)?.data.userMessage)
      expect(message).toContain(`{{ ${approval}.response.feedback }}`)
    }
  })

  test('the approval message reviews the merged draft (copy + visual)', () => {
    expect(String(node('approve-li')?.data.message)).toContain('{{ merge-li.merged.response }}')
    expect(String(node('approve-x')?.data.message)).toContain('{{ merge-x.merged.response }}')
    expect(String(node('approve-em')?.data.message)).toContain('{{ merge-em.merged.response }}')
  })
})

describe('multi-channel template — Data Store persistence and publishing', () => {
  test('approved posts are inserted with status "approved", published natively, then updated to "published"', () => {
    for (const [save, publish, mark, channel] of [
      ['save-li', 'publish-li', 'mark-li', 'LinkedIn'],
      ['save-x', 'publish-x', 'mark-x', 'X'],
      ['save-em', 'publish-em', 'mark-em', 'email'],
    ] as const) {
      const saveNode = node(save)
      expect(saveNode?.type).toBe('data_store')
      expect(saveNode?.data.operation).toBe('add')
      expect(saveNode?.data.storeName).toBe('Content pipeline')
      const value = saveNode?.data.value as Record<string, unknown>
      expect(value.Status).toBe('approved')
      expect(value.Channel).toBe(channel)
      expect(String(value.Draft)).toContain(`{{ merge-${channel === 'LinkedIn' ? 'li' : channel === 'X' ? 'x' : 'em'}.merged.response }}`)

      const publishNode = node(publish)
      if (channel === 'email') {
        expect(publishNode?.type).toBe('gmail_send')
      } else {
        expect(publishNode?.type).toBe('integration_action')
        expect(publishNode?.data.integration).toBe(channel === 'LinkedIn' ? 'linkedin' : 'x')
      }

      const markNode = node(mark)
      expect(markNode?.type).toBe('data_store')
      expect(markNode?.data.operation).toBe('update')
      expect(String(markNode?.data.key)).toContain(`{{ ${save}.key }}`)
      expect((markNode?.data.value as Record<string, unknown>).Status).toBe('published')
    }
  })

  test('publishing runs only after the approval chain (store feeds publish)', () => {
    for (const [save, publish] of [['save-li', 'publish-li'], ['save-x', 'publish-x'], ['save-em', 'publish-em']] as const) {
      expect(template!.definition.edges.some(edge => edge.source === save && edge.target === publish)).toBe(true)
    }
  })
})

describe('multi-channel template — error ports', () => {
  test('every AI and publishing step routes failures down an error edge to the Slack alert', () => {
    const failureSources = ['ai-extract', 'linkedin', 'twitter', 'email-digest', 'publish-li', 'publish-x', 'publish-em']
    for (const id of failureSources) {
      const source = node(id)!
      expect(source.data.onError).toBe('continue')
      const errorEdges = edgesFrom(id, 'error')
      expect(errorEdges).toHaveLength(1)
      expect(errorEdges[0].target).toBe('notify')
    }
    expect(node('notify')?.type).toBe('slack_message')
  })
})

describe('multi-channel template — rejected-then-approved round trip', () => {
  test('a rejection re-opens the drafting chain under the cap; an approval does not', () => {
    const edges = template!.definition.edges
    const nodes = template!.definition.nodes
    // After the first pass everything through mark-li has resolved.
    const settled = new Set(['webhook', 'guard', 'ai-extract', 'voice', 'router', 'linkedin', 'visual-li', 'merge-li', 'approve-li', 'save-li', 'publish-li', 'mark-li'])
    const approval = node('approve-li')!

    // Round 1 rejection: loop edge active, draft + downstream closure re-open.
    const rejected = { status: 'rejected', response: { decision: 'rejected', feedback: 'Tighten the hook', iteration: 1 } }
    expect(loopEdgeIsActive('rejected', 'human_approval', rejected)).toBe(true)
    const counters = withLoopIteration({}, 'approve-li', 1)
    const cap = readLoopMaxIterations(approval.data)
    expect(loopReopenAllowed(readLoopIteration(counters, 'approve-li'), cap)).toBe(true)
    const plan = computeLoopReopen('linkedin', nodes, edges, settled)!
    expect(plan.reopen[0]).toBe('linkedin')
    expect(plan.reopen).toContain('merge-li')
    expect(plan.reopen).toContain('approve-li')
    expect(plan.reopen).toContain('save-li')
    expect(plan.reopen).toContain('publish-li')
    expect(plan.reopen).toContain('mark-li')
    expect(plan.reopen).not.toContain('webhook')
    expect(plan.reopen).not.toContain('router')

    // Round 3 rejection (cap boundary) still revises; round 4 settles the run.
    expect(loopReopenAllowed(3, cap)).toBe(true)
    expect(loopReopenAllowed(4, cap)).toBe(false)

    // Approval: the rejected loop stays dormant and the approved edge carries on.
    const approved = { status: 'approved', response: { decision: 'approved', feedback: '', iteration: 0 } }
    expect(approvalBranchFromOutput(approved)).toBe('approved')
    expect(loopEdgeIsActive('rejected', 'human_approval', approved)).toBe(false)
    expect(edgesFrom('approve-li', 'approved')[0].target).toBe('save-li')
  })
})

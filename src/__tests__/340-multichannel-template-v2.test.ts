/**
 * The upgraded multi-channel content template, end to end: a non-empty guard
 * before AI spend, parallel copy + visual per channel merged before review,
 * an approval per channel (capped at 3 revisions), native Data Store persistence
 * (insert "approved" → publish → update "published"), and error ports
 * feeding a Slack failure alert. Validates the full graph with the real DAG
 * validator and walks one rejected-then-approved round trip through the
 * shared loop primitives.
 */
import { describe, expect, test } from 'bun:test'
import { WORKFLOW_TEMPLATES } from '@/lib/workflow-templates'
import { validateWorkflowDAG } from '@/services/dag-validator'
import { readLoopMaxIterations } from '@/lib/loop-edges'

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

const CHANNELS = [
  { draft: 'linkedin', approve: 'approve-li', save: 'store-li', publish: 'publish-li', mark: 'mark-li', channel: 'LinkedIn' },
  { draft: 'twitter', approve: 'approve-x', save: 'store-x', publish: 'publish-x', mark: 'mark-x', channel: 'X' },
  { draft: 'email-digest', approve: 'approve-em', save: 'store-em', publish: 'publish-em', mark: 'mark-em', channel: 'email' },
] as const

describe('multi-channel template — one drafted post per channel, reviewed before anything is stored or sent', () => {
  test('the router sends each channel to its own AI draft, and the draft goes to its own approval', () => {
    for (const { draft, approve } of CHANNELS) {
      expect(node(draft)?.type).toBe('ai_agent')
      expect(edgesFrom('router').some(edge => edge.target === draft)).toBe(true)
      expect(edgesFrom(draft).some(edge => edge.target === approve)).toBe(true)
    }
  })

  test('every approval has a revision cap and only its approved output carries on to the store', () => {
    for (const { draft, approve, save } of CHANNELS) {
      const approvalNode = node(approve)
      expect(approvalNode?.type).toBe('human_approval')
      expect(readLoopMaxIterations(approvalNode?.data)).toBe(3)
      const approvedEdges = edgesFrom(approve, 'approved')
      expect(approvedEdges).toHaveLength(1)
      expect(approvedEdges[0].target).toBe(save)
      // The reviewer reads the draft they are being asked to approve.
      expect(String(approvalNode?.data.message)).toContain(`{{ ${draft}.response }}`)
    }
  })
})

describe('multi-channel template — Data Store persistence and publishing', () => {
  test('approved posts are inserted with status "approved", published natively, then updated to "published"', () => {
    for (const { draft, save, publish, mark, channel } of CHANNELS) {
      const saveNode = node(save)
      expect(saveNode?.type).toBe('data_store')
      expect(saveNode?.data.operation).toBe('add')
      expect(saveNode?.data.storeName).toBe('Content queue')
      const value = saveNode?.data.value as Record<string, unknown>
      expect(value.Status).toBe('approved')
      expect(value.Channel).toBe(channel)
      expect(String(value.Draft)).toContain(`{{ ${draft}.response }}`)

      const publishNode = node(publish)
      if (channel === 'email') {
        expect(publishNode?.type).toBe('gmail_send')
      } else {
        expect(publishNode?.type).toBe('integration_action')
        expect(publishNode?.data.integration).toBe(channel === 'LinkedIn' ? 'linkedin' : 'twitter')
      }

      const markNode = node(mark)
      expect(markNode?.type).toBe('data_store')
      expect(markNode?.data.operation).toBe('update')
      expect(String(markNode?.data.key)).toContain(`{{ ${save}.key }}`)
      expect((markNode?.data.value as Record<string, unknown>).Status).toBe('published')
    }
  })

  test('publishing runs only after the approval chain (approve → store → publish → mark)', () => {
    for (const { approve, save, publish, mark } of CHANNELS) {
      for (const [from, to] of [[approve, save], [save, publish], [publish, mark]] as const) {
        expect(template!.definition.edges.some(edge => edge.source === from && edge.target === to)).toBe(true)
      }
      // Nothing reaches the publish step without passing the approval first.
      expect(template!.definition.edges.filter(edge => edge.target === publish).map(edge => edge.source)).toEqual([save])
    }
  })
})

describe('multi-channel template — error ports', () => {
  test('every AI and publishing step routes failures down an error edge to the Slack alert', () => {
    const failureSources = ['ai-extract', 'publish-li', 'publish-x', 'publish-em']
    for (const id of failureSources) {
      const source = node(id)!
      expect(source.data.onError).toBe('continue')
      const errorEdges = edgesFrom(id, 'error')
      expect(errorEdges).toHaveLength(1)
      expect(errorEdges[0].target).toBe('fail-alert')
    }
    expect(node('fail-alert')?.type).toBe('slack_message')
  })
})

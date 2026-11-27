import { describe, expect, test } from 'bun:test'
import type { WorkflowDefinition } from '@/lib/types'
import { applyApprovedSocialCaption, buildDownstreamApprovalActions } from '@/services/approval-actions'

describe('social approval preview metadata', () => {
  test('resolves a LinkedIn caption and media for the reviewer', () => {
    const definition: WorkflowDefinition = {
      nodes: [
        { id: 'approval', type: 'human_approval', position: { x: 0, y: 0 }, data: { label: 'Approve post' } },
        { id: 'post', type: 'integration_action', position: { x: 1, y: 0 }, data: {
          label: 'Post to LinkedIn', integration: 'linkedin', operation: 'post_share',
          accountHandle: '@LaylaFlow',
          input: { text: 'Draft {{ source.caption }}', media_url: 'https://cdn.example.test/post.png' },
        } },
      ],
      edges: [{ id: 'e1', source: 'approval', target: 'post' }],
      variables: [],
    }
    const actions = buildDownstreamApprovalActions(definition.nodes, definition.edges, 'approval', { source: { caption: 'approved caption' } })
    expect(actions[0].socialPreview).toEqual({
      nodeId: 'post',
      platform: 'linkedin',
      accountHandle: '@LaylaFlow',
      caption: 'Draft approved caption',
      mediaUrl: 'https://cdn.example.test/post.png',
      maxChars: 3000,
      aspectRatioValid: false,
    })
  })

  test('normalizes Twitter to X and uses the X character limit', () => {
    const definition: WorkflowDefinition = {
      nodes: [
        { id: 'approval', type: 'human_approval', position: { x: 0, y: 0 }, data: {} },
        { id: 'post', type: 'integration_action', position: { x: 1, y: 0 }, data: {
          integration: 'twitter', operation: 'create_post', input: { text: 'A short post' },
        } },
      ],
      edges: [{ id: 'e1', source: 'approval', target: 'post' }],
      variables: [],
    }
    const preview = buildDownstreamApprovalActions(definition.nodes, definition.edges, 'approval', {})[0].socialPreview
    expect(preview?.platform).toBe('x')
    expect(preview?.maxChars).toBe(280)
    expect(preview?.caption).toBe('A short post')
  })

  test('does not create a social preview for non-social integrations', () => {
    const definition: WorkflowDefinition = {
      nodes: [
        { id: 'approval', type: 'human_approval', position: { x: 0, y: 0 }, data: {} },
        { id: 'send', type: 'integration_action', position: { x: 1, y: 0 }, data: {
          integration: 'slack', operation: 'send_message', input: { text: 'Alert' },
        } },
      ],
      edges: [{ id: 'e1', source: 'approval', target: 'send' }],
      variables: [],
    }
    expect(buildDownstreamApprovalActions(definition.nodes, definition.edges, 'approval', {})[0].socialPreview).toBeUndefined()
  })

  test('passes the edited caption into the downstream social node input on resume', () => {
    const definition: WorkflowDefinition = {
      nodes: [
        { id: 'approval', type: 'human_approval', position: { x: 0, y: 0 }, data: {} },
        { id: 'post', type: 'integration_action', position: { x: 1, y: 0 }, data: {
          integration: 'linkedin', operation: 'post_share', input: { text: 'Original AI draft' },
        } },
      ],
      edges: [{ id: 'e1', source: 'approval', target: 'post' }],
      variables: [],
    }
    const resolved = applyApprovedSocialCaption(
      definition.nodes[1],
      { input: { text: 'Original AI draft' } },
      definition.nodes,
      definition.edges,
      { approval: { status: 'approved', response: { caption: 'Human-edited copy' } } },
    )
    expect(resolved.input).toEqual({ text: 'Human-edited copy' })
  })
})

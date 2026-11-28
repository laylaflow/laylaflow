import { describe, expect, it } from 'bun:test'
import { readFileSync } from 'node:fs'
import { testBlockReason, testRetryGuidance } from '@/lib/node-test'
import { isReadOperationKey, isWriteOperationKey } from '@/lib/write-operations'

const appStep = (operation: string) => ({ type: 'integration_action', data: { integration: 'facebook_pages', operation, credentialId: 'cred-1' } })

describe('testing an app step', () => {
  it('runs read-shaped operations live', () => {
    for (const op of ['get_page', 'list_posts', 'search_videos', 'find_user', 'fetch_report']) expect(testBlockReason(appStep(op))).toBeNull()
  })

  it('blocks anything that could publish or change data, including write operations with no write prefix', () => {
    for (const op of ['create_post', 'delete_post', 'send_message', 'publish_media_container', 'reply_to_comment', 'upload_video', 'subscribe_page', 'archive_thing']) {
      expect(testBlockReason(appStep(op))).toContain('only runs in a full workflow run')
    }
  })

  it('leaves an unfinished step to report what is missing', () => {
    expect(testBlockReason({ type: 'integration_action', data: {} })).toBeNull()
  })

  it('classifies Facebook Page publishing, replies and engagement as writes', () => {
    for (const op of ['create_post', 'reply_to_comment', 'publish', 'publish_reel', 'upload_photo', 'upload_video', 'like_post', 'unlike_post']) {
      expect(isWriteOperationKey(op)).toBe(true)
      expect(isReadOperationKey(op)).toBe(false)
    }
  })

  it('classifies only clearly read-shaped keys as reads', () => {
    expect(isReadOperationKey('list_leads')).toBe(true)
    expect(isReadOperationKey('get_and_delete')).toBe(true)
    expect(isReadOperationKey('publish_media')).toBe(false)
    expect(isReadOperationKey('create_post')).toBe(false)
  })

  it('other effectful steps stay blocked', () => {
    expect(testBlockReason({ type: 'gmail_send', data: {} })).toContain('full workflow run')
  })

  it('gives plain next steps for common failures', () => {
    expect(testRetryGuidance(null)).toBeNull()
    expect(testRetryGuidance({ message: 'x', code: 'INTEGRATION_ACTION_CREDENTIAL_REQUIRED' })).toContain('Choose a connection')
    expect(testRetryGuidance({ message: 'x', code: 'OAUTH_REAUTH_REQUIRED' })).toContain('Reconnect')
    expect(testRetryGuidance({ message: 'x', code: 'RATE_LIMITED' })).toContain('limiting requests')
    expect(testRetryGuidance({ message: 'x', code: 'TIMEOUT' })).toContain('too long')
    expect(testRetryGuidance({ message: 'x', code: 'INVALID_INPUT' })).toContain('missing or wrong')
    expect(testRetryGuidance({ message: 'x', retryable: true })).toContain('temporary')
    expect(testRetryGuidance({ message: 'x' })).toContain('fix the step')
  })

  it('the route re-checks the effect on the server, scopes the run to the workflow project and returns a correlation id', () => {
    const route = readFileSync('src/app/api/v1/workflows/[id]/test-node/route.ts', 'utf8')
    expect(route).toContain("classifyNodeSideEffect(resolved).effect !== 'external_read'")
    expect(route).toContain('String(workflow.project_id)')
    expect(route).toContain('correlationId')
  })
})

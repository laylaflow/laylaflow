import { describe, expect, it } from 'bun:test'
import { buildManualHandoffPreview } from '@/services/approval-actions'
import { buildManualHandoffEmail, buildPlatformDeepLink, isUnsupportedSocialAction, rewriteUnsupportedSocialActions } from '@/services/manual-handoff'
import type { WorkflowDefinition } from '@/lib/types'

const definition = (platform: string, operation: string, input: Record<string, unknown>): WorkflowDefinition => ({
  nodes: [{ id: 'social-1', type: 'integration_action', position: { x: 0, y: 0 }, data: { label: 'Social action', integration: platform, operation, input } }],
  edges: [], variables: [],
})

describe('manual social hand-off', () => {
  it('routes TikTok DMs and Instagram interactive stickers to a manual node', () => {
    const tiktok = rewriteUnsupportedSocialActions(definition('tiktok', 'send_dm', { to: '@creator', text: 'Hello there' }), {})
    expect(tiktok.nodes[0].type).toBe('manual_handoff')
    expect(tiktok.nodes[0].data.recipient).toBe('@creator')
    expect(tiktok.nodes[0].data.caption).toBe('Hello there')
    const instagram = rewriteUnsupportedSocialActions(definition('instagram', 'create_poll_sticker', { question: 'Which one?', options: ['A', 'B'] }), {})
    expect(instagram.nodes[0].type).toBe('manual_handoff')
    expect(String(instagram.nodes[0].data.instructions)).toContain('Which one?')
  })

  it('leaves supported social publishing operations unchanged', () => {
    const result = rewriteUnsupportedSocialActions(definition('instagram', 'publish_media_container', { caption: 'Launch' }), {})
    expect(result.nodes[0].type).toBe('integration_action')
    expect(isUnsupportedSocialAction('instagram', 'publish_media_container')).toBe(false)
  })

  it('builds platform-specific mobile deep links', () => {
    expect(buildPlatformDeepLink('tiktok')).toBe('tiktok://')
    expect(buildPlatformDeepLink('instagram')).toBe('instagram://')
    expect(buildPlatformDeepLink('twitter')).toBe('twitter://')
  })

  it('creates a hand-off preview with resolved copy and media', () => {
    const node = { id: 'handoff-1', type: 'manual_handoff', position: { x: 0, y: 0 }, data: { platform: 'instagram', action: 'Add poll sticker', caption: 'Draft text', mediaUrl: 'https://media.example.com/post.jpg', recipient: '@brand', instructions: 'Use two options' } }
    const preview = buildManualHandoffPreview(node as never, {})
    expect(preview.caption).toBe('Draft text')
    expect(preview.mediaUrl).toBe('https://media.example.com/post.jpg')
    expect(preview.deepLink).toBe('instagram://')
    expect(preview.recipient).toBe('@brand')
  })

  it('emails the text and authenticated one-time approval link with escaped HTML', () => {
    const email = buildManualHandoffEmail({
      to: 'owner@example.com', platform: 'instagram', action: 'Add poll sticker', recipient: '@brand',
      instructions: 'Use <two> options', accountHandle: '@brand', caption: '<script>not code</script>',
      mediaUrl: 'https://media.example.com/post.jpg', deepLink: 'instagram://',
      approvalUrl: 'https://laylaflow.com/app?handoff=apr-01234567-89ab-cdef-0123-456789abcdef', expiresMinutes: 1440,
    })
    expect(email.text).toContain('not code')
    expect(email.text).toContain('https://laylaflow.com/app?handoff=')
    expect(email.html).toContain('&lt;script&gt;')
    expect(email.html).not.toContain('<script>')
  })
})

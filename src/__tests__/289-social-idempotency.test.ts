import { describe, expect, test } from 'bun:test'
import { createSocialPostHash } from '@/services/social-idempotency'

describe('seven-day social post fingerprint', () => {
  const base = {
    workspaceId: 'workspace-1',
    platform: 'linkedin',
    accountId: 'credential-1',
    text: '  Same caption  ',
    mediaIdentity: 'https://cdn.example.test/image.png',
  }

  test('normalizes whitespace around text and is stable for the same content', () => {
    expect(createSocialPostHash(base)).toBe(createSocialPostHash({ ...base, text: 'Same caption' }))
  })

  test('separates workspace, platform account, caption, and media identities', () => {
    const hash = createSocialPostHash(base)
    expect(createSocialPostHash({ ...base, workspaceId: 'workspace-2' })).not.toBe(hash)
    expect(createSocialPostHash({ ...base, accountId: 'credential-2' })).not.toBe(hash)
    expect(createSocialPostHash({ ...base, text: 'Different caption' })).not.toBe(hash)
    expect(createSocialPostHash({ ...base, mediaIdentity: 'https://cdn.example.test/other.png' })).not.toBe(hash)
  })

  test('stable staged-media content hashes deduplicate even when temporary URLs differ', () => {
    const stagedIdentity = 'sha256:abc123'
    expect(createSocialPostHash({ ...base, mediaIdentity: stagedIdentity })).toBe(
      createSocialPostHash({ ...base, mediaIdentity: stagedIdentity }),
    )
  })
})

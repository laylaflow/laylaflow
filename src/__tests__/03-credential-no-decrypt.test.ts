/**
 * §17 Test 3: Credentials Are Never Exposed in Plaintext
 *
 * AUDIT-008 fix: the previous version of this file only re-implemented the
 * one-line object-destructuring the GET route uses to drop `encrypted_data`
 * from its response — a trivial piece of glue code, not the actual
 * security-relevant logic. This version instead imports and exercises the
 * real encryption module (src/services/credential-vault.ts) that the
 * `encrypted_data` field is built from, plus the real `verifyOrgAccess`
 * used to fetch it, which together are what actually matters: that stored
 * credential data is genuinely encrypted (not just hidden by a response
 * shape) and that tampering with the ciphertext is detected.
 */
import { describe, it, expect, beforeEach } from 'bun:test'
import { encryptCredential, decryptCredentialAsync } from '@/services/credential-vault'
import { supabaseAdmin, TABLES } from '@/lib/db'
import { verifyOrgAccess } from '@/lib/api-handler'
import { createFakeSupabaseFrom, type FakeRow } from './supabase-mock'

describe('Credential encryption (real credential-vault.ts)', () => {
  const secretPayload = { apiKey: 'sk-live-super-secret-value', accountId: 'acct_123' }

  it('never stores the plaintext value inside the ciphertext string', () => {
    const encrypted = encryptCredential(secretPayload)
    expect(encrypted).not.toContain('sk-live-super-secret-value')
    expect(encrypted).not.toContain('acct_123')
  })

  it('round-trips: decrypting what was encrypted returns the original data', async () => {
    const encrypted = encryptCredential(secretPayload)
    const decrypted = await decryptCredentialAsync(encrypted)
    expect(decrypted).toEqual(secretPayload)
  })

  it('produces a different ciphertext each time (random IV per encryption)', () => {
    const a = encryptCredential(secretPayload)
    const b = encryptCredential(secretPayload)
    expect(a).not.toBe(b)
  })

  it('rejects a tampered ciphertext instead of silently returning wrong data', async () => {
    const encrypted = encryptCredential(secretPayload)
    const [iv, authTag, cipherHex] = encrypted.split(':')
    // Flip the last byte of the ciphertext.
    const tamperedHex = cipherHex.slice(0, -2) + (cipherHex.slice(-2) === '00' ? '01' : '00')
    const tampered = `${iv}:${authTag}:${tamperedHex}`

    await expect(decryptCredentialAsync(tampered)).rejects.toThrow()
  })

  it('rejects a malformed encrypted_data string', async () => {
    await expect(decryptCredentialAsync('not-the-right-format')).rejects.toThrow(
      'Invalid encrypted data format',
    )
  })
})

describe('Credential access control (real verifyOrgAccess — same guard the GET/DELETE routes call)', () => {
  const rowsByTable: Record<string, FakeRow[]> = {}

  beforeEach(() => {
    for (const key of Object.keys(rowsByTable)) delete rowsByTable[key]
    rowsByTable[TABLES.credentials] = [
      {
        id: 'cred-1',
        project_id: 'proj-1',
        name: 'Slack OAuth',
        encrypted_data: encryptCredential({ token: 'xoxb-real-secret' }),
        projects: { org_id: 'org-123' },
      },
    ]
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    ;(supabaseAdmin as any).from = createFakeSupabaseFrom(rowsByTable)
  })

  it('returns the full row (including encrypted_data) to the org that owns it — stripping is the route\'s job, not the DB layer\'s', async () => {
    const resource = await verifyOrgAccess(TABLES.credentials, 'cred-1', 'org-123')
    expect(resource).not.toBeNull()
    expect(resource).toHaveProperty('encrypted_data')

    // Mirrors the one-line shaping the real GET handler applies
    // (src/app/api/v1/credentials/[id]/route.ts) before returning to the client.
    const { encrypted_data: _omitted, ...safeForClient } = resource as Record<string, unknown>
    expect(safeForClient).not.toHaveProperty('encrypted_data')
    expect(safeForClient.name).toBe('Slack OAuth')
  })

  it('denies access entirely to a caller from a different org (no data returned at all)', async () => {
    const resource = await verifyOrgAccess(TABLES.credentials, 'cred-1', 'org-OTHER')
    expect(resource).toBeNull()
  })
})

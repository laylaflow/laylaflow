import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { supabaseAdmin, TABLES } from '@/lib/db'
import { formUnlockCookieOptions, isSecureTransport, verifyFormPasscode } from '@/lib/form-passcode'
import { getFormPasscodeStatusForOrg, setFormPasscodeForOrg } from '@/services/form-passcodes'
import { createFakeSupabaseFrom, type FakeRow } from './supabase-mock'

type PasscodeRow = { webhook_id: string; salt: string; hash: string; updated_at: string }

/**
 * Fake for the form_passcodes table, which needs upsert and delete. Other tables go to the shared fake.
 * failWrites makes every upsert or delete return a database error.
 */
function passcodeTableFake(baseFrom: (table: string) => any, store: PasscodeRow[], failWrites = false) {
  return (table: string) => {
    if (table !== 'form_passcodes') return baseFrom(table)
    let mode: 'select' | 'upsert' | 'delete' = 'select'
    let filter: string | null = null
    let pending: PasscodeRow | null = null
    const builder = {
      select() { return builder },
      eq(field: string, value: unknown) { if (field === 'webhook_id') filter = String(value); return builder },
      async maybeSingle() {
        const row = store.find(r => r.webhook_id === filter) ?? null
        return { data: row, error: null }
      },
      upsert(row: PasscodeRow) { mode = 'upsert'; pending = row; return builder },
      delete() { mode = 'delete'; return builder },
      then(resolve: (value: { error: Error | null }) => void) {
        if (failWrites) return resolve({ error: new Error('database unavailable') })
        if (mode === 'upsert' && pending) {
          const index = store.findIndex(r => r.webhook_id === pending!.webhook_id)
          if (index >= 0) store[index] = pending
          else store.push(pending)
        }
        if (mode === 'delete') {
          const remaining = store.filter(r => r.webhook_id !== filter)
          store.splice(0, store.length, ...remaining)
        }
        resolve({ error: null })
      },
    }
    return builder
  }
}

describe('form passcode admin', () => {
  const originalFrom = (supabaseAdmin as unknown as { from: unknown }).from
  const ORG = 'org-a'
  let webhookRows: FakeRow[]
  let passcodes: PasscodeRow[]
  let failWrites: boolean

  beforeEach(() => {
    passcodes = []
    failWrites = false
    webhookRows = [
      { id: 'wh-a', path: 'client-intake', is_active: true, projects: { org_id: ORG } },
      { id: 'wh-other-org', path: 'their-intake', is_active: true, projects: { org_id: 'org-b' } },
      { id: 'wh-inactive', path: 'old-intake', is_active: false, projects: { org_id: ORG } },
    ]
    const base = createFakeSupabaseFrom({ [TABLES.webhooks]: webhookRows })
    ;(supabaseAdmin as unknown as { from: unknown }).from = passcodeTableFake(base, passcodes, false)
  })

  afterEach(() => {
    ;(supabaseAdmin as unknown as { from: unknown }).from = originalFrom
  })

  const useFailingWrites = () => {
    const base = createFakeSupabaseFrom({ [TABLES.webhooks]: webhookRows })
    ;(supabaseAdmin as unknown as { from: unknown }).from = passcodeTableFake(base, passcodes, true)
  }

  test('sets a passcode and stores only a salt and hash, never the passcode', async () => {
    const result = await setFormPasscodeForOrg(ORG, 'client-intake', 'client passcode')
    expect(result).toEqual({ ok: true, configured: true })
    expect(passcodes).toHaveLength(1)
    expect(passcodes[0].webhook_id).toBe('wh-a')
    expect(JSON.stringify(passcodes[0])).not.toContain('client passcode')
    expect(verifyFormPasscode('client passcode', { salt: passcodes[0].salt, hash: passcodes[0].hash })).toBe(true)
  })

  test('the status check reports configured without returning the passcode', async () => {
    await setFormPasscodeForOrg(ORG, 'client-intake', 'client passcode')
    const status = await getFormPasscodeStatusForOrg(ORG, 'client-intake')
    expect(status).toEqual({ ok: true, configured: true })
    expect(JSON.stringify(status)).not.toContain('client passcode')
  })

  test('rotating replaces the salt and hash, so the old passcode stops working', async () => {
    await setFormPasscodeForOrg(ORG, 'client-intake', 'first passcode')
    const before = { ...passcodes[0] }
    await setFormPasscodeForOrg(ORG, 'client-intake', 'second passcode')
    expect(passcodes).toHaveLength(1)
    expect(passcodes[0].salt).not.toBe(before.salt)
    expect(verifyFormPasscode('second passcode', { salt: passcodes[0].salt, hash: passcodes[0].hash })).toBe(true)
    expect(verifyFormPasscode('first passcode', { salt: passcodes[0].salt, hash: passcodes[0].hash })).toBe(false)
  })

  test('passing null removes the passcode and the form reads as unprotected', async () => {
    await setFormPasscodeForOrg(ORG, 'client-intake', 'client passcode')
    const removed = await setFormPasscodeForOrg(ORG, 'client-intake', null)
    expect(removed).toEqual({ ok: true, configured: false })
    expect(passcodes).toHaveLength(0)
    expect(await getFormPasscodeStatusForOrg(ORG, 'client-intake')).toEqual({ ok: true, configured: false })
  })

  test('refuses a passcode that is too short and writes nothing', async () => {
    const result = await setFormPasscodeForOrg(ORG, 'client-intake', 'short')
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.status).toBe(400)
    expect(passcodes).toHaveLength(0)
  })

  test('treats another organization\'s form as not found and writes nothing', async () => {
    const set = await setFormPasscodeForOrg(ORG, 'their-intake', 'client passcode')
    expect(set).toMatchObject({ ok: false, status: 404 })
    const status = await getFormPasscodeStatusForOrg(ORG, 'their-intake')
    expect(status).toMatchObject({ ok: false, status: 404 })
    expect(passcodes).toHaveLength(0)
  })

  test('treats an inactive form as not found', async () => {
    const result = await setFormPasscodeForOrg(ORG, 'old-intake', 'client passcode')
    expect(result).toMatchObject({ ok: false, status: 404 })
    expect(passcodes).toHaveLength(0)
  })

  test('a failed write reports a server error and never claims the passcode was saved', async () => {
    useFailingWrites()
    const set = await setFormPasscodeForOrg(ORG, 'client-intake', 'client passcode')
    expect(set).toEqual({ ok: false, status: 500, message: 'Could not save the passcode' })
    const removed = await setFormPasscodeForOrg(ORG, 'client-intake', null)
    expect(removed).toMatchObject({ ok: false, status: 500 })
  })
})

describe('unlock cookie transport and attributes', () => {
  test('HTTPS requests are secure, directly or through a proxy', () => {
    expect(isSecureTransport('https:', null)).toBe(true)
    expect(isSecureTransport('http:', 'https')).toBe(true)
    expect(isSecureTransport('http:', 'https, http')).toBe(true)
    expect(isSecureTransport('http:', 'http')).toBe(false)
    expect(isSecureTransport('http:', null)).toBe(false)
  })

  test('over HTTPS the cookie is HttpOnly, Secure, SameSite=None and lasts 24 hours', () => {
    expect(formUnlockCookieOptions(true)).toEqual({
      httpOnly: true, secure: true, sameSite: 'none', path: '/', maxAge: 24 * 60 * 60,
    })
  })

  test('over plain HTTP (local development) it falls back to Secure off and SameSite=Lax', () => {
    expect(formUnlockCookieOptions(false)).toEqual({
      httpOnly: true, secure: false, sameSite: 'lax', path: '/', maxAge: 24 * 60 * 60,
    })
  })
})

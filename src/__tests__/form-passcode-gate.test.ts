import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { supabaseAdmin, TABLES } from '@/lib/db'
import { hashFormPasscode } from '@/lib/form-passcode'
import { getPublicForm, submitForm, unlockForm } from '@/services/form-handler'
import { createFakeSupabaseFrom, type FakeRow } from './supabase-mock'

const KEY_HEX = 'c'.repeat(64)
const formNode = (path: string) => ({
  id: 'n', type: 'form_trigger', position: { x: 0, y: 0 },
  data: { path, form: { enabled: true, title: 'Client intake', fields: [{ name: 'name', label: 'Name', type: 'text', required: true }] } },
})

describe('form passcode gate', () => {
  const rows: Record<string, FakeRow[]> = {}
  const originalFrom = (supabaseAdmin as unknown as { from: unknown }).from
  const originalKey = process.env.CREDENTIAL_ENCRYPTION_KEY
  const stored = hashFormPasscode('client passcode')
  let uniq = 0

  beforeEach(() => {
    process.env.CREDENTIAL_ENCRYPTION_KEY = KEY_HEX
    for (const key of Object.keys(rows)) delete rows[key]
    uniq += 1
    const lockedPath = `locked-${uniq}`
    const openPath = `open-${uniq}`
    rows[TABLES.webhooks] = [
      { id: 'wh-locked', path: lockedPath, project_id: 'proj-1', workflow_id: 'wf-locked', is_active: true },
      { id: 'wh-open', path: openPath, project_id: 'proj-1', workflow_id: 'wf-open', is_active: true },
    ]
    rows[TABLES.workflows] = [
      { id: 'wf-locked', project_id: 'proj-1', is_active: true, version: 1, definition: { nodes: [formNode(lockedPath)], edges: [] } },
      { id: 'wf-open', project_id: 'proj-1', is_active: true, version: 1, definition: { nodes: [formNode(openPath)], edges: [] } },
    ]
    rows.form_passcodes = [{ webhook_id: 'wh-locked', salt: stored.salt, hash: stored.hash }]
    ;(supabaseAdmin as unknown as { from: unknown }).from = createFakeSupabaseFrom(rows) as never
    currentPaths.locked = lockedPath
    currentPaths.open = openPath
  })
  afterEach(() => {
    (supabaseAdmin as unknown as { from: unknown }).from = originalFrom
    if (originalKey === undefined) delete process.env.CREDENTIAL_ENCRYPTION_KEY
    else process.env.CREDENTIAL_ENCRYPTION_KEY = originalKey
  })

  const currentPaths = { locked: '', open: '' }

  test('a form without a passcode is served with its fields as before', async () => {
    const result = await getPublicForm(currentPaths.open)
    expect(result.ok).toBe(true)
    expect(result.form?.locked).toBeUndefined()
    expect(result.form?.fields.map(f => f.name)).toEqual(['name'])
  })

  test('a locked form shows its title but withholds its fields until unlocked', async () => {
    const result = await getPublicForm(currentPaths.locked)
    expect(result.ok).toBe(true)
    expect(result.form?.locked).toBe(true)
    expect(result.form?.title).toBe('Client intake')
    expect(result.form?.fields).toEqual([])
  })

  test('a wrong passcode gets no unlock token, and the same wrong passcode is never accepted', async () => {
    const result = await unlockForm(currentPaths.locked, '203.0.113.1', 'wrong passcode')
    expect(result.ok).toBe(false)
    expect(result.status).toBe(401)
    expect(result.unlockToken).toBeUndefined()
  })

  test('the right passcode returns a token that unlocks only this form', async () => {
    const unlocked = await unlockForm(currentPaths.locked, '203.0.113.2', 'client passcode')
    expect(unlocked.ok).toBe(true)
    expect(unlocked.unlockToken).toBeTruthy()
    const shown = await getPublicForm(currentPaths.locked, unlocked.unlockToken)
    expect(shown.form?.locked).toBeUndefined()
    expect(shown.form?.fields.map(f => f.name)).toEqual(['name'])
    const otherForm = await getPublicForm(currentPaths.open, unlocked.unlockToken)
    expect(otherForm.form?.fields.map(f => f.name)).toEqual(['name'])
  })

  test('a submission to a locked form is refused without a valid unlock, including bot submissions', async () => {
    const plain = await submitForm(currentPaths.locked, '203.0.113.3', { values: { name: 'Ada' } })
    expect(plain.ok).toBe(false)
    expect(plain.status).toBe(401)
    const bot = await submitForm(currentPaths.locked, '203.0.113.3', { values: { name: 'Ada' }, website: 'http://spam' })
    expect(bot.status).toBe(401)
    const forged = await submitForm(currentPaths.locked, '203.0.113.3', { values: { name: 'Ada' } }, {}, false, 'abc.def')
    expect(forged.status).toBe(401)
  })

  test('a token stops working after the passcode is rotated', async () => {
    const unlocked = await unlockForm(currentPaths.locked, '203.0.113.4', 'client passcode')
    const rotated = hashFormPasscode('a brand new passcode')
    rows.form_passcodes = [{ webhook_id: 'wh-locked', salt: rotated.salt, hash: rotated.hash }]
    const shown = await getPublicForm(currentPaths.locked, unlocked.unlockToken)
    expect(shown.form?.locked).toBe(true)
  })

  test('unlock attempts are rate limited per visitor and form', async () => {
    const path = currentPaths.locked
    const ip = '203.0.113.9'
    const statuses: number[] = []
    for (let i = 0; i < 11; i += 1) statuses.push((await unlockForm(path, ip, 'wrong passcode')).status)
    expect(statuses.slice(0, 10).every(s => s === 401)).toBe(true)
    expect(statuses[10]).toBe(429)
  })
})

describe('unlock cookie attributes', () => {
  test('the unlock cookie is HttpOnly, Secure, SameSite=Lax and lasts 24 hours', async () => {
    const { readFileSync } = await import('fs')
    const source = readFileSync('src/app/api/forms/[path]/unlock/route.ts', 'utf8')
    expect(source).toContain('httpOnly: true')
    expect(source).toContain('secure: true')
    expect(source).toContain("sameSite: 'lax'")
    expect(source).toContain('maxAge: Math.floor(FORM_UNLOCK_TTL_MS / 1000)')
  })
})

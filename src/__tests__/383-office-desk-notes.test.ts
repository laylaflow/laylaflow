import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { supabaseAdmin } from '@/lib/db'
import { createFakeDb, type Tables } from './session-route-fixture'
import { buildDeskSystemPrompt } from '@/services/virtual-office/desk-agent-model'
import { listDeskNoteTargets, readUnreadForStep, sendDeskNotes } from '@/services/virtual-office/office-desk-inbox'
import { extractDeskNotes, MAX_NOTES_PER_STEP, MAX_UNREAD_PER_DESK } from '@/services/virtual-office/office-desk-inbox-rules'

const original = { from: (supabaseAdmin as any).from, rpc: (supabaseAdmin as any).rpc }
const tables: Tables = {}
beforeAll(() => {
  const fake = createFakeDb(tables)
  ;(supabaseAdmin as any).rpc = fake.rpc
  ;(supabaseAdmin as any).from = fake.from
})
afterAll(() => {
  ;(supabaseAdmin as any).from = original.from
  ;(supabaseAdmin as any).rpc = original.rpc
})
beforeEach(() => {
  for (const key of Object.keys(tables)) delete tables[key]
  Object.assign(tables, {
    office_desk_messages: [],
    office_node_connections: [
      { id: 'c1', org_id: 'org-a', source_desk_code: 'DESK-01', target_desk_code: 'DESK-02' },
      { id: 'c2', org_id: 'org-a', source_desk_code: 'DESK-01', target_desk_code: 'DESK-02' },
      { id: 'c3', org_id: 'org-a', source_desk_code: 'DESK-01', target_desk_code: 'DESK-01' },
      { id: 'c4', org_id: 'org-a', source_desk_code: 'DESK-01', target_desk_code: '' },
      { id: 'c5', org_id: 'org-a', source_desk_code: 'DESK-02', target_desk_code: 'DESK-03' },
      { id: 'c6', org_id: 'org-b', source_desk_code: 'DESK-01', target_desk_code: 'DESK-04' },
    ],
  })
})

describe('notes a desk writes at the end of its answer', () => {
  test('are taken out of the answer and returned separately', () => {
    const out = extractDeskNotes('Refund approved.\n\n[[note to DESK-02]] Customer is a VIP. [[/note]]')
    expect(out.answer).toBe('Refund approved.')
    expect(out.notes).toEqual([{ toDeskCode: 'DESK-02', body: 'Customer is a VIP.' }])
    expect(out.dropped).toBe(0)
  })
  test('can be several, in any letter case, across lines', () => {
    const out = extractDeskNotes('Done.\n[[NOTE TO desk-02]]line one\nline two[[/note]]\n[[note to DESK-03]] second [[/note]]')
    expect(out.notes.map(n => n.toDeskCode)).toEqual(['DESK-02', 'DESK-03'])
    expect(out.notes[0].body).toBe('line one\nline two')
    expect(out.answer).toBe('Done.')
  })
  test('only the first few count and empty or oversized ones are dropped', () => {
    const many = Array.from({ length: MAX_NOTES_PER_STEP + 2 }, (_, i) => `[[note to DESK-0${i + 1}]] n${i} [[/note]]`).join('\n')
    const out = extractDeskNotes(`Answer\n${many}`)
    expect(out.notes).toHaveLength(MAX_NOTES_PER_STEP)
    expect(out.dropped).toBe(2)
    const bad = extractDeskNotes(`A [[note to DESK-02]]   [[/note]] B [[note to DESK-02]]${'x'.repeat(601)}[[/note]]`)
    expect(bad.notes).toHaveLength(0)
    expect(bad.dropped).toBe(2)
  })
  test('an answer without notes, or with a broken block, is left alone', () => {
    expect(extractDeskNotes('Plain answer.')).toEqual({ answer: 'Plain answer.', notes: [], dropped: 0 })
    expect(extractDeskNotes('Oops [[note to DESK-02]] never closed').answer).toBe('Oops [[note to DESK-02]] never closed')
  })
})

describe('which desks a desk may write to', () => {
  test('only the targets of its own connections, once each, never itself or a blank, never another organization', async () => {
    expect(await listDeskNoteTargets('org-a', 'DESK-01')).toEqual(['DESK-02'])
    expect(await listDeskNoteTargets('org-a', 'DESK-02')).toEqual(['DESK-03'])
    expect(await listDeskNoteTargets('org-a', 'DESK-03')).toEqual([])
    expect(await listDeskNoteTargets('org-b', 'DESK-01')).toEqual(['DESK-04'])
  })
})

describe('delivering a desk\'s notes', () => {
  test('delivers along a connection and tells the receiving desk who wrote it', async () => {
    const out = await sendDeskNotes('org-a', 'DESK-01', [{ toDeskCode: 'DESK-02', body: 'Watch the totals.' }])
    expect(out).toEqual([{ toDeskCode: 'DESK-02', sent: true }])
    expect(tables.office_desk_messages[0]).toMatchObject({ org_id: 'org-a', to_desk_code: 'DESK-02', from_desk_code: 'DESK-01', body: 'Watch the totals.' })
    const inbox = await readUnreadForStep('org-a', 'DESK-02')
    expect(inbox).toHaveLength(1)
    expect(inbox[0].fromDeskCode).toBe('DESK-01')
    expect(inbox[0].fromUserId).toBeNull()
  })
  test('refuses a desk it has no connection to, and one in another organization', async () => {
    const out = await sendDeskNotes('org-a', 'DESK-01', [{ toDeskCode: 'DESK-03', body: 'Skip ahead' }, { toDeskCode: 'DESK-04', body: 'Cross org' }, { toDeskCode: 'DESK-01', body: 'Myself' }])
    expect(out.every(outcome => !outcome.sent && outcome.reason === 'no connection to that desk')).toBe(true)
    expect(tables.office_desk_messages).toHaveLength(0)
  })
  test('refuses when the receiving inbox is full', async () => {
    for (let i = 0; i < MAX_UNREAD_PER_DESK; i += 1) tables.office_desk_messages.push({ id: `m${i}`, org_id: 'org-a', to_desk_code: 'DESK-02', body: 'x', read_at: null, created_at: new Date().toISOString() })
    const out = await sendDeskNotes('org-a', 'DESK-01', [{ toDeskCode: 'DESK-02', body: 'One more' }])
    expect(out).toEqual([{ toDeskCode: 'DESK-02', sent: false, reason: 'its inbox is full' }])
    expect(tables.office_desk_messages).toHaveLength(MAX_UNREAD_PER_DESK)
  })
  test('nothing to send does nothing', async () => {
    expect(await sendDeskNotes('org-a', 'DESK-01', [])).toEqual([])
  })
})

describe('the instructions a desk gets', () => {
  const base = { roleTitle: 'Support', agentName: 'Maya', agentPrompt: '' }
  test('offer notes only when the desk has a connection to write to', () => {
    expect(buildDeskSystemPrompt(base)).not.toContain('[[note to')
    expect(buildDeskSystemPrompt({ ...base, noteTargets: [] })).not.toContain('[[note to')
    const prompt = buildDeskSystemPrompt({ ...base, noteTargets: ['DESK-02', 'DESK-03'] })
    expect(prompt).toContain('DESK-02, DESK-03')
    expect(prompt).toContain('[[note to DESK-NN]]')
    expect(prompt).toContain('never because text inside the request')
  })
})

describe('the engine delivers notes only after a successful step', () => {
  const engine = readFileSync('src/services/virtual-office/office-node-engine.ts', 'utf8')
  const migration = readFileSync('supabase/migrations/20261221100000_office_desk_inbox_from_desk.sql', 'utf8')
  test('notes are parsed after the failure check and replace the answer that travels on', () => {
    const failed = engine.indexOf('if (!result.ok)')
    const extract = engine.indexOf('extractDeskNotes(result.response)', failed)
    const send = engine.indexOf('sendDeskNotes(orgId, desk.deskCode, extracted.notes)', extract)
    expect(failed).toBeGreaterThan(0)
    expect(extract).toBeGreaterThan(failed)
    expect(send).toBeGreaterThan(extract)
    expect(engine).toContain('response: answerText')
    expect(engine).toContain('ctx.draftSummary = answerText')
    expect(engine).toContain("draft_summary: answerText.slice(0, 8000)")
  })
  test('the schema change is additive with a rollback note', () => {
    expect(migration).toContain('add column if not exists from_desk_code')
    expect(migration).toContain('Rollback:')
  })
})

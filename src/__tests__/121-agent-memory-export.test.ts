import { describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import path from 'node:path'
import { buildMemoryExport, type MemoryRow } from '@/lib/agent-memory-rows'

const now = new Date('2026-11-13T10:00:00Z')
const row = (over: Partial<MemoryRow> & { id: string }): MemoryRow => ({
  scope: { kind: 'org' }, kind: 'fact', content: `text ${over.id}`, source: 'user', status: 'active',
  createdAt: '2026-11-01T00:00:00Z', expiresAt: null, supersedesId: null, ...over,
})
const parse = (rows: MemoryRow[]) => JSON.parse(buildMemoryExport(rows, now).json) as { exportedAt: string; notes: Array<Record<string, unknown>> }

describe('memory export file', () => {
  test('active notes keep their text, scope, source and dates', () => {
    const { notes } = parse([row({ id: 'a', source: 'agent', expiresAt: '2027-01-01T00:00:00Z' })])
    expect(notes).toEqual([{ id: 'a', scope: { kind: 'org' }, kind: 'fact', source: 'agent', status: 'active', text: 'text a', createdAt: '2026-11-01T00:00:00Z', expiresAt: '2027-01-01T00:00:00Z', replaces: null }])
  })
  test('deleted notes never carry text, even if a stale row still has it', () => {
    const out = buildMemoryExport([row({ id: 'd', status: 'deleted', content: 'SECRET-OLD-TEXT' })], now).json
    expect(out).not.toContain('SECRET-OLD-TEXT')
    expect(parse([row({ id: 'd', status: 'deleted', content: 'x' })]).notes[0]).toMatchObject({ status: 'deleted', text: null })
  })
  test('expired notes are labelled expired and drop their text before the sweep erases it', () => {
    const out = buildMemoryExport([row({ id: 'e', expiresAt: '2026-11-12T00:00:00Z', content: 'EXPIRED-TEXT' })], now)
    expect(out.json).not.toContain('EXPIRED-TEXT')
    expect(JSON.parse(out.json).notes[0]).toMatchObject({ status: 'expired', text: null })
  })
  test('earlier versions keep their link and the file is ordered oldest first', () => {
    const { notes } = parse([
      row({ id: 'new', supersedesId: 'old', createdAt: '2026-11-05T00:00:00Z' }),
      row({ id: 'old', status: 'superseded', createdAt: '2026-11-02T00:00:00Z' }),
    ])
    expect(notes.map(n => n.id)).toEqual(['old', 'new'])
    expect(notes[1]).toMatchObject({ replaces: 'old' })
    expect(notes[0]).toMatchObject({ status: 'superseded', text: 'text old' })
  })
  test('the filename carries the date and an empty list still gives valid JSON', () => {
    const out = buildMemoryExport([], now)
    expect(out.filename).toBe('agent-memory-2026-11-13.json')
    expect(JSON.parse(out.json).notes).toEqual([])
  })
  test('the page offers the download and builds it only from what the server already returned', () => {
    const page = fs.readFileSync(path.join(process.cwd(), 'src/components/settings/agent-memory-page.tsx'), 'utf8')
    expect(page).toContain('data-testid="memory-export"')
    expect(page).toContain('buildMemoryExport(rows, new Date())')
  })
})

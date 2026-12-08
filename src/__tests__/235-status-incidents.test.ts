import { describe, expect, it } from 'bun:test'
import { readFileSync } from 'node:fs'
import { groupIncidents, isIncidentResolved, parseIncidents, loadIncidents, HISTORY_DAYS } from '@/lib/status-incidents'

const NOW = new Date('2026-11-21T12:00:00Z')
const iso = (days: number) => new Date(NOW.getTime() + days * 86_400_000).toISOString()
const inc = (id: string, status: string, days: number, extra: Record<string, unknown> = {}) => ({
  id, title: `Title ${id}`, impact: 'minor', updates: [{ at: iso(days), status, message: 'Message' }], ...extra,
})

describe('parseIncidents', () => {
  it('keeps well formed notices and orders their updates by time', () => {
    const [i] = parseIncidents({ incidents: [{ id: 'a', title: 'A', impact: 'major', updates: [
      { at: iso(-1), status: 'resolved', message: 'Fixed' }, { at: iso(-2), status: 'investigating', message: 'Looking' },
    ] }] })
    expect(i.updates.map(u => u.status)).toEqual(['investigating', 'resolved'])
  })
  it('drops malformed, duplicate and empty entries instead of throwing', () => {
    const list = parseIncidents({ incidents: [
      inc('ok', 'resolved', -1), inc('ok', 'resolved', -1), inc('', 'resolved', -1), inc('x', 'bogus', -1),
      inc('y', 'resolved', -1, { impact: 'huge' }), inc('z', 'resolved', -1, { updates: [] }), null, 'text',
      { id: 'bad-date', title: 'T', impact: 'minor', updates: [{ at: 'not a date', status: 'resolved', message: 'm' }] },
    ] })
    expect(list.map(i => i.id)).toEqual(['ok'])
    expect(parseIncidents(null)).toEqual([])
    expect(parseIncidents({ incidents: 'nope' })).toEqual([])
  })
})

describe('groupIncidents', () => {
  it('puts unresolved notices in active, future maintenance in upcoming, and recent resolved in past', () => {
    const g = groupIncidents(parseIncidents({ incidents: [
      inc('open', 'investigating', -1),
      inc('later', 'scheduled', 3, { impact: 'maintenance' }),
      inc('running', 'in_progress', -0.1, { impact: 'maintenance' }),
      inc('done', 'resolved', -5),
      inc('old', 'resolved', -(HISTORY_DAYS + 1)),
    ] }), NOW)
    expect(g.active.map(i => i.id).sort()).toEqual(['open', 'running'])
    expect(g.upcoming.map(i => i.id)).toEqual(['later'])
    expect(g.past.map(i => i.id)).toEqual(['done'])
    expect(isIncidentResolved(g.past[0])).toBe(true)
  })
})

describe('content/incidents.json', () => {
  it('is valid JSON and every entry passes validation, so a bad edit is caught before it ships', () => {
    const file = JSON.parse(readFileSync('content/incidents.json', 'utf8')) as { incidents: unknown[] }
    expect(Array.isArray(file.incidents)).toBe(true)
    expect(parseIncidents(file).length).toBe(file.incidents.length)
    expect(() => loadIncidents()).not.toThrow()
  })
})

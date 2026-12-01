import { describe, expect, test } from 'bun:test'
import { eventConfigHash, subjectForEvent } from '@/services/virtual-office/office-event-helpers'
import { eventTriggerGap } from '@/lib/office-event-gap'
import { readFileSync } from 'node:fs'

describe('Office app-event trigger', () => {
  test('the config hash changes with the meaning of "new" and not with key order or interval', () => {
    const a = eventConfigHash({ integration: 'gmail', credentialId: 'c1', config: { query: 'x', label: 'y' }, pollIntervalSeconds: 60 })
    expect(eventConfigHash({ integration: 'gmail', credentialId: 'c1', config: { label: 'y', query: 'x' }, pollIntervalSeconds: 900 })).toBe(a)
    expect(eventConfigHash({ integration: 'gmail', credentialId: 'c2', config: { query: 'x', label: 'y' } })).not.toBe(a)
    expect(eventConfigHash({ integration: 'gmail', credentialId: 'c1', config: { query: 'z', label: 'y' } })).not.toBe(a)
  })
  test('a run subject comes from the event, or falls back', () => {
    expect(subjectForEvent('gmail', { subject: '  Invoice   due ' })).toBe('gmail: Invoice due')
    expect(subjectForEvent('rss', { title: 'New post' })).toBe('rss: New post')
    expect(subjectForEvent('slack', { n: 1 })).toBe('New slack event')
    expect(subjectForEvent('x', { text: 'a'.repeat(500) }).length).toBe(200)
  })
  test('the Studio says what is missing', () => {
    expect(eventTriggerGap({ integration: 'gmail', credentialId: '', config: {} })).toMatch(/connection/)
    expect(eventTriggerGap({ integration: 'gmail', credentialId: 'c1', config: {} })).toBeNull()
    expect(eventTriggerGap({ integration: 'rss', credentialId: '', config: { feedUrl: 'http://x' } })).toMatch(/feed URL/)
    expect(eventTriggerGap({ integration: 'rss', credentialId: '', config: { feedUrl: 'https://x.com/f' } })).toBeNull()
  })
  test('the migration, node type and worker are wired together', () => {
    const migration = readFileSync('supabase/migrations/0201_office_event_trigger.sql', 'utf8')
    expect(migration).toContain("'trigger_event'")
    expect(migration).toContain('claim_due_office_event_triggers')
    expect(migration).toContain('for update skip locked')
    expect(migration).toMatch(/grant execute on function public\.claim_due_office_event_triggers\(integer\) to service_role/)
    expect(readFileSync('src/services/execution-worker.ts', 'utf8')).toContain('runDueOfficeEventTriggers()')
    expect(readFileSync('src/services/virtual-office/office-node-engine.ts', 'utf8')).toContain("type === 'trigger_event'")
  })
})

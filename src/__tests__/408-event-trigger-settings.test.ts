import { describe, expect, it } from 'bun:test'
import { readFileSync } from 'node:fs'
import { EVENT_TRIGGER_SETTING_FIELDS, eventTriggerSettingLabel, eventTriggerSettingsGap } from '@/lib/event-trigger-settings'
import { eventTriggerGap } from '@/lib/office-event-gap'

describe('event trigger settings', () => {
  it('lists the settings each app needs, with unique keys per app', () => {
    expect(Object.keys(EVENT_TRIGGER_SETTING_FIELDS).sort()).toEqual(['chargebee', 'dropbox', 'eventbrite', 'google_forms', 'wufoo', 'zoom'])
    for (const fields of Object.values(EVENT_TRIGGER_SETTING_FIELDS)) {
      expect(new Set(fields.map(field => field.key)).size).toBe(fields.length)
      for (const field of fields) expect(field.label.length).toBeGreaterThan(2)
    }
  })

  it('names the first required setting still empty, and nothing for apps without any', () => {
    expect(eventTriggerSettingsGap('google_forms', {})).toBe('Enter the form id.')
    expect(eventTriggerSettingsGap('google_forms', { formId: '   ' })).toBe('Enter the form id.')
    expect(eventTriggerSettingsGap('google_forms', { formId: '1FAIpQLSe' })).toBeNull()
    expect(eventTriggerSettingsGap('wufoo', { subdomain: 'acme' })).toBe('Enter the form hash.')
    expect(eventTriggerSettingsGap('wufoo', { formHash: 'z1x2y3' })).toBeNull()
    expect(eventTriggerSettingsGap('eventbrite', undefined)).toBe('Enter the event id.')
    for (const optional of ['dropbox', 'zoom', 'chargebee']) expect(eventTriggerSettingsGap(optional, {})).toBeNull()
    expect(eventTriggerSettingsGap('gmail', {})).toBeNull()
    expect(eventTriggerSettingsGap(undefined, {})).toBeNull()
  })

  it('the Office form reports a missing required setting after the connection', () => {
    expect(eventTriggerGap({ integration: 'eventbrite', credentialId: '', config: {} })).toMatch(/connection/)
    expect(eventTriggerGap({ integration: 'eventbrite', credentialId: 'c1', config: {} })).toBe('Enter the event id.')
    expect(eventTriggerGap({ integration: 'eventbrite', credentialId: 'c1', config: { eventId: '123456789' } })).toBeNull()
    expect(eventTriggerGap({ integration: 'zoom', credentialId: 'c1', config: {} })).toBeNull()
  })

  it('labels settings for the Office form', () => {
    expect(eventTriggerSettingLabel('formHash')).toBe('Form hash')
    expect(eventTriggerSettingLabel('nope')).toBeUndefined()
  })

  it('the canvas panel and the Office form both render from the shared list', () => {
    expect(readFileSync('src/components/canvas/property-panel.tsx', 'utf8')).toContain('EVENT_TRIGGER_SETTING_FIELDS[eventIntegration]')
    expect(readFileSync('src/components/office/event-trigger-fields.tsx', 'utf8')).toContain('EVENT_TRIGGER_SETTING_FIELDS[value.integration]')
  })
})

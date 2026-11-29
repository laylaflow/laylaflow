import { describe, expect, it } from 'bun:test'
import { readFileSync } from 'node:fs'
import { appChoices, pushRecentApp } from '@/lib/node-picker'
import { groupOperations } from '@/lib/operation-groups'
import type { Integration } from '@/lib/types'

describe('pushRecentApp', () => {
  it('puts the newest first, drops repeats and caps the list', () => {
    expect(pushRecentApp(['a', 'b', 'c'], 'b')).toEqual(['b', 'a', 'c'])
    expect(pushRecentApp(['a', 'b', 'c', 'd', 'e', 'f'], 'z')).toEqual(['z', 'a', 'b', 'c', 'd', 'e'])
    expect(pushRecentApp(['a'], '')).toEqual(['a'])
    expect(pushRecentApp(['a'], 'x'.repeat(101))).toEqual(['a'])
  })
})

describe('picker app view groups', () => {
  const integration = { key: 'instagram', name: 'Instagram', description: '', operations: [
    { key: 'list_media', name: 'List Media', group: 'Media', runtimeAvailable: true },
    { key: 'get_comments', name: 'Get Comments', group: 'Comments', runtimeAvailable: true },
    { key: 'get_media', name: 'Get Media', group: 'Media', runtimeAvailable: true },
    { key: 'hidden', name: 'Hidden', group: 'Media', runtimeAvailable: false },
  ] } as unknown as Integration

  it('carries each operation group onto its choice and drops operations that cannot run', () => {
    const choices = appChoices(integration, 'next')
    expect(choices.map(c => c.group)).toEqual(['Media', 'Comments', 'Media'])
    expect(groupOperations(choices).map(g => [g.group, g.operations.map(o => o.label)])).toEqual([['Media', ['List Media', 'Get Media']], ['Comments', ['Get Comments']]])
  })

  it('apps without groups show a plain list', () => {
    const plain = { ...integration, operations: [{ key: 'x', name: 'X', runtimeAvailable: true }] } as unknown as Integration
    expect(groupOperations(appChoices(plain, 'next'))).toHaveLength(1)
    expect(groupOperations(appChoices(plain, 'next'))[0].group).toBeNull()
  })
})

describe('picker wiring', () => {
  const picker = readFileSync('src/components/canvas/node-picker.tsx', 'utf8')
  const editor = readFileSync('src/components/canvas/canvas-editor.tsx', 'utf8')
  it('remembers recent apps in the browser, safely, and shows them above All apps', () => {
    expect(picker).toContain("RECENT_STORAGE_KEY = 'laylaflow:node-picker:recent:v1'")
    expect(picker).toContain('data-testid="picker-recent"')
    expect(picker).toContain("section === 'all' && recentApps.length > 0")
    expect(picker).toMatch(/try \{ window\.localStorage\.setItem\(RECENT_STORAGE_KEY/)
  })
  it('"/" opens the library only when nothing else is open or being typed in', () => {
    expect(editor).toContain("event.key === '/' && !document.querySelector('[role=\"dialog\"]')")
    expect(editor.indexOf('if (editing) return')).toBeLessThan(editor.indexOf("event.key === '/'"))
  })
})

import { builtInChoices, searchPicker } from '@/lib/node-picker'
import { readFormConfig, validateFormConfig } from '@/lib/form-trigger'

describe('Form submission quick start', () => {
  it('is offered only when choosing what starts the workflow', () => {
    expect(builtInChoices('trigger').map(c => c.label)).toEqual(['Form submission', 'Chat message'])
    expect(builtInChoices('next')).toEqual([])
  })
  it('creates a webhook trigger whose public form is switched on and valid', () => {
    const choice = builtInChoices('trigger')[0]
    expect(choice.type).toBe('webhook_trigger')
    const form = readFormConfig(choice.dataPatch)!
    expect(form.enabled).toBe(true)
    expect(validateFormConfig(form)).toEqual([])
  })
  it('is found by searching for form', () => {
    expect(searchPicker('form', [], 'trigger').builtIn).toHaveLength(1)
    expect(searchPicker('form', [], 'next').builtIn).toHaveLength(0)
  })
  it('shows as a Trigger, not an Action', () => {
    expect(readFileSync('src/components/canvas/node-picker.tsx', 'utf8')).toContain("choice.type.endsWith('_trigger') ? 'Trigger' : 'Action'")
  })
})

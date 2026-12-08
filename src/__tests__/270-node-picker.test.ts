import { describe, expect, it } from 'bun:test'
import { readFileSync } from 'node:fs'
import { PICKER_CATEGORIES, pickerCategoryOf, appChoices, groupNodes, pickerApps, pickerAppsForSection, pickerGroups, searchPicker } from '@/lib/node-picker'
import { resolveCanvasDropConfig } from '@/lib/canvas-graph'
import type { Integration } from '@/lib/types'

const app = (key: string, name: string, ops: string[] = [], extra: Partial<Integration> = {}): Integration => ({
  id: key, key, name, description: '', category: 'messaging' as Integration['category'], logoUrl: '', isActive: true, isPremium: false, triggers: [],
  operations: ops.map(o => ({ key: o, name: o.replace('_', ' '), description: '', inputs: {}, outputs: {} })), ...extra,
})

describe('node picker groups', () => {
  it('starts an empty workflow with trigger-style groups only', () => {
    const ids = pickerGroups('trigger').map(g => g.id)
    expect(ids).toEqual(['trigger', 'apps', 'webhook', 'http', 'ai'])
  })

  it('offers actions, apps, ai, http, logic and transform after the first step', () => {
    expect(pickerGroups('next').map(g => g.id)).toEqual(['action', 'apps', 'ai', 'http', 'logic', 'transform'])
  })

  it('never offers a trigger node in next mode', () => {
    for (const group of pickerGroups('next')) {
      for (const node of groupNodes(group, 'next')) expect(node.editor).not.toBe('trigger')
    }
  })

  it('never offers hidden legacy nodes', () => {
    for (const mode of ['trigger', 'next'] as const) {
      for (const group of pickerGroups(mode)) {
        for (const node of groupNodes(group, mode)) expect(node.hidden).toBeFalsy()
      }
    }
  })

  it('every offered node resolves through the same check a drop uses', () => {
    for (const mode of ['trigger', 'next'] as const) {
      for (const group of pickerGroups(mode)) {
        for (const node of groupNodes(group, mode)) expect(resolveCanvasDropConfig(JSON.stringify({ type: node.type }))).not.toBeNull()
      }
    }
  })
})

describe('node picker apps', () => {
  const apps = [app('slack', 'Slack', ['post_message']), app('shopify', 'Shopify', ['list_orders']), app('nothing', 'Nothing', []), app('off', 'Off', ['x'], { isActive: false })]

  it('lists apps with at least one action, sorted, and skips inactive ones', () => {
    expect(pickerApps(apps, 'next').map(a => a.key)).toEqual(['shopify', 'slack'])
  })

  it('lists only apps that have an event trigger in trigger mode', () => {
    expect(pickerApps(apps, 'trigger').map(a => a.key)).toEqual(['slack'])
  })

  it('filters the app directory into starred, popular and category sections', () => {
    const directory = [
      app('instagram', 'Instagram', ['publish_media'], { category: 'social' }),
      app('facebook_lead_ads', 'Facebook Lead Ads', ['list_leads'], { category: 'social' }),
      app('slack', 'Slack', ['send_message']),
      app('hubspot', 'HubSpot', ['create_contact'], { category: 'crm' }),
    ]
    const all = pickerApps(directory, 'next')
    const keys = (section: Parameters<typeof pickerAppsForSection>[1]) => pickerAppsForSection(all, section, new Set()).map(item => item.key)
    expect(keys('social')).toEqual(['instagram'])
    expect(keys('lead_generation')).toEqual(['facebook_lead_ads'])
    expect(keys('crm')).toEqual(['hubspot'])
    expect(keys('communication')).toEqual(['slack'])
    expect(keys('popular')).toContain('facebook_lead_ads')
    expect(pickerAppsForSection(all, 'starred', new Set(['slack', 'instagram'])).map(item => item.key)).toEqual(['instagram', 'slack'])
  })

  it('offers the nine required categories and puts every app in exactly one', () => {
    expect(PICKER_CATEGORIES.map(category => category.label)).toEqual([
      'Social Media', 'Lead Generation', 'Communication', 'CRM', 'Marketing',
      'Productivity', 'Data and Storage', 'Developer Tools', 'Core Workflow',
    ])
    expect(pickerCategoryOf('facebook_lead_ads', 'social')).toBe('lead_generation')
    expect(pickerCategoryOf('facebook_pages', 'social')).toBe('social')
    expect(pickerCategoryOf('supabase', 'database')).toBe('data_storage')
    expect(pickerCategoryOf('github', 'developer')).toBe('developer')
    expect(pickerCategoryOf('unknown_app', undefined)).toBe('developer')
  })

  it('turns an app action into an integration_action choice with the app and operation preset', () => {
    const [choice] = appChoices(apps[0], 'next')
    expect(choice.type).toBe('integration_action')
    expect(choice.dataPatch).toMatchObject({ integration: 'slack', operation: 'post_message', credentialId: '' })
  })

  it('turns an app trigger into an event_trigger choice with its event', () => {
    const [choice] = appChoices(apps[0], 'trigger')
    expect(choice.type).toBe('event_trigger')
    expect(choice.dataPatch).toMatchObject({ integration: 'slack', event: 'new_message' })
  })

  it('skips operations marked as not runnable', () => {
    const slack = app('slack', 'Slack', ['a', 'b'])
    slack.operations[1].runtimeAvailable = false
    expect(appChoices(slack, 'next').map(c => c.dataPatch.operation)).toEqual(['a'])
  })
})

describe('node picker search', () => {
  const apps = [app('slack', 'Slack', ['post_message']), app('shopify', 'Shopify', ['list_orders'])]

  it('returns nothing for an empty query', () => {
    expect(searchPicker('  ', apps, 'next')).toEqual({ nodes: [], apps: [], choices: [], builtIn: [] })
  })

  it('finds core nodes and apps together', () => {
    const result = searchPicker('s', apps, 'next')
    expect(result.apps.map(a => a.key)).toEqual(['shopify', 'slack'])
    expect(result.nodes.length).toBeGreaterThan(0)
  })

  it('finds provider operations by module name, not only by app name', () => {
    const result = searchPicker('post message', apps, 'next')
    expect(result.choices.map(item => item.choice.label)).toContain('post message')
    expect(result.choices[0]?.appKey).toBe('slack')
  })

  it('does not return actions when choosing a trigger', () => {
    const result = searchPicker('http', apps, 'trigger')
    expect(result.nodes.every(n => n.editor === 'trigger')).toBe(true)
  })

  it('does not return trigger nodes after the first step', () => {
    expect(searchPicker('trigger', apps, 'next').nodes.every(n => n.editor !== 'trigger')).toBe(true)
  })
})

describe('canvas wiring', () => {
  const editor = readFileSync('src/components/canvas/canvas-editor.tsx', 'utf8')

  it('mounts the single picker and no longer mounts the side palette', () => {
    expect(editor).toContain('<NodePicker')
    expect(editor).not.toContain('NodePalette')
  })

  it('opens the picker from a port plus, a connection plus, a dropped connector and the top bar', () => {
    expect(editor).toContain('openAddPicker(true)')
    expect(editor).toContain('OPEN_NODE_PICKER_EVENT')
    expect(editor).toContain('data-testid="add-step"')
  })
})

describe('starting a blank workflow', () => {
  const welcome = readFileSync('src/components/canvas/welcome-modal.tsx', 'utf8')
  const editor = readFileSync('src/components/canvas/canvas-editor.tsx', 'utf8')

  it('opens the picker straight away from Start from scratch', () => {
    const start = welcome.slice(welcome.indexOf('const handleStartFromScratch'), welcome.indexOf('const handleDescribeInWords'))
    expect(start).toContain('OPEN_NODE_PICKER_EVENT')
  })

  it('shows an add-first-step button in the middle of an empty canvas', () => {
    expect(editor).toContain('data-testid="add-first-step"')
    expect(editor).toContain('workflowDefinition.nodes.length === 0')
  })

  it('no longer tells people to use a left palette', () => {
    expect(welcome).not.toMatch(/left palette/i)
  })
})

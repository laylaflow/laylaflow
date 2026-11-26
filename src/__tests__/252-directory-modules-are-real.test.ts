import { describe, expect, it } from 'bun:test'
import { list as listIntegrationManifests } from '@/services/connector-sdk'
import { listConnectors } from '@/services/connectors/registry'
import { EVENT_TRIGGER_INTEGRATION_OPTIONS } from '@/lib/event-trigger-options'

// Every module the app directory can show must be backed by runtime code.
describe('app directory only offers real modules', () => {
  const runtime = new Map(listConnectors().map(connector => [connector.key, connector]))
  const manifests = listIntegrationManifests()

  // These run through dedicated workflow nodes, not the connector registry.
  const INLINE = new Set(['slack.send_message', 'openai.chat_completion', 'http_request.request', 'anthropic.message'])

  it('every directory action exists in the connector runtime', () => {
    const missing: string[] = []
    for (const manifest of manifests) {
      for (const operation of manifest.operations) {
        if (operation.runtimeAvailable === false) continue
        const id = `${manifest.key}.${operation.key}`
        if (!runtime.get(manifest.key)?.operations[operation.key] && !INLINE.has(id)) missing.push(id)
      }
    }
    expect(missing).toEqual([])
  })

  it('every directory trigger is declared in the catalogue', () => {
    const missing = EVENT_TRIGGER_INTEGRATION_OPTIONS
      .filter(option => !manifests.find(manifest => manifest.key === option.id)?.triggers.some(trigger => trigger.key === option.event))
      .map(option => `${option.id}.${option.event}`)
    expect(missing).toEqual([])
  })

  it('Lead Ads is Lead Generation and the social apps are Social Media', () => {
    const category = (key: string) => manifests.find(manifest => manifest.key === key)?.category
    expect(category('facebook_lead_ads')).toBe('lead_generation')
    for (const key of ['facebook_pages', 'instagram', 'tiktok', 'linkedin', 'x', 'youtube', 'pinterest', 'threads']) expect(category(key)).toBe('social')
  })
})

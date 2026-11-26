import { describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import path from 'node:path'

const root = process.cwd()
const read = (relative: string) => fs.readFileSync(path.join(root, relative), 'utf8')

describe('webhook workflow health visibility', () => {
  test('webhook list resolves workflow health only inside the caller organization projects', () => {
    const route = read('src/app/api/v1/webhooks/route.ts')
    expect(route).toContain("select('id, project_id, name, is_active, is_valid')")
    expect(route).toContain(".in('id', workflowIds)")
    expect(route).toContain(".in('project_id', projectIds)")
    expect(route).toContain("return serverError('Failed to load webhook workflow status')")
    expect(route).toContain('workflow: workflowById.get(String(webhook.workflow_id)) || null')
  })

  test('workspace warns when a configured endpoint points to an inactive or invalid workflow', () => {
    const ui = read('src/components/webhooks/webhooks-page.tsx')
    expect(ui).toContain('const workflowHealth = webhook.workflow')
    expect(ui).toContain('Workflow cannot accept webhook deliveries.')
    expect(ui).toContain('The workflow is inactive.')
    expect(ui).toContain('The workflow definition is invalid.')
    expect(ui).toContain('Incoming requests are rejected until the workflow is activated and valid.')
  })

  test('Telegram endpoints are labelled as Telegram rather than generic HMAC', () => {
    const ui = read('src/components/webhooks/webhooks-page.tsx')
    expect(ui).toContain("providerType === 'telegram' ? 'Telegram' : providerType === 'paypal' ? 'PayPal' : providerType === 'meta' ? 'Meta (WhatsApp/Instagram)' : 'Generic HMAC'")
    expect(ui).toContain("['stripe', 'github', 'shopify', 'telegram', 'paypal', 'meta'].includes(providerType)")
  })
})

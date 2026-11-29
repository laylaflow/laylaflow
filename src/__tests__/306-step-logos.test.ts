import { describe, expect, test } from 'bun:test'
import { existsSync, readdirSync, readFileSync } from 'fs'
import { appLogoFor, stepLogo } from '@/lib/app-logos'
import { APP_LOGO_FILES } from '@/lib/app-logo-files'
import { list } from '@/services/connector-sdk'

describe('step logos', () => {
  test('the generated file list matches the logo folder', () => {
    const onDisk = readdirSync('public/integrations').filter(f => f.endsWith('.svg')).map(f => f.replace('.svg', '')).sort()
    expect([...APP_LOGO_FILES]).toEqual(onDisk)
  })
  test('an HTTP step shows the web mark and fixed-app steps show their app', () => {
    expect(stepLogo('http_request', {})).toBe('/integrations/http.svg')
    expect(stepLogo('gmail_send', {})).toBe('/integrations/gmail.svg')
    expect(stepLogo('slack_message', {})).toBe('/integrations/slack.svg')
  })
  test('an app step uses the logo of the app it is set to', () => {
    expect(stepLogo('integration_action', { integration: 'google_sheets' })).toBe('/integrations/google-sheets.svg')
    expect(stepLogo('event_trigger', { integration: 'facebook_lead_ads' })).toBe('/integrations/facebook-lead-ads.svg')
    expect(appLogoFor('clickup_extra')).toBe('/integrations/clickup.svg')
    expect(appLogoFor('stripe_billing')).toBe('/integrations/stripe.svg')
  })
  test('built-in steps and unfinished app steps have no logo', () => {
    expect(stepLogo('condition', {})).toBeNull()
    expect(stepLogo('integration_action', {})).toBeNull()
    expect(appLogoFor('not_a_real_app')).toBeNull()
    expect(appLogoFor(undefined)).toBeNull()
  })
  test('every logo the catalogue points at exists, and the apps people use most have one', () => {
    for (const m of list()) if (m.logoUrl) expect(existsSync(`public${m.logoUrl}`)).toBe(true)
    for (const key of ['slack', 'gmail', 'google_sheets', 'stripe', 'openai', 'anthropic', 'gemini', 'shopify', 'github', 'twilio', 'salesforce', 'x']) {
      expect(list().find(m => m.key === key)?.logoUrl).toBeTruthy()
    }
  })
  test('the card shows the logo image when a step has one', () => {
    expect(readFileSync('src/components/canvas/custom-nodes.tsx', 'utf8')).toContain('data-testid="step-logo"')
  })
  test('the step settings panel header shows the same logo', () => {
    const panel = readFileSync('src/components/canvas/property-panel.tsx', 'utf8')
    expect(panel).toContain("stepLogo(selectedNode.type")
    expect(panel).toContain('data-testid="panel-step-logo"')
  })
  test('logo files are plain images with no scripts', () => {
    for (const f of readdirSync('public/integrations').filter(f => f.endsWith('.svg'))) {
      const svg = readFileSync(`public/integrations/${f}`, 'utf8')
      expect(svg.startsWith('<svg')).toBe(true)
      expect(/<script|onload=|javascript:/i.test(svg)).toBe(false)
    }
  })
})

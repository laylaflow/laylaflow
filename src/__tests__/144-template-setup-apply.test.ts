import { describe, expect, it } from 'bun:test'
import { WORKFLOW_TEMPLATES } from '@/lib/workflow-templates'
import { templateSetup } from '@/lib/template-insert'
import { matchingIntegrationCredentials, remainingSetup, setupPatches, setupProblems, type SetupValues } from '@/lib/template-setup-apply'
import { parseSpreadsheetId } from '@/lib/spreadsheet-id'

const SHEET = '1AbCdEfGhIjKlMnOpQrStUvWxYz0123456789_-abc'
const template = (id: string) => WORKFLOW_TEMPLATES.find(t => t.id === id)!
// Every app the built-in templates use, each with a connection, so a newly added connector template needs no edit here.
const allIntegrations: Record<string, string> = Object.fromEntries(
  WORKFLOW_TEMPLATES.flatMap(t => t.definition.nodes).filter(n => n.type === 'integration_action').map(n => [String(n.data.integration), 'cred-' + String(n.data.integration)]),
)
const all: SetupValues = {
  aiCredentials: { openai: 'ai1', anthropic: 'ai2', gemini: 'ai3' },
  toolCredentials: { github: 'gh1', google_sheets: 'sh1', notion: 'nt1' },
  slackCredentialId: 'sl1', whatsappCredentialId: 'wa1', integrationCredentialIds: allIntegrations, gmailCredentialId: 'gm1', sheetsCredentialId: 'sh1', githubCredentialId: 'gh1', calendarCredentialId: 'ca1', zendeskCredentialId: 'zd1', zendeskSubdomain: 'acme.zendesk.com',
  spreadsheet: `https://docs.google.com/spreadsheets/d/${SHEET}/edit`, recipient: 'boss@example.com',
}

describe('spreadsheet id parser', () => {
  it('is shared and still accepts a link or an id', () => {
    expect(parseSpreadsheetId(SHEET)).toBe(SHEET)
    expect(parseSpreadsheetId(`https://docs.google.com/spreadsheets/d/${SHEET}/edit`)).toBe(SHEET)
    expect(parseSpreadsheetId('https://evil.example/spreadsheets/d/' + SHEET)).toBeNull()
  })
})

describe('template setup credential matching', () => {
  it('matches generic app credentials by exact connector key, case-insensitively', () => {
    const credentials = [
      { id: 'hubspot', integrationId: 'hubspot', authType: 'oauth2' },
      { id: 'hubspot-old', integrationId: 'hubspot_legacy', authType: 'oauth2' },
      { id: 'stripe', integrationId: 'stripe', authType: 'api_key' },
      { id: 'upper', integrationId: 'HubSpot', authType: 'oauth2' },
    ]
    expect(matchingIntegrationCredentials(credentials, 'hubspot').map(c => c.id)).toEqual(['hubspot', 'upper'])
    expect(matchingIntegrationCredentials(credentials, 'hub').map(c => c.id)).toEqual([])
    expect(matchingIntegrationCredentials(credentials, 'hubspot', 'api_key').map(c => c.id)).toEqual([])
    expect(matchingIntegrationCredentials(credentials, 'hubspot', 'OAUTH2').map(c => c.id)).toEqual(['hubspot', 'upper'])
    expect(matchingIntegrationCredentials(credentials, '').map(c => c.id)).toEqual([])
  })
})

describe('setup patches', () => {

  it('treats legacy credential_id values as already configured and never overwrites them', () => {
    const definition = {
      nodes: [
        { id: 'legacy', type: 'integration_action', position: { x: 0, y: 0 }, data: { integration: 'hubspot', operation: 'get_contact', credential_id: 'existing-credential' } },
      ],
      edges: [],
    } as never
    expect(templateSetup(definition)).toEqual([])
    expect(setupPatches(definition, { integrationCredentialIds: { hubspot: 'replacement-credential' } })).toEqual([])
  })

  it('exposes setup requirements and applies credentials for WhatsApp and generic app actions', () => {
    const definition = {
      nodes: [
        { id: 'wa', type: 'whatsapp_message', position: { x: 0, y: 0 }, data: { credentialId: '' } },
        { id: 'crm', type: 'integration_action', position: { x: 200, y: 0 }, data: { integration: 'hubspot', credentialId: '' } },
        { id: 'billing', type: 'integration_action', position: { x: 400, y: 0 }, data: { integration: 'stripe', credentialId: '' } },
      ],
      edges: [],
    } as never
    const needs = templateSetup(definition)
    expect(needs.find(item => item.kind === 'whatsapp')?.nodeIds).toEqual(['wa'])
    expect(needs.find(item => item.kind === 'integration')?.nodeIds).toEqual(['crm', 'billing'])
    const patches = new Map(setupPatches(definition, {
      whatsappCredentialId: 'twilio-1',
      integrationCredentialIds: { hubspot: 'hubspot-1', stripe: 'stripe-1' },
    }).map(item => [item.nodeId, item.patch]))
    expect(patches.get('wa')).toEqual({ credentialId: 'twilio-1' })
    expect(patches.get('crm')).toEqual({ credentialId: 'hubspot-1' })
    expect(patches.get('billing')).toEqual({ credentialId: 'stripe-1' })
  })

  it('fills one connection into every step that needs it', () => {
    const def = template('ai-lead-scoring-routing').definition
    const patches = setupPatches(def, all)
    const byId = new Map(patches.map(p => [p.nodeId, p.patch]))
    expect(byId.get('ai')).toEqual({ credentialId: 'ai1' })
    expect(byId.get('slack')).toEqual({ credentialId: 'sl1' })
    for (const id of ['rules', 'log-hot', 'log-cold']) expect(byId.get(id)).toEqual({ credentialId: 'sh1', spreadsheet: SHEET })
  })

  it('uses the credential for the step\'s own AI provider', () => {
    const def = structuredClone(template('ai-lead-scoring-routing').definition)
    def.nodes.find(n => n.id === 'ai')!.data.provider = 'anthropic'
    expect(setupPatches(def, all).find(p => p.nodeId === 'ai')!.patch).toEqual({ credentialId: 'ai2' })
    expect(setupPatches(def, { aiCredentials: { openai: 'ai1' } }).some(p => p.nodeId === 'ai')).toBe(false)
  })

  it('never overwrites what the user already set', () => {
    const def = structuredClone(template('ai-lead-scoring-routing').definition)
    const rules = def.nodes.find(n => n.id === 'rules')!
    rules.data.credentialId = 'mine'; rules.data.spreadsheet = 'MySheetId1234567'
    def.nodes.find(n => n.id === 'slack')!.data.credentialId = 'mine-slack'
    const byId = new Map(setupPatches(def, all).map(p => [p.nodeId, p.patch]))
    expect(byId.has('rules')).toBe(false)
    expect(byId.has('slack')).toBe(false)
  })

  it('changes a range only when it was edited', () => {
    const def = template('ai-lead-scoring-routing').definition
    const log = def.nodes.find(n => n.id === 'log-hot')!
    expect(setupPatches(def, { ranges: { 'log-hot': String(log.data.range) } })).toEqual([])
    expect(setupPatches(def, { ranges: { 'log-hot': '  My leads!A:Z ' } })).toEqual([{ nodeId: 'log-hot', patch: { range: 'My leads!A:Z' } }])
  })

  it('fills the email recipient and request addresses, but only blank ones', () => {
    const seo = template('seo-competitor-intelligence').definition
    const patches = setupPatches(seo, { recipient: 'boss@example.com', urls: { 'scrape-a': 'https://a.example', 'scrape-b': '', 'scrape-c': 'https://c.example' } })
    const byId = new Map(patches.map(p => [p.nodeId, p.patch]))
    expect(byId.get('email')).toEqual({ to: 'boss@example.com' })
    expect(byId.get('scrape-a')).toEqual({ url: 'https://a.example' })
    expect(byId.has('scrape-b')).toBe(false)
    const shipped = template('abandoned-cart-recovery').definition
    expect(setupPatches(shipped, { recipient: 'x@y.com' }).some(p => p.patch.to)).toBe(false)
  })

  it('ignores an unusable spreadsheet link', () => {
    const def = template('ai-lead-scoring-routing').definition
    const patches = setupPatches(def, { sheetsCredentialId: 'sh1', spreadsheet: 'not a sheet' })
    expect(patches.every(p => !('spreadsheet' in p.patch))).toBe(true)
  })
})

describe('setup problems', () => {
  it('reports bad input in plain words and accepts good input', () => {
    expect(setupProblems(all)).toEqual([])
    expect(setupProblems({})).toEqual([])
    expect(setupProblems({ spreadsheet: 'nope' })).toHaveLength(1)
    expect(setupProblems({ urls: { a: 'ftp://x' } })).toHaveLength(1)
    expect(setupProblems({ recipient: 'not-an-email' })).toHaveLength(1)
  })
})

describe('after setup', () => {
  it('every template is fully set up once the shared values are given, apart from request addresses', () => {
    for (const t of WORKFLOW_TEMPLATES) {
      const left = remainingSetup(t.definition, setupPatches(t.definition, all))
      const allowed = ['url', 'connector', 'sub_workflow', 'integration']
      expect(left.filter(i => !allowed.includes(i.kind)).map(i => `${t.id}:${i.kind}`)).toEqual([])
    }
  })
  it('the remaining list shrinks the same way the Needs line does', () => {
    const def = template('ai-lead-scoring-routing').definition
    expect(templateSetup(def).length).toBeGreaterThan(0)
    // The graph-expansion rewrite adds a bind-your-own sub-workflow and the
    // lookup URL, which the shared values never fill; everything else must.
    const kinds = remainingSetup(def, setupPatches(def, all)).map(i => i.kind)
    expect(kinds.filter(k => !['url', 'connector', 'sub_workflow', 'integration'].includes(k))).toEqual([])
  })
})

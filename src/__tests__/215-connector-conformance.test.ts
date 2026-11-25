/**
 * Connector conformance harness — the capability matrix as a CI test.
 *
 * The connector layer has three hand-maintained faces that drift apart
 * silently when someone adds a connector or operation:
 *   1. the runtime registry (src/services/connectors/*.ts, executeOperation),
 *   2. the catalog manifests (connector-sdk.ts: operations, inputs/outputs,
 *      triggers, authTypes) consumed by the integrations UI and the AI builder,
 *   3. the event-trigger provider map (event-triggers/).
 *
 * Drift has real user impact: catalog operations that cannot execute, runtime
 * operations invisible to the catalog, triggers the catalog hides, credential
 * probes that fall through to "Unknown integration" (the slack/openai bug this
 * harness's introduction fixed). These tests introspect the REAL modules — no
 * fixtures, no regex-parsed catalogs — so a regression fails CI at the commit
 * that caused it.
 *
 * Deliberate exceptions live in the constants below with the reason inline;
 * everything else is a hard invariant.
 */

import { describe, it, expect } from 'bun:test'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { listConnectors } from '../services/connectors/registry'
import * as connectorSdk from '../services/connector-sdk'
import { EVENT_TRIGGER_PROVIDERS } from '../services/event-triggers'
import { INTEGRATION_EVENTS, EVENT_TRIGGER_INTEGRATIONS } from '../services/event-triggers/types'

const ROOT = process.cwd()
const CONNECTOR_DIR = join(ROOT, 'src/services/connectors')

interface Op { key: string; name: string; description: string; inputs?: { name: string; type: string; options?: string[]; required?: boolean }[]; outputs?: Record<string, string>; runtimeAvailable?: boolean; runtimeInputMode?: 'payload' }
interface Trigger { key: string; name: string; description?: string; outputs?: Record<string, string> }
interface Manifest { key: string; name: string; authTypes: string[]; operations: Op[]; triggers: Trigger[]; oauthManaged?: boolean; supportsManualOAuth?: boolean }

const manifests = (connectorSdk.list() as unknown as Manifest[]).filter(m => m.key !== 'gemini') // gemini: credential-only AI model key (see manifest comment), exempt
const connectors = listConnectors()
const manifestByKey = new Map(manifests.map(m => [m.key, m]))

// Registry modules that are companions of a key whose probe lives on another
// registry module — none today (slack-extra/openai-extra got probes), but the
// exemption documents the multi-module-per-key mechanism.
// Supplementary '<provider>_extra' modules add operations to a provider whose base
// module already probes the credentials, and the generic transport modules have no
// provider credentials to probe. Everything else must implement testConnection.
const TEST_CONNECTION_EXEMPT = new Set<string>([
  'api_proxy', 'http_poller', 'webhook_sender',
  // Pocket shut down in 2025: there is no service left to probe.
  'pocket',
  // The remaining connectors only expose reads that need an id (tenant, website,
  // database, namespace) or a provider-specific query, and a write-only trigger
  // for IFTTT. No input-free read-only endpoint has been verified against the
  // provider docs, so a guessed probe could report a healthy connection as broken.
  // Baserow documents no token-check endpoint (a database token cannot list tables);
  // Docker Hub personal access tokens must be exchanged for a session token first.
  // Add a probe here only after checking the provider's documentation.
  'workday', 'baserow', 'crisp', 'docker_hub', 'ifttt',
])
const isSupplementaryKey = (key: string) => key.endsWith('_extra')

// Registry modules with their own bounded response reader (S3 returns XML and
// signed-URL bodies that readBoundedJson cannot parse).
const CUSTOM_BOUNDED_READER = new Set(['s3.ts'])

// Integration keys whose manifests may declare webhook-delivered triggers
// (managed provider webhooks or the generic inbound webhook trigger node).
// The event-trigger node covers polling; everything here is webhook-capable
// through the webhook trigger node's HMAC-verified inbound endpoint.
const WEBHOOK_TRIGGER_KEYS = new Set([
  'slack', 'http_request', 'airtable', 'stripe', 'hubspot', 'twilio',
  'shopify', 'paystack', 'flutterwave', 'mpesa', 'typeform', 'google_forms',
  'eventbrite', 'salesforce', 'teams', 'github', 'google_sheets', 'calendly',
  'gmail', 'telegram', 'notion',
])

// Ops whose op key matches a mutating prefix AND whose body issues a non-GET
// request must carry the write-safety hint in their description — the text the
// catalog and AI builder surface before an external write.
const WRITE_OP_PREFIX = /^(create|update|delete|send|add|remove|upload|merge|invite|cancel|refund|approve|reject|restore|archive|append|upsert|grant|revoke|rotate|reply|post|move|copy|assign|publish|deploy|webhook)/
const WRITE_HINT = /Writes data|Human Approval/

const sourceFor = (file: string) => readFileSync(join(CONNECTOR_DIR, file), 'utf8')
const NON_HELPER_FILES = new Set([
  'registry.ts', 'types.ts', 'provider-error.ts', 'pagination.ts',
  'probe-diagnostics.ts', 'oauth-providers.ts', 'http-client.ts', 'host-safety.ts',
])
// Connector keys do not map 1:1 to filenames (multi-module keys like slack →
// slack-extra.ts, kebab-case files like google-sheets.ts) — derive the map
// from each module's declared key instead of guessing.
const keyToFile = new Map<string, string>()
for (const f of readdirSync(CONNECTOR_DIR).filter(x => x.endsWith('.ts') && !NON_HELPER_FILES.has(x))) {
  const declared = /^key:\s*'([a-z0-9_]+)'/m.exec(sourceFor(f))
  if (declared && !keyToFile.has(declared[1])) keyToFile.set(declared[1], f)
}

describe('connector registry invariants', () => {
  it('every connector has a key, name, and at least one operation', () => {
    const broken: string[] = []
    for (const c of connectors) {
      if (!c.key || !c.name) broken.push(`${c.key || '(no key)'}: missing key or name`)
      if (!c.operations || Object.keys(c.operations).length === 0) broken.push(`${c.key}: no operations`)
    }
    expect(broken).toEqual([])
  })

  it('every operation has a name, description, and execute function', () => {
    const broken: string[] = []
    for (const c of connectors) {
      for (const [opKey, op] of Object.entries(c.operations)) {
        if (!op.name) broken.push(`${c.key}.${opKey}: no name`)
        if (!op.description) broken.push(`${c.key}.${opKey}: no description`)
        if (typeof op.execute !== 'function') broken.push(`${c.key}.${opKey}: execute is not a function`)
      }
    }
    expect(broken).toEqual([])
  })

  it('every registry module implements testConnection', () => {
    const missing = connectors.filter(c => !c.testConnection && !TEST_CONNECTION_EXEMPT.has(c.key) && !isSupplementaryKey(c.key))
    expect(missing.map(c => c.key)).toEqual([])
  })
})

describe('module source invariants', () => {
  const moduleFiles = readdirSync(CONNECTOR_DIR).filter(f => f.endsWith('.ts') && !NON_HELPER_FILES.has(f))

  it('every module transports the provider status to the registry choke point', () => {
    const missing = moduleFiles.filter(f => !sourceFor(f).includes('providerStatusFields'))
    expect(missing).toEqual([])
  })

  it('every module uses a redirect-safe outbound transport', () => {
    const missing = moduleFiles.filter(f => {
      const src = sourceFor(f)
      return !src.includes('fetchWithoutRedirects') && !src.includes('fetchToPublicHost')
    })
    expect(missing).toEqual([])
  })

  it('every module reads responses through a bounded reader', () => {
    const missing = moduleFiles.filter(f => {
      const src = sourceFor(f)
      return !src.includes('readBoundedJson') && !CUSTOM_BOUNDED_READER.has(f)
    })
    expect(missing).toEqual([])
  })

  it('page-size bounds come from the shared helper, not hand-rolled clamps', () => {
    // The hand-rolled pattern propagates NaN: junk input serialized as null.
    // Deliberately scoped to the page-size family with a [1, max] domain —
    // clamps with different minimums (plaid offset ≥ 0, x.ts max_results ≥ 10,
    // telegram timeout ≥ 0) are different contracts, not page sizes.
    const offenders = moduleFiles.filter(f => /Math\.min\(Math\.max\(Math\.trunc\(Number\(input\.(limit|page_size|pageSize|max_keys|maxResults|first|count)\b/.test(sourceFor(f)))
    expect(offenders).toEqual([])
  })

  it('mutator operations carry the write-safety hint', () => {
    const missing: string[] = []
    for (const c of connectors) {
      const file = keyToFile.get(c.key)
      if (!file) continue
      const src = sourceFor(file)
      for (const [opKey, op] of Object.entries(c.operations)) {
        if (!WRITE_OP_PREFIX.test(opKey)) continue
        // The op body for this key: bounded slice from its declaration.
        const start = src.indexOf(`    ${opKey}: {`)
        if (start === -1) continue
        const body = src.slice(start, src.indexOf('\n    },', start))
        if (!/method:\s*'(POST|PUT|PATCH|DELETE)'/.test(body)) continue
        if (!WRITE_HINT.test(op.description)) missing.push(`${c.key}.${opKey}`)
      }
    }
    expect(missing).toEqual([])
  })
})

describe('manifest ↔ runtime parity', () => {
  it('every runtime integration has a catalog manifest', () => {
    const missing = connectors.filter(c => !manifestByKey.has(c.key))
    expect(missing.map(c => c.key)).toEqual([])
  })

  it('every runtime-backed manifest exposes an executable JSON payload contract', () => {
    const generated = manifests.filter(m => m.operations.some(op => op.runtimeInputMode === 'payload'))
    expect(generated.length).toBeGreaterThan(0)
    for (const manifest of generated) {
      expect(manifest.authTypes.length).toBeGreaterThan(0)
      for (const operation of manifest.operations.filter(op => op.runtimeInputMode === 'payload')) {
        expect(operation.runtimeAvailable).toBe(true)
        expect(operation.inputs).toEqual(expect.arrayContaining([
          expect.objectContaining({ name: 'payload', type: 'object', required: true }),
        ]))
      }
    }
  })

  it('generic runtime payloads are unwrapped and invalid payloads fail closed', () => {
    const operation = { runtimeInputMode: 'payload' as const }
    expect(connectorSdk.normalizeIntegrationOperationInput(operation, { payload: { issue_id: 'ISSUE-1', limit: 10 } })).toEqual({
      ok: true,
      input: { issue_id: 'ISSUE-1', limit: 10 },
    })
    expect(connectorSdk.normalizeIntegrationOperationInput(operation, { payload: '{"issue_id":"ISSUE-1"}' })).toEqual({
      ok: false,
      error: 'Operation input must be a valid JSON object',
    })
    expect(connectorSdk.normalizeIntegrationOperationInput(operation, { payload: [] })).toEqual({
      ok: false,
      error: 'Operation input must be a valid JSON object',
    })
  })

  it('no-auth and manual OAuth connectors expose only supported credential flows', () => {
    expect(connectorSdk.loadIntegrationManifest('webhook_sender')?.authTypes).toEqual(['none'])
    expect(connectorSdk.loadIntegrationManifest('http_poller')?.authTypes).toEqual(['none'])
    for (const key of ['quickbooks', 'xero', 'zoom', 'dropbox']) {
      expect(connectorSdk.loadIntegrationManifest(key)?.supportsManualOAuth).toBe(true)
      expect(connectorSdk.loadIntegrationManifest(key)?.authTypes).toContain('oauth2')
    }
    for (const key of ['youtube', 'google_analytics_4', 'miro', 'docusign', 'zoho_books']) {
      expect(connectorSdk.loadIntegrationManifest(key)?.authTypes).not.toContain('oauth2')
      expect(connectorSdk.loadIntegrationManifest(key)?.authTypes).toContain('bearer_token')
    }
  })

  it('OAuth2 is only offered when managed OAuth or a complete manual OAuth contract exists', () => {
    const unsupported = manifests.filter(manifest => {
      if (!manifest.authTypes.includes('oauth2')) return false
      const hasProvider = Boolean(manifest.oauthManaged)
      const hasManualContract = Boolean(manifest.supportsManualOAuth)
      return !hasProvider && !hasManualContract
    }).map(manifest => manifest.key)
    expect(unsupported).toEqual([])
  })

  it('every manifest operation can actually execute (registry or inline adapter)', () => {
    const phantom: string[] = []
    for (const m of manifests) {
      for (const op of m.operations) {
        if (op.runtimeAvailable === false) phantom.push(`${m.key}.${op.key}`)
      }
    }
    expect(phantom).toEqual([])
  })

  it('every runtime operation is declared in the catalog', () => {
    const invisible: string[] = []
    for (const c of connectors) {
      const m = manifestByKey.get(c.key)
      if (!m) continue
      for (const opKey of Object.keys(c.operations)) {
        if (!m.operations.some(op => op.key === opKey)) invisible.push(`${c.key}.${opKey}`)
      }
    }
    expect(invisible).toEqual([])
  })

  it('manifest operations declare name, description, and typed outputs', () => {
    const broken: string[] = []
    for (const m of manifests) {
      for (const op of m.operations) {
        if (!op.name || !op.description) broken.push(`${m.key}.${op.key}: missing name/description`)
        if (!op.outputs || Object.keys(op.outputs).length === 0) broken.push(`${m.key}.${op.key}: no outputs`)
        for (const input of op.inputs || []) {
          if (input.type === 'select' && !(input.options && input.options.length)) {
            broken.push(`${m.key}.${op.key}: select input '${input.name}' has no options`)
          }
        }
      }
    }
    expect(broken).toEqual([])
  })
})

describe('manifest triggers ↔ trigger mechanisms', () => {
  it('every event-trigger provider integration is listed in EVENT_TRIGGER_INTEGRATIONS', () => {
    const providerKeys = Object.keys(EVENT_TRIGGER_PROVIDERS as Record<string, unknown>)
    const unregistered = providerKeys.filter(k => !EVENT_TRIGGER_INTEGRATIONS.includes(k as never))
    expect(unregistered).toEqual([])
  })

  it('every polling provider declares its canonical event in the catalog', () => {
    const missing: string[] = []
    for (const key of Object.keys(EVENT_TRIGGER_PROVIDERS as Record<string, unknown>)) {
      const m = manifestByKey.get(key)
      const canonical = INTEGRATION_EVENTS[key as keyof typeof INTEGRATION_EVENTS]
      if (!m) { missing.push(`${key}: no manifest`); continue }
      if (!m.triggers.some(t => t.key === canonical)) missing.push(`${key}: manifest lacks '${canonical}'`)
    }
    expect(missing).toEqual([])
  })

  it('every manifest trigger is either the polling event or a webhook-delivered trigger', () => {
    const unbacked: string[] = []
    for (const m of manifests) {
      for (const t of m.triggers) {
        const isPolling = t.key === INTEGRATION_EVENTS[m.key as keyof typeof INTEGRATION_EVENTS]
        if (!isPolling && !WEBHOOK_TRIGGER_KEYS.has(m.key)) unbacked.push(`${m.key}.${t.key}`)
      }
    }
    expect(unbacked).toEqual([])
  })

  it('trigger declarations expose outputs', () => {
    const empty = manifests
      .flatMap(m => m.triggers.map(t => ({ m: m.key, t })))
      .filter(({ t }) => !t.outputs || Object.keys(t.outputs).length === 0)
      .map(({ m, t }) => `${m}.${t.key}`)
    expect(empty).toEqual([])
  })
})

describe('capability matrix freshness', () => {
  // The committed matrix must equal what the generator emits from the current
  // modules — otherwise the doc rots exactly like a hand-written matrix would.
  // MATRIX_OUT redirects the write to a temp file so the comparison cannot
  // overwrite its own input.
  it('docs/CONNECTOR_MATRIX.md matches scripts/generate-connector-matrix.ts output', () => {
    const tmp = join(ROOT, '.next/matrix-freshness-check.md')
    execFileSync('bun', ['scripts/generate-connector-matrix.ts'], {
      cwd: ROOT, env: { ...process.env, MATRIX_OUT: tmp },
    })
    const fresh = readFileSync(tmp, 'utf8')
    const committed = readFileSync(join(ROOT, 'docs/CONNECTOR_MATRIX.md'), 'utf8')
    expect(committed).toBe(fresh)
  })
})

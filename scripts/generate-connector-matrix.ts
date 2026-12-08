/**
 * Track 2 — generated connector capability matrix.
 *
 * Emits docs/CONNECTOR_MATRIX.md from the real modules (registry +
 * connector-sdk + event-triggers): per integration — category, auth types,
 * operations (runtime vs inline), polling trigger, webhook triggers, probe,
 * premium flag. Generated, never hand-edited; the conformance harness
 * (215-connector-conformance.test.ts) asserts the committed file matches
 * this output, so the matrix cannot rot.
 *
 * Run: bun scripts/generate-connector-matrix.ts [--check]
 * Exit 1 with a diff hint when --check fails (CI mode).
 */
import { listConnectors } from '../src/services/connectors/registry'
import * as connectorSdk from '../src/services/connector-sdk'
import { EVENT_TRIGGER_PROVIDERS } from '../src/services/event-triggers'
import { INTEGRATION_EVENTS } from '../src/services/event-triggers/types'
import { isLiveVerified } from '../src/services/connector-live-verification'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'

interface Op { key: string; name: string; description: string; runtimeAvailable?: boolean }
interface Trigger { key: string; name: string; description?: string }
interface Manifest { key: string; name: string; description: string; category: string; isPremium: boolean; authTypes: string[]; operations: Op[]; triggers: Trigger[] }

const manifests = (connectorSdk.list() as unknown as Manifest[]).filter(m => m.key !== 'gemini') // credential-only AI key, no ops/triggers
const connectors = listConnectors()
const runtimeByKey = new Map(connectors.map(c => [c.key, c]))
const pollingKeys = new Set(Object.keys(EVENT_TRIGGER_PROVIDERS as Record<string, unknown>))

const rows = manifests.map(m => {
  const runtime = runtimeByKey.get(m.key)
  const runtimeOps = runtime ? Object.keys(runtime.operations) : []
  const inlineOps = m.operations.filter(o => o.runtimeAvailable === true && !runtimeOps.includes(o.key)).map(o => o.key)
  const canonical = INTEGRATION_EVENTS[m.key as keyof typeof INTEGRATION_EVENTS]
  const pollingTrigger = pollingKeys.has(m.key) && canonical ? canonical : null
  const webhookTriggers = m.triggers.filter(t => t.key !== canonical).map(t => t.key)
  return {
    key: m.key,
    name: m.name,
    category: m.category,
    authTypes: m.authTypes.join(', '),
    totalOps: m.operations.length,
    runtimeOps: runtimeOps.length,
    inlineOps: inlineOps.length,
    inlineList: inlineOps,
    pollingTrigger,
    webhookTriggers,
    probe: runtime?.testConnection ? 'yes' : 'NO',
    premium: m.isPremium ? 'yes' : '',
    live: isLiveVerified(m.key) ? 'yes' : 'no',
  }
})

// Deterministic order: category, then key.
rows.sort((a, b) => a.category.localeCompare(b.category) || a.key.localeCompare(b.key))

const lines: string[] = []
lines.push('# Connector capability matrix')
lines.push('')
lines.push('Generated from the production modules by `scripts/generate-connector-matrix.ts` — never edit by hand.')
lines.push('The conformance harness (`src/__tests__/215-connector-conformance.test.ts`) fails CI when this file')
lines.push('no longer matches the code, so the matrix cannot rot.')
lines.push('')
lines.push(`Integrations: **${rows.length}** · Operations: **${rows.reduce((a, r) => a + r.totalOps, 0)}** · Polling-trigger integrations: **${rows.filter(r => r.pollingTrigger).length}**`)
lines.push(`Verified against the real provider: **${rows.filter(r => r.live === 'yes').length} of ${rows.length}**. Everything else is built from provider documentation and tested against recorded responses only; see \`src/services/connector-live-verification.ts\`.`)
lines.push('')
lines.push('Legend: **ops** = catalog operations (runtime = executed by the connector registry, inline = adapter in `integration-manager.ts` or engine-native); **polling** = canonical event-trigger event; **webhook** = additional webhook-delivered triggers; **probe** = credential test-connection probe.')
lines.push('')
lines.push('| Integration | Category | Auth | Ops (rt/inline) | Polling trigger | Webhook triggers | Probe | Premium | Live verified |')
lines.push('|---|---|---|---|---|---|---|---|---|')
for (const r of rows) {
  const ops = `${r.totalOps} (${r.runtimeOps}/${r.inlineOps}${r.inlineList.length ? ': ' + r.inlineList.join(', ') : ''})`
  const webhooks = r.webhookTriggers.length ? r.webhookTriggers.join(', ') : '—'
  lines.push(`| ${r.name} (\`${r.key}\`) | ${r.category} | ${r.authTypes || '—'} | ${ops} | ${r.pollingTrigger ?? '—'} | ${webhooks} | ${r.probe} | ${r.premium} | ${r.live} |`)
}
lines.push('')

const content = lines.join('\n')
// MATRIX_OUT lets the freshness test capture the generated content without
// touching the committed file (comparison must not overwrite its own input).
const OUT = process.env.MATRIX_OUT || 'docs/CONNECTOR_MATRIX.md'

if (process.argv.includes('--check')) {
  const current = readFileSync('docs/CONNECTOR_MATRIX.md', 'utf8')
  if (current !== content) {
    console.error('docs/CONNECTOR_MATRIX.md is stale — run `bun run matrix:generate` and commit.')
    process.exit(1)
  }
  console.log('matrix up to date')
} else {
  mkdirSync(dirname(OUT), { recursive: true })
  writeFileSync(OUT, content)
  console.log(`wrote ${OUT}: ${rows.length} integrations`)
}

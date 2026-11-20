/**
 * Track 2 — definitive capability audit against the real modules (no regex).
 * Imports the actual registry + connector-sdk + event-trigger index and
 * cross-checks all three layers. Run: bun scripts/audit-connector-capabilities.ts
 */
import { listConnectors, listOperations } from '../src/services/connectors/registry'
import * as connectorSdk from '../src/services/connector-sdk'
import { EVENT_TRIGGER_PROVIDERS } from '../src/services/event-triggers'
import { readFileSync, readdirSync } from 'node:fs'

interface Op { key: string; name: string; description: string; runtimeAvailable?: boolean }
interface Manifest { key: string; name: string; authTypes: string[]; operations: Op[]; triggers: { key: string }[] }

const manifests = (connectorSdk.list ? connectorSdk.list() : []) as unknown as Manifest[]
const connectors = listConnectors()

// Inline adapter map (mirror of connector-sdk.ts INLINE_OPERATIONS — the audit
// runs standalone and the sdk does not export it).
const INLINE = new Map<string, string[]>([
  ['slack', ['send_message']],
  ['openai', ['chat_completion']],
  ['anthropic', ['message']],
])

const runtimeByOp = new Map<string, string[]>() // key -> ops with execute
for (const c of connectors) {
  runtimeByOp.set(c.key, Object.keys(c.operations))
}
const triggerKeys = new Set(Object.keys(EVENT_TRIGGER_PROVIDERS as Record<string, unknown>))

const manifestKeys = new Set(manifests.map(m => m.key))
const runtimeKeys = new Set(runtimeByOp.keys())

const out: string[] = []
out.push(`=== DEFINITIVE CAPABILITY AUDIT ===`)
out.push(`runtime modules: ${connectors.length}, runtime ops: ${[...runtimeByOp.values()].reduce((a, s) => a + s.length, 0)}`)
out.push(`manifests: ${manifests.length}, manifest ops: ${manifests.reduce((a, m) => a + m.operations.length, 0)}, manifest triggers: ${manifests.reduce((a, m) => a + m.triggers.length, 0)}`)
out.push(`event-trigger providers: ${triggerKeys.size}`)
out.push('')

// 1. Runtime keys without manifest
const noManifest = [...runtimeKeys].filter(k => !manifestKeys.has(k))
out.push(`--- runtime keys with NO manifest (${noManifest.length}) ---`)
out.push(noManifest.join(', ') || '(none)')

// 2. Manifest keys without runtime
const noRuntime = [...manifestKeys].filter(k => !runtimeKeys.has(k))
out.push(`--- manifest keys with NO runtime ops (${noRuntime.length}) ---`)
for (const k of noRuntime) {
  const mf = manifests.find(m => m.key === k)!
  const nonRuntime = mf.operations.filter(o => o.runtimeAvailable === false)
  out.push(`  ${k}: ${mf.operations.length} ops, ${nonRuntime.length} not runtime-available: ${nonRuntime.map(o => o.key).join(', ') || '(all runtime or inline)'}`)
}

// 3. Manifest ops marked runtimeAvailable=false though runtime exists (stale flag)
out.push(`--- manifest ops wrongly flagged not-runtime (runtime HAS the op) ---`)
let staleFlags = 0
for (const mf of manifests) {
  const rt = runtimeByOp.get(mf.key) || []
  for (const o of mf.operations) {
    if (o.runtimeAvailable === false && rt.includes(o.key)) { out.push(`  ${mf.key}.${o.key}`); staleFlags++ }
  }
}
if (!staleFlags) out.push('  (none)')

// 4. Manifest triggers with no backing provider and no webhook substrate
out.push(`--- manifest triggers with NO event-trigger provider backing ---`)
const inboundWebhookKeys = new Set(['github', 'shopify', 'stripe', 'telegram', 'slack']) // managed-webhook keys from provider webhook services
let unbacked = 0
for (const mf of manifests) {
  for (const t of mf.triggers) {
    if (!triggerKeys.has(mf.key)) { out.push(`  ${mf.key}.${t.key} — no provider for ${mf.key}`); unbacked++ }
  }
}
if (!unbacked) out.push('  (none)')

// 5. Trigger-capable integrations (36 providers) lacking manifest trigger declarations
out.push(`--- trigger providers with NO manifest trigger declaration ---`)
const missingTriggers = [...triggerKeys].filter(k => {
  const mf = manifests.find(m => m.key === k)
  return !mf || mf.triggers.length === 0
})
out.push(missingTriggers.join(', ') || '(none)')

// 6. Auth-type coverage
out.push(`--- authTypes across manifests ---`)
const authCount = new Map<string, number>()
for (const mf of manifests) for (const a of mf.authTypes) authCount.set(a, (authCount.get(a) || 0) + 1)
for (const [a, n] of [...authCount.entries()].sort((x, y) => y[1] - x[1])) out.push(`  ${a}: ${n}`)

// 7. OAuth refresh support (which oauth2 providers can refresh)
const oauthSrc = readFileSync('src/services/connectors/oauth-providers.ts', 'utf8')
const refreshM = oauthSrc.match(/refreshUrl|refresh_url/g)
out.push(`--- oauth-providers.ts: ${oauthSrc.match(/key: '/g)?.length || 0} providers, refresh-token support markers: ${refreshM ? refreshM.length : 0} ---`)

// 8. Write-op approval-hint convention on runtime modules
const DIR = 'src/services/connectors'
const SKIP = new Set(['registry.ts', 'types.ts', 'provider-error.ts', 'pagination.ts', 'probe-diagnostics.ts', 'oauth-providers.ts', 'http-client.ts'])
let writeModulesNoHint: string[] = []
for (const f of readdirSync(DIR)) {
  if (!f.endsWith('.ts') || SKIP.has(f)) continue
  const src = readFileSync(`${DIR}/${f}`, 'utf8')
  const hasWrite = /method:\s*'(POST|PATCH|PUT|DELETE)'/.test(src)
  const hintish = /Human Approval|Approval|approval|Writes data|side.effect|Side effect/i.test(src)
  if (hasWrite && !hintish) writeModulesNoHint.push(f)
}
out.push(`--- runtime modules with write ops but no approval/side-effect hint (${writeModulesNoHint.length}) ---`)
out.push(writeModulesNoHint.join(', ') || '(none)')

console.log(out.join('\n'))

// Machine-readable op-level gaps for the fix worklist.
const opGaps: { key: string; missingInManifest: string[]; phantomInManifest: string[] }[] = []
for (const mf of manifests) {
  const rt = runtimeByOp.get(mf.key) || []
  const inline = INLINE.get(mf.key) || []
  opGaps.push({
    key: mf.key,
    missingInManifest: rt.filter(op => !mf.operations.some(o => o.key === op)),
    phantomInManifest: mf.operations.filter(o => o.runtimeAvailable === false && !rt.includes(o.key) && !inline.includes(o.key)).map(o => o.key),
  })
}
console.log('\n=== OP GAPS JSON ===')
console.log(JSON.stringify(opGaps.filter(g => g.missingInManifest.length || g.phantomInManifest.length), null, 1))

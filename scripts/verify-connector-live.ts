/**
 * Runs ONE read-only operation of a priority connector against the REAL provider and, only if it succeeds,
 * prints a ready-to-paste LIVE_VERIFIED entry. This is the only way a connector earns "live verified".
 *
 *   LAYLAFLOW_VERIFY_AUTH='{"type":"api_key","apiKey":"sk_test_..."}' \
 *     bun scripts/verify-connector-live.ts stripe [--input '{"limit":1}']
 *
 * - Use a sandbox / test account. Only the read operation from PRIORITY_PROBES is ever run.
 * - Credentials come from the environment, never argv (shell history, process lists).
 * - Output is a redacted summary: top-level keys and counts. Response bodies and credentials are never printed.
 * - Nothing is written to the repo. Paste the printed entry into src/services/connector-live-verification.ts
 *   in the same commit as the evidence you reference.
 */
import { executeOperation } from '../src/services/connectors/registry'
import { PRIORITY_PROBES } from '../src/services/connector-verification'

const key = process.argv[2]
const probe = PRIORITY_PROBES.find(p => p.integration === key)
if (!probe) {
  console.error(`Usage: LAYLAFLOW_VERIFY_AUTH='{...}' bun scripts/verify-connector-live.ts <${PRIORITY_PROBES.map(p => p.integration).join('|')}>`)
  process.exit(2)
}
const rawAuth = process.env.LAYLAFLOW_VERIFY_AUTH
if (!rawAuth) { console.error('Set LAYLAFLOW_VERIFY_AUTH to the credential JSON for this connector (a sandbox account).'); process.exit(2) }

let auth: Record<string, unknown>
let input: Record<string, unknown> = { ...probe.input }
try {
  auth = JSON.parse(rawAuth) as Record<string, unknown>
  const inputIndex = process.argv.indexOf('--input')
  if (inputIndex > -1) input = { ...input, ...(JSON.parse(process.argv[inputIndex + 1] ?? '{}') as Record<string, unknown>) }
} catch {
  console.error('LAYLAFLOW_VERIFY_AUTH and --input must be valid JSON.')
  process.exit(2)
}

const secrets = Object.values(auth).filter((v): v is string => typeof v === 'string' && v.length >= 6)
const redact = (text: string) => secrets.reduce((out, s) => out.split(s).join('[redacted]'), text)

const started = Date.now()
const response = await executeOperation(probe.integration, probe.operation, { auth: auth as never, env: {} }, input)
const elapsed = Date.now() - started

if (response.error) {
  console.error(`NOT VERIFIED: ${probe.integration}.${probe.operation} failed after ${elapsed} ms`)
  console.error(`  error: ${redact(String(response.error)).slice(0, 300)}`)
  if (response.code) console.error(`  code: ${response.code}`)
  if (response.status) console.error(`  status: ${response.status}`)
  process.exit(1)
}

const data = response.data
const shape = data && typeof data === 'object'
  ? Object.entries(data as Record<string, unknown>).map(([k, v]) => `${k}${Array.isArray(v) ? `[${v.length}]` : ''}`).join(', ')
  : typeof data
console.log(`OK: ${probe.integration}.${probe.operation} returned in ${elapsed} ms. Response shape: ${shape}`)
console.log('\nIf this ran against a real account, record the run (for example in docs/LIVE_TRIAL.md), then add to LIVE_VERIFIED:\n')
console.log(`  ${probe.integration}: { verifiedOn: '${new Date().toISOString().slice(0, 10)}', operations: ['${probe.operation}'], evidence: 'docs/LIVE_TRIAL.md#${probe.integration}' },`)

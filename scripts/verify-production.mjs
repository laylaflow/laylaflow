import fs from 'node:fs'
import path from 'node:path'

const root = process.cwd()
const read = (relative) => fs.readFileSync(path.join(root, relative), 'utf8')

const nativeFormInspector = read('src/components/canvas/property-panel.tsx')
const nativeFormHandler = read('src/services/form-handler.ts')
const nativeFormDag = read('src/services/dag-validator.ts')
const nativeFormTests = read('src/__tests__/164-form-trigger.test.ts')
for (const marker of ["effectiveNodeType === 'form_trigger'", 'Public form path', '<FormSettings data={data} path={path} update={update} />']) {
  if (!nativeFormInspector.includes(marker)) throw new Error('Native form trigger inspector is missing ' + marker)
}
for (const marker of ["n.type === 'form_trigger'", "loaded.nodeType === 'form_trigger'", 'triggerData.fields = submittedFields', 'triggerData.submissionId', 'triggerData.submittedAt']) {
  if (!nativeFormHandler.includes(marker)) throw new Error('Native form trigger is not connected to public submission runtime: ' + marker)
}
if (!nativeFormDag.includes("node.type === 'form_trigger' && !hasText('path')") || !nativeFormDag.includes("node.type === 'webhook_trigger' || node.type === 'form_trigger'")) {
  throw new Error('Native form trigger path/form validation is missing')
}
for (const marker of ["'form_trigger'", 'triggerData.fields', 'requires a public form path']) {
  if (!nativeFormTests.includes(marker)) throw new Error('Native form trigger regression coverage is missing ' + marker)
}

const liveSmoke = read('scripts/live-smoke.mjs')
const ciWorkflow = read('.github/workflows/ci.yml')
const packageScripts = JSON.parse(read('package.json')).scripts
for (const marker of ['/api/v1/live', '/api/v1/health', "health?.status !== 'healthy'", "['env', 'database', 'redis', 'worker']", 'worker runs it to completion', 'async function cleanup()']) {
  if (!liveSmoke.includes(marker)) throw new Error('Live production smoke test is missing ' + marker)
}
if (packageScripts['smoke:live'] !== 'node scripts/live-smoke.mjs') throw new Error('Live production smoke command is missing from package scripts')
if (!ciWorkflow.includes('name: Mandatory deployed web, database, Redis and worker smoke') || !ciWorkflow.includes('run: bun run smoke:live') || !ciWorkflow.includes('LIVE_BASE_URL: ${{ secrets.E2E_BASE_URL }}') || !ciWorkflow.includes('LIVE_EMAIL: ${{ secrets.E2E_EMAIL }}') || !ciWorkflow.includes('LIVE_PASSWORD: ${{ secrets.E2E_PASSWORD }}')) {
  throw new Error('Release readiness must run the authenticated live smoke test against the deployed environment')
}
// Keep the disposable database suite in lockstep with every SQL regression file.
// This catches newly added migration tests that would otherwise silently never run.
const disposableDbRunner = read('scripts/test-disposable-db.mjs')
const registeredSqlTests = [...disposableDbRunner.matchAll(new RegExp("'(supabase/tests/[^']+\\.sql)'", "g"))].map((match) => match[1]).sort()
const actualSqlTests = fs.readdirSync(path.join(root, 'supabase/tests'))
  .filter((file) => file.endsWith('.sql'))
  .map((file) => 'supabase/tests/' + file)
  .sort()
const duplicateRegisteredSqlTests = registeredSqlTests.filter((file, index) => registeredSqlTests.indexOf(file) !== index)
if (duplicateRegisteredSqlTests.length) throw new Error('Disposable database SQL tests are registered more than once: ' + [...new Set(duplicateRegisteredSqlTests)].join(', '))
const webhookReservationRpcMigrationV160 = read('supabase/migrations/0160_webhook_reservation_rpc_invoker_security.sql')
const webhookReservationRpcSqlTestV160 = read('supabase/tests/0160_webhook_reservation_rpc_invoker_security.sql')
for (const marker of ['reserve_webhook_delivery', 'attach_webhook_delivery', 'finish_webhook_delivery', 'release_webhook_delivery', 'SECURITY INVOKER', 'search_path = pg_catalog, public, pg_temp']) {
  if (!webhookReservationRpcMigrationV160.includes(marker)) throw new Error('Webhook reservation RPC security migration is missing ' + marker)
}
for (const marker of ['v_functions', 'SECURITY INVOKER', 'search_path=pg_catalog, public, pg_temp', "has_table_privilege('service_role', 'public.webhook_deliveries', 'SELECT,INSERT,UPDATE,DELETE')"]) {
  if (!webhookReservationRpcSqlTestV160.includes(marker)) throw new Error('Webhook reservation RPC SQL security test is missing ' + marker)
}
const webhookReconciliationMigrationV159 = read('supabase/migrations/0159_webhook_reconciliation_invoker_security.sql')
const webhookReconciliationSqlTestV159 = read('supabase/tests/0159_webhook_reconciliation_invoker_security.sql')
for (const marker of ['SECURITY INVOKER', 'SET search_path = pg_catalog, public, pg_temp', 'FROM PUBLIC, anon, authenticated', 'TO service_role']) {
  if (!webhookReconciliationMigrationV159.includes(marker)) throw new Error('Global webhook reconciliation security migration is missing ' + marker)
}
for (const marker of ['SECURITY INVOKER', 'search_path=pg_catalog, public, pg_temp', "has_table_privilege('service_role', 'public.webhook_deliveries', 'SELECT,UPDATE')"]) {
  if (!webhookReconciliationSqlTestV159.includes(marker)) throw new Error('Global webhook reconciliation SQL security test is missing ' + marker)
}
const webhookReservationMigrationV158 = read('supabase/migrations/0158_webhook_reservation_reclaim_guard.sql')
const webhookReservationSqlTestV158 = read('supabase/tests/0158_webhook_reservation_reclaim_guard.sql')
for (const marker of [
  'e.id = existing.reservation_token',
  "e.status <> 'failed'",
  'e.source_webhook_id IS DISTINCT FROM p_webhook_id',
  "'recovery_pending', true",
]) if (!webhookReservationMigrationV158.includes(marker)) throw new Error('Webhook reservation reclaim guard is missing ' + marker)
for (const marker of ['pending-execution', 'orphaned-reservation', 'failed-execution', 'reservation_token=v_pending_exec']) {
  if (!webhookReservationSqlTestV158.includes(marker)) throw new Error('Webhook reservation reclaim SQL regression coverage is missing ' + marker)
}
if (JSON.stringify(registeredSqlTests) !== JSON.stringify(actualSqlTests)) {
  const missing = actualSqlTests.filter((file) => !registeredSqlTests.includes(file))
  const stale = registeredSqlTests.filter((file) => !actualSqlTests.includes(file))
  throw new Error('Disposable database SQL test inventory mismatch. Missing: ' + missing.join(', ') + '; stale: ' + stale.join(', '))
}

const required = [
  'supabase/migrations/0001_production_schema.sql',
  'supabase/migrations/0008_credential_refresh_locks.sql',
  'src/services/execution-worker.ts',
  'src/worker.ts',
  '.github/workflows/ci.yml',
]

const forbidden = [
  ['.zscripts/dev.sh', 'db:push'],
  ['.zscripts/database-runtime-build.sh', 'db:push'],
]

for (const relative of required) {
  if (!fs.existsSync(path.join(root, relative))) {
    throw new Error(`Missing production-critical file: ${relative}`)
  }
}

const nextConfig = fs.readFileSync(path.join(root, 'next.config.ts'), 'utf8')
if (nextConfig.includes('ignoreBuildErrors')) {
  throw new Error('TypeScript build errors are still ignored')
}

const source = fs.readFileSync(path.join(root, 'src/services/execution-worker.ts'), 'utf8')
if (!source.includes("createWorker(QUEUE_NAME")) {
  throw new Error('Execution worker registration is missing')
}

const startScript = fs.readFileSync(path.join(root, '.zscripts/start.sh'), 'utf8')
if (!startScript.includes('REDIS_URL') || !startScript.includes('worker.js')) {
  throw new Error('Production startup does not enforce/start the durable worker')
}

for (const [file, needle] of forbidden) {
  const filePath = path.join(root, file)
  if (fs.existsSync(filePath) && fs.readFileSync(filePath, 'utf8').includes(needle)) {
    throw new Error(`Forbidden production configuration remains: ${file}:${needle}`)
  }
}

if (fs.existsSync(path.join(root, '.env'))) {
  throw new Error('A .env file must not be included in the production source archive')
}
if (fs.existsSync(path.join(root, 'db/custom.db'))) {
  throw new Error('Legacy SQLite database must not be packaged')
}

const packageJson = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'))
if (packageJson.dependencies?.next !== '16.5.2') throw new Error(`Next.js must be pinned to patched 16.5.2; found ${packageJson.dependencies?.next || 'missing'}`)
const lockfile = fs.readFileSync(path.join(root, 'bun.lock'), 'utf8')
if (!lockfile.includes('next@16.5.2')) throw new Error('bun.lock does not resolve Next.js 16.5.2')
if (lockfile.includes('\"next\": [\"next@16.1.3')) throw new Error('bun.lock still resolves vulnerable Next.js 16.1.3')
if (!lockfile.includes('@swc/helpers@0.5.24')) throw new Error('bun.lock is missing the Next.js 16.5.2 SWC helper version')
const caddyfile = fs.readFileSync(path.join(root, 'Caddyfile'), 'utf8')
if (caddyfile.includes('XTransformPort') || /reverse_proxy\s+localhost:\{query\./.test(caddyfile)) {
  throw new Error('Production Caddyfile must not proxy to a user-controlled localhost port')
}
if (!caddyfile.includes('localhost:{$PORT}')) throw new Error('Caddy must route to the deployment-controlled PORT')
if (!caddyfile.includes('max_size 4MB')) throw new Error('Caddy request-body limit is missing')
const loggerSource = fs.readFileSync(path.join(root, 'src/lib/logger.ts'), 'utf8')
if (!loggerSource.includes('crypto.randomUUID()')) throw new Error('Logger must generate request trace IDs with crypto.randomUUID()')
if (packageJson.scripts?.verifyProduction !== 'node scripts/verify-production.mjs') throw new Error('verifyProduction script is missing')
const sourceFiles = []
function collect(dir) {
  if (!fs.existsSync(dir)) return
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) collect(full)
    else if (/\.(ts|tsx|js|mjs)$/.test(entry.name)) sourceFiles.push(full)
  }
}
collect(path.join(root, 'src'))
if (sourceFiles.some(file => fs.readFileSync(file, 'utf8').includes('postgres_query'))) {
  throw new Error('Unsupported PostgreSQL node remains advertised or executable')
}
for (const file of sourceFiles) {
  if (file.includes(`${path.sep}__tests__${path.sep}`)) continue
  const text = fs.readFileSync(file, 'utf8')
  if (text.includes("'proj-1'") || text.includes('"proj-1"') || text.includes("'wf-1'") || text.includes('"wf-1"')) {
    throw new Error(`Placeholder production identifier remains: ${path.relative(root, file)}`)
  }
}


const loggerSourceV7 = fs.readFileSync(path.join(root, 'src/lib/logger.ts'), 'utf8')
if (!loggerSourceV7.includes('crypto.randomUUID()')) throw new Error('Logger must use node:crypto for request trace IDs')
const migrationSourceV7 = fs.readFileSync(path.join(root, 'supabase/migrations/0009_security_and_atomic_workflows.sql'), 'utf8')
for (const required of [
  'revoke all on function public.try_acquire_credential_refresh_lock',
  'revoke all on function public.consume_oauth_state',
  'create or replace function public.create_workflow_with_version',
  'create or replace function public.update_workflow_metadata',
]) if (!migrationSourceV7.includes(required)) throw new Error(`Missing production security primitive: ${required}`)
if (!fs.readFileSync(path.join(root, 'src/app/api/v1/workflows/route.ts'), 'utf8').includes("rpc('create_workflow_with_version'")) throw new Error('Workflow creation is not atomic')
if (!fs.readFileSync(path.join(root, 'src/app/api/v1/workflows/[id]/route.ts'), 'utf8').includes("rpc('update_workflow_metadata'")) throw new Error('Workflow metadata updates are not atomic')
if (fs.readFileSync(path.join(root, 'Caddyfile'), 'utf8').includes('XTransformPort')) throw new Error('Unsafe dynamic Caddy proxy remains')
const caddySourceV8 = fs.readFileSync(path.join(root, 'Caddyfile'), 'utf8')
if (!caddySourceV8.includes('max_size 4MB')) throw new Error('Production Caddyfile must enforce a request-body limit')
const validatorSource = read('src/services/execution-validator.ts')
if (!validatorSource.includes('const serialized = JSON.stringify(ctx)')) throw new Error('Execution validator must enforce a global serialized payload limit')
// Node executor sources: the registry composition root plus its category modules
// under src/services/node-executors/ (executor implementations moved there, same behavior).
const nodeExecutorSource = [read('src/services/node-executor-registry.ts'),
  ...fs.readdirSync(path.join(root, 'src/services/node-executors')).filter(f => f.endsWith('.ts')).map(f => read(`src/services/node-executors/${f}`))].join('\n')
if (!nodeExecutorSource.includes("code: 'INVALID_CONDITION'")) throw new Error('Conditions must fail closed on evaluator errors')
if (!nodeExecutorSource.includes("'set-cookie'")) throw new Error('HTTP node must filter sensitive response headers')
if (!nodeExecutorSource.includes("'proxy-authorization'")) throw new Error('HTTP node must filter authentication response headers')
const oauthSource = read('src/services/connectors/oauth-providers.ts')
if (!oauthSource.includes("clientAuthMethod: 'basic'")) throw new Error('OAuth providers must support provider-specific client authentication')
if (!oauthSource.includes("tokenContentType: 'json'")) throw new Error('OAuth providers must support JSON token requests')
if (!oauthSource.includes("Notion-Version': '2026-03-11'")) throw new Error('Notion OAuth must target the current supported API version')
if (!oauthSource.includes("authorizeUrl: 'https://api.notion.com/v1/oauth/authorize'")) throw new Error('Notion OAuth must use the documented public authorization endpoint')
if (!oauthSource.includes("extraParams: { owner: 'user' }")) throw new Error('Notion OAuth must request the required user owner mode')
if (!oauthSource.includes('includeScope: false')) throw new Error('Notion OAuth must not send an unsupported generic scope parameter')
if (!oauthSource.includes('headers.Authorization = `Basic')) throw new Error('Basic-auth OAuth providers must send credentials in Authorization')
if (!oauthSource.includes("body = JSON.stringify(params)")) throw new Error('JSON OAuth providers must send JSON token requests')
const environmentSource = read('src/services/environment-service.ts')
if (!environmentSource.includes("select('id, project_id, name, key, is_secret, created_at, updated_at')")) throw new Error('Environment persistence must use an explicit non-secret projection')

if (!caddySourceV8.includes('reverse_proxy localhost:{$PORT}')) throw new Error('Production Caddyfile must route only to the deployment-controlled web process')

const membershipMigrationV8 = fs.readFileSync(path.join(root, 'supabase/migrations/0010_invitation_and_membership_integrity.sql'), 'utf8')
for (const required of [
  "raw_user_meta_data->>'invited_org_id'",
  'update_organization_member_role',
  'remove_organization_member',
  'revoke all on function public.handle_new_user()',
]) if (!membershipMigrationV8.includes(required)) throw new Error(`Missing membership hardening primitive: ${required}`)

const hardeningIndexMigrationV8 = fs.readFileSync(path.join(root, 'supabase/migrations/0011_hardening_indexes.sql'), 'utf8')
if (!hardeningIndexMigrationV8.includes('idx_org_members_pending_invite_email')) throw new Error('Pending invitation uniqueness guard is missing')

const webhookHandlerV8 = fs.readFileSync(path.join(root, 'src/services/webhook-handler.ts'), 'utf8')
if (webhookHandlerV8.includes(".select('*')")) throw new Error('Webhook handler must use an explicit least-privilege column projection')

if (!fs.readFileSync(path.join(root, 'scripts/migrate-webhook-secrets.mjs'), 'utf8').includes('Query only still-plaintext rows')) throw new Error('Webhook secret migration must use mutation-safe pagination')


if (!fs.readFileSync(path.join(root, 'src/app/api/v1/webhooks/route.ts'), 'utf8').includes("secret: null")) throw new Error('Webhook creation must not persist plaintext secrets')
const webhookCrudSourceV11 = fs.readFileSync(path.join(root, 'src/app/api/v1/webhooks/route.ts'), 'utf8')
if (!webhookCrudSourceV11.includes("return created(provider === 'paypal' ? { ...data, secretConfigured: false } : externalProvider ? { ...data, secretConfigured: true } : { ...data, secret })")) throw new Error('Provider-supplied webhook secrets must never be echoed; only generated generic secrets may be returned')
if (!webhookCrudSourceV11.includes("signature_type: provider === 'generic' ? 'hmac_sha256' : provider")) throw new Error('Provider webhook signature strategy must be persisted')
const providerWebhookMigrationV11 = fs.readFileSync(path.join(root, 'supabase/migrations/0033_provider_webhook_triggers.sql'), 'utf8')
for (const required of ['signature_type', 'event_types', 'webhooks_signature_type_check']) if (!providerWebhookMigrationV11.includes(required)) throw new Error(`Provider webhook trigger migration missing ${required}`)
const providerExpansionMigrationV12 = fs.readFileSync(path.join(root, 'supabase/migrations/0050_github_shopify_webhook_signatures.sql'), 'utf8')
for (const required of ["'github'", "'shopify'", 'webhooks_signature_type_check']) if (!providerExpansionMigrationV12.includes(required)) throw new Error(`GitHub/Shopify webhook migration missing ${required}`)
const webhookEventTypeSourceV12 = fs.readFileSync(path.join(root, 'src/services/webhook-event-type.ts'), 'utf8')
for (const required of ['x-github-event', 'x-shopify-topic']) if (!webhookEventTypeSourceV12.includes(required)) throw new Error(`Native provider event filtering missing ${required}`)
const webhookSignatureSourceV11 = fs.readFileSync(path.join(root, 'src/services/webhook-signatures.ts'), 'utf8')
// AUDIT fix: the constant-time comparison now lives in the shared lib/crypto
// constantTimeEquals (one implementation for all six compare sites), so the
// guard checks that webhook-signatures uses it and that lib/crypto itself
// still performs the raw timingSafeEqual.
const cryptoCompareSourceV11 = fs.readFileSync(path.join(root, 'src/lib/crypto.ts'), 'utf8')
for (const required of ['verifyLaylaFlowHmac', 'verifyStripeWebhookSignature', 'verifyGitHubWebhookSignature', 'verifyShopifyWebhookSignature', 'STRIPE_SIGNATURE_TOLERANCE_MS', 'constantTimeEquals']) if (!webhookSignatureSourceV11.includes(required)) throw new Error(`Provider webhook signature verification missing ${required}`)
for (const required of ['timingSafeEqual', 'createHash']) if (!cryptoCompareSourceV11.includes(required)) throw new Error(`Shared constant-time compare must keep using timing-safe primitives`)
const webhookUpdateRouteV12 = fs.readFileSync(path.join(root, 'src/app/api/v1/webhooks/[id]/route.ts'), 'utf8')
for (const required of ['async PATCH', 'verifyOrgAccess', 'encryptCredential', 'signingSecret']) if (!webhookUpdateRouteV12.includes(required)) throw new Error(`Provider webhook secret update contract missing ${required}`)
const webhookUiSourceV11 = read('src/components/webhooks/webhooks-page.tsx')
// AUDIT fix context: Stripe endpoints are now registered via a saved Stripe API
// credential (the signing secret is fetched from Stripe at registration), so
// the UI marker is the credential picker rather than a manual secret field.
for (const required of ['Create endpoint', 'Stripe API credential', 'GitHub webhook secret', 'Shopify API credential', 'Update secret', 'Rotate secret', '/api/v1/webhooks', 'owner/admin']) if (!webhookUiSourceV11.includes(required)) throw new Error(`Webhook management UI missing ${required}`)
if (!read('src/components/layout/app-shell.tsx').includes("case 'webhooks': return <WebhooksPage />")) throw new Error('Webhook management page is not routed in the app shell')
// The Webhook Triggers sidebar entry was deliberately removed (b9ff15bf):
// webhook management stays routed in the app shell and reachable by URL, with
// the header breadcrumb still carrying its page title.
if (!read('src/components/layout/header.tsx').includes("'webhooks': 'Webhook Triggers'")) throw new Error('Webhook management page lost its breadcrumb title')
if (!fs.existsSync(path.join(root, 'src/app/api/webhooks/[path]/route.ts'))) throw new Error('Dynamic webhook endpoint route is missing')
if (!read('src/app/api/webhooks/[path]/route.ts').includes("export { POST } from '../route'")) throw new Error('Dynamic webhook endpoint must share the secured ingress implementation')
if (!fs.readFileSync(path.join(root, 'src/app/api/webhooks/route.ts'), 'utf8').includes("url.pathname.replace(/^\\/api\\/webhooks\\/?/, '').replace(/\\/$/, '')")) throw new Error('Webhook ingress path must be normalized before endpoint lookup')
if (!fs.readFileSync(path.join(root, 'scripts/migrate-webhook-secrets.mjs'), 'utf8').includes('secret_encrypted')) throw new Error('Legacy webhook-secret migration is missing')
if (!fs.readFileSync(path.join(root, 'src/services/webhook-handler.ts'), 'utf8').includes('deliveryAttached')) throw new Error('Webhook delivery finalization must preserve attached idempotency reservations')
if (!fs.readFileSync(path.join(root, 'src/services/stuck-execution-cleanup.ts'), 'utf8').includes("reconcile_webhook_deliveries")) throw new Error('Webhook delivery reconciliation watchdog is missing')
if (!fs.readFileSync(path.join(root, 'supabase/migrations/0026_webhook_delivery_reconciliation.sql'), 'utf8').includes('reconcile_webhook_deliveries')) throw new Error('Webhook delivery reconciliation migration is missing')
if (!fs.existsSync(path.join(root, 'src/lib/redaction.ts'))) throw new Error('Sensitive execution-output redaction utility is missing')
const webhookRecoveryMigration = fs.readFileSync(path.join(root, 'supabase/migrations/0020_webhook_reservation_recovery.sql'), 'utf8')
for (const required of [
  'attached_at timestamptz',
  "created_at < now() - interval '2 minutes'",
  'attached_at is null',
]) {
  if (!webhookRecoveryMigration.includes(required)) throw new Error(`Webhook reservation recovery is missing: ${required}`)
}




if (!nodeExecutorSource.includes("import crypto from 'node:crypto'")) throw new Error('Node executor registry must import node:crypto')
const engineSource = fs.readFileSync(path.join(root, 'src/services/execution-engine.ts'), 'utf8')
for (const needle of ['executionAbortControllers', 'checkpoint_node_success', 'selectedBranch']) {
  if (!engineSource.includes(needle)) throw new Error(`Execution engine hardening missing: ${needle}`)
}
const workerSource = fs.readFileSync(path.join(root, 'src/worker.ts'), 'utf8')
if (!workerSource.includes('startStuckExecutionCleanup()')) throw new Error('Stuck execution watchdog is not started by the worker')
if (!workerSource.includes('startAgentMemorySweep()') || !workerSource.includes('stopAgentMemorySweep()')) throw new Error('Agent memory retention sweep is not started and stopped by the worker')
if (!read('src/services/agent-memory-sweep.ts').includes("rpc('purge_expired_agent_memories'")) throw new Error('Agent memory retention sweep must erase expired text through the database function')
const memberSql = fs.readFileSync(path.join(root, 'supabase/migrations/0010_invitation_and_membership_integrity.sql'), 'utf8')
if (!memberSql.includes('The invitation row is authoritative')) throw new Error('Invitation role must be database-authoritative')
if (!fs.readFileSync(path.join(root, 'supabase/migrations/0012_atomic_member_invites.sql'), 'utf8').includes('activate_existing_organization_member')) throw new Error('Atomic existing-user invitation primitive is missing')


for (const migration of ['0015_authorize_workflow_rpcs.sql', '0016_webhook_idempotency.sql', '0017_execution_checkpoint_and_webhook_fix.sql', '0018_rls_lockdown.sql', '0019_workflow_rpc_role_enforcement.sql']) {
  if (!fs.existsSync(path.join(root, 'supabase/migrations', migration))) throw new Error(`Missing production migration: ${migration}`)
}
const workflowRpcRole = fs.readFileSync(path.join(root, 'supabase/migrations/0019_workflow_rpc_role_enforcement.sql'), 'utf8')
for (const required of [
  "actor_role not in ('owner','admin')",
  'actor is not authorized to create workflows',
  'actor is not authorized to update workflows',
]) {
  if (!workflowRpcRole.includes(required)) throw new Error(`Workflow RPC role enforcement is missing: ${required}`)
}
const workflowRpc = fs.readFileSync(path.join(root, 'supabase/migrations/0015_authorize_workflow_rpcs.sql'), 'utf8')
for (const required of ['p_actor_user_id uuid', 'create or replace function public.save_workflow_revision', 'create or replace function public.update_workflow_metadata']) {
  if (!workflowRpc.includes(required)) throw new Error(`Missing workflow RPC authorization primitive: ${required}`)
}
const webhookIdempotency = fs.readFileSync(path.join(root, 'supabase/migrations/0016_webhook_idempotency.sql'), 'utf8')
for (const required of ['webhook_deliveries', 'reserve_webhook_delivery', 'finish_webhook_delivery', 'release_webhook_delivery']) {
  if (!webhookIdempotency.includes(required)) throw new Error(`Missing webhook idempotency primitive: ${required}`)
}
const validationSource = fs.readFileSync(path.join(root, 'src/lib/validations.ts'), 'utf8')
for (const required of ['at most 500 nodes', 'at most 2000 edges', '2 MiB production limit', 'Trigger data exceeds 500 KB']) {
  if (!validationSource.includes(required)) throw new Error(`Missing input-size guard: ${required}`)
}
const urlSafetySource = fs.readFileSync(path.join(root, 'src/lib/url-safety.ts'), 'utf8')
if (!urlSafetySource.includes('::ffff:')) throw new Error('IPv4-mapped IPv6 SSRF guard is missing')
const aiSource = fs.readFileSync(path.join(root, 'src/services/ai-orchestrator.ts'), 'utf8')
if (aiSource.includes('toolRegistryMap')) throw new Error('AI tool registry must not use process-global mutable state')
if (aiSource.includes('localTool || toolRegistry')) throw new Error('AI execution must remain request-scoped')
if (!aiSource.includes('MAX_LLM_RESPONSE_BYTES')) throw new Error('LLM response size guard is missing')
const safeEvaluatorSource = fs.readFileSync(path.join(root, 'src/services/safe-evaluator.ts'), 'utf8')
for (const required of ['MAX_CALLBACK_ITERATIONS', 'MAX_EVALUATION_STEPS', 'Expression evaluation exceeds the maximum execution budget']) if (!safeEvaluatorSource.includes(required)) throw new Error(`Safe evaluator execution budget missing: ${required}`)

const startSource = fs.readFileSync(path.join(root, '.zscripts/start.sh'), 'utf8')
if (!startSource.includes('LAYLAFLOW_HOSTNAME:-${LAYLAFLOW_HOSTNAME:-127.0.0.1}}')) throw new Error('Web process must bind localhost by default behind Caddy')
const breakerSource = fs.readFileSync(path.join(root, 'src/services/circuit-breaker.ts'), 'utf8')
if (!breakerSource.includes('halfOpenProbes >= this.config.halfOpenMaxProbes')) throw new Error('Circuit breaker half-open probe limit is missing')

const loggerSourceV9 = fs.readFileSync(path.join(root, 'src/lib/logger.ts'), 'utf8')
if (!loggerSourceV9.includes('crypto.randomUUID()')) throw new Error('Logger must import node:crypto')
const migration17 = fs.readFileSync(path.join(root, 'supabase/migrations/0017_execution_checkpoint_and_webhook_fix.sql'), 'utf8')
if (!migration17.includes('attach_webhook_delivery')) throw new Error('Webhook idempotency attachment migration missing')
if (!migration17.includes('checkpoint_node_success')) throw new Error('Execution checkpoint migration missing')
const atomicCheckpointMigration = fs.readFileSync(path.join(root, 'supabase/migrations/0119_atomic_execution_checkpoints.sql'), 'utf8')
for (const required of ['for update', 'CHECKPOINT_PARENT_UPDATE_FAILED', "errcode = '40001'", 'revoke all on function public.fail_node_and_execution']) {
  if (!atomicCheckpointMigration.includes(required)) throw new Error(`Atomic execution checkpoint migration is missing: ${required}`)
}
if (!fs.existsSync(path.join(root, 'supabase/tests/0119_atomic_execution_checkpoints.sql'))) throw new Error('Atomic execution checkpoint rollback test is missing')
if (!fs.readFileSync(path.join(root, 'scripts/test-disposable-db.mjs'), 'utf8').includes('supabase/tests/0119_atomic_execution_checkpoints.sql')) throw new Error('Disposable DB runner does not execute atomic checkpoint rollback test')
const cancellationTreeMigration = fs.readFileSync(path.join(root, 'supabase/migrations/0120_atomic_execution_tree_cancellation.sql'), 'utf8')
for (const required of ['cancel_execution_tree', 'reconcile_timed_out_execution_trees', 'reconcile_cancelled_execution_trees', 'order by id', "'EXECUTION_OUTCOME_UNKNOWN'", 'to service_role']) {
  if (!cancellationTreeMigration.includes(required)) throw new Error(`Atomic execution-tree cancellation is missing: ${required}`)
}
const parallelStartMigration = fs.readFileSync(path.join(root, 'supabase/migrations/0121_atomic_parallel_node_start.sql'), 'utf8')
for (const required of ['begin_parallel_node_executions', 'item_count > 8', 'for update', "execution_row.worker_lease_id is distinct from p_worker_id", "'formula', 'condition', 'merge'", 'to service_role']) {
  if (!parallelStartMigration.includes(required)) throw new Error(`Atomic parallel-wave start is missing: ${required}`)
}
const branchStartMigration = fs.readFileSync(path.join(root, 'supabase/migrations/0229_branch_parallel_node_start.sql'), 'utf8')
for (const required of ['begin_branch_node_executions', 'item_count < 2', 'item_count > 8', 'for update', "execution_row.worker_lease_id is distinct from p_worker_id", "'http_request', 'slack_message'", "'custom_connector', 'integration_action'", 'to service_role']) {
  if (!branchStartMigration.includes(required)) throw new Error(`Branch-wave start migration is missing: ${required}`)
}
if (!fs.readFileSync(path.join(root, 'scripts/test-disposable-db.mjs'), 'utf8').includes('supabase/tests/0229_branch_parallel_node_start.sql')) throw new Error('Disposable DB runner does not execute the branch-wave start regression')
const breakpointMigration = fs.readFileSync(path.join(root, 'supabase/migrations/0231_breakpoint_pause_resume.sql'), 'utf8')
for (const required of ['pause_execution_for_breakpoint', 'resume_execution_from_breakpoint', "wait_kind = 'breakpoint'", "wait_kind is distinct from 'breakpoint'", "(raw_node->'data') - 'breakpoint'", "'BREAKPOINT_RESUMED'", 'for update', 'to service_role']) {
  if (!breakpointMigration.includes(required)) throw new Error(`Breakpoint pause/release migration is missing: ${required}`)
}
if (!fs.readFileSync(path.join(root, 'scripts/test-disposable-db.mjs'), 'utf8').includes('supabase/tests/0231_breakpoint_pause_resume.sql')) throw new Error('Disposable DB runner does not execute the breakpoint pause/release regression')
const executionEngineBreakpoints = fs.readFileSync(path.join(root, 'src/services/execution-engine.ts'), 'utf8')
if (!executionEngineBreakpoints.includes("rpc('pause_execution_for_breakpoint'")) throw new Error('The engine never pauses debug runs at breakpoints')
if (!executionEngineBreakpoints.includes('shouldPauseAtBreakpoint(node, triggerData)')) throw new Error('The breakpoint pause does not gate on the debug marker')
if (!executionEngineBreakpoints.includes('hasBreakpoint(candidate)')) throw new Error('Breakpoint nodes can join parallel waves')
const breakpointExecuteRoute = fs.readFileSync(path.join(root, 'src/app/api/v1/workflows/[id]/execute/route.ts'), 'utf8')
if (!breakpointExecuteRoute.includes('DEBUG_RUN_MARKER') || !breakpointExecuteRoute.includes('allowInactive ? { [DEBUG_RUN_MARKER]: true } : {}')) throw new Error('Manual app runs do not carry the debug marker')
const breakpointContinueRoute = fs.readFileSync(path.join(root, 'src/app/api/v1/executions/[id]/continue/route.ts'), 'utf8')
for (const required of ["rpc('resume_execution_from_breakpoint'", "triggeredBy: 'breakpoint_resume'", "execution.wait_kind !== 'breakpoint'"]) {
  if (!breakpointContinueRoute.includes(required)) throw new Error(`Breakpoint continue route is missing: ${required}`)
}
const parallelPolicy = fs.readFileSync(path.join(root, 'src/services/execution-parallel-policy.ts'), 'utf8')
for (const required of ['DEFAULT_PURE_NODE_CONCURRENCY', 'MAX_PURE_NODE_CONCURRENCY', "'formula'", "'condition'", "'merge'"]) {
  if (!parallelPolicy.includes(required)) throw new Error(`Pure-node parallel policy is missing: ${required}`)
}
const executionEngineParallel = fs.readFileSync(path.join(root, 'src/services/execution-engine.ts'), 'utf8')
for (const required of ["rpc('begin_parallel_node_executions'", 'Promise.all(wave.map(async item', 'wave.sort((left, right)', 'markUncommittedWaveNodes']) {
  if (!executionEngineParallel.includes(required)) throw new Error(`Deterministic parallel execution is missing: ${required}`)
}
if (!executionEngineParallel.includes("rpc('begin_branch_node_executions'")) throw new Error('Branch waves do not use the atomic branch-wave start RPC')
if (!executionEngineParallel.includes("rpc('cancel_execution_tree'")) throw new Error('Execution cancellation does not use the atomic descendant-tree RPC')
const fencedChildCreationMigration = fs.readFileSync(path.join(root, 'supabase/migrations/0123_fenced_subworkflow_child_creation.sql'), 'utf8')
for (const required of ['create_subworkflow_execution', 'parent_row.current_node_id is distinct from p_parent_node_id', 'parent_row.worker_lease_id is distinct from p_parent_worker_id', 'for update', 'to service_role']) {
  if (!fencedChildCreationMigration.includes(required)) throw new Error(`Fenced nested child creation is missing: ${required}`)
}
if (!executionEngineParallel.includes("rpc('create_subworkflow_execution'")) throw new Error('Nested child creation is not fenced by the parent worker lease')
const safeParallelRecoveryMigration = fs.readFileSync(path.join(root, 'supabase/migrations/0122_safe_parallel_checkpoint_recovery.sql'), 'utf8')
for (const required of ['PARALLEL_WAVE_INTERRUPTED_SAFE', 'WORKER_CRASH_DURING_NODE', "return 'safe_to_resume'", "return 'ambiguous_failed'"]) {
  if (!safeParallelRecoveryMigration.includes(required)) throw new Error(`Safe parallel checkpoint recovery is missing: ${required}`)
}
const executionWorkerParentGuard = fs.readFileSync(path.join(root, 'src/services/execution-worker.ts'), 'utf8')
if (!executionWorkerParentGuard.includes('parent_execution_id') || !executionWorkerParentGuard.includes("!['running', 'interrupted'].includes(String(parent.status))")) throw new Error('Queued child executions must verify their parent remains active')
const timeoutCleanupParallel = fs.readFileSync(path.join(root, 'src/services/stuck-execution-cleanup.ts'), 'utf8')
if (!timeoutCleanupParallel.includes("rpc('reconcile_timed_out_execution_trees'")) throw new Error('Timed-out descendant trees are not reconciled')
if (!timeoutCleanupParallel.includes("rpc('reconcile_cancelled_execution_trees'")) throw new Error('Late descendants of cancelled executions are not reconciled')
const parallelHistoryUi = fs.readFileSync(path.join(root, 'src/components/executions/execution-detail-page.tsx'), 'utf8')
if (!parallelHistoryUi.includes('data-testid="parallel-execution-summary"') || !parallelHistoryUi.includes('stable node-ID order')) throw new Error('Execution history does not expose parallel fan-out semantics')
if (!parallelHistoryUi.includes('data-testid="cancel-execution-tree"') || !parallelHistoryUi.includes('Reconcile descendants')) throw new Error('Execution detail does not expose descendant cancellation controls')
const cancellationRouteUi = fs.readFileSync(path.join(root, 'src/app/api/v1/executions/[id]/cancel/route.ts'), 'utf8')
if (!cancellationRouteUi.includes("'timeout'") || !cancellationRouteUi.includes("'cancelled'")) throw new Error('Cancellation API cannot retry descendant cleanup for terminal roots')
const browserExecutionTests = fs.readFileSync(path.join(root, 'scripts/e2e-browser.cjs'), 'utf8')
for (const required of ["name: 'Run', exact: true", "name: 'Cancel run', exact: true", "getByTestId('parallel-execution-summary')", "cancelledDelay.error?.code !== 'EXECUTION_CANCELLED'"]) {
  if (!browserExecutionTests.includes(required)) throw new Error(`Browser execution verification is missing: ${required}`)
}
const disposableSqlRunner = fs.readFileSync(path.join(root, 'scripts/test-disposable-db.mjs'), 'utf8')
for (const file of ['supabase/tests/0120_atomic_execution_tree_cancellation.sql', 'supabase/tests/0121_atomic_parallel_node_start.sql', 'supabase/tests/0122_safe_parallel_checkpoint_recovery.sql', 'supabase/tests/0123_fenced_subworkflow_child_creation.sql']) {
  if (!disposableSqlRunner.includes(file)) throw new Error(`Disposable DB runner is missing ${file}`)
}

const workerRecoverySource = fs.readFileSync(path.join(root, 'src/services/execution-worker.ts'), 'utf8')
for (const required of ['recoverPendingExecutions', 'PENDING_EXECUTION_RECOVERY_INTERVAL_MS', 'requeue']) {
  if (!workerRecoverySource.includes(required)) throw new Error(`Durable pending-execution recovery is missing: ${required}`)
}
for (const required of ['STALE_RUNNING_EXECUTION_LEASE_MS', 'stale running execution', "rpc('reconcile_stale_execution'", 'recovery-${executionId}-']) {
  if (!workerRecoverySource.includes(required)) throw new Error(`Stale running-execution recovery is missing: ${required}`)
}
const staleRecoveryMigration = fs.readFileSync(path.join(root, 'supabase/migrations/0046_atomic_stale_execution_reconciliation.sql'), 'utf8')
for (const required of ['reconcile_stale_execution', 'begin_node_execution', "return 'safe_to_resume'", "return 'ambiguous_failed'", "return 'lease_lost'", "'outcome', 'unknown'"]) {
  if (!staleRecoveryMigration.includes(required)) throw new Error(`Atomic stale-execution reconciliation is missing: ${required}`)
}
if (!fs.existsSync(path.join(root, 'supabase/tests/0046_stale_execution_recovery.sql'))) throw new Error('Stale execution recovery SQL regression test is missing')
const safeRetrySource = fs.readFileSync(path.join(root, 'src/services/safe-node-retry.ts'), 'utf8')
for (const required of ['safeToRetry', 'retryable === true', 'maxRetriesCeiling', ': 3, Math.trunc(options.maxRetries)', 'EXECUTION_ABORTED']) {
  if (!safeRetrySource.includes(required)) throw new Error(`Safe node retry policy is missing: ${required}`)
}
const engineRetrySource = fs.readFileSync(path.join(root, 'src/services/execution-engine.ts'), 'utf8')
const nodeRunnerRetrySource = fs.readFileSync(path.join(root, 'src/services/execution-node-runner.ts'), 'utf8')
for (const required of ['executeNodeWithSafeRetries', 'retry_count: result.retryCount']) {
  if (!engineRetrySource.includes(required)) throw new Error(`Workflow safe retry integration is missing: ${required}`)
}
// The safe-method list lives with the retry policy modules (moved out of the node runner by the per-node retry policy work).
const retryPolicySources = ['src/services/execution-retry-policy.ts', 'src/services/node-retry-policy.ts'].map(file => fs.readFileSync(path.join(root, file), 'utf8'))
if (!retryPolicySources.every(source => source.includes("['GET', 'HEAD', 'OPTIONS']"))) throw new Error('Workflow safe retry integration is missing: only GET, HEAD and OPTIONS may be retried automatically')
if (!fs.existsSync(path.join(root, 'scripts/test-execution-lease-concurrency.sh'))) throw new Error('Concurrent execution lease regression test is missing')
const engineRecoverySource = fs.readFileSync(path.join(root, 'src/services/execution-engine.ts'), 'utf8')
if (!engineRecoverySource.includes("rpc('begin_node_execution'")) throw new Error('Workflow node starts are not fenced by an atomic worker lease check')
const webhookRecovery = fs.readFileSync(path.join(root, 'supabase/migrations/0020_webhook_reservation_recovery.sql'), 'utf8')
for (const required of [
  'attached_at',
  'reservation_token',
  "created_at < now() - interval '2 minutes'",
  'reservation_token = p_execution_id',
  'grant execute on function public.reserve_webhook_delivery(text,text,text) to service_role',
]) {
  if (!webhookRecovery.includes(required)) throw new Error(`Webhook reservation recovery is missing: ${required}`)
}
const streamSource = fs.readFileSync(path.join(root, 'src/services/ai-orchestrator.ts'), 'utf8')
if (!streamSource.includes("{ error: 'Stream error' }")) throw new Error('SSE stream error payload must be sanitized')
const redactionSource = fs.readFileSync(path.join(root, 'src/lib/redaction.ts'), 'utf8')
if (!redactionSource.includes('sanitizeErrorMessage')) throw new Error('Error message sanitization utility is missing')
const executionDetail = fs.readFileSync(path.join(root, 'src/app/api/v1/executions/[id]/route.ts'), 'utf8')
if (!executionDetail.includes("error: redactSensitive(decodeSensitiveField('executions', 'error', resource.error))")) throw new Error('Execution detail error payload must be redacted')
const apiHandler = fs.readFileSync(path.join(root, 'src/lib/api-handler.ts'), 'utf8')
if (apiHandler.includes('logger.error({ err, method, url: req.url }')) throw new Error('API error logs must not include raw request URLs/query strings')

if (!fs.readFileSync(path.join(root, 'src/services/connectors/registry.ts'), 'utf8').includes('onParentAbort')) throw new Error('Connector cancellation propagation is missing')
const rlsLockdown = fs.readFileSync(path.join(root, 'supabase/migrations/0018_rls_lockdown.sql'), 'utf8')
for (const required of [
  'revoke all on table %I from public, anon, authenticated',
  'revoke all on function public.create_workflow_with_version',
  'grant execute on function public.create_workflow_with_version(text, text, text, text, jsonb, boolean, jsonb, uuid, uuid) to service_role',
  'grant execute on function public.match_knowledge_base(text, extensions.vector(1536), integer, real) to authenticated',
]) {
  if (!rlsLockdown.includes(required)) throw new Error(`RLS lockdown is missing: ${required}`)
}
const workflowUpdateRoute = fs.readFileSync(path.join(root, 'src/app/api/v1/workflows/[id]/route.ts'), 'utf8')
if (!workflowUpdateRoute.includes("const denial = requireOrgRole(ctx, ['owner', 'admin'])")) throw new Error('Workflow updates must be restricted to owners/admins')
const aiOrchestratorSourceV10 = fs.readFileSync(path.join(root, 'src/services/ai-orchestrator.ts'), 'utf8')
if (!aiOrchestratorSourceV10.includes('input_schema')) throw new Error('Anthropic tool schema mapping is missing')
if (!aiOrchestratorSourceV10.includes('tool_result')) throw new Error('Anthropic tool result mapping is missing')
if (!aiOrchestratorSourceV10.includes("messages.push({ role: 'assistant', content: response.content, ...(response.toolCalls.length ? { tool_calls: response.toolCalls } : {}) })") && !aiOrchestratorSourceV10.includes("messages.push({ role: 'assistant', content: response.content, tool_calls: response.toolCalls })")) throw new Error('Agent tool transcript is not emitted atomically')
const httpNodeSourceV10 = read('src/services/node-executors/http.ts')
if (!httpNodeSourceV10.includes("'content-length'") || !httpNodeSourceV10.includes("'transfer-encoding'")) throw new Error('HTTP hop-by-hop header filtering is missing')
const knowledgeRouteSourceV10 = fs.readFileSync(path.join(root, 'src/app/api/v1/knowledge-base/route.ts'), 'utf8')
if (!knowledgeRouteSourceV10.includes("Insufficient organization permissions")) throw new Error('Knowledge-base mutation authorization is missing')
const paginationSourceV10 = fs.readFileSync(path.join(root, 'src/lib/api-handler.ts'), 'utf8')
if (!paginationSourceV10.includes('allowedSortBy')) throw new Error('Resource-scoped pagination sort allowlist is missing')

if (!fs.readFileSync(path.join(root, 'src/services/dag-validator.ts'), 'utf8').includes('sourceHandle=true or false')) throw new Error('Condition branch validation is missing')

if (!fs.readFileSync(path.join(root, 'scripts/e2e-smoke.mjs'), 'utf8').includes('/execute')) throw new Error('E2E smoke must exercise real execution')


const executeWorkflowRoute = fs.readFileSync(path.join(root, 'src/app/api/v1/workflows/[id]/execute/route.ts'), 'utf8')
if (!executeWorkflowRoute.includes('requireActive: true')) throw new Error('Manual workflow execution must reject inactive/invalid workflows')
const invitationAuthMigration = fs.readFileSync(path.join(root, 'supabase/migrations/0021_invitation_actor_authorization.sql'), 'utf8')
for (const required of ['p_actor_user_id uuid', 'only owner may grant owner role', 'invited_by uuid', 'create_organization_invitation']) {
  if (!invitationAuthMigration.includes(required)) throw new Error(`Owner invitation authorization is missing: ${required}`)
}
const invitationService = fs.readFileSync(path.join(root, 'src/lib/supabase-service.ts'), 'utf8')
if (!invitationService.includes("rpc('create_organization_invitation_within_limit'")) throw new Error('Invitation creation must use the actor-bound database function through the member-limit wrapper')
if (!fs.readFileSync(path.join(root, 'supabase/migrations/0148_member_limit_atomic.sql'), 'utf8').includes('public.create_organization_invitation(p_org_id, p_actor_user_id, p_email, p_role)')) throw new Error('The member-limit wrapper must call the actor-bound invitation function')
const projectDeleteSource = fs.readFileSync(path.join(root, 'src/app/api/v1/projects/[id]/route.ts'), 'utf8')
if (!projectDeleteSource.includes("requireOrgRole(ctx, ['owner', 'admin'])")) throw new Error('Project deletion must be restricted to owners/admins')
const workflowRollbackSource = fs.readFileSync(path.join(root, 'src/app/api/v1/workflows/[id]/rollback/route.ts'), 'utf8')
if (!workflowRollbackSource.includes("requireOrgRole(ctx, ['owner', 'admin'])")) throw new Error('Workflow rollback must be restricted to owners/admins')
const environmentRouteSource = fs.readFileSync(path.join(root, 'src/app/api/v1/environments/route.ts'), 'utf8')
if (!environmentRouteSource.includes("async DELETE(req, ctx, _params) {\n    const denial = requireOrgRole(ctx, ['owner', 'admin'])")) throw new Error('Environment deletion must be restricted to owners/admins')
const integrationExecuteSource = fs.readFileSync(path.join(root, 'src/app/api/v1/integrations/[key]/execute/route.ts'), 'utf8')
if (!integrationExecuteSource.includes("requireOrgRole(ctx, ['owner', 'admin'])")) throw new Error('Direct credential-backed integration execution must be restricted to owners/admins')
const paginationHandlerSource = fs.readFileSync(path.join(root, 'src/lib/api-handler.ts'), 'utf8')
if (!paginationHandlerSource.includes('pageSize')) throw new Error('Validated pagination must preserve pageSize client compatibility')
if (!paginationHandlerSource.includes("'Invalid sortBy parameter'")) throw new Error('Pagination sortBy allowlist is missing')
const workerFailureSource = fs.readFileSync(path.join(root, 'src/services/execution-worker.ts'), 'utf8')
if (!workerFailureSource.includes('markExecutionFailed(executionId, message, WORKER_ID)')) throw new Error('Worker failure fencing is missing')
const safeEvalFinal = fs.readFileSync(path.join(root, 'src/services/safe-evaluator.ts'), 'utf8')
for (const required of ['MAX_CALLBACK_ITERATIONS', 'MAX_EVALUATION_STEPS', 'Expression evaluation exceeds the maximum execution budget']) {
  if (!safeEvalFinal.includes(required)) throw new Error(`Safe evaluator execution budget missing: ${required}`)
}
const credentialVaultFinal = fs.readFileSync(path.join(root, 'src/services/credential-vault.ts'), 'utf8')
if (!credentialVaultFinal.includes('if (!Number.isFinite(expiresMs)) return true')) throw new Error('Malformed OAuth expiry values must fail safe')

const apiHandlerFinal = fs.readFileSync(path.join(root, 'src/lib/api-handler.ts'), 'utf8')
if (!apiHandlerFinal.includes("response.headers.set('Cache-Control', 'no-store, private')")) throw new Error('Authenticated API responses must be non-cacheable')
if (!apiHandlerFinal.includes("headers['Cache-Control'] = 'no-store, private'")) throw new Error('Rate-limit responses must be non-cacheable')
if (apiHandlerFinal.includes(".select('*')")) throw new Error('Organization access helper must use explicit column projections')
const aiFinal = fs.readFileSync(path.join(root, 'src/services/ai-orchestrator.ts'), 'utf8')
if (!aiFinal.includes('sanitizeErrorMessage(typeof error?.message ===')) throw new Error('LLM provider errors must be sanitized before propagation')
if (aiFinal.includes('registerTool(') || aiFinal.includes('unregisterTool(')) throw new Error('Global AI tool registration API must remain removed')
const supabaseServiceFinal = fs.readFileSync(path.join(root, 'src/lib/supabase-service.ts'), 'utf8')
for (const forbiddenHelper of ['getProjects(', 'getWorkflows(', 'createExecution(', 'getExecutions(', 'getCredentials(', 'addCredential(', 'getKnowledgeBase(', 'deleteKnowledgeItem(']) {
  if (supabaseServiceFinal.includes(`export async function ${forbiddenHelper}`)) throw new Error(`Dead service-role helper remains: ${forbiddenHelper}`)
}
const membershipIntegrity22 = fs.readFileSync(path.join(root, 'supabase/migrations/0022_membership_integrity_constraints.sql'), 'utf8')
for (const required of ['idx_org_members_org_lower_email', 'idx_org_members_one_active_user', 'organization_members_status_user_consistency']) {
  if (!membershipIntegrity22.includes(required)) throw new Error(`Membership integrity constraint missing: ${required}`)
}
const invitationSql21 = fs.readFileSync(path.join(root, 'supabase/migrations/0021_invitation_actor_authorization.sql'), 'utf8')
if (!invitationSql21.includes('p_role = \'owner\' and actor_role <> \'owner\'')) throw new Error('Owner invitation actor restriction missing')
const agentTest = fs.readFileSync(path.join(root, 'src/__tests__/06-agent-iteration-limit.test.ts'), 'utf8')
if (agentTest.includes('registerTool') || agentTest.includes('unregisterTool')) throw new Error('Agent regression test still depends on global tool state')
if (!agentTest.includes('new Response(JSON.stringify')) throw new Error('Agent regression test must exercise real Response bodies')
console.log('Production static verification passed.')
const leaseAndWebhookIntegrity = fs.readFileSync(path.join(root, 'supabase/migrations/0024_webhook_and_node_lease_integrity.sql'), 'utf8')
for (const required of [
  'add column if not exists worker_lease_id uuid',
  'get diagnostics inserted = row_count',
  "finish_webhook_delivery(text,text,text,text)",
  'p_reservation_token',
  'grant execute on function public.finish_webhook_delivery(text,text,text,text) to service_role',
]) {
  if (!leaseAndWebhookIntegrity.includes(required)) throw new Error(`Execution/webhook integrity migration is missing: ${required}`)
}
const executionEngineQueueRecovery = fs.readFileSync(path.join(root, 'src/services/execution-engine.ts'), 'utf8')
if (!executionEngineQueueRecovery.includes('Execution persisted but queue publication failed; durable recovery will retry')) throw new Error('Persisted executions must survive transient queue publication failures')
const enqueueFailureAt = executionEngineQueueRecovery.indexOf("'Execution persisted but queue publication failed; durable recovery will retry'")
const enqueueCatchStart = executionEngineQueueRecovery.lastIndexOf('} catch (error) {', enqueueFailureAt)
const enqueueCatchBody = executionEngineQueueRecovery.slice(enqueueCatchStart, executionEngineQueueRecovery.indexOf('\n    }', enqueueFailureAt))
if (enqueueCatchBody.includes("status: 'failed'") || enqueueCatchBody.includes('throw error')) throw new Error('Queue publication failure must preserve the durable execution for recovery')
const webhookHandlerFinal = fs.readFileSync(path.join(root, 'src/services/webhook-handler.ts'), 'utf8')
if (!webhookHandlerFinal.includes('p_reservation_token: executionId')) throw new Error('Webhook delivery finalization must be reservation-token fenced')
if (!webhookHandlerFinal.includes('background: false')) throw new Error('Webhook execution must not be published before idempotency finalization')
if (webhookHandlerFinal.indexOf("rpc('finish_webhook_delivery'") > webhookHandlerFinal.indexOf("await enqueue('executions'")) throw new Error('Webhook execution queue publication must follow delivery finalization')
if (!webhookHandlerFinal.includes('queue recovery will publish it')) throw new Error('Webhook queue failures must preserve pending execution for recovery')
const apiClientFinal = fs.readFileSync(path.join(root, 'src/lib/api-client.ts'), 'utf8')
for (const required of ['DEFAULT_REQUEST_TIMEOUT_MS', 'AbortController', 'Request timed out after']) {
  if (!apiClientFinal.includes(required)) throw new Error(`API client timeout protection is missing: ${required}`)
}
const storeFinal = fs.readFileSync(path.join(root, 'src/lib/store.ts'), 'utf8')
if (!storeFinal.includes("fetchWithTimeout('/api/auth'")) throw new Error('Store authentication calls must use bounded requests')
const forgotPasswordFinal = fs.readFileSync(path.join(root, 'src/components/auth/forgot-password-page.tsx'), 'utf8')
if (!forgotPasswordFinal.includes("fetchWithTimeout('/api/auth'")) throw new Error('Password recovery call must use bounded requests')
// AUDIT fix context: the anti-storm cache/in-flight dedupe moved from the
// route into lib/health.ts (getHealth), so the guard reads that file now.
const pythonSandboxFinal = fs.readFileSync(path.join(root, 'src/services/python-sandbox.ts'), 'utf8')
if (pythonSandboxFinal.split('spawn(/*turbopackIgnore: true*/').length - 1 !== 2) throw new Error('Python sandbox spawn calls must opt out of dynamic filesystem tracing')
const healthFinal = fs.readFileSync(path.join(root, 'src/lib/health.ts'), 'utf8')
for (const required of ['CACHE_MS', 'inFlight', 'cached', 'abortSignal(AbortSignal.timeout(DB_HEALTH_TIMEOUT_MS))', 'commandTimeout: REDIS_HEALTH_TIMEOUT_MS']) {
  if (!healthFinal.includes(required)) throw new Error(`Health check anti-storm protection is missing: ${required}`)
}
const profileServiceFinal = fs.readFileSync(path.join(root, 'src/lib/supabase-service.ts'), 'utf8')
if (profileServiceFinal.includes(".select('*')")) throw new Error('Profile service must not use wildcard projection')
if (!profileServiceFinal.includes("'id, email, display_name, avatar_url, org_id, role'")) throw new Error('Profile service explicit projection is missing')
const environmentServiceFinal = fs.readFileSync(path.join(root, 'src/services/environment-service.ts'), 'utf8')
if (environmentServiceFinal.includes('getDecryptedEnvironments') || environmentServiceFinal.includes('decryptEnvironmentValue')) throw new Error('Unused secret-decryption environment APIs must not remain exposed')
const dashboardStatsMigration = fs.readFileSync(path.join(root, 'supabase/migrations/0025_dashboard_execution_aggregation.sql'), 'utf8')
for (const required of ['get_org_execution_stats', 'all_scoped', 'daily_volume', 'grant execute on function public.get_org_execution_stats(text, timestamptz, timestamptz) to service_role']) {
  if (!dashboardStatsMigration.includes(required)) throw new Error(`Dashboard execution aggregation is missing: ${required}`)
}
const statsRouteFinal = fs.readFileSync(path.join(root, 'src/app/api/v1/stats/route.ts'), 'utf8')
if (!statsRouteFinal.includes("rpc('get_org_execution_stats'")) throw new Error('Dashboard stats must use the server-side aggregation RPC')
if (statsRouteFinal.includes(".from(TABLES.executions)")) throw new Error('Dashboard stats must not transfer raw execution rows into application memory')
if (statsRouteFinal.includes('failed_open')) throw new Error('Dashboard stats contains an invalid execution-status field')
console.log('Extended production invariants passed.')

const invitationFinalV13 = fs.readFileSync(path.join(root, 'supabase/migrations/0021_invitation_actor_authorization.sql'), 'utf8')
if (invitationFinalV13.includes('for share;') && invitationFinalV13.includes('into inviter_role')) throw new Error('Invitation trigger contains invalid FOR SHARE syntax')
if (!invitationFinalV13.includes("for update;")) throw new Error('Invitation trigger must lock the inviter membership row')
if (!invitationFinalV13.includes("raise exception 'invalid or expired organization invitation'")) throw new Error('Invitation bootstrap must fail closed on invalid invitation markers')
const projectMutationProjectionV13 = fs.readFileSync(path.join(root, 'src/app/api/v1/projects/[id]/route.ts'), 'utf8')
if (projectMutationProjectionV13.includes(".eq('id', params.id).select(),")) throw new Error('Project mutation must use an explicit response projection')
const projectCreateProjectionV13 = fs.readFileSync(path.join(root, 'src/app/api/v1/projects/route.ts'), 'utf8')
if (projectCreateProjectionV13.includes('.select(),')) throw new Error('Project creation must use an explicit response projection')
const orgMutationProjectionV13 = fs.readFileSync(path.join(root, 'src/app/api/v1/organizations/[id]/route.ts'), 'utf8')
if (orgMutationProjectionV13.includes('.select(),')) throw new Error('Organization mutation must use an explicit response projection')
console.log('Final release invariants passed.')


// LaylaFlow AI draft, request-boundary, and connector-origin regression guards.
const customConnectorRoute = read('src/app/api/v1/custom-connectors/[id]/execute/route.ts')
if (!customConnectorRoute.includes("from '@/lib/api-handler'") || customConnectorRoute.includes("from '@/services/url-safety'")) throw new Error('Custom connector route must use the canonical URL safety module path')
if (!customConnectorRoute.includes("redirect:'manual'") && !customConnectorRoute.includes("redirect: 'manual'")) throw new Error('Custom connector route must not follow authenticated redirects')
const customConnectorTarget = read('src/services/custom-connector-url.ts')
for (const required of ['resolved.origin !== baseUrl.origin', 'assertSafeOutboundUrl']) if (!customConnectorTarget.includes(required)) throw new Error(`Custom connector origin protection is missing: ${required}`)
const requestBoundaries = read('src/services/http-utils.ts')
if (!requestBoundaries.includes('readBoundedRequestJson') || !requestBoundaries.includes('Request body exceeds configured size limit')) throw new Error('Streaming request-body size guard is missing')
const aiWorkflowRoute = read('src/app/api/v1/ai/workflows/generate/route.ts')
for (const required of ['getOrgProjectIds(ctx.orgId)', 'WorkflowDefinitionSchema.safeParse(raw)', 'validateWorkflowDAG(definition, { allowIncompleteConfig: true })', "type: 'human_approval'", 'saved: false', 'executed: false']) if (!aiWorkflowRoute.includes(required)) throw new Error(`AI workflow generation safety contract is missing: ${required}`)
const ragRouteFinal = read('src/app/api/v1/ai/rag/query/route.ts')
if (ragRouteFinal.includes('const { projectId, query, provider, model, apiKey, baseUrl')) throw new Error('RAG endpoint must not accept caller-controlled provider API keys or URLs')
if (!ragRouteFinal.includes('resolveProjectOpenAiCredential(')) throw new Error('RAG must resolve the project OpenAI credential through the credential service')
const projectCredentialService = read('src/services/project-openai-credential.ts')
if (!projectCredentialService.includes("row.integration_id === 'openai'") || !projectCredentialService.includes(".eq('integration_id', 'openai')")) throw new Error('Project credential lookup must only select OpenAI API-key credentials')
const nodeConfigFinal = read('src/lib/node-config.ts')
if (!nodeConfigFinal.includes('hidden: true') || !nodeConfigFinal.includes("type: 'http_request'") || !nodeConfigFinal.includes("type: 'set_variable'")) throw new Error('Workflow palette must expose real executor types and hide legacy generic types')
const scheduleApiContract = read('src/app/api/v1/schedules/route.ts')
if (!scheduleApiContract.includes('wf.is_active !== true || wf.is_valid !== true')) throw new Error('Schedule creation must reject inactive or invalid workflows')
const scheduleUpdateContract = read('src/app/api/v1/schedules/[id]/route.ts')
if (!scheduleUpdateContract.includes('Schedules can only be enabled for active, valid workflows.')) throw new Error('Schedule re-enabling must reject inactive or invalid workflows')
const scheduleUiContract = read('src/components/automation/automation-hub-page.tsx')
if (!scheduleUiContract.includes('Create a workflow schedule') || !scheduleUiContract.includes('normalizeSchedule') || !scheduleUiContract.includes('Create schedule')) throw new Error('Automation Hub must provide real schedule creation and normalize the API schedule contract')
const migrationDocFinal = read('PRODUCTION.md')
// The migration range must match reality, not a frozen literal. Commit
// 0b8b3c8 reworded the doc ("currently 0001 through 0112") while this check
// still demanded the old literal "migrations 0001 through 0099" — dead CI
// let both drift. Compare the doc's stated upper bound against the actual
// highest migration number so the two cannot silently diverge again.
const migrationFiles = fs.readdirSync(path.join(root, 'supabase/migrations')).filter(name => /^\d{4}_.*\.sql$/.test(name)).sort()
const latestMigration = (migrationFiles[migrationFiles.length - 1] || '').slice(0, 4)
const documentedRange = migrationDocFinal.match(/currently 0001 through (\d{4})/)
if (!documentedRange || documentedRange[1] !== latestMigration) {
  throw new Error(`Production migration documentation is stale (doc says "${documentedRange ? documentedRange[1] : 'no range'}", latest migration is ${latestMigration || 'unknown'})`)
}
if (!fs.existsSync(path.join(root, 'supabase/migrations/0029_conversation_delivery.sql')) || !fs.existsSync(path.join(root, 'supabase/migrations/0030_idempotent_execution_retries.sql')) || !fs.existsSync(path.join(root, 'supabase/migrations/0031_idempotent_schedule_claims.sql')) || !fs.existsSync(path.join(root, 'supabase/migrations/0032_transactional_human_approvals.sql')) || !fs.existsSync(path.join(root, 'supabase/migrations/0033_provider_webhook_triggers.sql')) || !fs.existsSync(path.join(root, 'supabase/migrations/0034_durable_agent_run_audit.sql')) || !fs.existsSync(path.join(root, 'supabase/migrations/0035_agent_action_proposals.sql')) || !fs.existsSync(path.join(root, 'supabase/migrations/0036_agent_action_execution_once.sql')) || !fs.existsSync(path.join(root, 'supabase/migrations/0037_agent_action_execution_ledger.sql'))) throw new Error('Latest production migrations are missing')
console.log('AI, request-boundary, and integration safety invariants passed.')

// The blocked-name list lives in src/lib/template-path.ts so the engine and the Insert data picker share one list.
const workflowTemplateFinal = read('src/services/workflow-template.ts') + read('src/lib/template-path.ts')
for (const required of ['lookupPath', 'NEVER_INTERPOLATE_KEYS', 'BLOCKED_PATH_SEGMENT']) if (!workflowTemplateFinal.includes(required)) throw new Error(`Safe workflow template resolution is missing: ${required}`)
const executionTemplateFinal = read('src/services/execution-engine.ts')
if (!executionTemplateFinal.includes('resolveWorkflowTemplates(node.data, context)')) throw new Error('Workflow node inputs are not template-resolved at execution time')
const ragExecutorFinal = read('src/services/node-executors/ai.ts')
if (!ragExecutorFinal.includes("type: 'rag_query'") || !ragExecutorFinal.includes('runRAGPipeline({')) throw new Error('RAG node must call the real retrieval pipeline')
if (!ragExecutorFinal.includes("vault?.__integrationId !== 'openai'")) throw new Error('AI nodes must enforce provider-specific credential isolation')
if (!fs.existsSync(path.join(root, 'src/__tests__/30-workflow-template.test.ts'))) throw new Error('Workflow template regression tests are missing')
console.log('Workflow execution and AI credential invariants passed.')

const connectorHttpClient = read('src/services/connectors/http-client.ts')
if (!connectorHttpClient.includes("redirect: 'manual'")) throw new Error('Provider connector HTTP client must block authenticated redirects')
const nodeExecutorRedirects = read('src/services/node-executors/integrations.ts')
if (!nodeExecutorRedirects.includes("fetchWithoutRedirects('https://slack.com/api/chat.postMessage'")) throw new Error('Slack workflow actions must use the redirect-safe provider HTTP client')
for (const entry of fs.readdirSync(path.join(root, 'src/services/connectors'), { withFileTypes: true })) {
  if (!entry.isFile() || !entry.name.endsWith('.ts') || entry.name === 'http-client.ts') continue
  const connectorSource = fs.readFileSync(path.join(root, 'src/services/connectors', entry.name), 'utf8')
  if (/\bfetch\s*\(/.test(connectorSource)) throw new Error(`Connector bypasses redirect-safe HTTP client: ${entry.name}`)
}
console.log('Connector credential redirect invariants passed.')

const customConnectorCreateFinal = read('src/app/api/v1/custom-connectors/route.ts')
if (!customConnectorCreateFinal.includes('base_url: normalizedBaseUrl') || !customConnectorCreateFinal.includes('auth_type: authType')) throw new Error('Custom connector creation must map validated API fields to database column names explicitly')
const customConnectorUpdateFinal = read('src/app/api/v1/custom-connectors/[id]/route.ts')
if (!customConnectorUpdateFinal.includes('readBoundedRequestJson') || !customConnectorUpdateFinal.includes('validated.map(result')) throw new Error('Custom connector updates must be size-bounded and persist validated operation definitions')
console.log('Custom connector CRUD validation invariants passed.')

const httpRequestSecurity = read('src/services/node-executors/http.ts')
if (!httpRequestSecurity.includes('SECRET_HEADER_IN_WORKFLOW')) throw new Error('Generic HTTP requests must reject plaintext auth headers and block redirects')
// The generic HTTP node blocks redirects via safeFetch; provider fetches in the AI and
// integration executors additionally set redirect: 'manual'.
if (!nodeExecutorSource.includes("redirect: 'manual'")) throw new Error('Generic HTTP requests must reject plaintext auth headers and block redirects')
const dagConfigSecurity = read('src/services/dag-validator.ts')
if (!dagConfigSecurity.includes('allowIncompleteConfig') || !dagConfigSecurity.includes('sensitive headers')) throw new Error('Workflow validation must distinguish draft warnings from activation errors and reject plaintext secrets')
console.log('Workflow configuration safety invariants passed.')

// AI-assisted explanation and execution diagnosis must remain advisory-only and tenant-scoped.
const aiWorkflowExplain = read('src/app/api/v1/ai/workflows/explain/route.ts')
for (const required of ['getOrgProjectIds(ctx.orgId)', "eq('id', workflowId).eq('project_id', projectId)", 'redactSensitive', 'validateWorkflowDAG', 'changed: false']) {
  if (!aiWorkflowExplain.includes(required)) throw new Error(`AI workflow explanation safety contract is missing: ${required}`)
}
const aiAgentRouteValidation = read('src/app/api/v1/ai/agent/run/route.ts')
if (!aiAgentRouteValidation.includes("providerValue !== 'local' && (typeof apiKey !== 'string' || !apiKey.trim())")) throw new Error('AI agent endpoint must reject empty API keys for remote providers')
const agentToolBrokerV12 = read('src/services/agent-tool-broker.ts')
for (const required of ['SAFE_AGENT_READ_OPERATIONS', 'MAX_TOOL_OUTPUT_BYTES', "eq('project_id', projectId)", "eq('integration_id', integrationId)", "eq('is_valid', true)", 'executeIntegrationOperation']) if (!agentToolBrokerV12.includes(required)) throw new Error(`AI agent tool broker is missing ${required}`)
if (!aiAgentRouteValidation.includes('buildReadOnlyAgentTools') || !aiAgentRouteValidation.includes('Client-supplied tool definitions are not supported')) throw new Error('AI agent route must build server-scoped tools and reject client-defined tools')
if (!read('src/services/ai-orchestrator.ts').includes('MAX_TOOL_CALLS_PER_RUN = 20')) throw new Error('AI agent tool-call budget is missing')
if (!read('src/services/integration-manager.ts').includes('expectedScope.requireValid && cred.is_valid !== true')) throw new Error('Agent integration execution must re-check expected credential scope')
if (!fs.existsSync(path.join(root, 'src/__tests__/37-agent-tool-broker.test.ts'))) throw new Error('AI agent tool-broker regression tests are missing')
if (!read('src/components/agents/agent-playground-page.tsx').includes("'/api/v1/ai/agent/run'")) throw new Error('AI agent playground is not connected to the execution endpoint')
if (!read('src/components/layout/sidebar.tsx').includes("label: 'AI Agent'")) throw new Error('AI agent playground is not reachable from navigation')
const aiExecutionDebug = read('src/app/api/v1/ai/executions/debug/route.ts')
for (const required of ['verifyOrgAccess(TABLES.executions, executionId, ctx.orgId)', 'readBoundedRequestJson', 'checkRateLimit', 'applied: false', 'executionChanged: false']) {
  if (!aiExecutionDebug.includes(required)) throw new Error(`AI execution diagnosis safety contract is missing: ${required}`)
}
// Redaction is applied in the diagnosis service before anything is returned or persisted.
const executionDiagnosisService = read('src/services/execution-diagnosis.ts')
if (!executionDiagnosisService.includes('const persistedDiagnosis = redactSensitive(')) throw new Error('AI execution diagnosis must redact the diagnosis before it is returned or persisted')
if (!executionDiagnosisService.includes('p_diagnosis: persistedDiagnosis')) throw new Error('AI execution incident must be persisted from the redacted diagnosis')
const executionDetailUi = read('src/components/executions/execution-detail-page.tsx')
if (!executionDetailUi.includes("'/api/v1/ai/executions/debug'")) throw new Error('Execution detail UI must expose AI diagnosis')
const canvasUi = read('src/components/canvas/canvas-editor.tsx')
if (!canvasUi.includes("'/api/v1/ai/workflows/explain'")) throw new Error('Workflow editor must expose AI explanation')
const aiIncidentMigration = read('supabase/migrations/0117_execution_ai_incidents.sql')
for (const required of ['execution_ai_incidents', 'execution_ai_incident_events', 'create_execution_ai_incident', 'resolve_execution_ai_incident', 'apply_execution_ai_incident_repair', 'expire_execution_ai_incidents', 'base_workflow_sha256', 'unsafe_timeout_change', 'unsafe_retry_change', 'data.timeout', 'current_timeout := 300000', 'for update', 'append-only']) {
  if (!aiIncidentMigration.includes(required)) throw new Error(`AI operations incident migration is missing: ${required}`)
}
const aiIncidentOutcomeMigration = read('supabase/migrations/0118_execution_ai_incident_outcomes.sql')
for (const required of ['outcome_status', 'awaiting_verification', 'outcome_recorded', 'record_execution_ai_incident_outcome', 'after insert on public.executions', 'after update of status on public.executions', 'limit 1\n   for update;', 'workflow_version']) {
  if (!aiIncidentOutcomeMigration.includes(required)) throw new Error(`AI repair outcome tracking is missing: ${required}`)
}
if (aiIncidentOutcomeMigration.includes('skip locked') || !aiIncidentOutcomeMigration.includes('set search_path = pg_catalog, public')) throw new Error('Repair outcome trigger must serialize claims and use a hardened search path')
const apiOpenApi = JSON.parse(read('src/app/api/v1/docs/openapi.generated.json'))
if (!apiOpenApi.paths['/api/v1/executions/{id}/replay'].post.parameters.some((parameter) => parameter.name === 'Idempotency-Key')) throw new Error('Full replay idempotency key is missing from OpenAPI')
if (!apiOpenApi.paths['/api/v1/executions/{id}/replay'].post.responses['409']) throw new Error('Full replay conflict response is missing from OpenAPI')
const aiIncidentList = read('src/app/api/v1/ai/executions/incidents/route.ts')
const fullReplayRoute = read('src/app/api/v1/executions/[id]/replay/route.ts')
const executionEngineSource = read('src/services/execution-engine.ts')
const executionDetailSource = read('src/components/executions/execution-detail-page.tsx')
const browserE2ESource = read('scripts/e2e-browser.cjs')
if (!fullReplayRoute.includes("req.headers.get('idempotency-key')") || !fullReplayRoute.includes("requireOrgRole(ctx, ['owner', 'admin', 'member'])")) throw new Error('Full replay must be authorized and accept an idempotency key')
if (!executionEngineSource.includes('retryRequestKey,') || !executionDetailSource.includes("'Idempotency-Key': replayRequestKey")) throw new Error('Full replay must propagate the UI idempotency key to durable execution creation')
if (!executionEngineSource.includes('Only terminal executions can be replayed') || !executionEngineSource.includes('findUnknownOutcomeStep(steps)') || !fullReplayRoute.includes('REPLAY_OUTCOME_UNKNOWN')) throw new Error('Full replay must reject active runs and ambiguous provider outcomes')
if (!executionEngineSource.includes('export class ExecutionReplayError') || !fullReplayRoute.includes('error instanceof ExecutionReplayError')) throw new Error('Full replay must expose typed failure categories to its API boundary')
if (!browserE2ESource.includes('verifyAiOperationsWorkspace')) throw new Error('Authenticated browser E2E must exercise the AI Operations workspace')
const runtimeE2ESource = read('scripts/e2e-smoke.mjs')
if (!runtimeE2ESource.includes('memberIncidentHistory') || !runtimeE2ESource.includes('appliedIncidentFeed') || !runtimeE2ESource.includes('Repeated full replay request did not return the original execution')) throw new Error('Runtime E2E must verify incident privacy, applied outcome state and replay idempotency')
for (const required of ['outcome_status', 'outcome_execution_id', 'outcome_recorded_at']) if (!aiIncidentList.includes(required)) throw new Error(`AI incident feed is missing repair outcome field: ${required}`)
const aiIncidentReview = read('src/app/api/v1/ai/executions/incidents/[id]/route.ts')
const aiIncidentApply = read('src/app/api/v1/ai/executions/incidents/[id]/apply/route.ts')
for (const required of ['verifyOrgAccess(TABLES.executions', 'redactSensitive', 'execution_ai_incident_events']) {
  if (!aiIncidentList.includes(required)) throw new Error(`AI operations incident feed is missing: ${required}`)
}
if (!aiIncidentReview.includes("requireOrgRole(ctx, ['owner', 'admin'])") || !aiIncidentReview.includes('p_expected_proposal_sha256')) throw new Error('AI repair review must be owner/admin-only and hash-bound')
if (!aiIncidentApply.includes('WorkflowDefinitionSchema.safeParse') || !aiIncidentApply.includes('apply_execution_ai_incident_repair')) throw new Error('AI repair application must validate the workflow and use the transactional RPC')
const aiOperationsUi = read('src/components/ai-ops/ai-operations-page.tsx')
if (!aiOperationsUi.includes("'/api/v1/ai/executions/incidents'") || !aiOperationsUi.includes("navigate('execution-detail')")) throw new Error('AI Operations workspace is not connected to incident history and execution details')
if (!aiOperationsUi.includes('Repair outcome')) throw new Error('AI Operations queue must display repair outcomes')
if (!executionDetailUi.includes('Open verification execution')) throw new Error('Execution detail must link to the repair verification run')
if (!read('src/components/layout/sidebar.tsx').includes("page: 'ai-operations'")) throw new Error('AI Operations workspace is not reachable from the sidebar')
if (!read('src/components/layout/app-shell.tsx').includes("case 'ai-operations': return <AiOperationsPage />")) throw new Error('AI Operations workspace is not mounted in the app shell')
const aiOperationsOpenApi = JSON.parse(read('src/app/api/v1/docs/openapi.generated.json'))
if (!aiOperationsOpenApi.paths['/api/v1/ai/executions/incidents']?.get
  || !aiOperationsOpenApi.paths['/api/v1/ai/executions/incidents/{id}']?.patch
  || !aiOperationsOpenApi.paths['/api/v1/ai/executions/incidents/{id}/apply']?.post) throw new Error('AI Operations endpoints are missing from generated OpenAPI')
if (!read('supabase/tests/0107_execution_ai_incidents.sql').includes('workflow_changed')) throw new Error('AI Operations SQL lifecycle regression is missing')
console.log('AI Operations incident, repair, and workspace invariants passed.')

console.log('AI explanation and debugging safety invariants passed.')
const dashboardOnboarding = read('src/components/dashboard/dashboard-page.tsx')
if (!dashboardOnboarding.includes("navigate('ai-operations')")) throw new Error('AI Operations is missing from dashboard quick actions')
// Dashboard copy comes from the i18n messages, so check the English text under its key and that the dashboard uses that key.
const englishMessages = read('src/lib/i18n/messages/en.ts')
for (const [key, text] of [['dashboard.onboarding.title', 'Get your first automation running'], ['dashboard.step.connect', 'Connect an app you use'], ['dashboard.step.run', 'Complete a successful execution']]) {
  if (!englishMessages.includes(`'${key}': '${text}'`)) throw new Error(`Guided onboarding step is missing: ${text}`)
  if (!dashboardOnboarding.includes(`t('${key}')`)) throw new Error(`Dashboard does not render onboarding key: ${key}`)
}
console.log('Guided onboarding invariants passed.')


const retryRouteSource = read('src/app/api/v1/executions/[id]/retry/route.ts')
const executionAccessSource = read('src/lib/api-handler.ts')
const retryMigration = read('supabase/migrations/0030_idempotent_execution_retries.sql')
if (!retryRouteSource.includes('workflowDefinition') || !retryRouteSource.includes('retryRequestKey')) throw new Error('Execution retries must use the immutable workflow snapshot and idempotency key')
if (!executionAccessSource.includes('workflow_version, workflow_definition')) throw new Error('Execution authorization projection must expose the immutable workflow snapshot')
if (!retryMigration.includes('idx_executions_retry_idempotency') || !retryMigration.includes('unique index')) throw new Error('Execution retry idempotency migration is missing')
if (!fs.readFileSync(path.join(root, 'src/services/execution-engine.ts'), 'utf8').includes(".eq('retry_request_key', params.retryRequestKey)")) throw new Error('Concurrent execution retries must resolve to the existing idempotent retry')

const scheduleMigration = read('supabase/migrations/0031_idempotent_schedule_claims.sql')
const scheduleWorker = read('src/services/execution-worker.ts')
const executionEngineScheduleKey = read('src/services/execution-engine.ts')
if (!scheduleMigration.includes('idx_executions_schedule_run_key') || !scheduleMigration.includes('schedule_claim_token') || !scheduleMigration.includes('schedule_claimed_for')) throw new Error('Idempotent and fenced schedule claims are missing')
if (!scheduleWorker.includes('scheduleRunKey') || !scheduleWorker.includes(`.eq('schedule_claim_token', claimToken)`)) throw new Error('Scheduler must use an occurrence idempotency key and fence stale claims')
if (!executionEngineScheduleKey.includes(`.eq('schedule_run_key', params.scheduleRunKey)`)) throw new Error('Duplicate schedule occurrences must resolve to the existing execution')
console.log('Scheduler idempotency and claim-fencing invariants passed.')


const queueManagerReliability = read('src/services/queue-manager.ts')
const memoryQueueStart = queueManagerReliability.indexOf('function createMemoryManager()')
const memoryQueueEnd = queueManagerReliability.indexOf('function createRedisManager()')
const memoryQueue = queueManagerReliability.slice(memoryQueueStart, memoryQueueEnd)
if (!memoryQueue.includes('memoryJobKey(queueName, id)') || !memoryQueue.includes('memoryJobKey(queueName, jobId)') || !memoryQueue.includes('if (existing) return existing.id')) throw new Error('In-memory queue must deduplicate by queue-scoped job identity')
const executionWorkerReliability = read('src/services/execution-worker.ts')
const executionEngineReliability = read('src/services/execution-engine.ts')
if (!executionEngineReliability.includes(".select('id, project_id, definition, version, published_definition, published_version, is_active, is_valid')")) throw new Error('Active workflow checks must select the published-definition snapshot fields')
if (!executionEngineReliability.includes('Execution persisted but queue publication failed; durable recovery will retry') || !executionEngineReliability.includes('return id')) throw new Error('All persisted executions must remain recoverable after queue publication failures')
if (!executionWorkerReliability.includes('does not match the queued workflow/project scope')) throw new Error('Worker must validate queued workflow/project scope against the execution record')
if (!executionWorkerReliability.includes("else query = query.eq('status', 'pending')")) throw new Error('Unclaimed worker failures must not overwrite running executions')
if (!executionWorkerReliability.includes('Leave durable state intact so the queue/recovery path can retry safely')) throw new Error('Transient execution-claim errors must not mark executions failed')
if (!executionWorkerReliability.includes(".eq('org_id', orgId)")) throw new Error('Scheduled workflows must be scoped to the schedule organization')
if (!executionWorkerReliability.includes('if (error || data !== true)')) throw new Error('Heartbeat handler must inspect resolved RPC errors and lost-lease results')
if (!executionWorkerReliability.includes('requestExecutionAbort(executionId)')) throw new Error('Worker must abort node execution when lease ownership cannot be confirmed')
if (!executionWorkerReliability.includes('if (heartbeatLost)')) throw new Error('Worker must persist a guarded failure after a heartbeat loss')
if (!executionEngineReliability.includes("code: 'EXECUTION_OUTCOME_UNKNOWN'")) throw new Error('Interrupted in-flight side effects must remain visibly ambiguous, not silently skipped')
if (!executionEngineReliability.includes('if (executionAbortController.signal.aborted)')) throw new Error('Execution engine must stop scheduling nodes after cancellation or lease loss')
console.log('Worker authorization and crash-recovery invariants passed.')

const webhookStableDeliveryIds = read('src/services/webhook-handler.ts')
for (const required of ['verifiedSignature', 'payloadRecord?.event_id', "signatureType === 'telegram'", "signatureType === 'stripe'", 'X-GitHub-Delivery', 'X-Shopify-Webhook-Id']) {
  if (!webhookStableDeliveryIds.includes(required)) throw new Error(`Webhook authenticated replay protection is missing ${required}`)
}
const reservedAt = webhookStableDeliveryIds.indexOf('deliveryReserved && idempotencyKey')
for (const unsignedHeader of ["headers.get('x-github-delivery')", "headers.get('x-shopify-webhook-id')"]) {
  const at = webhookStableDeliveryIds.indexOf(unsignedHeader)
  if (at !== -1 && (reservedAt === -1 || at < reservedAt)) throw new Error(`Webhook replay protection must not trust unsigned delivery header ${unsignedHeader} before reservation`)
}
if (webhookStableDeliveryIds.includes("headers.get('idempotency-key')")) throw new Error('Webhook replay protection must not trust unsigned idempotency-key header')
const webhookEventFilterTrust = read('src/services/webhook-handler.ts')
if (!webhookEventFilterTrust.includes("signatureType !== 'github' && signatureType !== 'shopify'")) {
  throw new Error('Webhook event filtering must not trust unsigned GitHub or Shopify event headers')
}
const webhookEventFilterUi = read('src/components/webhooks/webhooks-page.tsx')
for (const required of ['neither header is covered by the body HMAC', 'provider subscriptions']) {
  if (!webhookEventFilterUi.includes(required)) throw new Error(`Webhook provider event-filter guidance is missing ${required}`)
}
const webhookReplayTests = read('src/__tests__/62-webhook-replay-protection.test.ts')
for (const required of ['Telegram update_id as the stable authenticated delivery identity', 'unsigned GitHub delivery header', 'unsigned Shopify delivery header', 'does not let the unsigned GitHub event header discard a valid signed delivery', 'does not let the unsigned Shopify topic header discard a valid signed delivery', 'continues enforcing local filters for event types inside authenticated generic payloads', 'sig:${sig}']) {
  if (!webhookReplayTests.includes(required)) throw new Error(`Webhook replay regression coverage is missing ${required}`)
}
const cancelExecutionLease = executionEngineReliability.slice(executionEngineReliability.indexOf('export async function cancelExecution('), executionEngineReliability.indexOf('type NodeExecutionResult'))
// AUDIT fix context: cancellation moved to the atomic cancel_execution_tree
// RPC (migration 0120), which clears the lease and heartbeat inside the same
// committed transaction. The guard now checks both layers instead of the old
// TS literals.
if (!cancelExecutionLease.includes("rpc('cancel_execution_tree'") || !cancelExecutionLease.includes('requestExecutionAbort')) throw new Error('Cancellation must run the atomic execution-tree RPC and abort in-flight workers')
const atomicCancellationMigration = read('supabase/migrations/0120_atomic_execution_tree_cancellation.sql')
if (!atomicCancellationMigration.includes('worker_lease_id = null') || !atomicCancellationMigration.includes('worker_heartbeat_at = null')) throw new Error('Cancellation must clear the execution lease and heartbeat')
const shopifyWebhookService = read('src/services/shopify-webhook-subscriptions.ts')
for (const required of ['webhookSubscriptionCreate', 'webhookSubscriptionDelete', '/admin/api/2026-10/graphql.json', 'topicsByEnum', 'Shopify webhook subscription rollback failed']) {
  if (!shopifyWebhookService.includes(required)) throw new Error(`Shopify managed webhook service is missing ${required}`)
}
const shopifyWebhookApi = read('src/app/api/v1/webhooks/route.ts')
if (!shopifyWebhookApi.includes("eq('integration_id', 'shopify')") || !shopifyWebhookApi.includes('createShopifyWebhookSubscription') || !shopifyWebhookApi.includes('shopify_subscription_ids: shopifySubscriptionIds')) {
  throw new Error('Shopify webhook registration must be project-credential-scoped and persisted')
}
const shopifyWebhookDelete = read('src/app/api/v1/webhooks/[id]/route.ts')
if (!shopifyWebhookDelete.includes('deleteShopifyWebhookSubscription')) throw new Error('Deleting a Shopify webhook must remove its remote subscriptions first')
const shopifyWebhookSync = read('src/app/api/v1/webhooks/[id]/sync/route.ts')
if (!shopifyWebhookSync.includes('getShopifyWebhookSubscription') || !shopifyWebhookSync.includes('SHOPIFY_WEBHOOK_RECONCILIATION_MISSING') || !shopifyWebhookSync.includes('SHOPIFY_WEBHOOK_RECONCILIATION_RESTORED') || !shopifyWebhookSync.includes("action === 'restore'")) {
  throw new Error('Shopify webhook workspace must detect subscriptions removed by Shopify')
}
const shopifyCredentialDelete = read('src/app/api/v1/credentials/[id]/route.ts')
if (!shopifyCredentialDelete.includes('linkedShopifyEndpoints')) throw new Error('Shopify credentials must be protected while managed subscriptions depend on them')
const shopifyWebhookMigration = read('supabase/migrations/0129_shopify_managed_webhook_subscriptions.sql')
if (!shopifyWebhookMigration.includes('shopify_subscription_ids') || !shopifyWebhookMigration.includes('shopify_credential_id')) throw new Error('Shopify managed webhook migration is incomplete')
const shopifyWebhookUi = read('src/components/webhooks/webhooks-page.tsx')
if (!shopifyWebhookUi.includes('Shopify Admin API credential') || !shopifyWebhookUi.includes('Shopify topics (required)') || !shopifyWebhookUi.includes('Managed Shopify subscriptions') || !shopifyWebhookUi.includes('Check Shopify') || !shopifyWebhookUi.includes('Restore missing topics')) {
  throw new Error('Webhook Triggers workspace must expose Shopify subscription management')
}
const shopifyWebhookValidation = read('src/lib/validations.ts')
if (!shopifyWebhookValidation.includes('no more than 20 Shopify topics per endpoint') || !shopifyWebhookValidation.includes('Shopify does not support wildcard topic subscriptions')) {
  throw new Error('Shopify webhook topic validation must enforce bounded explicit topics')
}
const githubWebhookService = read('src/services/github-webhook-subscriptions.ts')
for (const required of ['api.github.com', 'createGitHubWebhookSubscription', 'deleteGitHubWebhookSubscription', 'getGitHubWebhookSubscription', 'updateGitHubWebhookSubscription', 'X-GitHub-Api-Version', '2026-03-10']) {
  if (!githubWebhookService.includes(required)) throw new Error(`GitHub managed webhook service is missing ${required}`)
}
const githubWebhookApi = read('src/app/api/v1/webhooks/route.ts')
if (!githubWebhookApi.includes("eq('integration_id', 'github')") || !githubWebhookApi.includes("eq('auth_type', 'bearer_token')") || !githubWebhookApi.includes('createGitHubWebhookSubscription') || !githubWebhookApi.includes('github_hook_id: githubHookId')) {
  throw new Error('GitHub webhook registration must be repository- and project-credential-scoped')
}
const githubWebhookDelete = read('src/app/api/v1/webhooks/[id]/route.ts')
if (!githubWebhookDelete.includes('deleteGitHubWebhookSubscription') || !githubWebhookDelete.includes('updateGitHubWebhookSubscription')) throw new Error('GitHub hook deletion and secret rotation must be provider-managed')
const githubWebhookSync = read('src/app/api/v1/webhooks/[id]/sync/route.ts')
if (!githubWebhookSync.includes('getGitHubWebhookSubscription') || !githubWebhookSync.includes('GITHUB_WEBHOOK_RECONCILIATION_RESTORED')) throw new Error('GitHub webhook workspace must detect and restore missing hooks')
const githubCredentialDelete = read('src/app/api/v1/credentials/[id]/route.ts')
if (!githubCredentialDelete.includes('linkedGitHubHooks')) throw new Error('GitHub credentials must be protected while managed hooks depend on them')
const githubWebhookMigration = read('supabase/migrations/0130_github_managed_webhook_hooks.sql')
if (!githubWebhookMigration.includes('github_hook_id') || !githubWebhookMigration.includes('github_credential_id')) throw new Error('GitHub managed webhook migration is incomplete')
const githubWebhookUi = read('src/components/webhooks/webhooks-page.tsx')
if (!githubWebhookUi.includes('GitHub token credential') || !githubWebhookUi.includes('Repository owner') || !githubWebhookUi.includes('Check GitHub') || !githubWebhookUi.includes('Restore GitHub settings')) {
  throw new Error('Webhook Triggers workspace must expose GitHub repository hook management')
}
const githubWebhookValidation = read('src/lib/validations.ts')
if (!githubWebhookValidation.includes('no more than 20 GitHub events per endpoint') || !githubWebhookValidation.includes('GitHub webhook events must be explicit event names')) {
  throw new Error('GitHub webhook event validation must enforce bounded explicit events')
}
const telegramWebhookService = read('src/services/telegram-webhook-subscriptions.ts')
for (const required of ['setWebhook', 'getWebhookInfo', 'deleteWebhook', 'getTelegramBotIdentity', 'secret_token', 'drop_pending_updates: false']) {
  if (!telegramWebhookService.includes(required)) throw new Error(`Telegram managed webhook service is missing ${required}`)
}
const telegramWebhookApi = read('src/app/api/v1/webhooks/route.ts')
if (!telegramWebhookApi.includes("eq('integration_id', 'telegram')") || !telegramWebhookApi.includes('getTelegramWebhookSubscription') || !telegramWebhookApi.includes('createTelegramWebhookSubscription') || !telegramWebhookApi.includes('getTelegramBotIdentity') || !telegramWebhookApi.includes('telegram_bot_id: telegramBotIdToStore') || !telegramWebhookApi.includes('signingSecret?.trim() || generateWebhookSecret()') || !telegramWebhookApi.includes('existingRemote.url !== endpointUrl')) {
  throw new Error('Telegram webhook registration must be project-credential-scoped and protect external bot webhooks')
}
const telegramWebhookDelete = read('src/app/api/v1/webhooks/[id]/route.ts')
if (!telegramWebhookDelete.includes('deleteTelegramWebhookSubscription') || !telegramWebhookDelete.includes('getTelegramWebhookSubscription') || !telegramWebhookDelete.includes('remote.url !== expectedUrl')) {
  throw new Error('Telegram webhook deletion must preserve externally changed bot URLs')
}
const telegramWebhookSync = read('src/app/api/v1/webhooks/[id]/sync/route.ts')
if (!telegramWebhookSync.includes('TELEGRAM_WEBHOOK_RECONCILIATION_RESTORED') || !telegramWebhookSync.includes('createTelegramWebhookSubscription')) {
  throw new Error('Telegram webhook workspace must check and restore bot webhook state')
}
const telegramWebhookHandler = read('src/services/webhook-handler.ts')
if (!telegramWebhookHandler.includes('verifyTelegramWebhookSecretToken') || !telegramWebhookHandler.includes('telegram:${payloadRecord.update_id}')) {
  throw new Error('Telegram webhook signature verification and update_id idempotency are required')
}
const telegramEventTypes = read('src/services/webhook-event-type.ts')
if (!telegramEventTypes.includes("provider === 'telegram'")) throw new Error('Telegram update-type filtering is missing')
const telegramCredentialDelete = read('src/app/api/v1/credentials/[id]/route.ts')
if (!telegramCredentialDelete.includes('linkedTelegramWebhooks')) throw new Error('Telegram bot credentials must be protected while managed webhooks depend on them')
const telegramWebhookMigration = read('supabase/migrations/0131_telegram_managed_webhook_credentials.sql')
if (!telegramWebhookMigration.includes('telegram_credential_id') || !telegramWebhookMigration.includes('unique index')) throw new Error('Telegram managed webhook migration is incomplete')
const telegramIdentityMigration = read('supabase/migrations/0132_telegram_unique_bot_identity.sql')
if (!telegramIdentityMigration.includes('telegram_bot_id') || !telegramIdentityMigration.includes('unique index')) throw new Error('Telegram bot identity uniqueness migration is incomplete')
const telegramWebhookUi = read('src/components/webhooks/webhooks-page.tsx')
if (!telegramWebhookUi.includes('Telegram bot credential') || !telegramWebhookUi.includes('Check Telegram') || !telegramWebhookUi.includes('Restore Telegram webhook') || !telegramWebhookUi.includes('generates a random Telegram secret token')) {
  throw new Error('Webhook Triggers workspace must expose Telegram bot webhook management')
}
console.log('Telegram managed webhook lifecycle invariants passed.')
console.log('GitHub managed webhook lifecycle invariants passed.')
console.log('Shopify managed webhook lifecycle invariants passed.')
console.log('Provider delivery identity and cancellation lease invariants passed.')


const approvalMigration = read('supabase/migrations/0032_transactional_human_approvals.sql')
for (const required of ['pause_execution_for_approval', 'resolve_human_approval', 'expire_human_approvals', "set status = 'cancelled'", "'APPROVAL_REJECTED'", 'for update skip locked', 'grant execute on function public.resolve_human_approval']) if (!approvalMigration.includes(required)) throw new Error(`Transactional human approval invariant is missing: ${required}`)
const approvalEngine = read('src/services/execution-engine.ts')
if (!approvalEngine.includes("rpc('pause_execution_for_approval'")) throw new Error('Human approval pause must be atomic')
const approvalRoute = read('src/app/api/v1/approvals/[id]/route.ts')
// Role restriction is conditional since manual hand-off links may let a member
// decide: requireOrgRole(ctx, isManualHandoff ? ['owner', 'admin', 'member'] : ['owner', 'admin']).
if (!approvalRoute.includes("rpc('resolve_human_approval'") || !approvalRoute.includes("requireOrgRole(ctx, isManualHandoff ? ['owner', 'admin', 'member'] : ['owner', 'admin'])")) throw new Error('Human approval resolution must be transactional and role-restricted')
// Revision loop (migration 0198): the route forwards the engine-recorded
// rejected-edge metadata as p_max_iterations + p_allow_rejected_loop so a
// rejection resumes the run instead of cancelling it.
for (const required of ['p_max_iterations', 'p_allow_rejected_loop', 'rejected_loop']) if (!approvalRoute.includes(required)) throw new Error(`Approval revision-loop contract missing ${required}`)
const approvalUi = read('src/components/approvals/approval-inbox-page.tsx')
// The inbox shows its words through the translation catalog; the English text lives in en.ts.
if (!approvalUi.includes("approvals.btn.approve") || !approvalUi.includes("approvals.btn.rejectStop") || !englishMessages.includes("'approvals.btn.approve': 'Approve & resume'") || !englishMessages.includes("'approvals.btn.rejectStop': 'Reject & stop'") || !approvalUi.includes('/api/v1/approvals')) throw new Error('Approval inbox is not wired to the real API')
const queueSource = read('src/services/queue-manager.ts')
if (!queueSource.includes('await existing.remove()')) throw new Error('Queue recovery must replace completed BullMQ jobs')
if (!read('src/services/stuck-execution-cleanup.ts').includes("rpc('expire_human_approvals'")) throw new Error('Overdue human approvals must be reconciled by the worker')
console.log('Transactional human approval lifecycle invariants passed.')


const executionLogsRouteV12 = read('src/app/api/v1/executions/[id]/logs/route.ts')
for (const required of ["rawLimit > 200", "rawOffset > 100000", 'allowedStatuses.has(status)', ".eq('execution_id', id)", 'hasMore:']) {
  if (!executionLogsRouteV12.includes(required)) throw new Error(`Execution observability pagination guard is missing: ${required}`)
}
const executionStoreV12 = read('src/lib/store.ts')
for (const required of ['fetchExecutionById: async', 'executionId: String(row.execution_id || executionId)', 'startedAt: row.started_at == null ? null : String(row.started_at)']) {
  if (!executionStoreV12.includes(required)) throw new Error(`Execution observability mapping is missing: ${required}`)
}
const executionDetailV12 = read('src/components/executions/execution-detail-page.tsx')
for (const required of ['window.setInterval', 'window.clearInterval(timer)', 'aria-label="Refresh execution details"']) {
  if (!executionDetailV12.includes(required)) throw new Error(`Execution detail refresh lifecycle is missing: ${required}`)
}
console.log('Execution observability and bounded-log invariants passed.')


const agentAuditMigrationFinal = read('supabase/migrations/0034_durable_agent_run_audit.sql')
for (const required of ['agent_runs', 'agent_tool_actions', 'revoke all on public.agent_runs from anon, authenticated', 'revoke all on public.agent_tool_actions from anon, authenticated', 'Prompts, model reasoning, tool arguments, tool results, and API keys are not stored']) if (!agentAuditMigrationFinal.includes(required)) throw new Error(`Durable agent audit migration is missing ${required}`)
const agentAuditServiceFinal = read('src/services/agent-run-audit.ts')
for (const required of ['startAgentRunAudit', 'finishAgentRunAudit', 'startAgentToolAction', 'finishAgentToolAction']) if (!agentAuditServiceFinal.includes(required)) throw new Error(`Durable agent audit service is missing ${required}`)
const agentBrokerAuditFinal = read('src/services/agent-tool-broker.ts')
if (agentBrokerAuditFinal.indexOf('startAgentToolAction({') > agentBrokerAuditFinal.indexOf('executeIntegrationOperation(credentialId')) throw new Error('Agent tool audit must be recorded before provider invocation')
const agentHistoryFinal = read('src/app/api/v1/ai/agent/runs/route.ts')
for (const required of [".eq('org_id', ctx.orgId)", ".eq('user_id', ctx.userId)", '.limit(25)', '.limit(500)']) if (!agentHistoryFinal.includes(required)) throw new Error(`Agent run history boundary is missing ${required}`)
if (!read('src/components/agents/agent-playground-page.tsx').includes('Recent agent runs')) throw new Error('Agent playground must expose durable run history')
console.log('Durable AI agent audit and history invariants passed.')


const agentProposalMigration = read('supabase/migrations/0035_agent_action_proposals.sql')
for (const required of ['agent_action_proposals', 'extensions.digest', 'idx_agent_action_proposals_idempotency', 'on conflict (run_id, credential_id, operation, payload_sha256) do nothing', 'prevent_agent_action_payload_mutation', 'resolve_agent_action_proposal', 'Intentionally no provider call or queue publication here', 'revoke all on public.agent_action_proposals from public, anon, authenticated']) {
  if (!agentProposalMigration.includes(required)) throw new Error(`Agent action proposal safety invariant is missing: ${required}`)
}
const agentProposalBroker = read('src/services/agent-tool-broker.ts')
for (const required of ['SAFE_AGENT_PROPOSAL_OPERATIONS', "google_sheets: ['append_row']", "notion: ['create_page']", "github: ['create_issue']", "rpc('create_agent_action_proposal'"]) {
  if (!agentProposalBroker.includes(required)) throw new Error(`Agent action proposal broker is missing ${required}`)
}
const proposalBuilderSource = agentProposalBroker.slice(agentProposalBroker.indexOf('export async function buildAgentActionProposalTools'))
if (proposalBuilderSource.includes('executeIntegrationOperation(')) throw new Error('Proposal-only agent tools must never invoke providers')
const proposalListRoute = read('src/app/api/v1/ai/agent/proposals/route.ts')
const proposalDecisionRoute = read('src/app/api/v1/ai/agent/proposals/[id]/route.ts')
if (!proposalListRoute.includes("requireOrgRole(ctx, ['owner', 'admin'])") || !proposalListRoute.includes('redactSensitive(action_payload)')) throw new Error('Agent proposal inbox must be role-restricted and expose only redacted action previews')
if (!proposalDecisionRoute.includes('p_expected_payload_sha256: input.payloadSha256') || !proposalDecisionRoute.includes('executionStarted: false')) throw new Error('Agent proposal decisions must verify immutable payload hash and never execute')
const proposalUiSource = read('src/components/agents/agent-playground-page.tsx')
for (const required of ['Pending agent action proposals', 'Approved action proposals', 'Approve', 'Inspect redacted action arguments']) if (!proposalUiSource.includes(required)) throw new Error(`Agent proposal UI safety copy is missing ${required}`)
if (!fs.existsSync(path.join(root, 'src/__tests__/39-agent-action-proposals.test.ts'))) throw new Error('Agent action proposal regression tests are missing')
console.log('Agent action proposal lifecycle invariants passed.')


const agentExecutionMigration = read('supabase/migrations/0036_agent_action_execution_once.sql')
for (const required of ['claim_agent_action_proposal_execution', 'finish_agent_action_proposal_execution', 'reconcile_stale_agent_action_proposal_executions', "execution_status <> 'not_started'", "execution_status='unknown'", "interval '2 minutes'", 'payload_integrity_failure', 'credential_scope_mismatch']) {
  if (!agentExecutionMigration.includes(required)) throw new Error(`One-time agent action execution invariant is missing: ${required}`)
}
const agentExecutionRoute = read('src/app/api/v1/ai/agent/proposals/[id]/execute/route.ts')
for (const required of ["requireOrgRole(ctx, ['owner', 'admin'])", "rpc('claim_agent_action_proposal_execution'", 'SAFE_AGENT_PROPOSAL_OPERATIONS', 'assertAgentToolArguments', 'executeIntegrationOperation(', 'AbortSignal.timeout(30_000)', "'unknown'", 'Do not retry']) {
  if (!agentExecutionRoute.includes(required)) throw new Error(`Approved agent action execution guard is missing ${required}`)
}
if (!read('src/app/api/v1/ai/agent/proposals/route.ts').includes("rpc('reconcile_stale_agent_action_proposal_executions'")) throw new Error('Stale agent action claims are not reconciled')
const agentExecutionUi = read('src/components/agents/agent-playground-page.tsx')
for (const required of ['Approved action proposals', 'Execute once', "execution_status !== 'not_started'", 'ambiguous outcomes are never retried automatically']) if (!agentExecutionUi.includes(required)) throw new Error(`Agent action execution UI is missing ${required}`)
if (!fs.existsSync(path.join(root, 'src/__tests__/40-agent-action-execution.test.ts'))) throw new Error('Agent action execution regression tests are missing')
console.log('One-time approved agent action execution invariants passed.')
const proposalRevocationMigration = read('supabase/migrations/0124_agent_action_proposal_revocation.sql')
for (const required of ['revoke_agent_action_proposal', 'for update', "proposal_row.status <> 'approved'", "proposal_row.execution_status <> 'not_started'", "set status = 'cancelled'", "'revoked'", 'PROPOSAL_REVOKED', 'to service_role']) {
  if (!proposalRevocationMigration.includes(required)) throw new Error(`Agent proposal revocation invariant is missing ${required}`)
}
const proposalRevocationRoute = read('src/app/api/v1/ai/agent/proposals/[id]/revoke/route.ts')
if (!proposalRevocationRoute.includes("requireOrgRole(ctx, ['owner', 'admin'])") || !proposalRevocationRoute.includes("rpc('revoke_agent_action_proposal'") || !proposalRevocationRoute.includes('p_expected_payload_sha256: input.payloadSha256')) throw new Error('Agent proposal revocation route must enforce reviewer role and payload hash')
const proposalRevocationUi = read('src/components/agents/agent-playground-page.tsx')
for (const required of ['Revoke approval', 'Revoked action proposals', "event.event_type === 'revoked'", '/revoke']) if (!proposalRevocationUi.includes(required)) throw new Error(`Agent proposal revocation UI is missing ${required}`)
const proposalRevocationOpenApi = JSON.parse(read('src/app/api/v1/docs/openapi.generated.json'))
if (!proposalRevocationOpenApi.paths['/api/v1/ai/agent/proposals/{id}/revoke']?.post) throw new Error('Agent proposal revocation endpoint is missing from OpenAPI')
if (!fs.existsSync(path.join(root, 'supabase/tests/0124_agent_action_proposal_revocation.sql'))) throw new Error('Agent proposal revocation SQL contract test is missing')
if (!fs.existsSync(path.join(root, 'src/__tests__/115-agent-proposal-second-reviewer.test.ts'))) throw new Error('Agent proposal route regression tests are missing')
console.log('Atomic agent proposal revocation invariants passed.')
const agentBrokerTenant = read('src/services/agent-tool-broker.ts')
const integrationManagerTenant = read('src/services/integration-manager.ts')
if (!agentBrokerTenant.includes('{ projectId, integrationId, requireValid: true, orgId }') || !integrationManagerTenant.includes("eq('projects.org_id', expectedScope.orgId)")) throw new Error('Agent provider dispatch must revalidate the credential project organization')
const tenantRedTeam = read('src/__tests__/101-red-team-rag-and-tenants.test.ts')
for (const required of ['the tool broker rechecks organization ownership at provider dispatch', 'the real ingestion, chunking, embedding and retrieval path', 'integrationCalls', 'outsideEvidence']) if (!tenantRedTeam.includes(required)) throw new Error(`AI tenant/RAG red-team coverage is missing ${required}`)
console.log('Agent tool tenant-dispatch and end-to-end RAG red-team guards passed.')
const modelCatalog = read('src/services/ai-model-catalog.ts')
for (const required of ['AI_MODEL_CATALOG_VERSION', 'AI_MODEL_TASK_PROFILES', 'contextWindowTokens', 'maxOutputTokens', 'laylaFlowCapabilities', 'KNOWLEDGE_BASE_EMBEDDING_DIMENSIONS', 'checkAiModelTask']) if (!modelCatalog.includes(required)) throw new Error(`AI model capability catalog is missing ${required}`)
const modelGate = read('src/services/ai-model-gate.ts')
// AUDIT fix context: the gate now passes ({ ...input, task: input.task }) into
// checkAiModelTask (task scoping refactor); the enforcement invariant is the
// call itself plus the embedding compatibility codes.
if (!/checkAiModelTask\(\{?\s*\.\.\.?\s*input/.test(modelGate) || !modelGate.includes('AI_EMBEDDING_DIMENSION_UNSUPPORTED') || !modelGate.includes('AI_EMBEDDING_INPUT_LIMIT')) throw new Error('Model and embedding gates must enforce task and vector compatibility metadata')
const ragService = read('src/services/rag-service.ts')
if (!ragService.includes('assertKnowledgeBaseEmbedding') || !ragService.includes('InvalidEmbeddingVectorError') || !ragService.includes('KNOWLEDGE_BASE_EMBEDDING_DIMENSIONS')) throw new Error('RAG ingestion and retrieval must reject invalid vector dimensions before storage or search')
const modelPolicy = read('src/services/ai-model-policy.ts')
// AUDIT fix context: embedding compatibility moved from a knowledgeBaseCompatible
// flag to embeddingModelPriced (price + dimension metadata gate in the catalog);
// agent fallback rejection still keys on the tools capability.
if (!modelPolicy.includes('embeddingModelPriced') || !modelPolicy.includes("laylaFlowCapabilities.includes('tools')")) throw new Error('Model policy must reject incompatible embeddings and agent fallbacks')
const modelPolicyApi = read('src/app/api/v1/ai/model-policy/route.ts')
if (!modelPolicyApi.includes('metadataVersion: AI_MODEL_CATALOG_VERSION') || !modelPolicyApi.includes('listAiEmbeddingModels()') || !modelPolicyApi.includes('AI_MODEL_TASK_PROFILES')) throw new Error('Model policy API must expose metadata, embedding compatibility and task profiles')
const modelPolicyUi = read('src/components/settings/ai-model-policy-page.tsx')
for (const required of ['Verified model capability catalog', 'Enforced per-task constraints', 'not compatible with current vector index', 'Incompatible saved fallbacks', 'Incompatible saved embedding models']) if (!modelPolicyUi.includes(required)) throw new Error(`Model Policy workspace is missing ${required}`)
const modelPolicyForm = read('src/lib/model-policy-form.ts')
if (!modelPolicyForm.includes('CatalogEmbeddingModel') || !modelPolicyForm.includes('knowledgeBaseCompatible') || !modelPolicyForm.includes('laylaFlowCapabilities')) throw new Error('Model Policy form must validate embedding dimensions and tool-capable fallbacks')
for (const [file, task] of [['src/app/api/v1/docs/chat/route.ts', "task: 'docs_chat'"], ['src/app/api/v1/ai/rag/query/route.ts', "task: 'rag'"], ['src/app/api/v1/ai/workflows/generate/route.ts', "task: 'workflow_generation'"], ['src/app/api/v1/ai/workflows/explain/route.ts', "task: 'workflow_generation'"], ['src/services/execution-diagnosis.ts', "task: 'execution_diagnosis'"], ['src/services/execution-engine.ts', "task: type === 'ai_agent' ? 'agent' : type === 'rag_query' ? 'rag' : 'workflow'"]]) if (!read(file).includes(task)) throw new Error(`Task-specific model gate is missing from ${file}`)
if (!read('src/services/integration-manager.ts').includes('estimatedInputTokens: aiOperation.estimatedInputTokens, maxOutputTokens: aiOperation.maxOutputTokens')) throw new Error('Integration AI gate must distinguish input from output token budgets')
if (!read('src/app/api/v1/ai/agent/run/route.ts').includes("task: 'agent'" ) || !read('src/services/workflow-tools.ts').includes("task: 'agent'")) throw new Error('Agent model calls must revalidate tool capability before each provider call')
if (!read('src/services/execution-engine.ts').includes('estimateWorkflowAiNodeTokenEstimate')) throw new Error('Workflow AI gate must estimate input and aggregate output tokens separately')
if (!read('src/services/node-executors/integrations.ts').includes('estimatedInputTokens: spec.estimatedInputTokens, maxOutputTokens: spec.maxOutputTokens')) throw new Error('Custom connector AI gate must distinguish input from output token budgets')
if (!fs.existsSync(path.join(root, 'src/__tests__/189-ai-model-catalog.test.ts')) || !fs.existsSync(path.join(root, 'scripts/browser-agent-ui/model-policy.cjs')) || !tenantRedTeam.includes('knowledge-base ingestion refuses a provider vector with the wrong dimension')) throw new Error('Model capability, browser or embedding dimension regression coverage is missing')
console.log('AI model metadata, task and embedding constraints passed static production guards.')

const agentExecutionLedger = read('supabase/migrations/0037_agent_action_execution_ledger.sql')
for (const required of ['agent_action_execution_events', 'create or replace function public.claim_agent_action_proposal_execution', 'create or replace function public.finish_agent_action_proposal_execution', 'create or replace function public.reconcile_stale_agent_action_proposal_executions', 'revoke all on public.agent_action_execution_events from public, anon, authenticated', 'EXECUTION_INTERRUPTED_OUTCOME_UNKNOWN', 'agent_action_execution_events_append_only', 'agent_action_execution_events_no_truncate', 'before truncate on public.agent_action_execution_events', 'agent action execution events are append-only']) {
  if (!agentExecutionLedger.includes(required)) throw new Error(`Agent execution ledger invariant is missing ${required}`)
}
const proposalHistoryRoute = read('src/app/api/v1/ai/agent/proposals/route.ts')
for (const required of ["from('agent_action_execution_events')", ".eq('org_id', ctx.orgId)", '.limit(500)', 'execution_events: eventsByProposal']) {
  if (!proposalHistoryRoute.includes(required)) throw new Error(`Agent execution event history is missing ${required}`)
}
const proposalHistoryUi = read('src/components/agents/agent-playground-page.tsx')
for (const required of ['Execution audit timeline', 'Metadata only; no arguments or provider response bodies are stored.']) {
  if (!proposalHistoryUi.includes(required)) throw new Error(`Agent execution timeline UI is missing ${required}`)
}
if (!fs.existsSync(path.join(root, 'src/__tests__/41-agent-action-execution-ledger.test.ts'))) throw new Error('Agent action execution ledger regression tests are missing')
console.log('Durable agent action execution ledger invariants passed.')

const agentRecoveryContracts = read('src/__tests__/42-agent-action-recovery-contracts.test.ts')
for (const required of ['claim is committed before provider invocation', 'provider timeout and thrown errors are ambiguous', 'durable finalization fails', 'stale running claims transition to unknown', 'reconciliation is organization scoped', 'ledger cannot be mutated or truncated']) {
  if (!agentRecoveryContracts.includes(required)) throw new Error(`Agent action recovery regression coverage is missing: ${required}`)
}
console.log('Agent action crash/recovery regression contract coverage passed.')

// API documentation must inventory every implemented route and stay generated from source.
import { spawnSync } from 'node:child_process'
const openApiCheck = spawnSync(process.execPath, ['scripts/generate-openapi.mjs', '--check'], { cwd: root, encoding: 'utf8' })
if (openApiCheck.status !== 0) throw new Error(`OpenAPI inventory is stale or incomplete: ${openApiCheck.stderr || openApiCheck.stdout}`)
const openApiSpec = JSON.parse(read('src/app/api/v1/docs/openapi.generated.json'))
const documentedOperations = Object.values(openApiSpec.paths).reduce((total, operations) => total + Object.keys(operations).length, 0)
if (Object.keys(openApiSpec.paths).length < 50 || documentedOperations < 70) throw new Error('OpenAPI inventory unexpectedly omits implemented API routes')
if (!openApiSpec.paths['/api/v1/ai/agent/proposals/{id}/execute']?.post) throw new Error('OpenAPI inventory omits approved agent action execution')
if (!openApiSpec.paths['/api/v1/approvals']?.get) throw new Error('OpenAPI inventory omits the approval inbox API')
console.log(`Generated OpenAPI route inventory passed (${Object.keys(openApiSpec.paths).length} paths, ${documentedOperations} operations).`)

// Scoped service API tokens: hashed-at-rest secrets, live membership checks,
// explicit resource scopes, admin-only management, and deny-by-default routing.
const apiTokenMigration = read('supabase/migrations/0038_scoped_service_api_tokens.sql')
for (const required of ['public.api_tokens', 'token_hash text NOT NULL UNIQUE', 'ENABLE ROW LEVEL SECURITY', 'REVOKE ALL ON TABLE public.api_tokens FROM anon, authenticated', 'GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.api_tokens TO service_role']) {
  if (!apiTokenMigration.includes(required)) throw new Error(`Service API token migration is missing ${required}`)
}
const apiTokenAuth = read('src/lib/api-handler.ts')
for (const required of ['function verifyApiToken', "createHash('sha256')", "startsWith('lf_live_')", "eq('status', 'active')", 'requiredApiTokenScope', 'tokenHasScope']) {
  if (!apiTokenAuth.includes(required)) throw new Error(`Service API token authentication is missing ${required}`)
}
const apiTokenManagement = read('src/app/api/v1/api-tokens/route.ts')
const apiTokenRevoke = read('src/app/api/v1/api-tokens/[id]/route.ts')
if (!apiTokenManagement.includes("requireOrgRole(ctx, ['owner', 'admin'])") || !apiTokenManagement.includes('randomBytes(32)') || !apiTokenManagement.includes('token_hash: tokenHash')) throw new Error('Service token issuance must be admin-only and persist only a token digest')
if (!apiTokenRevoke.includes("requireOrgRole(ctx, ['owner', 'admin'])") || !apiTokenRevoke.includes(".is('revoked_at', null)")) throw new Error('Service token revocation must be admin-only and scoped to active tokens')
const tokenScopes = read('src/lib/api-token-scopes.ts')
if (!tokenScopes.includes('Unknown endpoints are denied for service tokens by default.') || !tokenScopes.includes("return required !== null && scopes.includes(required)")) throw new Error('Service API tokens must deny unmapped endpoints and missing scopes')
const tokenUi = read('src/components/settings/api-tokens-page.tsx')
for (const required of ['Service API tokens', 'Create service token', 'Copy token', 'Revoke service token', 'owner', 'admin']) if (!(tokenUi + englishMessages).includes(required)) throw new Error(`Service token UI is missing ${required}`)
if (!read('src/components/layout/app-shell.tsx').includes("case 'api-tokens': return <ApiTokensPage />") || !read('src/components/canvas/canvas-sidebar.tsx').includes("page: 'api-tokens'")) throw new Error('Service API token UI is not reachable from application navigation')
if (!fs.existsSync(path.join(root, 'src/__tests__/42-api-token-scopes.test.ts'))) throw new Error('Service API token scope regression tests are missing')
console.log('Scoped service API token lifecycle invariants passed.')

// AI governance: atomic organization token reservations and admin-only controls.
const aiBudgetMigration = read('supabase/migrations/0039_ai_usage_budgets.sql')
for (const required of [
  'public.org_ai_budgets', 'public.ai_budget_reservations',
  'select b.daily_token_limit into v_limit from public.org_ai_budgets b where b.org_id = p_org_id for update',
  'v_used + p_requested_tokens > v_limit',
  'revoke all on public.ai_budget_reservations from anon, authenticated',
  'public.get_ai_budget_usage',
]) if (!aiBudgetMigration.includes(required)) throw new Error(`AI usage budget migration is missing ${required}`)
const atomicAiBudgetMigration = read('supabase/migrations/0075_atomic_ai_budget_reservation_attribution.sql')
for (const required of [
  'public.reserve_ai_run_budget_with_attribution',
  'from public.reserve_ai_run_budget(p_org_id, p_run_id, p_requested_tokens)',
  'set operation = p_operation',
  'security definer',
  'revoke all on function public.reserve_ai_run_budget_with_attribution',
  'to service_role',
]) if (!atomicAiBudgetMigration.includes(required)) throw new Error(`Atomic AI budget attribution migration is missing ${required}`)
if (!fs.existsSync(path.join(root, 'supabase/tests/0075_ai_budget_atomic_attribution.sql'))) throw new Error('Atomic AI budget reservation SQL regression is missing')
const pendingSettlementMigration = read('supabase/migrations/0076_ai_budget_pending_settlement.sql')
for (const required of ['pending_status', 'pending_actual_tokens', 'pending_usage', 'record_ai_run_pending_settlement', 'grant execute on function public.record_ai_run_pending_settlement']) if (!pendingSettlementMigration.includes(required)) throw new Error(`AI pending settlement migration is missing ${required}`)
if (!pendingSettlementMigration.includes('pending AI usage contains a non-allowlisted field') || !pendingSettlementMigration.includes('pending AI usage snapshot exceeds 32 KiB')) throw new Error('Pending AI settlement metadata must be allowlisted and bounded')
if (!pendingSettlementMigration.includes("reconciliation_checked_at timestamptz not null default 'epoch'::timestamptz")) throw new Error('AI budget reconciliation must persist fair scan-attempt timestamps')
const aiBudgetFinalizerSource = read('src/services/ai-budget.ts')
if (!aiBudgetFinalizerSource.includes(".lt('reconciliation_checked_at', olderThan)") || !aiBudgetFinalizerSource.includes("update({ reconciliation_checked_at: new Date().toISOString() })") || !aiBudgetFinalizerSource.includes(".order('reconciliation_checked_at', { ascending: true })")) throw new Error('AI budget reconciliation must advance through pending rows fairly')
if (!pendingSettlementMigration.includes("reconciliation_checked_at timestamptz not null default 'epoch'::timestamptz")) throw new Error('AI budget reconciliation requires fair durable attempt timestamps')
if (!aiBudgetFinalizerSource.includes(".order('reconciliation_checked_at', { ascending: true })") || !aiBudgetFinalizerSource.includes("update({ reconciliation_checked_at: new Date().toISOString() })")) throw new Error('AI budget reconciliation must advance through pending rows fairly')
if (!pendingSettlementMigration.includes("coalesce(p_usage->>'usageReported','false') = 'true'") || !pendingSettlementMigration.includes('select reserved_tokens into v_pending_tokens')) throw new Error('Pending settlement must retain the full reservation when provider usage is failed or unavailable')
if (aiBudgetFinalizerSource.indexOf("rpc('record_ai_run_pending_settlement'") < 0 || aiBudgetFinalizerSource.indexOf("rpc('record_ai_run_pending_settlement'") > aiBudgetFinalizerSource.indexOf(".select('provider,model,reserved_tokens,created_at')")) throw new Error('AI usage evidence must persist before reservation attribution is read')
if (!aiBudgetFinalizerSource.includes('usage.usageReported !== true') || !aiBudgetFinalizerSource.includes('usageReported: usage.usageReported === true')) throw new Error('AI budget finalization must retain the reservation when provider usage is missing')
if (!aiBudgetFinalizerSource.includes('const usageIsComplete = usage.usageReported === true') || !aiBudgetFinalizerSource.includes('inputTokens = usageIsComplete ? readNonNegativeInteger(usage.inputTokens) : null') || !aiBudgetFinalizerSource.includes('embeddingTokens = usageIsComplete ? readNonNegativeInteger(usage.embeddingTokens) : null')) throw new Error('Incomplete AI usage must not produce partial billable token dimensions')
if (!fs.existsSync(path.join(root, 'supabase/tests/0076_ai_budget_pending_settlement.sql'))) throw new Error('AI pending settlement SQL regression is missing')
const executionTimeoutMigration = read('supabase/migrations/0077_execution_timeout_snapshot.sql')
if (!executionTimeoutMigration.includes('timeout_ms integer not null default 300000') || !executionTimeoutMigration.includes('check (timeout_ms between 1000 and 300000)')) throw new Error('Execution timeout must be persisted with strict bounds')
if (!fs.existsSync(path.join(root, 'supabase/tests/0077_execution_timeout_snapshot.sql'))) throw new Error('Execution timeout persistence SQL regression is missing')
const executionWorkerSource = read('src/services/execution-worker.ts')
const retryRoute = read('src/app/api/v1/executions/[id]/retry/route.ts')
if (!executionEngineSource.includes('timeout_ms: executionTimeoutMs') || !executionEngineSource.includes('timeoutMs: Number.isSafeInteger(Number(exec.timeout_ms))')) throw new Error('Execution timeout must be stored and preserved on replay')
if (!executionWorkerSource.includes('Number.isSafeInteger(Number(execution.timeout_ms))')) throw new Error('Worker recovery must restore the persisted execution timeout')
if (!retryRoute.includes('timeoutMs: typeof execution.timeout_ms')) throw new Error('Explicit retries must preserve the original execution timeout')
const executionDetailsRoute = read('src/app/api/v1/executions/[id]/route.ts')
if (!executionDetailsRoute.includes('timeout_ms: resource.timeout_ms')) throw new Error('Execution inspection must expose the persisted timeout needed by retry clients')
const retryPolicySource = read('src/services/execution-retry-policy.ts')
for (const required of ['EXECUTION_OUTCOME_UNKNOWN', 'PROVIDER_OUTCOME_UNKNOWN', 'WORKER_CRASH_DURING_NODE', 'http_request', 'GET', 'HEAD', 'OPTIONS']) if (!retryPolicySource.includes(required)) throw new Error(`Unsafe full-workflow retry policy is missing ${required}`)
const phase1RuntimeSource = read('scripts/e2e-smoke.mjs')
if (!phase1RuntimeSource.includes('E2E Failed Pure Node Retry') || !phase1RuntimeSource.includes('E2E Unsafe AI Retry Guard') || !phase1RuntimeSource.includes('RETRY_MAY_DUPLICATE_SIDE_EFFECT') || !phase1RuntimeSource.includes('replay_of') || !phase1RuntimeSource.includes('aiCheckpointsBeforeInspection')) throw new Error('Phase 1 runtime E2E is missing failed-node retry or read-only inspection assertions')
const executeSchema = read('src/lib/validations.ts')
const executeRoute = read('src/app/api/v1/workflows/[id]/execute/route.ts')
const aiTimeoutE2ESource = read('scripts/e2e-smoke.mjs')
if (!executionAccessSource.includes('[TABLES.executions]:') || !executionAccessSource.includes('workflow_definition, timeout_ms, triggered_by')) throw new Error('Scoped execution reads must include the persisted timeout for retries')
if (!aiTimeoutE2ESource.includes('timeoutMs: 1000') || !aiTimeoutE2ESource.includes('/cancel')) throw new Error('AI timeout/cancellation runtime fixtures are missing their trigger paths')
if (!executeSchema.includes('timeoutMs: z.number().int().min(1000).max(300000).optional()') || !executeRoute.includes('timeoutMs: parsed.data.timeoutMs')) throw new Error('Execute API must accept and persist bounded execution timeouts')
if (!aiTimeoutE2ESource.includes('Timed-out AI provider request did not retain its full conservative budget reservation') || !aiTimeoutE2ESource.includes('Cancelled in-flight AI provider request did not retain its full conservative budget reservation')) throw new Error('Runtime E2E must verify AI timeout and cancellation budget retention')
const aiBudgetRecoverySource = read('src/services/ai-budget.ts')
const aiWorkerSource = read('src/services/execution-worker.ts')
const aiRecoveryRuntimeTest = read('scripts/test-ai-budget-reconciliation-runtime.ts')
const aiRuntimeE2E = read('scripts/e2e-smoke.mjs')
if (!aiBudgetRecoverySource.includes('export async function reconcilePendingAiBudgetSettlements')) throw new Error('Durable workflow AI budget reconciliation service is missing')
if (!aiBudgetRecoverySource.includes("checkpoint.status !== 'success'") || !aiBudgetRecoverySource.includes('reportedWorkflowAiUsageTokens(output, reservedTokens)')) throw new Error('AI budget recovery must settle only durable successful checkpoints with conservative usage fallback')
if (!aiWorkerSource.includes('AI_BUDGET_RECONCILIATION_INTERVAL_MS') || !aiWorkerSource.includes('runAiBudgetReconciliationSweep()')) throw new Error('Execution worker must schedule AI budget reconciliation')
if (!aiRecoveryRuntimeTest.includes('Ambiguous failed/unknown provider outcome was incorrectly settled or released')) throw new Error('AI budget reconciliation runtime regression is missing its unknown-outcome assertion')
if (!aiRuntimeE2E.includes('scripts/test-ai-budget-reconciliation-runtime.ts')) throw new Error('AI budget reconciliation runtime regression is not wired into the local E2E suite')
const aiAgentRunRoute = read('src/app/api/v1/ai/agent/run/route.ts')
const aiRoutingSource = read('src/services/ai-routing.ts')
if (aiAgentRunRoute.indexOf('reserveAiRunBudget(') < 0 || aiAgentRunRoute.indexOf('reserveAiRunBudget(') > aiAgentRunRoute.indexOf('attempt: (candidate) => createAgentRun(')) throw new Error('AI agent run must reserve budget before model execution')
if (aiRoutingSource.indexOf('await params.reserve(candidate, index)') < 0 || aiRoutingSource.indexOf('await params.reserve(candidate, index)') > aiRoutingSource.indexOf('await params.attempt(candidate, index)')) throw new Error('Model routing must reserve budget before every provider attempt, including fallback')
// AUDIT fix context: the reservation formula now includes estimated input
// tokens per iteration (root deadline sharing refactor): maxIterations * (input + maxTokens).
if (!aiAgentRunRoute.includes('maxIterationsValue * (estimatedInputTokens + maxTokensValue)') || !aiAgentRunRoute.includes("'AI_DAILY_BUDGET_EXCEEDED'") || !aiAgentRunRoute.includes('return budget.allowed') || !aiAgentRunRoute.includes('forbidden(budgetMessage(lastBudget))')) throw new Error('AI agent run budget reservation or exhaustion handling is missing')
const aiGovernanceRoute = read('src/app/api/v1/ai/governance/route.ts')
if (!aiGovernanceRoute.includes("requireOrgRole(ctx, ['owner', 'admin'])") || !aiGovernanceRoute.includes('1_000_000_000')) throw new Error('AI governance controls must be bounded and admin-only')
if (!read('src/components/layout/app-shell.tsx').includes("case 'ai-governance': return <AiGovernancePage />") || !read('src/components/layout/sidebar.tsx').includes("page: 'ai-governance'")) throw new Error('AI governance page is not reachable from application navigation')
if (!fs.existsSync(path.join(root, 'src/__tests__/43-ai-governance-budget.test.ts'))) throw new Error('AI governance budget regression tests are missing')
for (const required of ["rpc('get_ai_budget_recent_usage'", 'p_org_id: ctx.orgId', 'recentUsage']) if (!aiGovernanceRoute.includes(required)) throw new Error(`AI governance recent usage history is missing ${required}`)
if (!read('supabase/migrations/0045_ai_budget_money_text_rpc.sql').includes('limit 25')) throw new Error('AI governance recent usage RPC must bound history to 25 rows')
const aiGovernanceUi = read('src/components/settings/ai-governance-page.tsx')
for (const required of ['Recent AI usage', 'data.recentUsage.map', 'supported AI workflow nodes']) if (!aiGovernanceUi.includes(required)) throw new Error(`AI governance usage UI is missing ${required}`)
console.log('AI governance and atomic token budget invariants passed.')

// Every synchronous server-side AI feature must reserve organization budget before provider work.
for (const [routePath, providerCall] of [
  ['src/app/api/v1/ai/rag/query/route.ts', 'runRAGPipeline('],
  ['src/app/api/v1/ai/workflows/generate/route.ts', 'completeText('],
  ['src/app/api/v1/ai/workflows/explain/route.ts', 'completeText('],
  ['src/services/execution-diagnosis.ts', 'completeText('],
]) {
  const source = read(routePath)
  if (!source.includes('reserveAiRunBudget(') || !source.includes('finalizeAiRunBudget(')) throw new Error(`AI route lacks budget reservation/finalization: ${routePath}`)
  if (source.indexOf('reserveAiRunBudget(') > source.indexOf(providerCall)) throw new Error(`AI budget must be reserved before provider call: ${routePath}`)
}
if (!aiAgentRunRoute.includes('maxIterationsValue * (estimatedInputTokens + maxTokensValue)')) throw new Error('Agent budget must include an input-token estimate as well as output allowance')
console.log('Cross-route AI usage budget coverage invariants passed.')


// Workflow execution AI nodes share the organization-level token budget.
const workflowAiBudgetService = read('src/services/ai-budget.ts')
// format_social joined the shared workflow AI budget when social nodes started
// spending tokens through the same helper.
for (const required of ['estimateWorkflowAiNodeBudget', 'reportedWorkflowAiUsageTokens', "['ai_agent', 'openai_completion', 'rag_query', 'format_social']", 'return reservedTokens']) {
  if (!workflowAiBudgetService.includes(required)) throw new Error(`Workflow AI budget helper is missing ${required}`)
}
const workflowExecutionEngine = read('src/services/execution-engine.ts')
for (const required of ['reserveAiRunBudget(executionOrgId, aiReservationId, aiReservationTokens, { operation:', "code: 'AI_DAILY_BUDGET_EXCEEDED'", "code: 'AI_BUDGET_UNAVAILABLE'", 'reportedWorkflowAiUsageTokens(result.output, aiReservationTokens)', 'await finalizeAiRunBudget(executionOrgId, aiReservationId, chargedTokens, budgetStatus, extractAiUsageDetails(result.output))']) {
  if (!workflowExecutionEngine.includes(required)) throw new Error(`Workflow execution AI budget enforcement is missing ${required}`)
}
if (!fs.existsSync(path.join(root, 'src/__tests__/43-ai-governance-budget.test.ts'))) throw new Error('Workflow AI budget regression tests are missing')
console.log('Workflow execution AI token budget enforcement invariants passed.')


const aiAttributionMigrationV22 = read('supabase/migrations/0040_ai_usage_attribution.sql')
for (const required of ['add column if not exists operation text', 'add column if not exists provider text', 'add column if not exists model text', 'ai_budget_reservations_operation_length_check']) {
  if (!aiAttributionMigrationV22.includes(required)) throw new Error(`AI usage attribution migration missing: ${required}`)
}
const aiBudgetServiceV22 = read('src/services/ai-budget.ts')
for (const required of ['safeAttribution(attribution.operation, 80)', 'AI usage budget is unavailable; the run was blocked', ".eq('org_id', orgId).eq('run_id', runId)"]) {
  if (!aiBudgetServiceV22.includes(required)) throw new Error(`AI usage attribution safety invariant missing: ${required}`)
}
const aiGovernanceRouteV22 = read('src/app/api/v1/ai/governance/route.ts')
if (!aiGovernanceRouteV22.includes("rpc('get_ai_budget_recent_usage'")) throw new Error('AI usage history must use the exact-text usage RPC')
const aiRecentUsageMigrationV27 = read('supabase/migrations/0045_ai_budget_money_text_rpc.sql')
if (!aiRecentUsageMigrationV27.includes('where r.org_id = p_org_id and r.created_at >= p_since') || !aiRecentUsageMigrationV27.includes('r.operation::text, r.provider::text, r.model::text')) throw new Error('AI usage history attribution must remain organization-scoped and preserve provider/model metadata')
if (!read('src/components/settings/ai-governance-page.tsx').includes('Operation / model')) throw new Error('AI governance UI must display usage attribution')


// Versioned AI cost accounting: provider-reported usage, exact model pricing,
// integer micro-USD persistence, and explicit unknown-cost states.
const aiCostMigration = read('supabase/migrations/0041_ai_cost_accounting.sql')
for (const required of ['estimated_cost_microusd bigint', 'pricing_catalog_version text', 'cost_status text', 'public.finalize_ai_run_cost', 'revoke all on function public.finalize_ai_run_cost', 'public.get_ai_budget_usage']) {
  if (!aiCostMigration.includes(required)) throw new Error(`AI cost-accounting migration is missing ${required}`)
}
const aiPricing = read('src/services/ai-pricing.ts')
for (const required of ['AI_PRICING_CATALOG_VERSION', 'AI_PRICING_CATALOG_REVIEWED_AT', 'estimateAiCostMicrousd', 'unpriced_model', 'usage_incomplete', 'developers.openai.com/api/docs/pricing', 'platform.claude.com/docs/en/about-claude/pricing']) {
  if (!aiPricing.includes(required)) throw new Error(`Versioned AI pricing catalog is missing ${required}`)
}
const aiCostService = read('src/services/ai-budget.ts')
for (const required of ["rpc('finalize_ai_run_cost_v3'", 'estimateAiCostMicrousd', 'inputTokens', 'embeddingTokens', 'costStatus']) {
  if (!aiCostService.includes(required)) throw new Error(`AI cost finalization is missing ${required}`)
}
if (!aiGovernanceRoute.includes('estimated_cost_microusd') || !aiGovernanceRoute.includes('unpricedRuns')) throw new Error('AI governance API must expose priced costs and unpriced run counts')
const aiGovernanceUiCost = read('src/components/settings/ai-governance-page.tsx')
for (const required of ['Estimated AI cost today', 'Model not priced', 'Usage incomplete', 'pricingCatalogVersion']) {
  if (!aiGovernanceUiCost.includes(required)) throw new Error(`AI governance cost UI is missing ${required}`)
}
if (!fs.existsSync(path.join(root, 'src/__tests__/45-ai-cost-accounting.test.ts'))) throw new Error('AI cost-accounting regression tests are missing')
console.log('Versioned AI USD cost-accounting invariants passed.')
const cachePricingSource = read('src/services/ai-pricing.ts')
const cacheBudgetSource = read('src/services/ai-budget.ts')
const cacheMigrationSource = read('supabase/migrations/0042_ai_cache_cost_accounting.sql')
if (!cachePricingSource.includes('cacheReadInputTokens') || !cachePricingSource.includes('cacheWrite5mInputTokens')) throw new Error('cache-aware cost pricing missing')
if (!cacheBudgetSource.includes('p_cache_read_input_tokens') || !cacheBudgetSource.includes("rpc('finalize_ai_run_cost_v3'")) throw new Error('cache usage is not persisted by the finalizer')
if (!cacheMigrationSource.includes('cache_write_1h_input_tokens') || !cacheMigrationSource.includes('finalize_ai_run_cost_v2')) throw new Error('cache accounting migration incomplete')
console.log('Provider cache token pricing and persistence invariants passed.')


// AI provider calls hidden behind knowledge-base ingestion and native connectors
// must share the same organization budget; no connector may silently bypass it.
const knowledgeIngestionRoute = read('src/app/api/v1/knowledge-base/route.ts')
if (knowledgeIngestionRoute.indexOf('reserveAiRunBudget(') > knowledgeIngestionRoute.indexOf('ingestKnowledgeBaseDocument(')) throw new Error('Knowledge-base embeddings must reserve AI budget before provider execution')
const integrationManagerAi = read('src/services/integration-manager.ts')
for (const required of ['getMeteredAiOperation', 'AI_BUDGET_CONTEXT_REQUIRED', "operation === 'chat_completion'", "operation === 'message'", "operation === 'embedding'", 'finalizeAiRunBudget']) {
  if (!integrationManagerAi.includes(required)) throw new Error(`Native connector AI metering is missing ${required}`)
}
if (integrationManagerAi.indexOf('reserveAiRunBudget(') > integrationManagerAi.indexOf('const result = await executeOperation(')) throw new Error('Native connector AI budget must be reserved before connector/provider execution')
for (const relative of ['src/app/api/v1/integrations/[key]/execute/route.ts', 'src/services/agent-tool-broker.ts', 'src/app/api/v1/ai/agent/proposals/[id]/execute/route.ts']) {
  if (!read(relative).includes('orgId:')) throw new Error(`AI connector execution must pass organization budget context: ${relative}`)
}
const customConnectorAiMetering = read('src/services/node-executors/integrations.ts')
for (const required of ['executeCustomConnectorAiAware', 'AI_BUDGET_CONTEXT_REQUIRED', 'AI_DAILY_BUDGET_EXCEEDED', 'AI_USAGE_FINALIZATION_FAILED']) {
  if (!customConnectorAiMetering.includes(required)) throw new Error(`Custom connector AI metering is missing ${required}`)
}
console.log('Knowledge-base ingestion, native connectors, and known AI custom-connector budget coverage invariants passed.')


const aiModelCompatibility = read('src/services/ai-models.ts')
for (const required of ['normalizeAiModelId', 'claude-sonnet-5-5', 'claude-haiku-5-5', 'gpt-4o']) {
  if (!aiModelCompatibility.includes(required)) throw new Error(`AI model lifecycle compatibility is missing ${required}`)
}
const orchestratorModelRouting = read('src/services/ai-orchestrator.ts')
if (!orchestratorModelRouting.includes('normalizeAiModelId(provider, config.model)')) throw new Error('Central LLM calls must normalize retired model IDs before provider execution')
const connectorSdkModels = read('src/services/connector-sdk.ts')
if (connectorSdkModels.includes("options: ['gpt-4o', 'gpt-4o-mini', 'gpt-4-turbo']") || connectorSdkModels.includes("options: ['claude-sonnet-4-20250514', 'claude-3-5-sonnet-20241022', 'claude-3-haiku-20240307']")) throw new Error('Provider connector UI still advertises retired model IDs')
if (!fs.existsSync(path.join(root, 'scripts/test-ai-pricing.cjs'))) throw new Error('Standalone AI pricing runtime tests are missing')
console.log('AI model lifecycle and repeatable runtime pricing test invariants passed.')

// Actual provider invoice reconciliation must be separate from standard-rate estimates.
const invoiceMigration = read('supabase/migrations/0043_ai_provider_invoice_reconciliation.sql')
for (const required of ['public.ai_provider_invoice_lines', 'unique (org_id, provider, invoice_id, line_item_id)', 'public.import_ai_provider_invoice_lines', 'public.get_ai_invoice_reconciliation', 'on conflict (org_id, provider, invoice_id, line_item_id) do nothing', 'revoke all on public.ai_provider_invoice_lines from anon, authenticated']) {
  if (!invoiceMigration.includes(required)) throw new Error(`Provider invoice reconciliation migration is missing ${required}`)
}
const invoiceParser = read('src/lib/ai-invoice-csv.ts')
for (const required of ['parseAiInvoiceCsv', 'MAX_LINES = 5000', '2_000_000', 'Only USD invoices are accepted', 'amount_microusd']) {
  if (!invoiceParser.includes(required)) throw new Error(`Provider invoice CSV validation is missing ${required}`)
}
const invoiceRoute = read('src/app/api/v1/ai/governance/invoices/route.ts')
if (!invoiceRoute.includes("requireOrgRole(ctx, ['owner', 'admin'])") || !invoiceRoute.includes('p_org_id: ctx.orgId')) throw new Error('Provider invoice API must be admin-only and tenant scoped')
const invoiceUi = read('src/components/settings/ai-governance-page.tsx')
for (const required of ['Provider invoice reconciliation', 'Actual billed (USD)', 'Estimated (USD)', 'Variance (USD)', 'Validate and import invoice']) {
  if (!invoiceUi.includes(required)) throw new Error(`AI governance invoice reconciliation UI is missing ${required}`)
}
if (!fs.existsSync(path.join(root, 'scripts/test-ai-invoice-csv.cjs'))) throw new Error('Provider invoice CSV runtime tests are missing')
console.log('Actual provider invoice reconciliation invariants passed.')

// Keep monetary micro-dollar amounts exact across PostgreSQL bigint -> JSON -> UI.
const moneySource = read('src/lib/money.ts')
for (const required of ['BigInt(value)', 'formatUsdMicrousd', 'compareMicrousd', 'Number.isSafeInteger']) if (!moneySource.includes(required)) throw new Error(`Exact money handling is missing ${required}`)
for (const file of ['src/app/api/v1/ai/governance/route.ts', 'src/app/api/v1/ai/governance/invoices/route.ts']) { const source = read(file); if (source.includes('Number(row.estimated_cost_microusd') || source.includes('Number(row.actual_cost_microusd') || source.includes('Number(row.variance_microusd')) throw new Error(`Money bigint must not be converted to Number in ${file}`) }
if (!fs.existsSync(path.join(root, 'scripts/test-ai-money.cjs'))) throw new Error('Exact money runtime tests are missing')
console.log('Exact USD micro-dollar serialization and formatting invariants passed.')

const invoiceNumericMigration = read('supabase/migrations/0044_ai_invoice_numeric_aggregates.sql')
for (const required of ['actual_cost_microusd text', 'estimated_cost_microusd text', 'variance_microusd text', 'sum(l.amount_microusd::numeric)', '::text as variance_microusd', 'grant execute on function public.get_ai_invoice_reconciliation(text) to service_role']) if (!invoiceNumericMigration.includes(required)) throw new Error(`Exact invoice aggregate migration is missing ${required}`)
if (!fs.existsSync(path.join(root, 'supabase/config.toml'))) throw new Error('Local Supabase config is required for reproducible migration validation')
if (!read('supabase/tests/0043_ai_provider_invoice_reconciliation.sql').includes('10000000000000000000::numeric')) throw new Error('Invoice database test must cover aggregate totals beyond bigint range')
const budgetMoneyMigration = read('supabase/migrations/0045_ai_budget_money_text_rpc.sql')
for (const required of ['estimated_cost_microusd text', 'v_cost numeric', 'v_cost::text', 'get_ai_budget_recent_usage', 'r.estimated_cost_microusd::text']) if (!budgetMoneyMigration.includes(required)) throw new Error(`Exact AI budget money RPC is missing ${required}`)
if (!read('src/app/api/v1/ai/governance/route.ts').includes("rpc('get_ai_budget_recent_usage'")) throw new Error('AI governance recent usage must use the exact-text RPC rather than raw bigint JSON')
console.log('Exact invoice aggregate and local database-test invariants passed.')

const boundedBodySource = read('src/lib/request-body.ts')
for (const required of ['readTextBodyLimited', 'request.body.getReader()', 'total > maxBytes', "new TextDecoder('utf-8', { fatal: true })"]) if (!boundedBodySource.includes(required)) throw new Error(`Bounded request-body validation is missing ${required}`)
const invoiceApiSource = read('src/app/api/v1/ai/governance/invoices/route.ts')
if (!invoiceApiSource.includes('readTextBodyLimited(req, 4_200_000)')) throw new Error('Invoice CSV endpoint must enforce a streaming request-body limit before JSON parsing')
if (!fs.existsSync(path.join(root, 'scripts/test-ai-request-body.cjs'))) throw new Error('Bounded request-body runtime regression tests are missing')
console.log('Streaming request-size and UTF-8 validation invariants passed.')

// Stale execution reconciliation must release the newly reclaimed lease when
// it fails an ambiguous in-flight node; this worker path returns before the
// normal finally/release RPC can run.
const schedulerRetrySource = read('src/services/execution-worker.ts')
const schedulerErrorCatchStart = schedulerRetrySource.indexOf('} catch (scheduleError) {')
const schedulerErrorCatchEnd = schedulerRetrySource.indexOf("'Scheduled workflow failed; preserving occurrence for claim-timeout retry'", schedulerErrorCatchStart)
if (schedulerErrorCatchStart < 0 || schedulerErrorCatchEnd < 0) throw new Error('Scheduled occurrence failures must preserve retry diagnostics')
const schedulerErrorCatchBody = schedulerRetrySource.slice(schedulerErrorCatchStart, schedulerErrorCatchEnd)
if (schedulerErrorCatchBody.includes('next_run_at: next.toISOString()') || schedulerErrorCatchBody.includes('schedule_claim_token: null')) {
  throw new Error('Transient schedule errors must not consume the due occurrence or clear its claim')
}
if (!fs.existsSync(path.join(root, 'src/__tests__/49-schedule-retry-contract.test.ts'))) throw new Error('Scheduled occurrence retry contract test is missing')

const executionWorkerLeaseValidation = read('src/services/execution-worker.ts')
const workerClaimPosition = executionWorkerLeaseValidation.indexOf("rpc('claim_execution'")
const workerReconcilePosition = executionWorkerLeaseValidation.indexOf("rpc('reconcile_stale_execution'")
const workerSnapshotValidationPosition = executionWorkerLeaseValidation.indexOf('WorkflowDefinitionSchema.safeParse(workflowDefinition)')
if (workerClaimPosition < 0 || workerReconcilePosition <= workerClaimPosition || workerSnapshotValidationPosition <= workerReconcilePosition) {
  throw new Error('Execution snapshot validation must follow lease claim and stale-state reconciliation')
}
for (const required of ['worker_lease_id: null', 'worker_heartbeat_at: null', "markExecutionFailed(executionId, 'Stored workflow definition is invalid', WORKER_ID)"]) {
  if (!executionWorkerLeaseValidation.includes(required)) throw new Error(`Worker failure handling must fence and clear terminal lease state: ${required}`)
}

const staleRecoveryMigrationV30 = read('supabase/migrations/0046_atomic_stale_execution_reconciliation.sql')
const staleRecoverySqlTestV30 = read('supabase/tests/0046_stale_execution_recovery.sql')
for (const required of ['worker_lease_id = null', 'worker_heartbeat_at = null', "return 'ambiguous_failed'"]) {
  if (!staleRecoveryMigrationV30.includes(required)) throw new Error(`Stale execution recovery must clean up failed lease state: ${required}`)
}
for (const required of ['public.claim_execution(v_safe_exec, v_safe_recovery_worker, 90)', 'public.claim_execution(v_ambiguous_exec, v_ambiguous_recovery_worker, 90)', 'old worker lease must be rejected after reclaim', 'ambiguous failed execution must release its reclaimed worker lease']) {
  if (!staleRecoverySqlTestV30.includes(required)) throw new Error(`Stale execution SQL test must cover actual lease reclaim lifecycle: ${required}`)
}
console.log('Stale execution reclaimed-lease cleanup and crash-recovery lifecycle invariants passed.')

// Parent recovery must query the dedicated relationship columns introduced by
// migration 0101; trigger_data may contain only an encrypted envelope.
const encryptedParentRecovery = read('supabase/migrations/0108_encrypted_subworkflow_parent_recovery.sql')
const encryptedParentRecoveryTest = read('supabase/tests/0046_stale_execution_recovery.sql')
for (const required of ['child.parent_execution_id = p_execution_id', 'child.parent_node_id = n.node_id']) {
  if (!encryptedParentRecovery.includes(required)) throw new Error(`Encrypted sub-workflow parent recovery is missing: ${required}`)
}
if (encryptedParentRecovery.includes('child.trigger_data @>')) throw new Error('Sub-workflow recovery must not query encrypted trigger_data')
if (!encryptedParentRecoveryTest.includes('sealed:opaque-trigger-data') || !encryptedParentRecoveryTest.includes('parent_execution_id, parent_node_id')) {
  throw new Error('Sub-workflow recovery SQL test must exercise encrypted trigger_data with dedicated parent-link columns')
}
console.log('Encrypted sub-workflow parent recovery invariants passed.')

// Migration 0101 cannot SQL-decrypt rows that were already encrypted. The
// worker must repair those legacy child links with the application key before
// calling the encrypted-data-safe reconciliation function.
const workerSourceForEncryptedLinks = read('src/services/execution-worker.ts')
const encryptedLinkRecoveryTest = read('src/__tests__/71-worker-uncertain-lease-recovery.test.ts')
for (const required of [
  'repairEncryptedSubworkflowParentLinks',
  "decodeSensitiveField('executions', 'trigger_data'",
  "eq('node_type', 'sub_workflow')",
  "rpc('reconcile_stale_execution'",
  'parentExecutionId',
  'parentNodeId',
]) {
  if (!workerSourceForEncryptedLinks.includes(required)) throw new Error(`Encrypted legacy child-link repair is missing: ${required}`)
}
if (!encryptedLinkRecoveryTest.includes('encrypted legacy child links are repaired before parent lease reconciliation')) {
  throw new Error('Encrypted legacy child-link recovery regression test is missing')
}
console.log('Encrypted legacy child-link repair invariants passed.')

// API-trigger idempotency must be backed by a database uniqueness constraint,
// request-digest binding, and a conflict response for key reuse with new input.
const triggerIdempotencySource = read('src/services/execution-engine.ts')
const manualExecuteRoute = read('src/app/api/v1/workflows/[id]/execute/route.ts')
const triggerIdempotencyMigration = read('supabase/migrations/0047_trigger_request_idempotency.sql')
for (const required of ['triggerIdempotencyKey', 'trigger_request_hash', 'IdempotencyConflictError', '23505']) {
  if (!triggerIdempotencySource.includes(required)) throw new Error(`Execution request idempotency is missing ${required}`)
}
for (const required of ['idempotency-key', 'triggerIdempotencyKey: suppliedKey', 'IdempotencyConflictError', 'status: 409']) {
  if (!manualExecuteRoute.includes(required)) throw new Error(`Manual execute API idempotency contract is missing ${required}`)
}
for (const required of ['add column if not exists trigger_idempotency_key', 'add column if not exists trigger_request_hash', 'create unique index if not exists idx_executions_trigger_idempotency']) {
  if (!triggerIdempotencyMigration.includes(required)) throw new Error(`Trigger idempotency migration is missing ${required}`)
}
if (!fs.existsSync(path.join(root, 'src/__tests__/54-trigger-request-idempotency.test.ts'))) throw new Error('API trigger request idempotency regression tests are missing')
console.log('API trigger request idempotency and key-reuse conflict invariants passed.')

// A full-workflow retry must not replay completed side effects or nodes whose
// provider outcome is unknown. The retry API currently creates a fresh run,
// so it blocks unsafe retries until checkpoint-aware resume exists.
const retryRouteSafety = read('src/app/api/v1/executions/[id]/retry/route.ts') + read('src/services/execution-retry-policy.ts')
for (const required of ['TABLES.node_executions', 'EXECUTION_OUTCOME_UNKNOWN', 'WORKER_CRASH_DURING_NODE', 'RETRY_MAY_DUPLICATE_SIDE_EFFECT', 'status: 409']) {
  if (!retryRouteSafety.includes(required)) throw new Error(`Unsafe full-workflow retry protection is missing ${required}`)
}
console.log('Unsafe workflow retry side-effect protection invariants passed.')


const executionEngineSourceV39 = read('src/services/execution-engine.ts')
const httpExecutorSourceV39 = read('src/services/node-executors/http.ts')
const sharedExecutorSourceV39 = read('src/services/node-executors/shared.ts')
const integrationsExecutorSourceV39 = read('src/services/node-executors/integrations.ts')
const skippedCheckpointMigrationV39 = read('supabase/migrations/0048_fenced_skipped_node_checkpoints.sql')
if (!executionEngineSourceV39.includes("rpc('checkpoint_node_skipped'")) throw new Error('Skipped-node checkpoints must be persisted through the lease-fenced RPC')
if (!executionEngineSourceV39.includes('if (skippedInsertError) throw skippedInsertError')) throw new Error('Skipped-node persistence errors must stop DAG completion')
if (!skippedCheckpointMigrationV39.includes("execution_row.status <> 'running'")) throw new Error('Skipped-node checkpoint RPC must require a running execution')
if (!skippedCheckpointMigrationV39.includes('execution_row.worker_lease_id is distinct from p_worker_id')) throw new Error('Skipped-node checkpoint RPC must fence stale workers')
if (!httpExecutorSourceV39.includes('stableActionKey(executionId, node.id, `http:${normalizedMethod}${loopSuffix}`)')) throw new Error('HTTP write idempotency must be stable across node-execution row IDs')
if (!httpExecutorSourceV39.includes("if (isWrite && response.status >= 500)")) throw new Error('HTTP write server errors must fail closed as ambiguous provider outcomes')
if (!httpExecutorSourceV39.includes('HTTP write request failed before a definitive response was received')) throw new Error('HTTP write transport failures must remain ambiguous and non-retryable')
if (!httpExecutorSourceV39.includes('HTTP write response could not be read completely')) throw new Error('HTTP write response-body failures must remain ambiguous and non-retryable')
if (!httpExecutorSourceV39.includes('HTTP write returned a redirect without a definitive action result')) throw new Error('HTTP write redirects must not permit unsafe full-workflow retries')
if (!httpExecutorSourceV39.includes('HTTP write response exceeds the 2 MiB limit and cannot be fully inspected')) throw new Error('Oversized HTTP write responses must retain ambiguous provider outcomes')
if (!httpExecutorSourceV39.includes("code: 'PROVIDER_OUTCOME_UNKNOWN'") || !httpExecutorSourceV39.includes('retryable: false')) throw new Error('Ambiguous HTTP write outcomes must not auto-retry')
if (!sharedExecutorSourceV39.includes('laylaflow-action:v1:${provider}:${executionId}:${nodeId}')) throw new Error('Provider action identity helper is missing')
if (!integrationsExecutorSourceV39.includes("stableActionUuid(executionId, node.id, 'slack.chat.postMessage')")) throw new Error('Slack client_msg_id idempotency is missing')
if (!integrationsExecutorSourceV39.includes("stableActionKey(executionId, node.id, 'gmail.messages.send')")) throw new Error('Gmail stable reconciliation identity is missing')
if (!integrationsExecutorSourceV39.includes("code: 'PROVIDER_OUTCOME_UNKNOWN', retryable: false")) throw new Error('Ambiguous provider write outcomes must not auto-retry')
if (!(read('src/app/api/v1/executions/[id]/retry/route.ts') + read('src/services/execution-retry-policy.ts')).includes("error.code === 'PROVIDER_OUTCOME_UNKNOWN'")) throw new Error('Full-workflow retry must be blocked after an ambiguous provider outcome')
if (!fs.existsSync(path.join(root, 'supabase/tests/0048_fenced_skipped_node_checkpoints.sql'))) throw new Error('PostgreSQL regression test for skipped-node lease fencing is missing')
console.log('Fenced skipped-node checkpoints and stable provider action identity invariants passed.')

const providerReconciliationMigrationV40 = read('supabase/migrations/0049_provider_action_reconciliation.sql')
const providerReconciliationRouteV40 = read('src/app/api/v1/executions/[id]/reconcile/route.ts')
if (!providerReconciliationMigrationV40.includes('record_provider_action_reconciliation')) throw new Error('Ambiguous provider outcomes must have a durable reconciliation RPC')
if (!providerReconciliationMigrationV40.includes('idx_provider_action_reconciliation_final_once')) throw new Error('Final provider reconciliation decisions must be single-write')
if (!providerReconciliationRouteV40.includes("requireOrgRole(ctx, ['owner', 'admin'])")) throw new Error('Provider reconciliation must be restricted to organization owners/admins')
if (!providerReconciliationRouteV40.includes('automaticResume: false')) throw new Error('Provider reconciliation must not silently replay an execution')
console.log('Provider action reconciliation invariants passed')
const providerReconciliationUiV41 = read('src/components/executions/execution-detail-page.tsx')
if (!providerReconciliationUiV41.includes('Provider outcome reconciliation')) throw new Error('Execution detail UI must expose ambiguous provider reconciliation')
if (!providerReconciliationUiV41.includes('Confirmed not performed')) throw new Error('Execution detail UI must support explicit negative provider reconciliation')
if (!providerReconciliationUiV41.includes('does not resume or replay this workflow')) throw new Error('Execution detail UI must make non-resuming reconciliation explicit')
console.log('Provider reconciliation UI invariants passed')

// Canvas persistence and drag/drop safety contracts (v42).
const canvasSourceV42 = read('src/components/canvas/canvas-editor.tsx')
const canvasGraphSourceV42 = read('src/lib/canvas-graph.ts')
const storeSourceV42 = read('src/lib/store.ts')
if (!canvasSourceV42.includes('onEdgesChange={handleEdgesChange}')) throw new Error('Canvas edge changes are not wired to the persisted workflow draft')
if (!canvasSourceV42.includes('resolveCanvasDropConfig(dataStr)')) throw new Error('Canvas drop handler does not validate node payloads against the canonical catalog')
if (!canvasSourceV42.includes('validateCanvasConnection(connection')) throw new Error('Canvas connections are not validated before insertion')
if (!canvasGraphSourceV42.includes('would create a cycle')) throw new Error('Canvas graph does not prevent cyclic connections')
if (!canvasGraphSourceV42.includes('config.hidden')) throw new Error('Canvas drag/drop may expose hidden legacy nodes')
if (!storeSourceV42.includes('state.workflowDefinition === submittedDefinition')) throw new Error('Workflow save can incorrectly clear dirty state after concurrent edits')


// Trigger editor contract: expose only behavior implemented by the actual ingress APIs.
const triggerPanelV43 = read('src/components/canvas/property-panel.tsx')
const canvasGraphV43 = read('src/lib/canvas-graph.ts')
if (!triggerPanelV43.includes("effectiveNodeType === 'webhook_trigger'")) throw new Error('Webhook-only settings must not appear on manual trigger nodes')
if (!triggerPanelV43.includes('Webhook ingress currently accepts POST requests')) throw new Error('Webhook trigger must disclose the actual POST-only ingress contract')
if (!triggerPanelV43.includes('does not provision an endpoint or secret')) throw new Error('Webhook trigger must disclose separate endpoint provisioning')
if (!canvasGraphV43.includes('validateWebhookNodePath')) throw new Error('Canvas must validate webhook paths against ingress path rules')
console.log('Trigger editor contract invariants passed')

// Node-definition/runtime contract: fail publication for unknown node types instead of deferring to runtime failure.
const dagValidatorV45 = read('src/services/dag-validator.ts')
const nodeConfigV45 = read('src/lib/node-config.ts')
if (!dagValidatorV45.includes('getNodeTypeConfig(node.type)')) throw new Error('Workflow DAG validation does not enforce the registered node type catalog')
if (!dagValidatorV45.includes('Unsupported node type')) throw new Error('Unknown node types must fail validation before activation')
if (!nodeConfigV45.includes("type: 'sub_workflow'")) throw new Error('Registered sub-workflow node configuration is missing')
console.log('Node type publication contract invariants passed')

// Runtime support contract: every catalogued node must declare how it is executed.
const nodeRuntimeContractV46 = read('src/lib/node-config.ts')
const dagValidatorV46 = read('src/services/dag-validator.ts')
if (!nodeRuntimeContractV46.includes('export function getNodeRuntimeSupport')) throw new Error('Node catalog does not expose its runtime-support contract')
if (!dagValidatorV46.includes('getNodeRuntimeSupport(node.type)')) throw new Error('Workflow validator does not enforce runtime support')
if (!dagValidatorV46.includes('is registered for legacy compatibility but is not executable')) throw new Error('Non-executable registered nodes are not rejected before activation')
const catalogSectionV46 = nodeRuntimeContractV46.split('/**\n * Runtime support')[0]
const supportSectionV46 = nodeRuntimeContractV46.split('const NODE_RUNTIME_SUPPORT:')[1]?.split('export function getNodeRuntimeSupport')[0] || ''
// Anchored to the start of a catalog entry so a form field's `type: 'text'` inside defaultData is not mistaken for a node type.
const catalogTypesV46 = new Set([...catalogSectionV46.matchAll(/\{\s*type: '([^']+)'/g)].map(match => match[1]))
const supportTypesV46 = new Set([...supportSectionV46.matchAll(/^\s{2}([a-zA-Z0-9_]+): '(?:executor|adapter|orchestrated|unsupported)'/gm)].map(match => match[1]))
for (const type of catalogTypesV46) if (!supportTypesV46.has(type)) throw new Error(`Node '${type}' has no runtime-support contract entry`)
for (const type of supportTypesV46) if (!catalogTypesV46.has(type)) throw new Error(`Runtime-support contract references missing node '${type}'`)
console.log(`Node runtime-support contract passed (${catalogTypesV46.size} catalog types)`)

// Security-critical validation must not be downgraded for incomplete AI drafts.
const dagValidatorV47 = read('src/services/dag-validator.ts')
const dagTestsV47 = read('src/__tests__/29-manual-trigger-dag.test.ts')
if (!dagValidatorV47.includes('if (sensitiveHeaders.length) errors.push')) throw new Error('Plaintext HTTP credentials can be downgraded to draft warnings')
if (!dagTestsV47.includes('never downgrades plaintext HTTP credentials to draft warnings')) throw new Error('Missing regression test for draft-mode credential validation')
console.log('Security-critical draft validation invariants passed')

// Shared node-definition contract: the property editor consumes canonical metadata.
const nodeConfigV49 = read('src/lib/node-config.ts')
const nodeTypesV49 = read('src/lib/types.ts')
const propertyPanelV49 = read('src/components/canvas/property-panel.tsx')
const nodeContractTestV49 = read('src/__tests__/57-dag-node-type-contract.test.ts')
if (!nodeTypesV49.includes("editor: 'trigger' | 'action'")) throw new Error('Node definitions do not type the property-editor contract')
if (!propertyPanelV49.includes('fieldsByEditor[config.editor]')) throw new Error('Property panel still chooses fields from a separate node-type map')
if (propertyPanelV49.includes('fieldsByType[selectedNode.type]')) throw new Error('Legacy per-node property editor mapping remains')
const catalogV49 = nodeConfigV49.split('/**\n * Runtime support')[0]
const nodesV49 = [...catalogV49.matchAll(/type: '([^']+)'[^\n]*editor: '([^']+)'/g)]
// The catalog grows with the platform; anchor the count to the runtime-support
// contract section instead of a literal that silently goes stale when a node
// type is added.
const supportSectionV49 = nodeConfigV49.split('const NODE_RUNTIME_SUPPORT:')[1]?.split('export function getNodeRuntimeSupport')[0] || ''
const supportTypesV49 = [...supportSectionV49.matchAll(/^\s{2}([a-zA-Z0-9_]+): '(?:executor|adapter|orchestrated|unsupported)'/gm)].map(match => match[1])
const catalogTypesV49 = new Set(nodesV49.map(match => match[1]))
if (nodesV49.length !== supportTypesV49.length) throw new Error(`Editor metadata covers ${nodesV49.length} of ${supportTypesV49.length} runtime-contract nodes`)
for (const type of supportTypesV49) if (!catalogTypesV49.has(type)) throw new Error(`Node '${type}' has runtime support but no editor metadata`)
for (const match of nodesV49) if (!match[2]) throw new Error(`Node '${match[1]}' is missing its editor`)
if (!nodeContractTestV49.includes('requires every catalogued node to declare a property editor')) throw new Error('Missing canonical property editor contract regression test')
console.log(`Shared node-definition/editor contract passed (${nodesV49.length} nodes)`)


// Nested field mapping is executed by a shared safe mapper, not shallow key lookup.
const fieldMapperV50 = read('src/lib/field-mapper.ts')
const mapperExecutorV50 = read('src/services/node-executors/logic.ts')
const mapperUiV50 = read('src/components/canvas/property-panel.tsx')
const mapperTestsV50 = read('src/__tests__/58-field-mapper.test.ts')
if (!mapperExecutorV50.includes('applyFieldMapping(input, mapping)')) throw new Error('Mapper executor does not use the shared nested field-mapping implementation')
if (!fieldMapperV50.includes('FORBIDDEN_PATH_SEGMENTS')) throw new Error('Field mapping does not block prototype-polluting paths')
if (!fieldMapperV50.includes('function writeMappedValue')) throw new Error('Field mapping does not support nested destination paths')
if (!mapperUiV50.includes('Sample input (preview only)')) throw new Error('Mapper editor is missing its explicit sample-input preview')
if (!mapperUiV50.includes('Add field')) throw new Error('Mapper editor is missing its structured field-row editor')
if (!mapperTestsV50.includes('reads nested object and array paths')) throw new Error('Missing nested source-path regression coverage')
if (!mapperTestsV50.includes('prototype-polluting source and destination paths')) throw new Error('Missing mapper prototype-pollution regression coverage')
console.log('Nested field mapper and visual editor invariants passed')


// Real execution output discovery for the visual field mapper (v51).
const mapperDiscoveryV51 = read('src/lib/mapper-field-discovery.ts')
const mapperUiV51 = read('src/components/canvas/property-panel.tsx')
const mapperDiscoveryTestsV51 = read('src/__tests__/59-mapper-field-discovery.test.ts')
if (!mapperUiV51.includes('fetchExecutions(selectedWorkflowId)')) throw new Error('Mapper does not load completed executions for the selected workflow')
if (!mapperUiV51.includes('fetchNodeExecutions(executionId)')) throw new Error('Mapper does not load recorded node outputs for the selected execution')
if (!mapperUiV51.includes('discoverMapperFields(nodeId, workflowDefinition.edges, sourceExecutionNodes)')) throw new Error('Mapper field picker does not filter real outputs to upstream nodes')
if (!mapperDiscoveryV51.includes("item.status !== 'success'")) throw new Error('Mapper field picker may expose failed node outputs')
if (!mapperDiscoveryV51.includes('BLOCKED_KEYS')) throw new Error('Mapper field discovery does not filter unsafe object keys')
if (!mapperDiscoveryTestsV51.includes('disconnected nodes') || !mapperDiscoveryTestsV51.includes('prototype-pollution keys')) throw new Error('Mapper field discovery regression coverage is incomplete')
console.log('Real execution-backed mapper field discovery invariants passed')

if (!mapperUiV51.includes('Clear the custom input expression to use upstream execution paths')) throw new Error('Mapper field picker does not guard against source-expression/path mismatch')


// Execution debugger filtering (v52) operates on the selected execution's loaded node records.
const executionDebuggerV52 = read('src/components/executions/execution-detail-page.tsx')
if (!executionDebuggerV52.includes("const [nodeSearch, setNodeSearch] = useState('')")) throw new Error('Execution debugger is missing node search state')
if (!executionDebuggerV52.includes("const [nodeStatusFilter, setNodeStatusFilter]")) throw new Error('Execution debugger is missing node status filtering')
if (!executionDebuggerV52.includes('filteredNodeExecs')) throw new Error('Execution debugger does not render the filtered node timeline')
if (!executionDebuggerV52.includes('Clear filters')) throw new Error('Execution debugger is missing its filter reset action')
console.log('Execution debugger search and status-filter invariants passed')

// Workflow test runner (v53) persists real execution-linked fixtures and evaluates recorded node outputs.
const workflowTestRouteV53 = read('src/app/api/v1/workflows/[id]/tests/route.ts')
const workflowTestUiV53 = read('src/components/canvas/workflow-test-runner.tsx')
const workflowTestMigrationV53 = read('supabase/migrations/0051_workflow_test_runs.sql')
const canvasTestTabsV53 = read('src/components/canvas/canvas-editor.tsx')
if (!workflowTestRouteV53.includes("triggeredBy: 'test'")) throw new Error('Workflow tests must create real execution records marked as tests')
if (!workflowTestRouteV53.includes('startExecution(')) throw new Error('Workflow test runner must invoke the real execution engine')
if (!workflowTestRouteV53.includes("from('node_executions')")) throw new Error('Workflow test assertions must inspect persisted node execution outputs')
if (!workflowTestRouteV53.includes("eq('status', 'pending')")) throw new Error('Test result finalization must be conditional to avoid overwriting completed results')
if (!workflowTestRouteV53.includes('verifyOrgAccess')) throw new Error('Workflow test endpoints must enforce organization ownership')
if (!workflowTestRouteV53.includes('greater_than') || !workflowTestRouteV53.includes('contains')) throw new Error('Workflow test assertion operators are incomplete')
if (!workflowTestMigrationV53.includes('enable row level security') || !workflowTestMigrationV53.includes('revoke all')) throw new Error('Workflow test history table must be protected by RLS and revoked client grants')
if (!workflowTestUiV53.includes('/tests`')) throw new Error('Workflow test UI does not call its persisted test-run API')
if (!workflowTestUiV53.includes('Test history') || !workflowTestUiV53.includes('Run workflow test')) throw new Error('Workflow test UI is missing execution and history controls')
if (!canvasTestTabsV53.includes('<WorkflowTestRunner />')) throw new Error('Workflow test runner is not mounted in the canvas bottom panel')
console.log('Workflow test runner execution, assertion, access-control and history invariants passed')

// Recorded execution replay (v54) is an inspection player over persisted node checkpoints,
// never an automatic side-effect replay.
const executionReplayV54 = read('src/components/executions/execution-detail-page.tsx')
for (const marker of ['Recorded execution replay', 'Choose recorded execution step', 'Recorded input', 'Recorded output', 'Play steps', 'Keyboard: ← / → step · Space play/pause', 'Run snapshot again']) {
  if (!executionReplayV54.includes(marker)) throw new Error(`Execution replay is missing ${marker}`)
}
// A button labelled only "Replay" would present a new execution as a recorded replay. Labels that say what they do ("Approve Fix & Replay") are fine.
if (/>\s*Replay<\/Button>/.test(executionReplayV54)) throw new Error('Execution replay must not label a new workflow execution as a recorded replay')
console.log('Recorded execution replay and step-inspection invariants passed')

// Canvas editing (v55): history is bounded, multi-select is enabled, clipboard operations
// remap node/edge identities, and auto-layout preserves graph topology.
const canvasEditingV55 = read('src/components/canvas/canvas-editor.tsx')
const canvasEditingHelpersV55 = read('src/lib/canvas-editing.ts')
const canvasEditingTestsV55 = read('src/__tests__/60-canvas-editing.test.ts')
for (const marker of ['Undo2', 'Redo2', 'copySelection', 'pasteSelection', 'autoLayoutWorkflow', 'selectionOnDrag', 'multiSelectionKeyCode']) {
  if (!canvasEditingV55.includes(marker)) throw new Error(`Canvas editor is missing ${marker}`)
}
for (const marker of ['MAX_CANVAS_HISTORY', 'cloneCanvasSelection', 'autoLayoutWorkflow', 'crypto.randomUUID']) {
  if (!canvasEditingHelpersV55.includes(marker)) throw new Error(`Canvas editing helper is missing ${marker}`)
}
if (!canvasEditingTestsV55.includes('auto layout') || !canvasEditingTestsV55.includes('remaps all IDs')) throw new Error('Canvas editing regression coverage is incomplete')
console.log('Canvas undo/redo, multi-select, copy/paste and auto-layout invariants passed')

// Provider invoice facts (v56): exact duplicate imports are safe, conflicting
// reuse of a provider invoice line identity is rejected, and source rows cannot
// be edited in place.
const invoiceIntegrityV56 = read('supabase/migrations/0052_ai_invoice_import_integrity.sql')
const invoiceIntegrityTestsV56 = read('src/__tests__/46-ai-invoice-reconciliation.test.ts')
for (const marker of [
  'invoice line identity conflict',
  'v_existing.amount_microusd is distinct from v_amount',
  'v_existing.period_start is distinct from v_period_start',
  'on conflict (org_id, provider, invoice_id, line_item_id) do nothing',
  'before update on public.ai_provider_invoice_lines',
  'grant execute on function public.import_ai_provider_invoice_lines(text, uuid, jsonb) to service_role',
]) {
  if (!invoiceIntegrityV56.includes(marker)) throw new Error(`Provider invoice integrity migration is missing ${marker}`)
}
if (!invoiceIntegrityTestsV56.includes('makes imported invoice facts append-only and rejects conflicting idempotency keys')) throw new Error('Missing provider invoice conflict/immutability regression test')
console.log('Provider invoice idempotency-conflict and immutable-source invariants passed')

// Sandboxed JavaScript node (v58): real JS runs only inside the QuickJS WASM VM
// with a wall-clock interrupt, memory/stack caps and JSON-only boundaries — and
// the safe evaluator stays in place for the restricted `code` node.
const jsSandboxV58 = read('src/services/js-sandbox.ts')
const jsSandboxLogicV58 = read('src/services/node-executors/logic.ts')
const jsSandboxRegistryV58 = read('src/services/node-executor-registry.ts')
const jsSandboxTestsV58 = read('src/__tests__/162-js-sandbox.test.ts')
for (const marker of [
  'setInterruptHandler',
  'setMemoryLimit',
  'setMaxStackSize',
  '@jitl/quickjs-singlefile-cjs-release-sync',
  'JSON.parse(',
  'JSON.stringify(__ret)',
]) {
  if (!jsSandboxV58.includes(marker)) throw new Error(`JavaScript sandbox is missing ${marker}`)
}
if (!jsSandboxV58.includes('kind: \'timeout\'') || !jsSandboxV58.includes('kind: \'memory\'') || !jsSandboxV58.includes('kind: \'policy\'')) throw new Error('JavaScript sandbox does not classify timeout/memory/policy failures')
if (!jsSandboxLogicV58.includes('runJsSandbox({ code: codeStr, input: context })')) throw new Error('JavaScript executor does not route through the sandbox service')
if (!jsSandboxLogicV58.includes("code: `JS_${result.kind.toUpperCase()}`")) throw new Error('JavaScript executor does not map sandbox failure kinds to error codes')
if (!jsSandboxRegistryV58.includes('javascriptExecutor')) throw new Error('JavaScript executor is not registered in the composition root')
if (!jsSandboxTestsV58.includes('has no host globals: fetch, require, process, timers do not exist')) throw new Error('Missing host-isolation regression test for the JavaScript sandbox')
if (!jsSandboxTestsV58.includes('interrupts catastrophic regex backtracking')) throw new Error('Missing regex-DoS deadline regression test for the JavaScript sandbox')
if (!read('package.json').includes('@jitl/quickjs-singlefile-cjs-release-sync')) throw new Error('QuickJS single-file sandbox variant missing from dependencies')
// Standalone output must ship the CJS entries the sandbox requires at runtime
// (the tracer only follows the ESM export condition), and Turbopack must not
// re-parse the embedded-base64 CJS glue as a chunk.
const sandboxPkgV58 = read('package.json')
const sandboxNextConfigV58 = read('next.config.ts')
if (!sandboxPkgV58.includes('build:sandbox-standalone')) throw new Error('Missing standalone copy step for QuickJS CJS runtime entries')
if (!sandboxNextConfigV58.includes('serverExternalPackages')) throw new Error('QuickJS packages are not marked server-external; Turbopack would choke on the embedded-base64 CJS glue')
if (!sandboxNextConfigV58.includes('quickjs-emscripten-core') || !sandboxNextConfigV58.includes('@jitl/quickjs-singlefile-cjs-release-sync')) throw new Error('serverExternalPackages does not cover both QuickJS packages')
console.log('Sandboxed JavaScript node invariants passed')

// Git Sync (v59): environment promotion through GitHub — connection stored
// org-scoped with an encrypted-credential reference, atomic multi-file commits
// through the Git Data API, strictly validated imports and append-only runs.
const gitSyncServiceV59 = read('src/services/git-sync.ts')
const gitSyncMigrationV59 = read('supabase/migrations/0104_git_sync.sql')
const gitSyncTestsV59 = read('src/__tests__/163-git-sync.test.ts')
for (const marker of [
  'GITHUB_NAME = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,99}$/',
  'safeFetch',
  'decryptCredentialAsync',
  'base_tree: baseTree',
  'force: false',
  "sha: null",
  'GIT_SYNC_MAX_FILES_PER_IMPORT',
  'WorkflowDefinitionSchema.safeParse',
  'validateWorkflowDAG',
  'create_workflow_with_version',
]) {
  if (!gitSyncServiceV59.includes(marker)) throw new Error(`Git Sync service is missing ${marker}`)
}
for (const marker of [
  'create table if not exists git_sync_connections',
  'create table if not exists git_sync_runs',
  'unique (org_id)',
  'direction in (\'export\', \'import\')',
  'git sync runs are append-only',
  'before truncate on public.git_sync_runs',
]) {
  if (!gitSyncMigrationV59.includes(marker)) throw new Error(`Git Sync migration is missing ${marker}`)
}
if (!gitSyncTestsV59.includes('never applies workflows that failed strict validation')) throw new Error('Missing Git Sync strict-validation regression test')
if (!gitSyncTestsV59.includes('refuses credentials that belong to another organization')) throw new Error('Missing Git Sync credential org-scoping regression test')
if (!read('src/app/api/v1/git-sync/export/route.ts').includes("requireOrgRole(ctx, ['owner', 'admin'])")) throw new Error('Git Sync export route lacks the owner/admin gate')
if (!read('src/app/api/v1/git-sync/import/route.ts').includes('dryRun')) throw new Error('Git Sync import route lost its dry-run contract')
console.log('Git Sync environment-promotion invariants passed')


// Phase 3 semantic memory: bounded embedding retrieval must remain wired to the
// existing memory store, budget ledger, and session-derived authorization.
const semanticMemoryServiceV58 = read('src/services/agent-memory.ts')
const semanticMemoryStoreV58 = read('src/services/agent-memory-supabase-store.ts')
const semanticMemoryMigrationV58 = read('supabase/migrations/0134_agent_memory_semantic_embeddings.sql')
const semanticMemoryRouteV58 = read('src/app/api/v1/ai/agent/run/route.ts')
for (const marker of ['semanticScores', 'reserveAiRunBudget', 'finalizeAiRunBudget', 'cosineSimilarity', 'maxSemanticCandidates', 'maxSemanticInputBytes', 'gateEmbeddingModel', 'canRead(actor, record)']) {
  if (!semanticMemoryServiceV58.includes(marker)) throw new Error(`Semantic memory service is missing ${marker}`)
}
for (const marker of ['getEmbeddings', 'setEmbedding', "eq('org_id', orgId)", "eq('status', 'active')", "eq('embedding_model', model)", 'row.embedding = null; row.embedding_model = null']) {
  if (!semanticMemoryStoreV58.includes(marker)) throw new Error(`Semantic memory store is missing ${marker}`)
}
if (!semanticMemoryMigrationV58.includes('extensions.vector(1536)') || !semanticMemoryMigrationV58.includes('agent_memories_embedding_pair_valid')) throw new Error('Semantic memory vector migration is incomplete')
if (!semanticMemoryRouteV58.includes('prepareRunMemory({ ctx, query: userMessage, context, config, runId })')) throw new Error('Agent route is not passing governed provider config into semantic memory retrieval')
console.log('Phase 3 semantic-memory retrieval invariants passed')


// Phase 3 provider ambiguity: a no-response timeout must remain a held,
// explicitly operator-visible reservation, not be silently released.
const unknownOutcomeMigrationV58 = read('supabase/migrations/0135_ai_provider_unknown_outcome_tracking.sql')
const unknownOutcomeBudgetV58 = read('src/services/ai-budget.ts')
const unknownOutcomeRouteV58 = read('src/app/api/v1/ai/agent/run/route.ts')
const unknownOutcomeApiV58 = read('src/app/api/v1/ai/governance/invoices/route.ts')
const unknownOutcomeUiV58 = read('src/components/settings/ai-governance-page.tsx')
for (const marker of ['provider_outcome text', 'provider_outcome_unknown_at', 'ai_budget_provider_outcome_unknown_idx']) {
  if (!unknownOutcomeMigrationV58.includes(marker)) throw new Error(`Unknown provider outcome migration is missing ${marker}`)
}
if (!unknownOutcomeBudgetV58.includes('markAiRunProviderOutcomeUnknown')) throw new Error('Unknown provider outcome marker service is missing')
if (!unknownOutcomeRouteV58.includes('markAiRunProviderOutcomeUnknown(ctx.orgId, budgetRunIdFor(attemptIndex))')) throw new Error('Agent route does not mark unknown provider reservations')
if (!unknownOutcomeApiV58.includes("eq('provider_outcome', 'unknown')") || !unknownOutcomeApiV58.includes('unknownOutcomes')) throw new Error('Unknown provider outcomes are not exposed to governance admins')
if (!unknownOutcomeUiV58.includes('Unresolved provider outcomes') || !unknownOutcomeUiV58.includes('Check the provider usage dashboard')) throw new Error('Unknown provider outcome admin UI is missing')
console.log('Phase 3 unknown-provider-outcome reconciliation visibility invariants passed')
 
// Phase 3 provider outcome reviews: immutable evidence closes the operator
// queue item, while the original unknown reservation remains held and unpriced.
const outcomeReviewMigrationV59 = read('supabase/migrations/0136_ai_provider_outcome_reviews.sql')
const outcomeReviewRouteV59 = read('src/app/api/v1/ai/governance/invoices/outcomes/route.ts')
const outcomeReviewListV59 = read('src/app/api/v1/ai/governance/invoices/route.ts')
const outcomeReviewUiV59 = read('src/components/settings/ai-governance-page.tsx')
const outcomeReviewTestsV59 = read('src/__tests__/185-ai-provider-outcome-review.test.ts')
for (const marker of ['FOR UPDATE', "v_role NOT IN ('owner','admin')", 'UNIQUE (org_id, run_id)', 'provider outcome review records are immutable', 'ON CONFLICT (org_id, run_id) DO NOTHING', 'REVOKE ALL ON public.ai_provider_outcome_reviews']) {
  if (!outcomeReviewMigrationV59.includes(marker)) throw new Error(`Provider outcome review migration is missing ${marker}`)
}
if (outcomeReviewMigrationV59.includes('UPDATE public.ai_budget_reservations') || outcomeReviewMigrationV59.includes('finalize_ai_run_cost')) throw new Error('Evidence review must not settle or release an unknown provider reservation')
for (const marker of ['readTextBodyLimited(req, 8_192)', 'p_actor_user_id: ctx.userId', 'evidenceReference.length > 200', 'note.length < 10']) {
  if (!outcomeReviewRouteV59.includes(marker)) throw new Error(`Provider outcome review API is missing ${marker}`)
}
if (!outcomeReviewListV59.includes("from('ai_provider_outcome_reviews')") || !outcomeReviewListV59.includes('reviewedOutcomes')) throw new Error('Provider outcome review history is not exposed to governance')
for (const marker of ['Record evidence review', 'Reviewed provider outcomes', 'reservation remains held']) {
  if (!outcomeReviewUiV59.includes(marker)) throw new Error(`Provider outcome review UI is missing ${marker}`)
}
if (!outcomeReviewTestsV59.includes('non-member refusal') && !outcomeReviewTestsV59.includes('non-member must not review provider outcomes')) throw new Error('Provider outcome review regression tests are missing authorization coverage')
console.log('Phase 3 evidence-backed provider outcome review invariants passed')



// Phase 3 durable parent/child orchestration: submission, encrypted snapshots,
// fenced workers, parent joins, deadlines, uncertainty and workspace controls.
const durableAgentJoinMigrationV60 = read('supabase/migrations/0126_agent_orchestration_parent_join.sql')
const durableAgentSnapshotV60 = read('src/services/agent-orchestration-snapshot.ts')
const durableAgentStoreV60 = read('src/services/agent-orchestration-store.ts')
const durableAgentAuthorizationV60 = read('src/services/agent-orchestration-authorization.ts')
const durableAgentDelegationV60 = read('src/services/agent-orchestration-delegation.ts')
const durableAgentExecutorV60 = read('src/services/agent-orchestration-executor.ts')
const durableAgentReconcilerV60 = read('src/services/agent-orchestration-reconciler.ts')
const durableAgentRouteV60 = read('src/app/api/v1/ai/agent/orchestration/route.ts')
const durableAgentWorkerV60 = read('src/worker.ts')
const durableAgentUiV60 = read('src/components/agents/agent-playground-page.tsx')
// AUDIT fix context: the snapshot version moved to the named constant
// AGENT_EXECUTION_SNAPSHOT_VERSION; the invariant is the constant + typed version field.
for (const marker of ['AGENT_EXECUTION_SNAPSHOT_VERSION', 'encryptJson', 'decryptJson', 'rootRunId', 'assertNoSecretFields']) {
  if (!durableAgentSnapshotV60.includes(marker)) throw new Error(`Durable agent snapshot contract is missing ${marker}`)
}
for (const marker of ['claim_agent_orchestration_node', 'lease_generation', 'lease_token', 'checkpoint_agent_orchestration_node', 'openAgentOrchestrationLeaseSnapshot', 'expire_agent_orchestration_deadlines', 'wake_waiting_agent_orchestration_parents']) {
  if (!durableAgentStoreV60.includes(marker)) throw new Error(`Durable agent lease/store contract is missing ${marker}`)
}
for (const marker of ['revalidateAgentResumeAuthorization', 'providerCredentialId', 'gateAiModel', 'AGENT_RESUME_PROVIDER_CREDENTIAL_REQUIRED']) {
  if (!durableAgentAuthorizationV60.includes(marker)) throw new Error(`Durable agent resume authorization is missing ${marker}`)
}
if (!durableAgentExecutorV60.includes('loadStoredProviderCredential')) throw new Error('Durable agent worker must retrieve the current stored provider credential by reference')
for (const marker of ['enqueueAgentOrchestrationChildNode', 'readAgentOrchestrationChildNode', 'rootRunId', 'deadlineAt', 'allowedToolNames']) {
  if (!durableAgentDelegationV60.includes(marker)) throw new Error(`Durable parent/child delegation is missing ${marker}`)
}
for (const marker of ['createAgentRun', 'createAgentOrchestrationCheckpointHandler', 'withRootToolCallBudget', 'heartbeatAgentOrchestrationLease', 'AGENT_DEADLINE', 'transitionAgentOrchestrationNode']) {
  if (!durableAgentExecutorV60.includes(marker)) throw new Error(`Durable AI-agent execution worker is missing ${marker}`)
}
for (const marker of ['reconcileAgentOrchestrationLeases', 'listAgentOrchestrationUnfinalizedTerminalNodes', 'markAgentOrchestrationAuditFinalized', 'markAiRunProviderOutcomeUnknown']) {
  if (!durableAgentReconcilerV60.includes(marker)) throw new Error(`Durable agent recovery/accounting reconciler is missing ${marker}`)
}
if (!durableAgentRouteV60.includes('enqueueAgentOrchestrationNode') || !durableAgentRouteV60.includes('reserveAiRunBudget') || !durableAgentRouteV60.includes('providerCredentialId')) throw new Error('Durable agent submission must reserve budget and enqueue encrypted credential references')
if (!durableAgentWorkerV60.includes('startAgentOrchestrationExecutor') || !durableAgentWorkerV60.includes('stopAgentOrchestrationExecutor')) throw new Error('The worker lifecycle must start and drain the AI-agent executor')
for (const marker of ['Durable execution', 'Cancel tree', 'waiting_for_children', 'canCancel', 'provider_outcome_unknown']) {
  if (!durableAgentUiV60.includes(marker)) throw new Error(`Agent Playground durable recovery UI is missing ${marker}`)
}
for (const marker of ['provider_outcome_unknown', 'waiting_for_children', 'deadline_at', 'expire_agent_orchestration_deadlines', 'wake_waiting_agent_orchestration_parents', 'FOR UPDATE']) {
  if (!durableAgentJoinMigrationV60.includes(marker)) throw new Error(`Durable parent/child database contract is missing ${marker}`)
}
for (const relative of [
  'src/__tests__/191-agent-orchestration-snapshot.test.ts',
  'src/__tests__/192-agent-orchestration-persistence-contract.test.ts',
  'src/__tests__/193-agent-orchestration-worker-ui.test.ts',
  'src/__tests__/194-agent-orchestration-resume-authorization.test.ts',
  'src/__tests__/195-agent-orchestration-react-checkpoints.test.ts',
  'supabase/tests/0126_agent_orchestration_parent_join.sql',
]) {
  if (!fs.existsSync(path.join(root, relative))) throw new Error(`Durable agent orchestration regression coverage is missing ${relative}`)
}
if (!read('scripts/test-disposable-db.mjs').includes('supabase/tests/0126_agent_orchestration_parent_join.sql')) throw new Error('Durable orchestration SQL contract is not registered in the disposable database suite')
console.log('Phase 3 durable parent/child orchestration source and regression guards passed')


// Webhook delivery ledger identity (v63): authenticated identity is fingerprinted,
// provider transport IDs are diagnostic-only, and history is project-scoped.
const deliveryIdentityMigrationV63 = read('supabase/migrations/0138_webhook_delivery_identity_ledger.sql')
const deliveryIdentityHandlerV63 = read('src/services/webhook-handler.ts')
const deliveryIdentityRouteV63 = read('src/app/api/v1/webhooks/[id]/deliveries/route.ts')
const deliveryIdentityUiV63 = read('src/components/webhooks/webhooks-page.tsx')
const deliveryIdentityTestsV63 = read('src/__tests__/63-webhook-delivery-identity-ledger.test.ts')
for (const marker of ['delivery_identity_hash text', 'provider_delivery_id text', "provider_delivery_id_trust in ('untrusted')", 'enable row level security', 'revoke all on public.webhook_deliveries']) {
  if (!deliveryIdentityMigrationV63.includes(marker)) throw new Error(`Webhook delivery identity migration is missing ${marker}`)
}
for (const marker of ["crypto.createHash('sha256').update(idempotencyKey).digest('hex')", "headers.get('x-github-delivery')", "headers.get('x-shopify-webhook-id')", "provider_delivery_id_trust: 'untrusted'", 'providerDeliveryId.length <= 200']) {
  if (!deliveryIdentityHandlerV63.includes(marker)) throw new Error(`Webhook delivery identity handler is missing ${marker}`)
}
if (!deliveryIdentityHandlerV63.includes('const rawIdempotencyKey = payloadDeliveryKey') || deliveryIdentityHandlerV63.includes("const idempotencyKey = headers.get('x-github-delivery')") || deliveryIdentityHandlerV63.includes("const idempotencyKey = headers.get('x-shopify-webhook-id')")) throw new Error('Unsigned provider delivery headers must never determine replay identity')
if (!deliveryIdentityRouteV63.includes(".eq('project_id', String(webhook.project_id))") || !deliveryIdentityRouteV63.includes('delivery_identity_hash')) throw new Error('Webhook delivery history is not project-scoped or identity-aware')
for (const marker of ['Authenticated identity SHA-256', 'Provider delivery header (unverified)']) {
  if (!deliveryIdentityUiV63.includes(marker)) throw new Error(`Webhook delivery UI is missing ${marker}`)
}
if (!deliveryIdentityTestsV63.includes('marks transport IDs untrusted') || !deliveryIdentityTestsV63.includes('delivery history is project-scoped')) throw new Error('Webhook delivery identity regression coverage is incomplete')
console.log('Webhook authenticated delivery identity and ledger isolation invariants passed')


// Complete webhook retry lineage (v64): traverse nested replay_of descendants,
// retain project isolation, and bound work/output before presenting the chain.
const webhookRetryLineageRouteV64 = read('src/app/api/v1/webhooks/[id]/deliveries/route.ts')
const webhookRetryLineageUiV64 = read('src/components/webhooks/webhooks-page.tsx')
const webhookRetryLineageTestV64 = read('src/__tests__/64-webhook-retry-lineage.test.ts')
for (const marker of ['let frontier = executionIds', 'const visited = new Set(executionIds)', ".eq('project_id', String(webhook.project_id))", ".in('replay_of', parentBatch)", 'depth < 20', 'retryCount < 500', 'frontier.slice(offset, offset + 50)', 'retry_chain_truncated', 'appendDescendants(retry.id, depth + 1)']) {
  if (!webhookRetryLineageRouteV64.includes(marker)) throw new Error(`Webhook retry lineage traversal is missing ${marker}`)
}
for (const marker of ['Retry lineage (', 'delivery.retry_chain!.map', 'retry.depth', 'Retry history reached the display safety limit']) {
  if (!webhookRetryLineageUiV64.includes(marker)) throw new Error(`Webhook retry lineage UI is missing ${marker}`)
}
if (!webhookRetryLineageTestV64.includes('history walks nested retries') || !webhookRetryLineageTestV64.includes('retry creation remains idempotent')) throw new Error('Webhook retry lineage regression coverage is incomplete')
console.log('Webhook complete retry lineage and bounded project-scoped traversal invariants passed')


// Webhook delivery lifecycle (v65): bind source executions to endpoints, expose
// both directions of ledger drift, and repair only attached reservations with a
// durable same-project execution. Ambiguous queue states are review-only.
const webhookLifecycleMigrationV65 = read('supabase/migrations/0139_webhook_delivery_lifecycle_reconciliation.sql')
const webhookLifecycleEngineV65 = read('src/services/execution-engine.ts')
const webhookLifecycleHandlerV65 = read('src/services/webhook-handler.ts')
const webhookLifecycleRouteV65 = read('src/app/api/v1/webhooks/[id]/deliveries/route.ts')
const webhookLifecycleUiV65 = read('src/components/webhooks/webhooks-page.tsx')
const webhookLifecycleTestV65 = read('src/__tests__/65-webhook-delivery-lifecycle.test.ts')
for (const marker of ['source_webhook_id', 'references public.webhooks(id) on delete set null', 'idx_executions_source_webhook_created', 'reconcile_webhook_delivery_for_endpoint', 'e.project_id = p_project_id', 'wd.attached_at is not null', 'wd.execution_id is not null', 'for update of wd skip locked', 'to service_role']) {
  if (!webhookLifecycleMigrationV65.includes(marker)) throw new Error(`Webhook lifecycle migration is missing ${marker}`)
}
if (!webhookLifecycleEngineV65.includes('source_webhook_id: params.sourceWebhookId') || !webhookLifecycleHandlerV65.includes('sourceWebhookId: String(webhook.id)')) throw new Error('Webhook source endpoint identity is not persisted on original executions')
for (const marker of ['stale_reservation', 'missing_execution', 'attached_pending', 'stale_queued', 'ledger_execution_mismatch', 'unknown_execution_status', 'missing_delivery_record', 'source_execution_scan_limit', 'safe_to_reconcile', 'retryChainTruncated', 'requireOrgRole(ctx, [\'owner\', \'admin\'])', 'reconcile_webhook_delivery_for_endpoint']) {
  if (!webhookLifecycleRouteV65.includes(marker)) throw new Error(`Webhook lifecycle diagnostics are missing ${marker}`)
}
for (const marker of ['Delivery lifecycle', 'Reconcile safe reservations', 'manual review required', 'never automatically re-enqueued']) {
  if (!webhookLifecycleUiV65.includes(marker)) throw new Error(`Webhook lifecycle workspace is missing ${marker}`)
}
if (!webhookLifecycleTestV65.includes('missing_delivery_record') || !webhookLifecycleTestV65.includes('only attached reservations')) throw new Error('Webhook lifecycle regression coverage is incomplete')
console.log('Webhook delivery lifecycle diagnostics and safe-reconciliation invariants passed')
 
// Webhook reconciliation privilege minimization (v66): the service-role-only
// RPC runs as invoker because service_role already owns the required grants.
const webhookReconcileSecurityMigrationV66 = read('supabase/migrations/0150_webhook_reconciliation_invoker_security.sql')
const webhookReconcileSecuritySqlTestV66 = read('supabase/tests/0150_webhook_reconciliation_invoker_security.sql')
const webhookReconcileSecurityTestV66 = read('src/__tests__/66-webhook-reconciliation-invoker-security.test.ts')
for (const marker of ['SECURITY INVOKER', 'SET search_path = pg_catalog, public, pg_temp', 'FROM PUBLIC, anon, authenticated', 'TO service_role']) {
  if (!webhookReconcileSecurityMigrationV66.includes(marker)) throw new Error(`Webhook reconciliation security migration is missing ${marker}`)
}
for (const marker of ['IF v_is_definer', 'search_path=pg_catalog, public, pg_temp', "has_function_privilege('anon'", "has_function_privilege('authenticated'", "has_function_privilege('service_role'", "has_table_privilege('service_role'"]) {
  if (!webhookReconcileSecuritySqlTestV66.includes(marker)) throw new Error(`Webhook reconciliation SQL security test is missing ${marker}`)
}
if (!webhookReconcileSecurityTestV66.includes('webhook reconciliation invoker security')) throw new Error('Webhook reconciliation invoker security regression test is missing')
console.log('Webhook reconciliation invoker security invariants passed')

// RLS organization-membership helper hardening (v67): keep the definer
// semantics required by RLS, but prevent temp-object shadowing.
const orgMemberSecurityMigrationV67 = read('supabase/migrations/0151_is_org_member_search_path_hardening.sql')
const orgMemberSecuritySqlTestV67 = read('supabase/tests/0151_is_org_member_search_path_hardening.sql')
const orgMemberSecurityTestV67 = read('src/__tests__/67-is-org-member-search-path-hardening.test.ts')
for (const marker of ['SECURITY DEFINER', 'SET search_path = pg_catalog, public, pg_temp', 'FROM public.organization_members AS m', 'auth.uid()', 'TO authenticated, service_role']) {
  if (!orgMemberSecurityMigrationV67.includes(marker)) throw new Error(`Organization membership security migration is missing ${marker}`)
}
for (const marker of ['CREATE TEMP TABLE organization_members', 'SET LOCAL ROLE authenticated', 'private.is_org_member(current_setting', 'caller-controlled temporary membership table']) {
  if (!orgMemberSecuritySqlTestV67.includes(marker)) throw new Error(`Organization membership SQL regression test is missing ${marker}`)
}
if (!orgMemberSecurityTestV67.includes('organization membership RLS helper hardening')) throw new Error('Organization membership security regression test is missing')
const orgMemberPrivateMigrationV68 = read('supabase/migrations/20261209061624_move_org_membership_helper_private.sql')
for (const marker of ['CREATE SCHEMA IF NOT EXISTS private', 'CREATE OR REPLACE FUNCTION private.is_org_member', 'private.is_org_member(', 'DROP FUNCTION public.is_org_member(text)']) {
  if (!orgMemberPrivateMigrationV68.includes(marker)) throw new Error(`Private organization membership migration is missing ${marker}`)
if (orgMemberPrivateMigrationV68.includes("WHERE n.nspname = 'public'")) throw new Error('Private organization membership migration must rewrite policies in every schema')

}

console.log('Organization membership RLS helper search_path invariants passed')




// Twilio ingress compatibility (v68): verify the provider's actual form and
// JSON signing contracts, pass the exact request URL, and normalize status IDs.
const twilioIngressHandlerV68 = read('src/services/webhook-handler.ts')
const twilioIngressRouteV68 = read('src/app/api/webhooks/route.ts')
const twilioSignatureV68 = read('src/services/webhook-signatures.ts')
const twilioEventTypeV68 = read('src/services/webhook-event-type.ts')
const twilioTestRouteV68 = read('src/app/api/v1/webhooks/[id]/test-event/route.ts')
const twilioIngressTestV68 = read('src/__tests__/62-webhook-replay-protection.test.ts')
const twilioProviderTestV68 = read('src/__tests__/168-webhook-test-events.test.ts')
for (const marker of ['requestUrl?: string', 'new URLSearchParams(body)', 'verifyTwilioWebhookSignatureWithBody', 'Unsupported Twilio webhook content type', 'twilio:message:', 'twilio:call:', 'twilio:recording:']) {
  if (!twilioIngressHandlerV68.includes(marker)) throw new Error(`Twilio ingress handler is missing ${marker}`)
}
if (!twilioIngressRouteV68.includes('getExternalRequestUrl(req)') || !twilioIngressRouteV68.includes('incoming.search') || !twilioIngressRouteV68.includes("req.headers.get('x-forwarded-proto')")) throw new Error('Webhook ingress does not pass the externally visible URL, including query, to provider verification')
for (const marker of ['formParams.entries()', 'key + Array.from(grouped.get(key) || []).sort().join(key)', 'bodySHA256', 'createHash(\'sha256\')']) {
  if (!twilioSignatureV68.includes(marker)) throw new Error(`Twilio signature verification is missing ${marker}`)
}
for (const marker of ['MessageStatus', 'SmsStatus', 'CallStatus', 'RecordingStatus', 'EventType']) {
  if (!twilioEventTypeV68.includes(marker)) throw new Error(`Twilio event normalization is missing ${marker}`)
}
if (!twilioTestRouteV68.includes("application/x-www-form-urlencoded") || !twilioTestRouteV68.includes('requestUrl')) throw new Error('Twilio test events do not use the native form contract')
if (!twilioIngressTestV68.includes('accepts Twilio form callbacks') || !twilioIngressTestV68.includes('distinct Twilio message status callbacks')) throw new Error('Twilio ingress replay regression coverage is incomplete')
if (!twilioProviderTestV68.includes('Twilio form signatures match SDK handling of repeated parameter values') || !twilioProviderTestV68.includes('Twilio JSON signatures require a matching bodySHA256')) throw new Error('Twilio provider signature contract coverage is incomplete')
console.log('Twilio form/JSON ingress authentication and event idempotency invariants passed')


// Mailchimp Marketing ingress compatibility (v69): timestamped raw-body
// HMAC-SHA256, URL-encoded nested fields, callback URL GET validation, and
// authenticated event identity for retry deduplication.
const mailchimpHandlerV69 = read('src/services/webhook-handler.ts')
const mailchimpRouteV69 = read('src/app/api/webhooks/route.ts')
const mailchimpSignatureV69 = read('src/services/webhook-signatures.ts')
const mailchimpTestRouteV69 = read('src/app/api/v1/webhooks/[id]/test-event/route.ts')
const mailchimpReplayTestV69 = read('src/__tests__/62-webhook-replay-protection.test.ts')
const mailchimpProviderTestV69 = read('src/__tests__/168-webhook-test-events.test.ts')
for (const marker of ['parseUrlEncodedWebhookBody', "signatureType === 'mailchimp'", 'application/x-www-form-urlencoded', 'mailchimpDeliveryKey', 'verifiedSignature = isValid ? mcSig.toLowerCase() : null']) {
  if (!mailchimpHandlerV69.includes(marker)) throw new Error(`Mailchimp ingress handler is missing ${marker}`)
}
for (const marker of ['timestampText', 'v1=', 'timestamp * 1000', 'timestamp}.${rawBody}', 'timingSafeHexEqual(candidate, expected)']) {
  if (!mailchimpSignatureV69.includes(marker)) throw new Error(`Mailchimp signature verifier is missing ${marker}`)
}
for (const marker of ['export async function GET', "signatureType !== 'mailchimp'", "new NextResponse('OK'"]) {
  if (!mailchimpRouteV69.includes(marker)) throw new Error(`Mailchimp callback URL validation is missing ${marker}`)
}
if (!mailchimpTestRouteV69.includes("'data[id]'" ) || !mailchimpTestRouteV69.includes('t=${now},v1=')) throw new Error('Mailchimp test delivery does not use nested form fields and timestamped signature')
if (!mailchimpReplayTestV69.includes('accepts Mailchimp form callbacks') || !mailchimpReplayTestV69.includes('mailchimp:subscribe:')) throw new Error('Mailchimp replay/idempotency regression coverage is incomplete')
if (!mailchimpProviderTestV69.includes('Mailchimp signatures bind the timestamp') || !mailchimpProviderTestV69.includes('Mailchimp callback URL validation')) throw new Error('Mailchimp provider contract regression coverage is incomplete')
console.log('Mailchimp timestamped form ingress, callback validation, and idempotency invariants passed')


// Klaviyo system webhook compatibility (v70): bind HMAC to the raw body and
// timestamp, match the signed meta webhook ID to its header, filter batched
// topics individually, and reserve a stable identity for every event batch.
const klaviyoHandlerV70 = read('src/services/webhook-handler.ts')
const klaviyoSignatureV70 = read('src/services/webhook-signatures.ts')
const klaviyoTestRouteV70 = read('src/app/api/v1/webhooks/[id]/test-event/route.ts')
const klaviyoReplayTestV70 = read('src/__tests__/62-webhook-replay-protection.test.ts')
const klaviyoProviderTestV70 = read('src/__tests__/168-webhook-test-events.test.ts')
for (const marker of ['klaviyo-timestamp', 'klaviyo-webhook-id', 'Klaviyo webhook ID does not match signed payload metadata', 'const matching = batch.filter', 'klaviyoDeliveryKey', 'klaviyoEventIdentities']) {
  if (!klaviyoHandlerV70.includes(marker)) throw new Error(`Klaviyo ingress handler is missing ${marker}`)
}
for (const marker of ['timestampHeader', 'Date.parse(timestampHeader)', '.update(rawBody).update(timestampHeader)', 'timingSafeHexEqual(signatureHeader, expected)']) {
  if (!klaviyoSignatureV70.includes(marker)) throw new Error(`Klaviyo signature verifier is missing ${marker}`)
}
if (!klaviyoTestRouteV70.includes('klaviyo_webhook_id: unique') || !klaviyoTestRouteV70.includes('headers.set(\'klaviyo-timestamp\', timestamp)')) throw new Error('Klaviyo test delivery does not include the signed webhook metadata')
if (!klaviyoReplayTestV70.includes('validates Klaviyo batch metadata') || !klaviyoReplayTestV70.includes('rejects Klaviyo webhook ID header mismatches')) throw new Error('Klaviyo batch identity regression coverage is incomplete')
if (!klaviyoProviderTestV70.includes('Klaviyo signatures bind the exact timestamp header') || !klaviyoProviderTestV70.includes('event:klaviyo.email_delivered')) throw new Error('Klaviyo provider signature/topic regression coverage is incomplete')
console.log('Klaviyo timestamped batch ingress, topic filtering, and idempotency invariants passed')


// Intercom webhook compatibility (v71): the documented X-Hub-Signature is
// HMAC-SHA1/hex over raw JSON, and the signed payload's topic is the event key.
const intercomHandlerV71 = read('src/services/webhook-handler.ts')
const intercomSignatureV71 = read('src/services/webhook-signatures.ts')
const intercomEventTypeV71 = read('src/services/webhook-event-type.ts')
const intercomTestRouteV71 = read('src/app/api/v1/webhooks/[id]/test-event/route.ts')
const intercomReplayTestV71 = read('src/__tests__/62-webhook-replay-protection.test.ts')
const intercomProviderTestV71 = read('src/__tests__/168-webhook-test-events.test.ts')
for (const marker of ["headers.get('x-hub-signature')", 'Missing Intercom signature header (x-hub-signature)', 'verifiedSignature = isValid ? intercomSig.toLowerCase() : null']) {
  if (!intercomHandlerV71.includes(marker)) throw new Error(`Intercom ingress handler is missing ${marker}`)
}
for (const marker of ["startsWith('sha1=')", "createHmac('sha1', secret)"]) {
  if (!intercomSignatureV71.includes(marker)) throw new Error(`Intercom signature verifier is missing ${marker}`)
}
if (!intercomEventTypeV71.includes("provider === 'intercom'") || !intercomEventTypeV71.includes('payload as Record<string, unknown>).topic')) throw new Error('Intercom event normalization does not use the signed topic field')
if (!intercomTestRouteV71.includes("headers.set('x-hub-signature', `sha1=" ) || !intercomTestRouteV71.includes("topic: eventType")) throw new Error('Intercom test event does not use the native notification contract')
if (!intercomReplayTestV71.includes('accepts native Intercom notifications') || !intercomProviderTestV71.includes('Intercom verifies the SHA-1 X-Hub-Signature')) throw new Error('Intercom signature/idempotency regression coverage is incomplete')
console.log('Intercom SHA-1 signature, signed topic, and notification idempotency invariants passed')


// Twilio form-signature compatibility (v77): match SDK repeated-value semantics.
const twilioSignatureV77 = read('src/services/webhook-signatures.ts')
const twilioProviderTestV77 = read('src/__tests__/168-webhook-test-events.test.ts')
if (!twilioSignatureV77.includes('new Set<string>()') || !twilioSignatureV77.includes('.sort().join(key)')) throw new Error('Twilio repeated form values are not deduplicated and sorted per SDK')
if (!twilioProviderTestV77.includes('Twilio form signatures match SDK handling of repeated parameter values') || !twilioProviderTestV77.includes('commaJoinedSignature')) throw new Error('Twilio repeated-value signature regression coverage is incomplete')
console.log('Twilio repeated form parameter SDK compatibility invariants passed')

// Typeform signature/payload compatibility (v76): require sha256=<base64 HMAC>
 // and exercise the native event_type/event_id envelope.
const typeformSignatureV76 = read('src/services/webhook-signatures.ts')
const typeformHandlerV76 = read('src/services/webhook-handler.ts')
const typeformTestRouteV76 = read('src/app/api/v1/webhooks/[id]/test-event/route.ts')
const typeformReplayV76 = read('src/__tests__/62-webhook-replay-protection.test.ts')
const typeformProviderV76 = read('src/__tests__/168-webhook-test-events.test.ts')
if (!typeformSignatureV76.includes("startsWith('sha256=')") || !typeformSignatureV76.includes("'sha256=' + expected")) throw new Error('Typeform signature verifier is missing the sha256= Base64 wire format')
if (!typeformHandlerV76.includes("headers.get('typeform-signature')") || !typeformHandlerV76.includes('verifiedSignature = isValid ? typeformSig : null')) throw new Error('Typeform ingress signature/fallback identity is missing')
if (!typeformTestRouteV76.includes("headers.set('typeform-signature', 'sha256='")) throw new Error('Typeform test event does not prefix its signature')
if (!typeformTestRouteV76.includes("event_type: 'form_response'") || !typeformReplayV76.includes('deduplicates by signed event_id') || !typeformProviderV76.includes('Typeform signatures require the documented sha256-prefixed')) throw new Error('Typeform native payload/signature/idempotency regression coverage is incomplete')
console.log('Typeform sha256-prefixed signature, native payload, and event-id idempotency invariants passed')

// Calendly and Razorpay provider contract fixes (v74-v75).
const calendlyHandlerV74 = read('src/services/webhook-handler.ts')
const calendlyReplayV74 = read('src/__tests__/62-webhook-replay-protection.test.ts')
const calendlyProviderV74 = read('src/__tests__/168-webhook-test-events.test.ts')
const calendlyEventTypeV74 = read('src/services/webhook-event-type.ts')
const calendlyTestRouteV74 = read('src/app/api/v1/webhooks/[id]/test-event/route.ts')
if (!calendlyHandlerV74.includes("verifiedSignature = isValid ? calendlySig.toLowerCase() : null") || !calendlyHandlerV74.includes('calendlyPayload?.uri') || !calendlyHandlerV74.includes("'calendly:' + payloadRecord.event + ':' + calendlyUri")) throw new Error('Calendly signed invitee URI retry identity is incomplete')
if (!calendlyEventTypeV74.includes("provider === 'calendly'") || !calendlyEventTypeV74.includes(').event')) throw new Error('Calendly event resolver does not use the signed event field')
const calendlyPayloadStartV74 = calendlyTestRouteV74.indexOf(": provider === 'calendly'")
const calendlyPayloadEndV74 = calendlyTestRouteV74.indexOf(": provider === 'typeform'", calendlyPayloadStartV74)
const calendlyPayloadSourceV74 = calendlyTestRouteV74.slice(calendlyPayloadStartV74, calendlyPayloadEndV74)
if (calendlyPayloadStartV74 < 0 || !calendlyPayloadSourceV74.includes("event: eventType") || calendlyPayloadSourceV74.includes("type: eventType")) throw new Error('Calendly test event is not using the native event envelope')
if (!calendlyReplayV74.includes('deduplicates Calendly retries by signed invitee URI') || !calendlyProviderV74.includes('Calendly test deliveries use the native event envelope')) throw new Error('Calendly retry/event normalization regression coverage is incomplete')
console.log('Calendly signed invitee URI retry idempotency invariants passed')

const razorpayHandlerV75 = read('src/services/webhook-handler.ts')
const razorpayEventTypeV75 = read('src/services/webhook-event-type.ts')
const razorpayTestRouteV75 = read('src/app/api/v1/webhooks/[id]/test-event/route.ts')
const razorpayReplayV75 = read('src/__tests__/62-webhook-replay-protection.test.ts')
const razorpayProviderV75 = read('src/__tests__/168-webhook-test-events.test.ts')
if (!razorpayHandlerV75.includes("verifiedSignature = isValid ? razorpaySig.toLowerCase() : null")) throw new Error('Razorpay verified body signature is not retained for retry identity')
if (!razorpayEventTypeV75.includes("provider === 'razorpay'") || !razorpayEventTypeV75.includes(').event')) throw new Error('Razorpay event resolver does not use the native signed event field')
const razorpayPayloadStartV75 = razorpayTestRouteV75.indexOf(": provider === 'razorpay'")
const razorpayPayloadEndV75 = razorpayTestRouteV75.indexOf(": provider === 'bigcommerce'", razorpayPayloadStartV75)
const razorpayPayloadSourceV75 = razorpayTestRouteV75.slice(razorpayPayloadStartV75, razorpayPayloadEndV75)
if (razorpayPayloadStartV75 < 0 || !razorpayPayloadSourceV75.includes("event: eventType") || !razorpayPayloadSourceV75.includes("entity: 'event'") || razorpayPayloadSourceV75.includes("type: eventType")) throw new Error('Razorpay test event does not use the native event envelope')
if (!razorpayReplayV75.includes('does not trust the unsigned event-id header') || !razorpayProviderV75.includes('native event envelope and signed event field')) throw new Error('Razorpay native payload/replay regression coverage is incomplete')
console.log('Razorpay native event normalization and signed-body replay invariants passed')

// BigCommerce HTTPS webhook compatibility (v73): use Standard Webhooks
// message ID + timestamp + raw-body HMAC, with the signed message ID as the
// retry idempotency key. The legacy X-BC-Webhook-Signature hex scheme is invalid.
const bigCommerceHandlerV73 = read('src/services/webhook-handler.ts')
const bigCommerceSignatureV73 = read('src/services/webhook-signatures.ts')
const bigCommerceTestRouteV73 = read('src/app/api/v1/webhooks/[id]/test-event/route.ts')
const bigCommerceReplayTestV73 = read('src/__tests__/62-webhook-replay-protection.test.ts')
const bigCommerceProviderTestV73 = read('src/__tests__/168-webhook-test-events.test.ts')
for (const marker of ["headers.get('webhook-id')", "headers.get('webhook-timestamp')", "headers.get('webhook-signature')", 'providerDeliveryId = isValid ? bcId : null', "'bigcommerce:' + providerDeliveryId"]) {
  if (!bigCommerceHandlerV73.includes(marker)) throw new Error('BigCommerce ingress handler is missing ' + marker)
}
for (const marker of ['messageId', 'timestampHeader', "messageId + '.' + timestamp", "digest('base64')", 'STRIPE_SIGNATURE_TOLERANCE_MS', "versioned.slice(0, separator) !== 'v1'"]) {
  if (!bigCommerceSignatureV73.includes(marker)) throw new Error('BigCommerce Standard Webhooks verifier is missing ' + marker)
}
for (const marker of ["headers.set('webhook-id', messageId)", "headers.set('webhook-timestamp', timestamp)", "headers.set('webhook-signature', 'v1,'"]) {
  if (!bigCommerceTestRouteV73.includes(marker)) throw new Error('BigCommerce test event is missing ' + marker)
}
const bigCommercePayloadStartV73 = bigCommerceTestRouteV73.indexOf(": provider === 'bigcommerce'")
const bigCommercePayloadEndV73 = bigCommerceTestRouteV73.indexOf(": provider === 'mailchimp'", bigCommercePayloadStartV73)
const bigCommercePayloadSourceV73 = bigCommerceTestRouteV73.slice(bigCommercePayloadStartV73, bigCommercePayloadEndV73)
if (bigCommercePayloadStartV73 < 0 || !bigCommercePayloadSourceV73.includes('scope: eventType') || !bigCommercePayloadSourceV73.includes('producer:') || bigCommercePayloadSourceV73.includes('type: eventType') || bigCommercePayloadSourceV73.includes('event_type: eventType')) throw new Error('BigCommerce test event does not use the native callback payload')
if (bigCommerceTestRouteV73.includes("headers.set('x-bc-webhook-signature'")) throw new Error('Legacy BigCommerce body-only signature remains in test-event generator')
if (!bigCommerceReplayTestV73.includes('deduplicates by signed message ID') || !bigCommerceProviderTestV73.includes('BigCommerce uses Standard Webhooks ID') || !bigCommerceProviderTestV73.includes('BigCommerce test payload uses the native scope')) throw new Error('BigCommerce signature/idempotency/native-payload regression coverage is incomplete')
console.log('BigCommerce Standard Webhooks signature, timestamp, signed delivery ID, and idempotency invariants passed')

// Webflow Data API webhook compatibility (v72): verify timestamp:raw-body
// HMAC-SHA256 with a five-minute millisecond window and use signed triggerType
// plus the nested submission ID for event filtering and retry idempotency.
const webflowHandlerV72 = read('src/services/webhook-handler.ts')
const webflowSignatureV72 = read('src/services/webhook-signatures.ts')
const webflowEventTypeV72 = read('src/services/webhook-event-type.ts')
const webflowTestRouteV72 = read('src/app/api/v1/webhooks/[id]/test-event/route.ts')
const webflowReplayTestV72 = read('src/__tests__/62-webhook-replay-protection.test.ts')
const webflowProviderTestV72 = read('src/__tests__/168-webhook-test-events.test.ts')
for (const marker of ['x-webflow-timestamp', 'Missing Webflow signature or timestamp header', 'webflowPayload?.id', 'verifiedSignature = isValid ? webflowSig.toLowerCase() : null']) {
  if (!webflowHandlerV72.includes(marker)) throw new Error(`Webflow ingress handler is missing ${marker}`)
}
for (const marker of ['timestampHeader', '/^\\d{13}$/', 'timestampHeader}:${rawBody}', 'Math.abs(nowMs - timestamp)']) {
  if (!webflowSignatureV72.includes(marker)) throw new Error(`Webflow signature verifier is missing ${marker}`)
}
if (!webflowEventTypeV72.includes("provider === 'webflow'") || !webflowEventTypeV72.includes(').triggerType')) throw new Error('Webflow event normalization does not use signed triggerType')
if (!webflowTestRouteV72.includes("headers.set('x-webflow-timestamp', timestamp)") || !webflowTestRouteV72.includes('timestamp}:${body}')) throw new Error('Webflow test delivery does not use the timestamped signature contract')
if (!webflowReplayTestV72.includes('accepts native Webflow form submissions') || !webflowProviderTestV72.includes('Webflow signatures bind millisecond timestamps')) throw new Error('Webflow signature/idempotency regression coverage is incomplete')
console.log('Webflow timestamped signature, triggerType normalization, and submission idempotency invariants passed')

// Twilio callbacks without a resource SID still retain the verified signature
// as a stable fallback idempotency identity for both form and JSON transports.
const twilioReplayFallbackV78 = read('src/services/webhook-handler.ts')
const twilioReplayTestV78 = read('src/__tests__/62-webhook-replay-protection.test.ts')
if ((twilioReplayFallbackV78.match(/verifiedSignature = isValid \? twilioSig : null/g) || []).length !== 2) throw new Error('Twilio verified signatures are not retained for both callback transports')
if (!twilioReplayTestV78.includes('deduplicates signed Twilio JSON callbacks without a native resource SID') || !twilioReplayTestV78.includes("expect(reserveKeys).toEqual(['sig:' + signature, 'sig:' + signature])")) throw new Error('Twilio signature-fallback replay regression coverage is missing')
console.log('Twilio signed JSON fallback idempotency invariants passed')

// PayPal managed webhook verification (v79): persist the PayPal-issued webhook
// ID and project-scoped credential reference, then verify every transmission
// through PayPal's official API before trusting signed event_type/event ID data.
const paypalMigrationV79 = read('supabase/migrations/0152_paypal_managed_webhooks.sql')
const paypalEnvironmentMigrationV79 = read('supabase/migrations/0153_paypal_webhook_environment.sql')
const paypalHandlerV79 = read('src/services/webhook-handler.ts')
const paypalVerifierV79 = read('src/services/paypal-webhook-verification.ts')
const paypalCreateRouteV79 = read('src/app/api/v1/webhooks/route.ts')
const paypalDeleteRouteV79 = read('src/app/api/v1/webhooks/[id]/route.ts')
const paypalCredentialRouteV79 = read('src/app/api/v1/credentials/[id]/route.ts')
const paypalProjectionV79 = read('src/lib/api-handler.ts')
const paypalEventTypeV79 = read('src/services/webhook-event-type.ts')
const paypalWorkspaceV79 = read('src/components/webhooks/webhooks-page.tsx')
const paypalTestV79 = read('src/__tests__/169-paypal-webhook-verification.test.ts')
for (const marker of ['paypal_webhook_id', 'paypal_credential_id', 'idx_webhooks_paypal_webhook_id']) {
  if (!paypalMigrationV79.includes(marker)) throw new Error('PayPal managed webhook migration is missing ' + marker)
}
for (const marker of ["signatureType === 'paypal'", 'verifyPayPalWebhookDelivery', 'paypal_webhook_id', 'paypal_credential_id', 'Invalid or expired PayPal webhook signature']) {
  if (!paypalHandlerV79.includes(marker)) throw new Error('PayPal ingress verification is missing ' + marker)
}
for (const marker of ['/v1/notifications/verify-webhook-signature', 'verification_status', 'allowedHosts', 'paypal-transmission-id', 'SHA256withRSA', '5 * 60 * 1000']) {
  if (!paypalVerifierV79.includes(marker)) throw new Error('PayPal remote signature verifier is missing ' + marker)
}
for (const marker of ['paypalCredentialId', 'registerWebhook({', 'paypal_webhook_id: paypalWebhookId', 'paypal_credential_id: paypalCredentialIdToStore']) {
  if (!paypalCreateRouteV79.includes(marker)) throw new Error('PayPal managed endpoint creation is missing ' + marker)
}
if (!paypalDeleteRouteV79.includes('deletePayPalWebhook') || !paypalCredentialRouteV79.includes('linkedPayPalWebhooks')) throw new Error('PayPal remote deletion or credential-retention guard is missing')
if (!paypalProjectionV79.includes('paypal_webhook_id, paypal_credential_id')) throw new Error('PayPal endpoint metadata is missing from the safe API projection')
if (!paypalEventTypeV79.includes("provider === 'paypal'") || !paypalEventTypeV79.includes('event_type')) throw new Error('PayPal event normalization must use the signed event_type field')
if (!paypalWorkspaceV79.includes('PayPal app credential') || !paypalWorkspaceV79.includes("provider === 'paypal'")) throw new Error('PayPal creation controls are missing from the webhook workspace')
if (!paypalEnvironmentMigrationV79.includes('paypal_sandbox') || !paypalCreateRouteV79.includes('paypal_sandbox: paypalSandboxToStore') || !paypalHandlerV79.includes('sandbox: webhook.paypal_sandbox === true') || !paypalWorkspaceV79.includes('PayPal environment')) throw new Error('PayPal live/sandbox environment selection is incomplete')
if (!paypalTestV79.includes('rejects untrusted certificate URLs') || !paypalTestV79.includes('normalizes PayPal event types') || !paypalTestV79.includes('accepts only the PayPal API verification SUCCESS response') || !paypalHandlerV79.includes('`paypal:${payloadRecord.id.trim()}`')) throw new Error('PayPal verification and event-ID replay regression tests are missing')
const paypalSqlTestV79 = read('supabase/tests/0152_paypal_managed_webhooks.sql')
const paypalEnvironmentSqlTestV79 = read('supabase/tests/0153_paypal_webhook_environment.sql')
for (const marker of ['paypal_webhook_id', 'paypal_credential_id', 'idx_webhooks_paypal_webhook_id', 'confdeltype = \'n\'']) {
  if (!paypalSqlTestV79.includes(marker)) throw new Error('PayPal schema SQL test is missing ' + marker)
}
if (!paypalEnvironmentSqlTestV79.includes('paypal_sandbox') || !paypalEnvironmentSqlTestV79.includes('is_nullable = \'NO\'')) throw new Error('PayPal environment schema regression test is missing')
console.log('PayPal managed webhook registration, verification, deletion, environment, and workspace invariants passed')

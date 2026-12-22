import { spawn } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'

const root = process.cwd()

const sqlTests = [
  'supabase/tests/0043_ai_provider_invoice_reconciliation.sql',
  'supabase/tests/0063_ai_invoice_match_classification.sql',
  'supabase/tests/0064_ai_organization_pricing_profiles.sql',
  'supabase/tests/0075_ai_budget_atomic_attribution.sql',
  'supabase/tests/0248_ai_monthly_budget_atomic.sql',
  'supabase/tests/0250_agent_skills.sql',
  'supabase/tests/0076_ai_budget_pending_settlement.sql',
  'supabase/tests/0077_execution_timeout_snapshot.sql',
  'supabase/tests/0087_workflow_snippets.sql',
  'supabase/tests/0088_resume_execution_from_checkpoints.sql',
  'supabase/tests/0091_erase_removed_member_memories.sql',
  'supabase/tests/0100_paystack_webhook_replay_guard.sql',
  'supabase/tests/0048_fenced_skipped_node_checkpoints.sql',
  'supabase/tests/0049_provider_action_reconciliation.sql',
  'supabase/tests/0046_stale_execution_recovery.sql',
  'supabase/tests/0056_api_token_mcp_workflow_allowlist.sql',
  'supabase/tests/0062_ai_model_policy.sql',
  'supabase/tests/0059_mcp_servers.sql',
  'supabase/tests/0060_mcp_server_tool_grants.sql',
  'supabase/tests/0061_mcp_tool_call_requests.sql',
  'supabase/tests/0067_mcp_agent_proposals.sql',
  'supabase/tests/0068_mcp_reviewer_rule.sql',
  'supabase/tests/0069_agent_memories.sql',
  'supabase/tests/0070_agent_settings_and_delegation_runs.sql',
  'supabase/tests/0071_mcp_oauth.sql',
  'supabase/tests/0072_purge_expired_agent_memories.sql',
  'supabase/tests/0073_human_approval_reviewer_rule.sql',
  'supabase/tests/0074_review_email_digests.sql',
  'supabase/tests/0078_mcp_run_approval_gate.sql',
  'supabase/tests/0079_review_digest_counts_run_requests.sql',
  'supabase/tests/0101_execution_queue_fairness.sql',
  'supabase/tests/0102_snippet_versioning.sql',
  'supabase/tests/0103_durable_delays.sql',
  'supabase/tests/0104_event_triggers.sql',
  'supabase/tests/0105_invitation_lifecycle.sql',
  'supabase/tests/0106_member_suspension.sql',
  'supabase/tests/0107_execution_ai_incidents.sql',
  'supabase/tests/0119_atomic_execution_checkpoints.sql',
  'supabase/tests/0127_webhook_deliveries_rls.sql',
  'supabase/tests/0134_agent_memory_semantic_embeddings.sql',
  'supabase/tests/0135_ai_provider_unknown_outcome_tracking.sql',
  'supabase/tests/0136_ai_provider_outcome_reviews.sql',
  'supabase/tests/0137_mfa_recovery_codes.sql',
  'supabase/tests/0138_webhook_delivery_identity_ledger.sql',
  'supabase/tests/0139_webhook_delivery_lifecycle_reconciliation.sql',
  'supabase/tests/0120_atomic_execution_tree_cancellation.sql',
  'supabase/tests/0121_atomic_parallel_node_start.sql',
  'supabase/tests/0122_safe_parallel_checkpoint_recovery.sql',
  'supabase/tests/0123_fenced_subworkflow_child_creation.sql',
  'supabase/tests/0124_agent_action_proposal_revocation.sql',
  'supabase/tests/0126_agent_orchestration_parent_join.sql',
  'supabase/tests/0133_event_subscriptions.sql',
  'supabase/tests/0143_external_secret_stores.sql',
  'supabase/tests/0148_member_limit_atomic.sql',
  'supabase/tests/0150_webhook_reconciliation_invoker_security.sql',
  'supabase/tests/0151_is_org_member_search_path_hardening.sql',
  'supabase/tests/0152_paypal_managed_webhooks.sql',
  'supabase/tests/0153_paypal_webhook_environment.sql',
  'supabase/tests/0158_webhook_reservation_reclaim_guard.sql',
  'supabase/tests/0159_webhook_reconciliation_invoker_security.sql',
  'supabase/tests/0160_webhook_reservation_rpc_invoker_security.sql',
  'supabase/tests/0177_social_post_idempotency.sql',
  'supabase/tests/0178_token_health_and_oauth_reconnect.sql',
  'supabase/tests/0179_knowledge_base_tagged_retrieval.sql',
  'supabase/tests/0180_social_safe_pacing.sql',
  'supabase/tests/0181_external_callback_waits.sql',
  'supabase/tests/0226_workflow_draft_publish.sql',
  'supabase/tests/0229_branch_parallel_node_start.sql',
  'supabase/tests/0231_breakpoint_pause_resume.sql',
  'supabase/tests/0238_external_write_ledger.sql',
  'supabase/tests/0239_external_write_reconciliation.sql',
  'supabase/tests/0251_reconciliation_replay_safety.sql',
  'supabase/tests/0253_laypilot_conversations.sql',
  'supabase/tests/20261222090000_laypilot_brief_email.sql',
  'supabase/tests/20261222154118_internal_workflow_deliveries.sql',
]
const duplicateSqlTests = sqlTests.filter((file, index) => sqlTests.indexOf(file) !== index)
if (duplicateSqlTests.length > 0) {
  throw new Error('Disposable database SQL test list contains duplicate entries: ' + [...new Set(duplicateSqlTests)].join(', '))
}
const missingSqlTests = sqlTests.filter((file) => !existsSync(resolve(root, file)))
if (missingSqlTests.length > 0) {
  throw new Error('Disposable database SQL test files are missing: ' + missingSqlTests.join(', '))
}
const config = readFileSync(resolve(root, 'supabase/config.toml'), 'utf8')
if (!/^project_id\s*=\s*"laylaflow-ai-local"\s*$/m.test(config)) {
  throw new Error('Refusing to run: this script is restricted to the laylaflow-ai-local Supabase project.')
}

async function available(command, args) {
  return await new Promise((done) => {
    const child = spawn(command, args, { stdio: 'ignore' })
    child.once('error', () => done(false))
    child.once('close', (code) => done(code === 0))
  })
}

async function run(command, args) {
  console.log('\n$ ' + command + ' ' + args.join(' '))
  await new Promise((done, fail) => {
    const child = spawn(command, args, { cwd: root, stdio: 'inherit', env: process.env })
    child.once('error', fail)
    child.once('close', (code, signal) => {
      if (code === 0) done()
      else fail(new Error(command + ' exited with ' + (code ?? signal)))
    })
  })
}

async function capture(command, args) {
  return await new Promise((done, fail) => {
    const child = spawn(command, args, { cwd: root, stdio: ['ignore', 'pipe', 'pipe'] })
    let stdout = ''
    let stderr = ''
    child.stdout.setEncoding('utf8').on('data', (chunk) => { stdout += chunk })
    child.stderr.setEncoding('utf8').on('data', (chunk) => { stderr += chunk })
    child.once('error', fail)
    child.once('close', (code) => {
      if (code === 0) done(stdout)
      else fail(new Error(command + ' ' + args.join(' ') + ' failed: ' + (stderr || stdout)))
    })
  })
}

async function captureResult(command, args) {
  return await new Promise((done, fail) => {
    const child = spawn(command, args, { cwd: root, stdio: ['ignore', 'pipe', 'pipe'] })
    let stdout = ''
    let stderr = ''
    child.stdout.setEncoding('utf8').on('data', (chunk) => { stdout += chunk })
    child.stderr.setEncoding('utf8').on('data', (chunk) => { stderr += chunk })
    child.once('error', fail)
    child.once('close', (code) => done({ code, stdout, stderr }))
  })
}

for (const [command, args] of [
  ['docker', ['info']],
  ['supabase', ['--version']],
  ['psql', ['--version']],
]) {
  if (!await available(command, args)) {
    throw new Error('Missing or unavailable prerequisite: ' + command + '. Install Docker, Supabase CLI and PostgreSQL client tools, then retry.')
  }
}

const existingStatus = await captureResult('supabase', ['status', '-o', 'env'])
if (existingStatus.code === 0 && /^API_URL=/m.test(existingStatus.stdout)) {
  throw new Error('A local Supabase stack is already running. Stop it before this isolated test runner can reset the dedicated database.')
}

let started = false
let testFailure = null
try {
  started = true
  await run('supabase', ['start'])

  const status = await capture('supabase', ['status', '-o', 'env'])
  const apiUrl = status.match(/^API_URL=(.+)$/m)?.[1]?.replace(/^["']|["']$/g, '')
  if (!apiUrl || !/^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/i.test(apiUrl)) {
    throw new Error('Refusing to continue: Supabase reported a non-local API URL (' + (apiUrl || 'missing') + ').')
  }

  await run('supabase', ['db', 'reset', '--local'])



  const databaseUrl = 'postgresql://postgres:postgres@127.0.0.1:54322/postgres'
  for (const file of sqlTests) {
    await run('psql', [databaseUrl, '-v', 'ON_ERROR_STOP=1', '-f', file])
  }
  await run('bash', ['scripts/test-execution-lease-concurrency.sh'])
  await run('bash', ['scripts/test-external-write-ledger-concurrency.sh'])
  await run('bash', ['scripts/test-ai-monthly-budget-concurrency.sh'])
  await run('bash', ['scripts/test-agent-skill-capacity-concurrency.sh'])
  await run('bash', ['scripts/test-workflow-trigger-delivery-concurrency.sh'])
  await run('bash', ['scripts/test-sql-ci.sh'])
  console.log('\nDisposable database suite passed: ' + sqlTests.length + ' SQL files plus execution-lease, AI-budget, and agent-skill capacity concurrency checks.')
} catch (error) {
  testFailure = error
} finally {
  if (started) {
    try {
      await run('supabase', ['stop', '--no-backup'])
    } catch (stopError) {
      console.error('Failed to stop disposable Supabase cleanly: ' + stopError.message)
      if (!testFailure) testFailure = stopError
    }
  }
}

if (testFailure) {
  console.error('\nDisposable database suite failed: ' + (testFailure.stack || testFailure.message))
  process.exitCode = 1
}

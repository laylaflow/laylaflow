import { describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'

const root = process.cwd()
const engine = fs.readFileSync(path.join(root, 'src/services/execution-engine.ts'), 'utf8')
const httpExecutor = fs.readFileSync(path.join(root, 'src/services/node-executors/http.ts'), 'utf8')
const sharedExecutors = fs.readFileSync(path.join(root, 'src/services/node-executors/shared.ts'), 'utf8')
const integrationsExecutor = fs.readFileSync(path.join(root, 'src/services/node-executors/integrations.ts'), 'utf8')
// Every executor source file (registry composition root + category modules), so negative
// guards keep covering the whole executor surface after the split into node-executors/.
const executorSource = ['src/services/node-executor-registry.ts',
  ...fs.readdirSync(path.join(root, 'src/services/node-executors')).filter(f => f.endsWith('.ts')).map(f => `src/services/node-executors/${f}`),
].map(f => fs.readFileSync(path.join(root, f), 'utf8')).join('\n')
const migration = fs.readFileSync(path.join(root, 'supabase/migrations/0048_fenced_skipped_node_checkpoints.sql'), 'utf8')
const retryRoute = fs.readFileSync(path.join(root, 'src/app/api/v1/executions/[id]/retry/route.ts'), 'utf8')
  + fs.readFileSync(path.join(root, 'src/services/execution-retry-policy.ts'), 'utf8')

describe('durable checkpoint and provider action identity contracts', () => {
  test('skipped-node checkpoints are fenced through a database RPC when a worker lease exists', () => {
    expect(engine).toContain("rpc('checkpoint_node_skipped'")
    expect(engine).toContain("if (skippedCheckpoint !== true) throw new Error('Execution lease lost while persisting skipped-node checkpoint')")
    expect(migration).toContain("execution_row.status <> 'running'")
    expect(migration).toContain('execution_row.worker_lease_id is distinct from p_worker_id')
  })

  test('a skipped node is not marked complete before its durable checkpoint succeeds', () => {
    const checkpoint = engine.indexOf("rpc('checkpoint_node_skipped'")
    const markComplete = engine.indexOf('completedOrSkipped.add(nodeId)', checkpoint)
    expect(checkpoint).toBeGreaterThan(-1)
    expect(markComplete).toBeGreaterThan(checkpoint)
  })

  test('HTTP write 5xx responses are classified as ambiguous provider outcomes', () => {
    expect(httpExecutor).toContain("const isWrite = ['POST', 'PUT', 'PATCH', 'DELETE'].includes(normalizedMethod)")
    expect(httpExecutor).toContain('if (isWrite && response.status >= 500)')
    expect(httpExecutor).toContain("code: 'PROVIDER_OUTCOME_UNKNOWN'")
    expect(httpExecutor).toContain('retryable: false')
    expect(httpExecutor).toContain('HTTP write request failed before a definitive response was received')
    expect(httpExecutor).toContain('HTTP write response could not be read completely')
    expect(httpExecutor).toContain('HTTP write returned a redirect without a definitive action result')
    expect(httpExecutor).toContain('HTTP write response exceeds the 2 MiB limit and cannot be fully inspected')
    expect(httpExecutor).toContain("code: 'PROVIDER_OUTCOME_UNKNOWN'")
    expect(retryRoute).toContain("error.code === 'PROVIDER_OUTCOME_UNKNOWN'")
  })

  test('HTTP write idempotency key is stable across new node-execution row IDs', () => {
    expect(httpExecutor).toContain('stableActionKey(executionId, node.id, `http:${normalizedMethod}${loopSuffix}`)')
    expect(sharedExecutors).toContain('laylaflow-action:v1:${provider}:${executionId}:${nodeId}')
    expect(executorSource).not.toContain('executionId || \'unknown\'}:${nodeExecutionId || node.id}:${normalizedMethod}')
    const key = (executionId: string, nodeId: string, method: string) => crypto.createHash('sha256').update(`laylaflow-action:v1:http:${method}:${executionId}:${nodeId}`).digest('hex').slice(0, 48)
    expect(key('exec-stable', 'send-order', 'POST')).toBe(key('exec-stable', 'send-order', 'POST'))
    expect(key('exec-stable', 'send-order', 'POST')).not.toBe(key('exec-stable', 'send-order-2', 'POST'))
  })
})


describe('integration write idempotency and ambiguous provider outcomes', () => {
  test('Slack uses a stable client_msg_id supported by chat.postMessage', () => {
    expect(integrationsExecutor).toContain("stableActionUuid(executionId, node.id, 'slack.chat.postMessage')")
    expect(integrationsExecutor).toContain('body.client_msg_id = clientMsgId')
  })

  test('Gmail includes stable reconciliation Message-ID but does not claim provider deduplication', () => {
    expect(integrationsExecutor).toContain("stableActionKey(executionId, node.id, 'gmail.messages.send')")
    expect(integrationsExecutor).toContain('Message-ID: <laylaflow.${actionKey}@laylaflow.invalid>')
    expect(integrationsExecutor).toContain('Gmail does not guarantee this header deduplicates sends')
  })

  test('ambiguous Slack, Gmail and custom-connector write outcomes fail closed instead of auto-retrying', () => {
    expect(integrationsExecutor.match(/code: 'PROVIDER_OUTCOME_UNKNOWN', retryable: false/g)?.length).toBeGreaterThanOrEqual(3)
    expect(integrationsExecutor).toContain('Custom connector did not return a definitive response')
    expect(integrationsExecutor).toContain("headers['Idempotency-Key'] = connectorActionKey")
    expect(retryRoute).toContain("error.code === 'PROVIDER_OUTCOME_UNKNOWN'")
  })
})


describe('operator reconciliation for ambiguous provider outcomes', () => {
  const reconciliationRoute = fs.readFileSync(path.join(root, 'src/app/api/v1/executions/[id]/reconcile/route.ts'), 'utf8')
  const reconciliationMigration = fs.readFileSync(path.join(root, 'supabase/migrations/0049_provider_action_reconciliation.sql'), 'utf8')
  const replayReconciliationMigration = fs.readFileSync(path.join(root, 'supabase/migrations/0251_reconciliation_replay_safety.sql'), 'utf8')

  test('only organization owners/admins can inspect or record reconciliation decisions', () => {
    expect(reconciliationRoute.match(/requireOrgRole\(ctx, \['owner', 'admin'\]\)/g)?.length).toBe(2)
    expect(reconciliationRoute).toContain('verifyOrgAccess(TABLES.executions, params.id, ctx.orgId)')
  })

  test('reconciliation is scoped to failed executions and explicitly ambiguous node outcomes', () => {
    expect(reconciliationRoute).toContain("AMBIGUOUS_CODES.has(String(error.code || ''))")
    expect(reconciliationMigration).toContain("node_row.status not in ('error','timeout')")
    expect(reconciliationMigration).toContain("'PROVIDER_OUTCOME_UNKNOWN','EXECUTION_OUTCOME_UNKNOWN','WORKER_CRASH_DURING_NODE'")
    expect(reconciliationMigration).toContain("execution_row.status <> 'failed'")
  })

  test('final reconciliation decisions update the exact ledger claim without resuming', () => {
    const ledgerReconciliation = fs.readFileSync(path.join(root, 'supabase/migrations/0249_external_write_reconciliation.sql'), 'utf8')
    expect(ledgerReconciliation).toContain('node_execution_id=p_node_execution_id and status=\'in_flight\'')
    expect(ledgerReconciliation).toContain('OPERATOR_CONFIRMED_SUCCEEDED')
    expect(ledgerReconciliation).toContain('OPERATOR_CONFIRMED_NOT_PERFORMED')
    expect(reconciliationRoute).toContain('automaticResume: false')
    expect(replayReconciliationMigration).toContain("set status='success'")
    expect(replayReconciliationMigration).toContain("'OPERATOR_CONFIRMED_NOT_PERFORMED'")
    expect(replayReconciliationMigration).toContain("'multiple_external_writes'")
    expect(replayReconciliationMigration).toContain('p_error_code text')
    expect(reconciliationRoute).toContain("decodeSensitiveField('node_executions', 'error', node.error)")
  })

  test('final reconciliation decisions are append-only and never silently resume a workflow', () => {
    expect(reconciliationMigration).toContain('idx_provider_action_reconciliation_final_once')
    expect(reconciliationMigration).toContain('provider action reconciliation events are append-only')
    expect(reconciliationRoute).toContain('automaticResume: false')
    expect(reconciliationRoute).toContain('This does not resume or replay the workflow')
  })
})

test('execution detail UI exposes explicit reconciliation controls without automatic replay', () => {
  const executionDetail = fs.readFileSync(path.join(root, 'src/components/executions/execution-detail-page.tsx'), 'utf8')
  expect(executionDetail).toContain('Provider outcome reconciliation')
  expect(executionDetail).toContain('Confirmed succeeded')
  expect(executionDetail).toContain('Confirmed not performed')
  expect(executionDetail).toContain('does not resume or replay this workflow')
  expect(executionDetail).toContain('matching ledger entr')
  expect(executionDetail).toContain('node_checkpoint_updated')
  expect(executionDetail).toContain('/api/v1/executions/${encodeURIComponent(execution.id)}/reconcile')
})

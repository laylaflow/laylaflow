import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'bun:test'

const migration = readFileSync('supabase/migrations/0125_durable_agent_orchestration.sql', 'utf8')
const parentJoinMigration = readFileSync('supabase/migrations/0126_agent_orchestration_parent_join.sql', 'utf8')
const store = readFileSync('src/services/agent-orchestration-store.ts', 'utf8')
const snapshots = readFileSync('src/services/agent-orchestration-snapshot.ts', 'utf8')

describe('durable agent orchestration persistence contract', () => {
  it('keeps orchestration rows server-only and bounds encrypted snapshots', () => {
    expect(migration).toContain('ALTER TABLE public.agent_orchestration_nodes ENABLE ROW LEVEL SECURITY')
    expect(migration).toContain('REVOKE ALL ON TABLE public.agent_orchestration_nodes FROM PUBLIC, anon, authenticated')
    expect(migration).toContain('octet_length(snapshot_ciphertext) <= 2200000')
  })

  it('uses atomic SKIP LOCKED acquisition and monotonically replaces lease generations', () => {
    expect(migration).toContain('FOR UPDATE SKIP LOCKED')
    expect(migration).toContain('agent_orchestration_running_lease_required')
    expect(migration).toContain('lease_generation = n.lease_generation + 1')
    expect(migration).toContain('p_lease_token')
    expect(migration).toContain('p_lease_generation')
  })

  it('fences every heartbeat, checkpoint and transition against the current lease', () => {
    for (const fn of ['heartbeat_agent_orchestration_lease', 'checkpoint_agent_orchestration_node', 'transition_agent_orchestration_node']) {
      const start = migration.indexOf(`FUNCTION public.${fn}`)
      expect(start).toBeGreaterThanOrEqual(0)
      const body = migration.slice(start, migration.indexOf('$$;', start))
      expect(body).toContain('lease_token = p_lease_token')
      expect(body).toContain('lease_generation = p_lease_generation')
    }
  })

  it('never reclaims a lease after cancellation has been requested', () => {
    expect(migration).toContain("WHEN n.cancel_requested_at IS NOT NULL THEN 'cancelled'")
    expect(migration).toContain("WHEN n.cancel_requested_at IS NOT NULL THEN 'cancelled'")
    expect(migration).toContain("n.cancel_requested_at IS NULL AND n.lease_expires_at <= v_now")
  })

  it('turns expired in-flight provider calls into unknown outcomes instead of replaying them', () => {
    expect(migration).toContain("provider_call_state = 'in_flight'")
    expect(migration).toContain("THEN 'PROVIDER_OUTCOME_UNKNOWN'")
    expect(migration).toContain("provider_call_state IN ('idle','succeeded','failed')")
  })

  it('enforces parent, root, depth and tenant consistency in the database', () => {
    expect(migration).toContain('validate_agent_orchestration_tree')
    expect(migration).toContain('OR v_parent.org_id <> NEW.org_id')
    expect(migration).toContain('OR v_parent.user_id <> NEW.user_id')
    expect(migration).toContain('OR NEW.depth <> v_parent.depth + 1')
    expect(migration).toContain('agent_orchestration_root_fk')
    expect(migration).toContain('agent_orchestration_parent_fk')
    expect(migration).toContain('ORCHESTRATION_CHILD_FANOUT_LIMIT')
    expect(migration).toContain('ORCHESTRATION_DESCENDANT_LIMIT')
    expect(migration).toContain('v_child_count >= 3')
    expect(migration).toContain('v_descendant_count >= 6')
    expect(migration).toContain('depth BETWEEN 0 AND 2')
    expect(migration).toContain('FOR UPDATE')
    expect(migration).toContain('Serialize all inserts within one root tree')
  })

  it('cascades cancellation across the parent-child tree and preserves provider uncertainty', () => {
    expect(migration).toContain('WITH RECURSIVE root AS')
    expect(migration).toContain('JOIN root r ON r.root_run_id = n.run_id')
    expect(migration).toContain("THEN 'provider_outcome_unknown'")
    expect(migration).toContain("WHEN n.state <> 'running' THEN 'cancelled'")
    expect(store).toContain("rpc('request_agent_orchestration_cancel'")
  })

  it('wakes a parent only after all direct children are terminal and fences child result reads', () => {
    expect(parentJoinMigration).toContain("'waiting_for_children'")
    expect(parentJoinMigration).toContain("parent.state = 'waiting_for_children'")
    expect(parentJoinMigration).toContain("child.state NOT IN ('completed','failed','cancelled','provider_outcome_unknown')")
    expect(parentJoinMigration).toContain('read_agent_orchestration_child_node')
    expect(parentJoinMigration).toContain('parent.lease_token = p_lease_token')
    expect(parentJoinMigration).toContain('parent.lease_generation = p_lease_generation')
    expect(parentJoinMigration).toContain('parent.lease_expires_at > clock_timestamp()')
    expect(parentJoinMigration).toContain('JOIN public.agent_orchestration_nodes parent')
    expect(parentJoinMigration).toContain('wake_waiting_agent_orchestration_parents')
    expect(parentJoinMigration).toContain('All tree mutations lock the root first')
    expect(parentJoinMigration).toContain('Serialize cancellation against child insertion')
    expect(parentJoinMigration).toContain('close the child-finished-before-parent-yield race')
  })

  it('expires queued and waiting nodes at their persisted absolute deadline', () => {
    expect(parentJoinMigration).toContain('deadline_at')
    expect(parentJoinMigration).toContain('expire_agent_orchestration_deadlines')
    expect(parentJoinMigration).toContain('WITH RECURSIVE expired_nodes')
    expect(parentJoinMigration).toContain("WHEN node.provider_call_state = 'in_flight' THEN 'provider_outcome_unknown'")
    expect(store).toContain("rpc('expire_agent_orchestration_deadlines'")
  })

  it('enforces a root-wide idempotent tool-call ledger under the active node lease', () => {
    expect(parentJoinMigration).toContain('agent_orchestration_tool_calls')
    expect(parentJoinMigration).toContain('PRIMARY KEY (root_run_id, run_id, tool_call_id)')
    expect(parentJoinMigration).toContain('consume_agent_orchestration_tool_call')
    expect(parentJoinMigration).toContain('node.lease_token = p_lease_token')
    expect(parentJoinMigration).toContain('node.lease_generation = p_lease_generation')
    expect(parentJoinMigration).toContain('IF EXISTS (')
    expect(parentJoinMigration).toContain('IF p_max_tool_calls IS NOT NULL AND v_count >= p_max_tool_calls')
    expect(store).toContain("rpc('consume_agent_orchestration_tool_call'")
    expect(store).toContain('toolCallId: string')
  })

  it('encrypts tenant/run-bound snapshots and rejects credential-shaped fields', () => {
    expect(snapshots).toContain('encryptJson(validated, snapshotContext')
    expect(snapshots).toContain('decryptJson(ciphertext, snapshotContext')
    expect(snapshots).toContain('SNAPSHOT_VERSION_UNSUPPORTED')
    expect(snapshots).toContain('api.?key')
    expect(store).toContain('sealAgentExecutionSnapshot(snapshot)')
  })
})

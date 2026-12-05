/**
 * Parallel branch waves: which provider steps may run concurrently inside
 * one fan-out wave alongside the deterministic pure transforms.
 *
 * The pure wave (execution-parallel-policy.ts) admits only formula/condition/
 * merge because their commit can mark a sibling "not committed and safe to
 * recompute" after a failure. Provider steps cannot use that discipline — a
 * side effect that already fired cannot be un-fired — so branch waves use the
 * engine's honest per-member commit instead (every outcome is durably
 * recorded; a run-fatal step is failed last, after all siblings committed).
 *
 * Membership here is about CONCURRENCY safety, not replay safety. A branch
 * member runs exactly once per wave and each member checkpoints under its own
 * node execution id, so two siblings never observe each other mid-flight:
 * template data is resolved once against the pre-wave context (snapshot
 * semantics, the same rule n8n-style fan-out uses), and flattened context
 * keys converge by canonical node-ID commit order. Stale-worker recovery
 * already fails closed for any wave containing a non-local type
 * (reconcile_stale_execution), so an interrupted branch wave keeps its
 * outcome ambiguity instead of ever re-running a provider write.
 *
 * Deliberately excluded:
 *   - pause-capable steps: delay, wait, human_approval, manual_handoff (a
 *     wave member must never park the whole run);
 *   - child runs: sub_workflow (own lease machinery);
 *   - AI steps: openai_completion, ai_agent, rag_query, format_social (each
 *     needs its own reserve/settle budget lifecycle around the call);
 *   - context-mutating steps: set_variable, transform (their output is a
 *     whole-context copy — concurrent merges would clobber each other);
 *   - shared-state and egress surfaces kept sequential for now: data_store,
 *     file, mcp_tool, respond_to_webhook, conversation steps.
 *
 * Two branch siblings writing to the SAME provider document (two rows into
 * one sheet) can still race at the provider; that hazard is inherent to
 * fan-out parallelism in every workflow tool and stays the author's choice.
 */

export const PARALLEL_BRANCH_WAVE_TYPES: ReadonlySet<string> = new Set([
  // Local compute and decision steps (no external effect).
  'router',
  'code',
  'javascript',
  'python',
  'mapper',
  'aggregator',
  'convert',
  // Provider steps — reads and writes, each checkpointed under its own id.
  'http_request',
  'slack_message',
  'whatsapp_message',
  'gmail_send',
  'spreadsheet',
  'github',
  'calendar_event',
  'zendesk_ticket',
  'freshdesk_ticket',
  'helpscout_conversation',
  'custom_connector',
  'integration_action',
])

/**
 * Whether a node type may join a parallel branch wave. The engine adds the
 * remaining per-node exclusions itself: a "run once per item" setting (the
 * step has its own loop dispatch) and any loop edge from the step (revision
 * reopen mutates shared iteration state).
 */
export function isParallelBranchNode(nodeType: unknown): boolean {
  return PARALLEL_BRANCH_WAVE_TYPES.has(String(nodeType || ''))
}

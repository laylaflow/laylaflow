# Phase 3 — Advanced AI expansion

**Status:** In progress (started 2026-11-07 at the owner's direction, with the Phase 1 and Phase 2 exit gates still open; the roadmap order was deliberately overridden). First slice: governed model routing for the agent run endpoint (3.5). Everything else below is not started.  
**Scope:** Extend the existing agent, orchestrator, tool broker, model/provider, RAG, memory, and budget services. No parallel agent or accounting system.

## Existing foundations to preserve

- `src/services/agent-service.ts`
- `src/services/ai-orchestrator.ts`
- `src/services/agent-tool-broker.ts`
- `src/services/ai-models.ts`
- `src/services/rag-service.ts`
- `src/services/knowledge-base-ingestion.ts`
- `src/services/ai-budget.ts`

## Work packages

### 3.1 Agent lifecycle and coordination baseline
- [ ] Inventory agent creation, invocation, tool access, memory, run state, approvals, budget reservations, cancellation, and audit behavior.
- [ ] Document current provider paths and identify any bypasses before adding capabilities.
- [ ] Define agent/task contracts and bounded delegation semantics.

### 3.2 Multi-agent collaboration
- [ ] Implement bounded delegation and handoff using existing orchestration and durable execution primitives.
- [ ] Define typed task inputs/outputs, parent-child run relationships, context transfer, and provenance.
- [ ] Enforce depth, fan-out, token, time, and tool-call limits.
- [ ] Propagate cancellation, failure, timeout, and approval requirements across agent handoffs.
- [ ] Prevent subagents from escalating permissions or inheriting broader data access than explicitly granted.

### 3.3 Governed autonomy
- [ ] Define allowed tools, data scopes, actions, budgets, and approval checkpoints per agent/task.
- [ ] Enforce policies server-side before every tool/action call; UI restrictions alone are insufficient.
- [ ] Require human approval for configured high-impact or irreversible actions.
- [ ] Make approvals expire, revoke cleanly, and resist concurrent/replayed execution.
- [ ] Record plans, decisions, tool calls, outcomes, and uncertainty without storing secrets or unnecessary raw payloads.

### 3.4 Memory lifecycle and retrieval safety
- [ ] Define tenant-scoped memory ownership, provenance, retention, correction, deletion, and export behavior.
- [ ] Enforce authorization at retrieval time, not only at ingestion.
- [ ] Separate trusted instructions from retrieved/user-controlled content.
- [ ] Test prompt injection in documents, web content, tool output, and cross-agent messages.
- [ ] Verify deletion and retention behavior across indexes, caches, derived summaries, and logs.

### 3.5 Model routing and cost governance

**Slice 1 (implemented): organization model policy and governed fallback for `POST /api/v1/ai/agent/run` only.**
- Optional per-organization policy (`ai_model_policies`, migration `0062`; `GET/PUT/DELETE /api/v1/ai/model-policy`, session-only, owners/admins write, any member reads): allowed-model list, ordered fallback list, per-request cost ceiling (micro-USD). No policy means the old behaviour exactly: the requested model is used and there is never an automatic fallback.
- With a policy: a disallowed, over-ceiling or (when a ceiling is set) unpriced model is refused with a 403 and a stable code; it is never silently rerouted. Fallback happens only when enabled, only to listed models that are also allowed and priced, only on transient provider failures (no response, 408, 429, 5xx), never after a tool call has already run, at most two fallbacks, and never to a different provider than the caller's own key. An unreadable policy refuses the run (fail closed).
- Budget is reserved separately for each attempt before its provider request; a failed attempt's reservation is released. The models tried are recorded as metadata only (`agent_runs.routing`, at most 6 entries / 4 KB).
- Tests: `src/__tests__/83-ai-model-routing.test.ts` (planner and runner), `84-ai-agent-model-routing-route.test.ts` (real route handler, mutation-checked), `supabase/tests/0062_ai_model_policy.sql` (constraints, privileges; run on PGlite and checked to fail when the fallback-in-allowlist check, the browser-role lock or the routing size check is removed). The SQL test is wired into CI and `test:db`.
- **Not covered yet:** workflow AI nodes, RAG/embeddings, custom-connector AI and the managed integration routes do not consult the policy; there is no UI for editing the policy; provider-side billing of a request that timed out is not captured (the failed attempt is settled at zero tokens); capability and context-window metadata, and per-task constraints, are not modelled.
- [ ] Extend existing model abstractions with capability, availability, context-window, and policy metadata.
- [ ] Route only to models/providers explicitly allowed by organization policy and task constraints.
- [ ] Apply budget reservation before every provider request, including embeddings, reranking, fallback, and delegated agents.
- [ ] Prevent fallback to unpriced, unapproved, or disallowed providers/models.
- [ ] Preserve provider request IDs and actual usage for later invoice reconciliation.
- [ ] Separate estimates from invoice-confirmed cost and represent unknown/unallocated charges honestly.

### 3.6 Evaluation and safety testing
- [ ] Build reproducible evaluation fixtures for plan quality, tool selection, task completion, groundedness, and policy adherence.
- [ ] Add regression thresholds and retain failed examples.
- [ ] Red-team prompt injection, tool misuse, data exfiltration, cross-tenant retrieval, runaway loops, and budget exhaustion.
- [ ] Test provider outages, malformed outputs, timeouts, cancellation, and partial multi-agent failure.

## Required verification
- [ ] Unit and integration tests for delegation, permission propagation, budgets, and cancellation.
- [ ] Adversarial tests for prompt injection and unauthorized tool use.
- [ ] Tenant-isolation tests for memory and RAG retrieval.
- [ ] Deterministic model/provider mocks plus runtime tests with authorized test credentials when available.
- [ ] Browser tests for agent configuration, approval, execution trace, and failure handling.
- [ ] Invoice reconciliation tests proving all provider request IDs and usage paths are represented.

## Exit criteria
Phase 3 is complete only when agent autonomy is bounded, auditable, tenant-isolated, budget-enforced, approval-aware, and tested under adversarial and failure conditions. Record exact model/provider fixtures, test results, and CI commit evidence before Phase 4.

## Explicit exclusions
No unbounded autonomous agent, hidden provider fallback, parallel agent engine, second memory store, or bypass around shared AI budgets and approval controls.

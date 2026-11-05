# Phase 3 — Advanced AI expansion

**Status:** Not started. Phase 3 is gated on successful completion of Phase 2.  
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

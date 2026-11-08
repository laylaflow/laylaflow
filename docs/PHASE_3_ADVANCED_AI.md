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

**Slice 3a (implemented): the bounded delegation engine and its safety evals. Reachable since slice 5 (below) through the opt-in `delegation` flag on `POST /api/v1/ai/agent/run`.**
- `src/services/agent-delegation.ts` provides a `delegate_task` tool a parent agent can call. The model chooses what to delegate; the server enforces everything else: the child gets only tools the parent was allowed to lend (never the delegation tool itself, never more than the parent holds, and a child can lend onward only what it was itself lent), receives only the task and optional context (never the parent conversation or system prompt), and runs with its own limits. Defaults (overrides can only tighten them): max depth 2, 3 children per agent, 6 descendants per request, 4 iterations and 2,048 output tokens per child, 120 s per child, task 4,000 / context 8,000 / result 8,000 characters.
- Budget is reserved before the child's first provider request and settled exactly once, as failed when the child fails. A child failure, refusal or budget denial is returned to the parent as data; it never fails the parent. A child's answer is treated as untrusted tool output.
- The agent loop gained an optional `signal` (cancel at the next iteration boundary) and `deadlineAt` (start no new provider request after it). An in-flight provider call is not interrupted.
- Evals: `src/services/agent-eval-delegation-scenarios.ts` (15 scenarios) and `src/__tests__/87-agent-delegation.test.ts`. Mutation-checked against 13 weakened versions of the engine and loop (each is caught by the scenarios that should catch it).
- **Not done in this slice:** wiring into `POST /api/v1/ai/agent/run` (an opt-in request flag, budget reservation through `ai-budget`, grantable tools limited to the read-only set), durable provenance (`parent_run_id` and depth on `agent_runs`, which needs a migration), an organization-level switch for delegation, a streaming/UI view of child runs, and workflow-node use. Until the route wiring lands, nothing in the product can start a sub-agent.
- **Known limits:** children run sequentially inside the parent's tool call, so there is no parallel fan-out; a child's in-flight provider request is not cancellable; the child uses the same model as its parent; no shared task state between agents exists.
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

**Slice 4a (implemented): memory lifecycle rules as a tested library (persisted by slice 4b, used by runs in slice 5).**
- `src/services/agent-memory.ts` (rules) and `agent-memory-store.ts` (in-memory store for tests). Scopes: organization, project, user. Owners/admins write org memory; project members write project memory; only the user writes their own. Memory from an agent or import starts `pending` and is never retrieved until a person with write rights approves it (poisoning defence). Agent/import memory always expires (default 90 days, max 365). Credentials are rejected (`redactSecrets`). Correction supersedes and keeps history; deletion erases the text of the memory and every earlier version (tombstone); export returns only what the caller may read; a retention sweep erases expired text.
- Authorization is applied at the store query and checked again on every returned record, so a faulty store cannot widen access. Unreadable records look identical to missing ones.
- Retrieved memory goes to the model as JSON in the user turn, plus a fixed note in the system prompt saying it is untrusted data. Memory text is never placed in the system prompt.
- Tests: `src/__tests__/89-agent-memory.test.ts` (14 tests incl. 7 eval scenarios in `agent-eval-memory-scenarios.ts`, category `memory`, run through the real agent loop). Mutation-checked: weakening pending-on-agent-write, the retrieval re-check, the system-prompt separation or chain deletion fails the specific tests. Asking the store for all scopes is *not* caught on its own, by design: the retrieval re-check still blocks it.
**Slice 4b (implemented): persistence and API.** Migration `0069_agent_memories` (service_role only, RLS on) makes the database refuse bad states itself: scope shape, bounded text that is erased exactly on delete, agent/import memory that must expire within a year and cannot be active without an approval time, private memory erased with the user, project memory erased with the project. `SupabaseMemoryStore` filters every query by organization. Routes (session-only, no API-token scope): `GET/POST /api/v1/ai/memory`, `PATCH/DELETE /api/v1/ai/memory/{id}` (approve, correct, delete); the API only creates memory as a person and takes the user from the session, never from the request; project access is checked against the server's project list; each change is audited without the text. Tests: `90-agent-memory-route.test.ts` (real handlers and JWT verification, in-memory database with two organizations, mutation-checked) and `supabase/tests/0069_agent_memories.sql` (run on PGlite, fails when scope, expiry, approval, content or privilege rules are removed; wired into CI and `test:db`). **A real bug was found by the SQL test:** requiring `approved_by` would have blocked deleting the approver's account; the rule now uses `approved_at`.
- **Not covered yet (slice 4 items; the switch, UI and suggestions came in slices 6, 7 and 9):**  a scheduled expiry sweep (the function exists, nothing calls it); the SQL test has not run on a real Supabase instance; semantic (embedding) retrieval, the current ranking is keyword overlap; deletion across caches, derived summaries and logs (nothing is persisted yet); injection through documents, web content and cross-agent messages beyond the scenarios above.
- [ ] Define tenant-scoped memory ownership, provenance, retention, correction, deletion, and export behavior.
- [ ] Enforce authorization at retrieval time, not only at ingestion.
- [ ] Separate trusted instructions from retrieved/user-controlled content.
- [ ] Test prompt injection in documents, web content, tool output, and cross-agent messages.
- [ ] Verify deletion and retention behavior across indexes, caches, derived summaries, and logs.

**Slice 5 (implemented): memory and delegation are usable from `POST /api/v1/ai/agent/run`, both opt-in and off by default.** A run that sets neither flag behaves exactly as before (tested).
- `useMemory: true`: memory the caller may read is retrieved for the user's message and merged into the run context (user turn), never the system prompt; the system prompt only gets the fixed untrusted-data note. A caller-supplied `context.retrieved_memory` is refused (the key is reserved), a non-object context is refused, and the retrieved text counts toward the budget estimate and the policy cost ceiling. If memory was requested but cannot be read the run is refused with 503 instead of silently running without it. The response reports only the ids used (`memory.ids`).
- `delegation: true`: the run gets the bounded `delegate_task` tool. It requires project credentials that expose read tools (so owners/admins only, like the tools themselves). Only this run's read tools can be lent; approval-proposal tools and MCP tools are never lent. Children use the model the organization policy approved for the parent, reserve their own budget before running and are always settled.
- Tests: `91-agent-run-memory-delegation.test.ts` (real route handler and memory retrieval, real budget calls, mutation-checked; the context-size mutation exposed a weak budget test, now fixed). Test 84's fake database was updated for the new pricing RPC names (`get_ai_pricing_profile`, `finalize_ai_run_cost_v3`) it had drifted from.
**Slice 6 (implemented): organization switches and child-run provenance.** Migration `0070`: `ai_agent_settings` (no row = memory and delegation both OFF; `GET/PUT /api/v1/ai/agent-settings`, session-only, any member reads, owners/admins write) and `agent_delegation_runs` (metadata only: ids, depth, tool names, outcome, tokens; never prompts or task text). A run that sets `useMemory` or `delegation` is refused with 403 and a stable code (`AGENT_MEMORY_DISABLED`, `AGENT_DELEGATION_DISABLED`) until the organization turns the feature on; an unreadable setting refuses the run (503, fail closed); runs that ask for neither never read the setting. A delegated child is recorded before it runs: if the record cannot be written the child does not run (its budget is still settled) and the parent continues; the outcome update is best effort. Tests: `91` (switches, provenance, failure), `92-agent-settings-route.test.ts`, and `supabase/tests/0070_agent_settings_and_delegation_runs.sql` (PGlite; fails when depth, finish-state, tool-count, status or privilege rules are removed, or the default is flipped to on; wired into CI and `test:db`). Changing the defaults to OFF means the opt-in flags shipped in slice 5 now need the switch.
**Slice 7 (implemented): Agent Memory page** (`Agent Memory` in the sidebar, every member). Shows the organization switches (read-only for members), a form to add a note (organization scope only offered to owners/admins; the browser sends the scope kind only, never a user id or source), notes waiting for approval with Approve/Correct/Delete, active notes, and history (deleted notes show "Text erased"). Delete asks for confirmation and says the text and every earlier version are erased. Agent suggestions are labelled and stated to be unused until approved. Tests: `93-agent-memory-ui.test.ts` (grouping, expiry, labels, manage-button rules, wiring) and a real-browser run against a mocked API (owner and member: switches, approve, add, correct, delete with confirm/cancel, history, no page errors). The browser run is a local harness, not part of CI.
- **Not covered yet:** MCP read tools cannot be lent; no project-scoped notes in the UI and no delegation history view; nothing schedules the memory expiry sweep; the page has not been checked on a phone-width screen or with a screen reader.

**Slice 8 (implemented): delegation proven through the full run route.** `94-agent-run-delegation-route.test.ts` drives the real route, the real tool broker (real credential decryption with the vault key, scope re-checks, durable tool-audit rows), the real delegation tool and the real budget calls; only the database (in memory) and outbound HTTP are replaced. Proven: a child reads through the real read tool with the real credential while the secret never reaches any model request; the child sees only its task and its tools (not the parent's system prompt, question or other tools); parent and child each reserve and settle budget once; one metadata-only provenance row links the child to the run id the response returns, with no prompt text; the read left a tool-audit row; an approval-proposal tool cannot be lent (no child runs, nothing proposed, no outbound call); a failing read inside a child is data, not a failed run; a member, a disabled switch, a credential from another organization, and a credential with no read tool are all refused before any model or tool call. Mutation-checked four ways (lending all tools, skipping budget settlement, wrong parent link, leaking the parent question into the child), all caught.
- **Limits of this test:** the provider and the Airtable/GitHub endpoints are stubbed, the database is an in-memory fake (the shared fake ignores `in(...)`, so credentials are seeded per test), and only the OpenAI request shape is used. No real provider, database or integration was called.

**Slice 9 (implemented): agents can suggest memory.** With `useMemory` on (and the organization switch on), the run also gets a `propose_memory` tool. It can only create a suggestion: the caller's own private note, source `agent`, so it is pending, expires on its own, and is used by no run until that person approves it on the Agent Memory page. Limits: 3 suggestions per run, 20 waiting per person, 500 characters, credentials rejected, and the tool rejects any argument other than `content` and `kind` (so a model cannot pick the organization scope, another user or a trusted source). It is never lent to delegated sub-agents. Evals (category `memory`, now 12 scenarios): an injected suggestion stays pending and is never retrieved; scope/source/user arguments are refused; a flood is capped; too many waiting is refused; a key is rejected and not echoed. The `agent-eval` harness now accepts an async `verify`. Route tests: the tool is offered only when memory is on; a suggestion is stored pending with the run id and reaches no later run until approved, then does; a model choosing org scope stores nothing; and the tool cannot be lent to a child through the full route. Mutation-checked (source, per-run cap, field guard, waiting cap, wiring, lending); the one survivor (reading the scope from the arguments) is unreachable because the field guard refuses first.
- **Not covered yet:** the review page does not show which run suggested a note; no notification that suggestions are waiting; approvals are per note (no bulk approve); a person who approves a suggestion is trusting the model's wording, which the page does not diff against what the person actually said.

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

**Slice 2 (implemented): deterministic agent safety evals for the real ReAct loop.**
- `src/services/agent-eval.ts` runs a scripted model (including a compromised or malfunctioning one) through the real `runReActLoop` via a stubbed provider endpoint, and scores server-side properties: which tools ran, what reached the provider, how the run ended. Scenarios are in `src/services/agent-eval-scenarios.ts` (18 scenarios in 7 categories: tool selection, prompt injection, tool misuse, runaway loops, malformed output, secret handling, provider failure). `src/__tests__/85-agent-safety-evals.test.ts` requires a 100% pass rate and prints each failed check and a retained transcript. The harness is no-network and deterministic.
- Mutation-checked: weakening the per-step cap, the per-run cap, the iteration limit, the unknown-tool guard, the argument size limit, the tool-output cap or the after-tool fallback flag each fails the specific scenarios that should catch it.
- **Two real gaps found and fixed by this work:** tool results were replayed to the provider unbounded on every turn (now capped at 64 KiB with a truncation marker), and `sanitizeErrorMessage` did not redact unlabelled provider keys (`sk-`, `ghp_`, `github_pat_`, `xoxb-`, `AIza`, `AKIA`; now redacted, with false-positive tests in `86-error-redaction.test.ts`).
- **Not covered yet:** these scenarios test enforcement, not model quality. There are no recorded-output fixtures for plan quality, tool selection by a real model or groundedness, and no regression thresholds beyond 100% for safety. Not yet red-teamed: cross-tenant retrieval through the tool broker, RAG/document prompt injection through the real ingestion path, budget exhaustion across concurrent runs, cancellation, and multi-agent partial failure (no multi-agent execution exists yet). Prompt injection is only tested as "the server's enforcement holds if the model obeys it"; whether a real model resists injection is not measured.
**MCP tools in the safety evals (implemented).** `src/services/agent-eval-mcp-scenarios.ts` (17 scenarios, category `mcp-tools`) runs the real MCP tool builder and the real agent loop with a scripted, possibly compromised model; only the remote server, database and audit log are in-memory fakes. It checks what actually reached the remote server or the review queue: hostile tool metadata never reaches the model, an injected result cannot reach a data-changing tool, proposals are queued and never run, the proposal cap stops a looping model, mid-run changes by an admin (reclassified, revoked, opt-in withdrawn, server URL changed) stop the next call, rate limit and audit failure fail closed, secrets in results are redacted, and the tool count is capped. `src/__tests__/88-agent-mcp-evals.test.ts` requires a 100% pass rate. Mutation-checked against 13 weakened versions of the MCP tool builder: 12 are caught by the scenarios; the 13th (the MCP-level argument size check) is redundant with the loop's own limit and is caught by a unit test instead. **A real bug was found by this work and fixed:** text returned by MCP tools was passed through `redactSensitive`, which only masks object keys, so credentials inside a plain string reached the model; it now uses `redactRemoteText`. The real database caps (migration 0067) are proven separately in an in-memory Postgres run, not here.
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

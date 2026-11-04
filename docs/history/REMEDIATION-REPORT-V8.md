# FlowPilot v8 Remediation Report

## Scope
This pass continued from v7 and targeted production correctness, isolation, resilience, ingress security, provider safety, and regression prevention.

## Implemented
- Fenced execution timeout and worker crash-recovery writes by the active worker lease.
- Bound workflow SECURITY DEFINER RPCs to the live organization member actor.
- Corrected the previously stale exported workflow service helper to use the current RPC contract.
- Added stable webhook delivery idempotency reservation/finish/release primitives.
- Added workflow definition node/edge/variable/cardinality and payload-size limits.
- Added trigger-data and credential payload limits.
- Added organization settings payload limit.
- Added IPv4-mapped IPv6 SSRF blocking.
- Bounded LLM and embedding provider response bodies.
- Bounded agent prompt/context sizes.
- Fixed circuit-breaker half-open probe concurrency.
- Prevented non-retryable inline provider failures from unnecessarily opening the circuit.
- Kept public ingress behind Caddy and defaulted Next.js to localhost binding.
- Prevented connector provider error payloads from being propagated as workflow data.
- Added webhook delivery retention cleanup primitive.
- Strengthened production static verification to enforce the new security and resilience invariants.

## Verification
- `node scripts/verify-production.mjs` — PASS
- All repository JS/MJS scripts syntax checks — PASS
- Shell startup script syntax — PASS
- ZIP/package integrity — PASS after packaging
- TypeScript parse/diagnostic review — no non-environment semantic TS diagnostics detected

## Environment limitation
The audit environment does not provide Bun or the project's installed dependency graph and cannot reach the package registry. Therefore these gates were not falsely represented as passed:

- `bun install --frozen-lockfile`
- `bun run lint`
- `bun run typecheck`
- `bun test`
- `bun run build`
- real Supabase migration execution
- real Redis/BullMQ execution
- deployed browser E2E

Those remain mandatory release gates in the repository CI/deployment environment.

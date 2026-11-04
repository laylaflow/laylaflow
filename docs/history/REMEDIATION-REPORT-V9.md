# FlowPilot v9 Remediation Report

This release continues from v8 and addresses the remaining correctness and production-hardening defects found during the adversarial review.

## Completed remediation

### Request/API correctness
- Added safe pagination parsing instead of throwing `PaginationSchema.parse()` exceptions through API handlers.
- Preserved the existing `pageSize` query parameter contract while accepting canonical `limit` input.
- Added an explicit sort-column allowlist to prevent invalid/unbounded sort field input.

### OAuth/credential lifecycle
- Hardened malformed OAuth expiration parsing so invalid expiration values fail safe and trigger refresh handling.
- Restricted OAuth authorization initiation to organization owners/admins.
- Restricted credential testing and manual refresh to owners/admins.
- Ensured provider refresh uses server-side provider configuration.

### Workflow/resource authorization
- Workflow creation now requires owner/admin permissions, matching project-management policy.
- Workflow duplication now requires owner/admin permissions.
- Workflow revision/metadata database RPCs bind creator identity to the authenticated actor.

### Integration resilience
- Retryable connector responses now count as circuit-breaker failures instead of silently bypassing the breaker.
- Provider JSON responses and node executor JSON responses are bounded.

### Execution correctness
- Pending, running, and interrupted executions can be cancelled before worker claim races make cancellation impossible.
- Worker-side failure transitions are lease-fenced so an obsolete worker cannot clobber a newly claimed execution.
- Execution metadata timestamp failures no longer falsely convert a valid durable execution into a failed execution.
- Atomic node success/failure checkpointing remains in place.

### Safe expression execution
- Added per-array callback iteration limits.
- Added a shared evaluation budget across nested arrow-function evaluators.
- Comparator-based `sort(callback)` is rejected to avoid unbounded attacker-controlled comparator execution.
- Added regression tests for nested callback budget exhaustion.

### Ingress/security
- Webhook/public ingress remains bounded at the proxy and application layers.
- Unsafe dynamic localhost Caddy proxying remains prohibited.
- Existing SSRF protection, mapped-IPv6 checks, credential encryption, RLS, live membership authorization, and webhook HMAC protections remain enforced.

## Verification performed

- Production static verifier: PASS
- TypeScript/TSX syntax parse: PASS (188 source files)
- `node --check` on production verification scripts: PASS
- Safe evaluator runtime regression checks: PASS
- No production placeholder IDs: PASS
- No unsafe `XTransformPort` proxy: PASS
- No direct unbounded provider `response.json()` in audited service paths: PASS

## Environment-dependent release gate

The source package cannot truthfully be marked fully deployment-certified from this sandbox because Bun and the project's installed dependency graph are not available here. The final release environment must execute:

```bash
bun install --frozen-lockfile
bun run lint
bun run typecheck
bun test
bun run build
```

followed by real Supabase migration/application, Redis/BullMQ startup, OAuth, webhook, and deployed browser E2E verification.

No static check is being represented as a substitute for those environment-level checks.

# FlowPilot Production Remediation — v7

## Purpose

This release is the next deep remediation pass after the v6 audit. It targets correctness and security boundaries that cannot be reliably fixed by static checks alone.

## Implemented remediation

### Authentication and organization lifecycle
- Added invitation-aware `handle_new_user()` bootstrap. A new Auth user joins an existing organization only when an invitation row matches both organization and email; otherwise normal self-signup creates a new organization.
- Added atomic organization-member role transition RPC with active-owner protection and synchronized profile role.
- Added atomic member-removal RPC with active-owner protection and synchronized profile detachment.
- Restricted the membership RPCs and `handle_new_user()` execution privileges to server/trigger paths.

### Workflow integrity
- Workflow creation plus initial version is transactional via a server-only RPC.
- Workflow metadata updates are locked and cannot activate an invalid workflow.
- Workflow revision validation errors are persisted as part of the atomic revision operation.

### Webhook security
- Webhook handler uses an explicit least-privilege column projection.
- Webhook signing secrets are encrypted at rest; plaintext is returned only in the creation response and is not selected by normal reads.
- Legacy webhook-secret migration is mutation-safe: it repeatedly drains still-plaintext rows rather than using OFFSET pagination over a changing dataset.
- Caddy and the application enforce a 2 MiB ingress body limit.

### Execution safety
- Node execution timeout now propagates an `AbortSignal` to executors that can honor cancellation and always clears its timer.
- Execution context is capped at 4 MiB to prevent unbounded persisted state growth.
- Execution-scoped credential cache is cleared on all exit paths.

### AI / outbound network surface
- Managed OpenAI and Anthropic API routes no longer accept caller-controlled custom base URLs.
- RAG is limited to the provider path actually implemented by the service.
- Local/custom endpoints require the explicit local-provider contract and remain subject to outbound URL safety checks.
- Removed the unused `z-ai-web-dev-sdk` dependency to reduce unnecessary supply-chain surface.

### OAuth and integrations
- OAuth token exchange and refresh now have a 30-second timeout.
- OAuth responses are shape-validated for a non-empty access token and valid expiration values.
- Missing server-side OAuth client configuration is rejected before exchange.
- Logout revokes only the current authenticated session instead of globally invalidating unrelated sessions.

### Quality and verification
- Added regression tests for logger imports, Caddy routing, invitation handling, atomic membership transitions, and managed AI base-URL policy.
- Production verifier checks the new migration/security invariants.
- Next.js remains pinned to the patched 16.3.3 release. The current npm registry lists 16.3.3 as the latest Next.js 16 release; `eslint-config-next` remains on the lockfile-compatible 16.1.x line because the project cannot safely synthesize a new Bun integrity record without regenerating the lockfile with Bun.

## Verification performed in this environment

Passed:
- `node scripts/verify-production.mjs`
- JavaScript syntax checks for production scripts
- TypeScript/TSX syntactic transpilation of changed source files
- Unsafe Caddy/proxy scan
- Production placeholder scan
- Dependency reference scan for removed PostgreSQL and unused z-ai integration
- Migration ordering check
- Packaging/integrity checks

Not claimable in this environment:
- `bun install --frozen-lockfile`
- `bun run lint`
- `bun run typecheck`
- `bun test`
- `bun run build`
- real Supabase migration execution
- real Redis/BullMQ execution
- authenticated browser E2E against deployed infrastructure

Those remain mandatory deployment gates. This report does not mark them as passed.

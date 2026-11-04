# FlowPilot v10 Remediation Report

## Scope
Deep production-hardening pass over the v9 source tree. This pass focused on API authorization, pagination correctness, AI provider protocol correctness, outbound HTTP header safety, and production verification invariants.

## Remediations
- Added resource-scoped pagination sort allowlists while preserving the `pageSize` API contract.
- Restricted knowledge-base ingestion to organization owners/admins because it is a cost-bearing external AI mutation.
- Reworked Anthropic tool-call transcript handling to use the provider’s `tool_use` / `tool_result` protocol and OpenAI-compatible multi-tool transcripts without repeated invalid assistant messages.
- Filtered hop-by-hop and connection-authority headers from generic outbound HTTP workflow nodes.
- Reduced the database work of the public health probe by using a bounded existence check rather than an exact count.
- Extended the production verifier with regression checks for the above invariants.

## Verification performed
- `node scripts/verify-production.mjs`: PASS
- Repository JS/MJS syntax checks: PASS
- TypeScript/TSX source transpilation check: PASS for project source parsing
- Unsafe Caddy proxy scan: PASS
- Production placeholder identifier scan: PASS
- Final archive integrity: PASS

## Environment-dependent certification
This sandbox does not contain the repository's installed Bun dependency graph and cannot honestly certify the dependency-backed commands `bun install --frozen-lockfile`, `bun run lint`, `bun run typecheck`, `bun test`, or `bun run build`, nor live Supabase/Redis/provider integrations. Those commands remain mandatory release gates in CI/deployment.

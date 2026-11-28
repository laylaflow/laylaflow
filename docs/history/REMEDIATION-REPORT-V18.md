# LaylaFlow AI — v18 remediation report

This archive continues the v17 source tree and implements organization AI token-budget enforcement for Agent Playground runs.

## New in v18
- Migration `0039_ai_usage_budgets.sql`: organization daily token caps, per-run reservations, transactionally serialized reservations under a budget-row lock, usage summary, and guarded finalization.
- Agent runs reserve the worst-case `maxTokens × maxIterations` before model execution. Budget exhaustion blocks the provider call.
- Owner/admin-only `/api/v1/ai/governance` settings API and AI Governance UI for limit management and current-day usage.
- Regression contract test `43-ai-governance-budget.test.ts` and static production-verifier assertions.
- OpenAPI inventory regenerated: 64 paths / 91 operations.

## Verification performed
- `node scripts/verify-production.mjs`: passed.
- `node scripts/generate-openapi.mjs --check`: passed.
- TypeScript/TSX syntax transpilation: 250 files, zero syntax diagnostics.
- ZIP integrity: checked after packaging.

## Not verified
- Bun test suite (Bun unavailable).
- Dependency-aware semantic TypeScript typecheck and Next.js production build (dependencies/type declarations unavailable).
- Migration execution, SQL function runtime/concurrency behavior, RLS behavior, or live provider calls. No live Supabase connection was used and no migration was applied.

## Remaining material limitations
- This token cap currently applies to Agent Playground runs only, not every AI-backed workflow/RAG/generation route.
- It is token-based rather than provider/model-specific monetary cost accounting.
- Failed or ambiguous runs retain their full reservation until the UTC day rolls over, deliberately failing closed.
- Migration 0039 requires review and application through the normal migration process. The archive is not release-certified until full CI and disposable-database integration tests pass.

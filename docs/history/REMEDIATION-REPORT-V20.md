# FlowPilot AI — v20 remediation report

## Scope

This source-only pass extends migration `0039_ai_usage_budgets.sql` enforcement into AI-powered workflow execution nodes. It does not connect to live Supabase and does not apply migrations.

## Implemented

- `src/services/ai-budget.ts` now provides a bounded estimate for workflow AI node reservations based on serialized prompt/context and maximum output allowance.
- `src/services/execution-engine.ts` reserves organization token budget before invoking `ai_agent`, `openai_completion`, and `rag_query` nodes, including legacy `ai_agent` definitions with `knowledgeBaseId`.
- Budget exhaustion returns `AI_DAILY_BUDGET_EXCEEDED` without invoking the provider. Reservation ledger errors return `AI_BUDGET_UNAVAILABLE` and fail closed.
- Successful execution finalizes against reported token usage when available. Nodes without usage metadata conservatively consume the full reservation. Failed/interrupted operations retain their reservation instead of silently releasing potentially consumed usage.
- Added regression contract checks in `src/__tests__/43-ai-governance-budget.test.ts` and production static-verifier invariants.
- Updated `CTO_AUDIT.md` with this pass and its remaining limitations.

## Verification performed

| Check | Result |
|---|---|
| `node scripts/verify-production.mjs` | Passed |
| `node scripts/generate-openapi.mjs --check` | Passed — 64 paths / 91 operations |
| TypeScript/TSX syntax transpilation | Passed — 250 files, zero syntax diagnostics |
| ZIP integrity | Passed |

## Not verified

- Bun tests (Bun unavailable in this environment).
- Dependency-aware TypeScript semantic checking and Next.js production build (project dependencies/type declarations unavailable).
- Migration execution, PostgreSQL concurrency/locking behavior, RLS, provider calls, and full workflow runtime integration.
- No live Supabase connection was used and no migration was applied.

## Remaining limitations

- This covers `ai_agent`, `openai_completion`, and `rag_query` workflow nodes; provider calls inside custom connectors or other integrations may still bypass the budget ledger.
- Prompt/context token estimates are approximate. Usage metadata is used when available; absent metadata incurs the full reservation. If actual usage exceeds the estimate, post-call accounting can exceed the configured cap because the provider call has already occurred.
- The control is token-based, not model-specific currency accounting; monetary budgets, alerts, and plan entitlements remain outstanding.
- Failed or ambiguous calls retain the full reservation for the UTC day, which can temporarily underutilize a budget.
- Do not treat this archive as release-certified until full CI, semantic typecheck/build, and disposable PostgreSQL integration/concurrency tests pass.

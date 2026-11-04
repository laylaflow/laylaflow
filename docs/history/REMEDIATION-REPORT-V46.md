# FlowPilot AI Remediation Report — v46

## Scope: enforce an explicit node runtime-support contract

### Defect fixed

The node catalog and executor registry were treated as if registration alone meant a node could execute. That is not true for every entry: some nodes are normalized by adapters (`trigger`, `action`, `transform`, `wait`), some are orchestrated by the execution engine (`sub_workflow`, `human_approval`), and some legacy nodes are retained for compatibility but are not executable (`loop`). Without an explicit contract, the canvas/validator could accept a registered type that the runtime cannot run.

### Implementation

- Added `NodeRuntimeSupport` and `getNodeRuntimeSupport()` to `src/lib/node-config.ts`, with one explicit support mode for every catalogued type.
- Updated `src/services/dag-validator.ts` to reject types that are unknown or explicitly registered as non-executable before activation.
- Kept adapter-based legacy normalization explicit and distinguished it from direct executor dispatch.
- Added a regression in `src/__tests__/57-dag-node-type-contract.test.ts` that checks catalog coverage and compares direct-executor entries to the runtime registry, while separately asserting adapter/orchestrated contracts.
- Extended `scripts/verify-production.mjs` to assert every catalogued node has exactly one runtime-support entry and the validator enforces it.
- Updated `CTO_AUDIT.md`.

### Verification performed

- `node scripts/verify-production.mjs`: passed, including the runtime-support contract for all 26 catalog types.
- `node scripts/generate-openapi.mjs --check`: passed (66 paths, 95 operations).
- `node scripts/test-safe-node-retry.cjs`: passed (4 scenarios).
- `node scripts/test-ai-pricing.cjs`: passed (25/25).
- `node scripts/test-ai-invoice-csv.cjs`: passed.
- `node scripts/test-ai-money.cjs`: passed (13 assertions).
- `node scripts/test-ai-request-body.cjs`: passed (4 cases).
- Catalog-to-contract static audit: passed (26 catalog types, no missing or extra entries).

### Unverified release gates

- Bun regression tests and the complete Bun suite were not run because Bun/project dependencies are unavailable in this environment.
- Semantic TypeScript typecheck, ESLint, Next.js production build, PostgreSQL migration/concurrency/crash-recovery tests, and real provider integration tests remain unverified.
- No live Supabase database was connected and no migration was applied.

## Status

This increment makes runtime support explicit and blocks known non-executable node types during validation. It is **not** a production-readiness certification.

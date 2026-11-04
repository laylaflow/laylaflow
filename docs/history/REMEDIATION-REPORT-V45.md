# FlowPilot AI Remediation Report — v45

## Scope: reject unknown workflow node types before activation

### Defect fixed

The DAG validator checked graph shape and configuration for known node types, but did not reject an arbitrary unknown `node.type`. Such a workflow could pass structural validation and only fail later when `execution-engine.ts` looked up the executor and returned `UNKNOWN_NODE_TYPE`. That is a late failure in the workflow lifecycle and can be prevented before activation.

### Implementation

- `src/services/dag-validator.ts` now consults the canonical `getNodeTypeConfig()` catalog and adds a validation error for any node type not registered there.
- Hidden legacy types remain catalogued so the validator can apply explicit compatibility rules; for example, the unsupported legacy `loop` node is still rejected by its existing runtime-specific validation.
- Added `src/__tests__/57-dag-node-type-contract.test.ts` covering an unknown node type, a registered executable node, and the unsupported legacy loop node.
- Added production verifier assertions for the node-type contract.

### Verification performed

- `node scripts/verify-production.mjs`: passed, including new node type contract invariants.
- `node scripts/generate-openapi.mjs --check`: passed (66 paths, 95 operations).
- `node scripts/test-safe-node-retry.cjs`: passed (4 scenarios).
- `node scripts/test-ai-pricing.cjs`: passed (25/25).

### Remaining release gates

- The new Bun regression test was added but could not be executed because Bun/project dependencies are unavailable in this environment.
- Full Bun suite, semantic TypeScript typecheck, ESLint, Next.js production build, PostgreSQL crash/concurrency tests, and real provider integration tests remain unverified.
- No live Supabase database was connected and no migration was applied.

## Status

This increment prevents one class of invalid workflow from reaching runtime; it is **not a production-readiness certification**.

# Local pre-launch verification

FlowPilot's verification environment is disposable and local. These commands do not connect to a hosted Supabase project, do not apply remote migrations, and do not deploy the application.

## Prerequisites

- Docker Engine/Desktop running.
- Supabase CLI available on PATH.
- Bun 1.3.4 and Node.js available on PATH.
- PostgreSQL client tools (psql) available on PATH.
- Project dependencies installed with bun install --frozen-lockfile.
- A POSIX shell (bash) for the execution-lease concurrency test. On Windows, use WSL2 with Docker Desktop integration.

The local Supabase project ID is deliberately fixed to flowpilot-ai-local. The test runners refuse to run against another configured project and refuse to reset a local Supabase stack that is already running.

## SQL and migration tests

Run:

~~~sh
bun run test:db
~~~

This command:

1. Checks migration filename/version uniqueness.
2. Confirms Docker, Supabase CLI and psql are available.
3. Starts the dedicated local Supabase stack.
4. Verifies the Supabase API URL is loopback-only.
5. Resets the local database and applies every repository migration.
6. Runs provider invoice reconciliation, request-level invoice matching, organization pricing-profile, stale execution recovery, AI model policy, MCP and agent SQL tests.
7. Runs execution-lease concurrency tests.
8. Stops the disposable Supabase stack, including when a test fails.

The two AI accounting SQL tests are 0063_ai_invoice_match_classification.sql and 0064_ai_organization_pricing_profiles.sql. The legacy provider invoice reconciliation test 0043_ai_provider_invoice_reconciliation.sql also runs.

## Authenticated runtime tests

Run:

~~~sh
bun run test:runtime:local
~~~

This command:

1. Runs focused provider import, pricing-profile, cache-attribution and usage-scope tests plus local health-monitor tests.
2. Starts the dedicated local Supabase stack, resets its database and starts a uniquely named disposable Redis container.
3. Builds the production Next.js application and worker using local-only configuration.
4. Starts the application and worker.
5. Uses a loopback-only instrumented fake AI provider; it does not call OpenAI, Anthropic or another paid provider.
6. Creates temporary local owner/member test accounts.
7. Runs the authenticated runtime E2E suite covering workflow execution, replay safety, branching, duplicate events, nested workflows, cancellation, worker restart/recovery, provider budget reservation/settlement, and multi-user collaboration.
8. Stops the worker, application, Redis container and local Supabase stack.

Application and worker logs are retained in the temporary directory printed on failure.

## Combined Phase 1 local run

Run both suites sequentially:

~~~sh
bun run test:phase1:local
~~~

To include authenticated browser collaboration and canvas E2E in the same disposable local runtime, install Playwright and Chromium first:

~~~sh
npm install --global playwright@1.56.1
playwright install chromium
~~~

Then run:

~~~sh
bun run test:runtime:browser:local
~~~

For one command that runs SQL, runtime and browser verification sequentially:

~~~sh
bun run test:phase1:browser:local
~~~

This runs the API runtime suite first and the browser suite before the local services are torn down. The standard test:runtime:local command does not claim browser E2E coverage.

## Important boundaries

- Do not add hosted Supabase credentials to these commands.
- Do not use supabase link, supabase db push, --remote, production URLs or production secrets.
- The SQL runner refuses an already-running local Supabase stack because db reset is destructive to that local database.
- The runtime runner uses random test users, a disposable Redis container and a fake loopback AI provider.
- These tests establish software behavior only. They cannot verify actual provider exports, invoices, negotiated contracts, regional processing configuration or third-party billing statements.
- A test is complete only after the command actually executes and exits successfully. Authored tests and a successful static review are not runtime verification.
- The authenticated API runtime suite also creates a scoped organization pricing profile through the owner API, verifies effective-dated RPC selection and missing-scope fail-closed behavior, imports a synthetic local invoice line through the invoice API, and checks exact request-level reconciliation against the instrumented provider request ID.
- The runtime E2E now invokes the actual reserveAiRunBudget/finalizeAiRunBudget service functions against local PostgreSQL: one completed run must persist the exact negotiated profile version and cost, while a second run with missing required scope must retain usage but persist no estimated cost.
- The authenticated API runtime suite imports synthetic, clearly labelled fixtures through all four native formats: OpenAI Cost CSV, OpenAI Costs API JSON, flattened Anthropic Analytics Cost JSON, and legacy bucketed Anthropic Cost JSON. Each import checks an independently supplied export total and confirms aggregate charges remain unallocated rather than being assigned invented request IDs.
- The runtime suite also imports a synthetic AWS Bedrock normalized billing statement containing usage, fee, tax, discount, credit, refund and adjustment rows. It verifies the exact signed net subtotal and that all seven lines remain unallocated; this validates the generic normalized format, not a real AWS-native export.


### 2026-11-08 — Native AWS Bedrock Cost and Usage Report support
- [x] Added AWS legacy CUR slash-delimited and CUR 2.0 snake_case CSV adapters restricted to Amazon Bedrock product rows; non-Bedrock AWS services are excluded from the AI cost ledger.
- [x] Maps AWS `lineItem/UnblendedCost` in USD to integer micro-USD with decimal precision up to 12 places and deterministic half-up rounding; preserves signed usage, fees, taxes, discounts, credits, refunds and Savings Plan negations/adjustments.
- [x] Retains AWS account, region, usage type, operation, resource, availability-zone, reservation and Savings Plan dimensions when present. No provider request IDs are fabricated; lines remain unallocated until an exact request ID exists.
- [x] Exposed `AWS Cost and Usage Report CSV (Bedrock only)` in AI Governance and added mapper plus authenticated runtime fixtures with exact signed net subtotal assertions.
- [ ] Execute the AWS CUR mapper and runtime API tests locally; authored fixtures are not a passing test result.
- [ ] Validate the adapter against a sanitized real AWS CUR export and the corresponding AWS invoice, including the correct CUR version, billing dimensions, taxes/credits and any separately billed Bedrock fees. Confirm the account's actual CUR cost basis before relying on reconciliation.

### 2026-11-08 — AWS CUR malformed-boundary rejection coverage
- [x] Hardened the Bedrock CUR mapper so an omitted usage start/end may use the validated billing-period boundary, but a supplied malformed usage timestamp is rejected instead of silently falling back.
- [x] Added mapper regressions for malformed usage start/end timestamps and the legitimate omitted-boundary fallback.
- [x] Added authenticated local runtime API cases for malformed legacy CUR usage boundaries and an assertion that rejected invoice IDs persist zero invoice lines.
- [ ] Execute the mapper and authenticated runtime tests in the disposable local environment; these tests are authored, not yet passing evidence.
- Changed files: `src/lib/ai-provider-export-mappers.ts`, `src/__tests__/46-ai-invoice-reconciliation.test.ts`, `scripts/e2e-smoke.mjs`.
- [x] Tightened the AWS CUR service filter to the exact `AmazonBedrock` product code; unrelated product codes that merely contain the word “Bedrock” are excluded. Added a mixed-row mapper regression.
- The authenticated runtime pricing-profile scenario also attempts to create a second profile with a later start but an overlapping open-ended interval; the API must reject it with the overlap validation error.
- Before starting disposable services, the runtime runner executes `bun run test:ai-cost-accounting` (the dedicated `src/__tests__/45-ai-cost-accounting.test.ts` suite), `bun run test:ai-invoice-reconciliation`, and the local health-monitor tests. This ensures pricing arithmetic, cache accounting and budget reservation/finalization unit coverage are not omitted from the Phase 1 runtime command.
- The same preflight also runs the standalone Node-based `scripts/test-ai-pricing.cjs` and `scripts/test-ai-invoice-csv.cjs` checks, in addition to the Bun AI cost-accounting and invoice reconciliation suites. This keeps the pure pricing calculator/model compatibility and normalized CSV parser independently exercised in the local Phase 1 command.

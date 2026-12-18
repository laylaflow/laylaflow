# LaylaFlow

LaylaFlow is a multi-tenant, AI-native workflow automation platform. You build workflows on a visual canvas, trigger them by webhook, schedule or manually, and run them on a durable queue with per-step persistence, human approvals, AI agents and a knowledge base (RAG).

> **Status:** under active development. The core engine is implemented and passes its automated checks, but authenticated browser E2E, staging and live-database verification have not been run. See [Project status](#project-status) before treating anything as production-proven.

## Features

- **Visual workflow editor** — drag-and-drop canvas with undo/redo, multi-select, copy/paste and auto-layout.
- **Durable execution** — BullMQ/Redis queue, execution leases, checkpoints, stale-execution recovery and replay of recorded executions with step-by-step inspection.
- **Node types** — trigger (manual, webhook, schedule), action, condition, router, loop, iterator, aggregator, merge, wait/delay, sub-workflow, transform, mapper, formula, set variable, code (sandboxed evaluator), HTTP request, human approval, AI agent, OpenAI completion, RAG query, and custom connectors.
- **Integrations** — Slack, Gmail, Google Sheets, GitHub, Notion, Airtable, HubSpot, Salesforce, Stripe, Twilio, SendGrid, S3 and a generic HTTP client, plus a connector SDK for custom connectors. OAuth flows and encrypted credential storage are built in.
- **AI** — AI agents with a governed tool broker and proposal/approval lifecycle, workflow draft generation, workflow explanation and execution diagnosis, a knowledge base with embeddings, and AI cost accounting in exact integer micro-USD with budgets and invoice reconciliation.
- **Enterprise controls** — organizations and roles, approval inbox, audit logs, API tokens with scopes, rate limiting, webhook signature verification with replay protection, and a guardian kill switch that automatically pauses an organization's new executions on an AI cost spike or error burst (thresholds tunable per org, manual re-enable always wins and is audited).
- **Automation Marketplace** — publish workflow listings (Free or one-time NGN/USD) with a deterministic secret sanitizer, SHA-256-stamped immutable version snapshots, idempotent Paystack/Stripe checkout, an append-only creator earnings ledger (15% platform fee) and 1-click install with a guided credential-setup checklist.
- **Virtual Office** — organization-scoped realtime collaboration workspace.
- **API** — REST API under `/api/v1`, with a generated OpenAPI document served at `/api/v1/docs`.

## Architecture

| Piece | Technology |
|---|---|
| Web app and API | Next.js 16 (App Router), React, Tailwind CSS, shadcn/ui, Zustand |
| Canvas | React Flow–based editor in `src/components/canvas` |
| Database and auth | Supabase (Postgres, Auth, Realtime); schema lives in `supabase/migrations` |
| Queue and worker | BullMQ on Redis; worker entry point `src/worker.ts` |
| Runtime and package manager | Bun |
| Reverse proxy (bundled) | Caddy (`Caddyfile`) |

Production runs two processes: the Next.js standalone server and an execution worker. Workflow execution requires the worker, and production startup fails if `REDIS_URL` is missing.

### Repository layout

```
src/
  app/            Next.js pages and the /api routes (api/v1/*, api/webhooks)
  components/     UI, grouped by area (canvas, executions, agents, approvals, ...)
  services/       Execution engine, queue, worker, DAG validation, AI orchestration,
                  budgets and pricing, RAG, connectors, webhooks, credential vault
  lib/            Shared helpers: env, db clients, validation, money, redaction, URL safety
  __tests__/      Bun test suite
  worker.ts       Execution worker entry point
supabase/         Migrations (261, applied in filename order) and SQL integration tests
scripts/          Verification, E2E, OpenAPI generation, monitoring
docs/             Implementation status, phase notes, audit history
.github/          CI and production-monitoring workflows
.zscripts/        Build and start scripts for single-process platforms
```

## Getting started

### Prerequisites

- [Bun](https://bun.sh) (production docs pin 1.3.4)
- A Supabase project (or the Supabase CLI for a local one)
- Redis (optional in development; required in production)

### Setup

```bash
bun install --frozen-lockfile
cp .env.example .env.local     # then fill in the required values
supabase db push               # apply migrations in order
bun run dev                    # http://localhost:3000
bun run worker                 # in a second terminal, if using Redis
```

Without `REDIS_URL`, development falls back to an in-memory queue and rate limiter. That fallback is rejected in production.

### Environment variables

Required:

| Variable | Purpose |
|---|---|
| `NEXT_PUBLIC_SUPABASE_URL` | Supabase project URL |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | Supabase anon key (browser-safe) |
| `SUPABASE_SERVICE_ROLE_KEY` | Server-only service role key |
| `CREDENTIAL_ENCRYPTION_KEY` | 32-byte hex key for AES-256-GCM credential encryption (`openssl rand -hex 32`) |

Common optional settings: `REDIS_URL`, `NEXT_PUBLIC_APP_URL`, `OPENAI_API_KEY` (needed for RAG and the default AI provider), `ANTHROPIC_API_KEY`, `GEMINI_API_KEY`, `EXECUTION_WORKER_CONCURRENCY`, `RATE_LIMIT_PER_MIN`, `TRUSTED_PROXY_HOPS`, `WEBHOOK_REQUIRE_TIMESTAMP`, `LAYLAFLOW_SANDBOX_WORKER`, `ALLOW_PLATFORM_ENV_CREDENTIALS`. See [`.env.example`](.env.example) for the full list and comments.

`ALLOW_PLATFORM_ENV_CREDENTIALS` should stay `false` for multi-tenant deployments so workflow nodes only use each tenant's own credentials.

## Scripts

| Command | What it does |
|---|---|
| `bun run dev` | Start the dev server on port 3000 |
| `bun run build` | Build Next.js (standalone) and bundle the worker |
| `bun run start` | Run the production server |
| `bun run worker` | Run the execution worker |
| `bun run lint` / `bun run typecheck` | ESLint / TypeScript |
| `bun test` | Run the Bun test suite |
| `bun run ci` | Full local CI gate (production checks, lint, typecheck, all test scripts, tests, build) |
| `bun run test:db` | Reset a local Supabase and run SQL integration and lease-concurrency tests |
| `bun run verifyProduction` | Static production-invariant checks |
| `bun run e2e` | Smoke test against a deployed instance |
| `bun run openapi:generate` / `openapi:check` | Regenerate / verify the OpenAPI document |

## Deployment

See [PRODUCTION.md](PRODUCTION.md) for the required runtime, migration order, verification gate and security model, and [WORKER.md](WORKER.md) for running the worker. In short:

1. Apply every migration in `supabase/migrations/` in filename order before serving traffic.
2. Run the web server and one or more worker replicas with the same `REDIS_URL`.
3. Set the required environment variables, including `REDIS_URL`.

For single-process platforms, `.zscripts/start.sh` starts one worker alongside the web server.

## Project status

Verified in this repository on 2026-12-18 (Bun 1.3.14, Node 24):

- `verifyProduction`, `lint` (0 errors, 183 warnings), `typecheck`, the route-guard check (286 routes), the OpenAPI inventory check (284 paths / 410 operations), the template runtime check (215 templates, 0 findings) and `bun test` (8,632 tests across 722 files) pass. The 64 `bun test` failures in this sandbox are connector-contract and database-integration tests that need live provider credentials or a provisioned database; the same 64 fail on main without local changes, so they are environment gaps, not regressions.
- `bun run build` last compiled cleanly on 2026-11-05; the build needs network access to Google Fonts (see Known issues).

Not yet verified: authenticated multi-user browser E2E, production smoke checks, staging, and any live Supabase migration. CI skips those steps when the E2E secrets are not configured.

[`docs/IMPLEMENTATION_STATUS.md`](docs/IMPLEMENTATION_STATUS.md) is the working reference for the five expansion phases (core engine, advanced automation, advanced AI, enterprise, ecosystem) and records what is complete, partial or unverified. Earlier audit and remediation reports are in [`docs/history`](docs/history).

### Phase 4 — Enterprise expansion: COMPLETE

Phase 4 (enterprise expansion) is complete. All 7 work packages —
organization lifecycle, tenant isolation, authorization, approvals,
audit, Virtual Office collaboration, and offboarding — are
implemented and committed to `main`. See
[`docs/PHASE_4_ENTERPRISE.md`](docs/PHASE_4_ENTERPRISE.md) for the
full completion report.

In addition to the 7 original work packages, the following
production-readiness items were implemented as part of Phase 4:

- **Paystack billing** — Free/Pro/Enterprise subscriptions, plan-limits
  enforcement, webhook handler, billing dashboard UI.
- **SSO** — passwordless magic links + OAuth (Google, GitHub, Microsoft)
  via Supabase's built-in auth.
- **Data encryption at rest** — generalized AES-256-GCM encryption
  service for sensitive JSONB columns + encryption-status endpoint.
- **Audit log chaining** — SHA-256 hash-chained audit logs for SOC 2
  tamper-evident logging.
- **Execution retention** — 90-day default retention sweep (every 6h).
- **Feature flags** — per-org flags with 60s cache (11 flags).
- **GDPR compliance** — data export (JSON download) + erasure
  (anonymize + delete) endpoints.
- **Load tests** — k6 scripts for API throughput, webhook ingress, and
  Paystack webhook. Playwright canvas performance test.
- **Worker shutdown timeout** — 10s force-exit on SIGTERM.
- **Prometheus metrics** — `/api/v1/metrics` scrape endpoint.

### Canvas and Office expansion (39 commits)

LaylaFlow's canvas and Virtual Office have been expanded with 29
additional features:

- ⌘K command palette, per-node AI $/run cost, on-canvas execution
  status, failure simulator, sketch-to-workflow AI, Figma-style
  co-editing, typed ports + mismatch detection, visual PR review,
  auto-diagnostic flow correction (deterministic + AI), inline node
  editor, smart next-node suggestions, edge schema hover preview,
  walk-over co-editing, onboarding tour, workflow doctor, premium
  welcome modal, 215 workflow templates (195 premium, 20 starter), desk health/
  activity/mini-map, and more.

### Phase 5 — Ecosystem expansion: COMPLETE

Phase 5 (ecosystem expansion) is complete. All 6 work packages —
connector marketplace, developer SDK, extension security, package
integrity, publisher lifecycle, and supply-chain operations — are
implemented and committed to `main`. See
[`docs/PHASE_5_ECOSYSTEM.md`](docs/PHASE_5_ECOSYSTEM.md) for the
full completion report.

Key additions:
- **Connector marketplace** — submit, review, publish, browse, install
  lifecycle for org-owned custom connectors. 5 new API routes +
  migration 0097.
- **TypeScript SDK** — zero-dependency typed client with 8 resource
  namespaces (workflows, executions, credentials, billing, feature
  flags, marketplace, health, profile). Configurable timeout.
- **Extension security** — manifest validation blocking SSRF (internal
  URLs), secret exfiltration (suspicious field names), invalid auth
  types, and non-HTTPS base URLs. Semantic versioning enforcement.
- **213 built-in connectors** (airtable, freshdesk, github, gmail,
  google-calendar, google-sheets, helpscout, hubspot, notion, openai,
  s3, salesforce, sendgrid, slack, stripe, twilio, zendesk, paystack,
  flutterwave, mpesa, quickbooks, xero, jira, linear, zoom, shopify
  and more). The full capability matrix is generated into
  [`docs/CONNECTOR_MATRIX.md`](docs/CONNECTOR_MATRIX.md) and conformance-tested.

### Known issues

- `src/app/layout.tsx` loads Geist and Geist Mono through `next/font/google`, so `bun run build` needs network access to Google Fonts. Self-hosting the fonts with `next/font/local` would make builds hermetic.
- `bun.lock` pins package tarballs to `registry.npmjs.com`. Environments that only allow `registry.npmjs.org` cannot run `bun install --frozen-lockfile` as-is.
- `package.json` still carries the template name `nextjs_tailwind_shadcn_ts`.
- ESLint reports 181 warnings, mostly unused variables.

## Security

Authorization uses the live `organization_members` row for the user's organization, not JWT metadata. RLS stays enabled as defense in depth, direct table privileges are revoked for client roles, and sensitive RPCs are service-role only. Credentials are encrypted at rest, outbound requests go through URL-safety checks, and mutating API calls are audit-logged. Report vulnerabilities privately to the maintainers rather than opening a public issue.

## License

LaylaFlow is proprietary software. The source in this repository is published under the [LaylaFlow Public Source License](LICENSE) for viewing, inspecting and evaluating only.

You may **view** the code here on GitHub. You may **not** download, clone, copy, modify, redistribute or — above all — **run** it, in whole or in part, for any purpose, without a separate written license. Forks made through GitHub's interface exist for viewing only. Contributions are accepted under the license's contribution clause: by opening a pull request you grant the copyright holder full rights to the contribution.

To license LaylaFlow for installation or operation (commercial or otherwise), contact the copyright holder: GitHub user [@jyinka66](https://github.com/jyinka66).

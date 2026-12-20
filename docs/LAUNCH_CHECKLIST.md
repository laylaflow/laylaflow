# Launch checklist

A list to work through top to bottom before real customers use LaylaFlow. Updated 2026-12-17 after a read-only production readiness audit. Supabase reports the `laylaflow` project active/healthy; the Render service is running but the current `main` commit is not deployed because the workspace has exhausted build-pipeline minutes. Payments, webhook delivery, schedules, backups, restore, and several provider flows still need live evidence. See [Production Readiness Audit — 2026-12-17](./PRODUCTION_READINESS_AUDIT_2026-12-17.md) for current infrastructure and migration findings. Do not treat this checklist as a release certification.

## 1. Database (Supabase)

- [x] Create the Supabase project (done: `laylaflow`, eu-west-1). Note the project URL, the anon key and the service role key.
- [ ] Reconcile migration lineage before the next hosted schema change. The live project reports 277 migration-history records through `agent_proposal_edit`; the current repository has 249 SQL migration files. All current repository migration names were found in live history, but 28 older history records do not have matching files in the current repository (some are historical renames/retirements). Review and document those mappings, then compare a clean disposable reset with hosted schema. Do not blindly run `supabase db push`, repair migration history, or reset production.
- [ ] **If your database already ran 0078 before today:** run `select data_type from information_schema.columns where table_name='mcp_run_requests' and column_name='api_token_id'`. If it says `text`, stop and tell the team before going further.
- [ ] Confirm the vector extension is on (migration 0001 creates it in the `extensions` schema).
- [ ] Run the SQL tests in `supabase/tests/` against the migrated database (`bun run test:db`, or `scripts/test-sql-ci.sh`). Two (0069 and 0091) failed on a stand-in database and have not been confirmed either way.

## 2. Settings (host environment, never the repo)

Required to start:
- [ ] `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`
- [ ] `CREDENTIAL_ENCRYPTION_KEY` (run `openssl rand -hex 32`). Store it somewhere safe: losing it makes every saved credential unreadable.
- [ ] `REDIS_URL` (production refuses to start without it)
- [ ] `NEXT_PUBLIC_APP_URL`, the public address, with no trailing slash
- [ ] `TRUSTED_PROXY_HOPS` set to the number of proxies in front of the app (1 with the bundled Caddy)

Needed for features you will switch on:
- [ ] AI: connect a project-scoped provider key in Settings -> Credentials. Server-managed `OPENAI_API_KEY` / `ANTHROPIC_API_KEY` / `GEMINI_API_KEY` fallbacks are used only when `ALLOW_PLATFORM_ENV_CREDENTIALS=true`; keep it `false` for a multi-customer service. A configured local AI endpoint is an explicit self-hosted alternative.
- [ ] Billing: see section 4.
- [ ] Email digests: `RESEND_API_KEY` and `NOTIFICATION_FROM_EMAIL` (both, or nothing is sent).
- [ ] Backups: `BACKUP_ENABLED=true` plus `BACKUP_S3_BUCKET`, `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`, `AWS_REGION` (or the GitHub destination).
- [ ] Google, Slack, GitHub connections: client IDs and secrets as listed in `docs/LIVE_TRIAL.md`.
- [ ] Optional safety caps: `EXECUTION_ORG_MAX_RUNNING`, `EXEC_RATE_LIMIT_PER_MIN`, `EXECUTION_RETENTION_DAYS`.

The full list with explanations is `.env.example`.

## 3. Run it

- [ ] Build: `bun run build`.
- [ ] Start the web server (`bun run start`) **and** at least one worker (`bun run worker`). Without a worker, runs are queued and never executed.
- [ ] Put the bundled Caddy (or your own HTTPS proxy) in front.
- [ ] `GET /api/v1/health` answers `healthy`.
- [ ] Set up the health monitor: run `scripts/monitor-health.mjs` on a schedule (every few minutes) with `APP_HEALTH_URL` and `ALERT_WEBHOOK_URL`.

## 4. Register addresses with each provider

Replace `APP` with your `NEXT_PUBLIC_APP_URL`.

| Provider | Address to register | Notes |
| --- | --- | --- |
| Paystack | `APP/api/v1/billing/paystack/webhook` | Dashboard, Settings, API Keys and Webhooks. Create Pro and Enterprise plans in USD (Pro 2000, Enterprise 20000 in the smallest unit) and set the two plan codes. |
| Flutterwave | `APP/api/v1/billing/flutterwave/webhook` | Set the secret hash in the dashboard to the same value as `FLUTTERWAVE_SECRET_HASH`. Set `FLUTTERWAVE_PRO_AMOUNT` and `FLUTTERWAVE_ENTERPRISE_AMOUNT` (KES): they are also the price a payment must cover. |
| Stripe | `APP/api/v1/billing/stripe/webhook` | Add the endpoint in the Stripe dashboard for `checkout.session.completed` and `checkout.session.async_payment_succeeded`; set `STRIPE_WEBHOOK_SECRET` to its signing secret, `STRIPE_SECRET_KEY`, and `STRIPE_PRO_PRICES` / `STRIPE_ENTERPRISE_PRICES` (minor units per currency, e.g. `{"USD":2000,"EUR":1900}`): they are also the price a payment must cover. Card payments stay off (503) until the key and a price are set. |
| M-Pesa | `APP/api/v1/billing/mpesa/callback` | Needs the consumer key and secret, shortcode, passkey and amounts. |
| Google, Slack, GitHub | `APP/api/v1/oauth/callback` | Must match exactly, including `https`. |
| MCP OAuth | `APP/api/v1/mcp-oauth/callback` | Only if you use MCP servers that sign in with OAuth. |

## 5. Prove it (things only a live run can show)

- [x] Sign up a new account, create an organization, build a workflow, run it, and see the run finish. (live: 6 organizations, 15 workflows, 6 completed executions)
- [ ] Webhook: send a signed request to a webhook workflow (`x-webhook-timestamp` and signature are required by default).
- [ ] Form: switch on "Public form" on a Webhook Trigger step, open `APP/f/<path>` in a private window (not signed in), submit it, and see a run start. Submit it with a missing required field and with a made-up choice and see both refused.
- [ ] Kill switch: with a test organization, set `execution_enabled` to false via `/api/v1/feature-flags`, confirm a manual run is refused with 403 and a webhook with 503, then set it back to true.
- [ ] **Paystack payment:** pay with a Paystack test card for Pro. The plan changes to Pro. Then confirm that paying less than the plan price does not upgrade the plan.
- [ ] **Flutterwave payment:** one test payment, same two checks.
- [ ] **M-Pesa payment:** one test payment.
- [ ] Break the plan save on purpose (for example, a wrong service role key on the webhook server) and confirm the provider shows the webhook as failed and **retries** it; when fixed, the retry grants the plan.
- [x] Audit chain (live: 110 of 110 rows chained): `GET /api/v1/organizations/<id>/audit-chain` reports an intact chain after a few actions.
- [ ] Backup: with `BACKUP_ENABLED=true`, wait for one sweep and see the files in the bucket. Old backups are deleted after `BACKUP_RETENTION_DAYS` (default 30; S3 only). Check that the newest backup of each organization is still there after a cleanup.
- [ ] Run the live trial in `docs/LIVE_TRIAL.md` (Google, Slack, AI).

## 6. Before you tell customers

- [ ] The ten most common failure paths show a readable message (no stack traces): wrong password, expired invite, over the plan limit, a failing step.
- [ ] Billing page, upgrade, and downgrade work end to end.
- [ ] Someone other than the builder can find the kill switch, the health monitor alerts and the backup bucket.
- [ ] `docs/IMPLEMENTATION_STATUS.md` lists no step you rely on as "not done".

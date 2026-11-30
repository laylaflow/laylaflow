# Post-migration go-live: deploy, worker, and the Office golden path

Run this after applying migrations 0184-0198 to a Supabase project (the rebuilt
Virtual Office schema, the durable run queue, and the approval revision loop).
It exists so the steps are executed the same way every time — a deployment is
not done until the golden path below has been walked in a real browser.

## 1. Verify the migration ledger

```bash
supabase migration list
```

Expect no drift: every file in `supabase/migrations/` (0001 through 0198) is
recorded remotely. If a stale `0196_approval_rejected_resume` appears (the
brief pre-rename state), repair it first:

```bash
supabase migration repair --status reverted 0196_approval_rejected_resume
supabase db push
```

## 2. Deploy the build, then start the worker

Migrations ship before the app: the route layer calls the 7-argument
`resolve_human_approval` (0198) and the runs table carries the queue columns
(0196). Old app + new DB is safe; new app + old DB is not.

```bash
bun run ci        # gates: verifyProduction, check:routes, lint, typecheck, bun test, build
bun run start     # web app (node .next/standalone/server.js)
```

The worker is not optional anymore. Migration 0196 made Office runs durable:
a run is saved as `queued`, and only the worker claims and executes it. The
worker also fires schedule-trigger occurrences (0193) and reconciles leftover
runs after a restart. It refuses to start without `REDIS_URL`.

```bash
REDIS_URL=redis://... bun run worker   # src/worker.ts
```

A run stuck on `queued` forever means the worker is down — check it before
anything else.

## 3. Environment smoke checks

- **0197 hardening:** `match_knowledge_base*` RPCs are service-role only.
  Browser console calls to `/rest/v1/rpc/match_knowledge_base` must get
  permission-denied; the app's own knowledge-base search (server-side) must
  still return results.
- **0194 intake dedupe:** delivering the same office intake event twice (same
  `Idempotency-Key`/event id, or identical body) starts ONE run.
- **0195 app requests:** a picker search with no results can still record an
  app request.

## 4. The Office golden path (browser)

Walk this end to end with a real login:

1. Sign in, open **Virtual Office** from the sidebar.
2. Hire an agent into a desk with the quick-hire presets (Maya / Rio / Sana /
   Dex per role slot; the guardrail pill also opens the hire dialog).
3. Seat the agent at the desk.
4. Trigger a **test run** (manual payload) on a graph with at least one
   approval node.
5. Watch the hallway packet walk its path (`#office-packet-stage-path`,
   ~3.2s per hop) as the run advances desk to desk.
6. When the run reaches the approval desk (DESK-05), the **Sign-off Required**
   badge shows on the floor and in the blueprint header.
7. Approve at the executive desk: the run resumes and completes.
8. Revision loop (0198): draw a `rejected` edge from the approval node, reject
   with feedback — the run resumes along that edge with the feedback injected
   (`{{ approve.response.feedback }}`), up to `maxIterations` (default 3),
   then stops terminal.

## 5. API-level smoke (optional but cheap)

`scripts/e2e-smoke.mjs` exercises the platform golden path (two tenants,
auth, workflow publish, webhook runs, approvals) against a real project:

```bash
E2E_BASE_URL=... E2E_EMAIL=... E2E_PASSWORD=... \
E2E_SECOND_EMAIL=... E2E_SECOND_PASSWORD=... \
E2E_SUPABASE_URL=... E2E_SUPABASE_ANON_KEY=... \
bun run e2e
```

With `E2E_LOCAL_BOOTSTRAP=1` it also needs `E2E_SERVICE_ROLE_KEY` and
registers the second user through the service-role client.

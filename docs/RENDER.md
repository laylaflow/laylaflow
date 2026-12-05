# Moving LaylaFlow to Render

`render.yaml` at the repo root defines three things: `laylaflow-web`, `laylaflow-worker` and `laylaflow-redis`.
It uses the existing `Dockerfile` (web runs `node server.js`, worker runs `bun worker.js`).
Supabase stays where it is, so no data moves.

## Steps

1. In Render, choose New, Blueprint, connect `jyinka66/laylaflow`, branch `main`. Render reads `render.yaml`.
2. Fill every variable it asks for, on both the web service and the worker:
   - `NEXT_PUBLIC_*` values first. They are baked into the browser bundle at build time.
   - `SUPABASE_SERVICE_ROLE_KEY`, `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`: same Supabase project as now.
   - `CREDENTIAL_ENCRYPTION_KEY` and `DATA_ENCRYPTION_KEY`: the SAME values as today. A different value makes stored
     connections and sealed run data unreadable. Keep a copy of both somewhere safe before anything else.
   - `RESEND_API_KEY`, `NOTIFICATION_FROM_EMAIL`, `NEXT_PUBLIC_APP_URL` on the worker too (approval emails).
   - Leave a variable empty only if it is not used today.
3. `REDIS_URL` is wired automatically to `laylaflow-redis` (private network, keys never evicted).
4. Deploy. Check `/api/v1/live` returns 200 on the web service and the worker logs show it started.
5. Point the Supabase auth redirect URLs and any Meta, Paystack or Resend webhook addresses at the new web URL.
6. Only after the new site works: set the domain and DNS, then retire the old Railway services.

## Notes

- Deploys wait for CI (`autoDeployTrigger: checksPass`), so a failing build does not go live.
- The Key Value store has no public access. If you later need to inspect it, add your IP to `ipAllowList`.
- Migrations are already applied on the live Supabase project. Nothing here runs them.
- Plan sizes (`standard` for web and worker, `starter` for Redis) are a starting point. Change them in `render.yaml`.

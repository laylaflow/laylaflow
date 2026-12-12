# Regions and data residency: where LaylaFlow runs today, and what real multi-region needs

## Today (checked 2026-12-12 against Render and Supabase)
| Part | Where | Notes |
|---|---|---|
| App (Next.js, Docker) | Render **Virginia** (US East), 1 instance, **free plan** | Free instances sleep when idle, so the first request after a quiet period is slow. Region cannot be changed on an existing Render service. |
| Database, auth, storage | Supabase **eu-west-1 (Ireland)** | All customer data is stored here. |
| Redis / worker | None deployed | Rate limits and background sweeps run in-process on the one instance. |

**Consequence:** the app and its database are on opposite sides of the Atlantic, so every database call from a request crosses it (typically around 70-90 ms each way-and-back between US East and Ireland; not measured here). Pages that make several calls pay that several times. This is the single most effective speed fix available, and it needs no new feature.

## Cheap, real improvements (no multi-region needed)
1. **Put the app next to the data:** create the Render service in **Frankfurt** (closest Render region to Ireland), copy the environment variables, point the domain at it, then delete the Virginia one. Needs a short cut-over; the database does not move. Requires the owner's go-ahead because it replaces the production service and the URL `laylaflow.onrender.com` changes unless a custom domain is used.
2. **Paid plan, 1+ instance always on:** removes cold starts. Required before promising any uptime to customers.
3. Add a worker + Redis (already supported by the code) so rate limits are shared and background jobs survive restarts.

## What "multi-region" would actually mean
Choosing a region per customer (data residency) is not a setting you can flip in this codebase:
- **Separate Supabase project per region** (e.g. eu-west-1 and an African or US region). A project is the unit of residency; one project cannot hold some organizations' rows in another country.
- **A routing layer** that decides, from the signed-in user or the organization, which project to talk to. Today one Supabase client is created from one URL in `src/lib/db.ts`, and sign-in, API tokens, webhooks, SCIM, and the `claim_execution` queue all assume one database. Each of those needs the region resolved first (for webhooks and API tokens, from the token or URL, before any lookup).
- **A directory** that maps email/org to region so a user who signs in at the wrong regional URL is sent to the right one, without ever storing the other region's data.
- **Per-region app deployments** (or one deployment with per-request clients) and per-region secrets, backups and migrations (migrations would be applied to every project, in order).
- Third parties (AI model providers, Stripe, e-mail) also receive data; residency promises must cover them or say they do not.

This is a multi-week architecture project, not an incremental commit, and it should be built when a specific customer needs a specific region. A column such as `organizations.data_region` with nothing enforcing it would be a false promise, so none was added.

## What can be said truthfully today
Customer data is stored in the EU (Ireland). The app servers run in the US East region and process that data in transit. There is no choice of region per customer.

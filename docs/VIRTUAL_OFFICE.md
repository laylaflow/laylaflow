# Virtual Office collaboration

## Architecture

The Virtual Office is a separate organization-scoped spatial workspace. It does not add spatial desks to the executable workflow node schema or workflow DAG.

- `virtual_offices` stores one durable office per organization.
- `virtual_office_desks` stores each active member's desk, grid position, optional workflow assignment, and optimistic revision.
- `ensure_virtual_office_desks` provisions missing desks while holding the office row lock, so concurrent first visits cannot allocate the same grid cell.
- `update_virtual_office_desk` locks only the desk being edited, validates organization ownership of assigned workflows, rejects stale revisions, and relies on a unique grid-cell constraint to reject collisions. Different desks can update concurrently without an office-wide write lock.
- API routes derive organization identity from the authenticated request context. Browser clients do not receive direct table CRUD grants.
- Supabase Realtime private channels use the `virtual-office:<org-id>` topic. RLS on `realtime.messages` checks current active organization membership. Presence, cursor positions, and drag previews are ephemeral; desk placement remains database-backed.

## Workflow canvas collaboration

The existing workflow canvas remains the automation graph and continues to use its existing save/version API. Node drag previews are broadcast over the organization private channel. A committed remote drag is applied to the other open canvas draft and marked dirty; saving remains an explicit action and continues through the existing workflow versioning path.

The Virtual Office desk assignment provides a direct route back to the assigned workflow canvas. A virtual desk is never interpreted as an executable workflow node.

## Apply and verify

1. Apply the new migration `0053_virtual_office_workspace.sql` through the normal Supabase migration pipeline.
2. Deploy the Next.js application containing the new `/api/v1/virtual-office` endpoints.
3. Ensure the browser build has the existing `NEXT_PUBLIC_SUPABASE_URL` and `NEXT_PUBLIC_SUPABASE_ANON_KEY` settings. The authenticated access token is supplied to the Realtime client from the existing in-memory session.
4. Run `bun test`, `bun run typecheck`, `bun run lint`, `bun run build`, and the disposable Supabase integration workflow.

No migration is applied to a live Supabase project by this change. Production enablement requires the migration to be applied through the project's approved deployment process and the resulting Realtime channel behavior to be verified with two authenticated organization members.

## Dual-View Engine and the revision loop (0186–0188)

The office now implements the blueprint pillars end to end. One unified
`virtual_office_workflows.definition` graph renders in two synchronized views:

- **Office View** (Executive mode): nodes grouped into office rooms — Mailroom &
  Triggers, AI Employees, Your Desk — with live status badges from the latest run.
- **Canvas View** (Builder mode): the same graph read-only on React Flow with the
  same live status colors; editing stays in the Studio.

Both views share the Desk Inspector (`office-desk-inspector.tsx`): three tabs —
What Went In, Thought Process (the recorded, secret-free decision trail), What
Came Out — with a `{ } Raw JSON` toggle.

### Send back with feedback

`resolve_virtual_office_approval` accepts `approved` / `rejected` / `sent_back`.
A `sent_back` decision stores the feedback on the approval row (with a bounded
revision history), returns the run to `queued` with a `revision` marker, and the
runtime resets the upstream producing node checkpoints and re-runs them with the
feedback injected into the AI employee's task. The revised result returns to the
same approval node for a fresh decision.

### Delegation with sub-agent desks

Delegated children now get their own desks next to the manager's desk
(`virtual_office_agent_desks.parent_run_id`, migration 0187). The 3D floor draws
animated glowing lines from the lead agent to each specialist with live token
progress. Permission lending accepts both the human capability keys ("gmail.read")
and hashed broker tool names; specialists may run their own preferred model when
the role opts in (`use_preferred_model`), re-checked against the model policy.

### Office templates

`POST /workflows/{id}/export-template` bundles the workflow definition, the
referenced AI employee roles and departments into `virtual_office_templates`
with a 32-character share token. Installing always creates a DRAFT workflow;
roles and departments are matched by name (idempotent) and knowledge bases are
never copied. Templates list, preview and install live under
`/api/v1/virtual-office/templates`.

### RSS trigger

`rss_trigger` nodes poll an HTTPS feed on a fixed interval (15m–daily) during the
schedule sweep, deduplicate items by guid/link through the office data store, and
start one run per new item with clean fields (title, summary, author, image,
published time). Feed parsing is dependency-free and bounded; the feed URL is
fetched through the SSR-guarded safeFetch pipeline.

## Frontend module layout

The three former monolith components are split into focused modules. The
source-text contract tests (252, 257, 258, 259, 294, 300) read module
*families* so the pinned markers keep verifying behavior wherever it lives:

- **Office Node Studio** — `office-workflow-studio.tsx` owns state,
  persistence and the canvas; `office-flow-model.ts` is the pure node
  catalog/definition model; `office-flow-node.tsx` renders one canvas node;
  `office-node-config-panel.tsx` holds the per-node-type editors;
  `office-run-panels.tsx` holds notifications, execution history and the
  approvals inbox.
- **Workspaces** — one file per area (`office-workspace-sidebar`,
  `office-departments-panel`, `office-triggers-workspace`,
  `office-integrations-workspace`, `office-employees-workspace`,
  `office-assigned-work-panel`, `office-activity-workspace`) with shared
  `office-workspace-primitives` and a stable `office-workspaces.tsx` barrel.
- **Page** — `virtual-office-page.tsx` keeps floor state and JSX; agent
  inspector data logic lives in `src/hooks/use-agent-orchestration.ts` and
  desk drag/keyboard interaction in `src/hooks/use-desk-drag.ts`.

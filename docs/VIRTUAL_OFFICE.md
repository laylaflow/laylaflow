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

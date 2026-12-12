# Roles

| Role | Can do |
|---|---|
| owner | everything, including billing, members and deleting the organization |
| admin | everything except owner-only actions (granting or changing an owner) |
| member | build and run workflows, use data stores, approvals, agents |
| viewer | read-only: sign in, look at what members can see, change nothing |

## How the viewer role is enforced

One rule in `createHandlers` (`src/lib/viewer-role.ts`): a viewer's request is refused with 403
for every method except GET/HEAD/OPTIONS. New write routes are therefore safe by default, with no
per-route check to forget. A viewer keeps writes on their own account only: `/api/v1/profile*`
(profile, two-factor, export, erase), `/api/v1/auth*` (password) and `/api/auth` (sign-out).

API tokens carry the role of the person who made them, so a viewer's token is read-only too.

## Known limits

- Reads that expose secrets (credentials, environments, API tokens, webhooks, billing, audit log)
  are already owner/admin only, so a viewer cannot see them. A few member-level read screens
  (AI Employees, governance policies) also exclude viewers, because they list `member` explicitly.
- Viewers see a banner saying they have view-only access, but the interface does not hide edit
  buttons. A viewer who clicks one gets the "view-only" message from the server.
- SCIM only manages plain `member` accounts; it never creates or changes viewers.
- The check is a GET/non-GET rule. A GET route that changes data would bypass it; none is known.

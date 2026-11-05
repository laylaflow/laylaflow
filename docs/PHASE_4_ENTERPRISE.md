# Phase 4 — Enterprise expansion

**Status:** Not started. Phase 4 is gated on successful completion of Phase 3.  
**Scope:** Strengthen the existing organization, membership, authorization, approval, audit, and Virtual Office capabilities.

## Existing foundations to inspect and preserve

- Organization and membership schema/services.
- Existing API authentication and authorization middleware.
- Agent action approval/proposal lifecycle.
- Append-only execution/action audit events.
- Virtual Office and Realtime collaboration implementation.

## Work packages

### 4.1 Organization and membership lifecycle
- [ ] Map organization creation, invitations, acceptance, expiry, removal, role changes, ownership transfer, suspension, and recovery.
- [ ] Define consistent state transitions and race-safe invitation/ownership operations.
- [ ] Verify session/token invalidation after membership removal or role downgrade.

### 4.2 Authorization and tenant isolation
- [ ] Build a role/action matrix for owner, admin, member, and any other supported roles.
- [ ] Enforce authorization in API routes, server actions, RPCs, background jobs, storage, and Realtime subscriptions.
- [ ] Audit every tenant-owned table and query for organization scoping.
- [ ] Test cross-tenant object ID substitution and insecure direct object references.
- [ ] Verify service-role/background operations explicitly resolve and enforce organization context.

### 4.3 API token lifecycle
- [ ] Define scoped token permissions and least-privilege defaults.
- [ ] Implement or verify token creation, one-time secret display, secure hashing/storage, expiry, rotation, revocation, and audit.
- [ ] Add per-token rate limits and abuse protection.
- [ ] Ensure revoked/expired tokens fail immediately across all API entry points.

### 4.4 Approval and privileged action governance
- [ ] Verify proposal ownership, reviewer authorization, and organization scope.
- [ ] Test expiry, rejection, revocation, concurrent approvals, and replay protection.
- [ ] Guarantee approved external actions are idempotent and execution outcomes are auditable.
- [ ] Prevent approvers from authorizing actions outside their role or organization.
- [ ] Verify unknown provider outcomes enter reconciliation/review rather than blind retry.

### 4.5 Audit, retention, and export
- [ ] Verify append-only integrity and transaction coupling between state changes and audit events.
- [ ] Define retention and export requirements, including redaction and access permissions.
- [ ] Ensure logs exclude credentials, secrets, raw action arguments, and unnecessary provider response bodies.
- [ ] Test audit queries are tenant-scoped and pagination/limits cannot leak other organizations.

### 4.6 Virtual Office and collaboration
- [ ] Verify presence and broadcasts for authenticated users, reconnects, disconnects, and stale sessions.
- [ ] Verify persisted shared state and concurrent edits.
- [ ] Test organization isolation for every channel and event.
- [ ] Add multi-user browser tests for collaboration and role-dependent access.

### 4.7 Offboarding and incident controls
- [ ] Revoke sessions, tokens, integration credentials, subscriptions, and outstanding invitations on offboarding as required.
- [ ] Verify workers and queued jobs re-check membership/policy before sensitive actions.
- [ ] Document account recovery, ownership transfer, audit review, and incident response.

## Required verification
- [ ] Database/RLS tests for every tenant-owned table and privileged RPC.
- [ ] API authorization matrix tests, including cross-tenant negative cases.
- [ ] Concurrent invitation, role-change, approval, and offboarding tests.
- [ ] Authenticated multi-user browser tests across roles and organizations.
- [ ] Audit redaction, immutability, retention, and export tests.
- [ ] Security review of token storage, session invalidation, and privileged background execution.

## Exit criteria
Phase 4 is complete only when tenant isolation and role boundaries are demonstrated across UI, API, database, workers, storage, and Realtime; privileged actions and approvals are race-safe and auditable; and offboarding revokes access comprehensively.

## Explicit exclusions
No broad role redesign without evidence, no duplicated audit log, and no UI-only authorization.

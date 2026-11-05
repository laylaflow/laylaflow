# Phase 5 — Ecosystem expansion

**Status:** Not started. Phase 5 is gated on successful completion of Phase 4.  
**Scope:** Extend existing connector, workflow-template, API, and extension foundations. Inventory first; implement only confirmed gaps.

## Work packages

### 5.1 Existing ecosystem inventory
- [ ] Inventory connector catalog, workflow templates, public API routes, client helpers, SDK artifacts, extension points, and package/publishing code.
- [ ] Identify reusable existing lifecycle operations and missing contracts.
- [ ] Document supported compatibility and security constraints before designing marketplace behavior.

### 5.2 Marketplace lifecycle
- [ ] Define discovery, publisher identity, listing metadata, categories, versions, compatibility, permissions, and ownership.
- [ ] Define submission, review, approval, publish, update, disable, revoke, uninstall, and rollback state machines.
- [ ] Extend existing connector/template systems where possible rather than creating a second extension runtime.
- [ ] Make installation and upgrade operations idempotent and recoverable.
- [ ] Verify installed artifacts remain bound to tenant permissions and ownership.

### 5.3 Publisher trust and package integrity
- [ ] Define publisher verification and organization ownership.
- [ ] Validate package manifests, dependency declarations, version constraints, and declared permissions.
- [ ] Establish artifact integrity/provenance metadata and signing/verification where appropriate.
- [ ] Define vulnerability reporting, emergency revocation, takedown, and publisher appeal/incident processes.
- [ ] Ensure untrusted package metadata and descriptions cannot inject instructions into privileged automation.

### 5.4 Developer SDK and API contract
- [ ] Define stable authentication, authorization scopes, pagination, idempotency, retry, timeout, and error contracts.
- [ ] Provide typed SDK interfaces and supported language/runtime scope based on existing project conventions.
- [ ] Define semantic versioning, deprecation windows, and compatibility policy.
- [ ] Provide runnable examples, fixtures, integration tests, and generated API documentation where appropriate.
- [ ] Verify SDK behavior matches server authorization and rate limits.

### 5.5 Safe extension framework
- [ ] Define extension manifest schema, entry points, declared permissions, resource limits, and compatibility.
- [ ] Isolate secrets and tenant data from extension code.
- [ ] Restrict outbound network access and block access to internal/private network targets unless explicitly allowed.
- [ ] Prevent arbitrary privileged API calls, filesystem access, or execution outside the declared sandbox.
- [ ] Verify uninstall/revoke removes active capabilities and credentials.

### 5.6 Supply-chain and release operations
- [ ] Add dependency, license, vulnerability, and provenance checks to CI.
- [ ] Define artifact retention, release promotion, rollback, and incident response.
- [ ] Verify installation, update, downgrade, rollback, and revocation against disposable tenants.
- [ ] Produce publisher-facing security and compatibility documentation.

## Required verification
- [ ] Marketplace lifecycle tests for submit/review/publish/update/revoke/uninstall.
- [ ] Manifest validation and malicious package tests.
- [ ] Tenant isolation and extension permission tests.
- [ ] SDK contract tests against the live API implementation in a disposable environment.
- [ ] Supply-chain CI checks with documented failure handling.
- [ ] Installation/upgrade/rollback tests and authenticated browser E2E.
- [ ] Security review for SSRF, secret exfiltration, dependency confusion, package tampering, and privilege escalation.

## Exit criteria
Phase 5 is complete only when third-party artifacts are reviewable, permission-scoped, traceable, integrity-checked, revocable, and safely installable/upgradable/rollbackable under multi-tenant tests.

## Explicit exclusions
No public marketplace launch, paid publisher program, or untrusted arbitrary code execution until the security and operational exit criteria pass.

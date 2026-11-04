# FlowPilot AI — Remediation v56

## Provider invoice import integrity

Hardened the existing provider invoice reconciliation rather than duplicating its existing pricing and invoice features.

- Invoice imports remain atomic and idempotent for exact duplicate provider/invoice/line identities.
- Reusing an existing identity with a changed amount, billing period, model, usage type, quantity, or unit now fails the whole import transaction. This prevents a corrected/re-exported invoice row from being silently counted as a duplicate while leaving stale financial data behind.
- Invoice source rows cannot be updated in place. Corrections must be represented as separate credit or adjustment lines, preserving a traceable source history.
- Existing organization-scoped storage, owner/admin API access, exact integer micro-USD values, and separation of actual invoice totals from per-run estimates are retained.
- Added regression assertions for conflict detection, immutable rows, and service-role-only import execution.

## Important accounting boundary

The current catalog is a versioned standard-rate estimator, not a negotiated-contract billing engine. Invoice reconciliation compares imported provider billing facts with FlowPilot estimates at provider + billing-period granularity; it does not claim to allocate invoice dollars to individual runs. Taxes, FX, negotiated discounts, cloud marketplace markups, and processing-tier surcharges remain outside the standard estimate unless included in the normalized invoice line import. The catalog still requires explicit review/update as provider prices change.

## Verification

- Pending in this environment: Bun test execution, PostgreSQL migration execution, and concurrent import tests. The migration has not been applied to a live Supabase project.
- No provider credentials, live billing APIs, or live database were used.

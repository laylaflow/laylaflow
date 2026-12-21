# Virtual Office audit

Date: 2026-12-21. Scope: `src/components/office`, `src/services/virtual-office`, the 33 office routes
under `src/app/api/v1/virtual-office`, the public office routes, and the office migrations.
This was a read-only audit. Nothing was changed because of it except the additions listed at the end.

## Results

| Check | Result |
| --- | --- |
| Unfinished markers (TODO, FIXME, "not implemented", stub, "coming soon") | None in about 12,000 lines of office services and components |
| Unused services | None. All 41 service files are imported by non-test code |
| UI to API | Every endpoint the office screens call has a matching route |
| Route tests | Every office route is mentioned by at least one test. There are 44 office test files |
| Public intake form | Code format check, per-client rate limit applied before the body is read, 16 KB body limit, and the same "not available" answer for every failure so links cannot be probed |
| Full test suite | Passes, apart from the known local `js sandbox` recursion flake that passes alone and in CI |

## The activity route

`GET /api/v1/virtual-office/activity` is not called by any screen. The Office Activity tab reads
`snapshot.activity` from the main office snapshot. The route is kept on purpose: it is covered by the
route contract test (`320-office-floor-blueprint-contract`), it is part of the OpenAPI inventory, and it
lets an API token read a longer audit trail (up to 200 events) than the snapshot carries. No change made.

## What this audit could not show

Whether the floor, approvals and intake work in a running app. That needs the browser and runtime E2E
suites in CI. Re-run them once GitHub Actions billing is fixed.

## Added after the audit

- Office Spend tab and `GET /api/v1/virtual-office/spend`: this month's cost per AI Employee and desk
  against its limit, plus the last six months. Read-only, built on the counters the spending limits use.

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

## Small findings

- `src/services/virtual-office/office-node-engine.ts` imports `nextCronOccurrence` and `runDispatchStage` but
  never uses them (lint warnings that were already there). The "no dead code" result above is about whole
  files, not about single unused names. Harmless, left as is.

## What this audit could not show

Whether the floor, approvals and intake work in a running app. That needs the browser and runtime E2E
suites in CI. Re-run them once GitHub Actions billing is fixed.

## Added after the audit

- Office Spend tab and `GET /api/v1/virtual-office/spend`: this month's cost per AI Employee and desk
  against its limit, plus the last six months. Read-only, built on the counters the spending limits use.
- Desk inbox: owners and admins leave a note for a desk (`POST /api/v1/virtual-office/desks/[deskId]/messages`,
  panel in the desk inspector). The AI Employee seated there reads unread notes at the start of its next step,
  as untrusted text, and each note is marked read only after the step succeeds. At most 20 unread notes per desk,
  600 characters each, and notes are deleted with the same retention as finished runs. Needs migration
  `20261221090000_office_desk_inbox` (see PRODUCTION.md).
- Desk to desk notes: a desk can end its answer with `[[note to DESK-02]] text [[/note]]`. The server takes the
  blocks out of the answer, so they never travel on as the answer, and delivers a note only when the desk has an
  outgoing connection to that desk and the target inbox has room. At most 3 notes per step. The receiving desk sees
  it as untrusted text from the sending desk. A desk is only told about notes when it has a connection to write to.
  Needs migration `20261221100000_office_desk_inbox_from_desk`. This is a block the server reads, not a model tool
  call, on purpose: adding a tool to the shared tool loop would also change canvas AI steps. A note only informs
  another AI desk. Any action that desk takes still goes through its own proposals and approvals.

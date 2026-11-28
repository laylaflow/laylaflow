#!/usr/bin/env bash
# Real concurrent claim regression test. Run only against a disposable local DB.
set -euo pipefail

DATABASE_URL="${DATABASE_URL:-postgresql://postgres:postgres@127.0.0.1:54322/postgres}"
command -v psql >/dev/null 2>&1 || { echo 'psql is required' >&2; exit 127; }

suffix="$(node -e "process.stdout.write(require('node:crypto').randomUUID().replaceAll('-', ''))")"
org="test-lease-concurrency-org-${suffix}"
project="test-lease-concurrency-project-${suffix}"
workflow="test-lease-concurrency-workflow-${suffix}"
execution="test-lease-concurrency-execution-${suffix}"
worker_a="$(node -e "process.stdout.write(require('node:crypto').randomUUID())")"
worker_b="$(node -e "process.stdout.write(require('node:crypto').randomUUID())")"
tmpdir="$(mktemp -d)"
cleanup() {
  psql "$DATABASE_URL" -X -q -v ON_ERROR_STOP=1 -c "delete from public.executions where id='${execution}'; delete from public.workflows where id='${workflow}'; delete from public.projects where id='${project}'; delete from public.organizations where id='${org}';" >/dev/null 2>&1 || true
  rm -rf "$tmpdir"
}
trap cleanup EXIT

psql "$DATABASE_URL" -X -q -v ON_ERROR_STOP=1 <<SQL
insert into public.organizations(id,name,slug) values ('${org}','Lease concurrency test','${org}');
insert into public.projects(id,name,org_id) values ('${project}','Lease concurrency test project','${org}');
insert into public.workflows(id,name,project_id,definition) values ('${workflow}','Lease concurrency test workflow','${project}','{"nodes":[],"edges":[],"variables":[]}'::jsonb);
insert into public.executions(id,workflow_id,project_id,status,trigger_data) values ('${execution}','${workflow}','${project}','pending','{}'::jsonb);
SQL

claim_sql() {
  local worker="$1"
  psql "$DATABASE_URL" -X -qAt -v ON_ERROR_STOP=1 -c "with claimed as (select public.claim_execution('${execution}','${worker}'::uuid,90) as claim_result) select case when (claim_result).id is null then 'lost' else 'won' end from claimed;"
}
claim_sql "$worker_a" >"$tmpdir/a" & pid_a=$!
claim_sql "$worker_b" >"$tmpdir/b" & pid_b=$!
wait "$pid_a"
wait "$pid_b"

wins="$(cat "$tmpdir/a" "$tmpdir/b" | grep -xc 'won' || true)"
losses="$(cat "$tmpdir/a" "$tmpdir/b" | grep -xc 'lost' || true)"
if [[ "$wins" != '1' || "$losses" != '1' ]]; then
  echo "Expected exactly one concurrent lease winner and one loser; got wins=${wins}, losses=${losses}" >&2
  echo "worker A: $(cat "$tmpdir/a"); worker B: $(cat "$tmpdir/b")" >&2
  exit 1
fi

owner="$(psql "$DATABASE_URL" -X -qAt -v ON_ERROR_STOP=1 -c "select worker_lease_id from public.executions where id='${execution}'")"
if [[ "$owner" != "$worker_a" && "$owner" != "$worker_b" ]]; then
  echo "Persisted lease owner does not match either claimant: ${owner}" >&2
  exit 1
fi

echo 'PASS: concurrent claim_execution calls produced exactly one lease owner.'

#!/usr/bin/env bash
# Real competing claim regression test. Run only against the disposable local Supabase DB.
set -euo pipefail

DATABASE_URL="${DATABASE_URL:-postgresql://postgres:postgres@127.0.0.1:54322/postgres}"
command -v psql >/dev/null 2>&1 || { echo 'psql is required' >&2; exit 127; }

suffix="$(node -e "process.stdout.write(require('node:crypto').randomUUID())")"
event_id="$(node -e "process.stdout.write(require('node:crypto').randomUUID())")"
delivery_id="$(node -e "process.stdout.write(require('node:crypto').randomUUID())")"
worker_a="$(node -e "process.stdout.write(require('node:crypto').randomUUID())")"
worker_b="$(node -e "process.stdout.write(require('node:crypto').randomUUID())")"
tmpdir="$(mktemp -d)"
cleanup() {
  psql "$DATABASE_URL" -X -q -v ON_ERROR_STOP=1 -c "delete from public.workflow_trigger_deliveries where id='${delivery_id}'; delete from public.workflow_trigger_events where id='${event_id}';" >/dev/null 2>&1 || true
  rm -rf "$tmpdir"
}
trap cleanup EXIT

psql "$DATABASE_URL" -X -q -v ON_ERROR_STOP=1 <<SQL
insert into public.workflow_trigger_events(id,event_type,source_event_id,org_id,payload,discovery_status)
values ('${event_id}','whatsapp','concurrent-${suffix}','concurrent-org-${suffix}','{"triggerData":{}}'::jsonb,'discovered');
insert into public.workflow_trigger_deliveries(id,trigger_event_id,org_id,workflow_id,project_id,workflow_version,workflow_definition)
values ('${delivery_id}','${event_id}','concurrent-org-${suffix}','workflow-${suffix}','project-${suffix}',1,'{"nodes":[],"edges":[]}'::jsonb);
SQL

claim_sql() {
  local worker="$1"
  psql "$DATABASE_URL" -X -qAt -v ON_ERROR_STOP=1 -c "select set_config('request.jwt.claims','{\"role\":\"service_role\"}',false); with claimed as (select id from public.claim_workflow_trigger_deliveries('${worker}',1,60) where id='${delivery_id}') select case when exists(select 1 from claimed) then 'won' else 'lost' end;"
}
claim_sql "$worker_a" >"$tmpdir/a" & pid_a=$!
claim_sql "$worker_b" >"$tmpdir/b" & pid_b=$!
wait "$pid_a"
wait "$pid_b"

wins="$(cat "$tmpdir/a" "$tmpdir/b" | grep -xc 'won' || true)"
losses="$(cat "$tmpdir/a" "$tmpdir/b" | grep -xc 'lost' || true)"
if [[ "$wins" != '1' || "$losses" != '1' ]]; then
  echo "Expected one atomic claim winner and one loser; got wins=${wins}, losses=${losses}" >&2
  echo "worker A: $(cat "$tmpdir/a"); worker B: $(cat "$tmpdir/b")" >&2
  exit 1
fi
attempts="$(psql "$DATABASE_URL" -X -qAt -v ON_ERROR_STOP=1 -c "select count(*) from public.workflow_trigger_delivery_attempts where delivery_id='${delivery_id}'")"
if [[ "$attempts" != '1' ]]; then
  echo "Expected one persisted attempt record, got ${attempts}" >&2
  exit 1
fi

echo 'PASS: concurrent trigger delivery claims produced exactly one lease owner.'


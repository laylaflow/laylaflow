#!/usr/bin/env bash
# Real concurrent monthly-cap regression test. Run only against a disposable local DB.
set -euo pipefail

DATABASE_URL="${DATABASE_URL:-postgresql://postgres:postgres@127.0.0.1:54322/postgres}"
command -v psql >/dev/null 2>&1 || { echo 'psql is required' >&2; exit 127; }

suffix="$(node -e "process.stdout.write(require('node:crypto').randomUUID().replaceAll('-', ''))")"
org="test-monthly-ai-concurrency-${suffix}"
month_start="$(date -u +%Y-%m-01T00:00:00Z)"
tmpdir="$(mktemp -d)"
cleanup() {
  psql "$DATABASE_URL" -X -q -v ON_ERROR_STOP=1 -c "delete from public.organizations where id='${org}';" >/dev/null 2>&1 || true
  rm -rf "$tmpdir"
}
trap cleanup EXIT

psql "$DATABASE_URL" -X -q -v ON_ERROR_STOP=1 -c "insert into public.organizations(id,name,slug) values ('${org}','Monthly AI concurrency test','${org}');"

# Session A acquires the same organization/month lock, makes a real 60-token
# reservation, then deliberately holds the transaction open. Session B starts
# only after A signals that the first reservation is uncommitted.
(
  psql "$DATABASE_URL" -X -qAt -v ON_ERROR_STOP=1 >"$tmpdir/a" <<SQL
begin;
select pg_advisory_xact_lock(hashtextextended(
  'laylaflow-ai-monthly:${org}:' || to_char('${month_start}'::timestamptz at time zone 'UTC','YYYY-MM'),0
));
select allowed || '|' || monthly_limit_reached
from public.reserve_ai_run_budget_with_monthly_cap(
  '${org}','monthly-concurrent-a',60,'ai_operation','openai','gpt-4o-mini',100,'${month_start}'::timestamptz
);
\\echo LOCKED
select pg_sleep(2);
commit;
SQL
) & pid_a=$!

for attempt in $(seq 1 50); do
  if grep -q '^LOCKED$' "$tmpdir/a" 2>/dev/null; then break; fi
  sleep 0.1
done
if ! grep -q '^LOCKED$' "$tmpdir/a" 2>/dev/null; then
  echo 'Session A did not acquire the monthly lock and reserve its first request.' >&2
  cat "$tmpdir/a" >&2 || true
  exit 1
fi

psql "$DATABASE_URL" -X -qAt -v ON_ERROR_STOP=1 >"$tmpdir/b" <<SQL
select allowed || '|' || monthly_limit_reached || '|' || used_tokens || '|' || remaining_tokens
from public.reserve_ai_run_budget_with_monthly_cap(
  '${org}','monthly-concurrent-b',50,'ai_operation','openai','gpt-4o-mini',100,'${month_start}'::timestamptz
);
SQL
wait "$pid_a"

if ! grep -qx 'f|t|60|40' "$tmpdir/b"; then
  echo "Expected the concurrent second request to wait and be denied at 60/100; got: $(cat "$tmpdir/b")" >&2
  echo "Session A: $(cat "$tmpdir/a")" >&2
  exit 1
fi

count="$(psql "$DATABASE_URL" -X -qAt -v ON_ERROR_STOP=1 -c "select count(*) from public.ai_budget_reservations where org_id='${org}'")"
if [[ "$count" != '1' ]]; then
  echo "Expected exactly one persisted reservation after concurrent monthly-cap attempts; got ${count}" >&2
  exit 1
fi

echo 'PASS: concurrent monthly AI reservations serialize; the second request is denied without a reservation.'

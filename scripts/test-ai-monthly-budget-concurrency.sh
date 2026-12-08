#!/usr/bin/env bash
set -euo pipefail

DATABASE_URL="${DATABASE_URL:-postgresql://postgres:postgres@127.0.0.1:54322/postgres}"
ORG_ID="ai-monthly-concurrency-$(date +%s)-$"
TMP_DIR="$(mktemp -d)"
cleanup() {
  psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -q -c "delete from public.organizations where id='${ORG_ID}'" >/dev/null 2>&1 || true
  rm -rf "$TMP_DIR"
}
trap cleanup EXIT

psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -q -c "insert into public.organizations(id,name,slug) values('${ORG_ID}','AI monthly concurrency test','${ORG_ID}'); insert into public.org_ai_budgets(org_id,daily_token_limit) values('${ORG_ID}',100000)"

reserve() {
  local run_id="$1"
  psql "$DATABASE_URL" -X -A -t -v ON_ERROR_STOP=1 -c "select allowed from public.reserve_ai_run_budget_with_attribution('${ORG_ID}','${run_id}',700,'concurrency_test',1000,date_trunc('month', now() at time zone 'utc') at time zone 'utc',null,null)"
}

reserve "${ORG_ID}-a" > "$TMP_DIR/a" &
PID_A=$!
reserve "${ORG_ID}-b" > "$TMP_DIR/b" &
PID_B=$!
wait "$PID_A"
wait "$PID_B"

ALLOWED_COUNT="$(grep -hc '^t$' "$TMP_DIR/a" "$TMP_DIR/b" | awk '{ total += $1 } END { print total + 0 }')"
RESERVATION_COUNT="$(psql "$DATABASE_URL" -X -A -t -v ON_ERROR_STOP=1 -c "select count(*) from public.ai_budget_reservations where org_id='${ORG_ID}'")"
if [[ "$ALLOWED_COUNT" != "1" || "$RESERVATION_COUNT" != "1" ]]; then
  printf 'Expected exactly one concurrent monthly reservation; allowed=%s reservations=%s\n' "$ALLOWED_COUNT" "$RESERVATION_COUNT" >&2
  printf 'Result A: '; cat "$TMP_DIR/a" >&2
  printf 'Result B: '; cat "$TMP_DIR/b" >&2
  exit 1
fi
printf 'Monthly budget concurrency passed: one of two 700-token requests was allowed under a 1,000-token cap.\n'

#!/usr/bin/env bash
# Real-connection concurrency test for the AI budget ledger (reserve/finalize).
#
# Needs a DISPOSABLE PostgreSQL database that already has the budget migrations
# applied (0039-0045, 0055, 0059, 0060, 0075, 0076 and their prerequisites: roles
# anon/authenticated/service_role, an auth.users table, public.organizations).
# It clears the budget tables, so it refuses any database not named
# budget_concurrency_test. Connection settings come from PGHOST/PGPORT/PGUSER.
#
#   PGDATABASE=budget_concurrency_test PGHOST=/path/to/socket PGPORT=5544 PGUSER=postgres \
#     bash scripts/test-ai-budget-concurrency.sh
set -u
DB="${PGDATABASE:-}"
if [ "$DB" != "budget_concurrency_test" ]; then echo "Refusing to run: PGDATABASE must be budget_concurrency_test" >&2; exit 2; fi
command -v psql >/dev/null || { echo "psql is required" >&2; exit 2; }
P="psql -q -t -A -v ON_ERROR_STOP=0"
OUT="$(mktemp -d)"; trap 'rm -rf "$OUT"' EXIT
FAILED=0
check() { if [ "$2" = "$3" ]; then echo "PASS  $1"; else echo "FAIL  $1 (expected $3, got $2)"; FAILED=1; fi; }
reset() {
  # Truncating organizations would cascade into every table that references it, including append-only tables whose
  # no-truncate triggers refuse it once all migrations are applied, and the failure would be silent. Only the budget
  # tables are cleared; the two organizations are created once. Errors stay visible: a reset that fails leaves rows behind.
  # DELETE, not TRUNCATE: TRUNCATE ... CASCADE reaches ai_provider_outcome_reviews, whose no-truncate trigger refuses it.
  $P -c "delete from public.ai_budget_reservations" -c "delete from public.org_ai_budgets" >/dev/null
  $P -c "insert into public.organizations (id, name, slug) values ('A','A','a'),('B','B','b') on conflict do nothing" >/dev/null
  $P -c "insert into public.org_ai_budgets (org_id, daily_token_limit) values ('A',1000),('B',1000)" >/dev/null
  rm -f "$OUT"/*
}
reserve() { $P -c "select allowed from public.reserve_ai_run_budget_with_attribution('$1','$2',$3,'op','openai','gpt-4o-mini')" > "$OUT/$2.txt" 2> "$OUT/$2.err"; }
count() { cat "$OUT"/$1 2>/dev/null | grep -c "^$2\$"; }

reset
for i in $(seq 1 30); do reserve A r$i 100 & done; wait
check "30 parallel reservations of 100 against a 1000 limit admit exactly 10" "$(count 'r*.txt' t)" 10
check "the other 20 are denied, not errored" "$(count 'r*.txt' f)" 20
check "reserved total never exceeds the limit" "$($P -c "select sum(reserved_tokens) from public.ai_budget_reservations where org_id='A'")" 1000

reset
for i in $(seq 1 12); do $P -c "select allowed from public.reserve_ai_run_budget_with_attribution('B','dup',10,'op')" > "$OUT/dup$i.txt" 2> "$OUT/dup$i.err" & done; wait
check "12 parallel reservations of one run id succeed exactly once" "$(count 'dup*.txt' t)" 1
check "and leave exactly one row" "$($P -c "select count(*) from public.ai_budget_reservations where run_id='dup'")" 1

reset
for i in $(seq 1 15); do reserve A a$i 100 & reserve B b$i 100 & done; wait
check "organization A is limited independently" "$(count 'a*.txt' t)" 10
check "organization B is limited independently" "$(count 'b*.txt' t)" 10

reset
$P -c "select allowed from public.reserve_ai_run_budget_with_attribution('A','once',500,'op')" >/dev/null
for i in $(seq 1 10); do $P -c "select public.finalize_ai_run_cost_v3('A','once',${i}00,'completed')" > "$OUT/f$i.txt" 2>/dev/null & done; wait
check "10 concurrent finalizations of one reservation settle exactly once" "$(count 'f*.txt' t)" 1

reset
$P -c "select allowed from public.reserve_ai_run_budget_with_attribution('A','big',900,'op')" >/dev/null
$P -c "select public.finalize_ai_run_cost_v3('A','big',5000,'completed')" >/dev/null
check "after a run settles above its reservation the next reservation is denied" "$($P -c "select allowed from public.reserve_ai_run_budget_with_attribution('A','next',100,'op')")" f

[ "$FAILED" = 0 ] && echo "ALL PASSED" || { echo "FAILED"; exit 1; }

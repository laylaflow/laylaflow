#!/usr/bin/env bash
# Runs the real-PostgreSQL SQL scripts (agent task board, recovery sweep, proposal lifecycle, AI budget
# concurrency) against copies of a fully migrated database.
#
# For each script it creates a throwaway database with the exact name that script
# insists on, copies the schema (public, auth and private) from the migrated source database
# with pg_dump, then runs the script. The source database is never modified.
#
#   SRC_URL=postgresql://postgres:postgres@127.0.0.1:54322/postgres bash scripts/test-sql-ci.sh
#
# Needs psql, pg_dump and a source database with every migration applied (CI:
# `supabase db reset --local`). Exits non-zero when any script fails or cannot start.
set -uo pipefail
SRC_URL="${SRC_URL:-postgresql://postgres:postgres@127.0.0.1:54322/postgres}"
command -v psql >/dev/null && command -v pg_dump >/dev/null || { echo "psql and pg_dump are required" >&2; exit 2; }
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
# Split the URL into the PG* variables the scripts read.
eval "$(node -e '
const u = new URL(process.argv[1])
const q = (v) => "\x27" + String(v).replace(/\x27/g, "\x27\\\x27\x27") + "\x27"
console.log(`export PGHOST=${q(u.hostname)} PGPORT=${q(u.port || 5432)} PGUSER=${q(decodeURIComponent(u.username))} PGPASSWORD=${q(decodeURIComponent(u.password))} SRC_DB=${q(u.pathname.slice(1))}`)
' "$SRC_URL")"
WORK="$(mktemp -d)"
if [ -z "$WORK" ] || [ ! -d "$WORK" ]; then echo "Could not create a temporary directory" >&2; exit 2; fi
trap 'rm -rf "$WORK"' EXIT
FAILED=0
run_one() {
  local db="$1" script="$2" probe="$3"
  echo "=== $script (database $db)"
  PGDATABASE="$SRC_DB" psql -q -v ON_ERROR_STOP=1 -c "drop database if exists $db" -c "create database $db" || { echo "FAIL  could not create $db"; FAILED=1; return; }
  PGDATABASE="$db" psql -q -v ON_ERROR_STOP=1 -c "create schema if not exists extensions" -c "create extension if not exists pgcrypto schema extensions" -c "create extension if not exists vector schema extensions" || { echo "FAIL  could not prepare $db"; FAILED=1; PGDATABASE="$SRC_DB" psql -q -c "drop database if exists $db" >/dev/null 2>&1; return; }
  if ! PGDATABASE="$SRC_DB" pg_dump --schema-only --no-owner -n public -n auth -n private | sed -e '/^SET transaction_timeout/d' -e '/^ALTER DEFAULT PRIVILEGES FOR ROLE supabase_/d' -e 's/^CREATE SCHEMA \(public\|auth\|private\);/CREATE SCHEMA IF NOT EXISTS \1;/' | PGDATABASE="$db" psql -q -a -v ON_ERROR_STOP=1 >"$WORK/${db}.restore.out" 2>"$WORK/${db}.restore.err"; then
    echo "FAIL  schema copy into $db failed"; head -10 "$WORK/${db}.restore.err"; echo "last statements:"; tail -5 "$WORK/${db}.restore.out"; FAILED=1; PGDATABASE="$SRC_DB" psql -q -c "drop database if exists $db" >/dev/null 2>&1; return
  fi
  if ! PGDATABASE="$db" psql -q -t -A -c "select $probe" | grep -qx t; then
    echo "FAIL  schema copy into $db is incomplete"; head -10 "$WORK/${db}.restore.err"; FAILED=1; PGDATABASE="$SRC_DB" psql -q -c "drop database if exists $db" >/dev/null 2>&1; return
  fi
  local out
  out="$(PGDATABASE="$db" PGOPTIONS="-c request.jwt.claim.role=service_role" bash "$ROOT/scripts/$script" 2>&1)"; local status=$?
  echo "$out"
  local passes fails
  passes="$(echo "$out" | grep -c '^PASS')"; fails="$(echo "$out" | grep -c '^FAIL')"
  # A script that ran no checks, or any failing check, is a failure.
  if [ "$status" -ne 0 ] || [ "$fails" -ne 0 ] || [ "$passes" -eq 0 ]; then echo "FAIL  $script (exit $status, $passes passed, $fails failed)"; FAILED=1; else echo "OK    $script ($passes checks)"; fi
  PGDATABASE="$SRC_DB" psql -q -c "drop database if exists $db" >/dev/null 2>&1
}
AGENT_PROBE="to_regclass('public.agent_runs') is not null and to_regprocedure('public.sweep_agent_run_state(integer,integer,integer)') is not null"
BUDGET_PROBE="to_regclass('public.ai_budget_reservations') is not null and to_regclass('public.org_ai_budgets') is not null"
run_one agent_board_test test-agent-board-sql.sh "$AGENT_PROBE"
run_one agent_sweep_test test-agent-sweep-sql.sh "$AGENT_PROBE"
run_one agent_proposals_test test-agent-proposals-sql.sh "$AGENT_PROBE"
run_one budget_concurrency_test test-ai-budget-concurrency.sh "$BUDGET_PROBE"
exit "$FAILED"

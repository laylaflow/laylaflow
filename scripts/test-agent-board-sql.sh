#!/usr/bin/env bash
# Real-connection test for the agent task board SQL (migration 0080).
#
# Needs a DISPOSABLE PostgreSQL database with roles anon/authenticated/service_role, a
# public.organizations(id text) table and migration 0080 applied. It truncates the board table,
# so it refuses any database not named agent_board_test.
#
#   PGDATABASE=agent_board_test PGHOST=/path/to/socket PGPORT=5544 PGUSER=postgres bash scripts/test-agent-board-sql.sh
set -u
DB="${PGDATABASE:-}"
if [ "$DB" != "agent_board_test" ]; then echo "Refusing to run: PGDATABASE must be agent_board_test" >&2; exit 2; fi
command -v psql >/dev/null || { echo "psql is required" >&2; exit 2; }
P="psql -q -t -A -v ON_ERROR_STOP=0"
OUT="$(mktemp -d)"
# Never continue with an empty scratch directory: the cleanup below uses "$OUT"/*.
if [ -z "$OUT" ] || [ ! -d "$OUT" ]; then echo "Could not create a temporary directory" >&2; exit 2; fi
trap 'rm -rf "$OUT"' EXIT
FAILED=0
check() { if [ "$2" = "$3" ]; then echo "PASS  $1"; else echo "FAIL  $1 (expected $3, got $2)"; FAILED=1; fi; }
reset() {
  $P -c "truncate public.agent_board_tasks" >/dev/null 2>&1
  $P -c "insert into public.organizations (id, name, slug) values ('A','A','a'),('B','B','b') on conflict do nothing" >/dev/null
  rm -f "$OUT"/*
}
add() { $P -c "select public.agent_board_add_task('$1','$2','$3','$4',null,${5:-30},${6:-10})"; }
claim() { $P -c "select public.agent_board_claim_task('$1','$2','$3',$4)"; }
upd() { $P -c "select public.agent_board_update_task('$1','$2','$3',$4,$5,'$6',null)"; }

reset
check "first task gets seq 1" "$(add A r1 root t1)" '{"ok": true, "seq": 1}'
check "second task gets seq 2" "$(add A r1 root t2)" '{"ok": true, "seq": 2}'
check "the per-agent cap refuses" "$(add A r1 root t3 30 2)" '{"ok": false, "reason": "AGENT_CAP"}'
check "the board-wide cap refuses" "$(add A r1 other t3 2 10)" '{"ok": false, "reason": "TOTAL_CAP"}'

reset
for i in $(seq 1 40); do add A r1 "agent$i" t 30 10 > "$OUT/add$i.txt" 2>&1 & done; wait
check "40 parallel adds against a 30-task cap store exactly 30" "$($P -c "select count(*) from public.agent_board_tasks")" 30
check "sequence numbers are unique and gapless" "$($P -c "select count(distinct seq) || '/' || max(seq) from public.agent_board_tasks")" "30/30"
check "10 adds were refused, none errored" "$(cat "$OUT"/add*.txt | grep -c TOTAL_CAP)/$(cat "$OUT"/add*.txt | grep -ci error)" "10/0"

reset
for i in $(seq 1 14); do add A r1 same t 30 10 > "$OUT/same$i.txt" 2>&1 & done; wait
check "14 parallel adds by one agent against a per-agent cap of 10 store 10" "$($P -c "select count(*) from public.agent_board_tasks")" 10

reset
add A r1 root t1 >/dev/null
for i in $(seq 1 12); do claim A r1 "c$i" 1 > "$OUT/claim$i.txt" 2>&1 & done; wait
check "12 parallel claims of one task: exactly one wins" "$(cat "$OUT"/claim*.txt | grep -c '"ok": true')" 1
check "the others are told it is not claimable" "$(cat "$OUT"/claim*.txt | grep -c NOT_CLAIMABLE)" 11
check "the task is in progress with one owner" "$($P -c "select status || ':' || (owner_run_id is not null) from public.agent_board_tasks where seq=1")" "in_progress:true"

reset
add A r1 root t1 >/dev/null; add A r1 c1 t2 >/dev/null
check "claiming a missing task" "$(claim A r1 c1 99)" '{"ok": false, "reason": "NOT_FOUND"}'
claim A r1 c1 1 >/dev/null
check "another child cannot update a task c1 owns" "$(upd A r1 c2 false 1 done)" '{"ok": false, "reason": "FORBIDDEN"}'
check "a child cannot update an unclaimed task another agent created" "$(upd A r1 c2 false 2 done)" '{"ok": false, "reason": "FORBIDDEN"}'
check "the owner can update" "$(upd A r1 c1 false 1 done)" '{"ok": true}'
check "a done task is locked for the owner" "$(upd A r1 c1 false 1 todo)" '{"ok": false, "reason": "LOCKED"}'
check "the coordinator can reopen it" "$(upd A r1 root true 1 blocked)" '{"ok": true}'
check "the creator can update its own unclaimed task" "$(upd A r1 c1 false 2 blocked)" '{"ok": true}'

reset
add A r1 root secret >/dev/null
check "another organization cannot claim A's task" "$(claim B r1 x 1)" '{"ok": false, "reason": "NOT_FOUND"}'
check "another organization cannot update A's task, even as coordinator" "$(upd B r1 x true 1 done)" '{"ok": false, "reason": "NOT_FOUND"}'
check "another run in the same org cannot update it" "$(upd A r2 x true 1 done)" '{"ok": false, "reason": "NOT_FOUND"}'
check "the task is untouched" "$($P -c "select status from public.agent_board_tasks where org_id='A' and seq=1")" todo
check "boards number independently" "$(add B r1 root t)" '{"ok": true, "seq": 1}'

reset
check "an unknown organization is rejected by the foreign key" "$(add NOPE r1 root t 2>&1 | grep -c 'foreign key')" 1
check "an over-long title is rejected by the table" "$($P -c "insert into public.agent_board_tasks (org_id,root_run_id,seq,title,creator_run_id) values ('A','r1',1,repeat('x',201),'c')" 2>&1 | grep -c 'check constraint')" 1
check "an invalid status is rejected by the table" "$(upd A r1 root true 1 weird 2>&1 | grep -c 'not found\|NOT_FOUND')" 1

reset
add A r1 root t >/dev/null
check "anon cannot execute the functions" "$($P -c "set role anon; select public.agent_board_add_task('A','r1','x','t',null,30,10)" 2>&1 | grep -c 'permission denied')" 1
check "authenticated cannot execute the functions" "$($P -c "set role authenticated; select public.agent_board_claim_task('A','r1','x',1)" 2>&1 | grep -c 'permission denied')" 1
check "authenticated cannot read the table" "$($P -c "set role authenticated; select count(*) from public.agent_board_tasks" 2>&1 | grep -c 'permission denied')" 1
check "service_role can" "$($P -c "set role service_role; select public.agent_board_add_task('A','r1','svc','t',null,30,10)")" '{"ok": true, "seq": 2}'

reset
exit $FAILED

#!/usr/bin/env bash
# Real-connection test for sweep_agent_run_state (migrations 0081 and 0092).
#
# Needs a DISPOSABLE PostgreSQL database named agent_sweep_test with roles anon/authenticated/service_role,
# an auth.users table, public.organizations and public.projects, a public.set_updated_at() trigger function,
# and migrations 0034, 0070, 0080, 0081, 0084 and 0092 applied (0035-0037 may also be applied). It truncates the agent tables.
#
#   PGDATABASE=agent_sweep_test PGHOST=/path/to/socket PGPORT=5544 PGUSER=postgres bash scripts/test-agent-sweep-sql.sh
set -u
DB="${PGDATABASE:-}"
if [ "$DB" != "agent_sweep_test" ]; then echo "Refusing to run: PGDATABASE must be agent_sweep_test" >&2; exit 2; fi
command -v psql >/dev/null || { echo "psql is required" >&2; exit 2; }
P="psql -q -t -A -v ON_ERROR_STOP=0"
OUT="$(mktemp -d)"
if [ -z "$OUT" ] || [ ! -d "$OUT" ]; then echo "Could not create a temporary directory" >&2; exit 2; fi
trap 'rm -rf "$OUT"' EXIT
FAILED=0
check() { if [ "$2" = "$3" ]; then echo "PASS  $1"; else echo "FAIL  $1 (expected $3, got $2)"; FAILED=1; fi; }
U='00000000-0000-0000-0000-000000000001'
reset() {
  # With migration 0037 applied, truncating agent_runs cascades to the append-only ledger, whose
  # no-truncate trigger would refuse it. This is a disposable database, so lift the triggers around it.
  # Errors are left visible: a reset that silently fails leaves rows behind and corrupts later checks.
  $P >/dev/null <<'SQL'
do $$ begin
  if to_regclass('public.agent_action_execution_events') is not null then
    alter table public.agent_action_execution_events disable trigger user;
  end if;
  truncate public.agent_runs, public.agent_delegation_runs, public.agent_board_tasks cascade;
  if to_regclass('public.agent_action_execution_events') is not null then
    alter table public.agent_action_execution_events enable trigger user;
  end if;
end $$;
SQL
  $P -c "insert into public.organizations (id, name, slug) values ('A','A','a') on conflict do nothing; insert into auth.users (id) values ('$U') on conflict do nothing" >/dev/null 2>&1
}
run() { $P -c "insert into public.agent_runs (id, org_id, user_id, provider, model, status, error_code, started_at, finished_at) values ('$1','A','$U','openai','m','$2',${4:-null},now() - interval '$3',case when '$2'='running' then null else now() end)" >/dev/null; }
action() { $P -c "insert into public.agent_tool_actions (run_id, org_id, user_id, tool_name, integration_id, operation, status, started_at) values ('$1','A','$U','t','i','o','running',now() - interval '$2')" >/dev/null; }
deleg() { $P -c "insert into public.agent_delegation_runs (child_run_id, org_id, parent_run_id, depth, status, started_at) values ('$1','A','p',1,'running',now() - interval '$2')" >/dev/null; }
task() { $P -c "insert into public.agent_board_tasks (org_id, root_run_id, seq, title, creator_run_id, updated_at) values ('A','$1',$2,'t','c',now() - interval '$3')" >/dev/null; }
# Counts as runs/actions/delegations/boardTasks (jsonb reorders keys, so do not compare its text).
sweep() { $P -c "select r->>'runs' || '/' || (r->>'actions') || '/' || (r->>'delegations') || '/' || (r->>'boardTasks') from (select public.sweep_agent_run_state($1) as r) q"; }
state() { $P -c "select status || ':' || coalesce(error_code,'-') || ':' || (finished_at is not null) from public.agent_runs where id='$1'"; }

reset
run old running '2 hours'; run young running '5 minutes'; run mid running '30 minutes'
run fin completed '3 hours'; run bad failed '3 hours' "'PROVIDER_DOWN'"
action old '2 hours'; action old '5 minutes'
deleg c-old '2 hours'; deleg c-young '5 minutes'
check "sweep reports what it closed" "$(sweep "60,7,500")" "1/1/1/0"
check "an old running run is closed as interrupted, with a finish time" "$(state old)" "failed:RUN_INTERRUPTED:true"
check "a 5-minute-old run is untouched" "$(state young)" "running:-:false"
check "a 30-minute-old run is untouched at the 60-minute threshold" "$(state mid)" "running:-:false"
check "a completed run is untouched" "$(state fin)" "completed:-:true"
check "a failed run keeps its own error code" "$(state bad)" "failed:PROVIDER_DOWN:true"
check "only the old tool action was closed" "$($P -c "select string_agg(status || ':' || coalesce(error_code,'-'), ',' order by started_at) from public.agent_tool_actions")" "failed:RUN_INTERRUPTED,running:-"
check "only the old delegation was closed (finish time set, constraint satisfied)" "$($P -c "select string_agg(child_run_id || ':' || status || ':' || (finished_at is not null), ',' order by child_run_id) from public.agent_delegation_runs")" "c-old:failed:true,c-young:running:false"
check "running it again closes nothing more" "$(sweep "60,7,500")" "0/0/0/0"
check "asking for a 1-minute threshold is raised to the 10-minute floor: the 30-minute run closes, the 5-minute one does not" "$(sweep "1,7,500")/$(state young)/$(state mid)" "1/0/0/0/running:-:false/failed:RUN_INTERRUPTED:true"
check "budget tables are not mentioned or needed" "$($P -c "select count(*) from pg_proc where proname='sweep_agent_run_state' and prosrc ilike '%budget%'")" 0

reset
for i in 1 2 3 4 5; do run "s$i" running '3 hours'; done
check "the batch limit is honoured" "$(sweep "60,7,2" | cut -d/ -f1)" 2
check "the rest follow on the next call" "$(sweep "60,7,500" | cut -d/ -f1)" 3

reset
for i in $(seq 1 40); do run "c$i" running '3 hours'; done
for i in $(seq 1 6); do sweep "60,7,500" > "$OUT/p$i.txt" 2>&1 & done; wait
check "6 parallel sweeps close each of 40 runs exactly once" "$(cat "$OUT"/p*.txt | cut -d/ -f1 | awk '{s+=$1} END{print s}')" 40
check "and none is left running" "$($P -c "select count(*) from public.agent_runs where status='running'")" 0

reset
task old-board 1 '10 days'; task old-board 2 '9 days'
task mixed 1 '10 days'; task mixed 2 '1 hour'
task fresh 1 '1 day'
check "an idle board is removed" "$(sweep "60,7,500" | cut -d/ -f4)" 2
check "a board with any recent task is kept whole" "$($P -c "select root_run_id || ':' || n from (select root_run_id, count(*) as n from public.agent_board_tasks group by root_run_id) q order by 1" | tr '\n' ' ')" "fresh:1 mixed:2 "

# Decision trail on interrupted work (0092).
reset
run "t-run" running '3 hours'
run "t-done" completed '3 hours'
run "t-has" running '3 hours'
$P -c "update public.agent_runs set trace = '{\"version\":1,\"steps\":[],\"droppedSteps\":0,\"stopReason\":\"answered\",\"uncertainty\":[]}'::jsonb where id = 't-has'" >/dev/null
deleg "t-child" '3 hours'
sweep "60,7,500" >/dev/null
check "a swept run gets the interrupted trail" "$($P -c "select trace->>'stopReason' || ':' || (trace->'uncertainty')::text || ':' || jsonb_array_length(trace->'steps') from public.agent_runs where id='t-run'")" 'interrupted:["steps_lost", "no_answer"]:0'
check "a swept sub-agent gets the interrupted trail" "$($P -c "select trace->>'stopReason' || ':' || jsonb_array_length(trace->'steps') from public.agent_delegation_runs where child_run_id='t-child'")" 'interrupted:0'
check "a trail already written is never replaced" "$($P -c "select trace->>'stopReason' from public.agent_runs where id='t-has'")" answered
check "a run that was not running is not given a trail" "$($P -c "select (trace is null)::text from public.agent_runs where id='t-done'")" true
check "the trail column on sub-agents refuses a malformed value" "$($P -c "update public.agent_delegation_runs set trace = '[1]'::jsonb where child_run_id='t-child'" 2>&1 | grep -c 'agent_delegation_runs_trace_shape')" 1
check "and one with too many steps" "$($P -c "update public.agent_delegation_runs set trace = jsonb_build_object('version',1,'stopReason','answered','steps',(select jsonb_agg(1) from generate_series(1,41))) where child_run_id='t-child'" 2>&1 | grep -c 'agent_delegation_runs_trace_shape')" 1

reset
check "anon cannot execute it" "$($P -c "set role anon; select public.sweep_agent_run_state(60,7,500)" 2>&1 | grep -c 'permission denied')" 1
check "authenticated cannot execute it" "$($P -c "set role authenticated; select public.sweep_agent_run_state(60,7,500)" 2>&1 | grep -c 'permission denied')" 1
check "service_role can" "$($P -c "set role service_role; select (public.sweep_agent_run_state(60,7,500))->>'runs'" | tail -1)" 0
reset
exit $FAILED

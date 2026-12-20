#!/usr/bin/env bash
# Real-connection test for the agent action proposal lifecycle (migrations 0035, 0036, 0037, 0085, 0086, 0090, 0124):
# approval, expiry, one-time execution claim, stale-claim reconciliation and the append-only ledger.
#
# Needs a DISPOSABLE PostgreSQL database named agent_proposals_test with: roles anon/authenticated/service_role,
# schema auth with users(id uuid) and auth.role() (reads request.jwt.claim.role), schema extensions with
# pgcrypto, public.organizations(id), public.projects(id, org_id), public.credentials(id, project_id,
# integration_id, is_valid), and migrations 0034, 0035, 0036, 0037, 0085, 0086, 0090, 0124 applied. It truncates the proposal tables
# (the ledger's truncate guard is lifted for the reset by dropping and recreating that trigger).
#
#   PGDATABASE=agent_proposals_test PGHOST=/path/to/socket PGPORT=5544 PGUSER=postgres bash scripts/test-agent-proposals-sql.sh
set -u
DB="${PGDATABASE:-}"
if [ "$DB" != "agent_proposals_test" ]; then echo "Refusing to run: PGDATABASE must be agent_proposals_test" >&2; exit 2; fi
command -v psql >/dev/null || { echo "psql is required" >&2; exit 2; }
SVC="psql -q -t -A -v ON_ERROR_STOP=0"
# Fixture statements must fail LOUDLY: a silently-failed fixture produces
# vacuous PASS lines and hides the real bug (this exact failure mode cost a
# CI round in 2026-11: bootstrap memberships from handle_new_user made the
# member inserts violate idx_org_members_one_active_user and every
# second-person check ran against an empty membership table).
SVC_STRICT="psql -q -t -A -v ON_ERROR_STOP=1"
export PGOPTIONS="-c request.jwt.claim.role=service_role"
OUT="$(mktemp -d)"
if [ -z "$OUT" ] || [ ! -d "$OUT" ]; then echo "Could not create a temporary directory" >&2; exit 2; fi
trap 'rm -rf "$OUT"' EXIT
FAILED=0
check() { if [ "$2" = "$3" ]; then echo "PASS  $1"; else echo "FAIL  $1 (expected $3, got $2)"; FAILED=1; fi; }
U1='00000000-0000-0000-0000-000000000001'; U2='00000000-0000-0000-0000-000000000002'
HASH() { $SVC -c "select status from public.agent_action_proposals where id='$1'" >/dev/null; $SVC -c "select payload_sha256 from public.agent_action_proposals where id='$1'"; }
reset() {
  $SVC <<SQL >/dev/null 2>&1
alter table public.agent_action_execution_events disable trigger agent_action_execution_events_append_only;
alter table public.agent_action_execution_events disable trigger agent_action_execution_events_no_truncate;
truncate public.agent_action_execution_events, public.agent_action_proposals, public.agent_runs cascade;
alter table public.agent_action_execution_events enable trigger agent_action_execution_events_append_only;
alter table public.agent_action_execution_events enable trigger agent_action_execution_events_no_truncate;
truncate public.credentials, public.projects cascade;
insert into public.organizations (id, name, slug) values ('A','A','a'),('B','B','b') on conflict do nothing;
insert into auth.users (id) values ('$U1'),('$U2') on conflict do nothing;
-- The auth user-insert trigger (handle_new_user, migrations 0010/0114) gives
-- every new auth user their own organization AND an active owner membership.
-- idx_org_members_one_active_user allows one active membership per user, so
-- those bootstrap rows must go before the fixtures insert members into A/B.
delete from public.organization_members where org_id in ('A','B') or user_id in ('$U1','$U2');
insert into public.projects (id, name, org_id) values ('pA','pA','A'),('pB','pB','B');
insert into public.credentials (id, project_id, integration_id, name, encrypted_data, is_valid) values ('credA','pA','github','c','x',true),('credB','pB','github','c','x',true);
insert into public.agent_runs (id, org_id, user_id, project_id, provider, model) values ('runA','A','$U1','pA','openai','m'),('runB','B','$U1','pB','openai','m');
SQL
  rm -f "$OUT"/*
}
propose() { $SVC -c "select public.create_agent_action_proposal('${1:-A}','${2:-pA}','${3:-runA}','$U1','github','${4:-credA}','create_issue','t','s','{\"arguments\":{\"title\":\"${5:-x}\"}}'::jsonb)->>'id'"; }
status() { $SVC -c "select status || ':' || execution_status from public.agent_action_proposals where id='$1'"; }
resolve() { $SVC -c "select coalesce(r->>'error', r->>'status') from (select public.resolve_agent_action_proposal('$1','${2:-A}','$U2','$3','$(HASH $1)') as r) q"; }
resolve_as() { $SVC -c "select coalesce(r->>'error', r->>'status') from (select public.resolve_agent_action_proposal('$1','A','$2','$3','$(HASH $1)') as r) q"; }
revoke() { $SVC -c "select coalesce(r->>'error', r->>'status') from (select public.revoke_agent_action_proposal('$1','${2:-A}','$U2','${3:-$(HASH $1)}') as r) q"; }
claim() { $SVC -c "select coalesce(r->>'error', 'claimed') from (select public.claim_agent_action_proposal_execution('$1','${2:-A}','${3:-$U2}','${4:-$(HASH $1)}') as r) q"; }
# Migration 0239: a claim needs the approving reviewer (U2 here) to still be an active owner or admin, so the
# execution tests give U2 that membership. The member-rule blocks further down build their own memberships.
seed_approver() { $SVC_STRICT -c "insert into public.organization_members (org_id, user_id, email, role, status) values ('A','$U2','u2@x.test','admin','active')" >/dev/null || { echo "FIXTURE FAILED: approver membership"; exit 1; }; }
finish() { $SVC -c "select coalesce(r->>'error', r->>'execution_status') from (select public.finish_agent_action_proposal_execution('$1','A','${2:-$U2}','$3','CODE',5) as r) q"; }
events() { $SVC -c "select string_agg(event_type, ',' order by created_at, event_type) from public.agent_action_execution_events where proposal_id='$1'"; }

# Deterministic race: session 1 does its call and holds its transaction open for 1.5 s; session 2 starts 0.5 s
# later. With the row lock, session 2 waits and then sees the committed result; without it, both succeed.
slow() { $SVC -c "begin; select coalesce(r->>'error', coalesce(r->>'status','claimed')) from (select $1 as r) q; select pg_sleep(1.5); commit;" | head -1; }

reset
P=$(propose)
check "a proposal starts pending and not started" "$(status "$P")" "pending:not_started"
check "an identical proposal in the same run is deduplicated to the same id" "$(propose)" "$P"
check "a proposal for a run of another organization is refused" "$($SVC -c "select public.create_agent_action_proposal('A','pA','runB','$U1','github','credA','create_issue','t','s','{}'::jsonb)->>'error'")" "run_scope_mismatch"
check "a credential of another project is refused" "$(propose A pA runA credB y | tr -d '\n')" ""
check "approving needs the right hash" "$($SVC -c "select public.resolve_agent_action_proposal('$P','A','$U2','approved','$(printf 'a%.0s' $(seq 1 64))')->>'error'")" "payload_hash_mismatch"
check "another organization cannot decide it" "$(resolve "$P" B approved)" "proposal_not_found"
check "approve works" "$(resolve "$P" A approved)" "approved"
check "a decision cannot be changed afterwards" "$(resolve "$P" A rejected)" "proposal_not_pending"
check "an unapproved status value is refused" "$($SVC -c "select public.resolve_agent_action_proposal('$P','A','$U2','executed','$(HASH $P)')->>'error'")" "invalid_status"

reset
P=$(propose); H=$(HASH "$P")
slow "public.resolve_agent_action_proposal('$P','A','$U2','approved','$H')" > "$OUT/s1.txt" &
sleep 0.5
R2=$($SVC -c "select coalesce(r->>'error', r->>'status') from (select public.resolve_agent_action_proposal('$P','A','$U2','rejected','$H') as r) q")
wait
check "a second decision made while the first is still open waits and is then refused (row lock)" "$(cat "$OUT/s1.txt")/$R2" "approved/proposal_not_pending"
check "the first decision stands" "$(status "$P")" "approved:not_started"

reset
P=$(propose)
for i in 1 2 3 4 5 6; do resolve "$P" A approved > "$OUT/a$i.txt" 2>&1 & resolve "$P" A rejected > "$OUT/r$i.txt" 2>&1 & done; wait
check "12 parallel conflicting decisions: exactly one wins" "$(cat "$OUT"/a*.txt "$OUT"/r*.txt | grep -c -E '^(approved|rejected)$')" 1
check "and the other 11 are told it is no longer pending" "$(cat "$OUT"/a*.txt "$OUT"/r*.txt | grep -c proposal_not_pending)" 11

reset
seed_approver
P=$(propose); resolve "$P" A approved >/dev/null; H=$(HASH "$P")
slow "public.claim_agent_action_proposal_execution('$P','A','$U2','$H')" > "$OUT/s1.txt" &
sleep 0.5
R2=$($SVC -c "select coalesce(r->>'error', 'claimed') from (select public.claim_agent_action_proposal_execution('$P','A','$U1','$H') as r) q")
wait
check "a second claim made while the first is still open waits and is then refused (row lock)" "$(cat "$OUT/s1.txt")/$R2" "claimed/execution_already_claimed"
check "only one claim event was written" "$(events "$P")" "claimed"

reset
seed_approver
P=$(propose)
check "an unapproved proposal cannot be claimed" "$(claim "$P")" "proposal_not_approved"
resolve "$P" A approved >/dev/null
check "a claim with the wrong hash is refused" "$(claim "$P" A "$U2" "$(printf 'b%.0s' $(seq 1 64))")" "payload_hash_mismatch"
check "another organization cannot claim it" "$(claim "$P" B)" "proposal_not_found"
for i in $(seq 1 12); do claim "$P" > "$OUT/c$i.txt" 2>&1 & done; wait
check "12 parallel claims: exactly one gets the payload" "$(cat "$OUT"/c*.txt | grep -c '^claimed$')" 1
check "the others are told it is already claimed" "$(cat "$OUT"/c*.txt | grep -c execution_already_claimed)" 11
check "exactly one 'claimed' ledger event" "$(events "$P")" "claimed"
check "a different executor cannot finish someone else's claim" "$(finish "$P" "$U1" succeeded)" "execution_claim_not_owned"
check "the claimant finishes" "$(finish "$P" "$U2" succeeded)" "succeeded"
check "finishing twice is refused" "$(finish "$P" "$U2" failed)" "execution_claim_not_owned"
check "an executed proposal cannot be claimed again" "$(claim "$P")" "execution_already_claimed"
check "the ledger shows claimed then succeeded" "$(events "$P")" "claimed,succeeded"

reset
seed_approver
P=$(propose)
resolve "$P" A approved >/dev/null
$SVC -c "update public.agent_action_proposals set expires_at = now() - interval '1 minute' where id='$P'" >/dev/null
check "an approved proposal that expired cannot be claimed" "$(claim "$P")" "proposal_expired"
P2=$(propose A pA runA credA two)
$SVC -c "update public.agent_action_proposals set expires_at = now() - interval '1 minute' where id='$P2'" >/dev/null
check "a pending proposal that expired cannot be approved" "$(resolve "$P2" A approved)" "proposal_expired"
check "and is recorded as expired" "$(status "$P2")" "expired:not_started"

reset
seed_approver
P=$(propose)
resolve "$P" A approved >/dev/null
check "the approved payload cannot be changed" "$($SVC -c "update public.agent_action_proposals set action_payload='{\"arguments\":{\"title\":\"evil\"}}' where id='$P'" 2>&1 | grep -c immutable)" 1
check "its hash cannot be changed" "$($SVC -c "update public.agent_action_proposals set payload_sha256='$(printf 'c%.0s' $(seq 1 64))' where id='$P'" 2>&1 | grep -c immutable)" 1
$SVC -c "set session_replication_role = replica; update public.agent_action_proposals set action_payload='{\"arguments\":{\"title\":\"evil\"}}' where id='$P'" >/dev/null 2>&1
check "a payload altered behind the trigger is caught at claim time by the stored hash" "$(claim "$P" A "$U2" "$(HASH $P)")" "payload_integrity_failure"

reset
seed_approver
P=$(propose); resolve "$P" A approved >/dev/null; claim "$P" >/dev/null
check "a fresh claim is not reconciled" "$($SVC -c "select public.reconcile_stale_agent_action_proposal_executions('A')")" 0
$SVC -c "update public.agent_action_proposals set execution_attempted_at = now() - interval '5 minutes' where id='$P'" >/dev/null
check "another organization's reconcile does not touch it" "$($SVC -c "select public.reconcile_stale_agent_action_proposal_executions('B')")" 0
check "a claim older than 2 minutes is reconciled to unknown" "$($SVC -c "select public.reconcile_stale_agent_action_proposal_executions('A')")" 1
check "it is now approved:unknown, never retried" "$(status "$P")" "approved:unknown"
check "a late finish from the original process is refused" "$(finish "$P" "$U2" succeeded)" "execution_claim_not_owned"
check "an unknown outcome cannot be claimed again" "$(claim "$P")" "execution_already_claimed"
check "the ledger records the interruption" "$(events "$P")" "claimed,interrupted"

reset
seed_approver
P=$(propose); resolve "$P" A approved >/dev/null; claim "$P" >/dev/null
check "ledger rows cannot be updated" "$($SVC -c "update public.agent_action_execution_events set event_type='failed'" 2>&1 | grep -c append-only)" 1
check "ledger rows cannot be deleted" "$($SVC -c "delete from public.agent_action_execution_events" 2>&1 | grep -c append-only)" 1
check "the ledger cannot be truncated" "$($SVC -c "truncate public.agent_action_execution_events" 2>&1 | grep -c append-only)" 1

# Second reviewer (0086): the person whose run proposed an action cannot approve it when another active
# owner/admin exists; a lone admin may, and it is recorded.
reset
$SVC_STRICT -c "insert into public.organization_members (org_id, user_id, email, role, status) values ('A','$U1','u1@x.test','admin','active')" >/dev/null || { echo "FIXTURE FAILED: lone-admin member setup"; exit 1; }
check "fixture: exactly one active admin in org A" "$($SVC -c "select count(*) from public.organization_members where org_id='A' and status='active' and role in ('owner','admin')")" "1"
P=$(propose)
check "a lone admin may approve their own agent's proposal" "$(resolve_as "$P" "$U1" approved)" "approved"
check "and it is recorded as self-approved" "$($SVC -c "select self_approved from public.agent_action_proposals where id='$P'")" "t"
reset
# The deployed function bodies are asserted too: an overload or a stale
# definition would show up here instead of as a mysterious guard silence.
check "resolve function deployed with the reviewer-rule guard" "$($SVC -c "select position('different_reviewer_required' in pg_get_functiondef('public.resolve_agent_action_proposal(uuid,text,uuid,text,text,text)'::regprocedure)) > 0")" "t"
check "claim function deployed with the executor-rule guard" "$($SVC -c "select position('different_executor_required' in pg_get_functiondef('public.claim_agent_action_proposal_execution(uuid,text,uuid,text)'::regprocedure)) > 0")" "t"
$SVC_STRICT -c "insert into public.organization_members (org_id, user_id, email, role, status) values ('A','$U1','u1@x.test','admin','active'),('A','$U2','u2@x.test','owner','active')" >/dev/null || { echo "FIXTURE FAILED: second-person member setup"; exit 1; }
check "fixture: two active owner/admin members in org A" "$($SVC -c "select count(*) from public.organization_members where org_id='A' and status='active' and role in ('owner','admin')")" "2"
P=$(propose)
check "with another active owner/admin the proposer cannot approve" "$(resolve_as "$P" "$U1" approved)" "different_reviewer_required"
check "the proposal stays pending after the refusal" "$(status "$P")" "pending:not_started"
check "the proposer can still reject" "$(resolve_as "$P" "$U1" rejected)" "rejected"
P2=$(propose A pA runA credA other)
check "the other admin can approve" "$(resolve_as "$P2" "$U2" approved)" "approved"
check "a normal approval is not marked self-approved" "$($SVC -c "select self_approved from public.agent_action_proposals where id='$P2'")" "f"
$SVC -c "update public.organization_members set status='suspended' where org_id='A' and user_id='$U2'" >/dev/null
P3=$(propose A pA runA credA third)
check "a suspended second admin does not count" "$(resolve_as "$P3" "$U1" approved)" "approved"
$SVC -c "update public.organization_members set status='active' where org_id='A' and user_id='$U2'; update public.organization_members set role='member' where org_id='A' and user_id='$U2'" >/dev/null
P4=$(propose A pA runA credA fourth)
check "a plain member does not count as a second reviewer" "$(resolve_as "$P4" "$U1" approved)" "approved"
reset

# Second person at the execute step (0090): the proposer cannot run their own approved action while another
# active owner/admin exists; a lone admin can; a refusal changes nothing and leaves it claimable by someone else.
reset
$SVC_STRICT -c "insert into public.organization_members (org_id, user_id, email, role, status) values ('A','$U1','u1@x.test','admin','active'),('A','$U2','u2@x.test','owner','active')" >/dev/null || { echo "FIXTURE FAILED: second-executor member setup"; exit 1; }
check "fixture: two active owner/admin members in org A for the execute block" "$($SVC -c "select count(*) from public.organization_members where org_id='A' and status='active' and role in ('owner','admin')")" "2"
P=$(propose); resolve "$P" A approved >/dev/null
check "the proposer cannot execute their own action while another admin/owner exists" "$(claim "$P" A "$U1")" "different_executor_required"
check "a refusal changes nothing" "$(status "$P")" "approved:not_started"
check "and writes no ledger event" "$(events "$P")" ""
check "the other admin can execute it" "$(claim "$P" A "$U2")" "claimed"
$SVC -c "update public.organization_members set status='suspended' where org_id='A' and user_id='$U2'" >/dev/null
P2=$(propose A pA runA credA solo); $SVC -c "select public.resolve_agent_action_proposal('$P2','A','$U1','approved','$(HASH $P2)')" >/dev/null
check "a lone admin can approve and execute their own (second admin suspended)" "$(claim "$P2" A "$U1")" "claimed"
$SVC -c "update public.organization_members set status='active', role='member' where org_id='A' and user_id='$U2'" >/dev/null
P3=$(propose A pA runA credA plain); $SVC -c "select public.resolve_agent_action_proposal('$P3','A','$U1','approved','$(HASH $P3)')" >/dev/null
check "a plain member does not count as a second person" "$(claim "$P3" A "$U1")" "claimed"
reset

# Expiry sweep (0085): stored status must match reality without anybody trying to decide/claim.
EXP() { $SVC -c "select public.expire_agent_action_proposals(${1:-500})::text"; }
PAST() { $SVC -c "update public.agent_action_proposals set expires_at = now() - interval '1 minute' where id='$1'" >/dev/null; }
reset
seed_approver
PP=$(propose A pA runA credA pend); PA=$(propose A pA runA credA appr); PF=$(propose A pA runA credA fresh); PR=$(propose A pA runA credA rej); PX=$(propose A pA runA credA ran)
resolve "$PA" A approved >/dev/null; resolve "$PR" A rejected >/dev/null; resolve "$PX" A approved >/dev/null; claim "$PX" >/dev/null
for id in "$PP" "$PA" "$PR" "$PX"; do PAST "$id"; done
check "the sweep reports what it expired" "$(EXP)" '{"pending": 1, "approved": 1}'
check "an overdue pending proposal becomes expired" "$(status "$PP")" "expired:not_started"
check "an overdue approved, never-executed proposal becomes expired" "$(status "$PA")" "expired:not_started"
check "a proposal that is not yet due is left alone" "$(status "$PF")" "pending:not_started"
check "a rejected proposal is left alone" "$(status "$PR")" "rejected:not_started"
check "a proposal whose execution already started is never touched" "$(status "$PX")" "approved:running"
check "a second sweep finds nothing" "$(EXP)" '{"pending": 0, "approved": 0}'
check "an expired proposal cannot be approved afterwards" "$(resolve "$PP" A approved)" "proposal_not_pending"
check "the limit caps one run" "$(reset; for n in a b c; do q=$(propose A pA runA credA $n); PAST "$q"; done; EXP 2)" '{"pending": 2, "approved": 0}'
reset
P=$(propose); H=$(HASH "$P"); PAST "$P"
$SVC -c "begin; select 1 from public.agent_action_proposals where id='$P' for update; select pg_sleep(1.5); commit;" >/dev/null &
sleep 0.5
check "a proposal locked by a decision in flight is skipped, not waited on" "$(EXP)" '{"pending": 0, "approved": 0}'
wait
check "and is picked up by the next sweep" "$(EXP)" '{"pending": 1, "approved": 0}'
reset
check "anon cannot run the expiry sweep" "$(PGOPTIONS= $SVC -c "set role anon; select public.expire_agent_action_proposals()" 2>&1 | grep -c 'permission denied')" 1
check "without the service role claim the sweep refuses" "$(PGOPTIONS= $SVC -c "select public.expire_agent_action_proposals()" 2>&1 | grep -c 'service_role required')" 1

reset
P=$(propose)
check "anon cannot call the decision function" "$(PGOPTIONS= $SVC -c "set role anon; select public.resolve_agent_action_proposal('$P','A','$U2','approved','x')" 2>&1 | grep -c 'permission denied')" 1
check "authenticated cannot claim" "$(PGOPTIONS= $SVC -c "set role authenticated; select public.claim_agent_action_proposal_execution('$P','A','$U2','x')" 2>&1 | grep -c 'permission denied')" 1
check "authenticated cannot read proposals" "$(PGOPTIONS= $SVC -c "set role authenticated; select count(*) from public.agent_action_proposals" 2>&1 | grep -c 'permission denied')" 1
check "without the service role claim the functions refuse" "$(PGOPTIONS= $SVC -c "select public.resolve_agent_action_proposal('$P','A','$U2','approved','x')" 2>&1 | grep -c 'service_role required')" 1

# Approved-proposal revocation (0124): revocation is allowed only before the execution claim.
reset
P=$(propose); resolve "$P" A approved >/dev/null
check "revocation rejects a mismatched payload hash" "$(revoke "$P" A "$(printf 'd%.0s' $(seq 1 64))")" "payload_hash_mismatch"
check "a mismatched hash leaves approval untouched" "$(status "$P")" "approved:not_started"
check "approved unclaimed proposal can be revoked" "$(revoke "$P")" "cancelled"
check "revocation changes status without starting execution" "$(status "$P")" "cancelled:not_started"
check "revocation is appended to the metadata ledger" "$(events "$P")" "revoked"
check "revoked proposal can no longer be claimed" "$(claim "$P")" "proposal_not_approved"
check "revocation cannot be repeated" "$(revoke "$P")" "proposal_not_approved"

reset
P=$(propose); resolve "$P" A approved >/dev/null; PAST "$P"
check "expired approved proposal is reconciled instead of revoked" "$(revoke "$P")" "proposal_expired"
check "expired approval is recorded as expired" "$(status "$P")" "expired:not_started"

reset
seed_approver
P=$(propose); resolve "$P" A approved >/dev/null; claim "$P" >/dev/null
check "claimed proposal cannot be revoked" "$(revoke "$P")" "execution_already_claimed"
check "failed revocation leaves claimed execution unchanged" "$(status "$P")" "approved:running"
check "failed revocation adds no ledger event" "$(events "$P")" "claimed"

# Revoke and claim share the proposal row lock. If revoke wins, the later claim
# must see cancelled; if claim wins, revoke must see a claimed execution.
reset
P=$(propose); resolve "$P" A approved >/dev/null; H=$(HASH "$P")
slow "public.revoke_agent_action_proposal('$P','A','$U2','$H')" > "$OUT/s1.txt" &
sleep 0.5
R2=$($SVC -c "select coalesce(r->>'error', 'claimed') from (select public.claim_agent_action_proposal_execution('$P','A','$U1','$H') as r) q")
wait
check "a claim racing a committed revocation is refused" "$(cat "$OUT/s1.txt")/$R2" "cancelled/proposal_not_approved"
check "revocation race leaves one revoked event and no claim" "$(status "$P")/$(events "$P")" "cancelled:not_started/revoked"

reset
seed_approver
P=$(propose); resolve "$P" A approved >/dev/null; H=$(HASH "$P")
slow "public.claim_agent_action_proposal_execution('$P','A','$U2','$H')" > "$OUT/s1.txt" &
sleep 0.5
R2=$(revoke "$P")
wait
check "revocation racing a committed claim is refused" "$(cat "$OUT/s1.txt")/$R2" "claimed/execution_already_claimed"
check "claim race leaves approval and claim event intact" "$(status "$P")/$(events "$P")" "approved:running/claimed"

reset
check "revocation RPC is deployed with the execution fence" "$($SVC -c "select position('execution_status <> ''not_started''' in pg_get_functiondef('public.revoke_agent_action_proposal(uuid,text,uuid,text)'::regprocedure)) > 0")" "t"
check "revocation is service-role only" "$(PGOPTIONS= $SVC -c "select has_function_privilege('anon','public.revoke_agent_action_proposal(uuid,text,uuid,text)','execute') or has_function_privilege('authenticated','public.revoke_agent_action_proposal(uuid,text,uuid,text)','execute')")" "f"
reset
exit $FAILED

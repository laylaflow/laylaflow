#!/usr/bin/env bash
# Prove the database-backed per-organization skill cap holds under concurrent inserts.
# Run only against the disposable local Supabase database created by test-disposable-db.mjs.
set -euo pipefail

DATABASE_URL="${DATABASE_URL:-postgresql://postgres:postgres@127.0.0.1:54322/postgres}"
ORG_ID="agent-skill-capacity-$(node -e "process.stdout.write(require('node:crypto').randomUUID().replaceAll('-', ''))")"
TMP_DIR="$(mktemp -d)"
REQUESTS=64
cleanup() {
  psql "$DATABASE_URL" -X -q -v ON_ERROR_STOP=1 -c "delete from public.organizations where id='$ORG_ID'" >/dev/null 2>&1 || true
  rm -rf "$TMP_DIR"
}
trap cleanup EXIT

psql "$DATABASE_URL" -X -q -v ON_ERROR_STOP=1 \
  -c "insert into public.organizations(id,name,slug) values('$ORG_ID','Agent skill capacity concurrency test','$ORG_ID')"

insert_skill() {
  local index="$1"
  local output="$TMP_DIR/$index"
  if psql "$DATABASE_URL" -X -q -v ON_ERROR_STOP=1 \
    -c "insert into public.agent_skills(org_id,name,instructions) values('$ORG_ID','Concurrent skill $index','Concurrency procedure $index')"; then
    printf 'accepted\n' > "$output"
  else
    local status=$?
    if grep -q 'Organization agent skill limit reached' "$TMP_DIR/$index.log" 2>/dev/null; then
      printf 'rejected\n' > "$output"
    else
      printf 'failed:%s\n' "$status" > "$output"
    fi
  fi
}

for index in $(seq 1 "$REQUESTS"); do
  insert_skill "$index" >"$TMP_DIR/$index.log" 2>&1 &
done
wait

ACCEPTED="$(awk '$0 == "accepted" { n++ } END { print n + 0 }' "$TMP_DIR"/[0-9]*)"
REJECTED="$(awk '$0 == "rejected" { n++ } END { print n + 0 }' "$TMP_DIR"/[0-9]*)"
FAILED="$(awk '/^failed:/ { n++ } END { print n + 0 }' "$TMP_DIR"/[0-9]*)"
SKILL_COUNT="$(psql "$DATABASE_URL" -X -qAt -v ON_ERROR_STOP=1 -c "select count(*) from public.agent_skills where org_id='$ORG_ID'")"
COUNTER_COUNT="$(psql "$DATABASE_URL" -X -qAt -v ON_ERROR_STOP=1 -c "select skill_count from public.agent_skill_org_capacity where org_id='$ORG_ID'")"

if [[ "$ACCEPTED" != "50" || "$REJECTED" != "14" || "$FAILED" != "0" || "$SKILL_COUNT" != "50" || "$COUNTER_COUNT" != "50" ]]; then
  echo "FAIL: expected 50 accepted, 14 rejected, zero other failures, and both counts at 50." >&2
  echo "accepted=$ACCEPTED rejected=$REJECTED failed=$FAILED rows=$SKILL_COUNT counter=$COUNTER_COUNT" >&2
  for file in "$TMP_DIR"/*.log; do
    if grep -q 'ERROR' "$file"; then cat "$file" >&2; fi
  done
  exit 1
fi

psql "$DATABASE_URL" -X -q -v ON_ERROR_STOP=1 \
  -c "delete from public.agent_skills where org_id='$ORG_ID'"
COUNTER_AFTER_DELETE="$(psql "$DATABASE_URL" -X -qAt -v ON_ERROR_STOP=1 -c "select skill_count from public.agent_skill_org_capacity where org_id='$ORG_ID'")"
if [[ "$COUNTER_AFTER_DELETE" != "0" ]]; then
  echo "FAIL: deleting all skills should return the organization counter to zero; got $COUNTER_AFTER_DELETE" >&2
  exit 1
fi

echo "PASS: 64 concurrent inserts produced exactly 50 skills, rejected 14, and deletion reset the counter."

#!/usr/bin/env bash
# Concurrent duplicate-claim regression test. Run only against disposable local PostgreSQL.
set -euo pipefail

DATABASE_URL="${DATABASE_URL:-postgresql://postgres:postgres@127.0.0.1:54322/postgres}"
command -v psql >/dev/null 2>&1 || { echo 'psql is required' >&2; exit 127; }

suffix="$(node -e "process.stdout.write(require('node:crypto').randomUUID().replaceAll('-', ''))")"
execution="external-write-concurrency-${suffix}"
node="provider-write"
write_key="$(node -e "process.stdout.write(require('node:crypto').createHash('sha256').update(process.argv[1]).digest('hex'))" "${suffix}")"
tmpdir="$(mktemp -d)"
cleanup() {
  psql "$DATABASE_URL" -X -q -v ON_ERROR_STOP=1 -c "delete from public.external_write_ledger where execution_id='${execution}' and node_id='${node}' and write_key='${write_key}';" >/dev/null 2>&1 || true
  rm -rf "$tmpdir"
}
trap cleanup EXIT

claim_sql() {
  psql "$DATABASE_URL" -X -qAt -v ON_ERROR_STOP=1 -c "
    select set_config('request.jwt.claim.role','service_role',false);
    select public.claim_external_write('${execution}','${node}','${write_key}','org-test','create_charge')->>'state';
  " | tail -n 1
}

claim_sql >"$tmpdir/a" & pid_a=$!
claim_sql >"$tmpdir/b" & pid_b=$!
wait "$pid_a"
wait "$pid_b"

claims="$(cat "$tmpdir/a" "$tmpdir/b" | grep -xc 'claimed' || true)"
in_flight="$(cat "$tmpdir/a" "$tmpdir/b" | grep -xc 'in_flight' || true)"
if [[ "$claims" != '1' || "$in_flight" != '1' ]]; then
  echo "Expected one claimed and one in_flight concurrent result; got claimed=${claims}, in_flight=${in_flight}" >&2
  echo "worker A: $(cat "$tmpdir/a"); worker B: $(cat "$tmpdir/b")" >&2
  exit 1
fi

state="$(psql "$DATABASE_URL" -X -qAt -v ON_ERROR_STOP=1 -c "select status from public.external_write_ledger where execution_id='${execution}' and node_id='${node}' and write_key='${write_key}'")"
if [[ "$state" != 'in_flight' ]]; then
  echo "Concurrent claims must leave exactly one durable in_flight row; got ${state}" >&2
  exit 1
fi

echo 'PASS: concurrent duplicate external-write claims produced one claimant and one in_flight replay.'

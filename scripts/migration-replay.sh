#!/usr/bin/env bash
# Restore-drill step 2: apply every migration in supabase/migrations to an EMPTY database, in order,
# and report how long it took, what failed, and a per-table column fingerprint.
#
#   REPLAY_DATABASE_URL=postgresql://postgres@localhost:5432/scratch bash scripts/migration-replay.sh
#
# Safe by design: it refuses to run when the target already has tables in the public schema, so it can
# never be pointed at production by mistake. On a plain Postgres (no Supabase) it creates the small
# stand-ins the migrations expect (auth schema, roles, storage tables). If the pgvector extension is
# missing it rewrites vector columns to float8[] in a temporary copy, which only changes the
# similarity-search columns. Use a real throwaway Supabase project for the full-fidelity drill.
#
# Fingerprint: save the output of this script and of the same query on production
# (see docs/DISASTER_RECOVERY.md, "Compare with production") and diff them.
set -Eeuo pipefail

: "${REPLAY_DATABASE_URL:?Set REPLAY_DATABASE_URL to an empty scratch database}"
command -v psql >/dev/null || { echo "psql is required" >&2; exit 1; }
DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../supabase/migrations" && pwd)"
PSQL=(psql "$REPLAY_DATABASE_URL" -q -X -v ON_ERROR_STOP=1)

existing="$("${PSQL[@]}" -At -c "select count(*) from information_schema.tables where table_schema='public'")"
if [[ "$existing" != "0" ]]; then
  echo "Refusing to run: the public schema already has $existing tables. Use an empty scratch database." >&2
  exit 1
fi

WORK="$(mktemp -d)"; trap 'rm -rf "$WORK"' EXIT
cp "$DIR"/*.sql "$WORK"/

has_vector="$("${PSQL[@]}" -At -c "select count(*) from pg_available_extensions where name='vector'")"
if [[ "$has_vector" == "0" ]]; then
  echo "note: pgvector not installed; replaying with vector columns as float8[] (similarity search not exercised)"
  python3 - "$WORK" <<'PY'
import glob, re, sys
for f in glob.glob(sys.argv[1] + '/*.sql'):
    s = o = open(f).read()
    s = re.sub(r'create extension[^;]*vector[^;]*;', '', s, flags=re.I)
    s = re.sub(r'\b(?:extensions|public)\.vector\b', 'vector', s)
    s = re.sub(r'\bvector\s*\(\s*\d+\s*\)', 'float8[]', s, flags=re.I)
    s = re.sub(r'\(text, vector,', '(text, float8[],', s)
    s = re.sub(r'create\s+(unique\s+)?index[^;]*using\s+(hnsw|ivfflat)[^;]*;', '', s, flags=re.I | re.S)
    s = s.replace('vector_cosine_ops', '')
    if s != o: open(f, 'w').write(s)
PY
  "${PSQL[@]}" <<'SQL'
create function public.vec_dist_stub(a float8[], b float8[]) returns float8 language sql immutable as $$ select 0::float8 $$;
create operator public.<=> (leftarg=float8[], rightarg=float8[], function=public.vec_dist_stub);
create operator public.<-> (leftarg=float8[], rightarg=float8[], function=public.vec_dist_stub);
SQL
fi

has_auth="$("${PSQL[@]}" -At -c "select count(*) from information_schema.schemata where schema_name='auth'")"
if [[ "$has_auth" == "0" ]]; then
  echo "note: no auth schema; creating Supabase stand-ins"
  "${PSQL[@]}" <<'SQL'
do $$ begin
  if not exists (select 1 from pg_roles where rolname='anon') then create role anon nologin; end if;
  if not exists (select 1 from pg_roles where rolname='authenticated') then create role authenticated nologin; end if;
  if not exists (select 1 from pg_roles where rolname='service_role') then create role service_role nologin bypassrls; end if;
end $$;
create schema auth; create schema extensions; create schema storage; create schema vault;
create table auth.users (id uuid primary key default gen_random_uuid(), email text, raw_user_meta_data jsonb default '{}', created_at timestamptz default now(), encrypted_password text, email_confirmed_at timestamptz);
create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true),'')::uuid $$;
create function auth.role() returns text language sql stable as $$ select 'anon' $$;
create function auth.jwt() returns jsonb language sql stable as $$ select '{}'::jsonb $$;
create table storage.buckets (id text primary key, name text, public boolean default false, file_size_limit bigint, allowed_mime_types text[]);
create table storage.objects (id uuid default gen_random_uuid() primary key, bucket_id text, name text, owner uuid, metadata jsonb);
create extension if not exists pgcrypto; create extension if not exists pg_trgm; create extension if not exists citext;
SQL
fi

ok=0; fail=0; start=$(date +%s)
for f in $(ls "$WORK" | LC_ALL=C sort); do
  if out="$("${PSQL[@]}" --single-transaction -f "$WORK/$f" 2>&1)"; then ok=$((ok+1))
  else fail=$((fail+1)); echo "FAILED $f"; echo "$out" | grep -m2 -E 'ERROR|FATAL' | sed 's/^/    /'; fi
done
echo "applied $ok migrations, $fail failed, $(( $(date +%s) - start )) seconds"

echo "--- column fingerprint (table, 6-char hash of its columns) ---"
"${PSQL[@]}" -At -c "select table_name || ' ' || left(md5(cols),6) from (select table_name, string_agg(column_name || ':' || data_type || ':' || is_nullable, ',' order by column_name) as cols from information_schema.columns where table_schema='public' group by table_name) t order by table_name"
[[ "$fail" == "0" ]]

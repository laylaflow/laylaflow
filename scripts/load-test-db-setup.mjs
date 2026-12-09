/**
 * Builds a DISPOSABLE local Postgres database for scripts/load-test-queue.ts: a Supabase-like preamble (roles, auth
 * schema), stand-ins for pgvector (float8[] and no-op distance operators, so the knowledge-base tables can still be
 * created), then every migration in order.
 *
 *   node scripts/load-test-db-setup.mjs [postgres://postgres@127.0.0.1:54322/postgres] [database-name]
 *
 * Refuses anything that is not localhost. DROPS and recreates the named database (default "lt"). Two migrations that
 * need Supabase Storage (155, 206) are expected to fail; the queue does not use them. Needs psql on PATH.
 */
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const admin = process.argv[2] ?? 'postgres://postgres@127.0.0.1:54322/postgres'
const dbName = process.argv[3] ?? 'lt'
if (!/^[a-z_][a-z0-9_]{0,40}$/.test(dbName)) { console.error('Database name must be lowercase letters, digits and underscores'); process.exit(2) }
const u = new URL(admin)
if (!['127.0.0.1', 'localhost', '::1', '[::1]'].includes(u.hostname)) { console.error(`Refusing: the database host must be localhost (got ${u.hostname})`); process.exit(2) }
const target = new URL(admin); target.pathname = `/${dbName}`

const psql = (url, args, input) => spawnSync('psql', [url, '-X', '-q', ...args], { encoding: 'utf8', input, env: { ...process.env, PGOPTIONS: '-c client_min_messages=warning' } })
const must = (result, what) => { if (result.status !== 0) { console.error(`${what} failed:\n${result.stderr}`); process.exit(1) } }

must(psql(admin, ['-c', `drop database if exists ${dbName}`]), 'drop database')
must(psql(admin, ['-c', `create database ${dbName}`]), 'create database')

const preamble = `
do $$ begin
  if not exists (select 1 from pg_roles where rolname = 'anon') then create role anon nologin; end if;
  if not exists (select 1 from pg_roles where rolname = 'authenticated') then create role authenticated nologin; end if;
  if not exists (select 1 from pg_roles where rolname = 'service_role') then create role service_role nologin bypassrls; end if;
  if not exists (select 1 from pg_roles where rolname = 'supabase_admin') then create role supabase_admin nologin; end if;
  if not exists (select 1 from pg_roles where rolname = 'authenticator') then create role authenticator nologin; end if;
end $$;
create schema if not exists auth; create schema if not exists extensions;
create table if not exists auth.users (id uuid primary key default gen_random_uuid(), email text, encrypted_password text, raw_user_meta_data jsonb default '{}', created_at timestamptz default now());
create or replace function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
create or replace function auth.role() returns text language sql stable as $$ select coalesce(nullif(current_setting('request.jwt.claim.role', true), ''), 'anon') $$;
create or replace function auth.jwt() returns jsonb language sql stable as $$ select '{}'::jsonb $$;
create extension if not exists pgcrypto; create extension if not exists pg_trgm; create extension if not exists "uuid-ossp"; create extension if not exists citext; create extension if not exists btree_gin; create extension if not exists unaccent;
grant usage on schema public, auth, extensions to anon, authenticated, service_role;
create or replace function public._vec_dist(a float8[], b float8[]) returns float8 language sql immutable as $$ select 0::float8 $$;
create operator public.<=> (leftarg = float8[], rightarg = float8[], function = public._vec_dist);
create operator public.<-> (leftarg = float8[], rightarg = float8[], function = public._vec_dist);
create operator public.<#> (leftarg = float8[], rightarg = float8[], function = public._vec_dist);
`
must(psql(target.toString(), [], preamble), 'preamble')

const dir = join(process.cwd(), 'supabase/migrations')
const scratch = mkdtempSync(join(tmpdir(), 'lt-setup-'))
let applied = 0
const failed = []
for (const file of readdirSync(dir).filter(f => f.endsWith('.sql')).sort()) {
  let sql = readFileSync(join(dir, file), 'utf8')
  sql = sql.replace(/create\s+extension\s+if\s+not\s+exists\s+vector[^;]*;/gi, '')
  sql = sql.replace(/create\s+(unique\s+)?index[^;]*?using\s+(hnsw|ivfflat)[^;]*;/gis, '')
  sql = sql.replace(/extensions\.vector(\(\d+\))?/g, 'float8[]').replace(/\bvector\(\d+\)/g, 'float8[]')
  const path = join(scratch, 'm.sql')
  writeFileSync(path, sql)
  const result = psql(target.toString(), ['-v', 'ON_ERROR_STOP=1', '-1', '-f', path])
  if (result.status === 0) applied += 1
  else failed.push(`${file}: ${(result.stderr.trim().split('\n')[0] ?? '').slice(-160)}`)
}
rmSync(scratch, { recursive: true, force: true })
console.log(`Database "${dbName}" ready: ${applied} migrations applied, ${failed.length} failed.`)
for (const line of failed) console.log(`  ${line}`)
const expected = failed.every(line => /storage\.buckets/.test(line))
if (!expected) { console.error('Unexpected migration failures: the queue test may not be valid on this database.'); process.exit(1) }

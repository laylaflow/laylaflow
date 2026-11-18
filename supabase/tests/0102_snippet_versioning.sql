-- Reusable workflow components (work package 2.5): versioned snippet
-- contracts (migration 0111).
--
-- Layer 1: structural assertions (columns, defaults, constraints, GIN index,
--   row level security still enabled).
-- Layer 2: functional assertions — new rows start at version 1 with the
--   canonical type summary, content_version is fenced to positive revisions,
--   the type summary is bounded, and the optimistic-guard update form works.

-- ── Layer 1: structure ──────────────────────────────────────────────────────

do $$
begin
  if not exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'workflow_snippets'
      and column_name = 'content_version' and is_nullable = 'NO' and column_default = '1'
  ) then
    raise exception 'FAIL: workflow_snippets.content_version must exist as not null default 1';
  end if;
  if not exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'workflow_snippets'
      and column_name = 'node_types' and is_nullable = 'NO' and udt_name = '_text'
  ) then
    raise exception 'FAIL: workflow_snippets.node_types must exist as a not null text array';
  end if;
  if not exists (
    select 1 from pg_constraint c
    join pg_class t on t.oid = c.conrelid
    join pg_namespace n on n.oid = t.relnamespace
    where n.nspname = 'public' and t.relname = 'workflow_snippets' and c.conname = 'workflow_snippets_content_version_range'
  ) then
    raise exception 'FAIL: the content_version range constraint must exist';
  end if;
  if not exists (
    select 1 from pg_constraint c
    join pg_class t on t.oid = c.conrelid
    join pg_namespace n on n.oid = t.relnamespace
    where n.nspname = 'public' and t.relname = 'workflow_snippets' and c.conname = 'workflow_snippets_node_types_cardinality'
  ) then
    raise exception 'FAIL: the node_types cardinality constraint must exist';
  end if;
  if not exists (
    select 1 from pg_indexes
    where schemaname = 'public' and tablename = 'workflow_snippets'
      and indexname = 'workflow_snippets_node_types_idx' and indexdef ilike '%gin%'
  ) then
    raise exception 'FAIL: the node_types GIN index must exist';
  end if;
  if not (select relrowsecurity from pg_class where oid = 'public.workflow_snippets'::regclass) then
    raise exception 'FAIL: row level security must stay enabled on workflow_snippets after the alteration';
  end if;
end $$;

-- ── Layer 2: functional version and compatibility semantics ─────────────────

insert into public.organizations (id, name, slug) values ('sv-org', 'Snippet Versioning Org', 'sv-org-slug');

-- A new row starts at revision 1 with an empty type summary; the API writes
-- the canonical summary explicitly on every content write.
do $$
declare
  v_version integer;
  v_types text[];
begin
  insert into public.workflow_snippets (org_id, created_by, name, nodes, edges, node_count, node_types)
    values ('sv-org', '11111111-1111-1111-1111-111111111111', 'Versioning defaults', '[{"id":"a","type":"http_request","position":{"x":0,"y":0},"data":{}}]'::jsonb, '[]'::jsonb, 1, array['http_request'])
    returning content_version, node_types into v_version, v_types;
  if v_version is distinct from 1 then
    raise exception 'FAIL: a fresh snippet must start at content_version 1, got %', v_version;
  end if;
  if v_types is distinct from array['http_request'] then
    raise exception 'FAIL: the stored type summary must round-trip unchanged, got %', v_types;
  end if;
end $$;

-- content_version is fenced to positive revisions (it doubles as the
-- optimistic-concurrency token, so zero/negative revisions must not exist).
do $$
begin
  begin
    insert into public.workflow_snippets (org_id, created_by, name, nodes, node_count, content_version)
      values ('sv-org', '11111111-1111-1111-1111-111111111111', 'Version floor', '[]'::jsonb, 1, 0);
    raise exception 'FAIL: content_version 0 must be rejected by the range constraint';
  exception when check_violation then
    null; -- expected
  end;
end $$;

-- The type summary stays within the snippet size bound (at most one entry
-- per step).
do $$
begin
  begin
    insert into public.workflow_snippets (org_id, created_by, name, nodes, node_count, node_types)
      values ('sv-org', '11111111-1111-1111-1111-111111111111', 'Type summary bound', '[]'::jsonb, 1,
        (select array_agg('type_' || g order by g) from generate_series(1, 101) g));
    raise exception 'FAIL: a 101-entry node_types summary must be rejected by the cardinality constraint';
  exception when check_violation then
    null; -- expected
  end;
end $$;

-- The optimistic-guard update form: a write fenced on the read revision
-- lands exactly once and bumps the version; a write fenced on a stale
-- revision touches nothing.
do $$
declare
  v_updated integer;
begin
  update public.workflow_snippets
  set content_version = content_version + 1, node_types = array['slack_message']
  where name = 'Versioning defaults' and org_id = 'sv-org' and content_version = 1;
  if not found then
    raise exception 'FAIL: an update fenced on the current revision must apply';
  end if;
  select content_version into v_updated from public.workflow_snippets where name = 'Versioning defaults' and org_id = 'sv-org';
  if v_updated is distinct from 2 then
    raise exception 'FAIL: the applied update must bump content_version to 2, got %', v_updated;
  end if;
  update public.workflow_snippets
  set node_types = array['stale_write']
  where name = 'Versioning defaults' and org_id = 'sv-org' and content_version = 1;
  if found then
    raise exception 'FAIL: an update fenced on a stale revision must not apply';
  end if;
end $$;

delete from public.workflow_snippets where org_id = 'sv-org';
delete from public.organizations where id = 'sv-org';

do $$ begin raise notice 'PASS: snippet versioning (columns/defaults, constraints, GIN index, RLS intact, revision fencing, type-summary round-trip)'; end $$;

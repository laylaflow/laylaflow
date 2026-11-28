-- Reusable workflow components (work package 2.5): versioned snippet
-- contracts on the existing workflow_snippets table. Snippets stay
-- immutable-with-revision: replacing the content bumps content_version
-- under an optimistic guard instead of mutating history silently, and a
-- canonical node-type summary stored beside the payload powers
-- compatibility checks (missing/deprecated component detection) without
-- re-parsing the jsonb payload on every read.
--
-- Existing rows keep their identity: content_version defaults to 1 (the
-- snippet as created) and node_types is backfilled from the stored payload
-- below, so no row is silently "unversioned".

alter table public.workflow_snippets
  add column if not exists content_version integer not null default 1,
  add column if not exists node_types text[] not null default array[]::text[];

-- Backfill the canonical type summary for rows created before this
-- migration. The API maintains the column from the sanitized payload on
-- every write; this only fills history.
update public.workflow_snippets s
set node_types = coalesce((
  select array_agg(distinct elem->>'type' order by elem->>'type')
  from jsonb_array_elements(s.nodes) elem
  where jsonb_typeof(elem) = 'object' and elem ? 'type'
), array[]::text[])
where jsonb_typeof(s.nodes) = 'array';

-- content_version is also the optimistic-concurrency token for updates, so
-- it must stay a positive revision number; node_types stays within the
-- snippet size bound (one entry per step at most).
-- Postgres has no "add constraint if not exists", so drop first to stay re-runnable.
alter table public.workflow_snippets
  drop constraint if exists workflow_snippets_content_version_range,
  drop constraint if exists workflow_snippets_node_types_cardinality;
alter table public.workflow_snippets
  add constraint workflow_snippets_content_version_range
    check (content_version between 1 and 100000),
  add constraint workflow_snippets_node_types_cardinality
    check (cardinality(node_types) <= 100);

-- Compatibility queries ("which saved snippets use a discontinued step
-- type?") filter on node_types directly, without re-parsing the payload.
create index if not exists workflow_snippets_node_types_idx
  on public.workflow_snippets using gin (node_types);

comment on column public.workflow_snippets.content_version is 'Revision count of the snippet content: 1 when created, incremented by the API whenever nodes/edges are replaced under an optimistic guard. Metadata-only edits (name/description) do not bump it.';
comment on column public.workflow_snippets.node_types is 'Canonical sorted distinct step types in the sanitized payload, maintained by the API on every content write. Powers missing/deprecated component checks without re-parsing the jsonb payload.';

do $$
begin
  if not exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'workflow_snippets'
      and column_name = 'content_version' and is_nullable = 'NO'
      and column_default = '1'
  ) then
    raise exception 'FAIL: workflow_snippets.content_version must exist as not null default 1';
  end if;
  if not exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'workflow_snippets'
      and column_name = 'node_types' and is_nullable = 'NO'
      and udt_name = '_text'
  ) then
    raise exception 'FAIL: workflow_snippets.node_types must exist as a not null text array';
  end if;
end $$;

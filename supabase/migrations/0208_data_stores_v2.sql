-- 0208_data_stores_v2.sql
-- Data stores v2:
--   * typed columns (data_stores.columns): [{ name, type: text|number|boolean|date|json, required?, unique? }]
--   * row expiry: data_stores.ttl_days sets data_store_rows.expires_at on every write
--   * unique columns and the row cap enforced atomically in one function (no check-then-write race)
--   * atomic increment (the node used to read, add and write, which lost updates under concurrency and
--     started from zero for any key past the first 500 rows)
--   * reusable data structures: named column sets an organization can apply to new stores

alter table public.data_stores add column if not exists columns jsonb not null default '[]'::jsonb;
alter table public.data_stores add column if not exists ttl_days integer check (ttl_days is null or ttl_days between 1 and 365);
alter table public.data_store_rows add column if not exists expires_at timestamptz;
create index if not exists idx_data_store_rows_expires on public.data_store_rows (expires_at) where expires_at is not null;

create table if not exists public.data_structures (
  id text primary key default ('dst-' || replace(gen_random_uuid()::text, '-', '')),
  org_id text not null references public.organizations(id) on delete cascade,
  name text not null check (length(name) between 1 and 120),
  description text not null default '',
  columns jsonb not null default '[]'::jsonb,
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  unique (org_id, name)
);
alter table public.data_structures enable row level security;
revoke all on public.data_structures from anon, authenticated;

create or replace function public.data_store_write(
  p_store_id text,
  p_key text,
  p_value jsonb,
  p_max_rows integer
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_columns jsonb;
  v_ttl integer;
  v_expires timestamptz;
  v_col text;
  v_existing text;
  v_count integer;
  v_row data_store_rows%rowtype;
begin
  perform pg_advisory_xact_lock(hashtextextended(p_store_id, 776433));
  select columns, ttl_days into v_columns, v_ttl from data_stores where id = p_store_id;
  if not found then return jsonb_build_object('ok', false, 'code', 'STORE_NOT_FOUND'); end if;

  delete from data_store_rows where store_id = p_store_id and expires_at is not null and expires_at <= now();

  if jsonb_typeof(p_value) = 'object' then
    for v_col in
      select c->>'name' from jsonb_array_elements(v_columns) c where coalesce((c->>'unique')::boolean, false)
    loop
      if p_value ? v_col and jsonb_typeof(p_value -> v_col) <> 'null' and (p_value ->> v_col) <> '' then
        select key into v_existing from data_store_rows
        where store_id = p_store_id and key <> p_key and jsonb_typeof(value) = 'object' and value ->> v_col = p_value ->> v_col
        limit 1;
        if found then
          return jsonb_build_object('ok', false, 'code', 'UNIQUE_VIOLATION', 'column', v_col, 'existingKey', v_existing);
        end if;
      end if;
    end loop;
  end if;

  if not exists (select 1 from data_store_rows where store_id = p_store_id and key = p_key) then
    select count(*) into v_count from data_store_rows where store_id = p_store_id;
    if v_count >= p_max_rows then return jsonb_build_object('ok', false, 'code', 'STORE_FULL'); end if;
  end if;

  v_expires := case when v_ttl is null then null else now() + make_interval(days => v_ttl) end;
  insert into data_store_rows (store_id, key, value, expires_at)
  values (p_store_id, p_key, p_value, v_expires)
  on conflict (store_id, key) do update set value = excluded.value, expires_at = excluded.expires_at, updated_at = now()
  returning * into v_row;

  return jsonb_build_object('ok', true, 'row', jsonb_build_object(
    'id', v_row.id, 'store_id', v_row.store_id, 'key', v_row.key, 'value', v_row.value,
    'created_at', v_row.created_at, 'updated_at', v_row.updated_at));
end;
$$;

create or replace function public.data_store_increment(
  p_store_id text,
  p_key text,
  p_amount numeric,
  p_max_rows integer
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_ttl integer;
  v_current jsonb;
  v_previous numeric;
  v_next numeric;
  v_count integer;
  v_expires timestamptz;
begin
  perform pg_advisory_xact_lock(hashtextextended(p_store_id, 776433));
  select ttl_days into v_ttl from data_stores where id = p_store_id;
  if not found then return jsonb_build_object('ok', false, 'code', 'STORE_NOT_FOUND'); end if;

  delete from data_store_rows where store_id = p_store_id and expires_at is not null and expires_at <= now();

  select value into v_current from data_store_rows where store_id = p_store_id and key = p_key;
  if found then
    if jsonb_typeof(v_current) = 'number' then v_previous := (v_current #>> '{}')::numeric;
    elsif jsonb_typeof(v_current) = 'string' and (v_current #>> '{}') ~ '^\s*-?[0-9]+(\.[0-9]+)?\s*$' then v_previous := trim(v_current #>> '{}')::numeric;
    else return jsonb_build_object('ok', false, 'code', 'NOT_A_NUMBER'); end if;
  else
    select count(*) into v_count from data_store_rows where store_id = p_store_id;
    if v_count >= p_max_rows then return jsonb_build_object('ok', false, 'code', 'STORE_FULL'); end if;
    v_previous := 0;
  end if;

  v_next := v_previous + p_amount;
  v_expires := case when v_ttl is null then null else now() + make_interval(days => v_ttl) end;
  insert into data_store_rows (store_id, key, value, expires_at)
  values (p_store_id, p_key, to_jsonb(v_next), v_expires)
  on conflict (store_id, key) do update set value = excluded.value, expires_at = excluded.expires_at, updated_at = now();

  return jsonb_build_object('ok', true, 'previous', v_previous, 'value', v_next);
end;
$$;

revoke all on function public.data_store_write(text, text, jsonb, integer) from public, anon, authenticated;
revoke all on function public.data_store_increment(text, text, numeric, integer) from public, anon, authenticated;
grant execute on function public.data_store_write(text, text, jsonb, integer) to service_role;
grant execute on function public.data_store_increment(text, text, numeric, integer) to service_role;

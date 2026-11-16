-- Persistent workflow data stores: small, org-scoped key/value collections a
-- workflow can read and write between runs (cursors, dedup lists, counters,
-- lookup tables). Supabase/Postgres is the single source of truth; the app
-- reaches these tables only through the service-role client, so RLS is
-- enabled without policies like every other table in this schema.

create table if not exists data_stores (
  id text primary key default ('ds-' || replace(gen_random_uuid()::text, '-', '')),
  org_id text not null references organizations(id) on delete cascade,
  name text not null,
  description text not null default '',
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (org_id, name)
);

create table if not exists data_store_rows (
  id text primary key default ('dsr-' || replace(gen_random_uuid()::text, '-', '')),
  store_id text not null references data_stores(id) on delete cascade,
  key text not null,
  value jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (store_id, key)
);

alter table data_stores enable row level security;
alter table data_store_rows enable row level security;

create index if not exists idx_data_stores_org_id on data_stores(org_id);
create index if not exists idx_data_store_rows_store_id on data_store_rows(store_id);
create index if not exists idx_data_store_rows_key on data_store_rows(store_id, key);

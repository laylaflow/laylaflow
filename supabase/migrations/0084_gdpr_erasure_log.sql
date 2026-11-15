-- 0084_gdpr_erasure_log.sql
-- GDPR erasure audit log — records every time user data is erased,
-- for compliance audit purposes. Strictly additive: new table only.

create table if not exists gdpr_erasure_log (
  id text primary key default ('erasure-' || replace(gen_random_uuid()::text, '-', '')),
  user_id uuid not null,
  user_email text not null default '',
  deleted_tables jsonb not null default '{}'::jsonb,
  anonymized boolean not null default true,
  created_at timestamptz not null default now()
);

-- Service-role only — RLS is enabled but no policy is added, so only
-- the service-role key (supabaseAdmin) can read/write this table. The
-- browser anon key is rejected.
alter table gdpr_erasure_log enable row level security;

create index if not exists gdpr_erasure_log_user_id_idx on gdpr_erasure_log (user_id);
create index if not exists gdpr_erasure_log_created_at_idx on gdpr_erasure_log (created_at desc);

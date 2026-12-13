-- Custom row key field per Data Store table.
-- NULL means the default identifier name "key", so existing tables behave exactly as before.
-- Additive only: no existing rows, functions or policies change.

alter table public.data_stores
  add column if not exists key_field text;

alter table public.data_stores
  drop constraint if exists data_stores_key_field_check;

alter table public.data_stores
  add constraint data_stores_key_field_check
  check (key_field is null or key_field ~ '^[a-z_][a-z0-9_]{0,63}$');

comment on column public.data_stores.key_field is
  'Name of the business identifier field for this table (for example email or invoice_id). NULL means the default "key".';

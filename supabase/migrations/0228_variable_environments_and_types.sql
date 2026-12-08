-- 0228_variable_environments_and_types.sql
-- A variable can now hold a different value per environment ("test" runs vs "production" runs) and has a type
-- (text, number, boolean, url, json). environment 'all' is the fallback used when no environment-specific value exists.
alter table public.org_variables
  add column if not exists environment text not null default 'all' check (environment in ('all', 'test', 'production')),
  add column if not exists type text not null default 'text' check (type in ('text', 'number', 'boolean', 'url', 'json'));

alter table public.org_variables drop constraint if exists org_variables_org_id_key_key;
alter table public.org_variables
  add constraint org_variables_org_id_key_environment_key unique (org_id, key, environment);

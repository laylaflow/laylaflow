-- Workspace variables can be secrets. A secret's value is stored as a credential-vault envelope
-- and is never returned by the API after saving. Additive only: existing rows stay plain text.

alter table public.org_variables
  add column if not exists is_secret boolean not null default false;

comment on column public.org_variables.is_secret is
  'When true, value holds a credential-vault envelope (encrypted with the org id as context). Never returned to clients.';

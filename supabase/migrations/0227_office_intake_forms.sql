-- 0223_office_intake_forms.sql
-- A public form link for an office. Anyone with the link can send a name, an email and a message, which starts a
-- run at the first desk. The code in the link is random, can be turned off, and can be replaced to revoke old links.
-- Service-role only: the public page and the settings screen both go through the server.

create table if not exists public.office_intake_forms (
  org_id text primary key references public.organizations(id) on delete cascade,
  code text not null unique check (length(code) between 20 and 40),
  enabled boolean not null default true,
  title text not null default 'Contact us' check (length(title) <= 80),
  intro text not null default '' check (length(intro) <= 500),
  thanks text not null default 'Thanks, we received your message.' check (length(thanks) <= 300),
  updated_by uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table public.office_intake_forms enable row level security;
revoke all on public.office_intake_forms from anon, authenticated;

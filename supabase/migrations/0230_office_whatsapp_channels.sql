-- 0228_office_whatsapp_channels.sql
-- A WhatsApp number wired to an office. A customer's message to that number starts a run at the first desk.
-- Each office gets its own private webhook code and verify token, and keeps its own Meta app secret (sealed by the
-- app before it is stored) to check that a message really came from Meta. One phone number belongs to one office.
-- Service-role only: the webhook and the settings screen both go through the server.

create table if not exists public.office_whatsapp_channels (
  org_id text primary key references public.organizations(id) on delete cascade,
  code text not null unique check (length(code) between 20 and 40),
  verify_token text not null check (length(verify_token) between 20 and 80),
  app_secret_enc text,
  phone_number_id text unique check (phone_number_id is null or phone_number_id ~ '^[0-9]{5,30}$'),
  enabled boolean not null default false,
  updated_by uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table public.office_whatsapp_channels enable row level security;
revoke all on public.office_whatsapp_channels from anon, authenticated;

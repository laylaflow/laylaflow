-- Optional shared passcode for a public form (webhook_trigger or form_trigger node).
-- Only the salted scrypt hash is stored, never in the workflow definition.
-- Rows are read and written by the server with the service role. Browsers get no access.
create table if not exists public.form_passcodes (
  webhook_id text primary key references public.webhooks(id) on delete cascade,
  salt text not null check (char_length(salt) = 32),
  hash text not null check (char_length(hash) = 64),
  updated_at timestamptz not null default now()
);

alter table public.form_passcodes enable row level security;

revoke all on table public.form_passcodes from anon, authenticated;

drop policy if exists form_passcodes_deny_browser_access on public.form_passcodes;
create policy form_passcodes_deny_browser_access
  on public.form_passcodes
  for all
  to anon, authenticated
  using (false)
  with check (false);

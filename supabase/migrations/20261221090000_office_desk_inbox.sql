-- Virtual Office desk inbox: an owner or admin can leave a short note for a desk. The AI Employee seated at the
-- desk reads its unread notes at the start of its next step and each note is marked read once that step succeeds.
-- Service-role only: the app reads and writes this table through the server, never from the browser.
--
-- Rollback: drop table if exists public.office_desk_messages;
-- (nothing else depends on it; the app treats a missing table as an empty inbox only after this is re-applied).

create table if not exists public.office_desk_messages (
  id text primary key default ('odm-' || replace(gen_random_uuid()::text, '-', '')),
  org_id text not null references public.organizations(id) on delete cascade,
  to_desk_code text not null check (to_desk_code ~ '^DESK-[0-9]{2,4}$'),
  from_user_id uuid references auth.users(id) on delete set null,
  body text not null check (length(btrim(body)) between 1 and 600),
  read_at timestamptz,
  read_by_run_id text,
  created_at timestamptz not null default now()
);

create index if not exists office_desk_messages_unread_idx
  on public.office_desk_messages (org_id, to_desk_code, created_at)
  where read_at is null;
create index if not exists office_desk_messages_desk_idx
  on public.office_desk_messages (org_id, to_desk_code, created_at desc);

alter table public.office_desk_messages enable row level security;
revoke all on public.office_desk_messages from anon, authenticated;

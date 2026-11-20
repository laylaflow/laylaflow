-- One-time recovery codes for two-factor sign-in.
--
-- Supabase Auth runs the authenticator-app factor itself but has no recovery codes. A person who loses
-- their phone would otherwise be locked out for good. We store only a SHA-256 hash of each code (the codes
-- are long and random, so a fast hash is appropriate), show the plain codes once when two-factor is
-- turned on, and mark a code used the moment it works. Using one turns two-factor off so the person
-- can sign in and set it up again on a new device.
--
-- Written and read only by the API with the service role; no direct client access.

create table if not exists public.mfa_recovery_codes (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  code_hash text not null,
  used_at timestamptz,
  created_at timestamptz not null default now(),
  unique (user_id, code_hash)
);

create index if not exists mfa_recovery_codes_user_idx on public.mfa_recovery_codes (user_id) where used_at is null;

alter table public.mfa_recovery_codes enable row level security;
revoke all on public.mfa_recovery_codes from public, anon, authenticated;
grant all on public.mfa_recovery_codes to service_role;

do $$
begin
  if not (select relrowsecurity from pg_class where oid = 'public.mfa_recovery_codes'::regclass) then
    raise exception 'FAIL: mfa_recovery_codes must have row level security enabled';
  end if;
end $$;

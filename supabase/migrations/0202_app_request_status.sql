-- 0202_app_request_status.sql
-- The platform team marks a requested app as built or declined so the list shows what is still open.
-- Still service-role only: browsers never read or write this table.

alter table public.app_requests
  add column if not exists status text not null default 'open',
  add column if not exists status_updated_at timestamptz;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'app_requests_status_check') then
    alter table public.app_requests
      add constraint app_requests_status_check check (status in ('open', 'built', 'declined'));
  end if;
end $$;

create index if not exists app_requests_status_created_idx on public.app_requests (status, created_at desc);

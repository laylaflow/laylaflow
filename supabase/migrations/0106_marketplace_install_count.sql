-- 0106_marketplace_install_count.sql
-- The marketplace install code calls increment_install_count(listing_id), which was never created,
-- so a listing's install_count never went up. This adds it. The increment is one statement, so two
-- installs at the same moment both count.

create or replace function public.increment_install_count(listing_id text)
returns void
language sql
security definer
set search_path = public
as $$
  update marketplace_listings set install_count = install_count + 1 where id = listing_id;
$$;

revoke all on function public.increment_install_count(text) from public, anon, authenticated;
grant execute on function public.increment_install_count(text) to service_role;

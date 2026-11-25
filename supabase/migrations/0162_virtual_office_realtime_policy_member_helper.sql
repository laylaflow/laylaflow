-- Virtual Office live channel was refused with "Unauthorized" for every user.
-- Migration 0147 revoked browser (authenticated) SELECT on organization_members,
-- but the realtime.messages policies from 0053 read that table directly, so the
-- policy subquery failed and presence/broadcast never connected ("Connecting…").
-- Use the existing SECURITY DEFINER helper public.is_org_member(text) instead.

drop policy if exists "virtual office members can receive realtime" on realtime.messages;
create policy "virtual office members can receive realtime"
on realtime.messages for select to authenticated
using (
  extension in ('broadcast', 'presence')
  and realtime.topic() like 'virtual-office:%'
  and public.is_org_member(substr(realtime.topic(), 16))
);

drop policy if exists "virtual office members can publish realtime" on realtime.messages;
create policy "virtual office members can publish realtime"
on realtime.messages for insert to authenticated
with check (
  extension in ('broadcast', 'presence')
  and realtime.topic() like 'virtual-office:%'
  and public.is_org_member(substr(realtime.topic(), 16))
);

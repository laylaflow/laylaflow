-- Read-only "viewer" role.
-- Viewers can sign in and read what members can read, but the API refuses every
-- write on their behalf (see createHandlers in src/lib/api-handler.ts).
-- Only the allowed-role lists change; no data is touched.

alter table profiles drop constraint if exists profiles_role_check;
alter table profiles add constraint profiles_role_check
  check (role in ('owner', 'admin', 'member', 'viewer'));

alter table organization_members drop constraint if exists organization_members_role_check;
alter table organization_members add constraint organization_members_role_check
  check (role in ('owner', 'admin', 'member', 'viewer'));

-- The three membership functions hard-code the allowed roles. Rewrite each from
-- its live definition so nothing else about them changes. Re-running is a no-op.
do $$
declare
  fname text;
  def text;
  patched text;
begin
  foreach fname in array array[
    'update_organization_member_role',
    'activate_existing_organization_member',
    'create_organization_invitation'
  ] loop
    select pg_get_functiondef(p.oid) into def
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname = fname and p.prokind = 'f';
    if def is null then raise exception 'function % not found', fname; end if;
    if position($q$('owner','admin','member','viewer')$q$ in def) > 0 then continue; end if;
    patched := replace(def, $q$('owner','admin','member')$q$, $q$('owner','admin','member','viewer')$q$);
    if patched = def then raise exception 'function % has no role list to extend', fname; end if;
    execute patched;
  end loop;
end $$;

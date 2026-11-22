-- 0145_audit_logs_keep_actor_id.sql
-- audit_logs is hash-chained per organization (0096): each entry_hash covers the previous hash plus
-- org_id, user_id, action, resource_type, resource_id and created_at, and verifyAuditChain recomputes
-- it from the stored columns.
--
-- audit_logs.user_id was created (0005) as `references auth.users(id) on delete set null`. Deleting a
-- person's sign-in account (GDPR erasure) therefore rewrote user_id to NULL on every one of their
-- entries, which changes the recomputed hash and breaks verification for the rest of the chain.
--
-- The actor id is kept as a plain, non-referencing identifier instead. After erasure the profile is
-- anonymized and the auth account is gone, so the id no longer identifies a person; the personal data
-- that was in the row (ip_address, user_agent, metadata) is scrubbed by eraseUserData, which no longer
-- deletes audit rows.
--
-- The constraint is looked up by the column it covers, not by name, so this works whatever it was called.

do $$
declare
  fk record;
begin
  for fk in
    select con.conname
    from pg_constraint con
    join pg_class rel on rel.oid = con.conrelid
    join pg_namespace ns on ns.oid = rel.relnamespace
    where ns.nspname = 'public'
      and rel.relname = 'audit_logs'
      and con.contype = 'f'
      and con.conkey = array[(
        select att.attnum from pg_attribute att
        where att.attrelid = rel.oid and att.attname = 'user_id'
      )]
  loop
    execute format('alter table public.audit_logs drop constraint %I', fk.conname);
  end loop;
end
$$;

comment on column public.audit_logs.user_id is
  'Actor id, part of the entry hash. Deliberately NOT a foreign key: erasing the auth account must not rewrite it (that would break the hash chain).';

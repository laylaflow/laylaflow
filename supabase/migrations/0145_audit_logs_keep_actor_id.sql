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

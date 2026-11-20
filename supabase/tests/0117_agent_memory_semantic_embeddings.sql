-- Verify the memory vector cache stays paired with its model identity and
-- cannot be read or mutated from browser roles.
DO $$
DECLARE
  v_org text := 'memory-semantic-' || replace(gen_random_uuid()::text, '-', '');
  v_vector text := '[' || array_to_string(array_fill(0::real, ARRAY[1536]), ',') || ']';
  rejected boolean := false;
BEGIN
  if not exists (
    select 1 from information_schema.columns
    where table_schema='public' and table_name='agent_memories' and column_name='embedding'
  ) or not exists (
    select 1 from information_schema.columns
    where table_schema='public' and table_name='agent_memories' and column_name='embedding_model'
  ) then
    raise exception 'agent memory semantic columns are missing';
  end if;

  insert into public.organizations(id,name,slug) values(v_org,'Memory semantic test',v_org);
  insert into public.agent_memories(id,org_id,scope_kind,kind,content,source,status)
  values('semantic-'||v_org,v_org,'org','fact','semantic note','user','active');

  begin
    update public.agent_memories set embedding = v_vector::extensions.vector(1536)
    where id='semantic-'||v_org;
  exception when check_violation then rejected := true; end;
  if not rejected then raise exception 'embedding and model identity must be stored together'; end if;

  update public.agent_memories
    set embedding = v_vector::extensions.vector(1536), embedding_model='text-embedding-3-small'
    where id='semantic-'||v_org;
  if not exists (select 1 from public.agent_memories where id='semantic-'||v_org and embedding is not null and embedding_model='text-embedding-3-small') then
    raise exception 'valid semantic vector was not stored';
  end if;

  if has_table_privilege('authenticated','public.agent_memories','SELECT')
     or has_table_privilege('anon','public.agent_memories','SELECT')
     or has_table_privilege('authenticated','public.agent_memories','UPDATE') then
    raise exception 'browser roles must not access memory vectors';
  end if;
  if not (select relrowsecurity from pg_class where oid='public.agent_memories'::regclass) then
    raise exception 'agent memory RLS must remain enabled';
  end if;

  delete from public.agent_memories where org_id=v_org;
  delete from public.organizations where id=v_org;
END $$;

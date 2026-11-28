begin;
do $$
declare v_org text := 'o-' || replace(gen_random_uuid()::text,'-',''); v_rej boolean := false;
begin
  insert into public.organizations(id,name,slug) values(v_org,'Snip test',v_org);
  insert into public.workflow_snippets(org_id,created_by,name,nodes,node_count) values(v_org,gen_random_uuid(),'Retry','[{"id":"a"}]',1);
  begin insert into public.workflow_snippets(org_id,created_by,name,nodes,node_count) values(v_org,gen_random_uuid(),'RETRY','[{"id":"a"}]',1);
  exception when unique_violation then v_rej := true; end;
  if not v_rej then raise exception 'duplicate name (case-insensitive) was accepted'; end if;
  v_rej := false;
  begin insert into public.workflow_snippets(org_id,created_by,name,nodes,node_count) values(v_org,gen_random_uuid(),'','[{"id":"a"}]',1);
  exception when check_violation then v_rej := true; end;
  if not v_rej then raise exception 'empty name was accepted'; end if;
  v_rej := false;
  begin insert into public.workflow_snippets(org_id,created_by,name,nodes,node_count) values(v_org,gen_random_uuid(),'Big','[{"id":"a"}]',101);
  exception when check_violation then v_rej := true; end;
  if not v_rej then raise exception 'node_count 101 was accepted'; end if;
  delete from public.organizations where id = v_org;
  if exists (select 1 from public.workflow_snippets where org_id = v_org) then raise exception 'snippets must cascade with the org'; end if;
end $$;
rollback;

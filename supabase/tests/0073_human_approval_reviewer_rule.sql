-- Structural assertions for the workflow approval reviewer rule.
do $$
begin
  if not exists (select 1 from information_schema.columns where table_schema='public' and table_name='human_approvals' and column_name='self_approved') then
    raise exception 'human_approvals.self_approved is missing';
  end if;
  if position('different_reviewer_required' in pg_get_functiondef('public.resolve_human_approval(text,text,uuid,text,jsonb,integer,boolean)'::regprocedure)) = 0 then
    raise exception 'resolve_human_approval must enforce the different-reviewer rule';
  end if;
  if position('self_approved' in pg_get_functiondef('public.resolve_human_approval(text,text,uuid,text,jsonb,integer,boolean)'::regprocedure)) = 0 then
    raise exception 'resolve_human_approval must record self approvals';
  end if;
  if has_function_privilege('authenticated', 'public.resolve_human_approval(text,text,uuid,text,jsonb,integer,boolean)', 'execute') then
    raise exception 'resolve_human_approval must stay service_role only';
  end if;
end $$;

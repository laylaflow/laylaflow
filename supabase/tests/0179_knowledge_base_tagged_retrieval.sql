-- Brand voice retrieval: the tagged search RPC must remain project-scoped and server-controlled.
do $$
declare
  v_signature regprocedure;
  v_definition text;
begin
  v_signature := to_regprocedure('public.match_knowledge_base_by_tags(text, extensions.vector(1536), integer, real, text[])');
  if v_signature is null then
    raise exception 'FAIL: tagged Knowledge Base retrieval function is missing';
  end if;

  v_definition := lower(pg_get_functiondef(v_signature));
  if position('metadata' in v_definition) = 0
     or position('tags' in v_definition) = 0
     or position('p_required_tags' in v_definition) = 0
     or position('p_project_id' in v_definition) = 0 then
    raise exception 'FAIL: tagged retrieval must filter metadata tags within the requested project';
  end if;

  -- Migration 0197 made retrieval server-only: only service_role (rag-service)
  -- may call it; signed-in browsers must not reach it over /rest/v1/rpc.
  if not has_function_privilege('service_role', v_signature, 'EXECUTE') then
    raise exception 'FAIL: service_role must be able to use the scoped retrieval RPC';
  end if;
  if has_function_privilege('authenticated', v_signature, 'EXECUTE') then
    raise exception 'FAIL: signed-in users must not execute tagged retrieval directly (0197)';
  end if;

  if has_function_privilege('anon', v_signature, 'EXECUTE') then
    raise exception 'FAIL: anonymous callers must not execute tagged retrieval';
  end if;
end;
$$;

select 'brand voice tagged retrieval assertions passed' as result;

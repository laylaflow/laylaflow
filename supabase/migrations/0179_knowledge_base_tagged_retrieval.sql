-- Tag-filtered Knowledge Base retrieval for brand-voice and other document groups.
-- Keep the original match_knowledge_base signature intact for existing callers.
create or replace function public.match_knowledge_base_by_tags(
  p_project_id text,
  p_query_embedding extensions.vector(1536),
  p_match_count integer default 5,
  p_min_score real default 0.5,
  p_required_tags text[] default '{}'::text[]
)
returns table(content text, source text, score real)
language sql
stable
security definer
set search_path = public, extensions
as $$
  select kb.content,
         kb.source,
         (1 - (kb.embedding <=> p_query_embedding))::real as score
  from knowledge_base kb
  where kb.project_id = p_project_id
    and kb.embedding is not null
    and (
      auth.role() = 'service_role'
      or exists (
        select 1
        from projects p
        join organization_members m on m.org_id = p.org_id
        where p.id = p_project_id
          and m.user_id = auth.uid()
          and m.status = 'active'
      )
    )
    and kb.metadata->'tags' @> to_jsonb(coalesce(p_required_tags, '{}'::text[]))
    and (1 - (kb.embedding <=> p_query_embedding)) >= p_min_score
  order by kb.embedding <=> p_query_embedding
  limit greatest(1, least(p_match_count, 50));
$$;

revoke all on function public.match_knowledge_base_by_tags(text, extensions.vector(1536), integer, real, text[]) from public;
grant execute on function public.match_knowledge_base_by_tags(text, extensions.vector(1536), integer, real, text[]) to authenticated, service_role;

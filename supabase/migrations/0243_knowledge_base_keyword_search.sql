-- Keyword search for the knowledge base, used together with vector search ("hybrid retrieval").
-- Vector search is good at meaning and weak at exact things: product codes, names, invoice numbers.
-- Keyword search is the reverse. The application combines both result lists.
--
-- 'simple' text configuration: no stemming and no language assumptions, so it behaves the same for any language.
-- Rollback:
--   drop function if exists public.keyword_search_knowledge_base(text, text[], integer, text[]);
--   drop index if exists public.knowledge_base_content_tsv_idx;
--   alter table public.knowledge_base drop column if exists content_tsv;

alter table public.knowledge_base
  add column if not exists content_tsv tsvector
  generated always as (to_tsvector('simple', coalesce(content, ''))) stored;

create index if not exists knowledge_base_content_tsv_idx
  on public.knowledge_base using gin (content_tsv);

-- p_terms are single words already cleaned by the application. Any one of them may match (OR), and
-- chunks that match more of them rank higher. Same access rule as match_knowledge_base_by_tags.
create or replace function public.keyword_search_knowledge_base(
  p_project_id text,
  p_terms text[],
  p_match_count integer default 10,
  p_required_tags text[] default '{}'::text[]
)
returns table(content text, source text, score real)
language sql
stable
security definer
set search_path = public, extensions
as $$
  with q as (
    select nullif(string_agg('(' || plainto_tsquery('simple', left(t, 100))::text || ')', ' | '), '')::tsquery as query
    from unnest((coalesce(p_terms, '{}'::text[]))[1:32]) as t
    where plainto_tsquery('simple', left(t, 100))::text <> ''
  )
  select kb.content,
         kb.source,
         ts_rank_cd(kb.content_tsv, q.query)::real as score
  from knowledge_base kb, q
  where kb.project_id = p_project_id
    and q.query is not null
    and kb.content_tsv @@ q.query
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
    and coalesce(kb.metadata->'tags', '[]'::jsonb) @> to_jsonb(coalesce(p_required_tags, '{}'::text[]))
  order by score desc
  limit greatest(1, least(p_match_count, 50));
$$;

-- Only the server (service role) calls this. Supabase also grants new functions to anon and authenticated directly,
-- so revoking from public alone is not enough.
revoke all on function public.keyword_search_knowledge_base(text, text[], integer, text[]) from public, anon, authenticated;
grant execute on function public.keyword_search_knowledge_base(text, text[], integer, text[]) to service_role;

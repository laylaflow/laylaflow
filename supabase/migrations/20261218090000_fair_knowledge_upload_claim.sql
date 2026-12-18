-- Fair claiming for large knowledge uploads: organizations with files already being read go after the rest.
-- Same signature and behaviour as 0247 otherwise, so rollback is re-running that function body.

-- Give one waiting (or abandoned) job to one worker, for p_lease_seconds. A job whose lease ran out (its worker died)
-- is given to the next worker. After p_max_attempts tries it is failed instead of retried forever.
create or replace function public.claim_knowledge_upload(p_worker text, p_lease_seconds integer default 120, p_max_attempts integer default 3)
returns setof public.knowledge_ingestion_log
language plpgsql
security definer
set search_path = public
as $$
declare
  r public.knowledge_ingestion_log;
begin
  select * into r
  from public.knowledge_ingestion_log
  where status = 'queued'
     or (status in ('reading', 'embedding') and lease_expires_at < now())
  order by (select count(*) from public.knowledge_ingestion_log a
             where a.org_id = public.knowledge_ingestion_log.org_id
               and a.status in ('reading', 'embedding') and a.lease_expires_at >= now()),
           created_at
  for update skip locked
  limit 1;

  if not found then
    return;
  end if;

  if r.attempts >= p_max_attempts then
    update public.knowledge_ingestion_log
       set status = 'failed',
           error = 'Reading this file kept failing, so it was stopped. Upload it again, and contact support if it keeps failing.',
           finished_at = now(), updated_at = now(), lease_owner = null, lease_expires_at = null
     where id = r.id;
    return;
  end if;

  update public.knowledge_ingestion_log
     set status = case when status = 'queued' then 'reading' else status end,
         attempts = attempts + 1,
         lease_owner = p_worker,
         lease_expires_at = now() + make_interval(secs => greatest(30, least(p_lease_seconds, 600))),
         updated_at = now()
   where id = r.id
  returning * into r;
  return next r;
end;
$$;

revoke all on function public.claim_knowledge_upload(text, integer, integer) from public, anon, authenticated;
grant execute on function public.claim_knowledge_upload(text, integer, integer) to service_role;

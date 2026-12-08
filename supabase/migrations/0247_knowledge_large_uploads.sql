-- Large knowledge base uploads (PDFs up to 100 MB and 1,000 pages), read in the background.
--
-- Before this, a PDF was read while the person waited, which capped it at 2 MB, 200 pages and (for scans) 15 pages.
-- Now the browser uploads the file straight to private storage, a worker reads it page by page, saving each page, and
-- the upload history shows progress. A worker that dies is replaced: the job's lease expires and another worker
-- resumes from the pages already saved.
--
-- States of a row in knowledge_ingestion_log:
--   processing : (existing) a small upload being read inside the request
--   uploading  : a signed upload link was issued, the file has not arrived yet
--   queued     : the file is in storage, waiting for a worker
--   reading    : a worker is reading pages (pages_done of pages_total)
--   embedding  : pages are read, the text is being stored in parts (parts_done of parts_total)
--   ready / failed : finished
--
-- Rollback (in this order):
--   drop function if exists public.claim_knowledge_upload(text, integer, integer);
--   drop table if exists public.knowledge_ingestion_pages;
--   delete from storage.objects where bucket_id = 'knowledge-uploads';
--   delete from storage.buckets where id = 'knowledge-uploads';
--   alter table public.knowledge_ingestion_log drop constraint knowledge_ingestion_log_status_check;
--   update public.knowledge_ingestion_log set status = 'failed' where status in ('uploading','queued','reading','embedding');
--   alter table public.knowledge_ingestion_log add constraint knowledge_ingestion_log_status_check check (status in ('processing','ready','failed'));
--   alter table public.knowledge_ingestion_log
--     drop column if exists storage_path, drop column if exists file_size, drop column if exists languages, drop column if exists tags,
--     drop column if exists pages_total, drop column if exists pages_done, drop column if exists parts_total, drop column if exists parts_done,
--     drop column if exists document_ids, drop column if exists warning, drop column if exists attempts,
--     drop column if exists lease_owner, drop column if exists lease_expires_at, drop column if exists updated_at;

alter table public.knowledge_ingestion_log drop constraint if exists knowledge_ingestion_log_status_check;
alter table public.knowledge_ingestion_log
  add constraint knowledge_ingestion_log_status_check
  check (status in ('processing', 'uploading', 'queued', 'reading', 'embedding', 'ready', 'failed'));

alter table public.knowledge_ingestion_log
  add column if not exists storage_path text,
  add column if not exists file_size bigint,
  add column if not exists languages text[] not null default '{eng}',
  add column if not exists tags text[] not null default '{}',
  add column if not exists pages_total integer,
  add column if not exists pages_done integer not null default 0,
  add column if not exists parts_total integer,
  add column if not exists parts_done integer not null default 0,
  add column if not exists document_ids text[] not null default '{}',
  add column if not exists warning text,
  add column if not exists attempts integer not null default 0,
  add column if not exists lease_owner text,
  add column if not exists lease_expires_at timestamptz,
  add column if not exists updated_at timestamptz not null default now();

-- The worker looks for work by state.
create index if not exists knowledge_ingestion_log_active_idx
  on public.knowledge_ingestion_log (status, created_at)
  where status in ('uploading', 'queued', 'reading', 'embedding');

-- The text of each page as it is read, so a restarted worker does not read the same page twice.
-- `confidence` is the reader's confidence (0 to 100) for a scanned page, null for a page that had text.
create table if not exists public.knowledge_ingestion_pages (
  ingestion_id uuid not null references public.knowledge_ingestion_log(id) on delete cascade,
  page integer not null check (page >= 1),
  body text not null default '',
  confidence smallint,
  primary key (ingestion_id, page)
);
alter table public.knowledge_ingestion_pages enable row level security;
revoke all on public.knowledge_ingestion_pages from public, anon, authenticated;
grant select, insert, update, delete on public.knowledge_ingestion_pages to service_role;

-- Private bucket for the uploaded files. Only PDFs, at most 100 MB. People upload with a short-lived signed link
-- the server issues after checking their permissions; they have no direct access to the bucket.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('knowledge-uploads', 'knowledge-uploads', false, 104857600, array['application/pdf'])
on conflict (id) do nothing;

create policy knowledge_uploads_storage_service_role on storage.objects
  for all to service_role
  using (bucket_id = 'knowledge-uploads')
  with check (bucket_id = 'knowledge-uploads');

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
  order by created_at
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

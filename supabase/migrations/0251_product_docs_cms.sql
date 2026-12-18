-- LaylaFlow product documentation CMS: published articles are globally readable
-- through the server route; mutations are platform-operator only. No client
-- role can access the table directly.
create table if not exists public.product_docs_articles (
  id uuid primary key default gen_random_uuid(),
  slug text not null unique check (slug ~ '^[a-z0-9]+(?:-[a-z0-9]+)*$' and length(slug) <= 120),
  title text not null check (length(trim(title)) between 3 and 180),
  category text not null check (length(trim(category)) between 2 and 80),
  summary text not null default '' check (length(summary) <= 500),
  content_md text not null check (length(content_md) between 1 and 100000),
  status text not null default 'draft' check (status in ('draft','published','archived')),
  source_urls jsonb not null default '[]'::jsonb check (jsonb_typeof(source_urls) = 'array' and pg_column_size(source_urls) <= 12000),
  reviewed_at timestamptz,
  reviewed_by uuid,
  created_by uuid not null,
  updated_by uuid not null,
  published_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists product_docs_articles_public_idx
  on public.product_docs_articles (category, published_at desc) where status = 'published';
alter table public.product_docs_articles enable row level security;
revoke all on public.product_docs_articles from public, anon, authenticated;
grant all on public.product_docs_articles to service_role;

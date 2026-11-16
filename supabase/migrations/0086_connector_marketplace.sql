-- 0086_connector_marketplace.sql
-- Connector marketplace — extends custom_connectors with marketplace
-- lifecycle: submission, review, approval, publish, disable, revoke.
--
-- Strictly additive: adds new columns to the existing custom_connectors
-- table + creates a new marketplace_listings table. No existing column
-- is modified, no data is migrated.
--
-- The marketplace lets organizations publish their custom connectors
-- for other orgs to discover and install. Every listing is reviewed
-- by an admin before it's visible in the marketplace.

-- Add marketplace columns to custom_connectors.
alter table custom_connectors
  add column if not exists marketplace_status text not null default 'private'
    check (marketplace_status in ('private', 'submitted', 'reviewing', 'approved', 'rejected', 'disabled')),
  add column if not exists marketplace_listing_id text,
  add column if not exists publisher_name text,
  add column if not exists publisher_email text,
  add column if not exists marketplace_description text,
  add column if not exists marketplace_category text,
  add column if not exists marketplace_icon_url text,
  add column if not exists submitted_at timestamptz,
  add column if not exists reviewed_at timestamptz,
  add column if not exists reviewed_by uuid references auth.users(id) on delete set null,
  add column if not exists review_notes text,
  add column if not exists install_count integer not null default 0;

-- Marketplace listings table — the public-facing catalog.
-- Each listing is a snapshot of a published custom_connector that
-- other orgs can discover and install.
create table if not exists marketplace_listings (
  id text primary key default ('ml-' || replace(gen_random_uuid()::text, '-', '')),
  connector_id text not null references custom_connectors(id) on delete cascade,
  publisher_org_id text not null references organizations(id) on delete cascade,
  name text not null check (length(name) between 1 and 120),
  key text not null check (key ~ '^[a-z0-9][a-z0-9_-]{1,79}$'),
  description text not null default '',
  category text not null default 'general',
  icon_url text,
  base_url text not null,
  auth_type text not null,
  operations jsonb not null default '[]'::jsonb,
  version integer not null default 1,
  status text not null default 'pending' check (status in ('pending', 'published', 'disabled', 'revoked')),
  published_at timestamptz,
  install_count integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists marketplace_listings_status_idx
  on marketplace_listings (status)
  where status = 'published';

create index if not exists marketplace_listings_category_idx
  on marketplace_listings (category, status)
  where status = 'published';

create index if not exists marketplace_listings_publisher_idx
  on marketplace_listings (publisher_org_id);

-- Enable RLS on marketplace_listings — service-role can read/write;
-- anon can read published listings only.
alter table marketplace_listings enable row level security;

create policy marketplace_listings_read_published
  on marketplace_listings for select
  using (status = 'published');

-- Only the service role can insert/update/delete (via the API route
-- which uses supabaseAdmin). No direct anon/client write access.

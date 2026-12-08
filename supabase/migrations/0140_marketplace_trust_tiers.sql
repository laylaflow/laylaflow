-- 0140_marketplace_trust_tiers.sql
-- Track 4 — connector marketplace trust model.
--
-- Strictly additive: new columns on marketplace_listings and
-- custom_connectors, one new listing status ('superseded' — version
-- lineage), and one invariant index. No existing column is dropped and
-- no existing row is rewritten except duplicate published listings for
-- the same connector, which are marked superseded (newest wins) so the
-- one-active-listing index below can be created safely.
--
-- What this migration buys:
--   1. Immutable semver on listings (semver is validated at submission
--      and frozen at approval; changing a connector means a new
--      submission and a new listing, never an edit of a published one).
--   2. Trust tiers: 'community' (reviewed once) and 'verified'
--      (platform reviewer explicitly vouched). The tier rides along to
--      installed copies so operators can see where a connector came from.
--   3. Review evidence frozen with the listing: security_review (the
--      submission-time manifest validation result) and side_effects
--      (per-operation classification from the Track 3 side-effect
--      classifier — writes/destructive/financial counts surfaced at
--      browse/install/review time).
--   4. One active listing per connector: re-approval supersedes the old
--      listing instead of stacking a second published one.
--   5. Install provenance on custom_connectors: installed copies record
--      which listing (and semver/tier) they came from, so a platform
--      kill-switch can find and disable them.

-- Widen the listing status machine: published listings become
-- 'superseded' (not deleted) when a newer version is approved — that is
-- the rollback/lineage trail. Constraint is dropped and re-added with
-- the widened set; inline name is marketplace_listings_status_check.
alter table marketplace_listings
  drop constraint if exists marketplace_listings_status_check;
alter table marketplace_listings
  add constraint marketplace_listings_status_check
  check (status in ('pending', 'published', 'disabled', 'revoked', 'superseded'));

-- Trust + lineage + evidence columns on listings.
alter table marketplace_listings
  add column if not exists semver text not null default '0.0.1',
  add column if not exists trust_tier text not null default 'community'
    check (trust_tier in ('community', 'verified')),
  add column if not exists connector_version integer not null default 1,
  add column if not exists security_review jsonb not null default '{}'::jsonb,
  add column if not exists side_effects jsonb not null default '{}'::jsonb,
  add column if not exists superseded_by_listing_id text,
  add column if not exists superseded_at timestamptz;

-- Collapse historical duplicate published listings (the old approval
-- flow could stack several published listings per connector): keep the
-- newest, mark the rest superseded. Deterministic on created_at, then id.
update marketplace_listings older
set status = 'superseded', superseded_at = now()
where older.status = 'published'
  and exists (
    select 1 from marketplace_listings newer
    where newer.connector_id = older.connector_id
      and newer.status = 'published'
      and (newer.created_at, newer.id) > (older.created_at, older.id)
  );

-- The invariant: exactly one published listing per connector.
create unique index if not exists marketplace_listings_one_active_per_connector
  on marketplace_listings (connector_id)
  where status = 'published';

-- Submission-declared semver is staged on the connector at submission
-- time and frozen into the listing at approval.
-- Provenance columns tell installed copies where they came from.
alter table custom_connectors
  add column if not exists marketplace_semver text,
  add column if not exists installed_from_listing_id text,
  add column if not exists installed_from_semver text,
  add column if not exists installed_from_trust_tier text;

create index if not exists custom_connectors_installed_from_listing_idx
  on custom_connectors (installed_from_listing_id)
  where installed_from_listing_id is not null;

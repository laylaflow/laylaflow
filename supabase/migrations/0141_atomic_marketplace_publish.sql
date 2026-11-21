-- 0141_atomic_marketplace_publish.sql
-- Track 4 follow-up: publish a reviewed connector as one database transaction.
--
-- The previous service inserted the replacement listing before superseding
-- the old one, which violates marketplace_listings_one_active_per_connector.
-- Moving the whole state transition into one SECURITY DEFINER function makes
-- supersede -> insert -> connector pointer update atomic and serializes
-- concurrent approvals by locking the source connector row.

create or replace function public.publish_marketplace_listing(
  p_connector_id text,
  p_reviewer_id uuid,
  p_review_notes text,
  p_listing jsonb
)
returns text
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_connector public.custom_connectors%rowtype;
  v_listing_id text;
  v_now timestamptz := now();
begin
  if p_connector_id is null or length(p_connector_id) = 0
     or p_reviewer_id is null or p_listing is null then
    raise exception 'Invalid marketplace publish arguments' using errcode = '22023';
  end if;

  select *
    into v_connector
    from public.custom_connectors
   where id = p_connector_id
   for update;

  if not found then
    raise exception 'Connector not found' using errcode = 'P0002';
  end if;

  if v_connector.status <> 'published'
     or v_connector.marketplace_status <> 'submitted' then
    raise exception 'Connector is no longer in a publishable submitted state' using errcode = 'P0001';
  end if;

  -- The application validates this exact snapshot immediately before the
  -- RPC. Reject if the connector changed between validation and commit.
  if p_listing->>'name' is distinct from v_connector.name
     or p_listing->>'key' is distinct from v_connector.key
     or p_listing->>'base_url' is distinct from v_connector.base_url
     or p_listing->>'auth_type' is distinct from v_connector.auth_type
     or p_listing->'operations' is distinct from v_connector.operations
     or p_listing->>'semver' is distinct from v_connector.marketplace_semver
     or p_listing->>'org_id' is distinct from v_connector.org_id then
    raise exception 'Connector changed after manifest validation; resubmit for review' using errcode = 'P0001';
  end if;

  v_listing_id := 'ml-' || replace(gen_random_uuid()::text, '-', '');

  -- The connector row lock serializes approvals for this connector. Retire
  -- the previous listing before inserting the replacement to satisfy the
  -- partial unique index; any later error rolls this update back as well.
  update public.marketplace_listings
     set status = 'superseded',
         superseded_at = v_now,
         superseded_by_listing_id = v_listing_id,
         updated_at = v_now
   where connector_id = p_connector_id
     and status = 'published';

  insert into public.marketplace_listings (
    id, connector_id, publisher_org_id, name, key, description, category,
    icon_url, base_url, auth_type, operations, semver, trust_tier,
    connector_version, security_review, side_effects, status, published_at,
    created_at, updated_at
  ) values (
    v_listing_id,
    p_connector_id,
    v_connector.org_id,
    v_connector.name,
    v_connector.key,
    coalesce(p_listing->>'description', ''),
    coalesce(p_listing->>'category', 'general'),
    nullif(p_listing->>'icon_url', ''),
    v_connector.base_url,
    v_connector.auth_type,
    v_connector.operations,
    v_connector.marketplace_semver,
    coalesce(p_listing->>'trust_tier', 'community'),
    coalesce(v_connector.version, 1),
    coalesce(p_listing->'security_review', '{}'::jsonb),
    coalesce(p_listing->'side_effects', '{}'::jsonb),
    'published',
    v_now,
    v_now,
    v_now
  );

  update public.custom_connectors
     set marketplace_status = 'approved',
         marketplace_listing_id = v_listing_id,
         reviewed_at = v_now,
         reviewed_by = p_reviewer_id,
         review_notes = p_review_notes
   where id = p_connector_id
     and org_id = v_connector.org_id;

  if not found then
    raise exception 'Connector ownership changed during publish' using errcode = 'P0001';
  end if;

  return v_listing_id;
end;
$$;

revoke all on function public.publish_marketplace_listing(text, uuid, text, jsonb) from public;
revoke all on function public.publish_marketplace_listing(text, uuid, text, jsonb) from anon, authenticated;
grant execute on function public.publish_marketplace_listing(text, uuid, text, jsonb) to service_role;

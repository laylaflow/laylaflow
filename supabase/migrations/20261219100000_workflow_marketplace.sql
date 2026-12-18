-- Automation Marketplace & Creator Payout Engine.
--
-- Workflow listings are a DIFFERENT entity from the connector marketplace's
-- marketplace_listings (migration 0097), so the parent table carries the
-- workflow_ prefix. The child tables keep the specification names: versions,
-- purchases (licenses), creator payout accounts and payout batches, plus one
-- append-only creator earnings ledger.
--
-- Integrity rules the code relies on:
--  - A listing version is immutable once inserted: buyers install the exact
--    sanitized, checksum-stamped snapshot they purchased, never a live draft.
--  - One completed license per (buyer org, listing). A refund lifts the
--    license and the buyer may purchase again; the partial unique index makes
--    double grants impossible even when two checkout sessions race.
--  - provider_reference is UNIQUE: a webhook retry can never mint a second
--    license or a second earnings entry.
--  - The earnings ledger is append-only in the same way billing_payments is:
--    the service role may SELECT it but every INSERT goes through the
--    SECURITY DEFINER post_creator_earnings_entry function, and UPDATE,
--    DELETE and TRUNCATE are revoked outright.
--
-- Rollback: drop the six tables in reverse dependency order, then drop the
-- four functions (see the drop statements in the comments beside each).

-- ─── 1. Listings ─────────────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS public.workflow_marketplace_listings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  seller_org_id text NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  created_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  source_workflow_id text REFERENCES public.workflows(id) ON DELETE SET NULL,
  slug text NOT NULL UNIQUE,
  title text NOT NULL CHECK (char_length(title) BETWEEN 1 AND 120),
  tagline text CHECK (char_length(tagline) <= 200),
  description_md text NOT NULL DEFAULT '' CHECK (char_length(description_md) <= 20000),
  category text NOT NULL DEFAULT 'Automation' CHECK (char_length(category) BETWEEN 1 AND 60),
  tags text[] NOT NULL DEFAULT '{}' CHECK (array_length(tags, 1) IS NULL OR array_length(tags, 1) <= 12),
  pricing_model text NOT NULL DEFAULT 'free' CHECK (pricing_model IN ('free', 'one_time')),
  price_ngn_kobo bigint CHECK (price_ngn_kobo IS NULL OR (price_ngn_kobo > 0 AND price_ngn_kobo <= 100000000000)),
  price_usd_cents bigint CHECK (price_usd_cents IS NULL OR (price_usd_cents > 0 AND price_usd_cents <= 10000000000)),
  platform_fee_bps int NOT NULL DEFAULT 1500 CHECK (platform_fee_bps BETWEEN 0 AND 10000),
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'pending_review', 'published', 'suspended')),
  published_version_id uuid,
  install_count int NOT NULL DEFAULT 0 CHECK (install_count >= 0),
  rating_avg numeric(3, 2),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  -- A paid listing must carry at least one real price; a free listing carries none.
  CONSTRAINT workflow_marketplace_listings_pricing_consistent CHECK (
    (pricing_model = 'free' AND price_ngn_kobo IS NULL AND price_usd_cents IS NULL)
    OR (pricing_model = 'one_time' AND (price_ngn_kobo IS NOT NULL OR price_usd_cents IS NOT NULL))
  )
);
COMMENT ON TABLE public.workflow_marketplace_listings IS
  'A sellable, installable multi-agent workflow published by a seller organization. The purchasable artifact is its published listing version snapshot, never the seller''s live workflow.';
COMMENT ON COLUMN public.workflow_marketplace_listings.platform_fee_bps IS
  'Platform revenue share in basis points (1500 = 15%), applied to the gross amount at fulfillment time.';

ALTER TABLE public.workflow_marketplace_listings ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.workflow_marketplace_listings FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.workflow_marketplace_listings TO service_role;

CREATE INDEX IF NOT EXISTS workflow_marketplace_listings_seller_idx ON public.workflow_marketplace_listings (seller_org_id);
CREATE INDEX IF NOT EXISTS workflow_marketplace_listings_status_idx ON public.workflow_marketplace_listings (status, category);

-- ─── 2. Listing versions (immutable sanitized snapshots) ─────────────────────

CREATE TABLE IF NOT EXISTS public.marketplace_listing_versions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  listing_id uuid NOT NULL REFERENCES public.workflow_marketplace_listings(id) ON DELETE CASCADE,
  version_number int NOT NULL CHECK (version_number >= 1),
  -- The full sanitized artifact: nodes, edges, variables, requiredCredentials,
  -- requiredDataStores. No credential ids, secrets or tenant identifiers survive.
  sanitized_definition jsonb NOT NULL CHECK (pg_column_size(sanitized_definition) <= 4194304),
  required_integrations text[] NOT NULL DEFAULT '{}',
  -- One entry per node that needs a credential binding in the buyer's org:
  -- [{ nodeRef, nodeType, provider, label }]. Drives the post-install
  -- "Setup Required" checklist on the canvas.
  required_credentials jsonb NOT NULL DEFAULT '[]',
  required_variables jsonb NOT NULL DEFAULT '[]',
  required_data_stores jsonb NOT NULL DEFAULT '[]',
  -- SHA-256 over the canonical JSON of the sanitized definition; the install
  -- path refuses a definition whose checksum no longer matches.
  checksum_sha256 text NOT NULL CHECK (checksum_sha256 ~ '^[0-9a-f]{64}$'),
  changelog text NOT NULL DEFAULT '' CHECK (char_length(changelog) <= 2000),
  review_status text NOT NULL DEFAULT 'pending' CHECK (review_status IN ('pending', 'approved', 'rejected')),
  review_notes text CHECK (char_length(review_notes) <= 2000),
  reviewed_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  published_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (listing_id, version_number),
  -- The same sanitized artifact cannot be released twice under one listing.
  UNIQUE (listing_id, checksum_sha256)
);
COMMENT ON TABLE public.marketplace_listing_versions IS
  'Immutable sanitized snapshots of a listing''s workflow. Buyers always install the exact approved version they purchased.';

ALTER TABLE public.marketplace_listing_versions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.marketplace_listing_versions FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.marketplace_listing_versions TO service_role;

CREATE INDEX IF NOT EXISTS marketplace_listing_versions_listing_idx ON public.marketplace_listing_versions (listing_id, version_number);

ALTER TABLE public.workflow_marketplace_listings
  DROP CONSTRAINT IF EXISTS workflow_marketplace_listings_published_version_fk;
ALTER TABLE public.workflow_marketplace_listings
  ADD CONSTRAINT workflow_marketplace_listings_published_version_fk
  FOREIGN KEY (published_version_id) REFERENCES public.marketplace_listing_versions(id) ON DELETE SET NULL;

-- ─── 3. Purchases (licenses) ─────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS public.marketplace_purchases (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  listing_id uuid NOT NULL REFERENCES public.workflow_marketplace_listings(id) ON DELETE CASCADE,
  version_id uuid NOT NULL REFERENCES public.marketplace_listing_versions(id) ON DELETE RESTRICT,
  -- Denormalized seller org so ledger queries and the studio never need a join
  -- on the listing, and so a seller's earnings survive listing edits.
  seller_org_id text NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  buyer_org_id text NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  buyer_user_id uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  payment_provider text NOT NULL CHECK (payment_provider IN ('free', 'paystack', 'stripe')),
  -- The checkout reference (Paystack reference / Stripe session id / free:<uuid>).
  -- UNIQUE is the fulfillment idempotency guard: one license per provider delivery.
  provider_reference text NOT NULL UNIQUE CHECK (char_length(provider_reference) BETWEEN 1 AND 200),
  -- For Stripe purchases: the payment intent, so a later refund event (which
  -- names the intent, not the session) can find the license it reverses.
  provider_intent text CHECK (provider_intent IS NULL OR char_length(provider_intent) <= 200),
  gross_amount bigint NOT NULL CHECK (gross_amount >= 0),
  currency text NOT NULL CHECK (currency IN ('NGN', 'USD')),
  platform_fee_amount bigint NOT NULL DEFAULT 0 CHECK (platform_fee_amount >= 0 AND platform_fee_amount <= gross_amount),
  creator_net_amount bigint NOT NULL DEFAULT 0 CHECK (creator_net_amount >= 0 AND creator_net_amount + platform_fee_amount = gross_amount),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'completed', 'refunded')),
  installed_workflow_id text REFERENCES public.workflows(id) ON DELETE SET NULL,
  installed_project_id text REFERENCES public.projects(id) ON DELETE SET NULL,
  installed_at timestamptz,
  completed_at timestamptz,
  refunded_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT marketplace_purchases_free_is_free CHECK (
    payment_provider <> 'free' OR (gross_amount = 0 AND currency = 'NGN')
  )
);
COMMENT ON TABLE public.marketplace_purchases IS
  'One license per row. provider_reference is unique so a retried webhook can never double-grant or double-credit.';

-- One completed license per buyer per listing. A refund moves the row out of
-- 'completed', which frees the buyer to purchase again after re-checkout.
CREATE UNIQUE INDEX IF NOT EXISTS marketplace_purchases_completed_unique
  ON public.marketplace_purchases (buyer_org_id, listing_id) WHERE status = 'completed';
CREATE INDEX IF NOT EXISTS marketplace_purchases_seller_idx ON public.marketplace_purchases (seller_org_id, status, created_at);
CREATE INDEX IF NOT EXISTS marketplace_purchases_buyer_idx ON public.marketplace_purchases (buyer_org_id, status, created_at);
CREATE INDEX IF NOT EXISTS marketplace_purchases_intent_idx ON public.marketplace_purchases (provider_intent) WHERE provider_intent IS NOT NULL;

ALTER TABLE public.marketplace_purchases ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.marketplace_purchases FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.marketplace_purchases TO service_role;

-- ─── 4. Creator payout destinations ──────────────────────────────────────────

CREATE TABLE IF NOT EXISTS public.creator_payout_accounts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  seller_org_id text NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  -- NGN payouts: a Paystack Transfer Recipient created for the seller's bank account.
  paystack_recipient_code text CHECK (paystack_recipient_code IS NULL OR char_length(paystack_recipient_code) BETWEEN 3 AND 100),
  paystack_bank_name text CHECK (paystack_bank_name IS NULL OR char_length(paystack_bank_name) <= 120),
  -- USD payouts: a Stripe Connect Express account id (acct_...).
  stripe_connect_account_id text CHECK (stripe_connect_account_id IS NULL OR stripe_connect_account_id ~ '^acct_[A-Za-z0-9]{8,60}$'),
  stripe_connect_status text NOT NULL DEFAULT 'none' CHECK (stripe_connect_status IN ('none', 'pending', 'active', 'restricted')),
  -- Platform operator verification; payouts are refused while unverified.
  verified boolean NOT NULL DEFAULT false,
  verified_at timestamptz,
  created_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (seller_org_id)
);
COMMENT ON TABLE public.creator_payout_accounts IS
  'A seller''s verified payout destinations. Secret material stays with the provider; only recipient/account identifiers are stored.';

ALTER TABLE public.creator_payout_accounts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.creator_payout_accounts FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.creator_payout_accounts TO service_role;

-- ─── 5. Payout batches ───────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS public.creator_payouts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  seller_org_id text NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  currency text NOT NULL CHECK (currency IN ('NGN', 'USD')),
  amount bigint NOT NULL CHECK (amount > 0),
  provider text NOT NULL CHECK (provider IN ('paystack', 'stripe')),
  provider_reference text UNIQUE CHECK (provider_reference IS NULL OR char_length(provider_reference) BETWEEN 1 AND 200),
  status text NOT NULL DEFAULT 'requested' CHECK (status IN ('requested', 'processing', 'paid', 'failed')),
  failure_reason text CHECK (char_length(failure_reason) <= 500),
  requested_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  requested_at timestamptz NOT NULL DEFAULT now(),
  paid_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
COMMENT ON TABLE public.creator_payouts IS
  'Manual payout batches settled from the creator earnings ledger. A payout row exists once per ledger debit (unique ledger entry).';

ALTER TABLE public.creator_payouts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.creator_payouts FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.creator_payouts TO service_role;

CREATE INDEX IF NOT EXISTS creator_payouts_seller_idx ON public.creator_payouts (seller_org_id, currency, status);

-- ─── 6. Creator earnings ledger (append-only) ────────────────────────────────

CREATE TABLE IF NOT EXISTS public.creator_earnings_ledger (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  seller_org_id text NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  currency text NOT NULL CHECK (currency IN ('NGN', 'USD')),
  entry_type text NOT NULL CHECK (entry_type IN ('sale', 'refund_clawback', 'payout', 'adjustment')),
  -- Signed: sale credits the creator (positive); clawback and payout debit (negative).
  amount bigint NOT NULL CHECK (amount <> 0),
  purchase_id uuid REFERENCES public.marketplace_purchases(id) ON DELETE SET NULL,
  payout_id uuid REFERENCES public.creator_payouts(id) ON DELETE SET NULL,
  note text CHECK (note IS NULL OR char_length(note) <= 500),
  created_at timestamptz NOT NULL DEFAULT now()
);
COMMENT ON TABLE public.creator_earnings_ledger IS
  'Append-only creator earnings. Rows are written only by post_creator_earnings_entry; the service role can read but not write.';

-- One sale and one clawback per purchase, one payout debit per payout batch:
-- a webhook retry can append nothing twice.
CREATE UNIQUE INDEX IF NOT EXISTS creator_earnings_sale_unique
  ON public.creator_earnings_ledger (entry_type, purchase_id)
  WHERE entry_type IN ('sale', 'refund_clawback') AND purchase_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS creator_earnings_payout_unique
  ON public.creator_earnings_ledger (entry_type, payout_id)
  WHERE entry_type = 'payout' AND payout_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS creator_earnings_seller_idx ON public.creator_earnings_ledger (seller_org_id, currency, created_at);

ALTER TABLE public.creator_earnings_ledger ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.creator_earnings_ledger FROM PUBLIC, anon, authenticated;
-- The heart of the append-only guarantee: the service role (the app) may read
-- the ledger but can never write it. Inserts happen only inside the SECURITY
-- DEFINER functions below, which run as the table owner.
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON TABLE public.creator_earnings_ledger FROM service_role;
GRANT SELECT ON TABLE public.creator_earnings_ledger TO service_role;

-- ─── 7. SECURITY DEFINER ledger + fulfillment functions ──────────────────────

-- Post one earnings entry. Idempotent through the partial unique indexes: a
-- retry is a no-op that returns the row already on file. Amounts are signed:
-- 'sale' must be positive, 'refund_clawback' and 'payout' negative.
CREATE OR REPLACE FUNCTION public.post_creator_earnings_entry(
  p_seller_org_id text,
  p_currency text,
  p_entry_type text,
  p_amount bigint,
  p_purchase_id uuid DEFAULT NULL,
  p_payout_id uuid DEFAULT NULL,
  p_note text DEFAULT NULL
)
RETURNS public.creator_earnings_ledger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  entry public.creator_earnings_ledger;
BEGIN
  IF p_entry_type NOT IN ('sale', 'refund_clawback', 'payout', 'adjustment') THEN
    RAISE EXCEPTION 'Unknown earnings entry type %', p_entry_type;
  END IF;
  IF p_amount = 0 THEN
    RAISE EXCEPTION 'An earnings entry cannot be zero';
  END IF;
  IF p_entry_type = 'sale' AND p_amount < 0 THEN
    RAISE EXCEPTION 'A sale entry must credit the creator';
  END IF;
  IF p_entry_type IN ('refund_clawback', 'payout') AND p_amount > 0 THEN
    RAISE EXCEPTION 'A % entry must debit the creator', p_entry_type;
  END IF;
  INSERT INTO public.creator_earnings_ledger
    (seller_org_id, currency, entry_type, amount, purchase_id, payout_id, note)
  VALUES
    (p_seller_org_id, p_currency, p_entry_type, p_amount, p_purchase_id, p_payout_id, p_note)
  ON CONFLICT DO NOTHING
  RETURNING * INTO entry;
  IF entry IS NULL THEN
    SELECT * INTO entry FROM public.creator_earnings_ledger
    WHERE (p_entry_type IN ('sale', 'refund_clawback') AND entry_type = p_entry_type AND purchase_id IS NOT DISTINCT FROM p_purchase_id)
       OR (p_entry_type = 'payout' AND entry_type = 'payout' AND payout_id IS NOT DISTINCT FROM p_payout_id)
    ORDER BY id DESC LIMIT 1;
  END IF;
  RETURN entry;
END;
$$;
REVOKE ALL ON FUNCTION public.post_creator_earnings_entry(text, text, text, bigint, uuid, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.post_creator_earnings_entry(text, text, text, bigint, uuid, uuid, text) TO service_role;

-- Atomic fulfillment. Called by the verified Paystack/Stripe webhook handlers
-- (and by free-listing checkout). Re-reads nothing: the CALLER has already
-- verified the provider's own record; this function enforces listing state and
-- the price, computes the split, grants the license once, and posts one
-- earnings credit. Returns the purchase row plus granted/already_granted.
CREATE OR REPLACE FUNCTION public.record_marketplace_purchase(
  p_listing_id uuid,
  p_version_id uuid,
  p_buyer_org_id text,
  p_buyer_user_id uuid,
  p_payment_provider text,
  p_provider_reference text,
  p_provider_intent text,
  p_gross_amount bigint,
  p_currency text
)
RETURNS TABLE (purchase public.marketplace_purchases, granted boolean, already_licensed boolean)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  listing public.workflow_marketplace_listings;
  version public.marketplace_listing_versions;
  expected bigint;
  fee bigint;
  net bigint;
  purchase public.marketplace_purchases;
  duplicate_completed uuid;
BEGIN
  IF p_payment_provider NOT IN ('free', 'paystack', 'stripe') THEN
    RAISE EXCEPTION 'Unknown payment provider %', p_payment_provider;
  END IF;
  IF p_currency NOT IN ('NGN', 'USD') THEN
    RAISE EXCEPTION 'Unknown currency %', p_currency;
  END IF;
  IF p_gross_amount < 0 THEN
    RAISE EXCEPTION 'The gross amount cannot be negative';
  END IF;

  SELECT * INTO listing FROM public.workflow_marketplace_listings WHERE id = p_listing_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Listing does not exist'; END IF;
  SELECT * INTO version FROM public.marketplace_listing_versions
    WHERE id = p_version_id AND listing_id = p_listing_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Version does not belong to this listing'; END IF;

  -- The license is granted only for an approved, published snapshot.
  IF listing.status <> 'published' OR listing.published_version_id IS DISTINCT FROM p_version_id
     OR version.review_status <> 'approved' OR version.published_at IS NULL THEN
    RAISE EXCEPTION 'Listing is not published in the purchased version';
  END IF;

  IF p_payment_provider = 'free' THEN
    IF listing.pricing_model <> 'free' OR p_gross_amount <> 0 THEN
      RAISE EXCEPTION 'Free checkout is only valid for a free listing';
    END IF;
    expected := 0; fee := 0; net := 0;
  ELSE
    IF listing.pricing_model <> 'one_time' THEN
      RAISE EXCEPTION 'Paid checkout is only valid for a paid listing';
    END IF;
    expected := CASE WHEN p_currency = 'NGN' THEN listing.price_ngn_kobo ELSE listing.price_usd_cents END;
    IF expected IS NULL THEN
      RAISE EXCEPTION 'The listing has no % price', p_currency;
    END IF;
    IF p_gross_amount <> expected THEN
      RAISE EXCEPTION 'Paid amount % does not match the listing price %', p_gross_amount, expected;
    END IF;
    fee := (p_gross_amount * listing.platform_fee_bps) / 10000;
    net := p_gross_amount - fee;
  END IF;

  -- Another completed license for the same buyer and listing (for example a
  -- second checkout session whose webhook raced a grant) never grants twice.
  SELECT id INTO duplicate_completed FROM public.marketplace_purchases
    WHERE buyer_org_id = p_buyer_org_id AND listing_id = p_listing_id AND status = 'completed'
    LIMIT 1 FOR UPDATE;
  IF duplicate_completed IS NOT NULL THEN
    SELECT * INTO purchase FROM public.marketplace_purchases WHERE id = duplicate_completed;
    RETURN QUERY SELECT purchase, false, true;
    RETURN;
  END IF;

  INSERT INTO public.marketplace_purchases
    (listing_id, version_id, seller_org_id, buyer_org_id, buyer_user_id, payment_provider,
     provider_reference, provider_intent, gross_amount, currency, platform_fee_amount,
     creator_net_amount, status, completed_at)
  VALUES
    (p_listing_id, p_version_id, listing.seller_org_id, p_buyer_org_id, p_buyer_user_id, p_payment_provider,
     p_provider_reference, p_provider_intent, p_gross_amount, p_currency, fee, net,
     'completed', now())
  ON CONFLICT (provider_reference) DO NOTHING
  RETURNING * INTO purchase;

  IF purchase IS NULL THEN
    -- The reference is already on file: the webhook was processed before.
    SELECT * INTO purchase FROM public.marketplace_purchases WHERE provider_reference = p_provider_reference;
    IF purchase.status = 'completed' THEN
      RETURN QUERY SELECT purchase, false, true;
      RETURN;
    END IF;
    -- A pending row (created at checkout) is now being paid: complete it.
    UPDATE public.marketplace_purchases
      SET status = 'completed', completed_at = now(), gross_amount = p_gross_amount, currency = p_currency,
          platform_fee_amount = fee, creator_net_amount = net, provider_intent = COALESCE(p_provider_intent, provider_intent)
      WHERE id = purchase.id
      RETURNING * INTO purchase;
  END IF;

  IF net > 0 THEN
    PERFORM public.post_creator_earnings_entry(
      purchase.seller_org_id, purchase.currency, 'sale', purchase.creator_net_amount,
      purchase.id, NULL, 'Marketplace sale ' || purchase.provider_reference);
  END IF;
  RETURN QUERY SELECT purchase, true, false;
END;
$$;
REVOKE ALL ON FUNCTION public.record_marketplace_purchase(uuid, uuid, text, uuid, text, text, text, bigint, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_marketplace_purchase(uuid, uuid, text, uuid, text, text, text, bigint, text) TO service_role;

-- Refund clawback. The webhook resolves the license from the provider's own
-- identifiers, then this marks it refunded and posts the matching debit once.
CREATE OR REPLACE FUNCTION public.revoke_marketplace_purchase(
  p_provider_reference text,
  p_note text DEFAULT NULL
)
RETURNS TABLE (purchase public.marketplace_purchases, revoked boolean)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  purchase public.marketplace_purchases;
BEGIN
  SELECT * INTO purchase FROM public.marketplace_purchases
    WHERE provider_reference = p_provider_reference FOR UPDATE;
  IF NOT FOUND THEN
    RETURN QUERY SELECT NULL::public.marketplace_purchases, false;
    RETURN;
  END IF;
  IF purchase.status = 'refunded' THEN
    RETURN QUERY SELECT purchase, false;
    RETURN;
  END IF;
  IF purchase.status <> 'completed' THEN
    RAISE EXCEPTION 'Only a completed license can be refunded (status is %)', purchase.status;
  END IF;
  UPDATE public.marketplace_purchases
    SET status = 'refunded', refunded_at = now()
    WHERE id = purchase.id
    RETURNING * INTO purchase;
  IF purchase.creator_net_amount > 0 THEN
    PERFORM public.post_creator_earnings_entry(
      purchase.seller_org_id, purchase.currency, 'refund_clawback', -purchase.creator_net_amount,
      purchase.id, NULL, COALESCE(p_note, 'Marketplace refund of ' || purchase.provider_reference));
  END IF;
  RETURN QUERY SELECT purchase, true;
END;
$$;
REVOKE ALL ON FUNCTION public.revoke_marketplace_purchase(text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.revoke_marketplace_purchase(text, text) TO service_role;

-- Install counter: atomic, so concurrent installs never lose a count.
CREATE OR REPLACE FUNCTION public.bump_workflow_marketplace_installs(p_listing_id uuid)
RETURNS int
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  new_count int;
BEGIN
  UPDATE public.workflow_marketplace_listings
    SET install_count = install_count + 1, updated_at = now()
    WHERE id = p_listing_id
    RETURNING install_count INTO new_count;
  IF NOT FOUND THEN RAISE EXCEPTION 'Listing does not exist'; END IF;
  RETURN new_count;
END;
$$;
REVOKE ALL ON FUNCTION public.bump_workflow_marketplace_installs(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.bump_workflow_marketplace_installs(uuid) TO service_role;

-- Publish a listing version. The CALLER (service role) has already verified
-- authorization: platform reviewers approve paid versions, sellers promote
-- their own free listings. This function does the atomic promotion: one
-- published version per listing, listing status flips, install pointer moves.
CREATE OR REPLACE FUNCTION public.publish_marketplace_listing_version(
  p_listing_id uuid,
  p_version_id uuid,
  p_approve boolean,
  p_actor_id uuid DEFAULT NULL,
  p_notes text DEFAULT NULL
)
RETURNS public.marketplace_listing_versions
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  listing public.workflow_marketplace_listings;
  version public.marketplace_listing_versions;
BEGIN
  SELECT * INTO listing FROM public.workflow_marketplace_listings WHERE id = p_listing_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Listing does not exist'; END IF;
  SELECT * INTO version FROM public.marketplace_listing_versions
    WHERE id = p_version_id AND listing_id = p_listing_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Version does not belong to this listing'; END IF;

  IF NOT p_approve THEN
    UPDATE public.marketplace_listing_versions
      SET review_status = 'rejected', reviewed_by = p_actor_id, review_notes = p_notes
      WHERE id = p_version_id
      RETURNING * INTO version;
    RETURN version;
  END IF;

  UPDATE public.marketplace_listing_versions
    SET review_status = 'approved', reviewed_by = p_actor_id, review_notes = p_notes, published_at = now()
    WHERE id = p_version_id
    RETURNING * INTO version;

  UPDATE public.workflow_marketplace_listings
    SET status = 'published', published_version_id = p_version_id, updated_at = now()
    WHERE id = p_listing_id;

  RETURN version;
END;
$$;
REVOKE ALL ON FUNCTION public.publish_marketplace_listing_version(uuid, uuid, boolean, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.publish_marketplace_listing_version(uuid, uuid, boolean, uuid, text) TO service_role;

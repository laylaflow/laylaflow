-- Billing details and a payments ledger with gapless, numbered receipts.

CREATE TABLE IF NOT EXISTS public.organization_billing_profiles (
  org_id text PRIMARY KEY REFERENCES public.organizations(id) ON DELETE CASCADE,
  legal_name text CHECK (legal_name IS NULL OR char_length(legal_name) BETWEEN 1 AND 200),
  billing_email text CHECK (billing_email IS NULL OR char_length(billing_email) BETWEEN 3 AND 254),
  address_line text CHECK (address_line IS NULL OR char_length(address_line) <= 300),
  city text CHECK (city IS NULL OR char_length(city) <= 120),
  postal_code text CHECK (postal_code IS NULL OR char_length(postal_code) <= 20),
  country char(2) CHECK (country IS NULL OR country ~ '^[A-Z]{2}$'),
  tax_id text CHECK (tax_id IS NULL OR char_length(tax_id) <= 40),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.billing_invoice_counters (
  year int PRIMARY KEY,
  last_number int NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS public.billing_payments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id text NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  provider text NOT NULL CHECK (provider IN ('stripe','paystack','flutterwave','mpesa')),
  provider_ref text NOT NULL CHECK (char_length(provider_ref) BETWEEN 1 AND 200),
  plan text NOT NULL CHECK (plan IN ('pro','enterprise')),
  currency char(3) NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  amount_minor bigint NOT NULL CHECK (amount_minor > 0),
  tax_minor bigint NOT NULL DEFAULT 0 CHECK (tax_minor >= 0 AND tax_minor <= amount_minor),
  tax_label text,
  tax_rate_bps int CHECK (tax_rate_bps IS NULL OR tax_rate_bps BETWEEN 0 AND 10000),
  tax_note text,
  invoice_number text NOT NULL UNIQUE,
  period_start timestamptz NOT NULL,
  period_end timestamptz NOT NULL,
  paid_at timestamptz NOT NULL,
  -- What the customer's billing details said at the time. A receipt must not change when the profile later does.
  customer_snapshot jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (provider, provider_ref)
);
CREATE INDEX IF NOT EXISTS billing_payments_org_paid_idx ON public.billing_payments(org_id, paid_at DESC);

ALTER TABLE public.organization_billing_profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.billing_invoice_counters ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.billing_payments ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.organization_billing_profiles, public.billing_invoice_counters, public.billing_payments FROM anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON TABLE public.organization_billing_profiles TO service_role;
GRANT SELECT ON TABLE public.billing_payments TO service_role;
-- Receipts are append-only: nothing updates or deletes a payment row (the function below is the only writer).

-- Records a verified payment once. Safe to call again for the same provider reference: returns the same receipt.
-- The number is taken inside the same transaction as the row, so a failed insert never leaves a gap.
CREATE OR REPLACE FUNCTION public.record_billing_payment(
  p_org_id text, p_provider text, p_provider_ref text, p_plan text, p_currency text, p_amount_minor bigint,
  p_tax_minor bigint, p_tax_label text, p_tax_rate_bps int, p_tax_note text,
  p_period_start timestamptz, p_period_end timestamptz, p_paid_at timestamptz, p_customer jsonb
) RETURNS public.billing_payments
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  existing public.billing_payments;
  saved public.billing_payments;
  yr int := extract(year FROM p_paid_at AT TIME ZONE 'UTC')::int;
  n int;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended(p_provider || ':' || p_provider_ref, 0));
  SELECT * INTO existing FROM public.billing_payments WHERE provider = p_provider AND provider_ref = p_provider_ref;
  IF FOUND THEN RETURN existing; END IF;

  INSERT INTO public.billing_invoice_counters(year, last_number) VALUES (yr, 1)
  ON CONFLICT (year) DO UPDATE SET last_number = public.billing_invoice_counters.last_number + 1
  RETURNING last_number INTO n;

  INSERT INTO public.billing_payments(org_id, provider, provider_ref, plan, currency, amount_minor, tax_minor, tax_label, tax_rate_bps, tax_note,
    invoice_number, period_start, period_end, paid_at, customer_snapshot)
  VALUES (p_org_id, p_provider, p_provider_ref, p_plan, upper(p_currency), p_amount_minor, p_tax_minor, p_tax_label, p_tax_rate_bps, p_tax_note,
    'LF-' || yr || '-' || lpad(n::text, 6, '0'), p_period_start, p_period_end, p_paid_at, COALESCE(p_customer, '{}'::jsonb))
  RETURNING * INTO saved;
  RETURN saved;
END $$;
REVOKE ALL ON FUNCTION public.record_billing_payment(text,text,text,text,text,bigint,bigint,text,int,text,timestamptz,timestamptz,timestamptz,jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_billing_payment(text,text,text,text,text,bigint,bigint,text,int,text,timestamptz,timestamptz,timestamptz,jsonb) TO service_role;

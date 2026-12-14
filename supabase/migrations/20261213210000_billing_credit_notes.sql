-- Credit notes for refunds. A receipt is never edited: a refund is a separate, numbered, append-only record
-- (LF-CN-YYYY-NNNNNN) that points at the payment it reverses, in whole or in part.

CREATE TABLE IF NOT EXISTS public.billing_credit_note_counters (
  year int PRIMARY KEY,
  last_number int NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS public.billing_credit_notes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id text NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  payment_id uuid NOT NULL REFERENCES public.billing_payments(id) ON DELETE RESTRICT,
  -- The provider's own refund reference, so telling us about the same refund twice cannot issue two notes.
  refund_ref text NOT NULL CHECK (char_length(refund_ref) BETWEEN 1 AND 200),
  credit_note_number text NOT NULL UNIQUE,
  currency char(3) NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  amount_minor bigint NOT NULL CHECK (amount_minor > 0),
  tax_minor bigint NOT NULL DEFAULT 0 CHECK (tax_minor >= 0 AND tax_minor <= amount_minor),
  reason text CHECK (reason IS NULL OR char_length(reason) <= 300),
  issued_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (payment_id, refund_ref)
);
CREATE INDEX IF NOT EXISTS billing_credit_notes_org_idx ON public.billing_credit_notes(org_id, issued_at DESC);
CREATE INDEX IF NOT EXISTS billing_credit_notes_payment_idx ON public.billing_credit_notes(payment_id);

ALTER TABLE public.billing_credit_note_counters ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.billing_credit_notes ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.billing_credit_note_counters, public.billing_credit_notes FROM anon, authenticated;
GRANT SELECT ON TABLE public.billing_credit_notes TO service_role;
-- Append-only: the function below is the only writer.

-- Issues one credit note against a payment. Safe to call again with the same refund reference: returns the same note.
-- Refuses when the notes for a payment would add up to more than was paid. The number is taken in the same
-- transaction as the row, so a refused or failed call never leaves a gap.
CREATE OR REPLACE FUNCTION public.issue_billing_credit_note(
  p_payment_id uuid, p_refund_ref text, p_amount_minor bigint, p_reason text, p_issued_at timestamptz
) RETURNS public.billing_credit_notes
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  pay public.billing_payments;
  existing public.billing_credit_notes;
  saved public.billing_credit_notes;
  already bigint;
  tax bigint;
  yr int := extract(year FROM p_issued_at AT TIME ZONE 'UTC')::int;
  n int;
BEGIN
  IF p_amount_minor IS NULL OR p_amount_minor <= 0 THEN RAISE EXCEPTION 'credit_note_amount_invalid'; END IF;
  -- Locking the payment row serialises every refund of that payment, so two at once cannot both fit.
  SELECT * INTO pay FROM public.billing_payments WHERE id = p_payment_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'credit_note_payment_not_found'; END IF;

  SELECT * INTO existing FROM public.billing_credit_notes WHERE payment_id = p_payment_id AND refund_ref = p_refund_ref;
  IF FOUND THEN RETURN existing; END IF;

  SELECT COALESCE(SUM(amount_minor), 0) INTO already FROM public.billing_credit_notes WHERE payment_id = p_payment_id;
  IF already + p_amount_minor > pay.amount_minor THEN RAISE EXCEPTION 'credit_note_exceeds_payment'; END IF;

  -- Tax comes back in the same proportion as the money. The last refund returns exactly what is left, so the
  -- notes of a fully refunded payment add up to the receipt to the minor unit.
  IF already + p_amount_minor = pay.amount_minor THEN
    tax := pay.tax_minor - COALESCE((SELECT SUM(tax_minor) FROM public.billing_credit_notes WHERE payment_id = p_payment_id), 0);
  ELSE
    tax := round(pay.tax_minor::numeric * p_amount_minor / pay.amount_minor)::bigint;
  END IF;
  tax := LEAST(GREATEST(tax, 0), p_amount_minor);

  INSERT INTO public.billing_credit_note_counters(year, last_number) VALUES (yr, 1)
  ON CONFLICT (year) DO UPDATE SET last_number = public.billing_credit_note_counters.last_number + 1
  RETURNING last_number INTO n;

  INSERT INTO public.billing_credit_notes(org_id, payment_id, refund_ref, credit_note_number, currency, amount_minor, tax_minor, reason, issued_at)
  VALUES (pay.org_id, pay.id, p_refund_ref, 'LF-CN-' || yr || '-' || lpad(n::text, 6, '0'), pay.currency, p_amount_minor, tax, p_reason, p_issued_at)
  RETURNING * INTO saved;
  RETURN saved;
END $$;
REVOKE ALL ON FUNCTION public.issue_billing_credit_note(uuid,text,bigint,text,timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.issue_billing_credit_note(uuid,text,bigint,text,timestamptz) TO service_role;

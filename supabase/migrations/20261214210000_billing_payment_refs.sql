-- Extra provider identifiers for a payment, so a refund event can be matched back to the receipt it reverses.
-- A payment is recorded under the id the checkout used (for Stripe, the Checkout Session). Refund events carry a
-- different id (the payment intent or charge), so that id is stored here when the payment is recorded.
-- Append-only: the service role can read and add rows, nothing edits or deletes them.

CREATE TABLE IF NOT EXISTS public.billing_payment_refs (
  provider text NOT NULL CHECK (provider IN ('stripe','paystack','flutterwave','mpesa')),
  ref text NOT NULL CHECK (char_length(ref) BETWEEN 1 AND 200),
  payment_id uuid NOT NULL REFERENCES public.billing_payments(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (provider, ref)
);
CREATE INDEX IF NOT EXISTS billing_payment_refs_payment_idx ON public.billing_payment_refs(payment_id);

ALTER TABLE public.billing_payment_refs ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.billing_payment_refs FROM anon, authenticated;
GRANT SELECT, INSERT ON TABLE public.billing_payment_refs TO service_role;

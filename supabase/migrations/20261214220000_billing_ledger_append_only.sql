-- Make the ledger tables append-only for real. Supabase gives the service role full access to new tables by default,
-- so the earlier migrations' "nothing updates or deletes a receipt" was a convention, not a rule.
-- Receipts, credit notes and their number counters are written only by the SECURITY DEFINER functions
-- record_billing_payment and issue_billing_credit_note (they run as the table owner, so this does not affect them).
-- The app may still read them, and may add rows to billing_payment_refs. Deleting an organization still removes its
-- rows, because that cascade runs as the table owner too.
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON TABLE
  public.billing_payments, public.billing_credit_notes,
  public.billing_invoice_counters, public.billing_credit_note_counters
FROM service_role;
REVOKE UPDATE, DELETE, TRUNCATE ON TABLE public.billing_payment_refs FROM service_role;

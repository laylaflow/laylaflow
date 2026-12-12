# Payments ledger, tax and receipts

Every verified payment from Stripe, Paystack, Flutterwave and M-Pesa is recorded once as a numbered receipt (`LF-2026-000123`).
Owners and admins see them under Billing → Billing details and receipts, and can open a printable receipt (print to PDF from the browser).

## Guarantees (tested)
- One receipt per provider reference: a webhook retry returns the same receipt, never a second one.
- Numbers are sequential per year with no gaps: the number is taken inside the same database transaction as the row. 40 concurrent payments produced contiguous numbers on a local Postgres 16.
- Receipts are append-only (no update or delete permission for the app) and keep the customer details they were issued with.
- If recording fails, the webhook answers an error so the provider retries; the plan has already been granted, so the customer is not left waiting.

## Tax: you decide, the receipt shows it
Prices are tax-inclusive. The receipt shows the tax portion inside what was paid. Set the rules in `BILLING_TAX_RULES` (JSON, by two-letter country):

    {"NG":{"label":"VAT","rateBps":750},"KE":{"label":"VAT","rateBps":1600},"DE":{"label":"VAT","rateBps":1900,"reverseCharge":true}}

`rateBps` is in basis points (750 = 7.5%). With `reverseCharge: true`, a customer who entered a tax number is shown no tax.
A country without a rule, or an organization with no country, gets a receipt that says no tax was collected. Seller details for the receipt header:
`BILLING_SELLER_NAME`, `BILLING_SELLER_ADDRESS`, `BILLING_SELLER_TAX_ID`.

**This is not tax advice.** The rates above are examples of the format, not a statement of what applies to you. Whether you must register, collect or remit tax in a country is a question for your accountant.

## Not covered
- Provider-side tax collection (Stripe Tax and similar) is not used; Stripe/Paystack are charged the listed price.
- Refunds and credit notes are not recorded: a refunded payment keeps its receipt.
- Payments made before 2026-12-11 have no receipt (nothing was stored before).
- Receipts are HTML for printing, not PDF files, and are English only. Receipts are not emailed automatically.
- Charges are one-off 30-day purchases, not automatic renewals.

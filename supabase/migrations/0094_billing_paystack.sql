-- 0094_billing_paystack.sql
-- Paystack billing integration — additive columns on organizations.
--
-- This migration is STRICTLY ADDITIVE: it only adds new columns to the
-- existing organizations table. No existing column is modified, no
-- data is migrated, no index is dropped. The existing `plan` column
-- (default 'free') continues to work unchanged; the new columns are
-- all nullable so existing rows are valid without backfill.
--
-- The migration adds:
--   paystack_customer_code  — Paystack's customer object code (CUS_xxx)
--   paystack_subscription_code — Paystack's subscription code (sub_xxx)
--   subscription_status     — 'active' | 'cancelled' | 'expired' | 'past_due' | null
--   current_period_end      — when the current billing period ends (timestamptz)
--   plan_code               — Paystack plan code (e.g. PLN_xxx) for the active plan
--
-- The plan-limits middleware (src/lib/plan-limits.ts) reads these
-- columns to decide whether an org can start a new execution.

alter table organizations
  add column if not exists paystack_customer_code text,
  add column if not exists paystack_subscription_code text,
  add column if not exists subscription_status text check (
    subscription_status in ('active', 'cancelled', 'expired', 'past_due')
  ),
  add column if not exists current_period_end timestamptz,
  add column if not exists plan_code text;

-- Index for fast lookups by subscription status (used by the billing
-- cron that checks for expiring subscriptions).
create index if not exists organizations_subscription_status_idx
  on organizations (subscription_status)
  where subscription_status is not null;

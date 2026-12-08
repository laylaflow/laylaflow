-- Event subscriptions: make the endpoint URL check work.
--
-- Migration 0133 checked endpoint_url with the pattern '^https://\S{1,2044}$'. PostgreSQL regular expressions
-- allow a repeat count of at most 255, so every insert into event_subscriptions failed with
-- "invalid regular expression: invalid repetition count(s)". Same rule, expressed as a pattern plus a length
-- limit: an https:// address with no whitespace, at most 2052 characters long (8 for "https://" plus 2044).

alter table public.event_subscriptions
  drop constraint if exists event_subscriptions_endpoint_url_check;

alter table public.event_subscriptions
  add constraint event_subscriptions_endpoint_url_check
  check (endpoint_url ~ '^https://\S+$' and char_length(endpoint_url) <= 2052);

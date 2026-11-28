-- The prepaid balances and the invitation codes, removed on the platform
-- admin's decision (2026-11-28): organizations on the platform's tokens are
-- stopped by a monthly cap now (044), and anyone can sign up.
--
-- Run this only once the code from the same release is live: the code before
-- it still reads these. It cannot be undone.
alter table org_billing drop column if exists balance_usd;
alter table org_billing drop column if exists last_hold_usd;
-- Every organization may run any OpenRouter model now.
alter table org_billing drop column if exists allowed_models;
drop table if exists org_topups;
drop table if exists invite_codes;

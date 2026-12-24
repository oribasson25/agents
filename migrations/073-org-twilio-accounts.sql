-- An organization's own Twilio account, and which account each phone number is in.
--
-- Until now every number was in the platform's Twilio account
-- (TWILIO_ACCOUNT_SID). Now there are two kinds:
--   - the platform's, which the platform admin gives to an organization
--     (api/admin/phone-numbers.js): phone_numbers.twilio_account_id is null;
--   - an organization's own, from the Twilio account its admin connected
--     (api/phone/numbers.js): twilio_account_id is that account.
--
-- One Twilio account per organization, and one organization per Twilio
-- account (a request from Twilio names its account, and is checked with that
-- account's token). The Auth Token is sealed like every other stored secret
-- (api/_connections.js), and api/admin/reseal.js seals it again when the key
-- changes. Disconnecting the account takes its numbers away with it.
--
-- phone_calls.twilio_account_id is the account a call came through, so its
-- recording and Twilio's record of it are read from there (null: the platform's).
--
-- Safe to re-run.

create table if not exists org_twilio_accounts (
  id           text        primary key,
  org_id       text        not null unique references organizations(id) on delete cascade,
  account_sid  text        not null unique,
  auth_token   text        not null,
  name         text        not null default '',
  created_by   text        references users(id) on delete set null,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);

alter table phone_numbers add column if not exists twilio_account_id text references org_twilio_accounts(id) on delete cascade;
create index if not exists phone_numbers_twilio_account_idx on phone_numbers (twilio_account_id);

alter table phone_calls add column if not exists twilio_account_id text;

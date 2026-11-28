-- Anyone can sign up, and each organization chooses where its models come from.
--
-- Sign-up no longer needs an invitation code: it makes an organization whose
-- first person is its admin (api/auth/register.js). That organization runs no
-- model until its admin chooses one of two sources:
--
--   'anthropic' | 'openai'  its own key (org_model_keys). Free on 8legs: the
--                           platform's money limits do not apply, and the
--                           organization pays the provider directly.
--   'platform'              tokens bought from the platform admin, through the
--                           platform's OpenRouter key, on any OpenRouter model.
--                           Only after the platform admin turns it on
--                           (platform_enabled), usually once it has paid.
--
-- There is no prepaid balance any more. What stops an organization on the
-- platform's tokens is the monthly cap the platform admin gives it
-- (monthly_cap_usd, what it is charged: OpenRouter's cost plus its markup),
-- besides the platform's own monthly ceiling. The balance columns and the
-- top-up history are dropped by 045, once the code that reads them is gone.
--
-- An organization that exists today stays on the platform's tokens, turned
-- on. One that had a prepaid balance keeps a limit: what it had left becomes
-- its monthly cap, and one that had run out is turned off until the platform
-- admin turns it on again. Without that, dropping the balances (045) would
-- quietly give every one of them the whole ceiling.

alter table organizations add column if not exists signed_up boolean not null default false;

-- Null: not chosen yet, and nothing in the organization reaches a model.
alter table org_billing add column if not exists model_source text;
do $$ begin
  alter table org_billing add constraint org_billing_model_source_check
    check (model_source is null or model_source in ('platform', 'anthropic', 'openai'));
exception when duplicate_object then null; end $$;
-- Whether the platform admin lets this organization use the platform's tokens.
alter table org_billing add column if not exists platform_enabled boolean not null default false;
-- What it may be charged on the platform's tokens in a calendar month (UTC), USD. Null: no cap of its own.
alter table org_billing add column if not exists monthly_cap_usd numeric;

-- Only once, and never for an organization that signed up on its own: this
-- file may be re-run after a partial failure, when sign-ups already exist.
insert into org_billing (org_id, model_source, platform_enabled)
select o.id, 'platform', true from organizations o where not o.signed_up
on conflict (org_id) do nothing;

do $$ begin
  if exists (select 1 from information_schema.columns where table_name = 'org_billing' and column_name = 'balance_usd') then
    update org_billing
       set model_source = coalesce(model_source, 'platform'),
           platform_enabled = balance_usd > 0,
           monthly_cap_usd = case when balance_usd > 0 then round(balance_usd, 2) else monthly_cap_usd end
     where balance_usd is not null and model_source is distinct from 'anthropic' and model_source is distinct from 'openai'
       and monthly_cap_usd is null;
    update org_billing b
       set model_source = 'platform', platform_enabled = true
      from organizations o
     where o.id = b.org_id and not o.signed_up and b.model_source is null and b.balance_usd is null;
  end if;
end $$;

-- An organization's own model key: one per organization. The key is sealed
-- like a connection's tokens (api/_connections.js) and never leaves the server;
-- the last four characters are kept to show which key is set.
create table if not exists org_model_keys (
  org_id         text        primary key references organizations(id) on delete cascade,
  provider       text        not null check (provider in ('anthropic', 'openai')),
  api_key        text        not null,
  key_hint       text        not null default '',
  -- The provider's model id everything runs on unless an item names another.
  default_model  text        not null default '',
  checked_at     timestamptz,
  updated_by     text        references users(id) on delete set null,
  updated_at     timestamptz not null default now()
);

-- "I want to buy tokens": what an organization's admin asked for, for the
-- platform admin to act on. The request also goes out as an email the admin
-- sends from their own mail app.
create table if not exists token_requests (
  id            bigserial   primary key,
  org_id        text        not null references organizations(id) on delete cascade,
  requested_by  text        references users(id) on delete set null,
  amount_usd    numeric,
  note          text        not null default '',
  status        text        not null default 'open' check (status in ('open', 'done', 'dismissed')),
  created_at    timestamptz not null default now(),
  handled_by    text        references users(id) on delete set null,
  handled_at    timestamptz
);
create index if not exists token_requests_status_idx on token_requests (status, created_at desc);

-- The organization's cap counts from the 1st, like every other counter (037):
-- what it was charged this month so far.
insert into llm_month_spend (scope, key, month, spent_usd)
select 'org', org_id, date_trunc('month', now() at time zone 'utc')::date, coalesce(sum(charged_usd), 0)
from llm_usage
where at >= date_trunc('month', now() at time zone 'utc') at time zone 'utc'
  and org_id is not null and charged_usd is not null
group by org_id
on conflict (scope, key, month) do nothing;

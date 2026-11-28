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
-- Nothing changes for an organization that exists today: it is on the
-- platform's tokens, turned on, with no cap of its own.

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

insert into org_billing (org_id, model_source, platform_enabled)
select o.id, 'platform', true from organizations o
on conflict (org_id) do update
  set model_source = coalesce(org_billing.model_source, 'platform'),
      platform_enabled = true;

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

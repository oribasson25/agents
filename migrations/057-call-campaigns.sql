-- Outbound call campaigns: one of the organization's numbers calls the people
-- in one of its tables, one by one, and one of its chatbots talks to each
-- (api/_campaigns.js; the screen is api/campaigns.js, the dialler
-- api/cron/campaigns.js).
--
-- call_campaigns          the campaign: which number, chatbot and table, what
--                         the call is for (settings), and its state
--   status                draft | running | paused | done
--   kind                  service (a call the person expects: a reminder, a
--                         follow-up) | marketing (needs the organization's
--                         written consent declaration, `consent`)
--   settings              goal, script, opening, outcomes, fields to collect,
--                         calling hours, how many at once, attempts…
--   consent               { by, at, text } once someone in the organization
--                         declared that everyone called agreed in writing
--   note                  why the dialler paused it, when it did (no tokens…)
-- call_campaign_targets   one person to call: the table row, the number as
--                         E.164, and how far their calls got
--   status                pending | calling | done | failed | skipped
--   next_at               not before this (a retry waits)
--   locked_until          a call placed and not yet over; a target whose
--                         lock ran out is looked at again
-- call_opt_outs           numbers the organization does not call again,
--                         whoever asked (the person on a call, or a member)
--
-- Safe to re-run.

create table if not exists call_campaigns (
  id           text        primary key,
  org_id       text        not null references organizations(id) on delete cascade,
  name         text        not null default '',
  status       text        not null default 'draft',
  kind         text        not null default 'service',
  number_id    text        references phone_numbers(id) on delete set null,
  agent_id     text        references agents(id) on delete set null,
  table_id     text        references data_tables(id) on delete set null,
  settings     jsonb       not null default '{}'::jsonb,
  consent      jsonb,
  note         text        not null default '',
  created_by   text        references users(id) on delete set null,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  started_at   timestamptz,
  finished_at  timestamptz
);

create index if not exists call_campaigns_org_idx     on call_campaigns (org_id, created_at desc);
create index if not exists call_campaigns_running_idx on call_campaigns (status) where status = 'running';

create table if not exists call_campaign_targets (
  id            text        primary key,
  campaign_id   text        not null references call_campaigns(id) on delete cascade,
  row_id        text,
  phone         text        not null,
  name          text        not null default '',
  context       jsonb       not null default '{}'::jsonb,
  status        text        not null default 'pending',
  attempts      int         not null default 0,
  next_at       timestamptz not null default now(),
  locked_until  timestamptz,
  call_sid      text,
  session_id    text,
  amd           text        not null default '',
  last_status   text        not null default '',
  duration      int,
  outcome       text        not null default '',
  outcome_note  text        not null default '',
  summary       text        not null default '',
  details       jsonb       not null default '{}'::jsonb,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  unique (campaign_id, phone)
);

create index if not exists call_campaign_targets_due_idx on call_campaign_targets (campaign_id, status, next_at);
create index if not exists call_campaign_targets_sid_idx on call_campaign_targets (call_sid);

create table if not exists call_opt_outs (
  org_id       text        not null references organizations(id) on delete cascade,
  phone        text        not null,
  reason       text        not null default '',
  source       text        not null default '',
  campaign_id  text,
  created_by   text        references users(id) on delete set null,
  created_at   timestamptz not null default now(),
  primary key (org_id, phone)
);

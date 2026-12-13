-- Phone calls as they happen, for watching them live.
--
-- The function holding a call (api/phone/stream.js) writes its transcript and
-- state here as the call goes, at most a couple of times a second, and every
-- 15 seconds while nothing changes; the Phone numbers page reads it
-- (api/phone/calls.js). A call still 'live' that has not been written for a
-- while is over: its function was stopped without saying so.
--
-- The conversation itself is also kept in chat_sessions (source 'phone') under
-- the same id, as Interactions shows it; this is the call's own record.
--
-- Safe to re-run.

create table if not exists phone_calls (
  id          text        primary key,
  org_id      text        not null references organizations(id) on delete cascade,
  number_id   text        references phone_numbers(id) on delete set null,
  agent_id    text        references agents(id) on delete set null,
  number      text        not null default '',
  caller      text        not null default '',
  status      text        not null default 'live',
  state       text        not null default '',
  lines       jsonb       not null default '[]',
  started_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  ended_at    timestamptz
);

create index if not exists phone_calls_org_idx on phone_calls (org_id, started_at desc);

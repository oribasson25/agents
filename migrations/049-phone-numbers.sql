-- Phone numbers a chatbot answers calls on.
--
-- Each number is one the platform's Twilio account holds (TWILIO_ACCOUNT_SID),
-- added by the platform admin and given to an organization, which points it at
-- one of its chatbots (agent_id; null: the number turns calls away). A number
-- belongs to one organization at a time, so it is unique here. Adding a number
-- also sets its Voice URL in Twilio to /api/phone/twilio (provider_sid is
-- Twilio's PN… id for it), and removing one clears it.
--
-- A call's conversation is kept in chat_sessions with source 'phone'.
--
-- Safe to re-run.

create table if not exists phone_numbers (
  id            text        primary key,
  org_id        text        not null references organizations(id) on delete cascade,
  number        text        not null unique,
  provider      text        not null default 'twilio',
  provider_sid  text        not null default '',
  agent_id      text        references agents(id) on delete set null,
  label         text        not null default '',
  created_by    text        references users(id) on delete set null,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);

create index if not exists phone_numbers_org_idx   on phone_numbers (org_id);
create index if not exists phone_numbers_agent_idx on phone_numbers (agent_id);

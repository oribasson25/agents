-- The Personal Service Agents Group: a private team of AI workers for one
-- person. A chief at the top, assistants under it (which the chief, or the
-- person, can hire), each with its own instructions and conversation. They
-- search and read the web, keep what they learn, and run scheduled jobs.
--
-- Private like Jarvis: every row hangs off one user and is read only by that
-- user. Nothing here reaches chat_sessions, Interactions or an admin's view.
-- Model calls are charged to the person's organization as source 'psa'.

create table if not exists psa_agents (
  id               text        primary key,
  user_id          text        not null references users(id) on delete cascade,
  -- Who this agent reports to; null for the chief. Deleting a manager moves
  -- its reports up a level in code first, so the cascade only ever takes a
  -- row whose reports were already moved.
  parent_id        text        references psa_agents(id) on delete cascade,
  name             text        not null,
  role             text        not null default '',
  instructions     text        not null default '',
  avatar           text        not null default '',
  -- A model from the organization's list; '' for its default.
  model            text        not null default '',
  -- { web, schedule, memory, team } — what it may do; missing keys mean the default.
  abilities        jsonb       not null default '{}',
  -- 'user', or the id of the agent that hired it.
  created_by       text        not null default 'user',
  -- Answers after this are unread.
  seen_at          timestamptz not null default now(),
  last_message_at  timestamptz,
  -- Set while a turn is running, so a screen that opens mid-turn knows to wait.
  busy_until       timestamptz,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now()
);
create index if not exists psa_agents_user_idx on psa_agents (user_id);
create index if not exists psa_agents_parent_idx on psa_agents (parent_id);

-- One thread per agent: what the person (or its manager, or a schedule) asked,
-- what it answered, and a line for each thing it did on the way.
create table if not exists psa_messages (
  id          bigserial   primary key,
  agent_id    text        not null references psa_agents(id) on delete cascade,
  -- 'user' | 'assistant' | 'activity'
  role        text        not null,
  content     text        not null,
  -- user:      { from: { id, name } } when its manager asked, { task: { id, title } } when a schedule did
  -- assistant: { sources: [{ url, title }], task }
  -- activity:  { kind: 'web' | 'page' | 'delegate' | 'hire' | 'update' | 'schedule' | 'cancel' | 'memory' | 'forget', ... }
  meta        jsonb       not null default '{}',
  created_at  timestamptz not null default now()
);
create index if not exists psa_messages_agent_idx on psa_messages (agent_id, id desc);

-- What the team knows. A row with no agent is the whole team's; a title makes
-- it a note (written by the person, read in full), no title a short fact.
create table if not exists psa_memory (
  id          bigserial   primary key,
  user_id     text        not null references users(id) on delete cascade,
  agent_id    text        references psa_agents(id) on delete cascade,
  title       text        not null default '',
  content     text        not null,
  -- 'user', or the id of the agent that saved it.
  source      text        not null default 'user',
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);
create index if not exists psa_memory_user_idx on psa_memory (user_id, agent_id);

-- Jobs that run on a schedule: at a time once, every N, at a time on chosen
-- days, or cron — in the platform's time zone. The answer lands in the
-- agent's thread.
create table if not exists psa_tasks (
  id             text        primary key,
  user_id        text        not null references users(id) on delete cascade,
  agent_id       text        not null references psa_agents(id) on delete cascade,
  title          text        not null,
  instructions   text        not null,
  -- { mode: 'once', at } | { mode: 'interval', every, unit } | { mode: 'daily', time, days } | { mode: 'cron', cron }
  schedule       jsonb       not null,
  enabled        boolean     not null default true,
  next_run_at    timestamptz,
  last_run_at    timestamptz,
  last_status    text,
  last_result    text,
  runs           int         not null default 0,
  -- A cron tick holds the task while it runs, so an overlapping tick skips it.
  claimed_until  timestamptz,
  created_by     text        not null default 'user',
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now()
);
create index if not exists psa_tasks_user_idx on psa_tasks (user_id);
create index if not exists psa_tasks_due_idx on psa_tasks (next_run_at) where enabled;

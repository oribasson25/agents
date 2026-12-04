-- Tags, issues and dashboards (api/_tags.js, api/_issues.js, api/_dashboards.js).
--
-- A tag is a label an organization defines once, with a description. An 'ai'
-- tag is put on conversations and automation runs by a model that reads each
-- one against the description, after the conversation has gone quiet or the
-- run has finished; a 'manual' tag only ever by a person. A person's choice
-- wins: a tag they removed is kept as state 'off', so the model never puts it
-- back.
--
-- A model's "does not apply" is kept too (state 'no'), so it is not paid
-- for twice: a run is never asked again, a conversation only once it has
-- new messages.
--
-- An issue is something somebody has to fix: a number per organization
-- (ISS-0001), a title, a description, a severity and a status, tied to the
-- message or the run step where it showed. A tag can open one by itself.
--
-- A dashboard is widgets over conversations, runs and issues, drawn by the
-- browser from numbers the server works out (api/_dashboards.js).

create table if not exists tags (
  id              text        primary key,
  org_id          text        not null references organizations(id) on delete cascade,
  name            text        not null,
  -- For an 'ai' tag, the instruction the model judges by.
  description     text        not null default '',
  kind            text        not null default 'ai'
                  check (kind in ('ai', 'manual')),
  applies_to      text        not null default 'conversations'
                  check (applies_to in ('conversations', 'runs', 'both')),
  -- Null means every chatbot (every automation); otherwise only these.
  agent_ids       text[],
  automation_ids  text[],
  -- Putting this tag on something opens an issue about it, once.
  opens_issue     boolean     not null default false,
  issue_severity  text        not null default 'medium'
                  check (issue_severity in ('high', 'medium', 'low')),
  enabled         boolean     not null default true,
  -- Conversations with new messages since this are judged against the tag.
  window_from     timestamptz not null default now(),
  -- What the tag has not judged yet, active (finished) since armed_from and
  -- last read before armed_at, is judged too. Both are now when it is made;
  -- "apply to past" moves armed_from back and armed_at to then.
  armed_from      timestamptz not null default now(),
  armed_at        timestamptz not null default now(),
  created_by      text        references users(id) on delete set null,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now()
);
create unique index if not exists tags_org_name_idx on tags (org_id, lower(name));

-- A tag on a conversation ('on'), a tag a person took off one ('off'), or
-- the model's judgement that it does not apply ('no').
create table if not exists conversation_tags (
  tag_id      text        not null references tags(id) on delete cascade,
  session_id  text        not null references chat_sessions(id) on delete cascade,
  org_id      text        not null,
  state       text        not null default 'on' check (state in ('on', 'off', 'no')),
  source      text        not null default 'ai' check (source in ('ai', 'user')),
  -- How a person's change arrived: null in the browser, else 'mcp', 'cli', 'psa'.
  via         text,
  reason      text        not null default '',
  added_by    text        references users(id) on delete set null,
  created_at  timestamptz not null default now(),
  primary key (tag_id, session_id)
);
create index if not exists conversation_tags_session_idx on conversation_tags (session_id);
create index if not exists conversation_tags_org_idx on conversation_tags (org_id, created_at desc);

create table if not exists run_tags (
  tag_id      text        not null references tags(id) on delete cascade,
  run_id      text        not null references automation_runs(id) on delete cascade,
  org_id      text        not null,
  state       text        not null default 'on' check (state in ('on', 'off', 'no')),
  source      text        not null default 'ai' check (source in ('ai', 'user')),
  via         text,
  reason      text        not null default '',
  added_by    text        references users(id) on delete set null,
  created_at  timestamptz not null default now(),
  primary key (tag_id, run_id)
);
create index if not exists run_tags_run_idx on run_tags (run_id);
create index if not exists run_tags_org_idx on run_tags (org_id, created_at desc);

-- Where tagging has got to. tagged_through is the conversation's updated_at
-- when it was last read, so a message arriving while the model reads it is
-- still judged next time; tagged_at is when that was, for tags armed since.
alter table chat_sessions add column if not exists tagged_at         timestamptz;
alter table chat_sessions add column if not exists tagged_through    timestamptz;
alter table chat_sessions add column if not exists tag_claimed_until timestamptz;
-- Failed reads in a row; after three it is left until it has new messages.
alter table chat_sessions add column if not exists tag_attempts      int not null default 0;
-- One line on what the conversation was about, written by the same call.
alter table chat_sessions add column if not exists summary           text;

alter table automation_runs add column if not exists tagged_at         timestamptz;
alter table automation_runs add column if not exists tag_claimed_until timestamptz;
alter table automation_runs add column if not exists tag_attempts      int not null default 0;

create table if not exists issues (
  id            text        primary key,
  org_id        text        not null references organizations(id) on delete cascade,
  number        int         not null,
  title         text        not null,
  description   text        not null default '',
  severity      text        not null default 'medium' check (severity in ('high', 'medium', 'low')),
  status        text        not null default 'open'
                check (status in ('open', 'in_progress', 'resolved', 'closed')),
  assignee_id   text        references users(id) on delete set null,
  -- Where it showed. The chatbot and automation are kept as plain ids, not
  -- foreign keys: who may read the issue is decided by them, and an issue
  -- about a deleted chatbot must not become everyone's to read.
  session_id    text        references chat_sessions(id) on delete set null,
  run_id        text        references automation_runs(id) on delete set null,
  agent_id      text,
  automation_id text,
  message_index int,
  step_id       text,
  -- The words it is about, kept for when the conversation or run is gone.
  quote         text        not null default '',
  tag_id        text        references tags(id) on delete set null,
  created_by    text        references users(id) on delete set null,
  created_via   text        not null default 'user'
                check (created_via in ('user', 'mcp', 'cli', 'psa', 'tag')),
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  resolved_at   timestamptz,
  closed_at     timestamptz
);
create unique index if not exists issues_org_number_idx on issues (org_id, number);
create index if not exists issues_org_status_idx on issues (org_id, status, created_at desc);
create index if not exists issues_session_idx on issues (session_id) where session_id is not null;
create index if not exists issues_run_idx on issues (run_id) where run_id is not null;
-- A tag opens one issue per conversation (per run), however often it is judged.
create unique index if not exists issues_tag_session_idx on issues (tag_id, session_id)
  where tag_id is not null and session_id is not null;
create unique index if not exists issues_tag_run_idx on issues (tag_id, run_id)
  where tag_id is not null and run_id is not null;

-- The last issue number each organization handed out.
create table if not exists issue_counters (
  org_id  text primary key references organizations(id) on delete cascade,
  last    int  not null default 0
);

create table if not exists dashboards (
  id          text        primary key,
  org_id      text        not null references organizations(id) on delete cascade,
  name        text        not null,
  description text        not null default '',
  -- 'org': everyone in the organization sees it; 'private': its maker only.
  visibility  text        not null default 'org' check (visibility in ('org', 'private')),
  -- { range, widgets: [...] }, checked by api/_dashboards.js on every write.
  spec        jsonb       not null default '{}',
  created_by  text        references users(id) on delete set null,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);
create index if not exists dashboards_org_idx on dashboards (org_id, updated_at desc);

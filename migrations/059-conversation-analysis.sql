-- Conversation analysis (api/_analysis.js).
--
-- An AI Agent can analyze each of its conversations once it ends: a model
-- reads the conversation, writes a summary by the agent's own instructions
-- and judges each of the agent's success goals (agent.analysis). The
-- platform works out a score from 0 to 100 from the goals and their weights,
-- and whether the conversation passed: its score reached the pass mark and
-- no critical goal failed.
--
-- A conversation keeps its latest analysis only. A WhatsApp or widget
-- conversation that carries on after it was analyzed is analyzed again once
-- it has gone quiet again, and the new analysis replaces the old one.

create table if not exists conversation_analyses (
  session_id  text        primary key references chat_sessions(id) on delete cascade,
  agent_id    text        not null references agents(id) on delete cascade,
  org_id      text        not null,
  status      text        not null default 'done' check (status in ('done', 'failed')),
  -- 0–100, worked out from the goals; null when no goal applied.
  score       int,
  passed      boolean,
  summary     text        not null default '',
  -- Each goal as it was judged: its settings then, and what the model said.
  goals       jsonb       not null default '[]',
  pass_score  int,
  model       text,
  cost_usd    numeric,
  -- What the conversation was at when it was read (chat_sessions.updated_at).
  through     timestamptz,
  -- 'auto' (the conversation ended), or the id of the person who asked.
  by          text        not null default 'auto',
  error       text,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);
create index if not exists conversation_analyses_agent_idx on conversation_analyses (agent_id, updated_at desc);
create index if not exists conversation_analyses_org_idx on conversation_analyses (org_id, updated_at desc);

-- Where analysis has got to on each conversation, as tagging does
-- (migration 046): analyzed_through is the updated_at that was read, so a
-- message arriving while the model reads is still analyzed next time.
alter table chat_sessions add column if not exists analyzed_through       timestamptz;
alter table chat_sessions add column if not exists analysis_claimed_until timestamptz;
-- Failed reads in a row; after three the failure itself is kept as the analysis.
alter table chat_sessions add column if not exists analysis_attempts      int not null default 0;

-- Recording analyzers (api/_analyzer.js).
--
-- An AI Agent of kind "analyzer" (agents.data->>'kind') does not chat. It is
-- sent recordings, or transcripts, over its own API: it transcribes a
-- recording with the speakers told apart, works out which speaker is the
-- representative, and runs the agent's conversation analysis on it (summary,
-- success goals, score: migration 059). Each recording becomes a
-- conversation of the analyzer (chat_sessions.source = 'api').

-- One key per analyzer. Only its hash is kept; the key is shown once.
create table if not exists analyzer_keys (
  agent_id     text        primary key references agents(id) on delete cascade,
  key_hash     text        not null unique,
  prefix       text        not null,
  created_by   text,
  created_at   timestamptz not null default now(),
  last_used_at timestamptz
);

-- A recording or transcript sent to an analyzer, from receipt to result.
create table if not exists analyzer_jobs (
  id               text        primary key,
  agent_id         text        not null references agents(id) on delete cascade,
  org_id           text        not null,
  -- The conversation it became, once transcribed.
  session_id       text        references chat_sessions(id) on delete set null,
  -- uploading (parts still arriving) → queued → working → done | failed
  status           text        not null default 'queued' check (status in ('uploading', 'queued', 'working', 'done', 'failed')),
  -- What it is doing while working: transcribing | analyzing.
  step             text,
  source           text        not null check (source in ('url', 'upload', 'transcript')),
  audio_url        text,
  -- What was sent as text: a transcript, kept until it is a conversation.
  transcript       jsonb,
  name             text,
  mime             text,
  format           text,
  size             bigint,
  parts            int         not null default 0,
  seconds          numeric,
  external_id      text,
  -- The sender's own fields, shown on the conversation.
  metadata         jsonb       not null default '{}',
  language         text,
  occurred_at      timestamptz,
  callback_url     text,
  -- null (none asked) | pending | sent | failed
  callback_status  text,
  callback_attempts int        not null default 0,
  callback_next_at timestamptz,
  callback_error   text,
  attempts         int         not null default 0,
  claimed_until    timestamptz,
  error            text,
  cost_usd         numeric     not null default 0,
  -- 'api' (the analyzer's key) or the id of the person who sent it.
  created_by       text        not null default 'api',
  -- Whose settings judge it: null is the published version (everything sent
  -- with the key); a person trying a recording on the screen uses the draft.
  branch_id        text,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  -- The audio is kept two days, then only the text is.
  audio_expires_at timestamptz,
  audio_deleted_at timestamptz
);
create index if not exists analyzer_jobs_agent_idx on analyzer_jobs (agent_id, created_at desc);
create index if not exists analyzer_jobs_due_idx on analyzer_jobs (status, claimed_until) where status in ('queued', 'working');
create index if not exists analyzer_jobs_callback_idx on analyzer_jobs (callback_next_at) where callback_status = 'pending';
create index if not exists analyzer_jobs_audio_idx on analyzer_jobs (audio_expires_at) where audio_deleted_at is null;
-- The sender's own id is unique per analyzer, so sending the same recording twice gives back the first job.
create unique index if not exists analyzer_jobs_external_idx on analyzer_jobs (agent_id, external_id) where external_id is not null;

-- A recording's bytes, base64 in parts of 2 MB, kept until audio_expires_at.
create table if not exists analyzer_audio_parts (
  job_id  text not null references analyzer_jobs(id) on delete cascade,
  n       int  not null,
  bytes   int  not null default 0,
  data    text not null,
  primary key (job_id, n)
);

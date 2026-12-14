-- Tools that run as a conversation starts (api/_startTools.js).
--
-- A chatbot's Python tool can be switched to run when a conversation starts:
-- while the opening message is shown or said, with what is known about the
-- conversation (the caller's number, the channel). What it returns is told to
-- the chatbot for the whole conversation. One row per conversation keeps that,
-- so every turn reads the same results, a turn that comes before they are
-- done waits for them, and Interactions shows them.
--
-- The widget runs them as it opens, before the conversation is stored in
-- chat_sessions (it may never be: nobody writes), so this is a table of its
-- own, keyed by the conversation's id, and `branch_id` says which version of
-- the chatbot they ran on, for the first turn to answer from the same one.
-- `attempt` lets a run that was abandoned be taken over by exactly one turn.
create table if not exists conversation_starts (
  session_id  text        primary key,
  agent_id    text        not null references agents(id) on delete cascade,
  source      text        not null,
  branch_id   text,
  status      text        not null default 'running',   -- running | done
  results     jsonb       not null default '[]'::jsonb,  -- [{ name, input, result | error, ms }]
  attempt     int         not null default 1,
  started_at  timestamptz not null default now(),
  finished_at timestamptz
);

create index if not exists conversation_starts_started_idx on conversation_starts (started_at);

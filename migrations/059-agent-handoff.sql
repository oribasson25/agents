-- One AI Agent passes a conversation to another (api/_handoff.js).
--
-- A conversation stays one row in chat_sessions, under the chatbot it began
-- with (agent_id: the widget, app, WhatsApp number or phone line it came in
-- on). When that chatbot calls transfer_to_agent, another chatbot of the same
-- organization takes it over: from then on every turn on that channel is
-- answered by `holder_id` (on `holder_branch_id`, its branch drawn when it
-- took over), until the conversation goes quiet for long enough
-- (HOLD_IDLE_MS) and the chatbot it began with answers again.
--
-- `handoffs` is the log, one entry per handoff: who passed it to whom, why,
-- the notes the first one wrote for the next, the tools it ran just before,
-- what the next one's own start tools returned, and when. `agent_ids` is
-- every chatbot that has held the conversation (null while only the first
-- has), so Interactions lists it under each of them, and a conversation is
-- never passed back to a chatbot that already had it.
--
-- Adding columns with no default, or a constant one, does not rewrite the
-- table, so this is quick on a large chat_sessions.
alter table chat_sessions add column if not exists holder_id        text references agents(id) on delete set null;
alter table chat_sessions add column if not exists holder_branch_id text;
alter table chat_sessions add column if not exists handoffs         jsonb not null default '[]'::jsonb;
alter table chat_sessions add column if not exists agent_ids        text[];

create index if not exists chat_sessions_agent_ids_idx on chat_sessions using gin (agent_ids) where agent_ids is not null;

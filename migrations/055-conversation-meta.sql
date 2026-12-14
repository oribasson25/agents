-- A conversation's details: a small key-value store per conversation
-- (api/_sessionMeta.js). A voice call keeps the caller's gender here
-- (caller_gender, caller_gender_by, caller_gender_turn), and over MCP anyone
-- who may edit the chatbot reads and writes any key (get_conversation,
-- set_conversation_details). Adding a column with a constant default does not
-- rewrite the table, so this is quick on a large chat_sessions.
alter table chat_sessions add column if not exists meta jsonb not null default '{}'::jsonb;

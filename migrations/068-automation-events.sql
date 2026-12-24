-- Automations started by things happening on the platform (api/_automationEvents.js).
-- A conversation is announced to "Conversation ended" triggers once each time it ends:
-- events_through is the updated_at it was announced for.
alter table chat_sessions add column if not exists events_through timestamptz;

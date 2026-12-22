-- The recordings of voice tests (api/_testRecording.js).
--
-- A test call in the editor runs in the browser, so nothing records it the
-- way Twilio records a phone call. The browser records it itself, both sides,
-- as MP3 (mobile/call-recording.js), and sends it a few seconds at a time:
-- the parts of a conversation, one after the other, are the file. Manual
-- tests plays it. Kept 30 days, then only the conversation's text is.
create table if not exists test_recording_parts (
  session_id text        not null references chat_sessions(id) on delete cascade,
  n          int         not null,
  bytes      int         not null,
  data       bytea       not null,
  created_at timestamptz not null default now(),
  primary key (session_id, n)
);
-- What is past its 30 days, by when each recording began.
create index if not exists test_recording_parts_age_idx on test_recording_parts (created_at) where n = 0;

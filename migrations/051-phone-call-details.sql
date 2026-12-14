-- What a phone call's page shows beyond its words (api/phone/calls.js):
--
--   call_sid   Twilio's id for the call
--   events     the call's log: speech heard and ignored, turns sent, what was
--              transcribed and how fast, tools with their timing, answers cut
--              off, errors, how it ended (api/_phoneCall.js)
--   recording  { sid, at, status, error }: Twilio's recording of both sides,
--              and when (ms into the call) it started
--   info       the models and voice the call ran on
--   twilio     the call as Twilio billed it, read once it is over
--
-- Safe to re-run.

alter table phone_calls add column if not exists call_sid  text;
alter table phone_calls add column if not exists events    jsonb not null default '[]';
alter table phone_calls add column if not exists recording jsonb;
alter table phone_calls add column if not exists info      jsonb;
alter table phone_calls add column if not exists twilio    jsonb;

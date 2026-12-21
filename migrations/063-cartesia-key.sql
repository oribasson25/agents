-- The platform's Cartesia key (text to speech: api/_cartesia.js), sealed like
-- the OpenRouter key, and its last four characters to show in Admin › Platform.
alter table platform_billing add column if not exists cartesia_key      text not null default '';
alter table platform_billing add column if not exists cartesia_key_hint text not null default '';

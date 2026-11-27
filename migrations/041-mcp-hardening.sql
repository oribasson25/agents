-- MCP, after an independent review of 040.
--
-- A refresh token or an authorization code presented a second time means one
-- of the two presenters stole it. OAuth's answer is to end the grant, so the
-- thief loses it too: api_tokens keeps the refresh token it last replaced, and
-- a code remembers the grant it was exchanged for.
--
-- Personal access tokens made before MCP existed were made for the CLI; they
-- are not let into /mcp. A token is let in only when it was made for it
-- (scope 'mcp', from Settings > Connect an AI) — nothing to backfill: every
-- existing row keeps scope ''.

alter table api_tokens  add column if not exists prev_refresh_hash text;
alter table oauth_codes add column if not exists grant_id text;

create index if not exists api_tokens_prev_refresh_idx on api_tokens (prev_refresh_hash) where prev_refresh_hash is not null;

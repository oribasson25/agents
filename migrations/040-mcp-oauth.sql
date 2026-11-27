-- MCP: letting an AI from outside the platform (Claude, ChatGPT, Cursor…) work
-- in an account, as the person who connected it.
--
-- An MCP client gets in one of two ways:
--   - a personal access token from Settings, sent as a header (Claude Code,
--     Cursor, anything that takes a header) — the api_tokens rows of 014;
--   - OAuth 2.1 (claude.ai, Claude Desktop, ChatGPT): the client registers
--     itself (oauth_clients), the person signs in and approves on
--     /oauth/authorize (oauth_codes), and the client is handed an access token
--     and a refresh token.
--
-- An OAuth grant is one row in api_tokens, so it is listed and revoked in the
-- same place as a personal token, and a password reset revokes it with the
-- rest. Its access token and refresh token rotate in place on every refresh.
-- `kind` = 'oauth' and the 8legs_mcp_ prefix keep it out of every endpoint but
-- /mcp: the CLI endpoints only accept 8legs_pat_.

create table if not exists oauth_clients (
  id            text        primary key,
  name          text        not null default '',
  redirect_uris jsonb       not null default '[]'::jsonb,
  -- Only for a client that asked to authenticate with a secret; public
  -- clients (PKCE alone) have none.
  secret_hash   text,
  created_at    timestamptz not null default now(),
  last_used_at  timestamptz
);

create table if not exists oauth_codes (
  code_hash      text        primary key,
  client_id      text        not null references oauth_clients(id) on delete cascade,
  user_id        text        not null references users(id) on delete cascade,
  redirect_uri   text        not null,
  code_challenge text        not null,
  scope          text        not null default '',
  resource       text        not null default '',
  expires_at     timestamptz not null,
  used_at        timestamptz
);

create index if not exists oauth_codes_expiry_idx on oauth_codes (expires_at);

alter table api_tokens add column if not exists kind text not null default 'pat';
alter table api_tokens add column if not exists scope text not null default '';
alter table api_tokens add column if not exists client_id text references oauth_clients(id) on delete cascade;
alter table api_tokens add column if not exists refresh_hash text;
alter table api_tokens add column if not exists refresh_expires_at timestamptz;

create unique index if not exists api_tokens_refresh_idx on api_tokens (refresh_hash) where refresh_hash is not null;

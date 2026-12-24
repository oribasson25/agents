-- The MCP servers an organization connects (the MCP tab, api/_mcpServers.js):
-- someone else's MCP server, reached over HTTP, whose tools the organization's
-- AI Agents, automations, cron jobs, apps and personal agents can then use.
--
--   name     what people call it ("Linear"), unique in the organization
--   slug     the short word its tools carry for a model (linear__create_issue)
--   url      where it answers (Streamable HTTP or the older HTTP+SSE)
--   auth     'none' | 'headers' | 'oauth'; what is not secret about it, such
--            as the OAuth endpoints, the client id and when the token expires
--   sealed   what is secret, sealed (api/_connections.js encryptSecret): the
--            headers' values, the OAuth client secret and tokens. Never shown
--            again, to its admin included.
--   tools    what tools/list last said: [{ name, description, inputSchema }]
--
-- Safe to re-run.

create table if not exists org_mcp_servers (
  id            text        primary key,
  org_id        text        not null references organizations(id) on delete cascade,
  name          text        not null,
  slug          text        not null,
  url           text        not null,
  transport     text        not null default 'auto',
  auth          jsonb       not null default '{}'::jsonb,
  sealed        text        not null default '',
  tools         jsonb       not null default '[]'::jsonb,
  info          jsonb       not null default '{}'::jsonb,
  enabled       boolean     not null default true,
  status        text        not null default 'new',
  problem       text,
  checked_at    timestamptz,
  created_by    text        references users(id) on delete set null,
  updated_by    text        references users(id) on delete set null,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);

create unique index if not exists org_mcp_servers_name_idx on org_mcp_servers (org_id, lower(name));
create unique index if not exists org_mcp_servers_slug_idx on org_mcp_servers (org_id, slug);

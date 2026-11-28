-- What a person changed from outside the platform's screens (through the MCP
-- server, as Claude or another assistant acting for them, or through the CLI)
-- and has not looked at here yet. The sidebar puts a dot on each section that
-- has a row; opening the section deletes its rows.
--
-- One row per changed thing: a hundred rows written to one table are one
-- change, kept at the time of the latest.

create table if not exists unseen_changes (
  user_id     text        not null references users(id) on delete cascade,
  -- The sidebar section: 'agents' | 'apps' | 'automations' | 'tables' | 'connections' | 'settings' | 'team'
  area        text        not null,
  -- The chatbot, app, automation or table; '' when the write did not say.
  item_id     text        not null default '',
  -- Its name when the write said it, for one that is gone by the time it is shown.
  item_name   text        not null default '',
  -- 'create' | 'update' | 'delete': the latest.
  action      text        not null,
  -- 'mcp' | 'cli': the latest.
  via         text        not null,
  times       int         not null default 1,
  changed_at  timestamptz not null default now(),
  primary key (user_id, area, item_id)
);

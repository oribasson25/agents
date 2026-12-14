-- The organization's own tools ("global tools"): Python tools written once and
-- had by every AI Agent of the organization, unless an agent switches one off
-- (agent.orgToolsOff in its data). An agent's own tool of the same name wins.
--
-- `data` is the tool, shaped like an agent's tool: { id, name, description,
-- parameters, packages, envVars, code, announce } (api/_orgTools.js).
--
-- Safe to re-run.

create table if not exists org_tools (
  id          text        primary key,
  org_id      text        not null references organizations(id) on delete cascade,
  data        jsonb       not null,
  created_by  text        references users(id) on delete set null,
  updated_by  text        references users(id) on delete set null,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

create index if not exists org_tools_org_idx on org_tools (org_id);

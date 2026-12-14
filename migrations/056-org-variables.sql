-- The organization's global variables: values every AI Agent and automation
-- of the organization can use (api/_orgVars.js).
--
--   name      letters, digits and _, unique in the organization
--   secret    a secret's value is sealed (api/_connections.js encryptSecret)
--             and never leaves the server again: nobody sees it after it is
--             set, its admin can only replace it
--   value     the value as it is for one that is not secret; the sealed text
--             for one that is
--
-- Safe to re-run.

create table if not exists org_variables (
  id           text        primary key,
  org_id       text        not null references organizations(id) on delete cascade,
  name         text        not null,
  secret       boolean     not null default false,
  value        text        not null default '',
  description  text        not null default '',
  created_by   text        references users(id) on delete set null,
  updated_by   text        references users(id) on delete set null,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);

create unique index if not exists org_variables_name_idx on org_variables (org_id, name);

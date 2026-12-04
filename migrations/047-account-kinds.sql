-- Two kinds of account: a personal one and an organization.
--
--   'personal'      one person. It is still an organization row underneath,
--                   with that person as its admin, so models, billing, limits,
--                   connections and everything in it work exactly as in an
--                   organization. What it cannot do is take in more people:
--                   api/_orgs.js createMember refuses, for the platform admin
--                   too. Its admin may turn it into an organization (one way).
--   'organization'  an admin and the people the admin adds (Team).
--
-- Every account that exists today is an organization, so nothing changes for
-- anyone. Adding a column with a default is safe under the code that runs now.

alter table organizations add column if not exists kind text not null default 'organization';

do $$ begin
  alter table organizations add constraint organizations_kind_check check (kind in ('personal', 'organization'));
exception when duplicate_object then null; end $$;

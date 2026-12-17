-- 8Legs Studio: presentations, videos and images an organization makes from
-- words (api/_studio*.js, api/studio.js).
--
--   studio_creations   one presentation, video or image: what was asked
--                      (spec), the plan that was agreed (plan) and the thing
--                      itself as its editor keeps it (doc)
--   studio_assets      a file the Studio made or was given: a picture, a clip,
--                      a voiceover, a logo, a file of an imported skill. Its
--                      bytes are in studio_asset_parts, ~2 MB a part, as base64
--                      text (the database is reached over HTTP, where text
--                      travels as it is), so a video is read a part at a time
--   studio_jobs        a video clip being made by a model: submitted, polled
--                      (api/cron/studio.js and the editor), downloaded
--   studio_brand_kits  an organization's look: colours, fonts, logos, voice
--   studio_skills      design skills: instructions the Studio follows for one
--                      kind of job, written here or imported (Claude, ChatGPT,
--                      GitHub). An imported skill's scripts are kept, never run
--
-- Safe to re-run.

create table if not exists studio_creations (
  id          text        primary key,
  org_id      text        not null references organizations(id) on delete cascade,
  kind        text        not null,                       -- image | video | presentation
  title       text        not null default '',
  status      text        not null default 'draft',       -- draft | planned | making | ready | failed
  spec        jsonb       not null default '{}'::jsonb,
  plan        jsonb,
  doc         jsonb       not null default '{}'::jsonb,
  thumb       text,
  cost_usd    numeric     not null default 0,
  error       text,
  created_by  text        references users(id) on delete set null,
  updated_by  text        references users(id) on delete set null,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);
create index if not exists studio_creations_org_idx on studio_creations (org_id, updated_at desc);

create table if not exists studio_assets (
  id           text        primary key,
  org_id       text        not null references organizations(id) on delete cascade,
  creation_id  text,
  kind         text        not null default 'image',      -- image | video | audio | logo | file
  mime         text        not null default '',
  name         text        not null default '',
  size         integer     not null default 0,
  width        integer,
  height       integer,
  seconds      numeric,
  parts        integer     not null default 0,
  source       jsonb       not null default '{}'::jsonb,
  created_by   text        references users(id) on delete set null,
  created_at   timestamptz not null default now()
);
create index if not exists studio_assets_org_idx on studio_assets (org_id, created_at desc);
create index if not exists studio_assets_creation_idx on studio_assets (creation_id);

create table if not exists studio_asset_parts (
  asset_id  text     not null references studio_assets(id) on delete cascade,
  n         integer  not null,
  data      text     not null,
  primary key (asset_id, n)
);

create table if not exists studio_jobs (
  id           text        primary key,
  org_id       text        not null references organizations(id) on delete cascade,
  creation_id  text        references studio_creations(id) on delete cascade,
  target       text        not null default '',          -- the scene it is for
  kind         text        not null default 'video',
  model        text        not null,
  request      jsonb       not null default '{}'::jsonb,
  provider_id  text,
  polling_url  text,
  status       text        not null default 'pending',   -- pending | running | done | failed
  progress     integer,
  hold         jsonb,
  est_usd      numeric,
  cost_usd     numeric,
  asset_id     text,
  error        text,
  created_by   text        references users(id) on delete set null,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);
create index if not exists studio_jobs_open_idx on studio_jobs (status, updated_at) where status in ('pending', 'running');
create index if not exists studio_jobs_creation_idx on studio_jobs (creation_id);

create table if not exists studio_brand_kits (
  id          text        primary key,
  org_id      text        not null references organizations(id) on delete cascade,
  name        text        not null,
  is_default  boolean     not null default false,
  kit         jsonb       not null default '{}'::jsonb,
  created_by  text        references users(id) on delete set null,
  updated_by  text        references users(id) on delete set null,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);
create index if not exists studio_brand_kits_org_idx on studio_brand_kits (org_id);

create table if not exists studio_skills (
  id            text        primary key,
  org_id        text        not null references organizations(id) on delete cascade,
  name          text        not null,
  kind          text        not null default 'any',      -- any | image | video | presentation
  description   text        not null default '',
  instructions  text        not null default '',
  auto_pick     boolean     not null default true,
  brand_kit_id  text,
  models        jsonb       not null default '{}'::jsonb,
  files         jsonb       not null default '[]'::jsonb,
  source        jsonb       not null default '{}'::jsonb,
  scripts_on    boolean     not null default false,
  created_by    text        references users(id) on delete set null,
  updated_by    text        references users(id) on delete set null,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);
create index if not exists studio_skills_org_idx on studio_skills (org_id);

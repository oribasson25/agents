-- Cron jobs: Python scripts an organization's admin writes, run on a schedule
-- or by hand, that reach the whole platform as that person (api/_cronJobs.js;
-- the screen is api/cron-jobs.js, the clock api/cron/jobs.js, and what a
-- script calls back on api/cron-call.js).
--
-- cron_jobs       the script and when it runs
--   schedule        { mode: once | interval | daily | cron, … } as
--                   api/_schedule.js reads it; null = only by hand
--   run_as          whom it acts as: the admin who last wrote its code. A job
--                   whose person left the organization, or is no longer its
--                   admin, does not run until another admin saves it
--   next_run_at     when it fires next; null when it never does by itself
-- cron_runs       one run of it
--   source          schedule | manual | mcp
--   status          running | done | failed | stopped
--   token_hash      the hash of the key this run's script calls back with;
--                   the key works only while the run is `running`
--   output          the end of what it printed; `result` what it returned
--   calls           how many times it called the platform
--
-- A job never overlaps itself: one row per job may be `running`.
--
-- Safe to re-run.

create table if not exists cron_jobs (
  id           text        primary key,
  org_id       text        not null references organizations(id) on delete cascade,
  name         text        not null,
  description  text        not null default '',
  code         text        not null default '',
  packages     jsonb       not null default '[]'::jsonb,
  schedule     jsonb,
  enabled      boolean     not null default true,
  run_as       text        references users(id) on delete set null,
  next_run_at  timestamptz,
  created_by   text        references users(id) on delete set null,
  updated_by   text        references users(id) on delete set null,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);

create index if not exists cron_jobs_org_idx on cron_jobs (org_id);
create index if not exists cron_jobs_due_idx on cron_jobs (next_run_at) where enabled and next_run_at is not null;

create table if not exists cron_runs (
  id             text        primary key,
  job_id         text        not null references cron_jobs(id) on delete cascade,
  org_id         text        not null references organizations(id) on delete cascade,
  source         text        not null default 'manual',
  status         text        not null default 'running',
  run_as         text        references users(id) on delete set null,
  started_by     text        references users(id) on delete set null,
  scheduled_for  timestamptz,
  token_hash     text,
  started_at     timestamptz not null default now(),
  finished_at    timestamptz,
  output         text        not null default '',
  result         text        not null default '',
  error          text        not null default '',
  calls          integer     not null default 0
);

create index if not exists cron_runs_job_idx on cron_runs (job_id, started_at desc);
create index if not exists cron_runs_org_running_idx on cron_runs (org_id) where status = 'running';
create unique index if not exists cron_runs_one_at_a_time_idx on cron_runs (job_id) where status = 'running';
create unique index if not exists cron_runs_token_idx on cron_runs (token_hash) where token_hash is not null;

-- A cron job outlives the person who wrote it (api/_cronJobs.js).
--
-- cron_jobs.run_as stays the person who last wrote the script. When they are
-- gone, or no longer the organization's admin, its runs act through another of
-- the organization's admins, for the organization only.
--
-- cron_runs
--   run_as          whom this run acted as (until now: always the author)
--   for_org         true when that was not the author but an admin standing in
--                   for the organization: such a run reaches what belongs to
--                   the organization, and nothing of the admin's own
--
-- Safe to re-run.

alter table cron_runs add column if not exists for_org boolean not null default false;

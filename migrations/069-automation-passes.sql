-- Loops and Parallels whose steps wait run each item or branch as a pass: a
-- run of its own (source 'pass') whose parent_run_id is the run its container
-- is in. A container waiting for its passes looks them up by that column.
create index if not exists automation_runs_parent_idx
  on automation_runs (parent_run_id) where parent_run_id is not null;

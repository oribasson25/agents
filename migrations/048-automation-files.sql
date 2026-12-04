-- Files a WhatsApp message brought to an automation: a photo, a PDF, a Word
-- file that a "Read document" step will read.
--
-- A WhatsApp file can only be downloaded while the number's connection is
-- open, so the worker keeps it when the message arrives, and the run carries a
-- reference to it ({ file: 'whatsapp', id, ... }) instead of the file. Only an
-- automation that has a Read document step gets one; nothing is kept for the
-- others. A step reads a file only by id and only inside its own organization.
--
-- At most 5 MB each, kept as base64 text (the database is reached over HTTP,
-- where text travels as it is), and deleted after 30 days with the runs
-- (pruneRuns, api/_automations.js).
--
-- Safe to re-run.

create table if not exists automation_files (
  id          text        primary key,
  org_id      text        not null references organizations(id) on delete cascade,
  name        text        not null default '',
  mime        text        not null default '',
  size        integer     not null default 0,
  data        text        not null,
  created_at  timestamptz not null default now()
);

create index if not exists automation_files_created_idx on automation_files (created_at);

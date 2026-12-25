-- Meetings: the organization's own video meetings (api/_meetings.js).
--
-- A meeting is a room on LiveKit (api/_livekit.js) that anyone with its link
-- (/m/<code>) can ask to join; its host lets each person in. Up to 8 people,
-- up to 60 minutes. What is said can be written down, heard translated, and
-- summed up at the end; each of these is a switch of the meeting's, and off
-- it costs nothing. The sound can be recorded by the host's browser (MP3).

-- The platform's LiveKit project (Admin › Platform), the secret sealed as the
-- other keys are, and the monthly minutes new meetings stop short of.
alter table platform_billing add column if not exists livekit_url         text    not null default '';
alter table platform_billing add column if not exists livekit_key         text    not null default '';
alter table platform_billing add column if not exists livekit_secret      text    not null default '';
alter table platform_billing add column if not exists livekit_secret_hint text    not null default '';
alter table platform_billing add column if not exists meeting_minutes_cap integer not null default 5000;

create table if not exists meetings (
  id             text        primary key,
  org_id         text        not null references organizations(id) on delete cascade,
  host_user_id   text        references users(id) on delete set null,
  -- The link: /m/<code>.
  code           text        not null unique,
  title          text        not null default '',
  -- scheduled | live | ended
  status         text        not null default 'scheduled',
  -- { transcribe, translate, summary, record, language }
  settings       jsonb       not null default '{}',
  starts_at      timestamptz,
  started_at     timestamptz,
  ended_at       timestamptz,
  -- No one new may ask to come in.
  locked         boolean     not null default false,
  -- '' (none asked for) | pending | working | done | failed
  summary_status text        not null default '',
  summary        jsonb,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now()
);
create index if not exists meetings_org_idx on meetings (org_id, created_at desc);
create index if not exists meetings_live_idx on meetings (status) where status = 'live';

-- Everyone who asked to come in, and whether they were let in. The id is the
-- person's identity in the LiveKit room.
create table if not exists meeting_people (
  id           text        primary key,
  meeting_id   text        not null references meetings(id) on delete cascade,
  -- host | guest (an organization's member who knocks is a guest too)
  kind         text        not null default 'guest',
  user_id      text        references users(id) on delete set null,
  name         text        not null,
  -- The language they speak: he | en | ar | ru | es
  language     text        not null default '',
  -- knocking | admitted | denied | removed | left
  state        text        not null default 'knocking',
  -- The device's key (sha256): a person comes back on it without knocking again.
  key_hash     text        not null default '',
  knocked_at   timestamptz not null default now(),
  admitted_at  timestamptz,
  joined_at    timestamptz,
  seen_at      timestamptz,
  left_at      timestamptz
);
create index if not exists meeting_people_meeting_idx on meeting_people (meeting_id, state);
-- The month's minutes, platform-wide (the free plan's are the whole platform's).
create index if not exists meeting_people_joined_idx on meeting_people (joined_at) where joined_at is not null;

-- What was said, a sentence at a time, and what it was translated into.
create table if not exists meeting_lines (
  id           bigserial   primary key,
  meeting_id   text        not null references meetings(id) on delete cascade,
  person_id    text        not null,
  name         text        not null default '',
  -- Milliseconds from the meeting's start.
  at_ms        integer     not null default 0,
  lang         text        not null default '',
  text         text        not null,
  -- { "<lang>": "<text>" }
  translations jsonb       not null default '{}',
  created_at   timestamptz not null default now()
);
create index if not exists meeting_lines_meeting_idx on meeting_lines (meeting_id, id);

-- The recording, MP3 from the host's browser, in parts that make the file one
-- after the other. Kept 30 days.
create table if not exists meeting_recording_parts (
  meeting_id text        not null references meetings(id) on delete cascade,
  n          int         not null,
  bytes      int         not null,
  data       bytea       not null,
  created_at timestamptz not null default now(),
  primary key (meeting_id, n)
);
create index if not exists meeting_recording_parts_age_idx on meeting_recording_parts (created_at) where n = 0;

-- "Start counting again" in Admin › Usage.
--
-- The platform admin can set the usage counted so far aside and count from
-- now: every llm_usage row moves here, the month counters (llm_month_spend)
-- go back to $0, and OpenRouter's figure for the key is counted from the same
-- moment. That last part is what makes the two comparable: OpenRouter counts
-- everything spent on the key, including calls that never went through
-- 8Legs (a script, a test, another app), and until now the screen set its
-- monthly total next to ours with no way to tell those apart.
--
-- A row is kept whole, as JSON, so a column added to llm_usage later does not
-- break the move.
create table if not exists llm_usage_archive (
  id           bigserial   primary key,
  archived_at  timestamptz not null default now(),
  row          jsonb       not null
);

-- When the counting started again, and who started it.
alter table platform_billing add column if not exists usage_reset_at timestamptz;
alter table platform_billing add column if not exists usage_reset_by text references users(id) on delete set null;
-- What OpenRouter said the key had used in all at that moment (USD), and which
-- key that was (the first 16 hex characters of its SHA-256), so the screen can
-- show OpenRouter's count since then, and knows when the key has changed.
alter table platform_billing add column if not exists openrouter_usage_baseline numeric;
alter table platform_billing add column if not exists openrouter_baseline_key text;

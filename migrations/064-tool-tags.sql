-- Tags put on by what a chatbot's tool did (api/_tags.js): kind 'tool', with
-- its rule { tool, outcome } ('*' for any tool; 'failed' or 'succeeded').
-- The platform puts one on without a model, and marks the row source 'rule'.
--
-- The checks of 046 were written inline, so Postgres named them; they are
-- found by what they check rather than by a name.
do $$
declare c record;
begin
  for c in
    select con.conname, rel.relname
    from pg_constraint con join pg_class rel on rel.oid = con.conrelid
    where con.contype = 'c'
      and ((rel.relname = 'tags' and pg_get_constraintdef(con.oid) like '%kind%')
        or (rel.relname in ('conversation_tags', 'run_tags') and pg_get_constraintdef(con.oid) like '%source%'))
  loop
    execute format('alter table %I drop constraint %I', c.relname, c.conname);
  end loop;
end $$;

alter table tags add constraint tags_kind_check check (kind in ('ai', 'manual', 'tool'));
alter table conversation_tags add constraint conversation_tags_source_check check (source in ('ai', 'user', 'rule'));
alter table run_tags add constraint run_tags_source_check check (source in ('ai', 'user', 'rule'));

alter table tags add column if not exists rule jsonb;

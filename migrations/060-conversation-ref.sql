-- Every conversation gets a short id of its own, `ref` (10 characters such
-- as "k7m2x9q4ab"), so a link can point at exactly one conversation:
-- /app#conversation/<ref> opens it in Interactions, and over MCP
-- get_conversation takes it (or the link) as well as the id.
--
-- The id a conversation already has could not be that: a phone call's is
-- "call:<the caller's number>:<Twilio's call id>", a WhatsApp chat's carries
-- the number too, and a link gets pasted into chats, mail and tickets.
--
-- The letters leave out 0 1 i l o, which are read for one another. The
-- function draws again in the (very unlikely) case a ref is already taken,
-- so an insert never fails on the unique index below.

create or replace function new_conversation_ref() returns text
language plpgsql volatile as $$
declare
  letters constant text := '23456789abcdefghjkmnpqrstuvwxyz';
  r text;
begin
  loop
    r := '';
    for i in 1..10 loop
      r := r || substr(letters, 1 + floor(random() * 31)::int, 1);
    end loop;
    exit when not exists (select 1 from chat_sessions where ref = r);
  end loop;
  return r;
end
$$;

alter table chat_sessions add column if not exists ref text;

-- New conversations get one from now on; then the ones already stored.
alter table chat_sessions alter column ref set default new_conversation_ref();
update chat_sessions set ref = new_conversation_ref() where ref is null;

alter table chat_sessions alter column ref set not null;
create unique index if not exists chat_sessions_ref_key on chat_sessions (ref);

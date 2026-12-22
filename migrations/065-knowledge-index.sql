-- Knowledge: an index of its own (api/_knowledge.js).
--
-- Until now the searchable pieces of a document were more rows of `documents`,
-- found by shared words only, and the model rewrote the document itself so
-- those words would be there. Now a document stays as it was written, and what
-- search needs is kept beside it:
--
--   knowledge_chunks   the pieces: their text, the headings they stand under,
--                      a line the model wrote about each (for search only),
--                      and their words in the forms search compares
--                      (api/_lex.js: Hebrew prefixes and endings taken off)
--   knowledge_vectors  what each piece means, as a vector. Keyed by the text it
--                      was made from, so a site crawled again twice a day, or
--                      a document with one line changed, is not paid for twice
--
-- Nothing is deleted here. A document with no index yet is still found through
-- its old pieces, and /api/cron/knowledge indexes the ones that are missing.

create extension if not exists vector;

create table if not exists knowledge_chunks (
  id          text        primary key,
  doc_id      text        not null references documents(id) on delete cascade,
  agent_id    text        not null references agents(id) on delete cascade,
  idx         integer     not null,
  heading     text        not null default '',
  content     text        not null,
  -- Where it stands in the document's text.
  start_at    integer     not null default 0,
  end_at      integer     not null default 0,
  -- The model's line about it: what it is about and the words people ask with.
  context     text        not null default '',
  terms       text[]      not null default '{}',
  words       integer     not null default 0,
  vector_key  text        not null,
  created_at  timestamptz not null default now()
);
create index if not exists knowledge_chunks_agent_idx on knowledge_chunks (agent_id);
create index if not exists knowledge_chunks_doc_idx   on knowledge_chunks (doc_id, idx);
create index if not exists knowledge_chunks_key_idx   on knowledge_chunks (vector_key);

-- Compared exactly, one chatbot's pieces at a time: an approximate index
-- (hnsw) over every chatbot's would miss rows once filtered to one of them.
create table if not exists knowledge_vectors (
  key         text        not null,
  model       text        not null,
  embedding   vector(1024) not null,
  created_at  timestamptz not null default now(),
  primary key (key, model)
);

-- Which version of the index a document has (null: none yet), and what is
-- still to be done for it: 'ready', 'working' (searchable by words, the rest
-- is on its way) or 'failed' (tried index_tries times; index_error says why).
alter table documents add column if not exists index_version integer;
alter table documents add column if not exists index_state   text;
alter table documents add column if not exists index_enrich  boolean not null default false;
alter table documents add column if not exists index_tries   integer not null default 0;
alter table documents add column if not exists index_next    timestamptz;
alter table documents add column if not exists index_error   text;

create index if not exists documents_index_due_idx on documents (index_next)
  where parent_id is null and (index_version is null or index_state = 'working');

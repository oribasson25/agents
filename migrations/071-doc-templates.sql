-- The organization's document templates (api/_docTemplates.js): a quote, a
-- contract, an invoice, a report, that an automation's "Create document" step
-- fills with values (api/_docTemplate.js).
--
--   kind        pdf    a page designed in the app (html), printed to PDF
--               word   a .docx the organization uploaded (file_data)
--               excel  an .xlsx the organization uploaded (file_data)
--   fields      the {{values}} it asks for, read from it when it is saved:
--               [{ name, list, fields? }]
--   file_data   the uploaded file in base64 (at most 4 MB), as other files
--               here are kept (the database is reached over HTTP)
--
-- Names are unique in an organization (a step names its template).
--
-- Safe to re-run.

create table if not exists doc_templates (
  id           text        primary key,
  org_id       text        not null references organizations(id) on delete cascade,
  name         text        not null,
  kind         text        not null,
  description  text        not null default '',
  html         text        not null default '',
  file_name    text        not null default '',
  file_data    text        not null default '',
  size         integer     not null default 0,
  fields       jsonb       not null default '[]'::jsonb,
  created_by   text        references users(id) on delete set null,
  updated_by   text        references users(id) on delete set null,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);

create index if not exists doc_templates_org_idx on doc_templates (org_id);
create unique index if not exists doc_templates_org_name_idx on doc_templates (org_id, lower(name));

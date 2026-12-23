/**
 * The organization's document templates (migration 071), and the documents
 * made from them.
 *
 * A template is a page designed in the app (kind "pdf": HTML, printed to PDF)
 * or a Word or Excel file the organization uploaded, with {{marks}} for the
 * values (the way of writing is api/_docTemplate.js). Everyone in the
 * organization sees them; its admin and members who can edit everything add,
 * change and delete them.
 *
 * A document an automation made is kept 30 days in automation_files (with
 * the runs) and reached by a signed link, so a WhatsApp message or an email
 * can carry the link instead of the file.
 */
import crypto from 'node:crypto';
import { sql } from './_db.js';
import { jwtSecret, internalSecret } from './_auth.js';

export const DOC_KINDS = ['pdf', 'word', 'excel'];
export const DOC_LIMITS = {
  templates: 200,
  fileBytes: 4 * 1024 * 1024,
  htmlChars: 400000,
  nameChars: 120,
  /* A finished document: what one function answer and one email carry. */
  outputBytes: 3 * 1024 * 1024,
  /* A document a step hands on inside the run (base64 within a step's 1 MB). */
  inlineBytes: 700 * 1024,
  linkDays: 30,
};
export const DOC_EXT = { pdf: 'pdf', word: 'docx', excel: 'xlsx' };
export const DOC_MIME = {
  pdf: 'application/pdf',
  word: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  excel: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
};

const fail = (message, status = 400, code = '') => Object.assign(new Error(message), { status, code });
const iso = (t) => (t ? new Date(t).toISOString() : null);

function shape(r, { full = false } = {}) {
  if (!r) return null;
  return {
    id: r.id, name: r.name, kind: r.kind, description: r.description || '',
    fields: Array.isArray(r.fields) ? r.fields : [],
    fileName: r.file_name || '', size: Number(r.size) || 0,
    createdAt: iso(r.created_at), updatedAt: iso(r.updated_at),
    ...(full ? { html: r.kind === 'pdf' ? r.html || '' : undefined, file: r.kind === 'pdf' ? undefined : (r.file_data || '') } : {}),
  };
}

export async function listTemplates(orgId) {
  const rows = await sql`
    select id, name, kind, description, fields, file_name, size, created_at, updated_at
    from doc_templates where org_id = ${orgId} order by lower(name)`;
  return rows.map((r) => shape(r));
}

/** One template, by id or by name (any case). */
export async function getTemplate(orgId, ref, { full = false } = {}) {
  const key = String(ref || '').trim();
  if (!key) return null;
  const [r] = await sql`
    select * from doc_templates
    where org_id = ${orgId} and (id = ${key} or lower(name) = lower(${key}))
    order by (id = ${key}) desc limit 1`;
  return shape(r, { full });
}

/** Base64 (a data: address too) → bytes, or a plain error. */
export function fileBytes(file, kind) {
  let data = typeof file === 'string' ? file : file && typeof file.data === 'string' ? file.data : '';
  const m = /^data:[^,]*;base64,(.*)$/s.exec(data.trim());
  if (m) data = m[1];
  const clean = data.replace(/\s+/g, '');
  if (!clean || !/^[A-Za-z0-9+/_-]*={0,2}$/.test(clean)) throw fail(`Send the ${kind === 'word' ? 'Word (.docx)' : 'Excel (.xlsx)'} file in base64.`);
  const bytes = Buffer.from(clean.replace(/-/g, '+').replace(/_/g, '/'), 'base64');
  if (bytes.length > DOC_LIMITS.fileBytes) throw fail(`The file is ${(bytes.length / 1048576).toFixed(1)} MB; a template may be ${DOC_LIMITS.fileBytes / 1048576} MB at most.`);
  if (bytes.length < 4 || bytes[0] !== 0x50 || bytes[1] !== 0x4b) {
    throw fail(kind === 'word' ? 'This is not a Word file (.docx). An old .doc file: open it in Word and save it as .docx.' : 'This is not an Excel file (.xlsx). An old .xls file: open it in Excel and save it as .xlsx.');
  }
  return bytes;
}

/**
 * Adds a template or changes one. input: { id?, name, kind, description,
 * html (pdf), file: { name, data } (word, excel; left out when changing = kept) }.
 * Its marks are read now, so one left open is said at once.
 */
export async function saveTemplate(me, input = {}) {
  const t = input && typeof input === 'object' ? input : {};
  const was = t.id ? await getTemplate(me.orgId, t.id, { full: true }) : null;
  if (t.id && !was) throw fail('No such template.', 404);
  const kind = was ? was.kind : String(t.kind || '');
  if (!DOC_KINDS.includes(kind)) throw fail('Say which kind of template: "pdf" (a page designed here), "word" or "excel" (a file you upload).');
  const name = String(t.name ?? (was ? was.name : '')).replace(/\s+/g, ' ').trim();
  if (!name) throw fail('Give the template a name: a step finds it by its name.');
  if (name.length > DOC_LIMITS.nameChars) throw fail(`A name is ${DOC_LIMITS.nameChars} characters at most.`);
  const description = String(t.description ?? (was ? was.description : '')).slice(0, 2000);
  const { templateFields } = await import('./_docTemplate.js');

  let html = '';
  let fileName = was ? was.fileName : '';
  let fileData = was && was.file ? was.file : '';
  let size = was ? was.size : 0;
  let fields;
  if (kind === 'pdf') {
    html = String(t.html ?? (was ? was.html : ''));
    if (!html.trim()) throw fail('A PDF template is a page: write its HTML (or have it written for you).');
    if (html.length > DOC_LIMITS.htmlChars) throw fail(`The page is ${html.length} characters; ${DOC_LIMITS.htmlChars} at most.`);
    fields = (await templateFields('pdf', { html })).fields;
    size = Buffer.byteLength(html);
  } else {
    if (t.file) {
      const bytes = fileBytes(t.file, kind);
      fields = (await templateFields(kind, { bytes })).fields;
      fileData = bytes.toString('base64');
      size = bytes.length;
      fileName = String((t.file && t.file.name) || `${name}.${DOC_EXT[kind]}`).replace(/[\r\n\u0000"\\/]+/g, ' ').trim().slice(0, 150);
    } else if (was) {
      fields = was.fields;
    } else {
      throw fail(`Upload the ${kind === 'word' ? 'Word (.docx)' : 'Excel (.xlsx)'} file with its {{marks}}.`);
    }
  }

  const [clash] = await sql`select id from doc_templates where org_id = ${me.orgId} and lower(name) = lower(${name}) and id <> ${was ? was.id : ''}`;
  if (clash) throw fail(`There is a template named "${name}" already.`, 409);
  if (!was) {
    const [{ n }] = await sql`select count(*)::int as n from doc_templates where org_id = ${me.orgId}`;
    if (n >= DOC_LIMITS.templates) throw fail(`An organization keeps ${DOC_LIMITS.templates} templates at most.`);
    const id = `dt_${crypto.randomBytes(12).toString('base64url')}`;
    await sql`
      insert into doc_templates (id, org_id, name, kind, description, html, file_name, file_data, size, fields, created_by, updated_by)
      values (${id}, ${me.orgId}, ${name}, ${kind}, ${description}, ${html}, ${fileName}, ${fileData}, ${size}, ${JSON.stringify(fields)}::jsonb, ${me.userId || null}, ${me.userId || null})`;
    return getTemplate(me.orgId, id);
  }
  await sql`
    update doc_templates set name = ${name}, description = ${description}, html = ${html}, file_name = ${fileName}, file_data = ${fileData},
      size = ${size}, fields = ${JSON.stringify(fields)}::jsonb, updated_by = ${me.userId || null}, updated_at = now()
    where id = ${was.id} and org_id = ${me.orgId}`;
  return getTemplate(me.orgId, was.id);
}

export async function deleteTemplate(orgId, ref) {
  const t = await getTemplate(orgId, ref);
  if (!t) throw fail('No such template.', 404);
  await sql`delete from doc_templates where id = ${t.id} and org_id = ${orgId}`;
  return t;
}

/* ─────────────────── made documents ─────────────────── */

/** A file name for a document: what the step said, or the template's name, with its extension. */
export function documentName(wanted, template, kind) {
  const base = String(wanted || '').trim() || String(template || 'document');
  const clean = base.replace(/[\r\n\u0000"\\/:*?<>|]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 120) || 'document';
  const ext = DOC_EXT[kind] || 'pdf';
  return clean.toLowerCase().endsWith(`.${ext}`) ? clean : `${clean}.${ext}`;
}

/** Keeps a made document for its link (30 days, with the runs). Answers its id. */
export async function keepDocument(orgId, { name, mime, bytes }) {
  const id = crypto.randomUUID();
  await sql`
    insert into automation_files (id, org_id, name, mime, size, data)
    values (${id}, ${orgId}, ${name}, ${mime}, ${bytes.length}, ${bytes.toString('base64')})`;
  return id;
}

function linkSig(id, exp) {
  return crypto.createHmac('sha256', `8legs-document:${jwtSecret()}`).update(`${id}\n${exp}`).digest('base64url');
}

/** A link anyone holding it may download the document by, for 30 days. */
export function documentLink(baseUrl, id, now = Date.now()) {
  const exp = Math.floor(now / 1000) + DOC_LIMITS.linkDays * 86400;
  return `${String(baseUrl || '').replace(/\/+$/, '')}/api/doc-templates?${new URLSearchParams({ file: id, exp: String(exp), sig: linkSig(id, exp) })}`;
}

export function documentLinkValid(id, exp, sig, now = Date.now()) {
  if (!id || !/^\d{1,12}$/.test(String(exp || '')) || typeof sig !== 'string' || Number(exp) * 1000 < now) return false;
  const want = Buffer.from(linkSig(String(id), Number(exp)));
  const got = Buffer.from(sig);
  return want.length === got.length && crypto.timingSafeEqual(want, got);
}

export async function keptDocument(id) {
  const [r] = await sql`select name, mime, data from automation_files where id = ${String(id)}`;
  return r || null;
}

/**
 * Has the document function make one: { name, mime, size, data (base64), id? }.
 * body: { orgId, template | html, data, fileName, keep }.
 */
export async function makeDocument(baseUrl, body, { fetchImpl = fetch, signal } = {}) {
  const res = await fetchImpl(`${String(baseUrl).replace(/\/+$/, '')}/api/automation-document`, {
    method: 'POST', signal,
    headers: { 'Content-Type': 'application/json', 'X-Internal-Secret': internalSecret() },
    body: JSON.stringify(body),
  });
  let got = null;
  try { got = await res.json(); } catch { /* below */ }
  if (!got) throw fail(`the document could not be made (${res.status})`, 502);
  if (got.error) throw fail(got.error, 400);
  return got;
}

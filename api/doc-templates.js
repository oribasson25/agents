import { requireSession } from './_auth.js';
import { member, canCreate } from './_access.js';
import { ownBase } from './_connections.js';
import {
  listTemplates, getTemplate, saveTemplate, deleteTemplate, makeDocument, keptDocument, documentLink, documentLinkValid, DOC_KINDS, DOC_LIMITS,
} from './_docTemplates.js';

/**
 * The organization's document templates (api/_docTemplates.js), on the
 * Document templates screen and through the MCP server.
 *
 *   GET                              → { templates, kinds, limits }
 *   GET ?id=<id or name>             → { template }      with its page (pdf) or file (base64)
 *   POST { op: 'save', template }    → { template }      adds one (no id) or changes it
 *   POST { op: 'try', id | html, data, keep } → { name, mime, size, data }  a document from it, kept nowhere
 *                                    (keep: true → kept 30 days, and { link } instead of the file)
 *   POST { op: 'write', words, html? } → { html, fields } a PDF page written (or changed) by the model
 *   DELETE ?id=<id or name>          → { ok, deleted }
 *
 *   GET ?file=&exp=&sig=             a document an automation made, by its signed link (no sign-in)
 *
 * Everyone in the organization sees them; its admin and members who can edit
 * everything add, change and delete them.
 */
export default async function handler(req, res) {
  const query = req.query || {};
  if (req.method === 'GET' && query.file) return download(req, res, query);

  const user = await requireSession(req, res);
  if (!user) return;
  const me = await member(user);
  if (!me || !me.orgId) return res.status(401).json({ error: 'unauthorized' });
  const body = req.body && typeof req.body === 'object' ? req.body : {};
  const mayEdit = canCreate(me);
  const readOnly = () => res.status(403).json({ error: 'Only the organization\'s admin, or a member who can edit everything, can change document templates.', code: 'READ_ONLY' });
  try {
    if (req.method === 'GET') {
      if (query.id) {
        const template = await getTemplate(me.orgId, String(query.id), { full: true });
        if (!template) return res.status(404).json({ error: 'No such template.' });
        return res.json({ template });
      }
      return res.json({ templates: await listTemplates(me.orgId), kinds: DOC_KINDS, limits: { templates: DOC_LIMITS.templates, fileBytes: DOC_LIMITS.fileBytes }, canEdit: mayEdit });
    }
    if (req.method === 'DELETE') {
      if (!mayEdit) return readOnly();
      const gone = await deleteTemplate(me.orgId, String(query.id || ''));
      return res.json({ ok: true, deleted: gone.id, name: gone.name });
    }
    if (req.method !== 'POST') return res.status(405).end();
    if (body.op === 'save') {
      if (!mayEdit) return readOnly();
      return res.json({ template: await saveTemplate(me, body.template) });
    }
    if (body.op === 'try') {
      const data = body.data && typeof body.data === 'object' && !Array.isArray(body.data) ? body.data : null;
      let template = null;
      if (body.id) {
        template = await getTemplate(me.orgId, String(body.id));
        if (!template) return res.status(404).json({ error: 'No such template.' });
      } else if (typeof body.html !== 'string' || !body.html.trim()) {
        return res.status(400).json({ error: 'Say which template to try (id), or send the page (html).' });
      }
      const { sampleFor, fieldsOfText } = await import('./_docTemplate.js');
      const fields = template ? template.fields : fieldsOfText(body.html);
      const keep = body.keep === true;
      const doc = await makeDocument(ownBase(req), {
        orgId: me.orgId, ...(template ? { template: template.id } : { html: String(body.html).slice(0, DOC_LIMITS.htmlChars) }),
        data: data || sampleFor(fields), fileName: body.fileName || (template ? template.name : 'try'), keep,
      });
      /* Kept (the MCP server asks so), it is a link; otherwise the file itself, for the browser to save. */
      if (keep && doc.id) return res.json({ name: doc.name, mime: doc.mime, size: doc.size, link: documentLink(ownBase(req), doc.id) });
      return res.json({ name: doc.name, mime: doc.mime, size: doc.size, data: doc.data, sample: data ? undefined : sampleFor(fields) });
    }
    if (body.op === 'write') {
      if (!mayEdit) return readOnly();
      return res.json(await writePage(me, body));
    }
    return res.status(400).json({ error: 'op is "save", "try" or "write".' });
  } catch (err) {
    if (err.status) return res.status(err.status).json({ error: err.message, code: err.code });
    console.error('[doc templates] error:', err.message);
    return res.status(500).json({ error: 'Something went wrong. Please try again.' });
  }
}

async function download(req, res, q) {
  if (!documentLinkValid(q.file, q.exp, q.sig)) return res.status(404).send('This link has run out, or it is not right.');
  const row = await keptDocument(q.file).catch(() => null);
  if (!row) return res.status(404).send('This document is no longer kept (documents are kept 30 days).');
  const bytes = Buffer.from(row.data || '', 'base64');
  const name = String(row.name || 'document');
  const ascii = name.replace(/[^\x20-\x7e]+/g, '_').replace(/["\\]/g, '_');
  const pdf = row.mime === 'application/pdf';
  res.setHeader('Content-Type', row.mime || 'application/octet-stream');
  res.setHeader('Content-Disposition', `${pdf ? 'inline' : 'attachment'}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name)}`);
  res.setHeader('Content-Length', String(bytes.length));
  res.setHeader('Cache-Control', 'private, max-age=3600');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
  return res.status(200).send(bytes);
}

const WRITE_RULES = `You write HTML templates for documents (a quote, an invoice, a contract, a report) that an automation fills with values and prints to PDF on A4 with headless Chromium, which runs no scripts.

Answer with one complete HTML document and nothing else: no explanation, no code fence.

Rules:
- Mark every value that changes from document to document as {{name}}: short English snake_case names (client_name, quote_number, date). A value inside another is {{client.name}}.
- Rows that repeat (items, lines, people) go in a table, the marks around the row inside <tbody>: {{#items}}<tr><td>{{name}}</td><td>{{qty}}</td><td>{{price}}</td></tr>{{/items}}; inside, the item's own values are {{name}}, {{qty}}, {{price}}. {{^items}}<tr><td colspan="3">…</td></tr>{{/items}} is shown only when the list is empty.
- Only values come from outside: totals, sums and dates are values too ({{total}}), never computed in the page.
- All styling in one <style> in <head>; no <script>, no external CSS. A web font only from fonts.googleapis.com, if at all (Heebo is installed and reads Hebrew).
- For Hebrew (or Arabic) the document is <html dir="rtl" lang="he">, right-aligned; numbers and codes still read left to right.
- Set the page with @page { size: A4; margin: 16mm; }. Tables: border-collapse, a header row in <thead>, rows that do not break across pages (break-inside: avoid).
- Clean, professional, print-friendly: restrained colours, clear hierarchy, generous white space, no background images, nothing that overflows the page width.
- Where a logo belongs, leave {{{logo}}} (filled with an <img> or nothing).`;

/** A PDF template's page, written by the organization's model from words (or the page so far, changed). */
async function writePage(me, body) {
  const words = String(body.words || '').trim();
  if (words.length < 3) throw Object.assign(new Error('Say in a few words what the document is and what it shows.'), { status: 400 });
  const { getUserSettings, resolveApiConfig, configUsable, NOT_SET_UP_MESSAGE } = await import('./_settings.js');
  const { llmFetch, replyText } = await import('./_llm.js');
  const cfg = resolveApiConfig(await getUserSettings(me.userId));
  if (!configUsable(cfg)) throw Object.assign(new Error(NOT_SET_UP_MESSAGE), { status: 402, code: 'NOT_SET_UP' });
  const now = String(body.html || '').trim().slice(0, 60000);
  const hebrew = /[\u0590-\u05FF]/.test(words + now);
  const ask = now
    ? `Here is the template so far:\n\n${now}\n\nChange it as asked, keeping its {{marks}} unless asked otherwise, and answer with the whole new HTML:\n${words}`
    : `Write the template for this document${hebrew ? ' (in Hebrew, right to left)' : ''}:\n${words}`;
  const { ok, status, data } = await llmFetch({
    cfg, meta: { orgId: me.orgId, ownerId: me.userId, source: 'automation', itemType: 'doc_template', itemId: body.id || null },
    body: { max_tokens: 9000, temperature: 0.4, messages: [{ role: 'system', content: WRITE_RULES }, { role: 'user', content: ask }] },
  });
  if (!ok) throw Object.assign(new Error((data && data.error && data.error.message) || `the model answered ${status}`), { status: 502 });
  let html = replyText(data).replace(/^```(?:html)?\s*/i, '').replace(/```\s*$/, '').trim();
  const start = html.search(/<!doctype|<html/i);
  if (start > 0) html = html.slice(start);
  if (!/<html|<body|<table|<div/i.test(html)) throw Object.assign(new Error('The model did not answer with a page. Try saying it differently.'), { status: 502 });
  const { fieldsOfText } = await import('./_docTemplate.js');
  let fields = [];
  try { fields = fieldsOfText(html); }
  catch (err) { throw Object.assign(new Error(`The page the model wrote has a mark that does not close (${err.message}). Try again.`), { status: 502 }); }
  return { html, fields };
}

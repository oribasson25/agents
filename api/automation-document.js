import { isInternalCall } from './_auth.js';
import { getTemplate, keepDocument, documentName, DOC_LIMITS, DOC_MIME } from './_docTemplates.js';
import { fillHtml, fillDocx, fillXlsx } from './_docTemplate.js';
import { htmlToPdf } from './_docPdf.js';

/*
 * Makes a document from one of an organization's templates (api/_docTemplates.js):
 * a Word or Excel file filled in, or a page filled in and printed to PDF.
 * Internal only (X-Internal-Secret): the "Create document" step and the
 * templates screen's "Try it" call it. Kept apart so Chromium is bundled with
 * this function alone.
 *
 *   POST { orgId, template, data, fileName, keep }   a saved template, by id or name
 *   POST { orgId, html, data, fileName }             a PDF page not saved yet (to try it)
 *
 * Answers { name, mime, size, data (base64), id (when kept) }, or { error } (200).
 */
export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).end();
  if (!isInternalCall(req)) return res.status(401).json({ error: 'unauthorized' });
  const b = req.body || {};
  try {
    if (!b.orgId) throw new Error('which organization is missing');
    const data = b.data && typeof b.data === 'object' && !Array.isArray(b.data) ? b.data : {};
    let kind;
    let source;
    let label;
    if (typeof b.html === 'string' && !b.template) {
      kind = 'pdf'; source = b.html; label = 'document';
    } else {
      const t = await getTemplate(b.orgId, b.template, { full: true });
      if (!t) throw new Error(`there is no document template named "${String(b.template || '')}" (see the Document templates screen)`);
      kind = t.kind; source = kind === 'pdf' ? t.html : Buffer.from(t.file || '', 'base64'); label = t.name;
    }
    let bytes;
    if (kind === 'pdf') bytes = Buffer.from(await htmlToPdf(fillHtml(source, data)));
    else if (kind === 'word') bytes = await fillDocx(source, data);
    else bytes = await fillXlsx(source, data);
    if (bytes.length > DOC_LIMITS.outputBytes) {
      throw new Error(`the document came to ${(bytes.length / 1048576).toFixed(1)} MB, more than the ${DOC_LIMITS.outputBytes / 1048576} MB a document may be (smaller pictures help)`);
    }
    const name = documentName(b.fileName, label, kind);
    const mime = DOC_MIME[kind];
    const id = b.keep ? await keepDocument(b.orgId, { name, mime, bytes }) : null;
    return res.json({ name, mime, size: bytes.length, data: bytes.toString('base64'), ...(id ? { id } : {}), kind });
  } catch (err) {
    return res.json({ error: String((err && err.message) || err).slice(0, 1000) });
  }
}

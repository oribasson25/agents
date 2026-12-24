/**
 * Reading a document: what a PDF, a scan, a photo or a Word file says, as text.
 *
 * The automation step "Read document" is the caller. A document reaches it as
 * one of these, and `loadDocument` turns each into bytes:
 *
 *   a WhatsApp file      { file: 'whatsapp', id, name, mime, size }
 *                        {{trigger.file}} of a WhatsApp trigger, or the file of
 *                        a "Wait for WhatsApp reply"; kept in automation_files
 *   an email attachment  { file: 'email', connection, message, attachment, name, mime, size }
 *                        one of {{trigger.attachments}}, or of a message that
 *                        Find emails found; fetched from the mailbox when read
 *   a list of those      every one is read, e.g. {{trigger.attachments}}
 *   a link               "https://…/invoice.pdf", from the public internet only
 *   the file itself      a data: URL, base64 text, or { data, name, mime }
 *
 * `readDocument` then gets the text out:
 *
 *   Word (.docx)         its text, by api/extract_file.py
 *   Excel (.xlsx), CSV   its rows (api/_sheets.js): `rows`, objects by column
 *                        name, and `columns`, besides the text
 *   PDF                  its own text when it has some (extract_file.py: free,
 *                        and exactly what is written). A scan, or a step set to
 *                        read everything with AI, goes to the model.
 *   a photo or a scan    (JPEG, PNG, WebP, GIF) the model reads it
 *
 * The model is the organization's (or the step's own), paid for like any other
 * AI step, and asked to write out what is there: not to sum up, translate or
 * tidy it.
 *
 * Nothing here reaches the database or the network itself. The step hands in
 * `io` for that (loading a WhatsApp file, a mail attachment, a link; the text
 * layer; the model), so a probe can stand in for all of it.
 */

import { sheetKind, readSheet, sheetText, XLSX, CSV, XLS } from './_sheets.js';

const MB = 1024 * 1024;

export const OCR_LIMITS = {
  bytes: 10 * MB,          /* one document */
  imageBytes: 5 * MB,      /* one picture: what the models take */
  textLayerBytes: 3 * MB,  /* what extract_file.py can be sent (a function's request is at most 4.5 MB, base64 included) */
  documents: 5,            /* in one list */
  textChars: 250_000,      /* what the step hands on (a list hands it on twice, and a step hands on at most 1 MB) */
  sheetChars: 60_000,      /* a spreadsheet's text: its rows are handed on as rows too */
  answerTokens: 8_000,     /* what the model may write: about 10 dense pages, inside a call's 2 minutes */
};

export const PDF = 'application/pdf';
export const DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const IMAGES = new Set(['image/jpeg', 'image/png', 'image/gif', 'image/webp']);

const fail = (message) => new Error(message);
const mb = (n) => `${Math.round((n / MB) * 10) / 10} MB`;

/**
 * What kind of file the bytes are: their first bytes decide, and the name or
 * the type it was sent with only when those cannot (a zip is a Word file only
 * when it holds one). null when it is none of the kinds this reads.
 */
export function sniff(bytes, name = '', declared = '') {
  const b = bytes || Buffer.alloc(0);
  const head = (n) => b.subarray(0, n);
  if (head(5).toString('latin1') === '%PDF-') return PDF;
  /* Some PDFs have junk before the header; readers allow it within the first kilobyte. */
  if (b.subarray(0, 1024).toString('latin1').includes('%PDF-')) return PDF;
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  if (head(8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (head(4).toString('latin1') === 'GIF8') return 'image/gif';
  if (head(4).toString('latin1') === 'RIFF' && b.subarray(8, 12).toString('latin1') === 'WEBP') return 'image/webp';
  if (b[0] === 0x50 && b[1] === 0x4b && b[2] === 0x03 && b[3] === 0x04) {
    /* A zip's file names are plain text in it; a Word file always has this one. */
    if (/\.docx$/i.test(name) || declared === DOCX || b.includes('word/document.xml')) return DOCX;
  }
  /* A spreadsheet: an .xlsx by its bytes, a CSV by its name or type (text has no first bytes of its own). */
  return sheetKind(b, name, declared);
}

const KIND_WORDS = {
  [PDF]: 'PDF', [DOCX]: 'Word', [XLSX]: 'Excel', [CSV]: 'CSV', [XLS]: 'Excel (.xls)', 'image/jpeg': 'JPEG', 'image/png': 'PNG', 'image/gif': 'GIF', 'image/webp': 'WebP',
};

/* ─────────────────── what the step was handed ─────────────────── */

const DATA_URL = /^data:([^;,]*)(;[^,]*)?,(.*)$/s;
const BASE64 = /^[A-Za-z0-9+/_-]+={0,2}$/;

/** A file name out of a link's path, or ''. */
function nameFromUrl(url) {
  try {
    const last = new URL(url).pathname.split('/').filter(Boolean).pop() || '';
    return decodeURIComponent(last).slice(0, 200);
  } catch { return ''; }
}

/** The file name a Content-Disposition header gives, or ''. */
export function nameFromDisposition(value) {
  const v = String(value || '');
  const star = /filename\*\s*=\s*(?:UTF-8|utf-8)?''([^;]+)/.exec(v);
  if (star) { try { return decodeURIComponent(star[1].trim().replace(/^"|"$/g, '')).slice(0, 200); } catch { /* fall through */ } }
  const plain = /filename\s*=\s*("([^"]*)"|[^;]+)/i.exec(v);
  return plain ? String(plain[2] ?? plain[1]).trim().slice(0, 200) : '';
}

function fromBase64(text, name, mime) {
  const clean = String(text).replace(/\s+/g, '');
  if (!clean || !BASE64.test(clean)) throw fail('was handed text that is not a file, a link to one, or a file\'s contents in base64');
  if (clean.length * 0.75 > OCR_LIMITS.bytes + 3) throw fail(`the document is larger than ${mb(OCR_LIMITS.bytes)}, more than this step reads`);
  return { bytes: Buffer.from(clean.replace(/-/g, '+').replace(/_/g, '/'), 'base64'), name, mime, from: 'contents' };
}

/** Could a file of this name and type be one this reads? (Unsure counts as yes: the bytes decide.) */
export function mightRead(name, mime) {
  const m = String(mime || '').split(';')[0].trim().toLowerCase();
  if (m === PDF || m === DOCX || IMAGES.has(m) || m === XLSX || m === XLS || m === 'text/csv' || m === 'text/tab-separated-values') return true;
  if (/\.(pdf|docx|jpe?g|png|gif|webp|xlsx|xlsm|xls|csv|tsv)$/i.test(String(name || ''))) return true;
  return !m || m === 'application/octet-stream' || m === 'binary/octet-stream';
}

/** Is this one of the references this module hands out (or a file given whole)? */
const isReference = (v) => !!v && typeof v === 'object' && !Array.isArray(v)
  && (v.file === 'whatsapp' || v.file === 'email' || typeof v.data === 'string' || typeof v.url === 'string');

/**
 * The documents a step's "Document" value stands for: a list of
 * `{ bytes, name, mime, from }`. `name` is the step's own file name, for
 * contents that come without one.
 *
 *   io.whatsappFile(id)                   → { bytes, name, mime } | null
 *   io.mailAttachment(connection, ref)    → { bytes, name, mime }
 *   io.download(url)                      → { bytes, name, mime }
 */
export async function loadDocuments(value, { name = '', io }) {
  let v = value;
  /* A reference written inside longer text arrives as its JSON. */
  if (typeof v === 'string' && /^\s*[[{]/.test(v)) {
    try { v = JSON.parse(v); } catch { /* it is just text */ }
  }
  if (v === null || v === undefined || v === '' || (Array.isArray(v) && !v.length)) {
    throw fail('has no document to read: point it at a file, such as {{trigger.file}} or {{trigger.attachments}}');
  }
  if (Array.isArray(v)) {
    /* In a list (an email's attachments) a file this cannot read is passed
       over, not a reason to fail: a spreadsheet next to the invoice. */
    const out = [];
    const list = [];
    for (const x of v) {
      if (x === null || x === undefined || x === '') continue;
      if (x && typeof x === 'object' && x.file === 'email' && !mightRead(x.name, x.mime)) out.push({ skipped: true, name: String(x.name || ''), mime: String(x.mime || '') });
      else list.push(x);
    }
    if (list.length > OCR_LIMITS.documents) throw fail(`was handed ${list.length} documents; it reads at most ${OCR_LIMITS.documents} at a time (use a Loop for more)`);
    /* One attachment that cannot be fetched does not cost the others. */
    for (const one of list) {
      try {
        for (const d of await loadDocuments(one, { name: '', io })) out.push({ ...d, inList: true });
      } catch (err) {
        out.push({ failed: true, name: String((one && typeof one === 'object' && one.name) || 'untitled'), error: err.message });
      }
    }
    return out;
  }
  if (typeof v === 'object') {
    if (!isReference(v)) {
      /* A whole email (a Find emails message): its attachments. */
      if (Array.isArray(v.attachments)) return loadDocuments(v.attachments, { name, io });
      throw fail('was handed something that is not a file: point it at a file, such as {{trigger.file}}, a link, or a file\'s contents');
    }
    if (v.file === 'whatsapp') {
      if (!v.id) {
        throw fail(v.size > 0
          ? `the file sent on WhatsApp ("${v.name || 'untitled'}", ${mb(v.size)}) was too large to keep, so it cannot be read`
          : 'the WhatsApp message had no file that could be kept');
      }
      const got = await io.whatsappFile(String(v.id));
      if (!got) throw fail('the file sent on WhatsApp is no longer kept (files are kept for 30 days)');
      return [{ ...got, name: got.name || v.name || '', from: 'whatsapp' }];
    }
    if (v.file === 'email') {
      if (Number(v.size) > OCR_LIMITS.bytes) throw fail(`"${v.name || 'the attachment'}" is ${mb(Number(v.size))}, more than the ${mb(OCR_LIMITS.bytes)} this step reads`);
      const got = await io.mailAttachment(String(v.connection || ''), { message: String(v.message || ''), attachment: String(v.attachment || ''), name: v.name, mime: v.mime });
      return [{ ...got, name: got.name || v.name || '', mime: got.mime || v.mime || '', from: 'email' }];
    }
    if (typeof v.url === 'string' && !v.data) return loadDocuments(v.url, { name: v.name || name, io });
    const inner = DATA_URL.exec(v.data);
    if (inner) return loadDocuments(v.data, { name: v.name || name, io });
    return [fromBase64(v.data, String(v.name || name || ''), String(v.mime || ''))];
  }

  const text = String(v).trim();
  const data = DATA_URL.exec(text);
  if (data) {
    if (!/;base64/i.test(data[2] || '')) throw fail('was handed a data: address that is not base64');
    return [{ ...fromBase64(data[3], name, data[1] || ''), from: 'contents' }];
  }
  if (/^https?:\/\//i.test(text)) {
    const got = await io.download(text);
    return [{ ...got, name: got.name || name || nameFromUrl(text), from: 'link' }];
  }
  /* Plain words are made of base64's letters too: bare text counts as a
     file's contents only when it decodes to a file. */
  const doc = fromBase64(text, name, '');
  if (!sniff(doc.bytes, doc.name)) throw fail('was handed text that is not a file, a link to one, or a file\'s contents in base64');
  return [doc];
}

/* ─────────────────── getting the text out ─────────────────── */

/* A PDF whose own text is less than this, per page, is taken to be a scan: a
   scanning app's "Scanned with CamScanner" on every page is not the page. */
const TEXT_PER_PAGE = 40;

/** Does a PDF's own text say what is on its pages, or is it a scan with a word here and there? */
export function textLayerReads(text, pages) {
  const chars = String(text || '').replace(/\s+/g, '').length;
  return chars >= TEXT_PER_PAGE * Math.max(1, Number(pages) || 1);
}

export const READ_PROMPT = [
  'You transcribe documents. Write out all of the text in this document exactly as it appears:',
  '- in its own language and script; do not translate it;',
  '- word for word; do not sum up, correct, explain or leave anything out;',
  '- in reading order, keeping line breaks and the order of columns;',
  '- tables as Markdown tables, one row per line;',
  '- numbers, dates, amounts and IDs exactly as printed;',
  '- handwriting too; a word that cannot be read is written [unreadable];',
  '- when there are several pages, a line "--- page N ---" before each.',
  'Answer with the text alone: no preamble, no notes, no code fence. If there is no text at all, answer with nothing.',
].join('\n');

/**
 * The text of one document, and how it was got:
 *   { text, method: 'text' | 'ai', pages, name, mime, size, cut }
 * `cut` is true when the model stopped before the end (a long scan).
 *
 * `mode`: 'auto' reads a PDF's own text when it has some, and has the model
 * read scans and pictures; 'ai' has the model read every PDF and picture.
 *
 *   io.textLayer({ bytes, name })          → { text, pages } (extract_file.py)
 *   io.model({ parts })                    → { text, cut } — what the model wrote
 */
export async function readDocument(doc, { mode = 'auto', io }) {
  const size = doc.bytes.length;
  if (!size) throw fail(`"${doc.name || 'the document'}" is empty`);
  if (size > OCR_LIMITS.bytes) throw fail(`"${doc.name || 'the document'}" is ${mb(size)}, more than the ${mb(OCR_LIMITS.bytes)} this step reads`);
  const mime = sniff(doc.bytes, doc.name, doc.mime);
  const name = doc.name || '';
  if (!mime) {
    const said = doc.mime || (/\.([a-z0-9]{1,6})$/i.exec(name) || [])[1] || 'unknown';
    throw fail(`"${name || 'the document'}" is not a file this step reads (${said}). It reads PDF, Word (.docx), Excel (.xlsx), CSV and pictures (JPEG, PNG, WebP, GIF).`);
  }
  const base = { name, mime, size };

  if (mime === XLSX || mime === CSV || mime === XLS) {
    /* Its rows as they are: no model, nothing to pay. */
    const sheet = readSheet(doc.bytes, { name, mime: doc.mime || mime });
    return { ...base, text: clipText(sheetText(sheet.columns, sheet.rows, OCR_LIMITS.sheetChars)), method: 'sheet', pages: null,
             sheet: sheet.sheet, columns: sheet.columns, rows: sheet.rows, total: sheet.total, ...(sheet.cut ? { cut: true } : {}) };
  }

  if (mime === DOCX) {
    if (size > OCR_LIMITS.textLayerBytes) throw fail(`"${name || 'the Word file'}" is ${mb(size)}; a Word file is read up to ${mb(OCR_LIMITS.textLayerBytes)}. Save it as a PDF to read a larger one.`);
    const got = await io.textLayer({ bytes: doc.bytes, name: /\.docx$/i.test(name) ? name : 'document.docx' });
    return { ...base, text: clipText(got.text), method: 'text', pages: null };
  }

  let pages = null;
  if (mime === PDF && mode !== 'ai' && size <= OCR_LIMITS.textLayerBytes) {
    /* The PDF's own text, when it has some: free, and exactly what is written.
       When it cannot be got, the model reads the pages instead. */
    const got = await io.textLayer({ bytes: doc.bytes, name: /\.pdf$/i.test(name) ? name : 'document.pdf' }).catch(() => null);
    if (got) {
      pages = Number(got.pages) || null;
      if (textLayerReads(got.text, got.pages)) return { ...base, text: clipText(got.text), method: 'text', pages };
    }
  }

  if (IMAGES.has(mime) && size > OCR_LIMITS.imageBytes) {
    throw fail(`"${name || 'the picture'}" is ${mb(size)}; a picture is read up to ${mb(OCR_LIMITS.imageBytes)}`);
  }
  const b64 = doc.bytes.toString('base64');
  const file = mime === PDF
    ? { type: 'file', file: { filename: name || 'document.pdf', file_data: `data:${PDF};base64,${b64}` } }
    : { type: 'image_url', image_url: { url: `data:${mime};base64,${b64}` } };
  /* The document first, then what to do with it: models read it better that way round. */
  const said = await io.model({ parts: [file, { type: 'text', text: READ_PROMPT }] });
  const out = { ...base, text: clipText(stripFence(said && said.text)), method: 'ai', pages };
  if (said && said.cut) out.cut = true;
  return out;
}

function clipText(text) {
  const t = String(text || '').replace(/\r\n?/g, '\n').trim();
  return t.length > OCR_LIMITS.textChars ? t.slice(0, OCR_LIMITS.textChars) : t;
}

/* Models asked not to still wrap an answer in a fence now and then. */
const stripFence = (text) => String(text || '').trim().replace(/^```[a-z]*\n([\s\S]*)\n```$/i, '$1');

/**
 * Everything a step's "Document" value stands for, read: what the step hands on.
 *
 * One document gives its text and what it was, or fails the step. A list gives
 * every one it read and their texts together; the files it passed over
 * (`skipped`) and the ones that could not be fetched or read (`failed`, with
 * why) are named, and fail the step only when nothing at all was read.
 */
export async function readDocuments(value, { name = '', mode = 'auto', io }) {
  const loaded = await loadDocuments(value, { name, io });
  const read = [];
  const skipped = [];
  const failed = [];
  for (const d of loaded) {
    if (d.failed) { failed.push({ name: d.name, error: d.error }); continue; }
    if (d.skipped || (d.inList && !sniff(d.bytes, d.name, d.mime))) { skipped.push(d.name || 'untitled'); continue; }
    if (!d.inList) { read.push(await readDocument(d, { mode, io })); continue; }
    try { read.push(await readDocument(d, { mode, io })); }
    catch (err) { failed.push({ name: d.name || 'untitled', error: err.message }); }
  }
  if (!read.length) {
    const why = [
      ...failed.map(f => `"${f.name}": ${f.error}`),
      ...(skipped.length ? [`${skipped.map(n => `"${n}"`).join(', ')} ${skipped.length === 1 ? 'is not' : 'are none of them'} a PDF, a Word file, a spreadsheet or a picture`] : []),
    ];
    throw fail(`found nothing it could read: ${why.join('; ')}`);
  }
  const describe = (r) => ({ name: r.name, type: KIND_WORDS[r.mime] || r.mime, pages: r.pages, method: r.method, size: r.size,
                             ...(r.cut ? { cut: true } : {}), text: r.text,
                             ...(r.rows ? { sheet: r.sheet, columns: r.columns, rows: r.rows, total: r.total } : {}) });
  if (read.length === 1 && !Array.isArray(value) && !skipped.length) return describe(read[0]);
  const text = read.length === 1 ? read[0].text : read.map(r => `=== ${r.name || 'document'} ===\n${r.text}`).join('\n\n');
  const out = { text: clipText(text), count: read.length, documents: read.map(describe), skipped, failed };
  /* The spreadsheets' rows together, so a list of people is {{step.rows}} however many files it came in. */
  const sheets = read.filter(r => r.rows);
  if (sheets.length) {
    out.columns = [...new Set(sheets.flatMap(r => r.columns))];
    out.rows = sheets.flatMap(r => r.rows);
    /* Handed on once: each document's own copy is dropped. */
    for (const d of out.documents) if (d.rows) { d.rowCount = d.rows.length; delete d.rows; }
  }
  return out;
}

/**
 * Why a model's provider refused a call, in its own words. OpenRouter says
 * only "Provider returned error" and puts the provider's answer in
 * metadata.raw ("messages.0.content.0.pdf.source.base64.data: The PDF
 * specified was not valid."): that is what a person can act on.
 */
export function providerReason(data, status) {
  const e = (data && data.error) || {};
  let why = String(e.message || e.code || '');
  const raw = e.metadata && e.metadata.raw;
  if (raw && (!why || /provider returned error/i.test(why))) {
    let inner = '';
    try { const j = JSON.parse(raw); inner = (j && j.error && j.error.message) || (j && j.message) || ''; } catch { inner = String(raw); }
    if (inner) why = String(inner).replace(/^[\w.[\]]+:\s*/, '');
  }
  return (why || `it answered ${status}`).slice(0, 300);
}

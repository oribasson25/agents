/**
 * Read document (OCR): what a document can be handed in as, how each kind is
 * read, where email attachments and WhatsApp files come from, and the step
 * wired end to end.
 *
 *   node --import ./probes/stub-db.mjs probes/ocr-probe.mjs
 *
 * No database, no network and no model: each is stood in for.
 */
import assert from 'node:assert/strict';
import {
  sniff, loadDocuments, readDocument, readDocuments, textLayerReads, mightRead, nameFromDisposition,
  PDF, DOCX, OCR_LIMITS, READ_PROMPT, providerReason,
} from '../api/_ocr.js';
import { XLSX, CSV, writeXlsx } from '../api/_sheets.js';
import { checkAutomation, portsOf } from '../api/_automationSpec.js';
import { fillConfig } from '../api/_automationSteps.js';

let passed = 0;
const check = async (name, fn) => {
  try { await fn(); passed++; }
  catch (err) { console.error(`✗ ${name}\n  ${err.stack || err.message}`); process.exitCode = 1; }
};
const rejects = async (promise, words) => {
  try { await promise; } catch (err) { assert.match(err.message, words); return; }
  assert.fail(`should have failed with ${words}`);
};

/* Files as their first bytes give them away. */
const pdf = (body = 'x') => Buffer.concat([Buffer.from('%PDF-1.7\n'), Buffer.from(body)]);
const jpeg = (n = 100) => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(n)]);
const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
const docx = Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.from('....word/document.xml....')]);
const xlsx = Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.from('....xl/workbook.xml....')]);

const INVOICE = 'Invoice 1001\nDate 2026-12-01\nCustomer Dana Levi\nTotal 250.00 ILS';

/** A stand-in for everything the step reaches, recording what was asked of it. */
function world(more = {}) {
  const calls = [];
  const io = {
    whatsappFile: async (id) => { calls.push(['whatsapp', id]); return more.files ? more.files[id] || null : null; },
    mailAttachment: async (connection, ref) => { calls.push(['mail', connection, ref.message, ref.attachment]); return more.mail ? more.mail(ref) : { bytes: pdf(), name: ref.name, mime: ref.mime }; },
    download: async (url) => { calls.push(['download', url]); return more.download ? more.download(url) : { bytes: pdf(), name: '', mime: 'application/pdf' }; },
    textLayer: async ({ bytes, name }) => { calls.push(['text', name, bytes.length]); return more.textLayer ? more.textLayer(name) : { text: INVOICE, pages: 1 }; },
    model: async ({ parts }) => { calls.push(['model', parts]); return more.model ? more.model(parts) : { text: 'חשבונית 1001\nסה״כ 250', cut: false }; },
  };
  return { io, calls, kinds: () => calls.map(c => c[0]) };
}

/* ─────────────────── what a file is ─────────────────── */

await check('a file is known by its first bytes, not by what it claims', () => {
  assert.equal(sniff(pdf()), PDF);
  assert.equal(sniff(Buffer.concat([Buffer.from('junk\n'), pdf()])), PDF, 'junk before the header is allowed');
  assert.equal(sniff(jpeg(), 'scan.png', 'image/png'), 'image/jpeg');
  assert.equal(sniff(png), 'image/png');
  assert.equal(sniff(Buffer.from('GIF89a......')), 'image/gif');
  assert.equal(sniff(Buffer.from('RIFF\0\0\0\0WEBPVP8 ')), 'image/webp');
  assert.equal(sniff(docx), DOCX);
  assert.equal(sniff(xlsx, 'sheet.xlsx'), XLSX, 'an Excel file is a zip with a workbook');
  assert.equal(sniff(Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.from('....photos/a.jpg....')]), 'a.zip'), null, 'a zip that is neither');
  assert.equal(sniff(Buffer.from('name,phone\nDana,0501234567'), 'leads.csv'), CSV, 'a CSV by its name');
  assert.equal(sniff(Buffer.from('name,phone'), 'leads.txt', 'text/csv'), CSV, 'or by its type');
  assert.equal(sniff(Buffer.from('name,phone'), 'leads.txt'), null, 'text alone is not a CSV');
  assert.equal(sniff(Buffer.from('hello'), 'notes.pdf', 'application/pdf'), null, 'a name or a type alone do not make a PDF');
  assert.equal(sniff(Buffer.alloc(0)), null);
});

await check('which names and types might be readable (unsure counts as yes)', () => {
  for (const [n, m] of [['a.pdf', ''], ['', 'application/pdf'], ['scan.JPG', ''], ['x', 'image/webp'], ['x', ''], ['x', 'application/octet-stream'], ['c.docx', 'application/zip'],
                        ['sheet.xlsx', XLSX], ['leads.csv', 'text/csv'], ['x', 'text/csv'], ['old.xls', 'application/vnd.ms-excel']]) {
    assert.equal(mightRead(n, m), true, `${n} ${m}`);
  }
  for (const [n, m] of [['a.zip', 'application/zip'], ['v.mp4', 'video/mp4'], ['invite.ics', 'text/calendar']]) {
    assert.equal(mightRead(n, m), false, `${n} ${m}`);
  }
});

await check('a file name out of Content-Disposition', () => {
  assert.equal(nameFromDisposition('attachment; filename="invoice 7.pdf"'), 'invoice 7.pdf');
  assert.equal(nameFromDisposition("attachment; filename*=UTF-8''%D7%97%D7%A9%D7%91%D7%95%D7%A0%D7%99%D7%AA.pdf"), 'חשבונית.pdf');
  assert.equal(nameFromDisposition('inline'), '');
  assert.equal(nameFromDisposition(null), '');
});

await check('a PDF\'s own text counts when there is enough of it on each page', () => {
  assert.equal(textLayerReads(INVOICE, 1), true);
  assert.equal(textLayerReads('   \n  ', 3), false, 'a scan has none');
  assert.equal(textLayerReads('Scanned with CamScanner', 1), false, 'or a scanning app\'s mark');
  assert.equal(textLayerReads('Scanned with CamScanner\n'.repeat(4), 4), false, 'on every page');
  assert.equal(textLayerReads('x'.repeat(200), 4), true);
});

/* ─────────────────── what a step can be handed ─────────────────── */

await check('the file itself: a data: address, base64, or { data, name }', async () => {
  const b64 = pdf('hello').toString('base64');
  const w = world();
  const [a] = await loadDocuments(`data:application/pdf;base64,${b64}`, { io: w.io });
  assert.equal(sniff(a.bytes), PDF);
  const [b] = await loadDocuments(b64, { name: 'from-crm.pdf', io: w.io });
  assert.equal(b.name, 'from-crm.pdf');
  assert.equal(b.bytes.toString(), pdf('hello').toString());
  const [c] = await loadDocuments({ data: b64, name: 'x.pdf' }, { io: w.io });
  assert.equal(c.name, 'x.pdf');
  const [d] = await loadDocuments(Buffer.from(pdf('hi')).toString('base64url'), { io: w.io });
  assert.equal(sniff(d.bytes), PDF, 'url-safe base64 too');
  assert.deepEqual(w.calls, [], 'nothing was fetched');
  await rejects(loadDocuments('data:text/plain,hello', { io: w.io }), /not base64/);
  await rejects(loadDocuments('please read the invoice', { io: w.io }), /not a file, a link to one/);
});

await check('a link is fetched, and named after its path', async () => {
  const w = world();
  const [doc] = await loadDocuments('https://files.example.com/in/%D7%A7%D7%91%D7%9C%D7%94.pdf?sig=1', { io: w.io });
  assert.deepEqual(w.calls, [['download', 'https://files.example.com/in/%D7%A7%D7%91%D7%9C%D7%94.pdf?sig=1']]);
  assert.equal(doc.name, 'קבלה.pdf');
  assert.equal(doc.from, 'link');
});

await check('a WhatsApp file is read by its id; one that was not kept says why', async () => {
  const w = world({ files: { f1: { bytes: jpeg(), name: 'photo.jpg', mime: 'image/jpeg' } } });
  const [doc] = await loadDocuments({ file: 'whatsapp', id: 'f1', name: 'photo.jpg', mime: 'image/jpeg', size: 104 }, { io: w.io });
  assert.equal(doc.from, 'whatsapp');
  assert.deepEqual(w.calls, [['whatsapp', 'f1']]);
  await rejects(loadDocuments({ file: 'whatsapp', id: 'gone' }, { io: w.io }), /no longer kept/);
  await rejects(loadDocuments({ file: 'whatsapp', id: null, name: 'big.pdf', size: 9 * 1048576, note: 'Not kept: larger than 5 MB' }, { io: w.io }), /too large to keep/);
  await rejects(loadDocuments({ file: 'whatsapp', id: null, name: 'song.mp3', size: 0 }, { io: w.io }), /no file that could be kept/);
});

await check('a reference written inside longer text still works', async () => {
  const w = world({ files: { f1: { bytes: pdf(), name: 'a.pdf', mime: PDF } } });
  const docs = await loadDocuments(' {"file":"whatsapp","id":"f1","name":"a.pdf"}', { io: w.io });
  assert.equal(docs.length, 1);
});

await check('an email attachment is fetched from its mailbox; in a list, files it cannot read are passed over unfetched', async () => {
  const att = (n, name, mime, size = 1000) => ({ file: 'email', connection: 'Sales', message: 'm1', attachment: `a${n}`, name, mime, size });
  const w = world();
  const docs = await loadDocuments([att(1, 'invoice.pdf', PDF), att(2, 'invite.ics', 'text/calendar'), att(3, 'scan.jpg', 'image/jpeg'), att(5, 'prices.xlsx', XLSX)], { io: w.io });
  assert.deepEqual(w.calls, [['mail', 'Sales', 'm1', 'a1'], ['mail', 'Sales', 'm1', 'a3'], ['mail', 'Sales', 'm1', 'a5']]);
  assert.deepEqual(docs.map(d => d.skipped ? `skip ${d.name}` : d.name), ['skip invite.ics', 'invoice.pdf', 'scan.jpg', 'prices.xlsx']);
  await rejects(loadDocuments(att(4, 'huge.pdf', PDF, 30 * 1048576), { io: w.io }), /more than the 10 MB/);
  await rejects(loadDocuments([1, 2, 3, 4, 5, 6].map(n => att(n, `${n}.pdf`, PDF)), { io: w.io }), /at most 5/);
});

await check('a whole message from Find emails stands for its attachments', async () => {
  const w = world();
  const docs = await loadDocuments({ id: 'm1', subject: 'Invoice', attachments: [{ file: 'email', connection: 'Sales', message: 'm1', attachment: 'a1', name: 'i.pdf', mime: PDF }] }, { io: w.io });
  assert.equal(docs.length, 1);
});

await check('nothing to read is said plainly', async () => {
  const w = world();
  for (const v of [null, undefined, '', [], '   ']) await rejects(loadDocuments(v, { io: w.io }), /no document to read|not a file/);
  await rejects(loadDocuments({ subject: 'Hi' }, { io: w.io }), /not a file/);
});

/* ─────────────────── how each kind is read ─────────────────── */

await check('a PDF with its own text is read as it is: no model', async () => {
  const w = world();
  const r = await readDocument({ bytes: pdf(), name: 'invoice.pdf' }, { io: w.io });
  assert.equal(r.method, 'text');
  assert.equal(r.text, INVOICE);
  assert.equal(r.pages, 1);
  assert.deepEqual(w.kinds(), ['text']);
});

await check('a scanned PDF goes to the model, the document first and then what to do with it', async () => {
  const w = world({ textLayer: () => ({ text: '  ', pages: 2 }) });
  const r = await readDocument({ bytes: pdf(), name: 'scan.pdf' }, { io: w.io });
  assert.equal(r.method, 'ai');
  assert.equal(r.pages, 2);
  assert.deepEqual(w.kinds(), ['text', 'model']);
  const parts = w.calls[1][1];
  assert.equal(parts[0].type, 'file');
  assert.equal(parts[0].file.filename, 'scan.pdf');
  assert.ok(parts[0].file.file_data.startsWith('data:application/pdf;base64,JVBER'));
  assert.deepEqual(parts[1], { type: 'text', text: READ_PROMPT });
  assert.match(READ_PROMPT, /do not translate/);
});

await check('a PDF the text reader fails on is read by the model instead', async () => {
  const w = world({ textLayer: () => { throw new Error('PDF extraction failed'); } });
  const r = await readDocument({ bytes: pdf(), name: 'odd.pdf' }, { io: w.io });
  assert.equal(r.method, 'ai');
});

await check('"always with AI" skips the PDF\'s own text', async () => {
  const w = world();
  const r = await readDocument({ bytes: pdf(), name: 'form.pdf' }, { mode: 'ai', io: w.io });
  assert.equal(r.method, 'ai');
  assert.deepEqual(w.kinds(), ['model']);
});

await check('a PDF too large for the text reader goes straight to the model', async () => {
  const w = world();
  const big = Buffer.concat([pdf(), Buffer.alloc(OCR_LIMITS.textLayerBytes)]);
  const r = await readDocument({ bytes: big, name: 'big.pdf' }, { io: w.io });
  assert.equal(r.method, 'ai');
  assert.deepEqual(w.kinds(), ['model']);
});

await check('a photo goes to the model as a picture of its own type', async () => {
  const w = world();
  const r = await readDocument({ bytes: png, name: 'id.png', mime: 'image/jpeg' }, { io: w.io });
  assert.equal(r.method, 'ai');
  assert.equal(r.mime, 'image/png');
  assert.ok(w.calls[0][1][0].image_url.url.startsWith('data:image/png;base64,'));
  await rejects(readDocument({ bytes: jpeg(OCR_LIMITS.imageBytes), name: 'huge.jpg' }, { io: world().io }), /read up to 5 MB/);
});

await check('a Word file is read by the text reader, never the model', async () => {
  const w = world({ textLayer: () => ({ text: 'הסכם שכירות\nסעיף 1' }) });
  const r = await readDocument({ bytes: docx, name: 'contract' }, { io: w.io });
  assert.equal(r.method, 'text');
  assert.equal(r.text, 'הסכם שכירות\nסעיף 1');
  assert.deepEqual(w.calls.map(c => c.slice(0, 2)), [['text', 'document.docx']], 'named .docx so the reader knows what it is');
});

await check('a file of another kind is refused, saying what is read', async () => {
  await rejects(readDocument({ bytes: Buffer.from('BEGIN:VCALENDAR'), name: 'invite.ics' }, { io: world().io }), /\(ics\).*PDF, Word \(\.docx\), Excel \(\.xlsx\), CSV and pictures/);
  await rejects(readDocument({ bytes: xlsx, name: 'prices.xlsx' }, { io: world().io }), /not a whole Excel file/);
  await rejects(readDocument({ bytes: Buffer.concat([Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]), Buffer.alloc(100)]), name: 'old.xls' }, { io: world().io }), /old Excel file.*\.xlsx or CSV/);
  await rejects(readDocument({ bytes: Buffer.alloc(0), name: 'e.pdf' }, { io: world().io }), /is empty/);
  await rejects(readDocument({ bytes: Buffer.concat([pdf(), Buffer.alloc(OCR_LIMITS.bytes)]), name: 'x.pdf' }, { io: world().io }), /more than the 10 MB/);
});

await check('what the model wrote: a stray fence goes, and an answer cut short says so', async () => {
  const w = world({ textLayer: () => ({ text: '', pages: 1 }), model: () => ({ text: '```text\nשורה 1\nשורה 2\n```', cut: true }) });
  const r = await readDocument({ bytes: pdf(), name: 'a.pdf' }, { io: w.io });
  assert.equal(r.text, 'שורה 1\nשורה 2');
  assert.equal(r.cut, true);
});

await check('one document hands on its text; several hand on each, and their texts together', async () => {
  const one = await readDocuments({ data: pdf().toString('base64'), name: 'a.pdf' }, { io: world().io });
  assert.deepEqual(one, { name: 'a.pdf', type: 'PDF', pages: 1, method: 'text', size: pdf().length, text: INVOICE });

  const att = (n, name, mime) => ({ file: 'email', connection: 'Sales', message: 'm1', attachment: n, name, mime, size: 10 });
  const w = world({ mail: (ref) => ({ bytes: ref.name.endsWith('.jpg') ? jpeg() : ref.name.endsWith('.bin') ? Buffer.from('nope') : pdf(), name: ref.name, mime: ref.mime }) });
  const many = await readDocuments([att('1', 'invoice.pdf', PDF), att('2', 'photo.jpg', 'image/jpeg'), att('3', 'logo.ics', 'text/calendar'), att('4', 'blob.bin', '')], { io: w.io });
  assert.equal(many.count, 2);
  assert.deepEqual(many.documents.map(d => [d.name, d.method]), [['invoice.pdf', 'text'], ['photo.jpg', 'ai']]);
  assert.deepEqual(many.skipped, ['logo.ics', 'blob.bin'], 'one by its type, one by its bytes');
  assert.deepEqual(many.failed, []);
  assert.equal(many.text, `=== invoice.pdf ===\n${INVOICE}\n\n=== photo.jpg ===\nחשבונית 1001\nסה״כ 250`);

  const single = await readDocuments([att('1', 'invoice.pdf', PDF)], { io: world().io });
  assert.equal(single.count, 1, 'a list stays a list, so {{step.documents}} is always there for one');
  await rejects(readDocuments([att('3', 'a.ics', 'text/calendar')], { io: world().io }), /found nothing it could read: "a.ics" is not a PDF/);
});

await check('in a list, a file that cannot be fetched or read is named, and the others are still read', async () => {
  const att = (n, name) => ({ file: 'email', connection: 'Sales', message: 'm1', attachment: n, name, mime: PDF, size: 10 });
  const w = world({
    mail: (ref) => { if (ref.attachment === '2') throw new Error('the mail server answered 404'); return { bytes: pdf(ref.attachment), name: ref.name, mime: PDF }; },
    textLayer: () => ({ text: '', pages: 1 }),
    model: (parts) => { if (parts[0].file.filename === 'broken.pdf') throw new Error('the model could not read the document: The PDF specified was not valid.'); return { text: 'ok' }; },
  });
  const r = await readDocuments([att('1', 'good.pdf'), att('2', 'gone.pdf'), att('3', 'broken.pdf')], { io: w.io });
  assert.equal(r.count, 1);
  assert.deepEqual(r.failed, [
    { name: 'gone.pdf', error: 'the mail server answered 404' },
    { name: 'broken.pdf', error: 'the model could not read the document: The PDF specified was not valid.' }]);
  await rejects(readDocuments([att('2', 'gone.pdf')], { io: w.io }), /found nothing it could read: "gone.pdf": the mail server answered 404/);
  await rejects(readDocuments({ data: pdf('x').toString('base64'), name: 'broken.pdf' }, { io: w.io }), /The PDF specified was not valid/, 'one document on its own still fails the step');
});

await check('a provider\'s refusal is told in its own words', () => {
  const raw = JSON.stringify({ type: 'error', error: { type: 'invalid_request_error', message: 'messages.0.content.0.pdf.source.base64.data: The PDF specified was not valid.' } });
  assert.equal(providerReason({ error: { message: 'Provider returned error', code: 400, metadata: { raw, provider_name: 'Anthropic' } } }, 400), 'The PDF specified was not valid.');
  assert.equal(providerReason({ error: { message: 'Provider returned error', metadata: { raw: 'upstream timed out' } } }, 502), 'upstream timed out');
  assert.equal(providerReason({ error: { message: 'Insufficient credits' } }, 402), 'Insufficient credits');
  assert.equal(providerReason({}, 500), 'it answered 500');
});

await check('the text handed on is capped, so a step never hands on more than it may', async () => {
  const long = 'א'.repeat(OCR_LIMITS.textChars + 500);
  const w = world({ textLayer: () => ({ text: long, pages: 1 }) });
  const r = await readDocuments([{ data: pdf().toString('base64'), name: 'a.pdf' }, { data: pdf().toString('base64'), name: 'b.pdf' }], { io: w.io });
  assert.ok(JSON.stringify(r).length < 1024 * 1024, 'under the 1 MB a step may hand on');
});

/* ─────────────────── the step in an automation ─────────────────── */

await check('a Read document step: one way out, and it says when it has nothing to read', () => {
  const s = { id: 'ocr_1', type: 'ocr', name: '', config: { document: '{{trigger.file}}', mode: 'auto' } };
  assert.deepEqual(portsOf(s), ['out']);
  const ok = checkAutomation({ name: 'T', trigger: { type: 'whatsapp', config: { connection: 'Office' } }, steps: [s], edges: [{ from: 'trigger', to: 'ocr_1' }] });
  assert.deepEqual(ok.errors, []);
  const empty = checkAutomation({ name: 'T', trigger: { type: 'manual', config: {} }, steps: [{ ...s, config: { document: '', mode: 'sometimes' } }], edges: [{ from: 'trigger', to: 'ocr_1' }] });
  assert.deepEqual(empty.errors, ['ocr_1: needs the document to read, such as {{trigger.file}}', 'ocr_1: mode is "auto" or "ai"']);
  assert.deepEqual(empty.structural, [], 'an unfinished one is still a draft that can be saved');
});

await check('{{trigger.file}} reaches the step as the reference itself, not as text', () => {
  const file = { file: 'whatsapp', id: 'f1', name: 'a.pdf', mime: PDF, size: 10 };
  const filled = fillConfig({ type: 'ocr', config: { document: '{{trigger.file}}', mode: 'auto' } }, { trigger: { file } });
  assert.deepEqual(filled.document, file);
  const list = fillConfig({ type: 'ocr', config: { document: '{{trigger.attachments}}' } }, { trigger: { attachments: [file, file] } });
  assert.equal(list.document.length, 2);
});

/* The step itself, with the database and the network stood in for. */
const queries = [];
globalThis.__db = (text, params) => {
  queries.push({ text, params });
  if (/from automation_files/.test(text)) {
    const [id, org] = params;
    return id === 'f1' && org === 'org-a' ? [{ name: 'receipt.pdf', mime: PDF, data: pdf('r').toString('base64') }] : [];
  }
  if (/insert into automation_files/.test(text)) return [];
  throw new Error('unrouted: ' + String(text).trim().slice(0, 60));
};
const { CONNECTED_RUNNERS } = await import('../api/_automationConnected.js');

const RECEIPT = 'קבלה 77\nשולם 120.00 ש"ח\nתאריך 01/12/2026\nתודה שקניתם אצלנו';

await check('the step reads a kept WhatsApp file through the platform\'s own text reader', async () => {
  const sent = [];
  const fetch = async (url, init) => {
    sent.push({ url, init });
    if (String(url).endsWith('/api/extract-file')) {
      const body = JSON.parse(init.body);
      assert.equal(Buffer.from(body.content_b64, 'base64').toString(), pdf('r').toString());
      return new Response(JSON.stringify({ title: 'receipt', text: RECEIPT, pages: 1 }), { headers: { 'content-type': 'application/json' } });
    }
    throw new Error(`unexpected ${url}`);
  };
  const ctx = { orgId: 'org-a', ownerId: 'u1', actorId: 'u1', automationId: 'a1', baseUrl: 'https://platform.test/', fetch };
  const out = await CONNECTED_RUNNERS.ocr({ document: { file: 'whatsapp', id: 'f1' }, mode: 'auto' }, ctx);
  assert.equal(out.port, 'out');
  assert.deepEqual(out.output, { name: 'receipt.pdf', type: 'PDF', pages: 1, method: 'text', size: pdf('r').length, text: RECEIPT });
  assert.equal(sent[0].url, 'https://platform.test/api/extract-file');
  assert.match(sent[0].init.headers['X-Internal-Secret'], /^[0-9a-f]{64}$/, 'the platform proves it is itself');
  await rejects(CONNECTED_RUNNERS.ocr({ document: { file: 'whatsapp', id: 'f1' } }, { ...ctx, orgId: 'org-b' }), /no longer kept/,
    'another organization cannot read it, even with its id');
});

await check('the step fetches a link from the public internet only', async () => {
  const ctx = { orgId: 'org-a', ownerId: 'u1', baseUrl: 'https://platform.test', allowPrivate: false,
                fetch: async () => { throw new Error('should not be reached'); } };
  await rejects(CONNECTED_RUNNERS.ocr({ document: 'http://127.0.0.1/secret.pdf' }, ctx), /inside the platform/);
  await rejects(CONNECTED_RUNNERS.ocr({ document: 'http://169.254.169.254/latest/meta-data' }, ctx), /inside the platform/);
});

await check('the step fetches a link and reads it', async () => {
  const fetch = async (url, init) => {
    if (String(url).endsWith('/api/extract-file')) return new Response(JSON.stringify({ text: 'Quote 5 for 3 chairs, delivered by Friday, paid on arrival', pages: 1 }));
    return new Response(pdf('q'), { status: 200, headers: { 'content-type': 'application/pdf', 'content-disposition': 'attachment; filename="quote.pdf"' } });
  };
  const out = await CONNECTED_RUNNERS.ocr({ document: 'https://files.example.com/download?id=5' },
    { orgId: 'org-a', ownerId: 'u1', baseUrl: 'https://platform.test', allowPrivate: true, fetch });
  assert.equal(out.output.name, 'quote.pdf');
  assert.equal(out.output.text, 'Quote 5 for 3 chairs, delivered by Friday, paid on arrival');
  const missing = async () => new Response('not here', { status: 404 });
  await rejects(CONNECTED_RUNNERS.ocr({ document: 'https://files.example.com/x.pdf' }, { orgId: 'org-a', baseUrl: 'https://platform.test', allowPrivate: true, fetch: missing }), /answered 404/);
});

/* ─────────────────── where documents come from ─────────────────── */

const { gmailAttachments, searchMail, mailAttachment } = await import('../api/_mail.js');
const { seal } = await import('../api/_connections.js');
const mailbox = (kind) => ({ id: 'c1', kind, name: 'Sales', account: 'sales@example.com',
                             data: { sealed: seal({ access_token: 'tok', refresh_token: 'ref', expires_at: Date.now() + 3600e3 }) } });
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

await check('Gmail: the files sent with a message are listed; a logo in its HTML is not', () => {
  const payload = { mimeType: 'multipart/mixed', parts: [
    { mimeType: 'multipart/related', parts: [
      { mimeType: 'text/html', body: { data: 'x' } },
      { mimeType: 'image/png', filename: 'logo.png', headers: [{ name: 'Content-Disposition', value: 'inline; filename=logo.png' }, { name: 'Content-ID', value: '<logo>' }], body: { attachmentId: 'ATT-logo', size: 900 } }] },
    { mimeType: 'application/pdf', filename: 'חשבונית 1001.pdf', headers: [{ name: 'Content-Disposition', value: 'inline; filename="x.pdf"' }], body: { attachmentId: 'ATT-1', size: 52311 } },
    { mimeType: 'image/jpeg', filename: 'scan.jpg', headers: [], body: { attachmentId: 'ATT-2', size: 120000 } }] };
  assert.deepEqual(gmailAttachments(payload, 'm1', 'Sales'), [
    { file: 'email', connection: 'Sales', message: 'm1', attachment: 'ATT-1', name: 'חשבונית 1001.pdf', mime: 'application/pdf', size: 52311 },
    { file: 'email', connection: 'Sales', message: 'm1', attachment: 'ATT-2', name: 'scan.jpg', mime: 'image/jpeg', size: 120000 },
  ], 'a PDF marked inline (Apple Mail does that) is still a file sent with it');
  assert.deepEqual(gmailAttachments(undefined, 'm1', 'Sales'), []);
});

await check('Microsoft 365: attachments are asked for only for messages that have them; a failed list leaves the mail', async () => {
  const asked = [];
  const fetchImpl = async (url) => {
    asked.push(String(url));
    const u = new URL(url);
    if (u.pathname.endsWith('/messages')) {
      return json({ value: [
        { id: 'g1', subject: 'Invoice', from: { emailAddress: { address: 'a@x.co' } }, toRecipients: [], receivedDateTime: '2026-12-01T10:00:00Z', body: { content: 'see attached' }, hasAttachments: true },
        { id: 'g2', subject: 'Hi', from: { emailAddress: { address: 'b@x.co' } }, toRecipients: [], receivedDateTime: '2026-12-01T11:00:00Z', body: { content: 'hello' }, hasAttachments: false },
        { id: 'g3', subject: 'Broken', from: { emailAddress: { address: 'c@x.co' } }, toRecipients: [], receivedDateTime: '2026-12-01T12:00:00Z', body: { content: '' }, hasAttachments: true }] });
    }
    if (u.pathname.endsWith('/messages/g1/attachments')) {
      assert.equal(u.searchParams.get('$select'), 'id,name,contentType,size,isInline');
      return json({ value: [
        { '@odata.type': '#microsoft.graph.fileAttachment', id: 'AAA=', name: 'invoice.pdf', contentType: 'application/pdf', size: 4000, isInline: false },
        { '@odata.type': '#microsoft.graph.fileAttachment', id: 'BBB=', name: 'image001.png', contentType: 'image/png', size: 300, isInline: true },
        { '@odata.type': '#microsoft.graph.itemAttachment', id: 'CCC=', name: 'Fwd: older mail', contentType: null, size: 9000, isInline: false }] });
    }
    if (u.pathname.endsWith('/messages/g3/attachments')) return json({ error: { message: 'throttled' } }, 429);
    throw new Error(`unexpected ${url}`);
  };
  const warn = console.warn; console.warn = () => {};
  const found = await searchMail(mailbox('microsoft'), { query: '' }, { fetchImpl }).finally(() => { console.warn = warn; });
  assert.deepEqual(found.map(m => [m.id, m.attachments.map(a => a.name)]), [['g1', ['invoice.pdf']], ['g2', []], ['g3', []]]);
  assert.deepEqual(found[0].attachments[0], { file: 'email', connection: 'Sales', message: 'g1', attachment: 'AAA=', name: 'invoice.pdf', mime: 'application/pdf', size: 4000 });
  assert.ok(!('hasAttachments' in found[0]), 'the message keeps its one shape');
  assert.equal(asked.filter(u => u.includes('/attachments')).length, 2, 'no call for the message with none');
});

await check('an attachment\'s file is fetched from Gmail or Microsoft 365', async () => {
  const bytes = pdf('attached');
  let gUrl;
  const g = await mailAttachment(mailbox('gmail'), { message: 'm1', attachment: 'ATT/1', name: 'a.pdf', mime: PDF },
    { fetchImpl: async (url) => { gUrl = String(url); return json({ size: bytes.length, data: bytes.toString('base64url') }); } });
  assert.equal(gUrl, 'https://gmail.googleapis.com/gmail/v1/users/me/messages/m1/attachments/ATT%2F1');
  assert.deepEqual([g.bytes.toString(), g.name, g.mime], [bytes.toString(), 'a.pdf', PDF]);

  const m = await mailAttachment(mailbox('microsoft'), { message: 'g1', attachment: 'AAA=' },
    { fetchImpl: async () => json({ '@odata.type': '#microsoft.graph.fileAttachment', name: 'invoice.pdf', contentType: PDF, contentBytes: bytes.toString('base64') }) });
  assert.deepEqual([m.bytes.toString(), m.name], [bytes.toString(), 'invoice.pdf']);

  await rejects(mailAttachment(mailbox('microsoft'), { message: 'g1', attachment: 'CCC=' },
    { fetchImpl: async () => json({ '@odata.type': '#microsoft.graph.itemAttachment', name: 'Fwd' }) }), /not a file/);
  await rejects(mailAttachment(mailbox('gmail'), { message: 'm1', attachment: 'A' },
    { maxBytes: 4, fetchImpl: async () => json({ data: bytes.toString('base64url') }) }), /more than/);
  await rejects(mailAttachment(mailbox('gmail'), { message: '', attachment: '' }, { fetchImpl: async () => json({}) }), /missing which message/);
});

const { fileKeeper, readsFiles, WA_FILE_MAX_BYTES } = await import('../api/_automationTriggers.js');

await check('a WhatsApp file is kept once for each organization, only when it is one a step can read', async () => {
  queries.length = 0;
  let downloads = 0;
  const media = async () => { downloads++; return { bytes: pdf('wa'), name: 'invoice.pdf', mime: PDF }; };
  const keep = fileKeeper({ kind: 'document' }, media);
  const a1 = await keep('org-a');
  const a2 = await keep('org-a');
  const b = await keep('org-b');
  assert.equal(downloads, 1, 'downloaded once');
  assert.equal(a1.id, a2.id, 'kept once for the organization');
  assert.notEqual(a1.id, b.id);
  assert.deepEqual({ ...a1, id: 'x' }, { file: 'whatsapp', name: 'invoice.pdf', mime: PDF, size: pdf('wa').length, id: 'x' });
  const inserts = queries.filter(q => /insert into automation_files/.test(q.text));
  assert.equal(inserts.length, 2);
  assert.deepEqual(inserts[0].params.slice(1, 5), ['org-a', 'invoice.pdf', PDF, pdf('wa').length]);
  assert.equal(Buffer.from(inserts[0].params[5], 'base64').toString(), pdf('wa').toString());

  assert.equal(await fileKeeper({ kind: 'text' }, media)('org-a'), null, 'a text message has no file');
  assert.equal(await fileKeeper({ kind: 'document' }, null)('org-a'), null);
  const big = await fileKeeper({ kind: 'document' }, async () => ({ name: 'big.pdf', mime: PDF, size: WA_FILE_MAX_BYTES + 1 }))('org-a');
  assert.equal(big.id, null);
  assert.match(big.note, /larger than 5 MB/);
  const song = await fileKeeper({ kind: 'document' }, async () => ({ bytes: Buffer.from('ID3'), name: 'song.mp3', mime: 'audio/mpeg' }))('org-a');
  assert.equal(song.id, null);
  assert.match(song.note, /not a PDF, a Word file or a picture/);
  const warn = console.warn; console.warn = () => {};
  const broken = await fileKeeper({ kind: 'image' }, async () => { throw new Error('media gone'); })('org-a').finally(() => { console.warn = warn; });
  assert.equal(broken, null, 'a download that fails starts the run without a file, not no run');
});

await check('only an automation with a Read document step keeps files', () => {
  assert.equal(readsFiles({ steps: [{ type: 'ai' }, { type: 'ocr' }] }), true);
  assert.equal(readsFiles({ steps: [{ type: 'ai' }] }), false);
  assert.equal(readsFiles(null), false);
});

await check('a spreadsheet hands on its rows, by column name, without the model', async () => {
  const book = writeXlsx({ columns: ['שם', 'טלפון', 'תקציב'], rows: [{ 'שם': 'דנה', 'טלפון': '050-1234567', 'תקציב': 160000 }, { 'שם': 'רון', 'טלפון': 541112222 }] });
  const w = world();
  const one = await readDocuments({ data: book.toString('base64'), name: 'leads.xlsx' }, { io: w.io });
  assert.equal(one.type, 'Excel');
  assert.equal(one.method, 'sheet');
  assert.deepEqual(one.columns, ['שם', 'טלפון', 'תקציב']);
  assert.deepEqual(one.rows, [{ 'שם': 'דנה', 'טלפון': '050-1234567', 'תקציב': 160000 }, { 'שם': 'רון', 'טלפון': 541112222 }]);
  assert.equal(one.text, 'שם\tטלפון\tתקציב\nדנה\t050-1234567\t160000\nרון\t541112222');
  assert.deepEqual(w.kinds(), [], 'no text reader, no model');

  const att = (n, name, mime) => ({ file: 'email', connection: 'Sales', message: 'm1', attachment: n, name, mime, size: 10 });
  const csv = Buffer.from('\uFEFFשם;טלפון\n"לוי, דנה";052-3334444\n', 'utf8');
  const w2 = world({ mail: (ref) => ({ bytes: ref.name.endsWith('.csv') ? csv : ref.name.endsWith('.xlsx') ? book : pdf(), name: ref.name, mime: ref.mime }) });
  const many = await readDocuments([att('1', 'leads.xlsx', XLSX), att('2', 'more.csv', 'text/csv'), att('3', 'invoice.pdf', PDF)], { io: w2.io });
  assert.equal(many.count, 3);
  assert.deepEqual(many.columns, ['שם', 'טלפון', 'תקציב']);
  assert.equal(many.rows.length, 3, 'every spreadsheet\'s rows together');
  assert.deepEqual(many.rows[2], { 'שם': 'לוי, דנה', 'טלפון': '052-3334444' });
  assert.deepEqual(many.documents.map(d => [d.name, d.type, d.rowCount ?? null, 'rows' in d]), [['leads.xlsx', 'Excel', 2, false], ['more.csv', 'CSV', 1, false], ['invoice.pdf', 'PDF', null, false]]);
  assert.equal(readsFiles({ steps: [{ type: 'campaign' }] }), true, 'a campaign reads a WhatsApp file too');
});

await check('a reply to a wait hands on the file it brought', async () => {
  const parked = { kind: 'reply', numberId: 'n1', phone: '972500000009', until: 2_000_000 };
  const file = { file: 'whatsapp', id: 'f9', name: 'photo.jpg', mime: 'image/jpeg', size: 100 };
  const said = await CONNECTED_RUNNERS.wa_reply({}, { parked: { ...parked, answer: { text: '[image]', name: 'Dana', kind: 'image', at: 'T', file } }, now: () => 1_500_000 });
  assert.deepEqual(said.output.file, file);
  const plain = await CONNECTED_RUNNERS.wa_reply({}, { parked: { ...parked, answer: { text: 'hi', kind: 'text', at: 'T' } }, now: () => 1_500_000 });
  assert.ok(!('file' in plain.output), 'a run that does not read files is handed nothing new');
});

/* The model's input, as the providers are sent it. */
const { toAnthropic } = await import('../api/_providers.js');

await check('Claude is sent the PDF as a document and the photo as an image', () => {
  const b64 = pdf().toString('base64');
  const out = toAnthropic({ messages: [{ role: 'user', content: [
    { type: 'file', file: { filename: 'a.pdf', file_data: `data:application/pdf;base64,${b64}` } },
    { type: 'image_url', image_url: { url: `data:image/png;base64,${png.toString('base64')}` } },
    { type: 'text', text: READ_PROMPT }] }] }, 'claude-sonnet-5-5');
  const blocks = out.messages[0].content;
  assert.deepEqual(blocks.map(b => b.type), ['document', 'image', 'text']);
  assert.deepEqual(blocks[0].source, { type: 'base64', media_type: 'application/pdf', data: b64 });
  assert.equal(blocks[1].source.media_type, 'image/png');
});

console.log(`ocr-probe: ${passed} checks passed${process.exitCode ? ' — with failures above' : ''}`);

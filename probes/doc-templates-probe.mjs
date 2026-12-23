/**
 * Document templates (api/_docTemplate.js, api/_docTemplates.js,
 * api/doc-templates.js, api/automation-document.js, api/_docPdf.js) and the
 * automation's "Create document" step.
 *
 *   - the marks: values, values inside values, lists that repeat, the empty
 *     case, raw HTML only where asked; a mark left open is said plainly;
 *   - Word: marks Word split across runs, paragraphs and table rows that
 *     repeat, line breaks, headers and footers, escaping;
 *   - Excel: rows that repeat with their formulas, sums that grow, numbers
 *     that stay numbers, merged cells that move, Excel told to work it out again;
 *   - the step goes to the document function with the internal secret, hands
 *     on the file (or only its link when large), and the link is signed;
 *   - the functions answer only who they should; Chromium stays in its files;
 *   - over MCP: an AI makes, reads, tries and deletes one; a member who only
 *     views cannot change them;
 *   - a real Chrome prints a Hebrew page to PDF, and never reaches inside the
 *     platform's network or a file on the server.
 *
 *   node --import ./probes/stub-db.mjs probes/doc-templates-probe.mjs
 */
process.env.JWT_SECRET = 'doc-templates-probe-secret';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import http from 'node:http';
import JSZip from 'jszip';
import { accessStub } from './access-stub.mjs';

const ROOT = new URL('..', import.meta.url).pathname.replace(/\/$/, '');
const { internalSecret } = await import(`${ROOT}/api/_auth.js`);
const { checkAutomation } = await import(`${ROOT}/api/_automationSpec.js`);
const { changesTheWorld } = await import(`${ROOT}/api/_automationEngine.js`);
const { CONNECTED_RUNNERS } = await import(`${ROOT}/api/_automationConnected.js`);
const T = await import(`${ROOT}/api/_docTemplate.js`);
const D = await import(`${ROOT}/api/_docTemplates.js`);
const { netGuardTesting } = await import(`${ROOT}/api/_netGuard.js`);

let passed = 0;
const check = async (name, fn) => {
  try { await fn(); passed++; }
  catch (err) { console.error(`✗ ${name}\n  ${err.stack || err.message}`); process.exitCode = 1; }
};
const rejects = async (promise, words) => {
  try { await promise; } catch (err) { assert.match(err.message, words); return err; }
  assert.fail(`should have failed with ${words}`);
};

/* ─────────────────── an in-memory database ─────────────────── */

const people = { a: { org: 'o1', role: 'admin', username: 'Ann' }, v: { org: 'o1', role: 'member', access: 'view', username: 'Vic' }, x: { org: 'o2', role: 'admin', username: 'Xi' } };
const access = accessStub({ users: people, strict: true });
const db = { templates: [], files: [] };
globalThis.__db = (text, p) => {
  const known = access(text, p);
  if (known) return known;
  const t = String(text).replace(/\s+/g, ' ').trim();
  const byName = (r) => r.name.toLowerCase();
  if (t.startsWith('select id, name, kind, description, fields, file_name, size, created_at, updated_at from doc_templates')) {
    return db.templates.filter((r) => r.org_id === p[0]).sort((x, y) => byName(x).localeCompare(byName(y)));
  }
  if (t.startsWith('select * from doc_templates where org_id')) {
    const key = String(p[1]);
    return db.templates.filter((r) => r.org_id === p[0] && (r.id === key || byName(r) === key.toLowerCase())).slice(0, 1);
  }
  if (t.startsWith('select id from doc_templates where org_id')) return db.templates.filter((r) => r.org_id === p[0] && byName(r) === String(p[1]).toLowerCase() && r.id !== p[2]);
  if (t.startsWith('select count(*)::int as n from doc_templates')) return [{ n: db.templates.filter((r) => r.org_id === p[0]).length }];
  if (t.startsWith('insert into doc_templates')) {
    db.templates.push({ id: p[0], org_id: p[1], name: p[2], kind: p[3], description: p[4], html: p[5], file_name: p[6], file_data: p[7], size: p[8], fields: JSON.parse(p[9]), created_by: p[10], updated_by: p[11], created_at: new Date(), updated_at: new Date() });
    return [];
  }
  if (t.startsWith('update doc_templates set name')) {
    const r = db.templates.find((x) => x.id === p[8] && x.org_id === p[9]);
    Object.assign(r, { name: p[0], description: p[1], html: p[2], file_name: p[3], file_data: p[4], size: p[5], fields: JSON.parse(p[6]), updated_by: p[7], updated_at: new Date() });
    return [];
  }
  if (t.startsWith('delete from doc_templates')) { db.templates = db.templates.filter((r) => !(r.id === p[0] && r.org_id === p[1])); return []; }
  if (t.startsWith('insert into automation_files')) { db.files.push({ id: p[0], org_id: p[1], name: p[2], mime: p[3], size: p[4], data: p[5] }); return []; }
  if (t.startsWith('select name, mime, data from automation_files where id')) return db.files.filter((r) => r.id === p[0]);
  return [];
};

/* ─────────────────── the step's rules ─────────────────── */

const def = (config) => ({
  name: 'x', trigger: { type: 'manual' },
  steps: [{ id: 'd', type: 'document', name: '', config: { template: 'Quote', fields: [{ key: 'client_name', value: '{{trigger.name}}' }], from: '', fileName: '', ...config } }],
  edges: [{ from: 'trigger', to: 'd', port: 'out' }],
});
const problems = (config) => checkAutomation(def(config)).errors.join(' | ');

await check('a complete Create document step is valid, and making a document changes nothing outside', () => {
  assert.equal(problems({}), '');
  assert.equal(changesTheWorld(def({}).steps[0], def({})), false);
});

await check('it needs a template, a list of values, each named once', () => {
  assert.match(problems({ template: ' ' }), /pick the document template/);
  assert.match(problems({ fields: 'x' }), /fields is a list/);
  assert.match(problems({ fields: [{ key: 'a', value: 1 }, { key: ' a ', value: 2 }] }), /gives "a" twice/);
  assert.match(problems({ fields: Array.from({ length: 201 }, (_, i) => ({ key: `k${i}`, value: i })) }), /at most 200 values/);
});

/* ─────────────────── the marks ─────────────────── */

await check('values, values inside values, lists, the empty case; HTML escaped unless asked', () => {
  const page = '<h1>{{client.name}}</h1>{{#items}}<tr><td>{{desc}}</td><td>{{price}}</td></tr>{{/items}}{{^items}}<p>none</p>{{/items}}{{{logo}}}<i>{{note}}</i>';
  const out = T.fillHtml(page, { client: { name: 'דנה <b>' }, items: [{ desc: 'A & B', price: 5 }, { desc: 'C', price: 7 }], logo: '<img src="data:,">', note: '"q"' });
  assert.equal(out, '<h1>דנה &lt;b&gt;</h1><tr><td>A &amp; B</td><td>5</td></tr><tr><td>C</td><td>7</td></tr><img src="data:,"><i>&quot;q&quot;</i>');
  assert.match(T.fillHtml(page, { items: [] }), /<p>none<\/p>/);
  assert.equal(T.fillText('{{#tags}}[{{.}}]{{/tags}}', { tags: ['a', 'b'] }), '[a][b]');
  assert.equal(T.fillText('{{#vip}}VIP {{name}}{{/vip}}', { vip: true, name: 'Ron' }), 'VIP Ron');
  assert.equal(T.fillText('{{__proto__}}{{constructor}}', {}), '', 'only a value\'s own names');
});

await check('in a page, a row whose first and last cells hold a list\'s marks repeats whole; marks inside one cell stay in it', () => {
  const page = '<tbody><tr class="r"><td>{{#items}}{{desc}}</td><td>{{price}}{{/items}}</td></tr><tr><td colspan=2>{{^items}}none{{/items}}</td></tr><tr><td>{{#tags}}{{.}},{{/tags}}</td></tr></tbody>';
  assert.equal(T.fillHtml(page, { items: [{ desc: 'a', price: 1 }, { desc: 'b', price: 2 }], tags: ['x', 'y'] }),
    '<tbody><tr class="r"><td>a</td><td>1</td></tr><tr class="r"><td>b</td><td>2</td></tr><tr><td colspan=2></td></tr><tr><td>x,y,</td></tr></tbody>');
  assert.equal(T.fillHtml(page, { items: [] }), '<tbody><tr><td colspan=2>none</td></tr><tr><td></td></tr></tbody>');
  assert.equal(T.fillHtml('{{#items}}<tr><td>{{d}}</td></tr>{{/items}}', { items: [{ d: 1 }, { d: 2 }] }), '<tr><td>1</td></tr><tr><td>2</td></tr>');
  const ui = fs.readFileSync(`${ROOT}/agentforge.html`, 'utf8');
  assert.ok(ui.includes(T.ROW_MARKS_SOURCE), 'the editor\'s preview repeats rows the same way');
});

await check('a template\'s fields come from its marks, with what each list item has', () => {
  const fields = T.fieldsOfText('{{client.name}} {{#items}}{{desc}} {{qty}}{{/items}} {{total}}');
  assert.deepEqual(fields, [
    { name: 'client.name', list: false },
    { name: 'items', list: true, fields: [{ name: 'desc', list: false }, { name: 'qty', list: false }] },
    { name: 'total', list: false },
  ]);
  const sample = T.sampleFor(fields);
  assert.ok(Array.isArray(sample.items) && sample.items.length >= 2 && 'desc' in sample.items[0], JSON.stringify(sample));
});

await check('a mark left open, or closed in the wrong order, is said plainly', () => {
  assert.throws(() => T.fieldsOfText('{{#items}} x'), /items/);
  assert.throws(() => T.fieldsOfText('x {{/items}}'), /items/);
  assert.throws(() => T.fieldsOfText('{{#a}}{{#b}}{{/a}}{{/b}}'), /\b(a|b)\b/);
});

/* ─────────────────── Word ─────────────────── */

const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
const run = (text, bold) => `<w:r>${bold ? '<w:rPr><w:b/></w:rPr>' : ''}<w:t xml:space="preserve">${text}</w:t></w:r>`;
const para = (...runs) => `<w:p>${runs.join('')}</w:p>`;
const cell = (text) => `<w:tc><w:p>${run(text)}</w:p></w:tc>`;
async function makeDocx() {
  const zip = new JSZip();
  zip.file('[Content_Types].xml', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/footer1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.footer+xml"/></Types>');
  zip.file('_rels/.rels', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>');
  zip.file('word/document.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document ${W}><w:body>`
    + para(run('לכבוד {{cli'), run('ent.na', true), run('me}}'))
    + para(run('{{#notes}}')) + para(run('- {{.}}')) + para(run('{{/notes}}'))
    + `<w:tbl><w:tr>${cell('Item')}${cell('Price')}</w:tr><w:tr>${cell('{{#items}}{{desc}}')}${cell('{{price}}{{/items}}')}</w:tr></w:tbl>`
    + para(run('{{^items}}No items{{/items}}'))
    + para(run('{{address}}'))
    + '<w:sectPr/></w:body></w:document>');
  zip.file('word/footer1.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:ftr ${W}>${para(run('Made {{date}}'))}</w:ftr>`);
  return zip.generateAsync({ type: 'nodebuffer' });
}
const docx = await makeDocx();
const wordData = { client: { name: 'דנה כהן' }, notes: ['first', 'second'], items: [{ desc: 'A & B', price: '<5' }, { desc: 'C', price: '7' }], address: 'Herzl 1\nTel Aviv', date: '2026-12-23' };
const partOf = async (buf, name) => (await JSZip.loadAsync(buf)).file(name).async('string');

await check('a Word template\'s fields are read from its body and its footer, marks Word split included', async () => {
  const { fields } = await T.templateFields('word', { bytes: docx });
  const names = fields.map((f) => f.name);
  for (const n of ['client.name', 'notes', 'items', 'address', 'date']) assert.ok(names.includes(n), `${n} in ${names}`);
  assert.deepEqual(fields.find((f) => f.name === 'items').fields.map((f) => f.name), ['desc', 'price']);
});

await check('Word: split marks, repeated paragraphs and table rows, escaping, line breaks, the footer', async () => {
  const out = await T.fillDocx(docx, wordData);
  const text = await T.docxText(out);
  assert.ok(text.includes('לכבוד דנה כהן'), text);
  assert.ok(text.includes('- first') && text.includes('- second'), text);
  assert.ok(text.includes('A & B') && text.includes('<5') && text.includes('Made 2026-12-23'), text);
  assert.ok(!text.includes('{{') && !text.includes('No items'), text);
  const body = await partOf(out, 'word/document.xml');
  assert.equal((body.match(/<w:tr>/g) || []).length, 3, 'the header row and one per item');
  assert.match(body, /A &amp; B/);
  assert.match(body, /&lt;5/);
  assert.match(body, /Herzl 1<\/w:t><w:br\/><w:t[^>]*>Tel Aviv/);
  assert.ok(!/<w:p>\s*<\/w:p>/.test(body) && !body.includes('{{#notes}}'), 'a paragraph that held only its mark is gone');
});

await check('Word: an empty list leaves the header row, and the empty case shows', async () => {
  const out = await T.fillDocx(docx, { ...wordData, items: [], notes: [] });
  const text = await T.docxText(out);
  assert.ok(text.includes('No items') && !text.includes('- '), text);
  assert.equal(((await partOf(out, 'word/document.xml')).match(/<w:tr>/g) || []).length, 1);
});

await check('a file that is not a .docx is said plainly', async () => {
  await rejects(T.fillDocx(Buffer.from('hello'), {}), /not a Word file/);
  assert.throws(() => D.fileBytes(Buffer.from('%PDF-1.4').toString('base64'), 'word'), /not a Word file.*\.docx/);
  assert.throws(() => D.fileBytes('***', 'excel'), /base64/);
});

/* ─────────────────── Excel ─────────────────── */

const X = 'xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"';
async function makeXlsx() {
  const zip = new JSZip();
  zip.file('[Content_Types].xml', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/sharedStrings.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml"/><Override PartName="/xl/calcChain.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.calcChain+xml"/></Types>');
  zip.file('_rels/.rels', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>');
  zip.file('xl/workbook.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook ${X} xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Quote" sheetId="1" r:id="rId1"/></sheets><calcPr calcId="191029"/></workbook>`);
  zip.file('xl/_rels/workbook.xml.rels', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/sharedStrings" Target="sharedStrings.xml"/><Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/calcChain" Target="calcChain.xml"/></Relationships>');
  const strings = ['Quote for {{client}}', 'Item', '{{#items}}{{desc}}', '{{qty}}', '{{price}}', '{{/items}}', 'Total', 'Thanks {{client}}', 'Item'];
  zip.file('xl/sharedStrings.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><sst ${X} count="${strings.length}" uniqueCount="${strings.length}">${strings.map((s) => `<si><t>${s}</t></si>`).join('')}</sst>`);
  const s = (ref, i) => `<c r="${ref}" t="s"><v>${i}</v></c>`;
  zip.file('xl/worksheets/sheet1.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet ${X}><dimension ref="A1:E7"/><sheetData>`
    + `<row r="1">${s('A1', 0)}</row>`
    + `<row r="3">${s('A3', 1)}</row>`
    + `<row r="4">${s('A4', 2)}${s('B4', 3)}${s('C4', 4)}<c r="D4"><f>B4*C4</f></c>${s('E4', 5)}</row>`
    + `<row r="5">${s('C5', 6)}<c r="D5"><f>SUM(D4:D4)</f></c></row>`
    + `<row r="7">${s('A7', 7)}</row>`
    + '</sheetData><mergeCells count="1"><mergeCell ref="A7:C7"/></mergeCells></worksheet>');
  zip.file('xl/calcChain.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><calcChain ${X}><c r="D4" i="1"/><c r="D5" i="1"/></calcChain>`);
  return zip.generateAsync({ type: 'nodebuffer' });
}
const xlsx = await makeXlsx();
function cells(xml) {
  const out = {};
  for (const m of xml.matchAll(/<c r="([A-Z]+\d+)"([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
    const inner = m[3] || '';
    const t = (/\st="([^"]*)"/.exec(m[2]) || [])[1] || '';
    out[m[1]] = { t, v: (/<v>([^<]*)<\/v>/.exec(inner) || [])[1], f: (/<f>([^<]*)<\/f>/.exec(inner) || [])[1], text: [...inner.matchAll(/<t[^>]*>([^<]*)<\/t>/g)].map((x) => x[1]).join('') };
  }
  return out;
}
const xlData = { client: 'Dana', items: [{ desc: 'Desk', qty: 2, price: 300 }, { desc: 'Chair & arm', qty: 4, price: 150 }, { desc: 'Lamp', qty: 1, price: 240 }] };

await check('an Excel template\'s fields are read from its cells', async () => {
  const { fields } = await T.templateFields('excel', { bytes: xlsx });
  assert.deepEqual(fields.map((f) => f.name), ['client', 'items']);
  assert.deepEqual(fields[1].fields.map((f) => f.name), ['desc', 'qty', 'price']);
});

await check('Excel: rows repeat with their formulas, the sum grows, numbers stay numbers, merged cells move', async () => {
  const out = await T.fillXlsx(xlsx, xlData);
  const zip = await JSZip.loadAsync(out);
  const c = cells(await zip.file('xl/worksheets/sheet1.xml').async('string'));
  assert.equal(c.A1.text, 'Quote for Dana');
  assert.deepEqual([c.A4.text, c.A5.text, c.A6.text], ['Desk', 'Chair &amp; arm', 'Lamp']);
  assert.deepEqual([c.B4.v, c.C5.v, c.B6.v], ['2', '150', '1']);
  assert.ok(!['s', 'inlineStr', 'str'].includes(c.B4.t), `qty is a number cell (t="${c.B4.t}")`);
  assert.deepEqual([c.D4.f, c.D5.f, c.D6.f], ['B4*C4', 'B5*C5', 'B6*C6']);
  assert.equal(c.D7.f, 'SUM(D4:D6)');
  assert.ok(!c.E4 || (!c.E4.text && !c.E4.v), 'the closing mark\'s cell is left empty');
  assert.equal(c.A9.text, 'Thanks Dana');
  const sheet = await zip.file('xl/worksheets/sheet1.xml').async('string');
  assert.match(sheet, /<mergeCell ref="A9:C9"\/>/);
  assert.match(sheet, /<dimension ref="A1:E9"\/>/);
  assert.match(await zip.file('xl/workbook.xml').async('string'), /<calcPr calcId="191029" fullCalcOnLoad="1"\/>/);
  assert.equal(zip.file('xl/calcChain.xml'), null, 'the old order of calculation is dropped');
  assert.ok(!/calcChain/.test(await zip.file('[Content_Types].xml').async('string')) && !/calcChain/.test(await zip.file('xl/_rels/workbook.xml.rels').async('string')));
  assert.match(await zip.file('xl/sharedStrings.xml').async('string'), /Quote for \{\{client\}\}/, 'a shared string is left for whoever else uses it');
});

await check('Excel: an empty list leaves no rows, and the sum points at no row of its own', async () => {
  const c = cells(await (await JSZip.loadAsync(await T.fillXlsx(xlsx, { client: 'Dana', items: [] }))).file('xl/worksheets/sheet1.xml').async('string'));
  assert.deepEqual([c.C4.t, c.C4.v], ['s', '6'], 'the Total row moved up to row 4');
  assert.equal(c.D4.f, 'SUM(D3:D3)', 'not circular');
  assert.ok(!c.A5 && !c.B4, 'no item rows');
});

/* ─────────────────── the step ─────────────────── */

await check('the step sends the values (from an object and one by one) to the document function, with the internal secret', async () => {
  const asked = [];
  const fetch = async (url, init) => {
    asked.push({ url, secret: init.headers['X-Internal-Secret'], body: JSON.parse(init.body) });
    return { status: 200, json: async () => ({ name: 'Quote 7.pdf', mime: 'application/pdf', size: 1234, data: 'JVBERi0=', id: 'f1', kind: 'pdf' }) };
  };
  const { output, port } = await CONNECTED_RUNNERS.document({
    template: ' Quote ', fileName: 'Quote 7',
    from: '{"client":{"city":"TLV"},"total":"10"}',
    fields: [{ key: 'client.name', value: 'Dana' }, { key: 'items', value: [{ desc: 'a' }] }, { key: '__proto__.polluted', value: 1 }],
  }, { baseUrl: 'https://app.test/', orgId: 'o1', fetch });
  assert.equal(port, 'out');
  assert.equal(asked[0].url, 'https://app.test/api/automation-document');
  assert.equal(asked[0].secret, internalSecret());
  assert.deepEqual(asked[0].body, { orgId: 'o1', template: 'Quote', data: { client: { city: 'TLV', name: 'Dana' }, total: '10', items: [{ desc: 'a' }] }, fileName: 'Quote 7', keep: true });
  assert.equal({}.polluted, undefined);
  assert.deepEqual(output.file, { name: 'Quote 7.pdf', mime: 'application/pdf', data: 'JVBERi0=' });
  const link = new URL(output.link);
  assert.equal(link.origin + link.pathname, 'https://app.test/api/doc-templates');
  assert.ok(D.documentLinkValid(link.searchParams.get('file'), link.searchParams.get('exp'), link.searchParams.get('sig')));
});

await check('a large document goes on as its link only; a failure is said in its words', async () => {
  const big = async () => ({ status: 200, json: async () => ({ name: 'r.xlsx', mime: D.DOC_MIME.excel, size: D.DOC_LIMITS.inlineBytes + 1, data: 'x', id: 'f2', kind: 'excel' }) });
  const { output } = await CONNECTED_RUNNERS.document({ template: 'R' }, { baseUrl: 'https://app.test', orgId: 'o1', fetch: big });
  assert.equal(output.file.data, undefined);
  assert.match(output.file.link, /file=f2/);
  const { mailFiles } = await import(`${ROOT}/api/_mail.js`);
  assert.throws(() => mailFiles(output.file), /too large to attach here: put its link/);
  const bad = async () => ({ status: 200, json: async () => ({ error: 'there is no document template named "R"' }) });
  await rejects(CONNECTED_RUNNERS.document({ template: 'R' }, { baseUrl: 'https://app.test', orgId: 'o1', fetch: bad }), /no document template named "R"/);
});

await check('a document link is signed, runs out after 30 days, and cannot be changed', () => {
  const link = new URL(D.documentLink('https://app.test', 'f9'));
  const [id, exp, sig] = ['file', 'exp', 'sig'].map((k) => link.searchParams.get(k));
  assert.ok(D.documentLinkValid(id, exp, sig));
  assert.ok(Number(exp) * 1000 - Date.now() > 29 * 86400e3);
  assert.equal(D.documentLinkValid('f8', exp, sig), false);
  assert.equal(D.documentLinkValid(id, String(Number(exp) + 1), sig), false);
  assert.equal(D.documentLinkValid(id, exp, `${sig.slice(0, -1)}A`), false);
  assert.equal(D.documentLinkValid(id, exp, sig, Number(exp) * 1000 + 1000), false, 'expired');
});

await check('a file name keeps to what a file may be called, with its extension', () => {
  assert.equal(D.documentName('Quote / 7: "x"', 'T', 'word'), 'Quote 7 x .docx'.replace(' .', '.'));
  assert.equal(D.documentName('', 'הצעת מחיר', 'pdf'), 'הצעת מחיר.pdf');
  assert.equal(D.documentName('report.XLSX', 'T', 'excel'), 'report.XLSX');
});

/* ─────────────────── the functions ─────────────────── */

const fakeRes = () => ({
  statusCode: 200, headers: {},
  status(c) { this.statusCode = c; return this; }, json(v) { this.payload = v; return this; },
  send(v) { this.payload = v; return this; }, end() { return this; },
  setHeader(k, v) { this.headers[k.toLowerCase()] = v; },
});
const { default: documentFn } = await import(`${ROOT}/api/automation-document.js`);
const callFn = async (method, headers, body) => { const res = fakeRes(); await documentFn({ method, headers, body }, res); return res; };

await check('the document function answers only an internal call', async () => {
  assert.equal((await callFn('POST', {}, {})).statusCode, 401);
  assert.equal((await callFn('POST', { 'x-internal-secret': 'guess' }, {})).statusCode, 401);
  assert.equal((await callFn('GET', { 'x-internal-secret': internalSecret() })).statusCode, 405);
});

const S = { 'x-internal-secret': internalSecret() };
db.templates.push({ id: 'dt_word', org_id: 'o1', name: 'Letter', kind: 'word', description: '', html: '', file_name: 'letter.docx', file_data: docx.toString('base64'), size: docx.length, fields: [], created_at: new Date(), updated_at: new Date() });

await check('it fills a saved template by name, keeps it when asked, and finds none of another organization\'s', async () => {
  const res = await callFn('POST', S, { orgId: 'o1', template: 'letter', data: wordData, fileName: 'For Dana', keep: true });
  assert.equal(res.payload.error, undefined, res.payload.error);
  assert.equal(res.payload.name, 'For Dana.docx');
  assert.equal(res.payload.mime, D.DOC_MIME.word);
  assert.ok((await T.docxText(Buffer.from(res.payload.data, 'base64'))).includes('לכבוד דנה כהן'));
  assert.ok(db.files.some((f) => f.id === res.payload.id && f.org_id === 'o1'));
  const other = await callFn('POST', S, { orgId: 'o2', template: 'Letter', data: {} });
  assert.match(other.payload.error, /no document template named "Letter"/);
});

const { default: templatesFn } = await import(`${ROOT}/api/doc-templates.js`);
await check('the templates screen needs a sign-in; a kept document is reached only by its signed link', async () => {
  let res = fakeRes();
  await templatesFn({ method: 'GET', headers: {}, query: {} }, res);
  assert.equal(res.statusCode, 401);
  const kept = db.files[db.files.length - 1];
  const link = new URL(D.documentLink('https://app.test', kept.id));
  const q = Object.fromEntries(link.searchParams);
  res = fakeRes();
  await templatesFn({ method: 'GET', headers: {}, query: { ...q, sig: 'nope' } }, res);
  assert.equal(res.statusCode, 404);
  res = fakeRes();
  await templatesFn({ method: 'GET', headers: {}, query: q }, res);
  assert.equal(res.statusCode, 200);
  assert.equal(res.headers['content-type'], D.DOC_MIME.word);
  assert.match(res.headers['content-disposition'], /^attachment; filename="For Dana\.docx"/);
  assert.equal(res.headers['x-content-type-options'], 'nosniff');
  assert.match(res.headers['content-security-policy'], /sandbox/);
  assert.equal(Buffer.compare(res.payload, Buffer.from(kept.data, 'base64')), 0);
});

await check('Chromium is loaded by the browser files alone, and the PDF printer by the document function alone', () => {
  const files = fs.readdirSync(`${ROOT}/api`, { recursive: true }).filter((f) => /\.(m?js)$/.test(f)).map(String);
  const loads = files.filter((f) => /['"]@sparticuz\/chromium['"]|['"]playwright-core['"]/.test(fs.readFileSync(`${ROOT}/api/${f}`, 'utf8'))).sort();
  assert.deepEqual(loads, ['_browserRun.js', '_docPdf.js', 'scrape_browser.js']);
  const users = files.filter((f) => /(from|import\()\s*['"]\.\/_docPdf\.js['"]/.test(fs.readFileSync(`${ROOT}/api/${f}`, 'utf8')));
  assert.deepEqual(users, ['automation-document.js']);
  const pdfSrc = fs.readFileSync(`${ROOT}/api/_docPdf.js`, 'utf8');
  assert.match(pdfSrc, /browserArgs\(chromium\.args\)/);
  assert.match(pdfSrc, /await addFonts\(\)/);
  assert.match(pdfSrc, /javaScriptEnabled: false/);
  const vercel = JSON.parse(fs.readFileSync(`${ROOT}/vercel.json`, 'utf8'));
  assert.equal(vercel.functions['api/automation-document.js'].includeFiles, 'fonts/**');
  assert.ok(vercel.functions['api/automation-document.js'].maxDuration >= 90, 'longer than the step waits (85 s)');
  assert.ok(Object.keys(vercel.functions).length <= 50, 'no more function patterns than Vercel builds');
});

/* ─────────────────── over MCP ─────────────────── */

const { toolByName, toolContext } = await import(`${ROOT}/api/_mcpTools.js`);
const { platformApi } = await import(`${ROOT}/api/_mcpDispatch.js`);
const { platformNeedsApproval } = await import(`${ROOT}/api/_psaReach.js`);
const mreq = { headers: { host: 'platform.test' } };
const ask = (id, name, args = {}) => toolByName.get(name).run(toolContext({ api: platformApi({ userId: id, req: mreq }), user: { userId: id, username: people[id].username, viaToken: true }, req: mreq }), args).catch((e) => `ERR ${e.message}`);
/* The platform calling its own document function, in this process. */
const realFetch = globalThis.fetch;
globalThis.fetch = async (url, init) => {
  if (String(url) !== 'https://platform.test/api/automation-document') return realFetch(url, init);
  const res = await callFn('POST', Object.fromEntries(Object.entries(init.headers).map(([k, v]) => [k.toLowerCase(), v])), JSON.parse(init.body));
  return { status: res.statusCode, json: async () => res.payload };
};

await check('an AI makes a Word template, lists it, reads it, tries it and deletes it', async () => {
  let r = await ask('a', 'save_document_template', { name: 'Offer', kind: 'word', description: 'An offer letter', file_base64: docx.toString('base64'), file_name: 'offer.docx' });
  assert.match(r, /Created the Word template "Offer"\. It asks for: .*items\[\] \(desc, price\)/);
  r = await ask('a', 'list_document_templates');
  assert.match(r, /"name": "Offer"/);
  r = await ask('a', 'get_document_template', { template: 'offer' });
  assert.ok(/"kind": "word"/.test(r) && !r.includes(docx.toString('base64').slice(0, 40)), 'the file only when asked');
  r = await ask('a', 'try_document_template', { template: 'Offer', values: wordData });
  const link = (/Download it: (\S+)/.exec(r) || [])[1];
  assert.ok(link && link.startsWith('https://platform.test/api/doc-templates?'), r);
  const q = Object.fromEntries(new URL(link).searchParams);
  assert.ok(D.documentLinkValid(q.file, q.exp, q.sig));
  r = await ask('a', 'try_document_template', { template: 'Offer' });
  assert.match(r, /with example values/);
  r = await ask('a', 'delete_document_template', { template: 'Offer' });
  assert.match(r, /Deleted the document template "Offer"/);
  assert.ok(!db.templates.some((t) => t.name === 'Offer'));
});

await check('a PDF template is a page; a mark left open is refused when it is saved', async () => {
  let r = await ask('a', 'save_document_template', { name: 'Invoice', kind: 'pdf', html: '<html dir="rtl"><body><h1>{{client}}</h1>{{#rows}}<p>{{x}}</p>{{/rows}}</body></html>' });
  assert.match(r, /Created the PDF template "Invoice"\. It asks for: client, rows\[\] \(x\)/);
  r = await ask('a', 'save_document_template', { template: 'Invoice', html: '<p>{{#rows}}</p>' });
  assert.match(r, /^ERR .*rows/);
  r = await ask('a', 'save_document_template', { name: 'invoice', kind: 'pdf', html: '<p>x</p>' });
  assert.match(r, /^ERR .*already/);
});

await check('a member who only views reads the templates but cannot change them; another organization sees none', async () => {
  assert.match(await ask('v', 'list_document_templates'), /Invoice/);
  assert.match(await ask('v', 'save_document_template', { name: 'Mine', kind: 'pdf', html: '<p>x</p>' }), /^ERR .*(admin|edit)/);
  assert.match(await ask('v', 'delete_document_template', { template: 'Invoice' }), /^ERR .*(admin|edit)/);
  assert.match(await ask('x', 'list_document_templates'), /no document templates yet/);
  assert.ok(platformNeedsApproval(toolByName.get('save_document_template')), 'a personal agent asks first: a change is live at once');
  assert.ok(platformNeedsApproval(toolByName.get('delete_document_template')));
  assert.ok(!platformNeedsApproval(toolByName.get('try_document_template')));
});
globalThis.fetch = realFetch;

/* ─────────────────── a real Chrome ─────────────────── */

const CHROME = process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
let realBrowser = false;
if (!fs.existsSync(CHROME)) {
  console.log('– the real-browser checks are skipped: no Chrome at', CHROME, '(set CHROME_PATH)');
} else {
  realBrowser = true;
  const { chromium } = await import('playwright-core');
  const { htmlToPdf } = await import(`${ROOT}/api/_docPdf.js`);
  /* What each frame of the page held when it was printed. */
  let frames = [];
  const launch = async () => {
    const browser = await chromium.launch({ executablePath: CHROME });
    const newContext = browser.newContext.bind(browser);
    browser.newContext = async (o) => {
      const context = await newContext(o);
      const newPage = context.newPage.bind(context);
      context.newPage = async () => {
        const page = await newPage();
        const pdf = page.pdf.bind(page);
        page.pdf = async (opts) => {
          frames = [];
          /* A frame Chrome would not load never answers: wait a little for each. */
          for (const f of page.frames()) {
            frames.push(await Promise.race([
              f.evaluate(() => (document.documentElement ? document.documentElement.innerText : '')).catch(() => ''),
              new Promise((r) => setTimeout(() => r(''), 1500)),
            ]));
          }
          return pdf(opts);
        };
        return page;
      };
      return context;
    };
    return browser;
  };

  const reached = [];
  const inside = http.createServer((q, s) => { reached.push(q.url); s.end('INSIDE'); });
  await new Promise((r) => inside.listen(0, '127.0.0.1', r));
  const INSIDE_AT = `http://127.0.0.1:${inside.address().port}`;
  const PUBLIC = 'http://93.184.216.34';
  const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
  netGuardTesting.transport = async (url) => {
    const u = new URL(url);
    if (u.pathname === '/logo.png') return new Response(PNG, { status: 200, headers: { 'content-type': 'image/png' } });
    if (u.pathname === '/to-inside') return new Response('', { status: 302, headers: { location: `${INSIDE_AT}/secret` } });
    return new Response('nope', { status: 404 });
  };
  const secretFile = fs.mkdtempSync(`${os.tmpdir()}/doc-probe-`) + '/secret.txt';
  fs.writeFileSync(secretFile, 'TOP-SECRET-FILE-CONTENT');

  await check('a Hebrew page, filled, becomes a one-page A4 PDF with a picture from a public address', async () => {
    const page = '<!doctype html><html dir="rtl" lang="he"><head><meta charset="utf-8"><style>h1{color:#c60}</style></head><body><img src="' + PUBLIC + '/logo.png" width=40><h1>הצעת מחיר ל{{client}}</h1><table>{{#items}}<tr><td>{{desc}}</td><td>{{price}}</td></tr>{{/items}}</table><script>document.body.innerHTML = "SCRIPT RAN"</script></body></html>';
    const pdf = Buffer.from(await htmlToPdf(T.fillHtml(page, { client: 'דנה', items: [{ desc: 'שולחן', price: '300 ₪' }] }), { launch }));
    assert.equal(pdf.subarray(0, 5).toString(), '%PDF-');
    assert.equal((pdf.toString('latin1').match(/\/Type\s*\/Page[^s]/g) || []).length, 1);
    assert.match(pdf.toString('latin1'), /\/MediaBox\s*\[\s*0 0 59[45]\.\d+ 841\.\d+\s*\]/, 'A4');
    assert.ok(frames[0].includes('הצעת מחיר לדנה') && frames[0].includes('שולחן'), frames[0]);
    assert.ok(!frames[0].includes('SCRIPT RAN'), 'the page runs no scripts');
  });

  await check('a page that reaches inside the platform\'s network, or a file on the server, is refused and gets nothing', async () => {
    for (const html of [
      `<img src="${INSIDE_AT}/pixel"><p>x</p>`,
      `<link rel="stylesheet" href="${PUBLIC}/to-inside"><p>x</p>`,
      `<iframe src="${INSIDE_AT}/frame"></iframe>`,
      `<iframe src="file://${secretFile}"></iframe><object data="file://${secretFile}"></object>`,
      `<meta http-equiv="refresh" content="0;url=file://${secretFile}"><p>x</p>`,
      `<link rel="stylesheet" href="file://${secretFile}"><p>x</p>`,
    ]) {
      frames = [];
      let refused = false;
      try { await htmlToPdf(html, { launch }); } catch (err) { assert.match(err.message, /may not/); refused = true; }
      assert.ok(refused || !frames.join('\n').includes('TOP-SECRET'), `nothing of the file in ${html}`);
      if (html.includes(INSIDE_AT) || html.includes('to-inside')) assert.ok(refused, `refused: ${html}`);
    }
    assert.deepEqual(reached, [], 'the server inside was never reached');
  });

  netGuardTesting.transport = null;
  inside.close();
}

console.log(`${process.exitCode ? '✗' : '✓'} Document templates: ${passed} passed${realBrowser ? '' : ', real browser skipped'}`);
process.exit(process.exitCode || 0);

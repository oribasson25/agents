/**
 * Documents from the organization's own templates (api/_docTemplates.js keeps
 * them): a Word file, an Excel file, or a page designed in the app (HTML that
 * api/_docPdf.js prints to PDF). One way of writing, in all three:
 *
 *   {{name}}                 a value; {{client.name}} one inside another,
 *                            {{items[0].price}} one in a list
 *   {{#items}} … {{/items}}  repeated for each item of a list. In Word and
 *                            Excel, whole table rows when the two marks are
 *                            in table rows (the first cell and the last);
 *                            whole paragraphs when they are in different
 *                            paragraphs (a paragraph holding only the mark
 *                            goes away). Inside, {{name}} is the item's own,
 *                            {{.}} the item itself. A value that is not a list
 *                            shows what is between once when it is there, and
 *                            nothing when it is empty, 0 or false.
 *   {{^items}} … {{/items}}  shown only when the list is empty (or not there)
 *   {{{html}}}               (a PDF's page only) a value put in as HTML
 *
 * In Excel, a cell that is one {{name}} and gets a number keeps it a number,
 * so sums and formats still work; formulas below repeated rows, and ranges
 * over them, move and grow with them.
 *
 * Pure: no database, no browser. jszip reads and writes the Office files.
 */
import JSZip from 'jszip';

export const MAX_ITEMS = 2000;
const fail = (message) => Object.assign(new Error(message), { status: 400 });
const has = (o, k) => o !== null && typeof o === 'object' && Object.prototype.hasOwnProperty.call(o, k);

/* ─────────────────── values ─────────────────── */

function parsePath(path) {
  const out = [];
  const re = /([^.[\]]+)|\[(\d+)\]/g;
  let m;
  while ((m = re.exec(String(path)))) out.push(m[2] !== undefined ? Number(m[2]) : m[1].trim());
  return out;
}

/** A name's value: the innermost item that has it, then the ones around it, then the data. */
export function valueOf(stack, name) {
  const n = String(name).trim();
  if (n === '.' || n === 'this') return stack[stack.length - 1];
  const parts = parsePath(n);
  if (!parts.length) return undefined;
  for (let i = stack.length - 1; i >= 0; i--) {
    if (!has(stack[i], parts[0])) continue;
    let at = stack[i];
    for (const p of parts) {
      if (!has(at, p)) return undefined;
      at = at[p];
    }
    return at;
  }
  return undefined;
}

/** How a value reads in a document. */
export function asText(v) {
  if (v === undefined || v === null) return '';
  if (typeof v === 'number') return Number.isFinite(v) ? String(v) : '';
  if (typeof v === 'string') return v;
  if (typeof v === 'boolean') return v ? 'true' : 'false';
  if (Array.isArray(v)) return v.map(asText).filter((s) => s !== '').join(', ');
  if (typeof v === 'object') {
    /* A file ({ name, mime, data }) reads as its name, not its bytes. */
    if (typeof v.name === 'string' && typeof v.data === 'string') return v.name;
    return JSON.stringify(v);
  }
  return String(v);
}

/** What a section repeats over. */
function itemsOf(v) {
  if (Array.isArray(v)) return v.slice(0, MAX_ITEMS);
  if (v === undefined || v === null || v === false || v === '' || v === 0) return [];
  return [v];
}

/* ─────────────────── text (a PDF's page, an Excel cell) ─────────────────── */

const TAG = /\{\{\{\s*([^{}]+?)\s*\}\}\}|\{\{\s*([#^/]?)\s*([^{}]+?)\s*\}\}/g;

/** The marks of a template as a tree; a section left open, or closed twice, is said plainly. */
export function parseTemplate(text) {
  const root = { kids: [] };
  const stack = [root];
  const src = String(text || '');
  let last = 0;
  let m;
  TAG.lastIndex = 0;
  while ((m = TAG.exec(src))) {
    const top = stack[stack.length - 1];
    if (m.index > last) top.kids.push({ t: 'text', v: src.slice(last, m.index) });
    last = TAG.lastIndex;
    if (m[1] !== undefined) { top.kids.push({ t: 'var', name: m[1].trim(), raw: true }); continue; }
    const kind = m[2];
    const name = m[3].trim();
    if (kind === '#' || kind === '^') {
      const sec = { t: 'sec', name, inv: kind === '^', kids: [] };
      top.kids.push(sec);
      stack.push(sec);
    } else if (kind === '/') {
      if (stack.length === 1) throw fail(`{{/${name}}} closes nothing: there is no {{#${name}}} before it`);
      if (top.name !== name) throw fail(`{{/${name}}} comes before {{/${top.name}}}: close {{#${top.name}}} first`);
      stack.pop();
    } else {
      top.kids.push({ t: 'var', name, raw: false });
    }
  }
  if (last < src.length) stack[stack.length - 1].kids.push({ t: 'text', v: src.slice(last) });
  if (stack.length > 1) {
    const open = stack[stack.length - 1];
    throw fail(`{{${open.inv ? '^' : '#'}${open.name}}} is not closed: end it with {{/${open.name}}}`);
  }
  return root.kids;
}

function renderNodes(nodes, stack, esc) {
  let out = '';
  for (const n of nodes) {
    if (n.t === 'text') out += n.v;
    else if (n.t === 'var') { const s = asText(valueOf(stack, n.name)); out += n.raw ? s : esc(s); }
    else {
      const items = itemsOf(valueOf(stack, n.name));
      if (n.inv) { if (!items.length) out += renderNodes(n.kids, stack, esc); }
      else for (const it of items) out += renderNodes(n.kids, [...stack, it], esc);
    }
  }
  return out;
}

const escHtml = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');

/** Text with its marks filled; `esc` makes a value safe where it goes. */
export const fillText = (text, data, esc = (s) => s) => renderNodes(parseTemplate(text), Array.isArray(data) ? data : [data], esc);

/*
 * A table row whose first cell opens a list and whose last cell closes it
 * (<tr><td>{{#items}}{{desc}}</td><td>{{price}}{{/items}}</td></tr>, the way
 * a Word template has it) repeats as a whole row. Marks inside one cell stay
 * there: they repeat inside the cell.
 */
const ROW_MARKS = /(<tr\b[^>]*>)(\s*<t[dh]\b[^>]*>\s*)\{\{\s*([#^])\s*([^{}]+?)\s*\}\}((?:(?!<\/?tr\b)[\s\S])*?)\{\{\s*\/\s*([^{}]+?)\s*\}\}(\s*<\/t[dh]>\s*<\/tr>)/gi;
/** For the probe: the editor's preview (agentforge.html) uses this same pattern. */
export const ROW_MARKS_SOURCE = ROW_MARKS.source;
export function liftRowMarks(html) {
  return String(html || '').replace(ROW_MARKS, (all, tr, cellOpen, sign, name, inner, closeName, end) => (
    name.trim() === closeName.trim() && /<\/t[dh]>/i.test(inner) ? `{{${sign}${name.trim()}}}${tr}${cellOpen}${inner}${end}{{/${name.trim()}}}` : all));
}

/** A PDF's page (HTML) with its marks filled: values escaped, {{{ }}} as written. */
export const fillHtml = (html, data) => fillText(liftRowMarks(html), data, escHtml);

/**
 * The values a template asks for, for the step's form and a sample:
 * [{ name, list: false } | { name, list: true, fields: [...] }].
 */
export function fieldsOfText(text) {
  const out = [];
  const add = (into, name, list) => {
    let f = into.find((x) => x.name === name);
    if (!f) { f = list ? { name, list: true, fields: [] } : { name, list: false }; into.push(f); }
    else if (list && !f.list) { f.list = true; f.fields = f.fields || []; }
    return f;
  };
  const walk = (nodes, into) => {
    for (const n of nodes) {
      if (n.t === 'var') { if (n.name !== '.' && n.name !== 'this') add(into, n.name, false); }
      else if (n.t === 'sec') walk(n.kids, add(into, n.name, true).fields || []);
    }
  };
  walk(parseTemplate(text), out);
  return out.slice(0, 200);
}

/** Example values for a template's fields, to try it with. */
export function sampleFor(fields) {
  const one = (f) => (f.list ? [Object.fromEntries((f.fields || []).map((x) => [x.name, x.list ? one(x) : `${x.name} 1`])), Object.fromEntries((f.fields || []).map((x) => [x.name, x.list ? one(x) : `${x.name} 2`]))] : `${f.name}`);
  return Object.fromEntries((fields || []).map((f) => [f.name.split('.')[0], f.name.includes('.') ? nested(f.name) : one(f)]));
  function nested(name) {
    const parts = name.split('.');
    let o = name;
    for (let i = parts.length - 1; i >= 1; i--) o = { [parts[i]]: o };
    return o;
  }
}

/* ─────────────────── XML ─────────────────── */

const unxml = (s) => String(s).replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'")
  .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d))).replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16))).replace(/&amp;/g, '&');
/* Text for XML: escaped, and without the control characters XML 1.0 forbids. */
const xmlText = (s) => String(s)
  .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g, '')
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const reEsc = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Where the element `tag` that holds `pos` starts and ends ({ start, end },
 * the innermost one), or null. Self-closing ones (<w:p/>) hold nothing.
 */
function enclosing(xml, pos, tag) {
  const re = new RegExp(`<${reEsc(tag)}(?=[\\s>/])[^>]*>|</${reEsc(tag)}>`, 'g');
  const open = [];
  let m;
  while ((m = re.exec(xml)) && m.index < pos) {
    if (m[0][1] === '/') open.pop();
    else if (!m[0].endsWith('/>')) open.push(m.index);
  }
  if (!open.length) return null;
  const start = open[open.length - 1];
  re.lastIndex = pos;
  let depth = 1;
  while ((m = re.exec(xml))) {
    if (m[0][1] === '/') { if (--depth === 0) return { start, end: m.index + m[0].length }; }
    else if (!m[0].endsWith('/>')) depth++;
  }
  return null;
}

/* ─────────────────── Word ─────────────────── */

const WORD_PARTS = /^word\/(document|header\d*|footer\d*|footnotes|endnotes)\.xml$/;
const W_T = /(<w:t(?:\s[^>]*)?>)([^<]*)(<\/w:t>)/g;
const W_P = /<w:p(?=[\s>])[^>]*>[\s\S]*?<\/w:p>/g;

/** A Word part's text, a line for each paragraph (marks split over runs read whole). */
export function wordText(xml) {
  const lines = [];
  for (const p of String(xml).match(W_P) || []) {
    let line = '';
    for (const m of p.matchAll(W_T)) line += unxml(m[2]);
    lines.push(line);
  }
  return lines.join('\n');
}

const preserve = (open) => (/xml:space=/.test(open) ? open : open.replace(/^<w:t/, '<w:t xml:space="preserve"'));

/**
 * Word splits text into runs where it likes (spelling, a change of style
 * mid-word), so "{{name}}" may be "{{na" + "me}}". Each mark is gathered into
 * the run where it starts; the runs keep their own formatting.
 */
function mergeRuns(xml) {
  return xml.replace(W_P, (p) => {
    const nodes = [];
    for (const m of p.matchAll(W_T)) nodes.push({ at: m.index, len: m[0].length, open: m[1], text: unxml(m[2]) });
    if (!nodes.length) return p;
    const full = nodes.map((n) => n.text).join('');
    if (!full.includes('{{')) return p;
    const starts = [];
    let pos = 0;
    for (const n of nodes) { starts.push(pos); pos += n.text.length; }
    const nodeAt = (i) => { let k = 0; while (k + 1 < nodes.length && starts[k + 1] <= i) k++; return k; };
    const texts = nodes.map((n) => n.text);
    let changed = false;
    const tags = [...full.matchAll(/\{\{\{?[^{}]*\}?\}\}/g)].reverse();
    for (const t of tags) {
      const s = t.index;
      const e = t.index + t[0].length;
      const a = nodeAt(s);
      const b = nodeAt(e - 1);
      if (a === b) continue;
      changed = true;
      texts[a] = texts[a].slice(0, s - starts[a]) + t[0];
      for (let k = a + 1; k < b; k++) texts[k] = '';
      texts[b] = texts[b].slice(e - starts[b]);
    }
    if (!changed) return p;
    let out = '';
    let last = 0;
    nodes.forEach((n, k) => {
      out += p.slice(last, n.at) + preserve(n.open) + xmlText(texts[k]) + '</w:t>';
      last = n.at + n.len;
    });
    return out + p.slice(last);
  });
}

/** Plain marks in Word XML (each inside one run now), with values; a line break in a value is a break. */
function wordVars(xml, stack) {
  return xml.replace(/\{\{\{?\s*([#^/]?)\s*([^{}]*?)\s*\}?\}\}/g, (whole, kind, name) => {
    const n = unxml(name);
    if (kind === '/') throw fail(`{{/${n}}} closes nothing: there is no {{#${n}}} before it`);
    if (kind) return whole; /* cannot happen: sections are taken first */
    const text = asText(valueOf(stack, n));
    return xmlText(text).split(/\r\n|\r|\n/).join('</w:t><w:br/><w:t xml:space="preserve">');
  }).replace(/<w:t>(?=[^<]*(?:<\/w:t><w:br\/>))/g, '<w:t xml:space="preserve">');
}

const SECTION_OPEN = /\{\{\s*([#^])\s*([^{}]+?)\s*\}\}/;

function paraText(xml, at) {
  let s = '';
  for (const m of xml.slice(at.start, at.end).matchAll(W_T)) s += unxml(m[2]);
  return s.trim();
}

function renderWord(xml, stack, depth = 0) {
  if (depth > 20) throw fail('Sections inside sections go more than 20 deep');
  const m = SECTION_OPEN.exec(xml);
  if (!m) return wordVars(xml, stack);
  const name = unxml(m[2].trim());
  const inv = m[1] === '^';
  const openStart = m.index;
  const openEnd = m.index + m[0].length;
  const re = new RegExp(`\\{\\{\\s*([#^/])\\s*${reEsc(m[2].trim())}\\s*\\}\\}`, 'g');
  re.lastIndex = openEnd;
  let level = 1;
  let close = null;
  let mm;
  while ((mm = re.exec(xml))) {
    if (mm[1] === '/') { if (--level === 0) { close = mm; break; } }
    else level++;
  }
  if (!close) throw fail(`{{${m[1]}${name}}} is not closed: end it with {{/${name}}}`);
  const closeStart = close.index;
  const closeEnd = close.index + close[0].length;

  const parA = enclosing(xml, openStart, 'w:p');
  const parB = enclosing(xml, closeStart, 'w:p');
  let uStart;
  let uEnd;
  let inner;
  if (parA && parB && parA.start === parB.start) {
    /* Both marks in one paragraph: what is between them repeats, in place. */
    uStart = openStart; uEnd = closeEnd;
    inner = xml.slice(openEnd, closeStart);
  } else {
    const rowA = enclosing(xml, openStart, 'w:tr');
    const rowB = enclosing(xml, closeStart, 'w:tr');
    const tblA = enclosing(xml, openStart, 'w:tbl');
    const tblB = enclosing(xml, closeStart, 'w:tbl');
    const cellA = enclosing(xml, openStart, 'w:tc');
    const cellB = enclosing(xml, closeStart, 'w:tc');
    const sameCell = (!cellA && !cellB) || (cellA && cellB && cellA.start === cellB.start);
    if (rowA && rowB && tblA && tblB && tblA.start === tblB.start && !(cellA && cellB && cellA.start === cellB.start)) {
      /* Marks in table rows: the rows from the first to the last repeat. */
      uStart = rowA.start; uEnd = rowB.end;
      inner = xml.slice(rowA.start, openStart) + xml.slice(openEnd, closeStart) + xml.slice(closeEnd, rowB.end);
    } else if (parA && parB && sameCell) {
      /* Marks in different paragraphs: the paragraphs from the first to the
         last repeat; one that held only its mark is left out. */
      const openOnly = paraText(xml, parA) === unxml(m[0]).trim();
      const closeOnly = paraText(xml, parB) === unxml(close[0]).trim();
      uStart = parA.start; uEnd = parB.end;
      inner = (openOnly ? '' : xml.slice(parA.start, openStart))
        + xml.slice(openOnly ? parA.end : openEnd, closeOnly ? parB.start : closeStart)
        + (closeOnly ? '' : xml.slice(closeEnd, parB.end));
    } else {
      throw fail(`{{#${name}}} and {{/${name}}} must be in one paragraph, in rows of one table, or in paragraphs side by side (the same table cell, or both outside tables)`);
    }
  }
  const items = itemsOf(valueOf(stack, name));
  let body = '';
  if (inv) { if (!items.length) body = renderWord(inner, stack, depth + 1); }
  else for (const it of items) body += renderWord(inner, [...stack, it], depth + 1);
  return wordVars(xml.slice(0, uStart), stack) + body + renderWord(xml.slice(uEnd), stack, depth);
}

async function officeZip(buf, what) {
  try { return await JSZip.loadAsync(buf); }
  catch { throw fail(`This is not a ${what} file (.${what === 'Word' ? 'docx' : 'xlsx'}): it could not be opened`); }
}

/** A Word template's text, for its fields. */
export async function docxText(buf) {
  const zip = await officeZip(buf, 'Word');
  if (!zip.file('word/document.xml')) throw fail('This is not a Word file (.docx): it has no document in it');
  const parts = Object.keys(zip.files).filter((n) => WORD_PARTS.test(n)).sort((a, b) => (a === 'word/document.xml' ? -1 : b === 'word/document.xml' ? 1 : a.localeCompare(b)));
  const texts = [];
  for (const n of parts) texts.push(wordText(await zip.file(n).async('string')));
  return texts.join('\n');
}

/** A Word template filled with `data`: a .docx. */
export async function fillDocx(buf, data) {
  const zip = await officeZip(buf, 'Word');
  if (!zip.file('word/document.xml')) throw fail('This is not a Word file (.docx): it has no document in it');
  for (const n of Object.keys(zip.files)) {
    if (!WORD_PARTS.test(n)) continue;
    const xml = await zip.file(n).async('string');
    if (!wordText(xml).includes('{{')) continue;
    zip.file(n, renderWord(mergeRuns(xml), [data]));
  }
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE', mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' });
}

/* ─────────────────── Excel ─────────────────── */

const SHEET = /^xl\/worksheets\/sheet\d+\.xml$/;
const ROW = /<row\b[^>]*?(?:\/>|>[\s\S]*?<\/row>)/g;
const CELL = /<c\b[^>]*?(?:\/>|>[\s\S]*?<\/c>)/g;
const attr = (tag, name) => { const m = new RegExp(`\\s${name}="([^"]*)"`).exec(tag); return m ? m[1] : null; };
const setAttr = (tag, name, value) => (new RegExp(`\\s${name}="[^"]*"`).test(tag)
  ? tag.replace(new RegExp(`\\s${name}="[^"]*"`), ` ${name}="${value}"`)
  : tag.replace(/^<(\w+(?::\w+)?)/, `<$1 ${name}="${value}"`));
const dropAttr = (tag, name) => tag.replace(new RegExp(`\\s${name}="[^"]*"`), '');

function colNum(letters) { let n = 0; for (const ch of letters) n = n * 26 + (ch.charCodeAt(0) - 64); return n; }
function colName(n) { let s = ''; while (n > 0) { const r = (n - 1) % 26; s = String.fromCharCode(65 + r) + s; n = Math.floor((n - 1) / 26); } return s; }

/** The text of each shared string. */
function sharedStrings(xml) {
  const out = [];
  for (const si of String(xml || '').match(/<si>[\s\S]*?<\/si>|<si\/>/g) || []) {
    const clean = si.replace(/<rPh\b[\s\S]*?<\/rPh>/g, '');
    let s = '';
    for (const m of clean.matchAll(/<t(?:\s[^>]*)?>([^<]*)<\/t>/g)) s += unxml(m[1]);
    out.push(s);
  }
  return out;
}

const inlineCell = (open, text) => `${setAttr(open, 't', 'inlineStr').replace(/\/>$/, '>')}<is><t xml:space="preserve">${xmlText(text)}</t></is></c>`;

/** A cell's text: an inline string's, or a shared string's. */
function cellText(cell, shared) {
  const open = /^<c\b[^>]*>/.exec(cell)[0];
  const t = attr(open, 't');
  if (t === 's') { const v = /<v>(\d+)<\/v>/.exec(cell); return v ? shared[Number(v[1])] ?? '' : ''; }
  if (t === 'inlineStr') { let s = ''; for (const m of cell.matchAll(/<t(?:\s[^>]*)?>([^<]*)<\/t>/g)) s += unxml(m[1]); return s; }
  return '';
}

/** An Excel template's text: its cells, sheet by sheet, row by row. */
export async function xlsxText(buf) {
  const zip = await officeZip(buf, 'Excel');
  const sheets = Object.keys(zip.files).filter((n) => SHEET.test(n)).sort((a, b) => Number(a.match(/\d+/)[0]) - Number(b.match(/\d+/)[0]));
  if (!sheets.length) throw fail('This is not an Excel file (.xlsx): it has no sheets in it');
  const shared = zip.file('xl/sharedStrings.xml') ? sharedStrings(await zip.file('xl/sharedStrings.xml').async('string')) : [];
  const lines = [];
  for (const n of sheets) {
    const xml = await zip.file(n).async('string');
    for (const row of xml.match(ROW) || []) for (const cell of row.match(CELL) || []) {
      const s = cellText(cell, shared);
      if (s) lines.push(s);
    }
  }
  return lines.join('\n');
}

/* References in a formula: A1, $B$7, but not in "strings", not a function
   name (LOG10(), not on another sheet (Sheet2!A5). */
function eachRef(formula, fn) {
  return String(formula).split(/("(?:[^"]|"")*")/).map((part, i) => (i % 2 ? part : part.replace(
    /(^|[^A-Za-z0-9_.!$'\]])(\$?)([A-Z]{1,3})(\$?)(\d{1,7})(?![\d(A-Za-z_])/g,
    (whole, pre, cAbs, col, rAbs, row, off, str) => {
      const before = str.slice(0, off + pre.length);
      const isEnd = /:\s*$/.test(before);
      const after = str.slice(off + whole.length);
      const isStart = /^\s*:/.test(after);
      return pre + fn({ cAbs, col, rAbs, row: Number(row), isEnd, isStart });
    },
  ))).join('');
}

/** A shared formula's text for a cell `dr` rows and `dc` columns from where it was written. */
function moveFormula(formula, dr, dc) {
  return eachRef(formula, (r) => `${r.cAbs}${r.cAbs ? r.col : colName(Math.max(1, colNum(r.col) + dc))}${r.rAbs}${r.rAbs ? r.row : Math.max(1, r.row + dr)}`);
}

/* Excel lets cells share one formula ("the same as the cell above, moved");
   repeated rows would share it wrong, so each cell gets its own. */
function unshareFormulas(xml) {
  const masters = {};
  return xml.replace(CELL, (cell) => {
    if (!/<f\b[^>]*\bt="shared"/.test(cell)) return cell;
    const ref = attr(/^<c\b[^>]*>/.exec(cell)[0], 'r') || '';
    const pos = /^([A-Z]+)(\d+)$/.exec(ref);
    const fm = /<f\b([^>]*?)(?:\/>|>([\s\S]*?)<\/f>)/.exec(cell);
    const si = attr(`<f${fm[1]}>`, 'si');
    if (fm[2] !== undefined && fm[2] !== '' && pos) {
      masters[si] = { formula: unxml(fm[2]), row: Number(pos[2]), col: colNum(pos[1]) };
      return cell.replace(fm[0], `<f>${fm[2]}</f>`);
    }
    const master = masters[si];
    if (!master || !pos) return cell.replace(fm[0], '');
    return cell.replace(fm[0], `<f>${xmlText(moveFormula(master.formula, Number(pos[2]) - master.row, colNum(pos[1]) - master.col))}</f>`);
  });
}

/**
 * A sheet filled. Rows between {{#list}} and {{/list}} (the marks in a cell of
 * the first row and of the last) repeat for each item; the rows below move
 * down, and every reference to them with them. Answers the sheet and how its
 * rows moved (`rowAt`), for its tables.
 */
function renderSheet(xml, data) {
  const startData = xml.search(/<sheetData\b/);
  if (startData < 0) return { xml, rowAt: null };
  const openEnd = xml.indexOf('>', startData) + 1;
  if (xml[openEnd - 2] === '/') return { xml, rowAt: null };
  const endData = xml.indexOf('</sheetData>', openEnd);
  const head = xml.slice(0, openEnd);
  const body = xml.slice(openEnd, endData);
  let tail = xml.slice(endData);

  const rows = (body.match(ROW) || []).map((x) => ({ xml: x, r: Number(attr(/^<row\b[^>]*>/.exec(x)[0], 'r')) || 0 }));
  /* The row blocks: a cell that opens a list without closing it starts one. */
  const blocks = [];
  for (let i = 0; i < rows.length; i++) {
    const texts = (rows[i].xml.match(CELL) || []).map((c) => (attr(/^<c\b[^>]*>/.exec(c)[0], 't') === 'inlineStr' ? cellText(c, []) : ''));
    for (const text of texts) {
      for (const m of text.matchAll(/\{\{\s*([#^])\s*([^{}]+?)\s*\}\}/g)) {
        const name = m[2].trim();
        const closes = new RegExp(`\\{\\{\\s*/\\s*${reEsc(name)}\\s*\\}\\}`).test(text.slice(m.index));
        if (closes) continue;
        if (blocks.some((b) => i >= b.from && i <= b.to)) throw fail(`{{#${name}}} is inside the repeated rows of another list: Excel rows repeat one list at a time`);
        /* The row that closes it: this one (another cell of it) or one below. */
        let j = i;
        for (; j < rows.length; j++) {
          const has = (rows[j].xml.match(CELL) || []).some((c) => new RegExp(`\\{\\{\\s*/\\s*${reEsc(name)}\\s*\\}\\}`).test(cellText(c, [])));
          if (has) break;
        }
        if (j >= rows.length) throw fail(`{{${m[1]}${name}}} is not closed: put {{/${name}}} in the last cell of the rows to repeat`);
        const v = valueOf(data, name);
        const items = itemsOf(v);
        const count = m[1] === '^' ? (items.length ? 0 : 1) : items.length;
        blocks.push({ from: i, to: j, start: rows[i].r, end: rows[j].r, len: rows[j].r - rows[i].r + 1, count, name, inv: m[1] === '^', items });
      }
    }
  }
  blocks.sort((a, b) => a.start - b.start);
  const shiftBefore = (r) => blocks.filter((b) => b.end < r).reduce((s, b) => s + (b.count - 1) * b.len, 0);
  /* Where row `r` went, for a reference from outside the repeated rows (or from copy `k` of the block it is in). */
  const rowAt = (r, { isEnd = false, block = null, k = 0 } = {}) => {
    const b = blocks.find((x) => r >= x.start && r <= x.end);
    if (!b) return r + shiftBefore(r);
    /* Rows of an empty list are gone: what pointed at them points at the row above (a range over them sums nothing). */
    if (!b.count) return b.start + shiftBefore(b.start) - 1;
    const base = r + shiftBefore(b.start);
    if (block === b) return base + k * b.len;
    return isEnd ? base + (b.count - 1) * b.len : base;
  };
  const moveRefs = (formula, at) => eachRef(formula, (x) => `${x.cAbs}${x.col}${x.rAbs}${Math.max(1, rowAt(x.row, { isEnd: x.isEnd, block: x.rAbs ? null : at.block, k: at.k }))}`);
  const removeMarks = (text, b) => (b ? text.replace(new RegExp(`\\{\\{\\s*[#^/]\\s*${reEsc(b.name)}\\s*\\}\\}`, 'g'), '') : text);

  const renderRow = (row, stack, newR, at) => {
    let out = row.xml.replace(/^<row\b[^>]*>/, (open) => setAttr(open, 'r', String(newR)));
    out = out.replace(CELL, (cell) => {
      let open = /^<c\b[^>]*?\/?>/.exec(cell)[0];
      const ref = attr(open, 'r');
      if (ref) open = setAttr(open, 'r', ref.replace(/\d+$/, String(newR)));
      const selfClosing = open.endsWith('/>');
      let rest = selfClosing ? '' : cell.slice(/^<c\b[^>]*>/.exec(cell)[0].length);
      if (/<f\b/.test(rest)) {
        rest = rest.replace(/<f\b([^>]*)>([\s\S]*?)<\/f>/, (_, a, f) => `<f${a}>${xmlText(moveRefs(unxml(f), at))}</f>`).replace(/<v>[\s\S]*?<\/v>/, '');
        return `${open}${rest}`;
      }
      if (attr(open, 't') !== 'inlineStr') return selfClosing ? open : `${open}${rest}`;
      const text = removeMarks(cellText(cell, []), at.block);
      /* A cell that held only a list's mark is left empty (its style stays). */
      if (text === '') return dropAttr(open, 't').replace(/\/?>$/, '/>');
      if (!text.includes('{{')) return inlineCell(open, text);
      const one = /^\s*\{\{\s*([^#^/{}][^{}]*?)\s*\}\}\s*$/.exec(text);
      if (one) {
        const v = valueOf(stack, one[1]);
        if (typeof v === 'number' && Number.isFinite(v)) return `${dropAttr(open, 't').replace(/\/>$/, '>')}<v>${v}</v></c>`;
        if (typeof v === 'boolean') return `${setAttr(open, 't', 'b').replace(/\/>$/, '>')}<v>${v ? 1 : 0}</v></c>`;
        if (v === undefined || v === null || v === '') return dropAttr(open, 't').replace(/>$/, '/>').replace(/\/\/>$/, '/>');
        return inlineCell(open, asText(v));
      }
      return inlineCell(open, fillText(text, stack));
    });
    return out;
  };

  const out = [];
  for (let i = 0; i < rows.length; i++) {
    const b = blocks.find((x) => x.from === i);
    if (b) {
      const list = b.inv ? (b.count ? [null] : []) : b.items;
      list.forEach((it, k) => {
        for (let j = b.from; j <= b.to; j++) {
          const row = rows[j];
          const newR = row.r + shiftBefore(b.start) + k * b.len;
          out.push(renderRow(row, it === null ? data : [...data, it], newR, { block: b, k }));
        }
      });
      i = b.to;
      continue;
    }
    out.push(renderRow(rows[i], data, rowAt(rows[i].r), { block: null, k: 0 }));
  }

  /* Merged cells inside repeated rows repeat; the rest move. Other ranges below (conditional formats, checks, links) move. */
  const shiftRange = (ref) => ref.split(/\s+/).map((part) => part.replace(/^(\$?[A-Z]+\$?)(\d+)(?::(\$?[A-Z]+\$?)(\d+))?$/, (w, c1, r1, c2, r2) => (
    c2 ? `${c1}${Math.max(1, rowAt(Number(r1)))}:${c2}${Math.max(1, rowAt(Number(r2), { isEnd: true }))}` : `${c1}${Math.max(1, rowAt(Number(r1)))}`))).join(' ');
  if (blocks.length) {
    tail = tail.replace(/<mergeCells\b[^>]*>([\s\S]*?)<\/mergeCells>/, (whole, inner) => {
      const cells = [];
      for (const mc of inner.match(/<mergeCell\b[^>]*\/>/g) || []) {
        const ref = attr(mc, 'ref') || '';
        const m = /^([A-Z]+)(\d+):([A-Z]+)(\d+)$/.exec(ref);
        const b = m && blocks.find((x) => Number(m[2]) >= x.start && Number(m[4]) <= x.end);
        if (b) {
          const n = b.inv ? b.count : b.items.length;
          for (let k = 0; k < n; k++) {
            const base = shiftBefore(b.start) + k * b.len;
            cells.push(setAttr(mc, 'ref', `${m[1]}${Number(m[2]) + base}:${m[3]}${Number(m[4]) + base}`));
          }
        } else cells.push(setAttr(mc, 'ref', shiftRange(ref)));
      }
      return cells.length ? `<mergeCells count="${cells.length}">${cells.join('')}</mergeCells>` : '';
    });
    tail = tail.replace(/(<(?:conditionalFormatting|dataValidation|hyperlink|selection)\b[^>]*?\s(?:sqref|ref)=")([^"]*)"/g, (w, pre, ref) => `${pre}${shiftRange(ref)}"`);
  }
  let result = head + out.join('') + tail;
  if (blocks.length) {
    const lastRow = out.length ? Math.max(...out.map((x) => Number(attr(/^<row\b[^>]*>/.exec(x)[0], 'r')) || 0)) : 1;
    result = result.replace(/<dimension\s+ref="([A-Z]+\d+)(?::([A-Z]+)(\d+))?"\s*\/>/, (w, a, c2) => (c2 ? `<dimension ref="${a}:${c2}${Math.max(1, lastRow)}"/>` : w));
  }
  return { xml: result, rowAt: blocks.length ? rowAt : null };
}

/** An Excel template filled with `data`: an .xlsx. */
export async function fillXlsx(buf, data) {
  const zip = await officeZip(buf, 'Excel');
  const sheets = Object.keys(zip.files).filter((n) => SHEET.test(n));
  if (!sheets.length) throw fail('This is not an Excel file (.xlsx): it has no sheets in it');
  const shared = zip.file('xl/sharedStrings.xml') ? sharedStrings(await zip.file('xl/sharedStrings.xml').async('string')) : [];
  let touched = false;
  for (const n of sheets) {
    let xml = await zip.file(n).async('string');
    /* A cell with marks gets its own text (an inline string): a shared one may be used elsewhere too. */
    let marked = false;
    xml = xml.replace(CELL, (cell) => {
      const open = /^<c\b[^>]*>/.exec(cell);
      if (!open || attr(open[0], 't') !== 's') return cell;
      const text = cellText(cell, shared);
      if (!text.includes('{{')) return cell;
      marked = true;
      return inlineCell(open[0], text);
    });
    if (!marked && !/<is>[\s\S]*?\{\{/.test(xml)) continue;
    touched = true;
    xml = unshareFormulas(xml);
    const { xml: filled, rowAt } = renderSheet(xml, [data]);
    zip.file(n, filled);
    if (rowAt) await moveTables(zip, n, rowAt);
  }
  if (touched) {
    /* Values moved: Excel works every formula out again when it opens the file. */
    const wb = zip.file('xl/workbook.xml') ? await zip.file('xl/workbook.xml').async('string') : null;
    if (wb) {
      const next = /<calcPr\b[^>]*\/>/.test(wb)
        ? wb.replace(/<calcPr\b([^>]*?)\s*\/>/, (w, a) => `<calcPr${a.replace(/\sfullCalcOnLoad="[^"]*"/, '')} fullCalcOnLoad="1"/>`)
        : wb.replace(/(<extLst\b|<\/workbook>)/, '<calcPr fullCalcOnLoad="1"/>$1');
      zip.file('xl/workbook.xml', next);
    }
    if (zip.file('xl/calcChain.xml')) {
      zip.remove('xl/calcChain.xml');
      const ct = zip.file('[Content_Types].xml');
      if (ct) zip.file('[Content_Types].xml', (await ct.async('string')).replace(/<Override\b[^>]*PartName="\/xl\/calcChain\.xml"[^>]*\/>/, ''));
      const rels = zip.file('xl/_rels/workbook.xml.rels');
      if (rels) zip.file('xl/_rels/workbook.xml.rels', (await rels.async('string')).replace(/<Relationship\b[^>]*Target="[^"]*calcChain\.xml"[^>]*\/>/, ''));
    }
  }
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
}

/* A sheet's tables (Insert → Table) grow with the rows repeated inside them (a table keeps one row under its headings at least). */
async function moveTables(zip, sheetPath, rowAt) {
  const relsPath = sheetPath.replace(/^xl\/worksheets\//, 'xl/worksheets/_rels/') + '.rels';
  const rels = zip.file(relsPath);
  if (!rels) return;
  for (const m of (await rels.async('string')).matchAll(/<Relationship\b[^>]*Target="([^"]*tables\/table\d+\.xml)"[^>]*\/>/g)) {
    const path = m[1].startsWith('/') ? m[1].slice(1) : `xl/${m[1].replace(/^\.\.\//, '')}`;
    const f = zip.file(path);
    if (!f) continue;
    const xml = await f.async('string');
    zip.file(path, xml.replace(/(<(?:table|autoFilter)\b[^>]*?\sref=")([A-Z]+)(\d+):([A-Z]+)(\d+)"/g,
      (w, pre, c1, r1, c2, r2) => `${pre}${c1}${rowAt(Number(r1))}:${c2}${Math.max(rowAt(Number(r1)) + 1, rowAt(Number(r2), { isEnd: true }))}"`));
  }
}

/* ─────────────────── one way in ─────────────────── */

export const MIME = {
  pdf: 'application/pdf',
  word: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  excel: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
};
export const EXT = { pdf: 'pdf', word: 'docx', excel: 'xlsx' };

/** A template's fields, whatever its kind: { fields, text }. Marks that do not close are an error here. */
export async function templateFields(kind, { html = '', bytes = null } = {}) {
  const text = kind === 'pdf' ? String(html || '') : kind === 'word' ? await docxText(bytes) : await xlsxText(bytes);
  return { fields: fieldsOfText(text), text };
}

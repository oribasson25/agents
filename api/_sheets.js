/**
 * Spreadsheets: reading an Excel (.xlsx) or CSV file into rows, and writing
 * rows out as an Excel file.
 *
 * The automation step "Read document" reads them (api/_ocr.js), and so does
 * the "Call campaign" step, for a list of people that came as a file; the
 * campaign's report goes out as an Excel file (writeXlsx).
 *
 * No library: an .xlsx is a zip of XML files, read and written here with
 * node:zlib. Old binary Excel files (.xls) are not read: Excel saves any of
 * them as .xlsx or CSV.
 *
 *   readSheet(bytes, { name, mime })  → { sheet, columns, rows, total, cut }
 *       rows are objects by column name, from the first sheet; the first row
 *       with anything in it names the columns.
 *   writeXlsx({ sheet, columns, rows, rtl })  → Buffer
 */
import zlib from 'node:zlib';

export const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
export const CSV = 'text/csv';
export const XLS = 'application/vnd.ms-excel';

export const SHEET_LIMITS = {
  rows: 5000,          /* rows read from one sheet */
  columns: 60,         /* columns read from one sheet */
  cell: 2000,          /* characters kept of one cell */
  unzipped: 60 * 1024 * 1024,   /* what one file inside the zip may grow to */
};

const fail = (message) => new Error(message);

/* ─────────────────── what kind of spreadsheet ─────────────────── */

const ZIP = (b) => b.length > 4 && b[0] === 0x50 && b[1] === 0x4b && b[2] === 0x03 && b[3] === 0x04;
const OLE = (b) => b.length > 8 && b[0] === 0xd0 && b[1] === 0xcf && b[2] === 0x11 && b[3] === 0xe0;

/**
 * XLSX, CSV or XLS (an old Excel file, which is not read) when the bytes, or
 * for CSV the name or type, say so; otherwise null.
 */
export function sheetKind(bytes, name = '', declared = '') {
  const b = bytes || Buffer.alloc(0);
  const n = String(name || '').toLowerCase();
  const m = String(declared || '').split(';')[0].trim().toLowerCase();
  if (ZIP(b)) {
    if (/\.(xlsx|xlsm)$/.test(n) || m === XLSX || b.includes('xl/workbook.xml')) return XLSX;
    return null;
  }
  if (OLE(b)) return /\.xls$/.test(n) || m === XLS ? XLS : null;
  if (/\.(csv|tsv)$/.test(n) || m === 'text/csv' || m === 'text/tab-separated-values' || m === 'application/csv') {
    /* Text has no NUL bytes; UTF-16 has them and starts with its byte order mark. */
    const head = b.subarray(0, 2048);
    const utf16 = (b[0] === 0xff && b[1] === 0xfe) || (b[0] === 0xfe && b[1] === 0xff);
    if (utf16 || !head.includes(0)) return CSV;
  }
  return null;
}

/* ─────────────────── zip ─────────────────── */

/** The files in a zip, by name: each a function that inflates it when called. */
export function unzip(buf) {
  const b = Buffer.from(buf);
  let eocd = -1;
  for (let i = b.length - 22; i >= Math.max(0, b.length - 65557); i--) {
    if (b.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw fail('is not a whole Excel file (its zip directory is missing)');
  const count = b.readUInt16LE(eocd + 10);
  let p = b.readUInt32LE(eocd + 16);
  if (p === 0xffffffff || count === 0xffff) throw fail('is a zip64 file, which is not read: save it again in Excel');
  const files = new Map();
  for (let i = 0; i < count; i++) {
    if (p + 46 > b.length || b.readUInt32LE(p) !== 0x02014b50) throw fail('is not a whole Excel file (its zip directory is broken)');
    const method = b.readUInt16LE(p + 10);
    const size = b.readUInt32LE(p + 20);
    const nameLen = b.readUInt16LE(p + 28);
    const extraLen = b.readUInt16LE(p + 30);
    const commentLen = b.readUInt16LE(p + 32);
    const local = b.readUInt32LE(p + 42);
    const name = b.subarray(p + 46, p + 46 + nameLen).toString('utf8');
    p += 46 + nameLen + extraLen + commentLen;
    files.set(name, () => {
      if (local + 30 > b.length || b.readUInt32LE(local) !== 0x04034b50) throw fail('is not a whole Excel file');
      const start = local + 30 + b.readUInt16LE(local + 26) + b.readUInt16LE(local + 28);
      const data = b.subarray(start, start + size);
      if (method === 0) return data;
      if (method === 8) return zlib.inflateRawSync(data, { maxOutputLength: SHEET_LIMITS.unzipped });
      throw fail('is packed in a way that is not read: save it again in Excel');
    });
  }
  return files;
}

/* CRC-32, as zip files carry it. */
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
export function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** A zip of these files ({ name: Buffer | string }), deflated. */
export function zip(entries) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  /* 1 January 2026, 00:00: a fixed date, so the same rows make the same file. */
  const dosTime = 0;
  const dosDate = ((2026 - 1980) << 9) | (1 << 5) | 1;
  for (const [name, content] of Object.entries(entries)) {
    const data = Buffer.isBuffer(content) ? content : Buffer.from(String(content), 'utf8');
    const packed = zlib.deflateRawSync(data);
    const nameBuf = Buffer.from(name, 'utf8');
    const crc = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);           /* names are UTF-8 */
    local.writeUInt16LE(8, 8);
    local.writeUInt16LE(dosTime, 10);
    local.writeUInt16LE(dosDate, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(packed.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(8, 10);
    central.writeUInt16LE(dosTime, 12);
    central.writeUInt16LE(dosDate, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(packed.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt32LE(offset, 42);
    locals.push(local, nameBuf, packed);
    centrals.push(central, nameBuf);
    offset += local.length + nameBuf.length + packed.length;
  }
  const dir = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(centrals.length / 2, 8);
  end.writeUInt16LE(centrals.length / 2, 10);
  end.writeUInt32LE(dir.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, dir, end]);
}

/* ─────────────────── XML ─────────────────── */

const NAMED = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
export function xmlText(s) {
  return String(s || '').replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (m, e) => {
    if (e[0] === '#') {
      const code = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      try { return String.fromCodePoint(code); } catch { return m; }
    }
    return NAMED[e.toLowerCase()] ?? m;
  });
}
const escapeXml = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c])
  /* Characters XML 1.0 does not allow at all. */
  .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f￾￿]/g, '');

const attr = (tag, name) => {
  const m = new RegExp(`\\s${name}\\s*=\\s*("([^"]*)"|'([^']*)')`).exec(tag);
  return m ? xmlText(m[2] ?? m[3]) : null;
};

/** The text of every <t> in a piece of XML, phonetic hints (<rPh>) left out. */
const textOf = (xml) => {
  const body = String(xml).replace(/<rPh\b[\s\S]*?<\/rPh>/g, '');
  let out = '';
  const re = /<t(?:\s[^>]*)?>([\s\S]*?)<\/t>|<t(?:\s[^>]*)?\/>/g;
  let m;
  while ((m = re.exec(body))) out += xmlText(m[1] || '');
  return out;
};

/* ─────────────────── reading .xlsx ─────────────────── */

/* Number formats that show a date or a time: Excel's own ids, and any custom one with day, month, year or hour letters outside quotes. */
const DATE_IDS = new Set([14, 15, 16, 17, 18, 19, 20, 21, 22, 27, 30, 36, 45, 46, 47, 50, 57]);
const isDateFormat = (code) => /[dmyhs]/i.test(String(code).replace(/"[^"]*"|\[[^\]]*\]|\\./g, ''));

function dateStyles(files) {
  const get = files.get('xl/styles.xml');
  if (!get) return new Set();
  const xml = get().toString('utf8');
  const custom = new Map();
  for (const m of xml.matchAll(/<numFmt\b[^>]*>/g)) custom.set(Number(attr(m[0], 'numFmtId')), attr(m[0], 'formatCode') || '');
  const xfs = (/<cellXfs\b[^>]*>([\s\S]*?)<\/cellXfs>/.exec(xml) || [])[1] || '';
  const out = new Set();
  let i = 0;
  for (const m of xfs.matchAll(/<xf\b[^>]*?(\/>|>)/g)) {
    const id = Number(attr(m[0], 'numFmtId'));
    if (DATE_IDS.has(id) || (custom.has(id) && isDateFormat(custom.get(id)))) out.add(i);
    i++;
  }
  return out;
}

/** Excel's day number (1900 system) as 2026-12-22, or 2026-12-22 09:30 when it has a time. */
export function excelDate(serial) {
  const ms = Math.round((Number(serial) - 25569) * 86400000);
  const d = new Date(ms);
  if (!Number.isFinite(d.getTime())) return String(serial);
  const iso = d.toISOString();
  const time = iso.slice(11, 16);
  return Number(serial) % 1 === 0 || time === '00:00' ? iso.slice(0, 10) : `${iso.slice(0, 10)} ${time}`;
}

/* "AB12" → 27 (counting from 0). */
const colIndex = (ref) => {
  const letters = /^[A-Z]+/i.exec(String(ref || ''));
  if (!letters) return -1;
  let n = 0;
  for (const ch of letters[0].toUpperCase()) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
};

/** The first sheet's cells, row by row: { sheet, grid }. */
function readXlsxGrid(bytes) {
  const files = unzip(bytes);
  const read = (name) => { const get = files.get(name); return get ? get().toString('utf8') : null; };
  const workbook = read('xl/workbook.xml');
  if (!workbook) throw fail('is not an Excel workbook');
  const sheets = [...workbook.matchAll(/<sheet\b[^>]*>/g)].map((m) => ({
    name: attr(m[0], 'name') || '', rid: attr(m[0], 'r:id') || attr(m[0], 'id'), hidden: /state\s*=\s*"(hidden|veryHidden)"/.test(m[0]),
  }));
  const pick = sheets.find((s) => !s.hidden) || sheets[0];
  if (!pick) throw fail('has no sheets');
  const rels = read('xl/_rels/workbook.xml.rels') || '';
  let target = null;
  for (const m of rels.matchAll(/<Relationship\b[^>]*>/g)) {
    if (attr(m[0], 'Id') === pick.rid) { target = attr(m[0], 'Target'); break; }
  }
  const path = target ? (target.startsWith('/') ? target.slice(1) : `xl/${target}`).replace(/\/\.\//g, '/') : 'xl/worksheets/sheet1.xml';
  const sheetXml = read(path) || read('xl/worksheets/sheet1.xml');
  if (!sheetXml) throw fail('has a sheet that cannot be found inside the file');

  const sharedXml = read('xl/sharedStrings.xml') || '';
  const shared = [...sharedXml.matchAll(/<si\b[^>]*>([\s\S]*?)<\/si>|<si\s*\/>/g)].map((m) => textOf(m[1] || ''));
  const dates = dateStyles(files);

  const grid = [];
  for (const row of sheetXml.matchAll(/<row\b([^>]*?)(?:\/>|>([\s\S]*?)<\/row>)/g)) {
    if (grid.length > SHEET_LIMITS.rows + 50) break;
    const cells = [];
    let next = 0;
    for (const c of String(row[2] || '').matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const head = `<c${c[1]}>`;
      const at = colIndex(attr(head, 'r'));
      const i = at >= 0 ? at : next;
      next = i + 1;
      if (i >= SHEET_LIMITS.columns) continue;
      const type = attr(head, 't') || 'n';
      const inner = c[2] || '';
      const v = (/<v>([\s\S]*?)<\/v>/.exec(inner) || [])[1];
      let value = null;
      if (type === 's') value = v !== undefined ? shared[Number(v)] ?? '' : '';
      else if (type === 'inlineStr') value = textOf(inner);
      else if (type === 'str') value = xmlText(v ?? '');
      else if (type === 'b') value = v === '1';
      else if (type === 'e') value = xmlText(v ?? '');
      else if (v !== undefined && v !== '') {
        const n = Number(v);
        const style = Number(attr(head, 's'));
        value = !Number.isFinite(n) ? xmlText(v) : dates.has(style) ? excelDate(n) : n;
      }
      if (value !== null) cells[i] = value;
    }
    grid.push(cells);
  }
  return { sheet: pick.name, grid };
}

/* ─────────────────── reading CSV ─────────────────── */

/** The text of a CSV file: UTF-8 (with or without a byte order mark), UTF-16, or Windows Hebrew as older Excel saves it. */
export function decodeText(bytes) {
  const b = Buffer.from(bytes);
  if (b[0] === 0xef && b[1] === 0xbb && b[2] === 0xbf) return b.subarray(3).toString('utf8');
  if (b[0] === 0xff && b[1] === 0xfe) return b.subarray(2).toString('utf16le');
  if (b[0] === 0xfe && b[1] === 0xff) { const s = Buffer.from(b.subarray(2)); s.swap16(); return s.toString('utf16le'); }
  try { return new TextDecoder('utf-8', { fatal: true }).decode(b); } catch { /* not UTF-8 */ }
  try { return new TextDecoder('windows-1255').decode(b); } catch { return b.toString('latin1'); }
}

/** Rows of cells from CSV text; the separator (comma, semicolon or tab) is the one the first line uses most. */
export function parseCsv(text) {
  const t = String(text || '').replace(/^﻿/, '');
  const firstLine = t.split(/\r?\n/, 1)[0] || '';
  const outside = firstLine.replace(/"[^"]*"/g, '');
  const counts = [',', ';', '\t'].map((d) => [d, outside.split(d).length - 1]).sort((a, b) => b[1] - a[1]);
  const sep = counts[0][1] > 0 ? counts[0][0] : ',';
  const rows = [];
  let row = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < t.length; i++) {
    const ch = t[i];
    if (quoted) {
      if (ch === '"') {
        if (t[i + 1] === '"') { cell += '"'; i++; } else quoted = false;
      } else cell += ch;
      continue;
    }
    if (ch === '"' && cell === '') quoted = true;
    else if (ch === sep) { row.push(cell); cell = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && t[i + 1] === '\n') i++;
      row.push(cell); rows.push(row); row = []; cell = '';
      if (rows.length > SHEET_LIMITS.rows + 50) return rows;
    } else cell += ch;
  }
  if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
  return rows;
}

/* ─────────────────── rows by column name ─────────────────── */

const blank = (v) => v === null || v === undefined || (typeof v === 'string' && !v.trim());
const cellValue = (v) => (typeof v === 'string' ? v.trim().slice(0, SHEET_LIMITS.cell) : v);

/** The grid as rows by column name: the first row with anything in it names the columns. */
export function rowsOf(grid) {
  const start = grid.findIndex((r) => (r || []).some((v) => !blank(v)));
  if (start < 0) return { columns: [], rows: [], total: 0, cut: false };
  const header = grid[start] || [];
  const width = Math.min(SHEET_LIMITS.columns, Math.max(header.length, ...grid.slice(start, start + 200).map((r) => (r || []).length)));
  const columns = [];
  const used = new Set();
  for (let i = 0; i < width; i++) {
    let name = blank(header[i]) ? '' : String(header[i]).replace(/\s+/g, ' ').trim().slice(0, 80);
    if (!name) name = `Column ${i + 1}`;
    let unique = name;
    for (let n = 2; used.has(unique); n++) unique = `${name} (${n})`;
    used.add(unique);
    columns.push(unique);
  }
  const rows = [];
  let total = 0;
  for (const r of grid.slice(start + 1)) {
    if (!(r || []).some((v) => !blank(v))) continue;
    total++;
    if (rows.length >= SHEET_LIMITS.rows) continue;
    const out = {};
    columns.forEach((name, i) => { if (!blank(r[i])) out[name] = cellValue(r[i]); });
    rows.push(out);
  }
  /* Columns with nothing under them and no name of their own are dropped. */
  const kept = columns.filter((c, i) => !blank(header[i]) || rows.some((r) => r[c] !== undefined));
  return { columns: kept, rows, total, cut: total > rows.length };
}

/**
 * A spreadsheet's rows: `{ sheet, columns, rows, total, cut }`. `kind` is
 * what sheetKind said; an old .xls fails with what to do instead.
 */
export function readSheet(bytes, { name = '', mime = '' } = {}) {
  const kind = sheetKind(bytes, name, mime);
  if (kind === XLS) throw fail(`"${name || 'the file'}" is an old Excel file (.xls). Save it in Excel as .xlsx or CSV and send it again.`);
  if (kind === XLSX) {
    const { sheet, grid } = readXlsxGrid(bytes);
    return { sheet, ...rowsOf(grid) };
  }
  if (kind === CSV) return { sheet: '', ...rowsOf(parseCsv(decodeText(bytes))) };
  throw fail(`"${name || 'the file'}" is not an Excel (.xlsx) or CSV file`);
}

/** The rows as text, a line per row with its cells separated by tabs (what the model or a person reads). */
export function sheetText(columns, rows, maxChars = 60_000) {
  const line = (cells) => cells.map((v) => String(v ?? '').replace(/[\t\r\n]+/g, ' ')).join('\t');
  let out = line(columns);
  for (const r of rows) {
    const next = line(columns.map((c) => r[c]));
    if (out.length + next.length + 1 > maxChars) { out += '\n…'; break; }
    out += `\n${next}`;
  }
  return out;
}

/* ─────────────────── writing .xlsx ─────────────────── */

const colName = (i) => { let s = ''; let n = i + 1; while (n > 0) { const r = (n - 1) % 26; s = String.fromCharCode(65 + r) + s; n = Math.floor((n - 1) / 26); } return s; };

/**
 * An Excel file of these rows: one sheet, the columns as a bold header row,
 * right to left for a Hebrew report (`rtl`). Numbers stay numbers; anything
 * else is written as text.
 */
export function writeXlsx({ sheet = 'Sheet1', columns = [], rows = [], rtl = false, widths = {} }) {
  const safeSheet = String(sheet || 'Sheet1').replace(/[\\/?*[\]:]/g, ' ').trim().slice(0, 31) || 'Sheet1';
  const cell = (ref, v, style) => {
    const s = style ? ` s="${style}"` : '';
    if (typeof v === 'number' && Number.isFinite(v)) return `<c r="${ref}"${s}><v>${v}</v></c>`;
    if (v === null || v === undefined || v === '') return '';
    const text = String(typeof v === 'object' ? JSON.stringify(v) : v).slice(0, 32000);
    return `<c r="${ref}" t="inlineStr"${s}><is><t xml:space="preserve">${escapeXml(text)}</t></is></c>`;
  };
  const lines = [`<row r="1">${columns.map((c, i) => cell(`${colName(i)}1`, c, 1)).join('')}</row>`];
  rows.forEach((r, n) => {
    const at = n + 2;
    lines.push(`<row r="${at}">${columns.map((c, i) => cell(`${colName(i)}${at}`, r[c], 2)).join('')}</row>`);
  });
  const width = (c, i) => {
    if (widths[c]) return widths[c];
    const longest = Math.max(String(c).length, ...rows.slice(0, 200).map((r) => String(r[c] ?? '').length));
    return Math.max(8, Math.min(60, Math.round(longest * 1.1) + 2));
  };
  const cols = columns.length
    ? `<cols>${columns.map((c, i) => `<col min="${i + 1}" max="${i + 1}" width="${width(c, i)}" customWidth="1"/>`).join('')}</cols>`
    : '';
  const sheetXml = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
    + '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">'
    + `<sheetViews><sheetView workbookViewId="0"${rtl ? ' rightToLeft="1"' : ''}><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>`
    + '<sheetFormatPr defaultRowHeight="15"/>'
    + cols
    + `<sheetData>${lines.join('')}</sheetData>`
    + (columns.length && rows.length ? `<autoFilter ref="A1:${colName(columns.length - 1)}${rows.length + 1}"/>` : '')
    + '</worksheet>';
  return zip({
    '[Content_Types].xml': '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
      + '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
      + '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
      + '<Default Extension="xml" ContentType="application/xml"/>'
      + '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>'
      + '<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>'
      + '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>'
      + '</Types>',
    '_rels/.rels': '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
      + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
      + '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>'
      + '</Relationships>',
    'xl/workbook.xml': '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
      + '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">'
      + `<sheets><sheet name="${escapeXml(safeSheet)}" sheetId="1" r:id="rId1"/></sheets>`
      + (columns.length && rows.length ? `<definedNames><definedName name="_xlnm._FilterDatabase" localSheetId="0" hidden="1">'${escapeXml(safeSheet.replace(/'/g, "''"))}'!$A$1:$${colName(columns.length - 1)}$${rows.length + 1}</definedName></definedNames>` : '')
      + '</workbook>',
    'xl/_rels/workbook.xml.rels': '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
      + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
      + '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>'
      + '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>'
      + '</Relationships>',
    'xl/styles.xml': '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
      + '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'
      + '<fonts count="2"><font><sz val="11"/><name val="Arial"/></font><font><b/><sz val="11"/><name val="Arial"/></font></fonts>'
      + '<fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill>'
      + '<fill><patternFill patternType="solid"><fgColor rgb="FFEFEFEF"/><bgColor indexed="64"/></patternFill></fill></fills>'
      + '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>'
      + '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>'
      + '<cellXfs count="3"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>'
      + '<xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1"/>'
      + '<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0" applyAlignment="1"><alignment vertical="top" wrapText="1"/></xf></cellXfs>'
      + '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>'
      + '</styleSheet>',
    'xl/worksheets/sheet1.xml': sheetXml,
  });
}

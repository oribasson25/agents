/**
 * How a document is cut into the pieces search reads.
 *
 * A piece follows the document's own structure: it never crosses from one
 * section into the next, it knows the headings it stands under, a table that
 * is cut in two keeps its header row in both halves, and a question stays with
 * its answer. A long section is cut between sentences, and the next piece
 * repeats the last sentence of the one before it, so a fact that spans the cut
 * is whole in one of them.
 *
 * Pure text in, plain objects out: no database, no model.
 */

export const CHUNK_TARGET = 700;    // characters: a couple of paragraphs
export const CHUNK_MAX = 1000;      // a section of short units (clauses, prices) up to this long stays in one piece
export const CHUNK_PARAGRAPH = 450; // one long paragraph is usually several subjects: it is cut between sentences, about here
export const CHUNK_OVERLAP = 160;   // the most a piece repeats of the one before it
const TINY = 60;                    // a section shorter than this joins its neighbour

/** The keyword line the platform's older rewrite put under each section: for search, never for reading. */
const KEYWORDS_LINE = /^\s*(?:\*\*)?\s*(?:keywords|מילים|מילות מפתח)\s*:?\s*(?:\*\*)?\s*:?.*\|\s*(?:keywords|מילים|מילות מפתח)\s*:.*$/i;
const KEYWORDS_ONLY = /^\s*\*\*\s*(?:keywords|מילים|מילות מפתח)\s*:?\s*\*\*\s*:?.*$/i;
export const isKeywordsLine = (line) => KEYWORDS_LINE.test(line) || KEYWORDS_ONLY.test(line);
export function withoutKeywords(text) {
  if (!/keywords|מילים|מילות מפתח/i.test(text)) return text;
  return String(text).split('\n').filter((l) => !isKeywordsLine(l)).join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

const QUESTION = /^\s*(?:\*\*)?(?:ש|שאלה|q|question)\s*[:.)]\s*(.+?)(?:\*\*)?\s*$/i;
const isTableLine = (l) => /^\s*\|.*\|\s*$/.test(l) || (l.match(/\t/g) || []).length >= 1;
const isTableRule = (l) => /^\s*\|?[\s:|-]*-{2,}[\s:|-]*\|?\s*$/.test(l) && /[-|]/.test(l);
const isListLine = (l) => /^\s*(?:[-*•·‣▪]|\d+(?:\.\d+)*[.)]?|[א-ת][.)])\s+\S/.test(l);
const NUMBERED = /^\s*(\d+(?:\.\d+)*)[.)]?\s+(\S.*)$/;

/** The heading a line is, as `{ level, text }`, or null. `prev` and `next` are its neighbours. */
function headingOf(line, prev, next, first) {
  const md = /^(#{1,6})\s+(.+?)\s*#*\s*$/.exec(line);
  if (md) return { level: md[1].length, text: md[2].replace(/\*\*/g, '').trim() };
  const t = line.trim();
  if (!t || t.length > 90) return null;
  const bold = /^\*\*([^*]+)\*\*:?$/.exec(t);
  if (bold && !isKeywordsLine(t)) return { level: 3, text: bold[1].replace(/:$/, '').trim() };
  const num = NUMBERED.exec(t);
  if (num) {
    /* "3. Cancelling" is a heading when what follows is numbered under it ("3.1 …"). */
    const under = NUMBERED.exec(String(next || ''));
    if (under && under[1].startsWith(`${num[1]}.`) && !/[.!?]$/.test(num[2])) return { level: 2 + num[1].split('.').length - 1, text: num[2].replace(/:$/, '').trim() };
    return null;
  }
  if (isListLine(line) || isTableLine(line) || QUESTION.test(line)) return null;
  /* A short line of its own, with no sentence in it, after a gap: how a heading looks once a PDF or a Word file has lost its styles. */
  if (t.length <= 60 && !/[.!?;,]$/.test(t) && !/\d{2}:\d{2}/.test(t) && (first || !String(prev || '').trim()) && next !== undefined) {
    if (/^https?:\/\//.test(t) || /@/.test(t)) return null;
    /* Followed by more of the same length and shape, it is a list without bullets, not a heading over one. */
    return { level: first ? 1 : 2, text: t.replace(/:$/, '').trim() };
  }
  return null;
}

/**
 * The document as sections: `{ path: [headings], units: [{ kind, start, end }] }`,
 * the units being its paragraphs, list items, tables and answers, each a range
 * of the text.
 */
function sectionsOf(text) {
  const lines = [];
  let at = 0;
  for (const raw of text.split('\n')) { lines.push({ s: raw, start: at, end: at + raw.length }); at += raw.length + 1; }

  const sections = [];
  let stack = [];
  let section = null;
  const open = (start) => { section = { path: stack.map((h) => h.text), start, units: [] }; sections.push(section); };
  let para = null;
  const flush = () => { if (para) { (section || (open(para.start), section)).units.push(para); para = null; } };
  const nextFilled = (i) => { for (let j = i + 1; j < lines.length; j++) if (lines[j].s.trim()) return lines[j].s; return undefined; };
  let seen = false;

  for (let i = 0; i < lines.length; i++) {
    const { s, start, end } = lines[i];
    if (!s.trim()) { flush(); continue; }
    const first = !seen;
    seen = true;

    const h = headingOf(s, i ? lines[i - 1].s : '', nextFilled(i), first);
    if (h && h.text) {
      flush();
      stack = stack.filter((x) => x.level < h.level);
      stack.push(h);
      open(start);
      section.units.push({ kind: 'heading', start, end });
      continue;
    }

    /* A question opens a section of its own, named after it, until the next one. */
    const q = QUESTION.exec(s);
    if (q) {
      flush();
      stack = stack.filter((x) => x.level < 7);
      stack.push({ level: 7, text: q[1].trim() });
      open(start);
      section.units.push({ kind: 'question', start, end });
      continue;
    }

    const kind = isTableLine(s) ? 'table' : isListLine(s) ? 'item' : 'text';
    if (kind === 'table') {
      if (para && para.kind === 'table') { para.end = end; para.rows.push({ start, end }); continue; }
      flush();
      para = { kind, start, end, rows: [{ start, end }] };
      continue;
    }
    if (kind === 'item') { flush(); para = { kind, start, end }; continue; }
    if (para && para.kind !== 'table') { para.end = end; continue; }   // the paragraph, or the item, goes on
    flush();
    para = { kind, start, end };
  }
  flush();
  return sections;
}

/** Where a long range may be cut: after a sentence, else after a line, else after a word. */
function sentenceRanges(text, start, end, limit) {
  const out = [];
  const re = /[^.!?\n]*(?:[.!?]+(?=["'״׳)\]]*(?:\s|$))["'״׳)\]]*|\n|$)/g;
  let body = text.slice(start, end);
  /* Lines cut at a page's width (a PDF) are one text: a new line there ends nothing. Same length, so every place keeps its number. */
  const rows = body.split('\n');
  if (rows.length > 2 && rows.slice(0, -1).every((r) => r.trim().length >= 35)) body = body.replace(/\n/g, ' ');
  let m;
  while ((m = re.exec(body))) {
    if (!m[0]) { if (re.lastIndex >= body.length) break; re.lastIndex++; continue; }
    if (m[0].trim()) out.push({ start: start + m.index, end: start + m.index + m[0].length });
    if (re.lastIndex >= body.length) break;
  }
  /* A sentence longer than a whole piece (a table pasted as one line, text with no full stops) is cut between words. */
  return out.flatMap((r) => {
    const cut = [];
    let a = r.start;
    while (r.end - a > limit) {
      const space = text.lastIndexOf(' ', a + limit);
      const b = space > a + limit * 0.5 ? space : a + limit;
      cut.push({ start: a, end: b });
      a = b;
    }
    cut.push({ start: a, end: r.end });
    return cut;
  });
}

/** A section too long for one piece, as ranges: whole units while they fit, sentences where one does not. */
function cutSection(text, section) {
  const pieces = [];
  let cur = null;
  const close = () => { if (cur) { pieces.push(cur); cur = null; } };
  const add = (r, carry, limit = CHUNK_TARGET) => {
    if (cur && r.end - cur.start > limit) {
      const last = cur.last;
      close();
      /* The last sentence again, when it is short enough to be worth repeating. */
      if (carry && last && last.end - last.start <= CHUNK_OVERLAP) { cur = { start: last.start, end: r.end, last: r }; return; }
    }
    if (!cur) cur = { start: r.start, end: r.end, last: r, only: r.kind === 'heading' };
    else { cur.end = r.end; cur.last = r; cur.only = cur.only && r.kind === 'heading'; }
  };
  for (const u of section.units) {
    if (u.kind === 'table') {
      const rows = u.rows;
      if (u.end - u.start <= CHUNK_TARGET) { add(u, false); continue; }
      /* A heading right over the table goes with its first rows, not into a piece of its own. */
      const lead = cur && cur.last.kind === 'heading' && cur.only ? cur : null;
      if (lead) cur = null; else close();
      const head = [rows[0], ...(rows[1] && isTableRule(text.slice(rows[1].start, rows[1].end)) ? [rows[1]] : [])];
      const header = head.map((r) => text.slice(r.start, r.end)).join('\n');
      let part = lead ? { start: lead.start, end: head[head.length - 1].end } : null;
      for (const r of rows.slice(head.length)) {
        if (part && r.end - part.start + (part.header ? header.length : 0) > CHUNK_TARGET) { pieces.push(part); part = null; }
        if (!part) part = { start: r.start, end: r.end, header };
        else part.end = r.end;
      }
      if (part) pieces.push(part);
      continue;
    }
    if (u.end - u.start > CHUNK_PARAGRAPH * 1.3) { for (const r of sentenceRanges(text, u.start, u.end, CHUNK_TARGET)) add(r, true, CHUNK_PARAGRAPH); } else add(u, u.kind === 'text');
  }
  close();
  return pieces;
}

/**
 * The pieces of a document: `[{ index, heading, content, start, end }]`.
 * `heading` is the path of headings the piece stands under ("Cancelling ›
 * Refunds"), `content` the document's own words, and `start`/`end` where they
 * stand in it, so a screen can point at them.
 */
export function chunkDocument(content) {
  const text = String(content || '').replace(/\r\n?/g, '\n');
  if (!text.trim()) return [];

  const ranges = [];
  for (const s of sectionsOf(text)) {
    const start = s.units[0].start;
    const end = s.units[s.units.length - 1].end;
    const onlyHeading = s.units.every((u) => u.kind === 'heading');
    const path = s.path;
    const longParagraph = s.units.some((u) => u.kind !== 'table' && u.end - u.start > CHUNK_PARAGRAPH * 1.3);
    if (end - start <= CHUNK_MAX && !longParagraph) { ranges.push({ path, start, end, onlyHeading }); continue; }
    for (const p of cutSection(text, s)) ranges.push({ path, start: p.start, end: p.end, header: p.header });
  }

  /* A heading with nothing under it goes with the section after it; a tiny section joins the one before it under the same parent. */
  const merged = [];
  const parent = (r) => r.path.slice(0, -1).join('\u0000');
  for (const r of ranges) {
    const prev = merged[merged.length - 1];
    if (prev && prev.onlyHeading && !r.header && r.end - prev.start <= CHUNK_MAX) {
      merged[merged.length - 1] = { ...r, start: prev.start };
      continue;
    }
    if (prev && !prev.header && !r.header && !r.onlyHeading && r.end - r.start < TINY && prev.end - prev.start < TINY * 3
        && parent(prev) === parent(r) && r.end - prev.start <= CHUNK_TARGET) {
      const names = [...new Set([...(prev.names || [prev.path[prev.path.length - 1]]), r.path[r.path.length - 1]].filter(Boolean))];
      merged[merged.length - 1] = { ...prev, end: r.end, names, path: [...r.path.slice(0, -1), names.join(', ')].filter(Boolean) };
      continue;
    }
    merged.push(r);
  }

  return merged
    .map((r) => ({
      heading: r.path.join(' › ').slice(0, 300),
      content: `${r.header ? `${r.header}\n` : ''}${text.slice(r.start, r.end)}`.trim(),
      start: r.start,
      end: r.end,
    }))
    .filter((c) => c.content)
    .map((c, index) => ({ index, ...c }));
}

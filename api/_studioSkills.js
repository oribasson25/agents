/**
 * Design skills in and out of 8Legs Studio: the SKILL.md format Claude and
 * ChatGPT share (a folder with SKILL.md, references/, assets/, scripts/), a
 * .skill or .zip of one, a GitHub folder, a custom GPT's instructions pasted
 * in, or plain text.
 *
 * Nothing here runs a skill's scripts. They are kept with the skill, marked,
 * and stay off; an admin can let the Studio read them as instructions, never
 * execute them.
 */
import zlib from 'node:zlib';
import { safeFetch } from './_netGuard.js';
import { fail } from './_studioStore.js';

export const IMPORT_LIMITS = { zipBytes: 4 * 1024 * 1024, files: 60, textBytes: 200 * 1024, assetBytes: 3 * 1024 * 1024 };

/* ─────────────────── zip ─────────────────── */

let crcTable = null;
function crc32(buf) {
  if (!crcTable) {
    crcTable = new Uint32Array(256);
    for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; crcTable[n] = c >>> 0; }
  }
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** The files in a zip: [{ path, bytes }]. Folders and anything over the limits are left out. */
export function readZip(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 22) throw fail('That is not a zip file.');
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw fail('That is not a zip file.');
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  const out = [];
  let total = 0;
  for (let i = 0; i < count && p + 46 <= buf.length; i++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) break;
    const method = buf.readUInt16LE(p + 10);
    const csize = buf.readUInt32LE(p + 20);
    const usize = buf.readUInt32LE(p + 24);
    const nlen = buf.readUInt16LE(p + 28);
    const xlen = buf.readUInt16LE(p + 30);
    const clen = buf.readUInt16LE(p + 32);
    const local = buf.readUInt32LE(p + 42);
    const path = buf.toString('utf8', p + 46, p + 46 + nlen).replace(/\\/g, '/');
    p += 46 + nlen + xlen + clen;
    if (path.endsWith('/') || /(^|\/)(__MACOSX|\.DS_Store)(\/|$)/.test(path) || path.split('/').includes('..')) continue;
    if (usize > IMPORT_LIMITS.assetBytes * 2 || (total += usize) > 30 * 1024 * 1024) continue;
    if (local + 30 > buf.length || buf.readUInt32LE(local) !== 0x04034b50) continue;
    const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
    const data = buf.subarray(start, start + csize);
    let bytes;
    try {
      bytes = method === 0 ? Buffer.from(data) : method === 8 ? zlib.inflateRawSync(data, { maxOutputLength: IMPORT_LIMITS.assetBytes * 2 }) : null;
    } catch { bytes = null; }
    if (bytes) out.push({ path, bytes });
    if (out.length >= IMPORT_LIMITS.files) break;
  }
  return out;
}

/** A zip of files, stored (no compression): [{ path, bytes }] → Buffer. */
export function writeZip(files) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const f of files) {
    const name = Buffer.from(f.path, 'utf8');
    const data = Buffer.isBuffer(f.bytes) ? f.bytes : Buffer.from(String(f.bytes || ''), 'utf8');
    const crc = crc32(data);
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(0x0800, 6); lh.writeUInt16LE(0, 8);
    lh.writeUInt32LE(0, 10); lh.writeUInt32LE(crc, 14); lh.writeUInt32LE(data.length, 18); lh.writeUInt32LE(data.length, 22);
    lh.writeUInt16LE(name.length, 26); lh.writeUInt16LE(0, 28);
    locals.push(lh, name, data);
    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(20, 4); ch.writeUInt16LE(20, 6); ch.writeUInt16LE(0x0800, 8); ch.writeUInt16LE(0, 10);
    ch.writeUInt32LE(0, 12); ch.writeUInt32LE(crc, 16); ch.writeUInt32LE(data.length, 20); ch.writeUInt32LE(data.length, 24);
    ch.writeUInt16LE(name.length, 28); ch.writeUInt16LE(0, 30); ch.writeUInt16LE(0, 32); ch.writeUInt16LE(0, 34); ch.writeUInt16LE(0, 36);
    ch.writeUInt32LE(0, 38); ch.writeUInt32LE(offset, 42);
    centrals.push(ch, name);
    offset += 30 + name.length + data.length;
  }
  const central = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(central.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, central, end]);
}

/* ─────────────────── SKILL.md ─────────────────── */

/** `---\nname: x\ndescription: y\n---\nbody` → { meta, body }. */
export function parseSkillMd(text) {
  const t = String(text || '').replace(/^﻿/, '').replace(/\r\n/g, '\n');
  const m = t.match(/^---\n([\s\S]*?)\n---\n?([\s\S]*)$/);
  if (!m) return { meta: {}, body: t.trim() };
  const meta = {};
  let lastKey = null;
  for (const line of m[1].split('\n')) {
    const kv = line.match(/^([A-Za-z][\w-]*):\s*(.*)$/);
    if (kv) {
      lastKey = kv[1].toLowerCase();
      meta[lastKey] = kv[2].replace(/^["']|["']$/g, '').trim();
    } else if (lastKey && /^\s+\S/.test(line)) {
      meta[lastKey] = `${meta[lastKey]} ${line.trim()}`.trim();
    }
  }
  return { meta, body: m[2].trim() };
}

export function skillMd({ name, description, instructions }) {
  const safe = (v) => String(v || '').replace(/\n+/g, ' ').trim();
  return `---\nname: ${safe(name).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'design-skill'}\ndescription: ${safe(description)}\n---\n\n${String(instructions || '').trim()}\n`;
}

const TEXTY = /\.(md|markdown|txt|json|ya?ml|csv|html?|css|xml|svg|py|js|mjs|ts|sh|toml|ini)$/i;
const SCRIPT = /\.(py|js|mjs|ts|sh|bash|rb|ps1|bat)$/i;

function fileKind(path) {
  if (/(^|\/)scripts?\//i.test(path) || SCRIPT.test(path)) return 'script';
  if (/(^|\/)references?\//i.test(path) || /\.(md|txt)$/i.test(path)) return 'reference';
  if (/\.(pptx|potx|docx|dotx|xlsx|key)$/i.test(path)) return 'template';
  if (/(^|\/)assets?\//i.test(path) || /\.(png|jpe?g|webp|gif|svg|ttf|otf|woff2?)$/i.test(path)) return 'asset';
  return 'other';
}

/* Fonts a skill names, and what the brand kit has instead. */
const KNOWN_FONTS = ['Inter', 'Roboto', 'Open Sans', 'Lato', 'Montserrat', 'Poppins', 'Helvetica', 'Helvetica Neue', 'Arial', 'Georgia', 'Times New Roman', 'Calibri', 'Segoe UI', 'SF Pro', 'Playfair Display', 'Source Sans Pro', 'Source Serif Pro', 'Nunito', 'Raleway', 'Work Sans', 'DM Sans', 'Manrope', 'IBM Plex Sans', 'Space Grotesk', 'Plus Jakarta Sans', 'Heebo', 'Assistant', 'Rubik', 'Noto Sans', 'Merriweather', 'Oswald', 'Archivo', 'Outfit', 'Sora', 'Figtree', 'Geist', 'Lora', 'EB Garamond', 'Cormorant Garamond', 'Libre Baskerville', 'Crimson Pro', 'PT Sans', 'PT Serif', 'Fira Sans', 'Mulish', 'Karla', 'Barlow', 'Quicksand', 'Josefin Sans', 'Bebas Neue', 'Ubuntu', 'Cabin', 'Noto Serif', 'Inconsolata', 'JetBrains Mono', 'Frank Ruhl Libre', 'Secular One', 'Varela Round', 'Alef', 'Noto Sans Hebrew'];

export function fontsNamed(text) {
  const t = String(text || '');
  const found = new Set();
  /* As written: a font's name is capitalised, and "outfit" or "inter-" in a sentence is not a font. */
  for (const f of KNOWN_FONTS) if (new RegExp(`\\b${f.replace(/ /g, '\\s+')}\\b`).test(t)) found.add(f);
  for (const m of t.matchAll(/font(?:-family)?\s*[:=]\s*["']?([A-Z][\w ]{2,30}?)["',;\n)]/g)) found.add(m[1].trim());
  return [...found].slice(0, 8);
}

/* What kind of job a skill is for, from its words. */
export function guessKind(text) {
  const t = String(text || '').toLowerCase();
  const score = {
    presentation: (t.match(/\b(slide|slides|deck|presentation|pptx|powerpoint|keynote|מצגת|שקפים)\b/g) || []).length,
    video: (t.match(/\b(video|clip|reel|storyboard|scene|footage|tiktok|סרטון|וידאו)\b/g) || []).length,
    image: (t.match(/\b(image|picture|poster|post|banner|logo|illustration|thumbnail|instagram|תמונה|פוסט|באנר)\b/g) || []).length,
  };
  const best = Object.entries(score).sort((a, b) => b[1] - a[1])[0];
  return best && best[1] > 0 ? best[0] : 'any';
}

/**
 * A skill from what was uploaded, fetched or pasted, before it is saved:
 * `{ name, description, instructions, kind, files: [{ path, kind, size, text?, bytes? }], fonts, scripts, from }`.
 */
export function skillFromFiles(files, { from = 'claude', fallbackName = '' } = {}) {
  const list = files.filter((f) => f && f.path && f.bytes);
  /* The SKILL.md nearest the top is the skill; its folder is the root. */
  const mdFile = list.filter((f) => /(^|\/)skill\.md$/i.test(f.path)).sort((a, b) => a.path.split('/').length - b.path.split('/').length)[0]
    || list.find((f) => /(^|\/)(readme|instructions)\.md$/i.test(f.path))
    || list.find((f) => /\.md$/i.test(f.path));
  if (!mdFile) throw fail('No SKILL.md was found in it. A Claude or ChatGPT skill is a folder with a SKILL.md at its top.');
  const root = mdFile.path.includes('/') ? mdFile.path.slice(0, mdFile.path.lastIndexOf('/') + 1) : '';
  const { meta, body } = parseSkillMd(mdFile.bytes.toString('utf8'));
  const kept = [];
  for (const f of list) {
    if (f === mdFile) continue;
    if (root && !f.path.startsWith(root)) continue;
    const path = f.path.slice(root.length);
    const kind = fileKind(path);
    const isText = TEXTY.test(path) && f.bytes.length <= IMPORT_LIMITS.textBytes;
    kept.push({ path, kind, size: f.bytes.length, ...(isText ? { text: f.bytes.toString('utf8') } : { bytes: f.bytes.length <= IMPORT_LIMITS.assetBytes ? f.bytes : null }) });
  }
  const allText = [body, ...kept.filter((f) => f.text && f.kind !== 'script').map((f) => f.text)].join('\n');
  const name = String(meta.name || fallbackName || root.replace(/\/$/, '').split('/').pop() || 'Imported skill')
    .replace(/[-_]+/g, ' ').replace(/\s+/g, ' ').trim().replace(/^\w/, (c) => c.toUpperCase()).slice(0, 80);
  return {
    name,
    description: String(meta.description || '').slice(0, 1000),
    instructions: body.slice(0, 60000),
    kind: guessKind(`${meta.description || ''} ${body.slice(0, 4000)}`),
    files: kept,
    fonts: fontsNamed(allText),
    scripts: kept.filter((f) => f.kind === 'script').map((f) => f.path),
    from,
  };
}

/** A skill from pasted text: a SKILL.md, or a custom GPT's instructions. */
export function skillFromText(text, { from = 'paste', name = '' } = {}) {
  const t = String(text || '').trim();
  if (!t) throw fail('Paste the skill first.');
  const { meta, body } = parseSkillMd(t);
  return {
    name: String(meta.name || name || (from === 'chatgpt' ? 'Custom GPT' : 'Pasted skill')).replace(/[-_]+/g, ' ').slice(0, 80).replace(/^\w/, (c) => c.toUpperCase()),
    description: String(meta.description || '').slice(0, 1000),
    instructions: body.slice(0, 60000),
    kind: guessKind(`${meta.description || ''} ${body.slice(0, 4000)}`),
    files: [],
    fonts: fontsNamed(body),
    scripts: [],
    from,
  };
}

/* ─────────────────── GitHub ─────────────────── */

/**
 * A skill's folder from a GitHub link: a repository, a folder in it
 * (…/tree/<branch>/<path>) or its SKILL.md (…/blob/<branch>/<path>/SKILL.md).
 * Public repositories only.
 */
export async function filesFromGitHub(link, { fetchImpl } = {}) {
  const u = (() => { try { return new URL(String(link || '').trim()); } catch { return null; } })();
  if (!u || !/^(www\.)?github\.com$/i.test(u.hostname)) throw fail('Give a link to a folder on github.com.');
  const [owner, repo, mode, ref, ...rest] = u.pathname.replace(/^\/+|\/+$/g, '').split('/');
  if (!owner || !repo) throw fail('Give a link to a folder on github.com.');
  let path = rest.join('/');
  if (mode === 'blob' && /\.md$/i.test(path)) path = path.split('/').slice(0, -1).join('/');
  const branch = (mode === 'tree' || mode === 'blob') && ref ? ref : '';
  const get = async (url, raw = false) => {
    const r = await (fetchImpl || safeFetch)(url, { timeoutMs: 20_000, maxBytes: IMPORT_LIMITS.assetBytes, headers: { 'User-Agent': '8legs-studio', Accept: raw ? 'application/vnd.github.raw' : 'application/vnd.github+json' } });
    if (!r.ok) throw fail(r.status === 404 ? 'GitHub has no such public folder.' : `GitHub answered ${r.status}.`);
    return raw ? Buffer.from(await r.arrayBuffer()) : r.json();
  };
  const files = [];
  const walk = async (dir, depth) => {
    if (depth > 3 || files.length >= IMPORT_LIMITS.files) return;
    const q = branch ? `?ref=${encodeURIComponent(branch)}` : '';
    const list = await get(`https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/contents/${dir.split('/').map(encodeURIComponent).join('/')}${q}`);
    if (!Array.isArray(list)) throw fail('That link is a file, not a folder. Link the folder the SKILL.md is in.');
    for (const item of list) {
      if (files.length >= IMPORT_LIMITS.files) break;
      if (item.type === 'dir') await walk(item.path, depth + 1);
      else if (item.type === 'file' && item.size <= IMPORT_LIMITS.assetBytes && item.download_url) {
        files.push({ path: dir ? item.path.slice(dir.length + 1) : item.path, bytes: await get(item.download_url, true) });
      }
    }
  };
  await walk(path, 0);
  if (!files.length) throw fail('That folder is empty.');
  return { files, name: (path || repo).split('/').pop() };
}

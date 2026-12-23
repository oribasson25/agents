/**
 * Where 8Legs Studio keeps things (migration 058): creations, the files they
 * are made of, brand kits, design skills, and the clips being made.
 *
 * Files are base64 text in parts of PART_BYTES, so a video is never one value
 * the database or a function answer has to hold at once. The browser reaches
 * a file by a signed address (fileUrl), because <img> and <video> cannot send
 * the sign-in; ?id= handing out the address is where access is decided.
 */
import crypto from 'node:crypto';
import { sql } from './_db.js';
import { jwtSecret } from './_auth.js';

export const PART_BYTES = 2 * 1024 * 1024;
export const MAX_ASSET_BYTES = 60 * 1024 * 1024;
export const KINDS = ['image', 'video', 'presentation'];
const FILE_HOURS = 24 * 7;

export const newId = (prefix) => `${prefix}_${crypto.randomBytes(12).toString('base64url')}`;
const fail = (message, status = 400, code = '') => Object.assign(new Error(message), { status, code });
export { fail };

/* ─────────────────── files ─────────────────── */

function fileSig(id, exp) {
  return crypto.createHmac('sha256', `8legs-studio-file:${jwtSecret()}`).update(`${id}\n${exp}`).digest('base64url');
}

/** A signed address for one file, good for a week (rounded to the day, so it caches). */
export function fileUrl(id, now = Date.now()) {
  if (!id) return null;
  const day = 86400;
  const exp = (Math.floor(now / 1000 / day) + 1) * day + FILE_HOURS * 3600;
  return `/api/studio?${new URLSearchParams({ file: id, exp: String(exp), sig: fileSig(id, exp) })}`;
}

export function fileAllowed(id, exp, sig, now = Date.now()) {
  if (!id || !/^\d{1,12}$/.test(String(exp || '')) || typeof sig !== 'string' || Number(exp) * 1000 < now) return false;
  const want = Buffer.from(fileSig(id, Number(exp)));
  const got = Buffer.from(sig);
  return want.length === got.length && crypto.timingSafeEqual(want, got);
}

/** A signed address for an export (a PowerPoint), for a client that cannot send the sign-in. A day (an automation's Studio step: a week). */
export function exportUrl(kind, id, now = Date.now(), hours = 24) {
  const exp = Math.floor(now / 1000) + Math.max(1, Math.min(Number(hours) || 24, 24 * 7)) * 3600;
  const key = `${kind}:${id}`;
  return `/api/studio?${new URLSearchParams({ export: kind, id, exp: String(exp), sig: fileSig(key, exp) })}`;
}
export const exportAllowed = (kind, id, exp, sig, now) => fileAllowed(`${kind}:${id}`, exp, sig, now);

/** Keeps a file. `bytes` is a Buffer. Returns the asset row (without its bytes). */
export async function saveAsset({ orgId, userId = null, creationId = null, kind, mime, name = '', bytes, width = null, height = null, seconds = null, source = {} }) {
  if (!orgId) throw fail('No organization.', 400);
  if (!Buffer.isBuffer(bytes) || !bytes.length) throw fail('The file is empty.', 400);
  if (bytes.length > MAX_ASSET_BYTES) throw fail(`The file is larger than ${MAX_ASSET_BYTES / 1048576} MB.`, 413);
  const id = newId('as');
  const parts = Math.ceil(bytes.length / PART_BYTES);
  await sql`
    insert into studio_assets (id, org_id, creation_id, kind, mime, name, size, width, height, seconds, parts, source, created_by)
    values (${id}, ${orgId}, ${creationId}, ${kind}, ${String(mime || 'application/octet-stream').slice(0, 100)}, ${String(name).slice(0, 200)},
            ${bytes.length}, ${width}, ${height}, ${seconds}, ${parts}, ${JSON.stringify(source || {})}::jsonb, ${userId})
  `;
  for (let n = 0; n < parts; n++) {
    const piece = bytes.subarray(n * PART_BYTES, (n + 1) * PART_BYTES).toString('base64');
    await sql`insert into studio_asset_parts (asset_id, n, data) values (${id}, ${n}, ${piece})`;
  }
  return { id, org_id: orgId, kind, mime, name, size: bytes.length, width, height, seconds, parts };
}

/*
 * A file too large for one request (a video, a long recording) comes in
 * parts of PART_BYTES, in order. Its row is kept out of sight (size 0,
 * source.uploading) until the last part is in; a day later an upload that
 * never finished is thrown away (dropStaleUploads, from the Studio's cron).
 */
export async function startUpload({ orgId, userId = null, creationId = null, kind, mime, name = '', total, width = null, height = null, seconds = null }) {
  if (!orgId) throw fail('No organization.', 400);
  const id = newId('as');
  await sql`
    insert into studio_assets (id, org_id, creation_id, kind, mime, name, size, width, height, seconds, parts, source, created_by)
    values (${id}, ${orgId}, ${creationId}, ${kind}, ${String(mime || 'application/octet-stream').slice(0, 100)}, ${String(name).slice(0, 200)},
            0, ${width}, ${height}, ${seconds}, 0, ${JSON.stringify({ uploaded: true, uploading: true, total })}::jsonb, ${userId})
  `;
  return id;
}

export async function putUploadPart(id, orgId, n, bytes) {
  const row = await assetRow(id, orgId);
  if (!row || !(row.source || {}).uploading) throw fail('No such upload. Send the file again.', 404);
  const total = Number(row.source.total) || 0;
  if (!Number.isInteger(n) || n < 0 || n >= total) throw fail('That part is not one of this file\'s.', 400);
  if (!Buffer.isBuffer(bytes) || !bytes.length || bytes.length > PART_BYTES) throw fail('A part is at most 2 MB.', 400);
  if (n < total - 1 && bytes.length !== PART_BYTES) throw fail('Every part but the last is exactly 2 MB.', 400);
  await sql`
    insert into studio_asset_parts (asset_id, n, data) values (${id}, ${n}, ${bytes.toString('base64')})
    on conflict (asset_id, n) do update set data = excluded.data
  `;
  return { row, total };
}

/** The last part is in: the file becomes visible. Returns its row. */
export async function finishUpload(id, orgId) {
  const row = await assetRow(id, orgId);
  if (!row || !(row.source || {}).uploading) throw fail('No such upload. Send the file again.', 404);
  const total = Number(row.source.total) || 0;
  const [{ count }] = await sql`select count(*)::int as count from studio_asset_parts where asset_id = ${id}`;
  if (count !== total) throw fail('Some of the file did not arrive. Send it again.', 400);
  const [last] = await sql`select data from studio_asset_parts where asset_id = ${id} and n = ${total - 1}`;
  const size = (total - 1) * PART_BYTES + Buffer.from(last.data, 'base64').length;
  const source = { ...row.source };
  delete source.uploading;
  delete source.total;
  await sql`update studio_assets set size = ${size}, parts = ${total}, source = ${JSON.stringify(source)}::jsonb where id = ${id} and org_id = ${orgId}`;
  return { ...row, size, parts: total, source };
}

export async function dropStaleUploads() {
  const gone = await sql`delete from studio_assets where source->>'uploading' = 'true' and created_at < now() - interval '1 day' returning id`;
  return gone.length;
}

export async function assetRow(id, orgId = null) {
  const [row] = orgId
    ? await sql`select id, org_id, creation_id, kind, mime, name, size, width, height, seconds, parts, source, created_at from studio_assets where id = ${id} and org_id = ${orgId}`
    : await sql`select id, org_id, creation_id, kind, mime, name, size, width, height, seconds, parts, source, created_at from studio_assets where id = ${id}`;
  return row || null;
}

/** A file's bytes, whole (for a picture handed to a model, a skill exported). */
export async function assetBytes(id, orgId) {
  const row = await assetRow(id, orgId);
  if (!row) return null;
  const parts = await sql`select n, data from studio_asset_parts where asset_id = ${id} order by n`;
  return { row, bytes: Buffer.concat(parts.map((p) => Buffer.from(p.data, 'base64'))) };
}

/** A data: URL of a file, for a model that takes pictures inline. */
export async function assetDataUrl(id, orgId) {
  const got = await assetBytes(id, orgId);
  if (!got) return null;
  return `data:${got.row.mime || 'image/png'};base64,${got.bytes.toString('base64')}`;
}

/**
 * Answers a file request: ?file=&exp=&sig=. A range is served a part at a
 * time at most, so no answer is larger than a function may send.
 */
export async function sendFile(req, res) {
  const id = String(req.query.file || '').slice(0, 80);
  if (!fileAllowed(id, req.query.exp, req.query.sig)) return res.status(403).json({ error: 'This link has expired. Open the Studio again.' });
  const row = await assetRow(id);
  if (!row || (row.source || {}).uploading) return res.status(404).json({ error: 'No such file.' });
  const size = Number(row.size) || 0;
  let start = 0;
  let end = size - 1;
  let partial = false;
  const range = typeof req.headers.range === 'string' ? req.headers.range.match(/^bytes=(\d*)-(\d*)$/) : null;
  if (range) {
    partial = true;
    if (range[1] === '' && range[2] !== '') { start = Math.max(size - Number(range[2]), 0); }
    else { start = Number(range[1]) || 0; if (range[2] !== '') end = Math.min(Number(range[2]), size - 1); }
    if (start >= size || start > end) {
      res.writeHead(416, { 'Content-Range': `bytes */${size}` });
      return res.end();
    }
  }
  const download = req.query.download ? `attachment; filename="${String(row.name || id).replace(/[^\w.\- ]+/g, '_')}"` : 'inline';
  const headers = {
    'Content-Type': row.mime || 'application/octet-stream',
    'Accept-Ranges': 'bytes',
    'Cache-Control': 'private, max-age=604800, immutable',
    'Content-Disposition': download,
    'X-Content-Type-Options': 'nosniff',
  };
  /* An SVG made by a model is a picture, never a page that runs script. */
  if (/svg/i.test(row.mime || '')) headers['Content-Security-Policy'] = "default-src 'none'; style-src 'unsafe-inline'; sandbox";

  /* Asked for whole (a picture in a page, a download): sent whole, a part at a
     time as it is read, so no one piece is larger than a function may send. */
  if (!range && size > PART_BYTES) {
    res.writeHead(200, { ...headers, 'Content-Length': String(size) });
    const count = Number(row.parts) || Math.ceil(size / PART_BYTES);
    for (let n = 0; n < count; n++) {
      const [p] = await sql`select data from studio_asset_parts where asset_id = ${id} and n = ${n}`;
      if (!p) break;
      if (!res.write(Buffer.from(p.data, 'base64'))) await new Promise((ok) => res.once('drain', ok));
    }
    return res.end();
  }

  /* A range: at most one part's worth in one answer; a player asks again for the rest. */
  if (end - start + 1 > PART_BYTES) { end = start + PART_BYTES - 1; partial = true; }
  const first = Math.floor(start / PART_BYTES);
  const last = Math.floor(end / PART_BYTES);
  const parts = await sql`select n, data from studio_asset_parts where asset_id = ${id} and n between ${first} and ${last} order by n`;
  const buf = Buffer.concat(parts.map((p) => Buffer.from(p.data, 'base64')));
  const body = buf.subarray(start - first * PART_BYTES, end - first * PART_BYTES + 1);
  headers['Content-Length'] = String(body.length);
  if (partial) headers['Content-Range'] = `bytes ${start}-${end}/${size}`;
  res.writeHead(partial ? 206 : 200, headers);
  return res.end(body);
}

export const shapeAsset = (a) => (a ? {
  id: a.id, kind: a.kind, mime: a.mime, name: a.name, size: Number(a.size) || 0,
  width: a.width || null, height: a.height || null, seconds: a.seconds === null || a.seconds === undefined ? null : Number(a.seconds),
  url: fileUrl(a.id), at: a.created_at,
} : null);

export async function assetsOf(orgId, ids) {
  const list = [...new Set((ids || []).filter(Boolean).map(String))];
  if (!list.length) return {};
  const rows = await sql`select id, org_id, kind, mime, name, size, width, height, seconds, created_at from studio_assets where org_id = ${orgId} and id = any(${list}::text[])`;
  return Object.fromEntries(rows.map((r) => [r.id, shapeAsset(r)]));
}

/* ─────────────────── creations ─────────────────── */

export function shapeCreation(r, { full = false, assets = {} } = {}) {
  const out = {
    id: r.id, kind: r.kind, title: r.title, status: r.status,
    thumb: r.thumb ? fileUrl(r.thumb) : null, thumbId: r.thumb || null,
    costUsd: Number(r.cost_usd) || 0, error: r.error || null,
    createdBy: r.created_by_name || null, updatedAt: r.updated_at, createdAt: r.created_at,
  };
  if (!full) return out;
  return { ...out, spec: r.spec || {}, plan: r.plan || null, doc: r.doc || {}, assets };
}

export async function listCreations(orgId, { kind = '', limit = 60, q = '' } = {}) {
  const k = KINDS.includes(kind) ? kind : null;
  const needle = q ? `%${String(q).slice(0, 100).toLowerCase()}%` : null;
  return sql`
    select c.id, c.kind, c.title, c.status, c.thumb, c.cost_usd, c.error, c.created_at, c.updated_at, u.username as created_by_name
    from studio_creations c left join users u on u.id = c.created_by
    where c.org_id = ${orgId}
      and (${k}::text is null or c.kind = ${k})
      and (${needle}::text is null or lower(c.title) like ${needle} or lower(c.spec->>'words') like ${needle})
    order by c.updated_at desc
    limit ${Math.min(Math.max(Number(limit) || 60, 1), 200)}
  `;
}

export async function creationRow(id, orgId) {
  const [r] = await sql`
    select c.*, u.username as created_by_name
    from studio_creations c left join users u on u.id = c.created_by
    where c.id = ${String(id || '')} and c.org_id = ${orgId}
  `;
  return r || null;
}

export async function insertCreation({ orgId, userId, kind, title, status = 'draft', spec = {}, plan = null, doc = {} }) {
  const id = newId('cr');
  await sql`
    insert into studio_creations (id, org_id, kind, title, status, spec, plan, doc, created_by, updated_by)
    values (${id}, ${orgId}, ${kind}, ${String(title || '').slice(0, 200)}, ${status}, ${JSON.stringify(spec)}::jsonb,
            ${plan ? JSON.stringify(plan) : null}::jsonb, ${JSON.stringify(doc || {})}::jsonb, ${userId}, ${userId})
  `;
  return id;
}

/** Changes the fields given (undefined leaves one as it is). */
export async function updateCreation(id, orgId, userId, { title, status, spec, plan, doc, thumb, error, addCost } = {}) {
  await sql`
    update studio_creations set
      title      = coalesce(${title === undefined ? null : String(title).slice(0, 200)}::text, title),
      status     = coalesce(${status === undefined ? null : status}::text, status),
      spec       = coalesce(${spec === undefined ? null : JSON.stringify(spec)}::jsonb, spec),
      plan       = case when ${plan === undefined} then plan else ${plan === undefined || plan === null ? null : JSON.stringify(plan)}::jsonb end,
      doc        = coalesce(${doc === undefined ? null : JSON.stringify(doc)}::jsonb, doc),
      thumb      = case when ${thumb === undefined} then thumb else ${thumb || null}::text end,
      error      = case when ${error === undefined} then error else ${error || null}::text end,
      cost_usd   = cost_usd + ${Number(addCost) || 0},
      updated_by = coalesce(${userId || null}::text, updated_by),
      updated_at = now()
    where id = ${id} and org_id = ${orgId}
  `;
}

export async function deleteCreation(id, orgId) {
  await sql`delete from studio_asset_parts where asset_id in (select id from studio_assets where creation_id = ${id} and org_id = ${orgId})`;
  await sql`delete from studio_assets where creation_id = ${id} and org_id = ${orgId}`;
  const gone = await sql`delete from studio_creations where id = ${id} and org_id = ${orgId} returning id`;
  return gone.length > 0;
}

/* ─────────────────── brand kits ─────────────────── */

export const shapeKit = (r, assets = {}) => (r ? {
  id: r.id, name: r.name, isDefault: !!r.is_default, ...cleanKit(r.kit || {}),
  logoUrls: Object.fromEntries((((r.kit || {}).logos) || []).filter((l) => l && l.assetId).map((l) => [l.assetId, (assets[l.assetId] && assets[l.assetId].url) || fileUrl(l.assetId)])),
  updatedAt: r.updated_at,
} : null);

const HEX = /^#[0-9a-f]{6}$/i;
const COLOR_ROLES = ['primary', 'ink', 'page', 'card', 'quiet', 'accent', 'live', 'other'];
const FONT_ROLES = ['heading', 'body', 'hebrew', 'mono', 'other'];
const LOGO_ROLES = ['main', 'mark', 'dark', 'other'];

/** What a brand kit holds, whatever was sent. */
export function cleanKit(k = {}) {
  const colors = (Array.isArray(k.colors) ? k.colors : []).slice(0, 16)
    .map((c) => ({ name: String((c && c.name) || '').slice(0, 40), hex: String((c && c.hex) || '').trim().toUpperCase(), role: COLOR_ROLES.includes(c && c.role) ? c.role : 'other' }))
    .filter((c) => HEX.test(c.hex));
  const fonts = (Array.isArray(k.fonts) ? k.fonts : []).slice(0, 8)
    .map((f) => ({ role: FONT_ROLES.includes(f && f.role) ? f.role : 'other', family: String((f && f.family) || '').replace(/[^\p{L}\p{N} \-']/gu, '').trim().slice(0, 60), weight: String((f && f.weight) || '').replace(/[^\d ,/]/g, '').slice(0, 20) }))
    .filter((f) => f.family);
  const logos = (Array.isArray(k.logos) ? k.logos : []).slice(0, 6)
    .map((l) => ({ role: LOGO_ROLES.includes(l && l.role) ? l.role : 'other', assetId: String((l && l.assetId) || '').slice(0, 80) }))
    .filter((l) => l.assetId);
  return {
    colors, fonts, logos,
    look: String(k.look || '').slice(0, 2000),
    voice: String(k.voice || '').slice(0, 2000),
    source: k.source && typeof k.source === 'object' ? { type: String(k.source.type || '').slice(0, 20), url: String(k.source.url || '').slice(0, 500) } : null,
  };
}

export async function listKits(orgId) {
  return sql`select * from studio_brand_kits where org_id = ${orgId} order by is_default desc, name`;
}
export async function kitRow(id, orgId) {
  if (!id) return null;
  const [r] = await sql`select * from studio_brand_kits where id = ${String(id)} and org_id = ${orgId}`;
  return r || null;
}
export async function defaultKit(orgId) {
  const [r] = await sql`select * from studio_brand_kits where org_id = ${orgId} order by is_default desc, updated_at desc limit 1`;
  return r || null;
}

export async function saveKit(orgId, userId, given = {}) {
  const name = String(given.name || '').trim().slice(0, 80) || 'Brand kit';
  const kit = cleanKit(given);
  let id = given.id ? String(given.id) : null;
  if (id && !(await kitRow(id, orgId))) throw fail('No such brand kit.', 404);
  const [{ n }] = await sql`select count(*)::int as n from studio_brand_kits where org_id = ${orgId}`;
  const makeDefault = given.isDefault === true || (!id && n === 0);
  if (makeDefault) await sql`update studio_brand_kits set is_default = false where org_id = ${orgId}`;
  if (id) {
    await sql`
      update studio_brand_kits set name = ${name}, kit = ${JSON.stringify(kit)}::jsonb,
        is_default = case when ${makeDefault} then true else is_default end,
        updated_by = ${userId}, updated_at = now()
      where id = ${id} and org_id = ${orgId}
    `;
  } else {
    id = newId('bk');
    await sql`
      insert into studio_brand_kits (id, org_id, name, is_default, kit, created_by, updated_by)
      values (${id}, ${orgId}, ${name}, ${makeDefault}, ${JSON.stringify(kit)}::jsonb, ${userId}, ${userId})
    `;
  }
  return kitRow(id, orgId);
}

export async function deleteKit(id, orgId) {
  const gone = await sql`delete from studio_brand_kits where id = ${String(id)} and org_id = ${orgId} returning id, is_default`;
  if (gone.length && gone[0].is_default) {
    await sql`update studio_brand_kits set is_default = true where id = (select id from studio_brand_kits where org_id = ${orgId} order by updated_at desc limit 1)`;
  }
  return gone.length > 0;
}

/* ─────────────────── design skills ─────────────────── */

export const SKILL_KINDS = ['any', 'image', 'video', 'presentation'];
const FILE_KINDS = ['reference', 'asset', 'script', 'template', 'other'];

export function cleanSkillFiles(files) {
  return (Array.isArray(files) ? files : []).slice(0, 60).map((f) => ({
    path: String((f && f.path) || '').replace(/\\/g, '/').replace(/^\/+/, '').slice(0, 200),
    kind: FILE_KINDS.includes(f && f.kind) ? f.kind : 'other',
    size: Math.max(Number(f && f.size) || 0, 0),
    text: typeof (f && f.text) === 'string' ? f.text.slice(0, 60000) : undefined,
    assetId: f && f.assetId ? String(f.assetId).slice(0, 80) : undefined,
  })).filter((f) => f.path);
}

export const shapeSkill = (r, { full = true } = {}) => (r ? {
  id: r.id, name: r.name, kind: r.kind, description: r.description,
  autoPick: !!r.auto_pick, brandKitId: r.brand_kit_id || null, models: r.models || {},
  source: r.source || {}, scriptsOn: !!r.scripts_on,
  fileCount: Array.isArray(r.files) ? r.files.length : 0,
  ...(full ? { instructions: r.instructions, files: (r.files || []).map((f) => ({ ...f, url: f.assetId ? fileUrl(f.assetId) : undefined })) } : {}),
  updatedAt: r.updated_at,
} : null);

export async function listSkills(orgId) {
  return sql`select * from studio_skills where org_id = ${orgId} order by updated_at desc`;
}
export async function skillRow(id, orgId) {
  if (!id) return null;
  const [r] = await sql`select * from studio_skills where id = ${String(id)} and org_id = ${orgId}`;
  return r || null;
}

export async function saveSkill(orgId, userId, given = {}, { canScripts = false } = {}) {
  const was = given.id ? await skillRow(given.id, orgId) : null;
  if (given.id && !was) throw fail('No such design skill.', 404);
  const name = String(given.name ?? (was && was.name) ?? '').trim().slice(0, 80);
  if (!name) throw fail('A design skill needs a name.');
  const kind = SKILL_KINDS.includes(given.kind) ? given.kind : (was ? was.kind : 'any');
  const description = String(given.description ?? (was && was.description) ?? '').slice(0, 1000);
  const instructions = String(given.instructions ?? (was && was.instructions) ?? '').slice(0, 60000);
  const autoPick = given.autoPick === undefined ? (was ? !!was.auto_pick : true) : !!given.autoPick;
  const brandKitId = given.brandKitId === undefined ? (was ? was.brand_kit_id : null) : (given.brandKitId ? String(given.brandKitId).slice(0, 80) : null);
  const models = given.models && typeof given.models === 'object'
    ? Object.fromEntries(['image', 'video', 'writer', 'voice'].filter((k) => typeof given.models[k] === 'string').map((k) => [k, given.models[k].slice(0, 120)]))
    : (was ? was.models : {});
  const files = given.files === undefined ? (was ? was.files : []) : cleanSkillFiles(given.files);
  const source = given.source && typeof given.source === 'object'
    ? { from: String(given.source.from || 'written').slice(0, 20), url: String(given.source.url || '').slice(0, 500), name: String(given.source.name || '').slice(0, 200), at: new Date().toISOString() }
    : (was ? was.source : { from: 'written' });
  /* Turning an imported skill's scripts on is the admin's call alone. */
  let scriptsOn = was ? !!was.scripts_on : false;
  if (given.scriptsOn !== undefined && !!given.scriptsOn !== scriptsOn) {
    if (!canScripts) throw fail('Only the organization\'s admin can turn a skill\'s scripts on or off.', 403);
    scriptsOn = !!given.scriptsOn;
  }
  const id = was ? was.id : newId('sk');
  if (was) {
    await sql`
      update studio_skills set name = ${name}, kind = ${kind}, description = ${description}, instructions = ${instructions},
        auto_pick = ${autoPick}, brand_kit_id = ${brandKitId}, models = ${JSON.stringify(models || {})}::jsonb,
        files = ${JSON.stringify(files || [])}::jsonb, source = ${JSON.stringify(source || {})}::jsonb, scripts_on = ${scriptsOn},
        updated_by = ${userId}, updated_at = now()
      where id = ${id} and org_id = ${orgId}
    `;
  } else {
    await sql`
      insert into studio_skills (id, org_id, name, kind, description, instructions, auto_pick, brand_kit_id, models, files, source, scripts_on, created_by, updated_by)
      values (${id}, ${orgId}, ${name}, ${kind}, ${description}, ${instructions}, ${autoPick}, ${brandKitId},
              ${JSON.stringify(models || {})}::jsonb, ${JSON.stringify(files || [])}::jsonb, ${JSON.stringify(source || {})}::jsonb, ${scriptsOn}, ${userId}, ${userId})
    `;
  }
  return skillRow(id, orgId);
}

export async function deleteSkill(id, orgId) {
  const [r] = await sql`select files from studio_skills where id = ${String(id)} and org_id = ${orgId}`;
  if (!r) return false;
  const assetIds = (r.files || []).map((f) => f.assetId).filter(Boolean);
  if (assetIds.length) await sql`delete from studio_assets where org_id = ${orgId} and id = any(${assetIds}::text[])`;
  await sql`delete from studio_skills where id = ${String(id)} and org_id = ${orgId}`;
  return true;
}

/* ─────────────────── jobs ─────────────────── */

export async function insertJob({ orgId, userId, creationId, target, kind = 'video', model, request, providerId = null, pollingUrl = null, status = 'running', hold = null, estUsd = 0 }) {
  const id = newId('jb');
  await sql`
    insert into studio_jobs (id, org_id, creation_id, target, kind, model, request, provider_id, polling_url, status, hold, est_usd, created_by)
    values (${id}, ${orgId}, ${creationId}, ${String(target || '')}, ${kind}, ${model}, ${JSON.stringify(request || {})}::jsonb,
            ${providerId}, ${pollingUrl}, ${status}, ${hold ? JSON.stringify(hold) : null}::jsonb, ${estUsd}, ${userId})
  `;
  return id;
}

export async function jobsOf(creationId, orgId) {
  return sql`
    select id, target, kind, model, status, progress, asset_id, error, est_usd, cost_usd, created_at, updated_at
    from studio_jobs where creation_id = ${creationId} and org_id = ${orgId}
    order by created_at
  `;
}

/** The latest job for each scene: { [target]: { status, progress, assetId, url, error, model } }. */
export function clipsOf(jobs) {
  const out = {};
  for (const j of jobs) {
    /* A clip made again keeps showing the one before until the new one is there. */
    const was = out[j.target];
    const assetId = j.asset_id || (was && was.assetId) || null;
    out[j.target] = {
      jobId: j.id, status: j.status, progress: j.progress === null || j.progress === undefined ? null : Number(j.progress),
      assetId, url: assetId ? fileUrl(assetId) : null, error: j.error || null, model: j.model,
      kind: j.kind, startedAt: j.created_at,
    };
  }
  return out;
}

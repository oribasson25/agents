/**
 * 8Legs Studio, end to end: plan a creation from words, make it, change it in
 * words, and keep the organization's brand kits and design skills.
 * api/studio.js answers the browser and MCP with these.
 *
 *   plan  → reads the platform, improves the prompt, picks the skill and the
 *           model, proposes the outline / the video's prompt / the picture
 *           brief, and says what it will cost. Nothing is made or paid for
 *           but the plan.
 *   make  → makes it: the slides and their pictures, the pictures, or the
 *           video, which its model makes whole (a job that arrives within
 *           minutes; each time it is made again is another take). Media is on
 *           8Legs tokens only.
 *
 * A picture or a video is the model's own finished work: nothing is laid over
 * it. Only a presentation is edited by hand.
 */
import { sql } from './_db.js';
import { mediaReady } from './_llm.js';
import { readDocuments, OCR_LIMITS } from './_ocr.js';
import { safeFetch } from './_netGuard.js';
import { internalSecret } from './_auth.js';
import { llmFetch, replyText } from './_llm.js';
import {
  fail, fileUrl, saveAsset, assetsOf, assetBytes, shapeCreation, listCreations, creationRow, insertCreation, updateCreation, deleteCreation,
  listKits, kitRow, defaultKit, saveKit, shapeKit, listSkills, skillRow, saveSkill, shapeSkill, jobsOf, clipsOf, KINDS,
  PART_BYTES, MAX_ASSET_BYTES, startUpload, putUploadPart, finishUpload,
} from './_studioStore.js';
import { studioModels, estimatePlan, priceFactor, preferred, fitAspect, fitDuration, videoPerSecond } from './_studioModels.js';
import { bestVideoResolution, frameLine } from './_studioCraft.js';
import { makeImages, startClip, advanceJobs, sniffMedia, imageSize } from './_studioGen.js';
import {
  writerCfg, readPlatform, platformItems, planCreation, writeDeck, normalizeSlides,
  changeInWords, rewriteFilm, imageEditPrompt, readWebsite, proposeKit, writeSkill, newKey, cleanWords,
} from './_studioPlan.js';
import { readZip, skillFromFiles, skillFromText, filesFromGitHub, IMPORT_LIMITS } from './_studioSkills.js';

const clip = (v, n) => { const t = String(v == null ? '' : v); return t.length > n ? `${t.slice(0, n)}…` : t; };
const ASSET_ID = /^as_[A-Za-z0-9_-]{16}$/;

/* ─────────────────── who may do what ─────────────────── */

export const canMake = (me) => !!me && (me.isPlatformAdmin || me.orgRole === 'admin' || me.orgAccess === 'edit');
export const isAdmin = (me) => !!me && (me.isPlatformAdmin || me.orgRole === 'admin');
function needMake(me) {
  if (!canMake(me)) throw fail('Only your organization\'s admin and members who can create things can make in the Studio.', 403, 'FORBIDDEN');
}

const metaOf = (me, creationId = null) => ({ orgId: me.orgId, userId: me.userId, source: 'studio', ...(creationId ? { itemType: 'studio', itemId: creationId } : {}) });

/* ─────────────────── themes ─────────────────── */

export const DEFAULT_THEME = {
  name: '',
  colors: { primary: '#2F6FEB', ink: '#0F172A', page: '#FFFFFF', card: '#F1F5F9', quiet: '#64748B', accent: '#F59E0B', live: '#16A34A' },
  fonts: { heading: 'Plus Jakarta Sans', body: 'Plus Jakarta Sans', hebrew: 'Heebo', mono: 'JetBrains Mono' },
  logoId: null, logoDarkId: null, look: '',
};

/** What a creation is drawn with, from a brand kit (or the default). */
export function themeOf(kitRowOrNull) {
  if (!kitRowOrNull) return { ...DEFAULT_THEME, colors: { ...DEFAULT_THEME.colors }, fonts: { ...DEFAULT_THEME.fonts } };
  const k = kitRowOrNull.kit || {};
  const colors = { ...DEFAULT_THEME.colors };
  for (const c of k.colors || []) if (c.role && c.role !== 'other' && !colors[`_${c.role}`]) { colors[c.role] = c.hex; colors[`_${c.role}`] = true; }
  for (const key of Object.keys(colors)) if (key.startsWith('_')) delete colors[key];
  const fonts = { ...DEFAULT_THEME.fonts };
  for (const f of k.fonts || []) if (f.role && f.role !== 'other') fonts[f.role] = f.family;
  if (!(k.fonts || []).some((f) => f.role === 'body')) fonts.body = fonts.heading;
  const logo = (role) => ((k.logos || []).find((l) => l.role === role) || {}).assetId || null;
  return { name: kitRowOrNull.name, kitId: kitRowOrNull.id, colors, fonts, logoId: logo('main') || logo('mark') || ((k.logos || [])[0] || {}).assetId || null, logoDarkId: logo('dark'), look: clip(k.look, 600) };
}

/* Every file a creation's doc points at, so the editor gets their addresses. */
function assetIdsIn(v, out = new Set()) {
  if (typeof v === 'string') { if (ASSET_ID.test(v)) out.add(v); }
  else if (Array.isArray(v)) v.forEach((x) => assetIdsIn(x, out));
  else if (v && typeof v === 'object') Object.values(v).forEach((x) => assetIdsIn(x, out));
  return out;
}

/** One creation as the editor needs it: doc, plan, the addresses of its files, and its clips' progress. */
export async function creationFull(id, me, { advance = true } = {}) {
  let r = await creationRow(id, me.orgId);
  if (!r) throw fail('No such creation.', 404);
  if (advance && r.kind === 'video') {
    await advanceJobs({ creationId: r.id, limit: 6 }).catch(() => 0);
    const jobs = await jobsOf(r.id, me.orgId);
    const open = jobs.some((j) => j.status === 'pending' || j.status === 'running');
    if (r.status === 'making' && !open) {
      await updateCreation(r.id, me.orgId, null, { status: 'ready' });
      r = await creationRow(id, me.orgId);
    }
  }
  const jobs = r.kind === 'video' ? await jobsOf(r.id, me.orgId) : [];
  const clips = clipsOf(jobs);
  const ids = assetIdsIn(r.doc);
  for (const c of Object.values(clips)) if (c.assetId) ids.add(c.assetId);
  const assets = await assetsOf(me.orgId, [...ids]);
  return { ...shapeCreation(r, { full: true, assets }), clips, canEdit: canMake(me) };
}

/* ─────────────────── the Studio's front page ─────────────────── */

function previewOf(r) {
  const doc = r.doc || {};
  if (r.kind === 'image') return { aspect: doc.aspect || '1:1', url: doc.base ? fileUrl(doc.base) : null };
  if (r.kind === 'presentation') {
    const s = (doc.slides || [])[0] || null;
    return { aspect: '16:9', slide: s, theme: doc.theme || null, imageUrl: s && s.image && s.image.assetId ? fileUrl(s.image.assetId) : null, logoUrl: doc.theme && doc.theme.logoId ? fileUrl(doc.theme.logoId) : null };
  }
  const scenes = doc.scenes || [];   // a video made before it was made whole
  const pic = scenes.find((s) => s.imageId);
  return { aspect: doc.aspect || '9:16', clipUrl: r.clip_id ? fileUrl(r.clip_id) : null, imageUrl: pic ? fileUrl(pic.imageId) : null, seconds: Number(doc.seconds) || scenes.reduce((t, s) => t + (Number(s.seconds) || 0), 0) };
}

export async function listWithPreviews(me, { kind = '', q = '', limit = 60 } = {}) {
  const rows = await listCreations(me.orgId, { kind, q, limit });
  if (!rows.length) return [];
  const extra = await sql`
    select c.id, c.doc, coalesce(
      (select asset_id from studio_jobs j where j.creation_id = c.id and j.status = 'done' and j.target = c.doc->>'pick' order by j.created_at desc limit 1),
      (select asset_id from studio_jobs j where j.creation_id = c.id and j.status = 'done' order by j.created_at limit 1)) as clip_id
    from studio_creations c where c.id = any(${rows.map((r) => r.id)}::text[])
  `;
  const byId = new Map(extra.map((x) => [x.id, x]));
  return rows.map((r) => {
    const x = byId.get(r.id) || {};
    return { ...shapeCreation(r), preview: previewOf({ ...r, doc: x.doc, clip_id: x.clip_id }) };
  });
}

export async function overview(user, me) {
  const [ready, kits, skills, recent, counts] = await Promise.all([
    mediaReady({ orgId: me.orgId }, { orgId: me.orgId, userId: me.userId }),
    listKits(me.orgId),
    listSkills(me.orgId),
    listWithPreviews(me, { limit: 12 }),
    sql`select kind, count(*)::int as n from studio_creations where org_id = ${me.orgId} group by kind`,
  ]);
  const kitAssets = await assetsOf(me.orgId, kits.flatMap((k) => ((k.kit || {}).logos || []).map((l) => l.assetId)));
  return {
    canMake: canMake(me), isAdmin: isAdmin(me),
    media: ready,
    kits: kits.map((k) => shapeKit(k, kitAssets)),
    skills: skills.map((s) => shapeSkill(s, { full: false })),
    recent,
    counts: Object.fromEntries(counts.map((c) => [c.kind, c.n])),
  };
}

export async function modelsFor(me) {
  const models = await studioModels();
  const factor = await priceFactor(me.orgId);
  const price = (v) => (v === null || v === undefined ? null : Math.round(v * factor * 10000) / 10000);
  return {
    image: models.image.map((m) => ({ id: m.id, name: m.name, maker: m.maker, about: m.about, aspects: m.aspects, resolutions: m.resolutions, takesImages: m.takesImages, editOnly: m.editOnly, vector: m.vector, transparent: m.background.includes('transparent'), price: price(m.price), created: m.created })),
    /* A video's price a second as it is made: 1080p (or the sharpest under it), with sound when the model makes it. */
    video: models.video.filter((m) => m.fromWords).map((m) => ({ id: m.id, name: m.name, maker: m.maker, about: m.about, durations: m.durations, resolutions: m.resolutions, aspects: m.aspects, audio: m.audio, perSecond: price(videoPerSecond(m, { resolution: bestVideoResolution(m, '1080p') || '720p', audio: !!m.audio }) ?? m.perSecond), created: m.created })),
    preferred: { image: preferred(models.image.filter((m) => !m.editOnly), 'image'), video: preferred(models.video.filter((m) => m.fromWords), 'video') },
    markup: factor,
  };
}

/* ─────────────────── plan ─────────────────── */

/**
 * A plan from words. Creates the creation (status "planned") or re-plans one.
 * body: { id?, kind, words, about: [{ kind, id }], brandKitId, skillId, model, improve, settings, writer }
 */
export async function plan(user, me, body) {
  needMake(me);
  const kind = KINDS.includes(body.kind) ? body.kind : null;
  if (!kind) throw fail('Say what to make: a presentation, a video or a picture.');
  const words = String(body.words || '').trim();
  if (words.length < 3) throw fail('Say in a few words what you want.');
  const cfg = await writerCfg(me.userId, body.writer || '');
  const models = await studioModels();
  const kit = body.brandKitId === 'none' ? null : (await kitRow(body.brandKitId, me.orgId)) || (await defaultKit(me.orgId));
  const skills = await listSkills(me.orgId);
  const pinnedSkill = body.skillId ? skills.find((s) => s.id === body.skillId) || null : null;
  const platform = await readPlatform(user, me, body.about || [], words);
  const settings = cleanSettings(kind, body.settings);
  const meta = metaOf(me, body.id || null);
  const p = await planCreation({
    cfg, meta, kind, words, improve: body.improve !== false, platform, kit, skills, pinnedSkill,
    models, modelPinned: body.model && body.model !== 'auto' ? String(body.model) : '', settings,
  });
  const spec = {
    words, improve: body.improve !== false, about: (body.about || []).slice(0, 5), brandKitId: kit ? kit.id : null, brandKitName: kit ? kit.name : null,
    skillId: p.skill ? p.skill.id : null, skillName: p.skill ? p.skill.name : null, skillAuto: !pinnedSkill,
    model: p.model.id, modelAuto: p.model.auto, modelWhy: p.model.why, writer: cfg.model, settings: { ...settings, aspect: p.aspect },
    read: platform.items,
  };
  const factor = await priceFactor(me.orgId);
  const est = estimatePlan({ kind, plan: p, models, spec });
  const estimate = { usd: Math.round(est.usd * factor * 100) / 100, parts: est.parts.map((x) => ({ ...x, usd: Math.round(x.usd * factor * 1000) / 1000 })), minutes: Math.ceil(est.minutes) };
  const stored = { ...p, estimate };
  /* A picture in a brand kit with a logo carries that logo, unless the person turns it off in review. */
  if (kind === 'image' && themeOf(kit).logoId) stored.logo = true;
  let id = body.id ? String(body.id) : null;
  if (id) {
    const r = await creationRow(id, me.orgId);
    if (!r) throw fail('No such creation.', 404);
    await updateCreation(id, me.orgId, me.userId, { title: p.title, status: 'planned', spec, plan: stored, error: null });
  } else {
    id = await insertCreation({ orgId: me.orgId, userId: me.userId, kind, title: p.title, status: 'planned', spec, plan: stored, doc: {} });
  }
  const media = kind === 'presentation' ? { ok: true } : await mediaReady(cfg, meta);
  return { creation: await creationFull(id, me, { advance: false }), media };
}

function cleanSettings(kind, s = {}) {
  const out = {};
  if (s && typeof s === 'object') {
    if (['16:9', '9:16', '1:1', '4:5', '4:3', '3:4'].includes(s.aspect)) out.aspect = s.aspect;
    if (kind === 'image') { out.count = Math.max(1, Math.min(Number(s.count) || 4, 4)); if (['1K', '2K', '4K'].includes(s.resolution)) out.resolution = s.resolution; if (s.transparent) out.transparent = true; }
    /* A video's length: only when they chose one; else the plan says what the idea needs. */
    if (kind === 'video' && Number(s.seconds) > 0) out.seconds = Math.max(2, Math.min(Math.round(Number(s.seconds)), 45));
    if (kind === 'presentation') { out.slides = Math.max(3, Math.min(Number(s.slides) || 8, 25)); out.pictures = s.pictures !== false; }
    if (typeof s.audience === 'string') out.audience = clip(s.audience, 200);
  }
  return out;
}

/* ─────────────────── make ─────────────────── */

async function inBatches(items, size, fn) {
  const out = [];
  for (let i = 0; i < items.length; i += size) out.push(...await Promise.all(items.slice(i, i + size).map(fn)));
  return out;
}

const errText = (err) => String((err && err.message) || err || 'failed').slice(0, 300);

/**
 * Makes a planned creation. body: { id, plan?: the plan as the person edited
 * it in review, useImproved?: false to make it from their own words }.
 */
export async function make(user, me, body) {
  needMake(me);
  const r = await creationRow(body.id, me.orgId);
  if (!r) throw fail('No such creation.', 404);
  if (!r.plan) throw fail('Plan it first.');
  if (r.status === 'making') throw fail('It is being made already.', 409);
  const spec = { ...(r.spec || {}) };
  const p = { ...(r.plan || {}) };
  if (body.plan && typeof body.plan === 'object') {
    for (const k of ['improved', 'imagePrompt', 'words', 'count', 'logo', 'prompt', 'what', 'seconds', 'slides', 'aspect', 'title']) if (body.plan[k] !== undefined) p[k] = body.plan[k];
  }
  /* Their own words, as they wrote them, are what the model gets. */
  if (body.useImproved === false) { p.improved = spec.words; if (r.kind === 'image') { p.imagePrompt = spec.words; p.words = []; } if (r.kind === 'video') p.prompt = spec.words; }
  if (body.model && body.model !== 'auto') { spec.model = String(body.model); spec.modelAuto = false; }
  const cfg = await writerCfg(me.userId);
  const meta = metaOf(me, r.id);
  const kit = spec.brandKitId ? await kitRow(spec.brandKitId, me.orgId) : null;
  const theme = themeOf(kit);
  const skill = spec.skillId ? await skillRow(spec.skillId, me.orgId) : null;
  await updateCreation(r.id, me.orgId, me.userId, { status: 'making', plan: p, spec, error: null, title: p.title || r.title });
  try {
    if (r.kind === 'image') await makeImage({ r, me, cfg, meta, p, spec, theme, kit });
    else if (r.kind === 'presentation') await makeDeck({ r, me, user, cfg, meta, p, spec, theme, kit, skill });
    else await makeVideo({ r, me, user, cfg, meta, p, spec, theme, kit });
  } catch (err) {
    /* Another take that could not start leaves the video as it was. */
    const made = r.kind === 'video' && r.doc && (r.doc.takes || []).length > 0;
    await updateCreation(r.id, me.orgId, me.userId, made ? { status: 'ready' } : { status: 'failed', error: errText(err) });
    throw err;
  }
  return { creation: await creationFull(r.id, me, { advance: false }) };
}

/* The brand's look and palette, for a model — only when a brand kit is used: without one, the picture keeps the colours its brief chose. */
export const lookLine = (theme) => (!theme || !theme.kitId ? '' : [theme.look ? `Brand look: ${theme.look}` : '', `Brand palette: ${Object.entries(theme.colors).filter(([k]) => ['primary', 'ink', 'page', 'accent'].includes(k)).map(([k, v]) => `${k} ${v}`).join(', ')}.`].filter(Boolean).join(' '));

/** A still for a slide or a scene: the brief, the brand, and no words in it (the slide or the video carries the words). */
export const stillPrompt = (prompt, theme) => [prompt, lookLine(theme), 'A finished, professionally lit and colour-graded photograph or illustration. No words, letters, captions or logos in the picture.'].filter(Boolean).join('\n\n');

/** What the picture model is told about the words it writes: each exactly, and nothing else. */
export function wordsLine(words, language) {
  const role = { headline: 'the headline', sub: 'the line under it', cta: 'the button', note: 'the small print' };
  const rtl = words.some((w) => /[֐-׿؀-ۿ]/.test(w.text));
  return `The words in the picture, spelled exactly, letter for letter${rtl ? ` (${/[֐-׿]/.test(words.map((w) => w.text).join('')) ? 'Hebrew' : 'Arabic'}, written right to left, each letter correct)` : ''}: ${words.map((w) => `${role[w.role] || 'a line'} "${w.text}"`).join('; ')}. No other words, letters or numbers anywhere in the picture.`;
}

/** What a picture model is told about the brand's logo it is handed as a reference picture. */
export const LOGO_LINE = 'The reference picture is the brand\'s logo: place it once, exactly as it is (the same shapes, letters and colours, nothing redrawn), at a modest size where a logo belongs on this design. No other logo anywhere.';

/** The whole prompt for a picture creation: the brief, its words (or none), the brand, and its logo when one is handed over. */
export function picturePrompt(p, theme, { logo = false } = {}) {
  const words = cleanWords(p.words);
  return [
    p.imagePrompt || p.improved,
    words.length ? wordsLine(words, p.language) : '',
    lookLine(theme),
    logo ? LOGO_LINE : '',
  ].filter(Boolean).join('\n\n');
}

/* The brand kit's logo as a picture model can take it: a bitmap (not SVG), and only to a model that takes reference pictures. */
async function logoRef(me, theme, model) {
  if (!theme.logoId || !model || !model.takesImages || !(model.refsMax > 0)) return null;
  const a = (await assetsOf(me.orgId, [theme.logoId]))[theme.logoId];
  return a && /^image\/(png|jpeg|webp)$/.test(a.mime || '') ? theme.logoId : null;
}

/** The pictures: the model makes each one whole, words, brand and logo included. */
async function makeImage({ r, me, cfg, meta, p, spec, theme }) {
  const settings = spec.settings || {};
  const models = await studioModels();
  const m = models.image.find((x) => x.id === spec.model) || null;
  const logo = p.logo !== false ? await logoRef(me, theme, m) : null;
  const got = await makeImages({
    cfg, meta, orgId: me.orgId, userId: me.userId, creationId: r.id, model: spec.model,
    prompt: picturePrompt(p, theme, { logo: !!logo }), refs: logo ? [logo] : [],
    aspect: p.aspect || settings.aspect || '1:1', resolution: settings.resolution || '', n: p.count || settings.count || 4,
    background: settings.transparent ? 'transparent' : '',
  });
  const doc = { aspect: p.aspect || '1:1', prompt: p.imagePrompt || p.improved, model: got.model, base: got.assets[0].id, history: [], variations: got.assets.map((a) => a.id) };
  await updateCreation(r.id, me.orgId, me.userId, { status: 'ready', doc, thumb: got.assets[0].id });
}

async function makeDeck({ r, me, user, cfg, meta, p, spec, theme, kit, skill }) {
  const platform = await readPlatform(user, me, spec.about || [], spec.words).catch(() => null);
  const slides = await writeDeck({ cfg, meta, plan: p, platform, kit, skill });
  const wantPictures = (spec.settings || {}).pictures !== false;
  const ready = wantPictures ? await mediaReady(cfg, meta) : { ok: false, why: 'Pictures were turned off.' };
  let skipped = null;
  if (wantPictures && ready.ok) {
    const models = await studioModels();
    const imgModel = spec.model && models.image.some((m) => m.id === spec.model && !m.editOnly) ? spec.model : preferred(models.image.filter((m) => !m.editOnly), 'image');
    await inBatches(slides.filter((s) => s.image && s.image.prompt), 3, async (s) => {
      try {
        const got = await makeImages({ cfg, meta, orgId: me.orgId, userId: me.userId, creationId: r.id, model: imgModel, prompt: stillPrompt(s.image.prompt, theme), aspect: s.layout === 'image' ? '4:3' : '16:9', n: 1 });
        s.image.assetId = got.assets[0].id;
      } catch (err) { s.image.error = errText(err); }
    });
  } else if (wantPictures) skipped = ready.why;
  const doc = { aspect: '16:9', theme, slides, language: p.language || 'en', picturesSkipped: skipped };
  await updateCreation(r.id, me.orgId, me.userId, { status: 'ready', doc });
}

/**
 * One take of a video: the model makes all of it from the prompt, in one go,
 * at 1080p with its own sound. The take arrives as a job (a few minutes);
 * the doc keeps every take, and `pick` is the one shown. Answers the doc.
 */
export async function startTake({ r, me, cfg, meta, doc, prompt, what = '', seconds, model, aspect }) {
  const ready = await mediaReady(cfg, meta);
  if (!ready.ok) throw fail(ready.why, 402, ready.code);
  const models = await studioModels();
  const able = models.video.filter((m) => m.fromWords);
  const vm = able.find((m) => m.id === model) || able.find((m) => m.id === preferred(able, 'video')) || null;
  if (!vm) throw fail('No video model is available right now.', 503);
  const secs = fitDuration(vm, seconds || doc.seconds || 8);
  const text = String(prompt || '').trim();
  if (!text) throw fail('Say what the video shows.');
  const id = `t${newKey()}`;
  await startClip({ cfg, meta, orgId: me.orgId, userId: me.userId, creationId: r.id, target: id, model: vm.id, prompt: `${text.slice(0, 3850)}\n\n${frameLine(aspect)}`, seconds: secs, aspect, resolution: '1080p', audio: true });
  const take = { id, model: vm.id, seconds: secs, prompt: text.slice(0, 4000), what: clip(what, 600), at: new Date().toISOString() };
  return { ...doc, v: 2, aspect, seconds: secs, prompt: take.prompt, what: take.what || doc.what || '', model: vm.id, takes: [...(doc.takes || []), take].slice(-12), pick: id };
}

/** A planned video: its first take, or another one of a video already made (from the plan as reviewed). */
async function makeVideo({ r, me, cfg, meta, p, spec }) {
  const was = r.doc && r.doc.v === 2 ? r.doc : {};
  const doc = await startTake({
    r, me, cfg, meta, doc: was, prompt: p.prompt, what: p.what, seconds: p.seconds, model: spec.model,
    aspect: p.aspect || (spec.settings || {}).aspect || was.aspect || '9:16',
  });
  await updateCreation(r.id, me.orgId, me.userId, { status: 'making', doc });
}

/* ─────────────────── change ─────────────────── */

/** Saves what was changed by hand: a presentation's doc; a picture's or a video's title and the version shown. body: { id, doc, title? } */
export async function saveDoc(user, me, body) {
  needMake(me);
  const r = await creationRow(body.id, me.orgId);
  if (!r) throw fail('No such creation.', 404);
  if (!body.doc || typeof body.doc !== 'object') throw fail('Nothing to save.');
  const text = JSON.stringify(body.doc);
  if (text.length > 900_000) throw fail('That is too large to save.', 413);
  /* A picture or a video is the model's own work: only which version is shown changes, to one it made. */
  let doc = body.doc;
  if (r.kind !== 'presentation') {
    const was = r.doc || {};
    doc = { ...was };
    const want = r.kind === 'image' ? body.doc.base : body.doc.pick;
    if (r.kind === 'image' && want && want !== was.base && [...(was.variations || []), ...(was.history || [])].includes(want)) {
      doc.history = [...(was.history || []).filter((x) => x !== want), was.base].filter(Boolean).slice(-20);
      doc.base = want;
    }
    if (r.kind === 'video' && want && (was.takes || []).some((t) => t.id === want)) doc.pick = want;
  }
  const thumb = r.kind === 'image' && doc.base && ASSET_ID.test(doc.base) ? doc.base : undefined;
  await updateCreation(r.id, me.orgId, me.userId, { doc, title: body.title !== undefined ? body.title : undefined, thumb });
  return { ok: true, updatedAt: new Date().toISOString() };
}

/**
 * A change asked in words. body: { id, ask, focusId? }. A picture is changed
 * by a picture model; a video's prompt is rewritten and the model makes a new
 * take of it; a deck's slides are rewritten. Returns the creation and what was
 * done.
 */
export async function change(user, me, body) {
  needMake(me);
  const r = await creationRow(body.id, me.orgId);
  if (!r) throw fail('No such creation.', 404);
  const ask = String(body.ask || '').trim();
  if (!ask) throw fail('Say what to change.');
  if (r.status === 'making') throw fail('It is being made right now. Change it when it is ready.', 409);
  if (r.kind === 'video' && (r.doc || {}).v !== 2) throw fail('This video was made before videos were made whole. Make a new one.');
  const cfg = await writerCfg(me.userId);
  const meta = metaOf(me, r.id);
  const spec = r.spec || {};
  const doc = { ...(r.doc || {}) };
  const kit = spec.brandKitId ? await kitRow(spec.brandKitId, me.orgId) : null;
  const theme = doc.theme || themeOf(kit);
  let said = '';

  if (r.kind === 'image') {
    if (!doc.base) throw fail('Make the picture first.');
    const edit = await imageEditPrompt({ cfg, meta, ask, original: doc.prompt });
    const models = await studioModels();
    const canEdit = (id) => models.image.some((m) => m.id === id && m.takesImages && m.refsMax > 0);
    const model = canEdit(doc.model) ? doc.model : canEdit(spec.model) ? spec.model : preferred(models.image.filter((m) => m.takesImages && m.refsMax > 0 && !m.editOnly), 'imageEdit');
    const got = await makeImages({ cfg, meta, orgId: me.orgId, userId: me.userId, creationId: r.id, model, prompt: edit.prompt, aspect: doc.aspect, refs: [doc.base], n: 1 });
    doc.history = [...(doc.history || []), doc.base].slice(-20);
    doc.base = got.assets[0].id;
    doc.variations = [got.assets[0].id, ...(doc.variations || [])].slice(0, 12);
    said = edit.said;
    await updateCreation(r.id, me.orgId, me.userId, { doc, thumb: doc.base });
  } else if (r.kind === 'video') {
    const shown = (doc.takes || []).find((t) => t.id === doc.pick) || (doc.takes || [])[(doc.takes || []).length - 1] || {};
    const film = await rewriteFilm({ cfg, meta, prompt: shown.prompt || doc.prompt, what: shown.what || doc.what, ask, seconds: shown.seconds || doc.seconds, language: (r.plan || {}).language });
    said = film.said;
    const next = await startTake({ r, me, cfg, meta, doc, prompt: film.prompt, what: film.what, seconds: shown.seconds || doc.seconds, model: body.model || shown.model || doc.model, aspect: doc.aspect });
    await updateCreation(r.id, me.orgId, me.userId, { status: 'making', doc: next });
  } else {
    const got = await changeInWords({ cfg, meta, doc, ask, focusId: body.focusId || '', kit });
    said = got.said;
    let list = [...(doc.slides || [])];
    const before = new Map(list.map((x) => [x.id, x]));
    const changed = normalizeSlides(got.items, [], null);
    for (const item of changed) {
      const i = list.findIndex((x) => x.id === item.id);
      if (i >= 0) list[i] = mergeSlide(list[i], item);
      else list.push(item);
    }
    list = list.filter((x) => !got.remove.includes(x.id));
    if (got.order && got.order.length) {
      const pos = new Map(got.order.map((id, i) => [id, i]));
      list.sort((a, b) => (pos.has(a.id) ? pos.get(a.id) : 999) - (pos.has(b.id) ? pos.get(b.id) : 999));
    }
    doc.slides = list;
    /* A slide whose picture changed gets its new picture at once. */
    const ready = await mediaReady(cfg, meta);
    if (ready.ok) {
      const models = await studioModels();
      const imgModel = preferred(models.image.filter((m) => !m.editOnly), 'image');
      await inBatches(changed, 3, async (item) => {
        const was = before.get(item.id);
        const cur = list.find((x) => x.id === item.id);
        if (!cur || !cur.image || !cur.image.prompt) return;
        if (cur.image.assetId && !(was && was.image && was.image.prompt !== cur.image.prompt)) return;
        try { const g = await makeImages({ cfg, meta, orgId: me.orgId, userId: me.userId, creationId: r.id, model: imgModel, prompt: stillPrompt(cur.image.prompt, theme), aspect: '16:9', n: 1 }); cur.image.assetId = g.assets[0].id; }
        catch (err) { cur.image.error = errText(err); }
      });
    }
    await updateCreation(r.id, me.orgId, me.userId, { doc });
  }
  return { creation: await creationFull(r.id, me, { advance: false }), said };
}

function mergeSlide(was, item) {
  const out = { ...was, ...item };
  if (was.image && item.image && was.image.prompt === item.image.prompt) out.image = { ...item.image, assetId: was.image.assetId };
  return out;
}

/**
 * Makes one thing again. body: { id, slideId, prompt?, model? } — a slide's
 * picture; or { id, prompt?, model?, seconds? } — another take of a video, from
 * the prompt as it is or as given.
 */
export async function remake(user, me, body) {
  needMake(me);
  const r = await creationRow(body.id, me.orgId);
  if (!r) throw fail('No such creation.', 404);
  const doc = { ...(r.doc || {}) };
  if (r.kind === 'video') {
    if (r.status === 'making') throw fail('A take is being made right now. Wait for it, then make another.', 409);
    if (doc.v !== 2) throw fail('This video was made before videos were made whole. Make a new one.');
  }
  const cfg = await writerCfg(me.userId);
  const meta = metaOf(me, r.id);
  if (r.kind === 'presentation') {
    const theme = doc.theme || DEFAULT_THEME;
    const models = await studioModels();
    const imgModel = preferred(models.image.filter((m) => !m.editOnly), 'image');
    const s = (doc.slides || []).find((x) => x.id === body.slideId);
    if (!s) throw fail('No such slide.', 404);
    const prompt = String(body.prompt || (s.image && s.image.prompt) || s.title || '').trim();
    if (!prompt) throw fail('Say what the picture shows.');
    const g = await makeImages({ cfg, meta, orgId: me.orgId, userId: me.userId, creationId: r.id, model: body.model || imgModel, prompt: stillPrompt(prompt, theme), aspect: '16:9', n: 1 });
    s.image = { prompt, assetId: g.assets[0].id };
    await updateCreation(r.id, me.orgId, me.userId, { doc });
  } else if (r.kind === 'video') {
    const shown = (doc.takes || []).find((t) => t.id === doc.pick) || {};
    const next = await startTake({ r, me, cfg, meta, doc, prompt: body.prompt || shown.prompt || doc.prompt, what: body.prompt ? '' : shown.what || doc.what, seconds: body.seconds || shown.seconds || doc.seconds, model: body.model || shown.model || doc.model, aspect: doc.aspect });
    await updateCreation(r.id, me.orgId, me.userId, { status: 'making', doc: next });
  } else throw fail('Use the picture tools for a picture.');
  return { creation: await creationFull(r.id, me, { advance: false }) };
}

/**
 * The picture tools. body: { id, op: 'remove-bg' | 'upscale' | 'extend' | 'variations', aspect? }
 */
export async function imageOp(user, me, body) {
  needMake(me);
  const r = await creationRow(body.id, me.orgId);
  if (!r || r.kind !== 'image') throw fail('No such picture.', 404);
  const doc = { ...(r.doc || {}) };
  if (!doc.base) throw fail('Make the picture first.');
  const cfg = await writerCfg(me.userId);
  const meta = metaOf(me, r.id);
  const models = await studioModels();
  const withRefs = models.image.filter((m) => m.takesImages && m.refsMax > 0 && !m.editOnly);
  const editModel = withRefs.some((m) => m.id === doc.model) ? doc.model : preferred(withRefs, 'imageEdit');
  let got;
  if (body.op === 'remove-bg') {
    got = await makeImages({ cfg, meta, orgId: me.orgId, userId: me.userId, creationId: r.id, model: preferred(models.image.filter((m) => /remove-background/.test(m.id)), 'removeBackground') || 'recraft/remove-background', prompt: 'Remove the background', refs: [doc.base], n: 1 });
  } else if (body.op === 'upscale') {
    const big = withRefs.find((m) => m.id === editModel && m.resolutions.includes('4K')) || withRefs.find((m) => m.resolutions.includes('4K')) || withRefs.find((m) => m.id === editModel);
    got = await makeImages({ cfg, meta, orgId: me.orgId, userId: me.userId, creationId: r.id, model: big.id, prompt: 'Reproduce this exact picture at a higher resolution with sharper, cleaner detail. Change nothing: same composition, colours, people and objects.', refs: [doc.base], resolution: big.resolutions.includes('4K') ? '4K' : big.resolutions.includes('2K') ? '2K' : '', aspect: doc.aspect, n: 1 });
  } else if (body.op === 'extend') {
    const aspect = ['16:9', '9:16', '1:1', '4:5', '4:3', '3:4'].includes(body.aspect) ? body.aspect : '16:9';
    got = await makeImages({ cfg, meta, orgId: me.orgId, userId: me.userId, creationId: r.id, model: editModel, prompt: `Extend this picture outward to fill a ${aspect} frame, continuing the scene naturally at the edges. Keep the original part exactly as it is.`, refs: [doc.base], aspect, n: 1 });
    doc.aspect = fitAspect(models.image.find((m) => m.id === editModel), aspect) || aspect;
  } else if (body.op === 'variations') {
    got = await makeImages({ cfg, meta, orgId: me.orgId, userId: me.userId, creationId: r.id, model: editModel, prompt: `${doc.prompt || 'A variation of this picture'}\n\nA fresh variation of the given picture: same subject and style, a different take.`, refs: [doc.base], aspect: doc.aspect, n: 4 });
    doc.variations = [...got.assets.map((a) => a.id), ...(doc.variations || [])].slice(0, 12);
    await updateCreation(r.id, me.orgId, me.userId, { doc });
    return { creation: await creationFull(r.id, me, { advance: false }) };
  } else throw fail('No such tool.');
  doc.history = [...(doc.history || []), doc.base].slice(-20);
  doc.base = got.assets[0].id;
  doc.variations = [got.assets[0].id, ...(doc.variations || [])].slice(0, 12);
  await updateCreation(r.id, me.orgId, me.userId, { doc, thumb: doc.base });
  return { creation: await creationFull(r.id, me, { advance: false }) };
}

export async function duplicate(user, me, body) {
  needMake(me);
  const r = await creationRow(body.id, me.orgId);
  if (!r) throw fail('No such creation.', 404);
  const id = await insertCreation({ orgId: me.orgId, userId: me.userId, kind: r.kind, title: `${r.title} (copy)`, status: r.status === 'making' ? 'ready' : r.status, spec: r.spec, plan: r.plan, doc: r.doc });
  if (r.thumb) await updateCreation(id, me.orgId, me.userId, { thumb: r.thumb });
  return { creation: await creationFull(id, me, { advance: false }) };
}

export async function remove(user, me, id) {
  needMake(me);
  if (!(await deleteCreation(String(id || ''), me.orgId))) throw fail('No such creation.', 404);
  return { ok: true };
}

/* ─────────────────── files the person brings ─────────────────── */

const UPLOAD_KINDS = { image: ['image'], logo: ['image'], audio: ['audio'], video: ['video'], file: ['image', 'audio', 'video', 'file'] };
const UPLOAD_WRONG = {
  audio: 'That is not an audio file (MP3, WAV, M4A, OGG, WebM).',
  video: 'That is not a video (MP4, MOV or WebM).',
  image: 'That is not a picture (PNG, JPEG, WebP, GIF or SVG).',
};

/* What a file is, by its first bytes, for the kind it was sent as. A recording
   made in the browser is WebM or MP4 with sound only: audio, when sent as audio. */
export function uploadType(kind, head) {
  let sniff = sniffMedia(head);
  if (sniff && kind === 'audio' && sniff.kind === 'video') sniff = { kind: 'audio', mime: sniff.mime.replace(/^video\//, 'audio/') };
  if (!sniff || !(UPLOAD_KINDS[kind] || UPLOAD_KINDS.image).includes(sniff.kind)) throw fail(UPLOAD_WRONG[kind === 'logo' ? 'image' : kind] || UPLOAD_WRONG.image, 415);
  return sniff;
}
const secondsOf = (v) => { const n = Number(v); return Number.isFinite(n) && n > 0 && n < 36000 ? Math.round(n * 100) / 100 : null; };
async function ownCreation(me, id) {
  return id ? ((await creationRow(id, me.orgId)) || {}).id || null : null;
}

export async function upload(user, me, body) {
  needMake(me);
  const kind = UPLOAD_KINDS[body.kind] ? body.kind : 'image';
  const bytes = Buffer.from(String(body.data || '').replace(/^data:[^,]*,/, ''), 'base64');
  if (!bytes.length) throw fail('The file is empty.');
  if (bytes.length > 4 * 1024 * 1024) throw fail('Up to 4 MB in one piece. Larger files go in parts.', 413);
  const sniff = uploadType(kind, bytes);
  const creationId = await ownCreation(me, body.creationId);
  const { width, height } = sniff.kind === 'image' ? imageSize(bytes) : { width: null, height: null };
  const a = await saveAsset({ orgId: me.orgId, userId: me.userId, creationId, kind: kind === 'logo' ? 'logo' : sniff.kind, mime: sniff.mime, name: clip(body.name || 'upload', 120), bytes, width, height, seconds: secondsOf(body.seconds), source: { uploaded: true } });
  return { asset: { id: a.id, url: fileUrl(a.id), mime: sniff.mime, width, height, seconds: a.seconds, kind: a.kind } };
}

/**
 * A large file, a part at a time (2 MB each, in order; up to 60 MB).
 * body: { kind, name, n, total, data (base64 of the part), uploadId (from part 0), creationId, seconds }.
 * Answers { uploadId } until the last part, then { asset }.
 */
export async function uploadPart(user, me, body) {
  needMake(me);
  const kind = UPLOAD_KINDS[body.kind] ? body.kind : 'video';
  const n = Number(body.n);
  const total = Number(body.total);
  if (!Number.isInteger(total) || total < 1) throw fail('Say how many parts the file has.');
  if (total > Math.ceil(MAX_ASSET_BYTES / PART_BYTES)) throw fail(`Up to ${MAX_ASSET_BYTES / 1048576} MB.`, 413);
  const bytes = Buffer.from(String(body.data || ''), 'base64');
  if (!bytes.length) throw fail('That part is empty.');
  let id = String(body.uploadId || '');
  if (n === 0) {
    const sniff = uploadType(kind, bytes);
    const { width, height } = sniff.kind === 'image' ? imageSize(bytes) : { width: null, height: null };
    id = await startUpload({ orgId: me.orgId, userId: me.userId, creationId: await ownCreation(me, body.creationId), kind: kind === 'logo' ? 'logo' : sniff.kind, mime: sniff.mime, name: clip(body.name || 'upload', 120), total, width, height, seconds: secondsOf(body.seconds) });
  } else if (!ASSET_ID.test(id)) throw fail('No such upload. Send the file again.', 404);
  await putUploadPart(id, me.orgId, n, bytes);
  if (n < total - 1) return { uploadId: id, n };
  const a = await finishUpload(id, me.orgId);
  return { asset: { id: a.id, url: fileUrl(a.id), mime: a.mime, width: a.width, height: a.height, seconds: a.seconds == null ? null : Number(a.seconds), kind: a.kind } };
}

/** A file from a link (for MCP, which has no file to send): a picture, a clip or a recording. body: { url, kind, name, creationId } */
export async function uploadFromUrl(user, me, body) {
  needMake(me);
  const kind = UPLOAD_KINDS[body.kind] ? body.kind : 'image';
  let url = String(body.url || '').trim();
  if (!/^https?:\/\//i.test(url)) throw fail('Give the file\'s address (https://…).');
  let r;
  try { r = await safeFetch(url, { timeoutMs: 60_000, maxBytes: MAX_ASSET_BYTES }); }
  catch (err) { throw fail(`The file could not be fetched: ${err.message}`); }
  if (!r.ok) throw fail(`The file could not be fetched (${r.status}).`);
  const bytes = Buffer.from(await r.arrayBuffer());
  if (!bytes.length) throw fail('The file is empty.');
  const sniff = uploadType(kind, bytes);
  const { width, height } = sniff.kind === 'image' ? imageSize(bytes) : { width: null, height: null };
  const name = clip(body.name || decodeURIComponent((new URL(r.url || url).pathname.split('/').pop() || 'file')), 120);
  const a = await saveAsset({ orgId: me.orgId, userId: me.userId, creationId: await ownCreation(me, body.creationId), kind: kind === 'logo' ? 'logo' : sniff.kind, mime: sniff.mime, name, bytes, width, height, seconds: secondsOf(body.seconds), source: { uploaded: true, from: url.slice(0, 500) } });
  return { asset: { id: a.id, url: fileUrl(a.id), mime: sniff.mime, width, height, kind: a.kind } };
}

/* ─────────────────── brand kits ─────────────────── */

function docIo(me, baseUrl) {
  return {
    whatsappFile: async () => { throw fail('Only the file itself can be read here.'); },
    mailAttachment: async () => { throw fail('Only the file itself can be read here.'); },
    download: async () => { throw fail('Upload the file itself.'); },
    textLayer: async ({ bytes, name }) => {
      const res = await fetch(`${String(baseUrl).replace(/\/+$/, '')}/api/extract-file`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Internal-Secret': internalSecret() },
        body: JSON.stringify({ filename: name, content_b64: bytes.toString('base64') }), signal: AbortSignal.timeout(60_000),
      });
      const data = await res.json().catch(() => null);
      if (!data || typeof data !== 'object') throw new Error(`the text reader answered ${res.status}`);
      if (data.error) throw new Error(String(data.error));
      return { text: String(data.text || ''), pages: Number(data.pages) || null };
    },
    model: async ({ parts }) => {
      const cfg = await writerCfg(me.userId);
      const { ok, data: d } = await llmFetch({ cfg, meta: metaOf(me), body: { max_tokens: OCR_LIMITS.answerTokens, messages: [{ role: 'user', content: parts }] } });
      if (!ok) throw fail('The model could not read the file.');
      return { text: replyText(d), cut: d.choices[0].finish_reason === 'length' };
    },
  };
}

/** A brand kit proposed from a website, a brand book, a logo or a few words. Not saved. */
export async function kitFrom(user, me, body, { baseUrl }) {
  needMake(me);
  const cfg = await writerCfg(me.userId);
  const meta = metaOf(me);
  const from = ['website', 'pdf', 'logo', 'words'].includes(body.from) ? body.from : 'words';
  let site = null;
  let text = '';
  const logos = [];
  if (from === 'website') {
    let url = String(body.url || '').trim();
    if (!/^https?:\/\//i.test(url)) url = `https://${url}`;
    site = await readWebsite(url);
    for (const l of site.logos) {
      try {
        const g = await safeFetch(l, { timeoutMs: 10_000, maxBytes: 2 * 1048576 });
        if (!g.ok) continue;
        const bytes = Buffer.from(await g.arrayBuffer());
        const s = sniffMedia(bytes);
        if (!s || s.kind !== 'image') continue;
        const { width, height } = imageSize(bytes);
        if (width && width < 48 && !/svg/.test(s.mime)) continue;
        const a = await saveAsset({ orgId: me.orgId, userId: me.userId, kind: 'logo', mime: s.mime, name: l.split('/').pop().split('?')[0] || 'logo', bytes, width, height, source: { from: l } });
        logos.push({ role: logos.length ? 'other' : 'main', assetId: a.id });
        if (logos.length >= 2) break;
      } catch { /* the next one */ }
    }
  } else if (from === 'pdf') {
    const bytes = Buffer.from(String(body.data || '').replace(/^data:[^,]*,/, ''), 'base64');
    if (!bytes.length) throw fail('Upload the brand book (a PDF).');
    const read = await readDocuments({ data: bytes.toString('base64'), name: String(body.name || 'brand-book.pdf') }, { name: String(body.name || 'brand-book.pdf'), mode: 'auto', io: docIo(me, baseUrl) });
    text = String((read && read.text) || '');
    if (!text.trim()) throw fail('No words were found in the brand book.');
  } else if (from === 'logo') {
    if (body.assetId) logos.push({ role: 'main', assetId: String(body.assetId) });
  }
  const got = await proposeKit({ cfg, meta, from, site, text, words: String(body.words || ''), logoColors: (body.colors || []).slice(0, 8), name: String(body.name || (site && (site.siteName || site.title)) || '') });
  const kit = { name: clip(got.name || body.name || (site && site.siteName) || 'Brand kit', 80), colors: got.colors, fonts: got.fonts, look: got.look, voice: got.voice, logos, source: { type: from, url: site ? site.url : '' } };
  const assets = await assetsOf(me.orgId, logos.map((l) => l.assetId));
  return { kit, logoUrls: Object.fromEntries(Object.entries(assets).map(([id, a]) => [id, a.url])), found: site ? { colors: site.colors.slice(0, 10), fonts: site.fonts, logos: site.logos } : null };
}

export async function kitSave(user, me, body) {
  needMake(me);
  const row = await saveKit(me.orgId, me.userId, body.kit || {});
  const assets = await assetsOf(me.orgId, ((row.kit || {}).logos || []).map((l) => l.assetId));
  return { kit: shapeKit(row, assets) };
}

/** A design skill from a brand kit: how to use it, for the writer and the picture models. */
export async function kitToSkill(user, me, body) {
  needMake(me);
  const k = await kitRow(body.id, me.orgId);
  if (!k) throw fail('No such brand kit.', 404);
  const kit = k.kit || {};
  const instructions = [
    `# ${k.name} — brand`,
    '',
    'Use this brand on everything the Studio makes for it.',
    '',
    '## Colours',
    ...(kit.colors || []).map((c) => `- **${c.name || c.role}** \`${c.hex}\` — ${c.role}`),
    '',
    '## Fonts',
    ...(kit.fonts || []).map((f) => `- ${f.role}: **${f.family}**${f.weight ? ` (${f.weight})` : ''}`),
    '',
    kit.look ? `## Look\n${kit.look}\n` : '',
    kit.voice ? `## Voice\n${kit.voice}\n` : '',
    '## Rules',
    '- Logos are placed by the Studio as they are; never ask a model to draw or redraw them.',
    '- Keep text on a colour readable (contrast at least 4.5 : 1 for body text).',
  ].filter((x) => x !== '').join('\n');
  const row = await saveSkill(me.orgId, me.userId, { name: `${k.name} brand`, kind: 'any', description: `Use for anything made for ${k.name}: its colours, fonts, look and voice.`, instructions, brandKitId: k.id, autoPick: true, source: { from: 'studio', name: k.name } });
  return { skill: shapeSkill(row) };
}

/* ─────────────────── design skills ─────────────────── */

export async function skillWrite(user, me, body) {
  needMake(me);
  const cfg = await writerCfg(me.userId);
  const creation = body.creationId ? await creationRow(body.creationId, me.orgId) : null;
  const kit = creation && creation.spec && creation.spec.brandKitId ? await kitRow(creation.spec.brandKitId, me.orgId) : null;
  const got = await writeSkill({ cfg, meta: metaOf(me), words: String(body.words || ''), kind: body.kind || (creation ? creation.kind : 'any'), creation, kit });
  return { skill: { ...got, autoPick: true, brandKitId: kit ? kit.id : null, source: { from: creation ? 'creation' : 'studio', name: creation ? creation.title : '' } } };
}

export async function skillSave(user, me, body) {
  needMake(me);
  const row = await saveSkill(me.orgId, me.userId, body.skill || {}, { canScripts: isAdmin(me) });
  return { skill: shapeSkill(row) };
}

/**
 * Brings in a skill made elsewhere. body: { from: 'claude'|'chatgpt'|'github'|'paste',
 * data?: base64 of a .zip/.skill/SKILL.md, name?, url?, text?, save?: true to keep it,
 * options?: { name, kind, brandKitId, autoPick, fontMap: { "Inter": "Plus Jakarta Sans" } } }
 */
export async function skillImport(user, me, body) {
  needMake(me);
  const from = ['claude', 'chatgpt', 'github', 'paste'].includes(body.from) ? body.from : 'paste';
  let s;
  if (from === 'github') {
    const got = await filesFromGitHub(body.url);
    s = skillFromFiles(got.files, { from: 'github', fallbackName: got.name });
    s.url = String(body.url || '');
  } else if (body.data) {
    const bytes = Buffer.from(String(body.data).replace(/^data:[^,]*,/, ''), 'base64');
    if (bytes.length > IMPORT_LIMITS.zipBytes) throw fail(`Up to ${IMPORT_LIMITS.zipBytes / 1048576} MB.`, 413);
    if (bytes[0] === 0x50 && bytes[1] === 0x4b) s = skillFromFiles(readZip(bytes), { from, fallbackName: String(body.name || '').replace(/\.(zip|skill)$/i, '') });
    else s = skillFromText(bytes.toString('utf8'), { from, name: String(body.name || '').replace(/\.(md|txt)$/i, '') });
  } else {
    s = skillFromText(body.text, { from, name: body.name });
  }
  const summary = {
    name: s.name, description: s.description, kind: s.kind, from: s.from,
    instructions: s.instructions, lines: s.instructions.split('\n').length,
    files: s.files.map((f) => ({ path: f.path, kind: f.kind, size: f.size })),
    fonts: s.fonts, scripts: s.scripts,
  };
  if (!body.save) return { preview: summary };

  const o = body.options || {};
  let instructions = s.instructions;
  const fontMap = o.fontMap && typeof o.fontMap === 'object' ? o.fontMap : {};
  const swapped = [];
  for (const [was, now] of Object.entries(fontMap)) {
    if (!was || !now || was === now) continue;
    instructions = instructions.replace(new RegExp(`\\b${String(was).replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/ /g, '\\s+')}\\b`, 'g'), String(now));
    swapped.push(`${was} → ${now}`);
  }
  if (swapped.length) instructions += `\n\n> Fonts changed to the brand kit's on import: ${swapped.join(', ')}.`;
  const files = [];
  for (const f of s.files) {
    if (f.text !== undefined) files.push({ path: f.path, kind: f.kind, size: f.size, text: f.text });
    else if (f.bytes) {
      const sn = sniffMedia(f.bytes);
      const a = await saveAsset({ orgId: me.orgId, userId: me.userId, kind: 'file', mime: (sn && sn.mime) || 'application/octet-stream', name: f.path.split('/').pop(), bytes: f.bytes, source: { skillFile: f.path } });
      files.push({ path: f.path, kind: f.kind, size: f.size, assetId: a.id });
    } else files.push({ path: f.path, kind: f.kind, size: f.size });
  }
  const row = await saveSkill(me.orgId, me.userId, {
    name: o.name || s.name, kind: ['any', 'image', 'video', 'presentation'].includes(o.kind) ? o.kind : s.kind,
    description: s.description, instructions, autoPick: o.autoPick !== false,
    brandKitId: o.brandKitId || null, files, source: { from: s.from, url: s.url || '', name: body.name || '' },
  });
  return { skill: shapeSkill(row) };
}

/** The files of a skill, for its zip: SKILL.md and the rest. */
export async function skillFiles(me, id) {
  const row = await skillRow(id, me.orgId);
  if (!row) throw fail('No such design skill.', 404);
  const { skillMd } = await import('./_studioSkills.js');
  const out = [{ path: 'SKILL.md', bytes: Buffer.from(skillMd({ name: row.name, description: row.description, instructions: row.instructions }), 'utf8') }];
  for (const f of row.files || []) {
    if (f.text !== undefined) out.push({ path: f.path, bytes: Buffer.from(f.text, 'utf8') });
    else if (f.assetId) { const got = await assetBytes(f.assetId, me.orgId); if (got) out.push({ path: f.path, bytes: got.bytes }); }
  }
  return { row, files: out };
}

export { platformItems };

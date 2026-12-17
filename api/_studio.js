/**
 * 8Legs Studio, end to end: plan a creation from words, make it, change it in
 * words or in its editor, and keep the organization's brand kits and design
 * skills. api/studio.js answers the browser and MCP with these.
 *
 *   plan  → reads the platform, improves the prompt, picks the skill and the
 *           model, proposes the outline / storyboard / picture brief, and says
 *           what it will cost. Nothing is made or paid for but the plan.
 *   make  → makes it: the slides and their pictures, the scenes (clips are
 *           jobs that arrive within minutes), voiceovers and music, or the
 *           pictures. Media is on 8Legs tokens only.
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
import { studioModels, estimatePlan, priceFactor, preferred, fitAspect, PREFERRED } from './_studioModels.js';
import { makeImages, startClip, advanceJobs, makeVoiceover, makeMusic, sniffMedia, imageSize } from './_studioGen.js';
import {
  writerCfg, readPlatform, platformItems, planCreation, writeDeck, normalizeSlides, videoScenes, writeChat,
  changeInWords, imageEditPrompt, readWebsite, proposeKit, writeSkill, newKey, cleanWords,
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
  if (r.kind === 'image') {
    const layers = (doc.layers || []).slice(0, 6);
    const logos = {};
    for (const l of layers) if (l && (l.type === 'logo' || l.type === 'image') && l.assetId) logos[l.assetId] = fileUrl(l.assetId);
    return { aspect: doc.aspect || '1:1', url: doc.base ? fileUrl(doc.base) : null, layers, logos, adjust: doc.adjust || null };
  }
  if (r.kind === 'presentation') {
    const s = (doc.slides || [])[0] || null;
    return { aspect: '16:9', slide: s, theme: doc.theme || null, imageUrl: s && s.image && s.image.assetId ? fileUrl(s.image.assetId) : null, logoUrl: doc.theme && doc.theme.logoId ? fileUrl(doc.theme.logoId) : null };
  }
  const scenes = doc.scenes || [];
  const pic = scenes.find((s) => s.imageId);
  return { aspect: doc.aspect || '9:16', scene: scenes[0] || null, theme: doc.theme || null, clipUrl: r.clip_id ? fileUrl(r.clip_id) : null, imageUrl: pic ? fileUrl(pic.imageId) : null, scenes: scenes.length, seconds: scenes.reduce((t, s) => t + (Number(s.seconds) || 0), 0) };
}

export async function listWithPreviews(me, { kind = '', q = '', limit = 60 } = {}) {
  const rows = await listCreations(me.orgId, { kind, q, limit });
  if (!rows.length) return [];
  const extra = await sql`
    select c.id, c.doc, (select asset_id from studio_jobs j where j.creation_id = c.id and j.status = 'done' order by j.created_at limit 1) as clip_id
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
  let voices = [];
  try {
    const { speechModels } = await import('./_voice.js');
    voices = (await speechModels()).filter((m) => m.he !== false).slice(0, 12).map((m) => ({ id: m.id, name: m.name, voices: m.voices.slice(0, 40), he: m.he }));
  } catch { /* none */ }
  return {
    image: models.image.map((m) => ({ id: m.id, name: m.name, maker: m.maker, about: m.about, aspects: m.aspects, resolutions: m.resolutions, takesImages: m.takesImages, editOnly: m.editOnly, vector: m.vector, transparent: m.background.includes('transparent'), price: price(m.price), created: m.created })),
    video: models.video.filter((m) => m.fromWords).map((m) => ({ id: m.id, name: m.name, maker: m.maker, about: m.about, durations: m.durations, resolutions: m.resolutions, aspects: m.aspects, audio: m.audio, firstFrame: m.frames.includes('first_frame'), perSecond: price(m.perSecond), created: m.created })),
    music: models.music.map((m) => ({ id: m.id, name: m.name, perTrack: price(m.perTrack) })),
    voices,
    preferred: { image: preferred(models.image.filter((m) => !m.editOnly), 'image'), video: preferred(models.video.filter((m) => m.fromWords), 'video'), voice: PREFERRED.voice[0] },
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
    if (kind === 'video') {
      out.seconds = Math.max(6, Math.min(Number(s.seconds) || 30, 90));
      out.voiceover = s.voiceover !== false;
      out.music = s.music !== false;
      out.captions = s.captions !== false;
      out.clipSound = s.clipSound !== false;
      out.resolution = ['480p', '720p', '1080p'].includes(s.resolution) ? s.resolution : '1080p';
      if (s.voice && typeof s.voice === 'object') out.voice = { model: clip(s.voice.model, 80), voice: clip(s.voice.voice, 60) };
    }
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
    for (const k of ['improved', 'imagePrompt', 'words', 'textLayers', 'count', 'scenes', 'slides', 'music', 'narrator', 'aspect', 'title']) if (body.plan[k] !== undefined) p[k] = body.plan[k];
  }
  if (body.useImproved === false) p.improved = spec.words;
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
    await updateCreation(r.id, me.orgId, me.userId, { status: 'failed', error: errText(err) });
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

/** The whole prompt for a picture creation: the brief, its words (or none), the brand. */
export function picturePrompt(p, theme) {
  const words = cleanWords(p.words);
  const layers = (p.textLayers || []).filter((l) => l && l.text).length > 0;
  return [
    p.imagePrompt || p.improved,
    layers ? 'No words, letters or text of any kind in the picture: the words are set on it afterwards.' : words.length ? wordsLine(words, p.language) : '',
    lookLine(theme),
  ].filter(Boolean).join('\n\n');
}

async function makeImage({ r, me, cfg, meta, p, spec, theme }) {
  const settings = spec.settings || {};
  const got = await makeImages({
    cfg, meta, orgId: me.orgId, userId: me.userId, creationId: r.id, model: spec.model,
    prompt: picturePrompt(p, theme),
    aspect: p.aspect || settings.aspect || '1:1', resolution: settings.resolution || '', n: p.count || settings.count || 4,
    background: settings.transparent ? 'transparent' : '',
  });
  const pos = { top: 0.12, center: 0.45, bottom: 0.78 };
  const layers = (p.textLayers || []).map((l, i) => ({
    id: newKey(), type: 'text', text: l.text, role: l.role,
    x: 0.08, y: Math.min((pos[l.position] ?? 0.78) + i * 0.09, 0.9), w: 0.84,
    size: l.role === 'headline' ? 0.075 : l.role === 'cta' ? 0.045 : 0.04,
    color: l.role === 'cta' ? theme.colors.page : '#FFFFFF', bg: l.role === 'cta' ? theme.colors.primary : '',
    font: /[\u0590-\u05FF]/.test(l.text) ? theme.fonts.hebrew : theme.fonts.heading, weight: l.role === 'headline' ? 800 : 600,
    align: /[\u0590-\u05FF]/.test(l.text) ? 'right' : 'left', shadow: l.role !== 'cta',
  }));
  if (theme.logoId) layers.push({ id: newKey(), type: 'logo', assetId: theme.logoId, x: 0.78, y: 0.05, w: 0.16 });
  const doc = { aspect: p.aspect || '1:1', prompt: p.imagePrompt || p.improved, model: got.model, base: got.assets[0].id, history: [], variations: got.assets.map((a) => a.id), layers, theme };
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

/** What a shot's model is told about its sound: its own ambience and effects; music and narration are laid over it. */
export function soundLine({ music, narrated }) {
  const parts = ['Sound: rich, realistic ambience and sound effects that match the action'];
  if (music) parts.push('no music (the score is added afterwards)');
  if (narrated) parts.push('nobody on camera speaks (a narrator is added afterwards)');
  return `${parts.join('; ')}.`;
}

/** The prompt for a shot's keyframe: a film still, the same people and world as the first one. */
export function keyframePrompt(s, { theme, sameAs = false } = {}) {
  return [
    s.keyframe || s.prompt || s.what,
    sameAs ? 'The same people (faces, hair, age, clothes), the same world, light and colour grade as the reference picture: this is another shot of the same film.' : '',
    lookLine(theme),
    'A single cinematic film still: photographic, sharp, professionally lit and colour graded. No words, letters, captions, subtitles, watermarks or logos.',
  ].filter(Boolean).join('\n\n');
}

/**
 * Makes a planned video: each model-made shot starts from a keyframe the
 * best picture model makes (the first one, then the rest made to match it,
 * so people and places stay the same), animated by the video model with its
 * own sound; narration and music are made alongside, in parallel.
 */
async function makeVideo({ r, me, user, cfg, meta, p, spec, theme }) {
  const ready = await mediaReady(cfg, meta);
  if (!ready.ok) throw fail(ready.why, 402, ready.code);
  const settings = spec.settings || {};
  const platform = await readPlatform(user, me, spec.about || [], spec.words).catch(() => null);
  const scenes = videoScenes(p, platform);
  const aspect = p.aspect || settings.aspect || '9:16';
  const voice = settings.voice && settings.voice.model ? { ...settings.voice } : { model: PREFERRED.voice[0], voice: '' };
  const models = await studioModels();
  const vm = models.video.find((m) => m.id === spec.model) || null;
  const pictureModels = models.image.filter((m) => !m.editOnly);
  const picModel = pictureModels.find((m) => m.id === preferred(pictureModels, 'image')) || null;
  const withSound = settings.clipSound !== false && !!(vm && vm.audio);
  const fromKeyframes = !!(vm && vm.frames.includes('first_frame') && picModel);
  const hasMusic = settings.music !== false && !!p.music;
  for (const s of scenes) {
    if (s.kind === 'chat' && !(s.chat && s.chat.lines.length)) {
      try { s.chat = { ...(s.chat || {}), lines: await writeChat({ cfg, meta, scene: s, platform, language: p.language }), real: false }; }
      catch (err) { s.error = errText(err); }
    }
  }

  const shots = scenes.filter((s) => s.kind === 'ai');
  const keyframe = async (s, refs) => {
    try {
      /* 1K: sharp enough for the first frame of a 1080p clip (over 720 pixels a side), small enough to hand the video model inline. */
      const got = await makeImages({ cfg, meta, orgId: me.orgId, userId: me.userId, creationId: r.id, model: picModel.id, prompt: keyframePrompt(s, { theme, sameAs: refs.length > 0 }), aspect, resolution: '1K', n: 1, refs });
      s.imageId = got.assets[0].id;
    } catch (err) { s.keyframeError = errText(err); }
  };
  const clipOf = async (s) => {
    try {
      const prompt = [s.prompt || s.what, withSound ? soundLine({ music: hasMusic, narrated: settings.voiceover !== false && !!s.voice }) : '', theme.kitId && theme.look ? `Mood: ${theme.look}` : ''].filter(Boolean).join('\n\n');
      await startClip({ cfg, meta, orgId: me.orgId, userId: me.userId, creationId: r.id, target: s.id, model: spec.model, prompt, seconds: s.seconds, aspect, resolution: settings.resolution || '1080p', audio: withSound, firstFrame: fromKeyframes && s.imageId ? s.imageId : '' });
    } catch (err) { s.error = errText(err); }
  };
  /* Shots: the first keyframe, the others made to match it, then every clip sent (they take the longest). */
  const shooting = (async () => {
    if (fromKeyframes && shots.length) {
      await keyframe(shots[0], []);
      const ref = shots[0].imageId && picModel.refsMax > 0 ? [shots[0].imageId] : [];
      await inBatches(shots.slice(1), 4, (s) => keyframe(s, ref));
    }
    await inBatches(shots, 3, clipOf);
  })();

  const work = [];
  for (const s of scenes) {
    if (s.kind === 'image' && s.prompt) {
      work.push(async () => {
        try {
          const got = await makeImages({ cfg, meta, orgId: me.orgId, userId: me.userId, creationId: r.id, model: picModel ? picModel.id : '', prompt: keyframePrompt(s, { theme }), aspect, n: 1 });
          s.imageId = got.assets[0].id;
        } catch (err) { s.error = errText(err); }
      });
    }
    if (settings.voiceover !== false && s.voice) {
      work.push(async () => {
        try {
          const v = await makeVoiceover({ cfg, meta, orgId: me.orgId, userId: me.userId, creationId: r.id, text: s.voice, model: voice.model, voice: voice.voice || undefined, gender: p.narrator });
          s.voiceAsset = { id: v.id, seconds: v.seconds };
          if (!voice.voice && v.voice) voice.voice = v.voice;
        } catch (err) { s.voiceError = errText(err); }
      });
    }
  }
  let music = null;
  if (hasMusic) {
    work.push(async () => {
      const volume = withSound ? 0.2 : 0.24;
      try { const m = await makeMusic({ cfg, meta, orgId: me.orgId, userId: me.userId, creationId: r.id, prompt: p.music, seconds: scenes.reduce((t, s) => t + s.seconds, 0) }); music = { assetId: m.id, prompt: p.music, volume }; }
      catch (err) { music = { assetId: null, prompt: p.music, volume, error: errText(err) }; }
    });
  }
  /* Every voiceover gets the same voice: pickVoice chooses the same one for the same narrator. */
  await Promise.all([shooting, inBatches(work, 4, (fn) => fn())]);
  const jobs = await jobsOf(r.id, me.orgId);
  const open = jobs.some((j) => j.status === 'pending' || j.status === 'running');
  const doc = { aspect, theme, scenes, music, voice, captions: settings.captions !== false, clipSound: withSound, language: p.language || 'en' };
  await updateCreation(r.id, me.orgId, me.userId, { status: open ? 'making' : 'ready', doc });
}

/* ─────────────────── change ─────────────────── */

/** Saves what the editor changed by hand. body: { id, doc, title? } */
export async function saveDoc(user, me, body) {
  needMake(me);
  const r = await creationRow(body.id, me.orgId);
  if (!r) throw fail('No such creation.', 404);
  if (!body.doc || typeof body.doc !== 'object') throw fail('Nothing to save.');
  const text = JSON.stringify(body.doc);
  if (text.length > 900_000) throw fail('That is too large to save.', 413);
  const thumb = r.kind === 'image' && body.doc.base && ASSET_ID.test(body.doc.base) ? body.doc.base : undefined;
  await updateCreation(r.id, me.orgId, me.userId, { doc: body.doc, title: body.title !== undefined ? body.title : undefined, thumb });
  return { ok: true, updatedAt: new Date().toISOString() };
}

/**
 * A change asked in words. body: { id, ask, focusId?, mask?: data URL of the
 * marked area (pictures) }. Returns the creation and what was done.
 */
export async function change(user, me, body) {
  needMake(me);
  const r = await creationRow(body.id, me.orgId);
  if (!r) throw fail('No such creation.', 404);
  const ask = String(body.ask || '').trim();
  if (!ask) throw fail('Say what to change.');
  const cfg = await writerCfg(me.userId);
  const meta = metaOf(me, r.id);
  const spec = r.spec || {};
  const doc = { ...(r.doc || {}) };
  const kit = spec.brandKitId ? await kitRow(spec.brandKitId, me.orgId) : null;
  const theme = doc.theme || themeOf(kit);
  let said = '';

  if (r.kind === 'image') {
    if (!doc.base) throw fail('Make the picture first.');
    const edit = await imageEditPrompt({ cfg, meta, ask, original: doc.prompt, marked: !!body.mask });
    const models = await studioModels();
    const canEdit = (id) => models.image.some((m) => m.id === id && m.takesImages && m.refsMax > 0);
    const model = canEdit(doc.model) ? doc.model : canEdit(spec.model) ? spec.model : preferred(models.image.filter((m) => m.takesImages && m.refsMax > 0 && !m.editOnly), 'imageEdit');
    const got = await makeImages({ cfg, meta, orgId: me.orgId, userId: me.userId, creationId: r.id, model, prompt: edit.prompt, aspect: doc.aspect, refs: [doc.base], markup: body.mask || '', n: 1 });
    doc.history = [...(doc.history || []), doc.base].slice(-20);
    doc.base = got.assets[0].id;
    doc.variations = [got.assets[0].id, ...(doc.variations || [])].slice(0, 8);
    said = edit.said;
    await updateCreation(r.id, me.orgId, me.userId, { doc, thumb: doc.base });
  } else {
    const got = await changeInWords({ cfg, meta, kind: r.kind, doc, ask, focusId: body.focusId || '', kit });
    said = got.said;
    const key = r.kind === 'presentation' ? 'slides' : 'scenes';
    let list = [...(doc[key] || [])];
    const before = new Map(list.map((x) => [x.id, x]));
    const changed = r.kind === 'presentation' ? normalizeSlides(got.items, [], null) : got.items.map((s) => ({ ...s, id: String(s.id || newKey()).slice(0, 20) }));
    for (const item of changed) {
      const i = list.findIndex((x) => x.id === item.id);
      if (i >= 0) list[i] = mergeItem(r.kind, list[i], item);
      else list.push(item);
    }
    list = list.filter((x) => !got.remove.includes(x.id));
    if (got.order && got.order.length) {
      const pos = new Map(got.order.map((id, i) => [id, i]));
      list.sort((a, b) => (pos.has(a.id) ? pos.get(a.id) : 999) - (pos.has(b.id) ? pos.get(b.id) : 999));
    }
    doc[key] = list;
    /* What changed and is cheap is made again at once; a clip waits for the person (it costs more). */
    const ready = await mediaReady(cfg, meta);
    if (ready.ok) {
      const models = await studioModels();
      const imgModel = preferred(models.image.filter((m) => !m.editOnly), 'image');
      await inBatches(changed, 3, async (item) => {
        const was = before.get(item.id);
        const cur = list.find((x) => x.id === item.id);
        if (!cur) return;
        if (r.kind === 'presentation' && cur.image && cur.image.prompt && (!cur.image.assetId || (was && was.image && was.image.prompt !== cur.image.prompt))) {
          try { const g = await makeImages({ cfg, meta, orgId: me.orgId, userId: me.userId, creationId: r.id, model: imgModel, prompt: stillPrompt(cur.image.prompt, theme), aspect: '16:9', n: 1 }); cur.image.assetId = g.assets[0].id; }
          catch (err) { cur.image.error = errText(err); }
        }
        if (r.kind === 'video') {
          if (cur.voice && (!was || was.voice !== cur.voice) && (doc.voice || {}).model !== 'none') {
            try { const v = await makeVoiceover({ cfg, meta, orgId: me.orgId, userId: me.userId, creationId: r.id, text: cur.voice, model: (doc.voice || {}).model, voice: (doc.voice || {}).voice || undefined }); cur.voiceAsset = { id: v.id, seconds: v.seconds }; }
            catch (err) { cur.voiceError = errText(err); }
          }
          if (cur.kind === 'image' && cur.prompt && (!was || was.prompt !== cur.prompt || !cur.imageId)) {
            try { const g = await makeImages({ cfg, meta, orgId: me.orgId, userId: me.userId, creationId: r.id, model: imgModel, prompt: stillPrompt(cur.prompt, theme), aspect: doc.aspect, n: 1 }); cur.imageId = g.assets[0].id; }
            catch (err) { cur.error = errText(err); }
          }
          if (cur.kind === 'ai' && (!was || was.prompt !== cur.prompt || was.kind !== 'ai')) cur.stale = true;
        }
      });
    }
    await updateCreation(r.id, me.orgId, me.userId, { doc });
  }
  return { creation: await creationFull(r.id, me, { advance: false }), said };
}

function mergeItem(kind, was, item) {
  const out = { ...was, ...item };
  if (kind === 'presentation' && was.image && item.image && was.image.prompt === item.image.prompt) out.image = { ...item.image, assetId: was.image.assetId };
  if (kind === 'video') {
    if (was.voiceAsset && was.voice === item.voice) out.voiceAsset = was.voiceAsset;
    else if (was.voice !== item.voice) delete out.voiceAsset;
    if (was.imageId && was.prompt === item.prompt) out.imageId = was.imageId;
    if (was.chat && item.chat && !Array.isArray(item.chat.lines)) out.chat = was.chat;
  }
  return out;
}

/** Makes one part of one scene or slide again. body: { id, sceneId?, slideId?, part: 'clip'|'voice'|'image' } */
export async function remake(user, me, body) {
  needMake(me);
  const r = await creationRow(body.id, me.orgId);
  if (!r) throw fail('No such creation.', 404);
  const cfg = await writerCfg(me.userId);
  const meta = metaOf(me, r.id);
  const doc = { ...(r.doc || {}) };
  const theme = doc.theme || DEFAULT_THEME;
  const models = await studioModels();
  const imgModel = preferred(models.image.filter((m) => !m.editOnly), 'image');
  if (r.kind === 'presentation') {
    const s = (doc.slides || []).find((x) => x.id === body.slideId);
    if (!s) throw fail('No such slide.', 404);
    const prompt = String(body.prompt || (s.image && s.image.prompt) || s.title || '').trim();
    if (!prompt) throw fail('Say what the picture shows.');
    const g = await makeImages({ cfg, meta, orgId: me.orgId, userId: me.userId, creationId: r.id, model: body.model || imgModel, prompt: stillPrompt(prompt, theme), aspect: '16:9', n: 1 });
    s.image = { prompt, assetId: g.assets[0].id };
  } else if (r.kind === 'video') {
    const s = (doc.scenes || []).find((x) => x.id === body.sceneId);
    if (!s) throw fail('No such scene.', 404);
    const part = body.part || (s.kind === 'ai' ? 'clip' : s.kind === 'image' ? 'image' : 'voice');
    if (part === 'clip') {
      const settings = (r.spec || {}).settings || {};
      const vm = models.video.find((m) => m.id === (body.model || (r.spec || {}).model)) || null;
      const withSound = (doc.clipSound != null ? !!doc.clipSound : settings.clipSound !== false) && !!(vm && vm.audio);
      const prompt = [s.prompt || s.what, withSound ? soundLine({ music: !!(doc.music && doc.music.assetId), narrated: !!s.voice }) : ''].filter(Boolean).join('\n\n');
      /* The clip starts from the scene's keyframe; one that no longer fits the scene's words is made again, to match the film's first shot. */
      let first = body.firstFrame || '';
      if (!first && vm && vm.frames.includes('first_frame')) {
        if (s.imageId && !s.stale) first = s.imageId;
        else if (s.keyframe || s.prompt) {
          const ref = (doc.scenes || []).find((x) => x.kind === 'ai' && x.id !== s.id && x.imageId && !x.videoId);
          try {
            const g = await makeImages({ cfg, meta, orgId: me.orgId, userId: me.userId, creationId: r.id, model: imgModel, prompt: keyframePrompt(s, { theme, sameAs: !!ref }), aspect: doc.aspect, resolution: '1K', n: 1, refs: ref ? [ref.imageId] : [] });
            s.imageId = g.assets[0].id;
            first = s.imageId;
            delete s.keyframeError;
          } catch (err) { s.keyframeError = errText(err); }
        }
      }
      await startClip({ cfg, meta, orgId: me.orgId, userId: me.userId, creationId: r.id, target: s.id, model: body.model || (r.spec || {}).model, prompt, seconds: s.seconds, aspect: doc.aspect, resolution: settings.resolution || '1080p', audio: withSound, firstFrame: first });
      s.kind = 'ai';
      delete s.stale;
      await updateCreation(r.id, me.orgId, me.userId, { status: 'making' });
    } else if (part === 'image') {
      const g = await makeImages({ cfg, meta, orgId: me.orgId, userId: me.userId, creationId: r.id, model: body.model || imgModel, prompt: stillPrompt(s.prompt || s.what, theme), aspect: doc.aspect, n: 1 });
      s.imageId = g.assets[0].id;
    } else {
      if (!s.voice) throw fail('This scene has no voiceover line.');
      const v = await makeVoiceover({ cfg, meta, orgId: me.orgId, userId: me.userId, creationId: r.id, text: s.voice, model: (doc.voice || {}).model, voice: (doc.voice || {}).voice || undefined });
      s.voiceAsset = { id: v.id, seconds: v.seconds };
      delete s.voiceError;
    }
  } else throw fail('Use the picture tools for a picture.');
  await updateCreation(r.id, me.orgId, me.userId, { doc });
  return { creation: await creationFull(r.id, me, { advance: false }) };
}

/** Music for a video, again or for the first time. body: { id, prompt } */
export async function music(user, me, body) {
  needMake(me);
  const r = await creationRow(body.id, me.orgId);
  if (!r || r.kind !== 'video') throw fail('No such video.', 404);
  const cfg = await writerCfg(me.userId);
  const doc = { ...(r.doc || {}) };
  const seconds = (doc.scenes || []).reduce((t, s) => t + (Number(s.seconds) || 0), 0) || 30;
  const m = await makeMusic({ cfg, meta: metaOf(me, r.id), orgId: me.orgId, userId: me.userId, creationId: r.id, prompt: String(body.prompt || (doc.music && doc.music.prompt) || ''), seconds });
  doc.music = { assetId: m.id, prompt: String(body.prompt || (doc.music && doc.music.prompt) || ''), volume: (doc.music && doc.music.volume) || 0.22 };
  await updateCreation(r.id, me.orgId, me.userId, { doc });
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

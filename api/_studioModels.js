/**
 * The models 8Legs Studio makes pictures, clips, voiceovers and music with:
 * OpenRouter's own lists (/images/models, /videos/models, the priced catalog),
 * what each can do, and what a job on it costs, as well as can be told
 * before it runs.
 *
 * Prices are OpenRouter's, in USD. What the organization is charged adds its
 * markup (priceFactor); what is held while a job runs is the estimate with
 * room to spare (the hold only decides whether a job may start; the charge is
 * what OpenRouter reports when it is done).
 */
import { OPENROUTER_BASE } from './_llm.js';
import { sql } from './_db.js';
import { bestImageSettings, bestVideoResolution } from './_studioCraft.js';

const TTL_MS = 30 * 60_000;
let cache = null;   // { at, image, video, music }

async function getJson(url, fetchImpl) {
  const r = await fetchImpl(url, { headers: { 'HTTP-Referer': 'https://www.8legs.world', 'X-Title': '8Legs.ai' } });
  const d = await r.json().catch(() => ({}));
  if (!r.ok || !Array.isArray(d.data)) throw new Error((d.error && d.error.message) || `OpenRouter answered ${r.status}`);
  return d.data;
}

const about = (s) => String(s || '').replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/[*_`#]+/g, '').replace(/\s+/g, ' ').trim().slice(0, 240);
const num = (v) => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? 0 : Number(v));
const enumOf = (p) => (p && Array.isArray(p.values) ? p.values.map(String) : []);

/* Tokens OpenRouter counts for one picture, by how the model is priced. */
function imageTokens(id, pricing) {
  if (/^openai\//.test(id)) return 4200;
  if (/^google\//.test(id)) return 1300;
  return pricing.prompt ? 2000 : 4175;
}

/** One picture's price on a model, in USD (before markup), or null when not known. */
export function imagePrice(m, { resolution = '' } = {}) {
  if (!m) return null;
  const p = m.pricing || {};
  let usd = null;
  if (num(p.image_output) > 0) usd = num(p.image_output) * imageTokens(m.id, p);
  else if (num(p.image) > 0) usd = num(p.image);
  if (usd === null) return null;
  const big = /^(4K|8K|3\.5K)$/i.test(resolution) ? 2.2 : /^(2K|2\.5K)$/i.test(resolution) ? 1.4 : 1;
  return Math.round(usd * big * 10000) / 10000;
}

/* What a clip on a model costs a second, from its price list, for one resolution, with or without sound. */
export function videoPerSecond(m, { resolution = '720p', audio = true } = {}) {
  const skus = (m && m.pricingSkus) || {};
  const res = String(resolution || '').toLowerCase();
  const entries = Object.entries(skus).map(([k, v]) => [k.toLowerCase(), num(v)]).filter(([, v]) => v > 0);
  if (!entries.length) return null;
  /* Priced by the token (Seedance): width × height × 24 frames ÷ 1024 a second. */
  const tok = entries.filter(([k]) => /^video_tokens/.test(k) && !/video_input/.test(k));
  if (tok.length) {
    const px = { '480p': 854 * 480, '720p': 1280 * 720, '1080p': 1920 * 1080, '4k': 3840 * 2160 }[res] || 1280 * 720;
    const want = tok.find(([k]) => k === `video_tokens_${res}`) || tok.find(([k]) => k === 'video_tokens') || tok[0];
    return Math.round(want[1] * (px * 24 / 1024) * 10000) / 10000;
  }
  const out = entries.filter(([k]) => !/input|reference|continuation|minimum|image_input|megapixel/.test(k));
  const pool = out.length ? out : entries;
  const val = ([k, v]) => (/cents/.test(k) ? v / 100 : v);
  const hasRes = (k) => /(_|^)(\d{3,4}p|\dk)(_|$)/.test(k);
  const resHit = pool.filter(([k]) => k.includes(`_${res}`) || k.endsWith(res));
  const audioOk = (k) => (audio ? !/without_audio/.test(k) : !/with_audio/.test(k) || /without_audio/.test(k));
  const pick = (list) => {
    const a = list.filter(([k]) => audioOk(k));
    const use = a.length ? a : list;
    return use.length ? Math.max(...use.map(val)) : null;
  };
  return pick(resHit) ?? pick(pool.filter(([k]) => !hasRes(k))) ?? pick(pool);
}

/**
 * Every image and video model, as the Studio's pickers and its planner need
 * them. Cached for half an hour.
 */
export async function studioModels({ fetchImpl = fetch, fresh = false } = {}) {
  if (!fresh && cache && Date.now() - cache.at < TTL_MS) return cache;
  const [imgList, vidList, priced, audioList] = await Promise.all([
    getJson(`${OPENROUTER_BASE}/images/models`, fetchImpl).catch(() => []),
    getJson(`${OPENROUTER_BASE}/videos/models`, fetchImpl).catch(() => []),
    getJson(`${OPENROUTER_BASE}/models?output_modalities=image`, fetchImpl).catch(() => []),
    getJson(`${OPENROUTER_BASE}/models?output_modalities=audio`, fetchImpl).catch(() => []),
  ]);
  const prices = new Map(priced.map((m) => [m.id, Object.fromEntries(Object.entries(m.pricing || {}).map(([k, v]) => [k, num(v)]))]));
  const image = imgList.map((m) => {
    const sp = m.supported_parameters || {};
    const refs = sp.input_references || null;
    const inputs = (m.architecture && m.architecture.input_modalities) || [];
    const row = {
      id: m.id,
      name: String(m.name || m.id).replace(/^[^:]+:\s*/, ''),
      maker: String(m.name || m.id).split(':')[0].trim(),
      about: about(m.description),
      created: Number(m.created) || null,
      aspects: enumOf(sp.aspect_ratio),
      resolutions: enumOf(sp.resolution),
      formats: enumOf(sp.output_format),
      background: enumOf(sp.background),
      quality: enumOf(sp.quality),
      maxN: sp.n && sp.n.max ? Number(sp.n.max) : 1,
      refsMin: refs ? Number(refs.min) || 0 : 0,
      refsMax: refs ? Number(refs.max) || 0 : 0,
      takesImages: inputs.includes('image'),
      takesText: inputs.includes('text'),
      pricing: prices.get(m.id) || {},
    };
    /* Models that only change a picture they are given: remove a background, edit. */
    row.editOnly = row.refsMin >= 1 || !row.takesText;
    row.vector = /vector|svg/i.test(`${m.id} ${m.description || ''}`) || row.formats.includes('svg');
    row.price = imagePrice(row);
    return row;
  }).filter((m) => !/:batch$/.test(m.id));
  const video = vidList.map((m) => {
    const ins = (m.input_modalities || []).map((x) => (x && x.type) || x);
    const req = m.required_input_modalities || [];
    const row = {
      id: m.id,
      name: String(m.name || m.id).replace(/^[^:]+:\s*/, ''),
      maker: String(m.name || m.id).split(':')[0].trim(),
      about: about(m.description),
      created: Number(m.created) || null,
      durations: (m.supported_durations || []).map(Number).filter((d) => d > 0).sort((a, b) => a - b),
      resolutions: (m.supported_resolutions || []).map(String),
      aspects: (m.supported_aspect_ratios || []).map(String),
      frames: (m.supported_frame_images || []).map(String),
      audio: !!m.generate_audio,
      takesImages: ins.includes('image'),
      needs: req.map(String),
      pricingSkus: m.pricing_skus || {},
    };
    /* A clip from words alone: not one that only edits, upscales or lip-syncs what it is given. */
    row.fromWords = !req.some((x) => x === 'video' || x === 'audio') && !(req.includes('image') && !req.includes('text')) && row.durations.length > 0;
    row.perSecond = videoPerSecond(row, { resolution: row.resolutions.includes('720p') ? '720p' : row.resolutions[0], audio: row.audio });
    return row;
  });
  const music = audioList.filter((m) => /lyria/i.test(m.id)).map((m) => ({
    id: m.id, name: String(m.name || m.id).replace(/^[^:]+:\s*/, ''), about: about(m.description),
    perTrack: (() => { const x = String(m.description || '').match(/\$(\d+(?:\.\d+)?)\s*per\s*(song|clip)/i); return x ? Number(x[1]) : 0.1; })(),
  }));
  if (image.length || video.length) cache = { at: Date.now(), image, video, music };
  return cache || { at: Date.now(), image, video, music };
}

/* What Studio reaches for when nobody (and no model) chose: good, fast, fairly priced. */
export const PREFERRED = {
  image: ['google/gemini-nano-banana-3', 'openai/gpt-image-2.6-flare', 'bytedance-seed/seedream-5-5', 'black-forest-labs/flux-3-1-image', 'google/gemini-3.1-flash-image'],
  imageEdit: ['google/gemini-nano-banana-3', 'openai/gpt-image-2.6-flare', 'bytedance-seed/seedream-5-5', 'krea/k3-edit'],
  removeBackground: ['recraft/remove-background'],
  video: ['google/veo-3.1-fast', 'bytedance/seedance-2.5', 'google/veo-3.1-lite', 'x-ai/grok-imagine-video-1.5', 'alibaba/wan-3.0', 'google/veo-3.1'],
  voice: ['elevenlabs/eleven-v4', 'elevenlabs/eleven-v4-turbo'],
  music: ['google/lyria-4', 'google/lyria-3-pro-preview', 'google/lyria-3-clip-preview'],
};

export function preferred(list, which) {
  const ids = new Set(list.map((m) => m.id));
  return (PREFERRED[which] || []).find((id) => ids.has(id)) || (list[0] && list[0].id) || '';
}

/** The nearest length a model can make a clip, in seconds. */
export function fitDuration(model, want) {
  const ds = (model && model.durations) || [];
  if (!ds.length) return Math.max(Math.round(Number(want) || 5), 1);
  const w = Number(want) || 5;
  return ds.reduce((best, d) => (Math.abs(d - w) < Math.abs(best - w) ? d : best), ds[0]);
}

/** The aspect a model can make that is nearest the one asked. */
export function fitAspect(model, want) {
  const as = (model && model.aspects) || [];
  if (!as.length || as.includes(want)) return want;
  const ratio = (s) => { const [a, b] = String(s).split(':').map(Number); return a && b ? a / b : 1; };
  const w = ratio(want);
  return as.reduce((best, a) => (Math.abs(ratio(a) - w) < Math.abs(ratio(best) - w) ? a : best), as[0]);
}

export function fitResolution(model, want = '720p') {
  const rs = (model && model.resolutions) || [];
  if (!rs.length || rs.includes(want)) return rs.length ? want : '';
  const order = ['360p', '480p', '720p', '768p', '1080p', '1K', '2K', '4K'];
  const wi = order.indexOf(want);
  return rs.slice().sort((a, b) => Math.abs(order.indexOf(a) - wi) - Math.abs(order.indexOf(b) - wi))[0];
}

/** What the organization pays on top of OpenRouter's price: 1 + markup / 100. */
export async function priceFactor(orgId) {
  if (!orgId) return 1;
  try {
    const [b] = await sql`select markup_pct from org_billing where org_id = ${orgId}`;
    return 1 + Number((b && b.markup_pct) || 0) / 100;
  } catch { return 1; }
}

/* A voiceover: ElevenLabs-class speech is about $0.0001-0.0003 a character. */
export const VOICE_PER_CHAR = 0.0003;
/* Writing a deck or a plan: a few thousand tokens on a capable model. */
export const WRITER_CALL_USD = 0.08;

/**
 * What one creation will cost, in USD (before markup), from its plan:
 * `{ usd, parts: [{ what, usd }], minutes }`.
 */
export function estimatePlan({ kind, plan, models, spec }) {
  const parts = [];
  const byId = (list, id) => (list || []).find((m) => m.id === id) || null;
  if (kind === 'image') {
    const m = byId(models.image, spec.model);
    const n = Math.max(1, Math.min(Number((spec.settings || {}).count) || 1, 4));
    const each = imagePrice(m, { resolution: bestImageSettings(m, { resolution: (spec.settings || {}).resolution }).resolution }) ?? 0.05;
    parts.push({ what: `${n} picture${n > 1 ? 's' : ''} · ${m ? m.name : spec.model}`, usd: each * n });
    return { usd: sum(parts), parts, minutes: 0.5 };
  }
  if (kind === 'presentation') {
    parts.push({ what: 'Writing the slides', usd: WRITER_CALL_USD });
    const slides = (plan && Array.isArray(plan.slides)) ? plan.slides : [];
    /* At planning time the outline has no picture prompts yet: about every other content slide gets one. */
    const wantPics = (spec.settings || {}).pictures !== false;
    const prompted = slides.filter((s) => s && s.image && s.image.prompt).length;
    const pics = !wantPics ? 0 : prompted || Math.ceil(slides.filter((s) => s && !['title', 'closing'].includes(s.layout)).length / 2);
    if (pics) {
      const m = byId(models.image, spec.imageModel || spec.model);
      const each = imagePrice(m) ?? 0.05;
      parts.push({ what: `${pics} picture${pics > 1 ? 's' : ''} · ${m ? m.name : 'image model'}`, usd: each * pics });
    }
    return { usd: sum(parts), parts, minutes: 1 + pics * 0.3 };
  }
  /* video */
  const scenes = (plan && Array.isArray(plan.scenes)) ? plan.scenes : [];
  const m = byId(models.video, spec.model);
  const res = bestVideoResolution(m, (spec.settings || {}).resolution || '1080p') || '720p';
  const audio = (spec.settings || {}).clipSound !== false && !!(m && m.audio);
  const per = m ? (videoPerSecond(m, { resolution: res, audio }) ?? 0.2) : 0.2;
  const ai = scenes.filter((s) => s && s.kind === 'ai');
  const aiSeconds = ai.reduce((t, s) => t + fitDuration(m, s.seconds), 0);
  if (ai.length) parts.push({ what: `${ai.length} AI clip${ai.length > 1 ? 's' : ''}, ${aiSeconds}s, ${res}${audio ? ', with sound' : ''} · ${m ? m.name : spec.model}`, usd: per * aiSeconds });
  const keyframes = m && m.frames && m.frames.includes('first_frame') ? ai.filter((s) => s.keyframe).length : 0;
  if (keyframes) {
    const pm = byId(models.image, preferred(models.image.filter((x) => !x.editOnly), 'image'));
    parts.push({ what: `${keyframes} keyframe${keyframes > 1 ? 's' : ''} the clips start from · ${pm ? pm.name : 'picture model'}`, usd: (imagePrice(pm) ?? 0.05) * keyframes });
  }
  const chars = scenes.reduce((t, s) => t + String((s && s.voice) || '').length, 0);
  if (chars && (spec.settings || {}).voiceover !== false) parts.push({ what: `Voiceover, ${chars} characters`, usd: chars * VOICE_PER_CHAR });
  if ((spec.settings || {}).music) {
    const mu = byId(models.music, PREFERRED.music.find((id) => byId(models.music, id)) || '');
    parts.push({ what: `Music · ${mu ? mu.name : 'Lyria'}`, usd: mu ? mu.perTrack : 0.1 });
  }
  const pics = scenes.filter((s) => s && s.kind === 'image').length;
  if (pics) parts.push({ what: `${pics} still picture${pics > 1 ? 's' : ''}`, usd: pics * 0.05 });
  parts.push({ what: 'Planning and writing', usd: WRITER_CALL_USD / 2 });
  return { usd: sum(parts), parts, minutes: ai.length ? 3 + ai.length * 0.4 : 1 };
}

const sum = (parts) => Math.round(parts.reduce((t, p) => t + (Number(p.usd) || 0), 0) * 10000) / 10000;

/** A model's line in the planner's list: id, what it is good at, and its price. */
export function modelLine(m, kind, note = '') {
  const known = note ? ` | known for: ${note}` : '';
  if (kind === 'video') {
    const ds = m.durations.filter((d) => d > 0);
    return `${m.id} | ${m.name} | ${ds.length ? `${ds[0]}-${ds[ds.length - 1]}s` : 'any length'} | ${m.resolutions.join('/')} | ${m.aspects.join(' ')}${m.audio ? ' | makes sound' : ' | silent'}${m.frames.includes('first_frame') ? ' | can start from a picture' : ''} | ~$${(m.perSecond ?? 0).toFixed(3)}/s${known} | ${m.about.slice(0, 140)}`;
  }
  return `${m.id} | ${m.name} | ${m.aspects.length ? m.aspects.slice(0, 8).join(' ') : 'any shape'}${m.resolutions.length ? ` | up to ${m.resolutions[m.resolutions.length - 1]}` : ''}${m.takesImages ? ' | takes reference pictures' : ''}${m.vector ? ' | vector/SVG' : ''}${m.background.includes('transparent') ? ' | transparent background' : ''} | ~$${(m.price ?? 0).toFixed(3)}/picture${known} | ${m.about.slice(0, 140)}`;
}

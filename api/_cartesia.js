/**
 * Cartesia (Sonic): text to speech straight from Cartesia, beside the speech
 * models that come through OpenRouter (api/_voice.js). A Cartesia model's id
 * is `cartesia/<Cartesia's model id>`; its voices are Cartesia's own, by id
 * (a UUID), with a name, a gender and the languages each speaks.
 *
 * The platform has one Cartesia key, sealed in platform_billing.cartesia_key
 * (set in Admin › Platform; migration 063), or CARTESIA_API_KEY in the
 * environment. Without one no Cartesia model is offered. Speech on it is held
 * and settled on the organization's 8Legs tokens like any other voice
 * (api/_voice.js speak), at CARTESIA_USD_PER_1K_CHARS.
 *
 * Measured from Israel on 2026-12-22, a Hebrew sentence: Sonic 3.6 sends its
 * first audio after ~450 ms and streams the rest (/tts/bytes, raw PCM).
 */
import crypto from 'crypto';
import { platformCartesiaKey } from './_llm.js';

export const CARTESIA_BASE = (process.env.CARTESIA_BASE_URL || 'https://api.cartesia.ai').replace(/\/$/, '');
/* Cartesia-Version: the API's dated version, the only one its spec lists on 2026-12-22. */
export const CARTESIA_VERSION = '2026-08-14';
const PREFIX = 'cartesia/';

export const isCartesia = (model) => typeof model === 'string' && model.startsWith(PREFIX);

/* The Cartesia models offered. `ms`: to the first audio of a Hebrew sentence, measured 2026-12-22. */
export const CARTESIA_MODELS = [
  {
    id: 'cartesia/sonic-3.6',
    name: 'Cartesia Sonic 3.6',
    about: 'Cartesia\'s fastest and most natural model: 44 languages, Hebrew among them, with native Israeli voices.',
    ms: 450,
  },
];

/* What a call's voice falls back to when it names none of Cartesia's (a voice of another model): its gender's first Hebrew voice. */
export const CARTESIA_DEFAULT_VOICE = {
  female: 'ebc02c0d-61fd-48f2-a6c9-0d6683b7d466',   // Ayala
  male: '3e32f3c5-9ac0-4192-9994-87fdb277120f',     // Noam
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isCartesiaVoice = (v) => UUID.test(String(v || ''));

/*
 * USD a character. Cartesia counts one credit a character; its Pro plan is
 * $5 for 100,000 credits, $0.05 per 1,000 characters (2026-12-22). Set
 * CARTESIA_USD_PER_1K_CHARS to what the platform's plan really costs.
 */
export function cartesiaPerChar() {
  const v = Number(process.env.CARTESIA_USD_PER_1K_CHARS);
  return (Number.isFinite(v) && v > 0 ? v : 0.05) / 1000;
}

/** The platform's Cartesia key, or '' when there is none. */
export async function cartesiaKey() {
  let k = '';
  try { k = await platformCartesiaKey(); } catch { /* the environment's, then */ }
  return String(k || process.env.CARTESIA_API_KEY || '').trim();
}

export const cartesiaHeaders = (key) => ({
  Authorization: `Bearer ${key}`,
  'Cartesia-Version': CARTESIA_VERSION,
  'Content-Type': 'application/json',
});

/** What Cartesia answered when it refused something: `{ said, code }`, its words (or the status) and its error_code. */
export async function cartesiaRefusal(r) {
  const t = await r.text().catch(() => '');
  try {
    const j = JSON.parse(t);
    const m = j && (j.message || j.title || (j.error && j.error.message) || j.error);
    if (m) return { said: String(m).slice(0, 300), code: String(j.error_code || '') };
  } catch { if (t) return { said: t.slice(0, 300), code: '' }; }
  return { said: `HTTP ${r.status}`, code: '' };
}
/** Its words alone. */
export const cartesiaSaid = async (r) => (await cartesiaRefusal(r)).said;

/*
 * A Cartesia plan speaks only so many sentences at once, over all calls (Free
 * 2, Pro 3, Startup 5, Scale 15). Over it, Free answers 429 at once, and the
 * paid plans once their queue is full. The sentence is asked for again after
 * each of these waits: a call asks for sentences ahead of when they are
 * heard, so most of them cost the person nothing.
 */
export const CARTESIA_BUSY_WAITS_MS = [150, 250, 400, 600, 800, 1000, 1200, 1500, 2000];
/** Whether a refusal only means "too many at once". */
export const cartesiaBusy = (status, code) => status === 429 && (!code || code === 'concurrency_limited');

/** Whether Cartesia accepts a key: `{ ok, why }`. */
export async function checkCartesiaKey(key, { fetchImpl = fetch } = {}) {
  try {
    const r = await fetchImpl(`${CARTESIA_BASE}/voices?limit=1`, { headers: cartesiaHeaders(String(key || '').trim()) });
    if (r.ok) return { ok: true, why: '' };
    return { ok: false, why: await cartesiaSaid(r) };
  } catch (err) {
    return { ok: false, why: err.message || 'Cartesia could not be reached.' };
  }
}

/* ─────────────────── the voices ─────────────────── */

const VOICES_TTL_MS = 10 * 60_000;
let voiceCache = null;   // { at, keyId, list }
const keyId = (key) => crypto.createHash('sha256').update(String(key)).digest('hex').slice(0, 16);

/* The languages a voice speaks: Cartesia's `language` and its accents' locales ("he-IL" → "he"). */
function langsOf(v) {
  const out = [];
  const add = (code) => {
    const c = String(code || '').slice(0, 2).toLowerCase();
    if (/^[a-z]{2}$/.test(c) && !out.includes(c)) out.push(c);
  };
  add(v.language);
  for (const a of Array.isArray(v.accents) ? v.accents : []) add(a && a.locale);
  return out;
}

/** One of Cartesia's voices as the platform shows it. */
export function shapeVoice(v) {
  const name = String(v.name || '').replace(/\s+/g, ' ').trim().slice(0, 40);
  return {
    id: String(v.id),
    name: name || String(v.id),
    gender: v.gender === 'feminine' ? 'female' : v.gender === 'masculine' ? 'male' : '',
    about: String(v.tagline || '').replace(/\s+/g, ' ').trim().slice(0, 60),
    /* The languages it speaks, its own first. */
    langs: langsOf(v),
    /* A voice made in the platform's own Cartesia account (a cloned voice). */
    own: v.is_owner === true,
  };
}

async function listVoices(key, query, fetchImpl, maxPages = 10) {
  const out = [];
  let after = '';
  for (let i = 0; i < maxPages; i++) {
    const url = new URL(`${CARTESIA_BASE}/voices`);
    url.searchParams.set('limit', '100');
    for (const [k, v] of Object.entries(query)) url.searchParams.set(k, v);
    if (after) url.searchParams.set('starting_after', after);
    const r = await fetchImpl(url.toString(), { headers: cartesiaHeaders(key) });
    if (!r.ok) throw new Error(`Cartesia's voices: ${await cartesiaSaid(r)}`);
    const d = await r.json().catch(() => ({}));
    if (!Array.isArray(d.data)) throw new Error('Cartesia sent no voices.');
    out.push(...d.data);
    if (!d.has_more || !d.next_page) break;
    after = String(d.next_page);
  }
  return out;
}

/*
 * The voices offered: the platform's own (made in its Cartesia account), then
 * those that speak Hebrew (native Israeli voices first), then English, Arabic
 * and Russian ones: the languages spoken in Israel. Cartesia has a thousand
 * voices in all.
 */
export async function cartesiaVoices({ key, fetchImpl = fetch } = {}) {
  const k = key || await cartesiaKey();
  if (!k) return [];
  const id = keyId(k);
  if (voiceCache && voiceCache.keyId === id && Date.now() - voiceCache.at < VOICES_TTL_MS) return voiceCache.list;
  const [own, he, en, ar, ru] = await Promise.all([
    listVoices(k, { is_owner: 'true' }, fetchImpl, 3).catch(() => []),
    listVoices(k, { language: 'he' }, fetchImpl),
    listVoices(k, { language: 'en' }, fetchImpl).catch(() => []),
    listVoices(k, { language: 'ar' }, fetchImpl, 3).catch(() => []),
    listVoices(k, { language: 'ru' }, fetchImpl, 3).catch(() => []),
  ]);
  const seen = new Set();
  const list = [];
  const take = (v) => {
    if (!v || !v.id || seen.has(v.id) || v.status === 'archived') return;
    seen.add(v.id);
    list.push(shapeVoice(v));
  };
  own.forEach(take);
  he.filter((v) => String(v.language || '').toLowerCase() === 'he').forEach(take);
  he.forEach(take);
  en.forEach(take);
  ar.forEach(take);
  ru.forEach(take);
  if (list.length) voiceCache = { at: Date.now(), keyId: id, list };
  return list;
}

/** Forgets the voices, so the next look asks Cartesia again (a new key). */
export function forgetCartesiaVoices() { voiceCache = null; }

/**
 * The Cartesia models, shaped like api/_voice.js speechModels' entries, or []
 * when the platform has no Cartesia key (or Cartesia cannot be reached).
 */
export async function cartesiaSpeechModels({ fetchImpl = fetch } = {}) {
  const key = await cartesiaKey();
  if (!key) return [];
  let voices;
  try { voices = await cartesiaVoices({ key, fetchImpl }); } catch (err) {
    console.warn('[cartesia] the voices could not be listed:', err.message);
    return [];
  }
  if (!voices.length) return [];
  const perChar = cartesiaPerChar();
  return CARTESIA_MODELS.map((m) => ({
    id: m.id,
    name: m.name,
    provider: 'Cartesia',
    about: m.about,
    voices,
    formats: ['pcm'],
    /* generation_config.speed: 0.6 to 1.5. */
    speed: { min: 0.6, max: 1.5 },
    instructions: false,
    price: { prompt: perChar, completion: 0 },
    perChar: true,
    he: true,
    ms: m.ms,
  }));
}

/* ─────────────────── speaking ─────────────────── */

/*
 * The language Cartesia is told the text is in: what the letters say (Hebrew,
 * Arabic, Russian), else the call's language, else English. A Hebrew call's
 * "3" is then read as a Hebrew number.
 */
export function speechLanguage(text, language) {
  const t = String(text || '');
  if (/[֐-׿]/.test(t)) return 'he';
  if (/[؀-ۿ]/.test(t)) return 'ar';
  if (/[Ѐ-ӿ]/.test(t)) return 'ru';
  if (typeof language === 'string' && /^[a-z]{2}$/.test(language)) return language;
  return 'en';
}

/** Cartesia's model id for one of ours: 'cartesia/sonic-3.6' → 'sonic-3.6'. */
export const cartesiaModelId = (model) => String(model || '').slice(PREFIX.length);

/**
 * The request that speaks `text`: `{ url, init }` for fetch. The audio comes
 * back as 16-bit little-endian mono PCM at `rate`, streamed.
 */
export function cartesiaRequest({ key, model, voice, text, speed, language, rate = 24000, signal }) {
  const body = {
    model_id: cartesiaModelId(model),
    transcript: text,
    voice: { mode: 'id', id: voice },
    language: speechLanguage(text, language),
    output_format: { container: 'raw', encoding: 'pcm_s16le', sample_rate: rate },
  };
  const sp = Number(speed);
  if (Number.isFinite(sp) && sp !== 1) body.generation_config = { speed: Math.min(Math.max(sp, 0.6), 1.5) };
  return {
    url: `${CARTESIA_BASE}/tts/bytes`,
    init: { method: 'POST', headers: cartesiaHeaders(key), body: JSON.stringify(body), signal },
  };
}

/**
 * Voice: speech-to-text and text-to-speech through OpenRouter, for voice calls
 * with an AI Chatbot (api/voice.js).
 *
 * A call is a cascade, the way most voice-agent products work: the browser
 * hears the person and cuts their speech where they pause, the speech is
 * transcribed here (transcribe), the chatbot answers as usual, streamed
 * (api/_llm.js llmStream), and the answer is spoken clause by clause
 * (nextClause, speak), so the first words play while the rest is still being
 * written. Everything goes through the platform's OpenRouter key and is held
 * and settled like any model call (holdAudio / settleAudio).
 *
 * OpenRouter's catalogs say which voices a model has, but not what language
 * each speaks or whether a voice is a woman's or a man's. HEBREW and FAST
 * below are what was measured on 2026-12-13 (a Hebrew sentence spoken by each
 * model and transcribed back; time to the first byte from Israel), and
 * voiceGender reads the voice's name.
 *
 * Cartesia's models (api/_cartesia.js, `cartesia/…`) come straight from
 * Cartesia, on the platform's Cartesia key, and are offered beside them.
 */
import { OPENROUTER_BASE, orHeaders, holdAudio, settleAudio, releaseAudio, llmStream, replyText } from './_llm.js';
import { logError } from './_errorLog.js';
import {
  isCartesia, isCartesiaVoice, cartesiaKey, cartesiaSpeechModels, cartesiaRequest, cartesiaRefusal, cartesiaBusy, cartesiaPerChar,
  CARTESIA_DEFAULT_VOICE, CARTESIA_BUSY_WAITS_MS,
} from './_cartesia.js';

const fail = (message, code, status) => Object.assign(new Error(message), { code, status });

/* What a call starts with until someone picks otherwise: the fastest that speak Hebrew well. */
export const VOICE_DEFAULTS = {
  stt: 'assemblyai/universal-3-6-pro',
  tts: 'elevenlabs/eleven-v4-turbo',
  model: 'anthropic/claude-haiku-5.5',
  voice: { female: 'sarah', male: 'george' },
};

/*
 * Measured on 2026-12-13. `he`: true speaks (or transcribes) Hebrew
 * correctly, false does not (an English accent reading the letters, or the
 * provider refuses 'he'). `ms`: milliseconds to the first audio byte (speech)
 * or to the text of a three-second clip (transcription), from Israel.
 */
export const MEASURED = {
  tts: {
    'elevenlabs/eleven-v4-turbo': { he: true, ms: 610 },
    'elevenlabs/eleven-v4': { he: true, ms: 1160 },
    'elevenlabs/eleven-v3': { he: true, ms: 1350 },
    'elevenlabs/eleven-v3-conversational': { he: true, ms: 1300 },
    'x-ai/grok-voice-tts-1.0': { he: true, ms: 590 },
    'mistralai/voxtral-mini-tts-3-0': { he: true, ms: 660 },
    'assemblyai/assemblyai-tts-1-1': { he: true, ms: 790 },
    'heygen/heygen-voice-1-turbo': { he: true, ms: 1470 },
    'google/gemini-3.8-flash-tts': { he: true, ms: 3400 },
    'google/gemini-3.8-flash-lite-tts': { he: true, ms: 2400 },
    'google/gemini-2.5-flash-tts': { he: true, ms: 3240 },
    'minimax/speech-2.8-turbo': { he: true, ms: 2320 },
    'bytedance-seed/seed-tts-3-0': { he: true, ms: 2310 },
    'elevenlabs/eleven-flash-v2.5': { he: false, ms: 510 },
    'elevenlabs/eleven-turbo-v2.5': { he: false, ms: 660 },
    'elevenlabs/eleven-multilingual-v2': { he: false, ms: 760 },
    'microsoft/mai-voice-2.1-flash': { he: false, ms: 1830 },
    'qwen/qwen3-tts-1.7b': { he: false, ms: 1300 },
    'qwen/qwen-audio-3.1-tts-flash': { he: false, ms: 2260 },
    'deepgram/flux-tts': { he: false, ms: 950 },
    'speechify/simba-3.5': { he: false, ms: 570 },
  },
  stt: {
    'assemblyai/universal-3-6-pro': { he: true, ms: 330, perMin: 0.005 },
    'x-ai/grok-stt-2.0': { he: true, ms: 470, perMin: 0.00167 },
    'nvidia/nemotron-3.5-transcribe': { he: true, ms: 500, perMin: 0.001 },
    'openai/gpt-4o-mini-transcribe': { he: true, ms: 580, perMin: 0.0021 },
    'microsoft/mai-transcribe-2.5': { he: true, ms: 630, perMin: 0.00167 },
    'openai/whisper-large-v3-turbo': { he: true, ms: 640, perMin: 0.0002 },
    'openai/gpt-4o-transcribe': { he: true, ms: 680, perMin: 0.0043 },
    'elevenlabs/scribe-v2': { he: true, ms: 690, perMin: 0.0037 },
    'openai/whisper-1': { he: true, ms: 1700, perMin: 0.006 },
    'deepgram/nova-3': { he: true, ms: 2000, perMin: 0.0043 },
    'google/gemini-3.5-transcribe': { he: true, ms: 2700, perMin: 0.0069 },
    'qwen/qwen-audio-3.1-asr-flash': { he: true, ms: 5700, perMin: 0.0003 },
    'mistralai/voxtral-mini-transcribe-3-0': { he: false },
    'cohere/transcribe-2': { he: false },
    'cohere/transcribe-2-nano': { he: false },
  },
};

/* ─────────────────── who a voice is ─────────────────── */

const GEMINI_VOICES = {
  female: ['zephyr', 'kore', 'leda', 'aoede', 'callirrhoe', 'autonoe', 'despina', 'erinome', 'laomedeia', 'achernar', 'gacrux', 'pulcherrima', 'vindemiatrix', 'sulafat'],
  male: ['puck', 'charon', 'fenrir', 'orus', 'enceladus', 'iapetus', 'umbriel', 'algieba', 'algenib', 'rasalgethi', 'alnilam', 'schedar', 'achird', 'zubenelgenubi', 'sadachbia', 'sadaltager'],
};
/* First names that appear in the voices' ids across the catalog. */
const NAMES = {
  female: 'sarah alice bella jessica laura lily matilda charlotte aria eve ara emily harper mia isla olivia sophia emma nadine tabitha noelle meredith sabrina elowen jocelyn marielle corinne iona cecily felicity audrey carrie constanza dua giada hailey ina kyla magdalena malvina marlize nancy orla sara soile hyerim kanon jane marie valeria soleil tara leah jess serena vivian sohee anna thalia amalthea andromeda agathe agustina antonia ama aisha alexis alicia alma ayana bree brittany brooke bukola nova sky skye kore leda aoede zendaya sharron nadia heart nicole river belinda beatrice'.split(' '),
  male: 'george adam bill brian callum charlie chris daniel eric harry liam roger will rex leo paul oliver grant klaus dhruv bram gareth lucian weston vincent soren kieran hugh ewan jonah simon rory antonioluis corne donatien egemen ernest espen ewald gunther heitung hongbin javierfernando jorg kliment mauritz nelson oriol oz peter shubham steven titus troy tuan yasser uncle_fu dylan eric ryan aiden dan zac apollo arcas aries alvaro aquila bruce mpho livesteve valentino simba alec alfonso alton amon ankit anthony archie arun'.split(' '),
};
const FEMALE_WORD = /(^|[^a-z])(female|woman|girl|lady|queen|wife|mother|mom|sister)/i;
const MALE_WORD = /(^|[^a-z])(male|man|boy|guy|bloke|gentleman|husband|father|dad|brother|king)(?![a-z])/i;

/** 'female' | 'male' | '' (not known) for one of a model's voices. */
export function voiceGender(model, voice) {
  /* "English_CalmWoman" → "english_calm_woman", so the words can be told apart. */
  const v = String(voice || '').replace(/([a-z])([A-Z])/g, '$1_$2').toLowerCase();
  if (!v) return '';
  if (/^google\//.test(String(model))) {
    if (GEMINI_VOICES.female.includes(v)) return 'female';
    if (GEMINI_VOICES.male.includes(v)) return 'male';
  }
  if (FEMALE_WORD.test(v) || /(^|_)female(_|$)/.test(v)) return 'female';
  if (MALE_WORD.test(v) || /(^|_)male(_|$)/.test(v)) return 'male';
  const words = v.replace(/^(aai|aura-2|flux|multi|en|gb|fr|es|de)[-_]/g, '').split(/[^a-z]+/).filter(Boolean);
  for (const w of words) {
    if (NAMES.female.includes(w)) return 'female';
    if (NAMES.male.includes(w)) return 'male';
  }
  return '';
}

/* ─────────────────── the catalogs ─────────────────── */

const CATALOG_TTL_MS = 10 * 60_000;
const caches = { tts: null, stt: null };

async function getJson(url, fetchImpl) {
  const r = await fetchImpl(url);
  const d = await r.json().catch(() => ({}));
  if (!r.ok || !Array.isArray(d.data)) throw new Error((d.error && d.error.message) || `OpenRouter answered ${r.status}`);
  return d.data;
}

const num = (v) => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? 0 : Number(v));
/* Who makes a model, by OpenRouter's name for it ("ElevenLabs: Eleven v4 Turbo"), else its id ("elevenlabs/…"). */
export function providerOf(id, name) {
  const n = String(name || '');
  if (n.includes(':')) return n.slice(0, n.indexOf(':')).trim();
  return String(id || '').split('/')[0];
}
const about = (s) => String(s || '').replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/[*_`#]+/g, '').replace(/\s+/g, ' ').trim().slice(0, 200);

/**
 * The speech models a call can speak with: Cartesia's first (when the
 * platform has a Cartesia key), then OpenRouter's. Each is `{ id, name,
 * provider, about, voices: [{ id, gender, langs, name?, about? }], formats, speed:
 * {min,max}|null, instructions, price: { prompt, completion }, perChar, he, ms }`.
 * Either list missing (its provider unreachable) leaves the other.
 */
export async function speechModels({ fetchImpl = fetch } = {}) {
  let failed = null;
  const [cartesia, openrouter] = await Promise.all([
    cartesiaSpeechModels({ fetchImpl }).catch(() => []),
    openRouterSpeechModels({ fetchImpl }).catch((err) => { failed = err; return caches.tts ? caches.tts.list : []; }),
  ]);
  const list = [...cartesia, ...openrouter];
  if (!list.length && failed) throw failed;
  return list;
}

/* OpenRouter's speech models, as speechModels describes them. Public; needs no key. */
async function openRouterSpeechModels({ fetchImpl = fetch } = {}) {
  if (caches.tts && Date.now() - caches.tts.at < CATALOG_TTL_MS) return caches.tts.list;
  const [models, priced] = await Promise.all([
    getJson(`${OPENROUTER_BASE}/audio/speech/models`, fetchImpl),
    getJson(`${OPENROUTER_BASE}/models?output_modalities=speech`, fetchImpl).catch(() => []),
  ]);
  const prices = new Map(priced.map((m) => [m.id, m.pricing || {}]));
  const list = models.map((m) => {
    const out = (Array.isArray(m.output_modalities) && m.output_modalities.find((o) => o && o.type === 'speech')) || {};
    const sp = out.supported_parameters || {};
    const voices = Array.isArray(sp.voice && sp.voice.values) ? sp.voice.values.map(String) : [];
    const pr = prices.get(m.id) || {};
    const price = { prompt: num(pr.prompt), completion: num(pr.completion) };
    const measured = MEASURED.tts[m.id] || {};
    /* What its voices speak: every one English, and Hebrew where the model was tested and does (MEASURED). */
    const langs = measured.he === true ? ['en', 'he'] : ['en'];
    return {
      id: m.id,
      name: m.name || m.id,
      provider: providerOf(m.id, m.name),
      about: about(m.description),
      voices: voices.map((v) => ({ id: v, gender: voiceGender(m.id, v), langs })),
      formats: Array.isArray(sp.response_format && sp.response_format.values) ? sp.response_format.values : [],
      speed: sp.speed && sp.speed.type === 'range' ? { min: num(sp.speed.min), max: num(sp.speed.max) } : null,
      instructions: !!sp.instructions,
      price,
      /* Most speech models are priced by the character of text; the rest by tokens or seconds. */
      perChar: price.prompt > 0 && !price.completion,
      he: measured.he === undefined ? null : measured.he,
      ms: measured.ms || null,
    };
  }).filter((m) => m.formats.includes('pcm'));
  if (list.length) caches.tts = { at: Date.now(), list };
  return list;
}

/** What a transcription model costs a minute, in USD, as well as can be told. */
function sttPerMinute(id, price) {
  const m = MEASURED.stt[id];
  if (m && m.perMin) return m.perMin;
  if (price.completion > 0) return null;            // priced by tokens: not known per minute
  if (price.prompt >= 0.01) return price.prompt / 60; // priced by the hour
  return price.prompt > 0 ? price.prompt * 60 : null; // priced by the second
}

/** OpenRouter's transcription models: `{ id, name, about, perMin, he, ms }`. */
export async function transcriptionModels({ fetchImpl = fetch } = {}) {
  if (caches.stt && Date.now() - caches.stt.at < CATALOG_TTL_MS) return caches.stt.list;
  const [models, priced] = await Promise.all([
    getJson(`${OPENROUTER_BASE}/audio/transcriptions/models`, fetchImpl),
    getJson(`${OPENROUTER_BASE}/models?output_modalities=transcription`, fetchImpl).catch(() => []),
  ]);
  const prices = new Map(priced.map((m) => [m.id, m.pricing || {}]));
  const list = models.map((m) => {
    const pr = prices.get(m.id) || {};
    const price = { prompt: num(pr.prompt), completion: num(pr.completion) };
    const measured = MEASURED.stt[m.id] || {};
    return {
      id: m.id,
      name: m.name || m.id,
      about: about(m.description),
      perMin: sttPerMinute(m.id, price),
      he: measured.he === undefined ? null : measured.he,
      ms: measured.ms || null,
    };
  });
  if (list.length) caches.stt = { at: Date.now(), list };
  return list;
}

/* ─────────────────── audio ─────────────────── */

/**
 * A WAV file's format: `{ rate, channels, bits, seconds, dataOffset }`, or null
 * when it is not plain 16-bit PCM WAV (the only kind the browser sends).
 */
export function wavInfo(buf) {
  if (!buf || buf.length < 44 || buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WAVE') return null;
  let at = 12;
  let fmt = null;
  while (at + 8 <= buf.length) {
    const id = buf.toString('ascii', at, at + 4);
    const size = buf.readUInt32LE(at + 4);
    if (id === 'fmt ') {
      fmt = { format: buf.readUInt16LE(at + 8), channels: buf.readUInt16LE(at + 10), rate: buf.readUInt32LE(at + 12), bits: buf.readUInt16LE(at + 22) };
    } else if (id === 'data') {
      if (!fmt || fmt.format !== 1 || fmt.bits !== 16 || fmt.channels < 1 || fmt.rate < 8000 || fmt.rate > 48000) return null;
      const bytes = Math.min(size, buf.length - at - 8);
      return { rate: fmt.rate, channels: fmt.channels, bits: 16, seconds: bytes / (fmt.rate * fmt.channels * 2), dataOffset: at + 8 };
    }
    at += 8 + size + (size % 2);
  }
  return null;
}

/* The longest stretch of speech transcribed in one call: OpenRouter stops at about a minute. */
export const MAX_SEGMENT_SECONDS = 55;

/**
 * Transcribes one stretch of speech (a WAV buffer). Held and settled on the
 * platform's tokens. Returns `{ text, cost, seconds }`.
 */
export async function transcribe({ cfg, meta = {}, model, wav, language, signal, tab = null, fetchImpl = fetch }) {
  const info = wavInfo(wav);
  if (!info) throw fail('The audio must be 16-bit PCM WAV.', 'BAD_AUDIO', 400);
  if (info.seconds > MAX_SEGMENT_SECONDS) throw fail(`A stretch of speech may be up to ${MAX_SEGMENT_SECONDS} seconds.`, 'TOO_LONG', 413);
  const measured = MEASURED.stt[model];
  const perSecond = measured && measured.perMin ? measured.perMin / 60 : 0.0005;
  const est = Math.max(info.seconds * perSecond * 2, 0.00005);
  /* On a turn's tab (audioTab), the hold is the tab's and the cost is settled with the turn's. */
  const { key, hold, orgId } = tab ? { key: await tab.reserve(est), hold: null, orgId: null } : await holdAudio({ cfg, meta, est });
  const giveBack = () => (tab ? tab.refund(est) : releaseAudio(hold));

  const body = { model, input_audio: { data: wav.toString('base64'), format: 'wav' } };
  if (language && /^[a-z]{2}$/.test(language)) body.language = language;
  let r;
  let d;
  try {
    r = await fetchImpl(`${OPENROUTER_BASE}/audio/transcriptions`, { method: 'POST', headers: orHeaders(key), body: JSON.stringify(body), signal });
    d = await r.json().catch(() => ({}));
  } catch (err) {
    await giveBack();
    throw err;
  }
  if (!r.ok || typeof d.text !== 'string') {
    await giveBack();
    const said = (d.error && d.error.message) || `HTTP ${r.status}`;
    await logError({ source: 'openrouter', message: `Transcription failed (${model}): ${String(said).slice(0, 400)}`, context: { model, from: meta.source || null, org: orgId } });
    throw fail(`The speech could not be transcribed: ${said}`, 'STT', r.ok ? 502 : r.status);
  }
  const cost = d.usage && Number.isFinite(Number(d.usage.cost)) ? Number(d.usage.cost) : info.seconds * perSecond;
  if (tab) tab.charge(model, cost);
  else await settleAudio({ orgId, meta, model, cost, hold, fetchImpl });
  return { text: d.text.trim(), cost, seconds: info.seconds };
}

/* What a stretch of speech costs when OpenRouter's catalog prices it by tokens (Gemini: ~25 audio tokens a second). */
function speechEstimate(info, chars, seconds) {
  if (!info) return chars * 0.0001;
  if (info.perChar) return chars * info.price.prompt;
  return info.price.prompt * Math.ceil(chars / 2) + info.price.completion * 25 * Math.max(seconds, chars / 12);
}

/* Asks OpenRouter what a generation cost, a few times: it knows only after some seconds. */
async function generationCost(id, key, fetchImpl, { tries = 8, every = 2500 } = {}) {
  for (let i = 0; i < tries; i++) {
    await new Promise((res) => setTimeout(res, every));
    try {
      const r = await fetchImpl(`${OPENROUTER_BASE}/generation?id=${encodeURIComponent(id)}`, { headers: orHeaders(key) });
      if (r.ok) {
        const d = await r.json();
        const c = d && d.data && Number(d.data.total_cost);
        if (Number.isFinite(c)) return c;
      }
    } catch { /* try again */ }
  }
  return null;
}

async function later(work) {
  try {
    const { waitUntil } = await import('@vercel/functions');
    waitUntil(work);
  } catch { await work; }
}

/* ─────────────────── how the agent says a word ─────────────────── */

/*
 * The agent's pronunciation list (agent.voice.pronunciation, the Voice call
 * tab's "Pronunciation"): `[{ word, say, prefixes }]`. Wherever the voice
 * would read `word` it reads `say` instead (the word with nikud, spelled as
 * it sounds, or in another script), so it sounds the same every time. Only
 * the speech changes: what is shown, kept and analysed is the word as written.
 *
 * A word is matched whole ("דן" is not "עדן" or "דני"), Latin letters in any
 * case, and spaces inside it as any run of spaces. With `prefixes` (the
 * default) it is matched behind Hebrew's one-letter prefixes too, up to three
 * (ו ה ב כ ל מ ש: "לאורי", "ובשמור"), and before a Latin word or a number
 * with a hyphen ("ל-8Legs"); the prefix is kept, and the hyphen is dropped
 * when what is said is in Hebrew letters. A word on the list that is spelled
 * like a prefix and another word ("בטל" beside "טל") is taken as itself.
 */
export const PRONUNCIATION_MAX = 200;
const PRON_WORD_MAX = 60;
const PRON_SAY_MAX = 120;
/* Nikud and cantillation marks: a word typed with them still matches the text the model writes, which has none. */
const HE_POINTS = /[\u0591-\u05BD\u05BF\u05C1\u05C2\u05C4\u05C5\u05C7]/g;
const NOT_AFTER_LETTER = '(?<![\\p{L}\\p{M}\\p{N}])';
const NOT_BEFORE_LETTER = '(?![\\p{L}\\p{M}\\p{N}])';
const HE_PREFIX = '[והבכלמש]{1,3}?[-\u05BE]?';
const STARTS_HEBREW = /^[\u0591-\u05F4]/;

/** The list as kept: whole entries only, each word once, at most PRONUNCIATION_MAX. */
export function cleanPronunciation(list, max = PRONUNCIATION_MAX) {
  const out = [];
  const seen = new Set();
  for (const x of Array.isArray(list) ? list : []) {
    if (out.length >= max) break;
    if (!x || typeof x !== 'object') continue;
    const word = String(x.word || '').replace(/\s+/g, ' ').trim().slice(0, PRON_WORD_MAX);
    const say = String(x.say || '').replace(/\s+/g, ' ').trim().slice(0, PRON_SAY_MAX);
    const key = pronKey(word);
    if (!key || !say || seen.has(key)) continue;
    seen.add(key);
    out.push({ word, say, prefixes: x.prefixes !== false });
  }
  return out;
}

const pronKey = (s) => String(s || '').replace(HE_POINTS, '').replace(/\s+/g, ' ').trim().toLowerCase();
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/* One regular expression per list, kept for the lists in use (a call speaks every clause through the same one). */
const PRON_CACHE = new Map();
function pronMatcher(list) {
  const cacheKey = JSON.stringify(list);
  const hit = PRON_CACHE.get(cacheKey);
  if (hit) return hit;
  const entries = list.map((w) => ({ ...w, key: pronKey(w.word) })).filter((w) => w.key)
    .sort((a, b) => b.key.length - a.key.length);
  const byKey = new Map(entries.map((w) => [w.key, w]));
  const pattern = (w) => escapeRe(w.key).replace(/ /g, '\\s+');
  const whole = entries.map(pattern).join('|');
  const prefixed = entries.filter((w) => w.prefixes).map(pattern).join('|');
  /* The word as itself first, so a listed word that starts like a prefix is not split. */
  const re = new RegExp(`${NOT_AFTER_LETTER}(?:(${whole})${prefixed ? `|(${HE_PREFIX})(${prefixed})` : ''})${NOT_BEFORE_LETTER}`, 'giu');
  const m = { re, byKey };
  PRON_CACHE.set(cacheKey, m);
  if (PRON_CACHE.size > 64) PRON_CACHE.delete(PRON_CACHE.keys().next().value);
  return m;
}

/** `text` as the voice is to read it: every word on the list said its own way. */
export function pronounce(text, list) {
  const s = String(text || '');
  /* The agent's own list and its gender list together (wordsFor). */
  const words = cleanPronunciation(list, PRONUNCIATION_MAX * 2);
  if (!s || !words.length) return s;
  /* A list that cannot be applied never keeps the voice from speaking: it says the text as written. */
  try {
    const { re, byKey } = pronMatcher(words);
    re.lastIndex = 0;
    return s.replace(re, (all, whole, prefix, after) => {
      const w = byKey.get(pronKey(whole !== undefined ? whole : after));
      if (!w) return all;
      if (whole !== undefined) return w.say;
      return (STARTS_HEBREW.test(w.say) ? prefix.replace(/[-\u05BE]$/, '') : prefix) + w.say;
    });
  } catch {
    return s;
  }
}

/*
 * Words written the same to a man and to a woman but said differently ("לך":
 * לְךָ to a man, לָךְ to a woman): on a call the voice says each the way that
 * fits the person it is talking to, as far as that is known
 * (api/_callerGender.js). Until it is known nothing changes; the agent is then
 * told to use forms that fit both.
 *
 * Every agent has GENDER_WORDS until its Voice call tab changes them
 * (agent.voice.genderWords, `[{ word, male, female, prefixes }]`); then its
 * own list is kept, and "Back to the fixed set" removes it. Left out on
 * purpose: words that are also something else when written this way
 * ("הזמנת", "השארת", "שאלת", "הבנת", "את"). "לך" and "בך" are not matched
 * behind a prefix: "מלך" and "הלך" are other words.
 */
export const GENDER_WORDS = [
  ['לך', 'לְךָ', 'לָךְ', false],
  ['שלך', 'שֶׁלְּךָ', 'שֶׁלָּךְ'],
  ['אותך', 'אוֹתְךָ', 'אוֹתָךְ'],
  ['איתך', 'אִיתְּךָ', 'אִיתָּךְ'],
  ['בך', 'בְּךָ', 'בָּךְ', false],
  ['ממך', 'מִמְּךָ', 'מִמֵּךְ'],
  ['אליך', 'אֵלֶיךָ', 'אֵלַיִךְ'],
  ['עליך', 'עָלֶיךָ', 'עָלַיִךְ'],
  ['לפניך', 'לְפָנֶיךָ', 'לְפָנַיִךְ'],
  ['אצלך', 'אֶצְלְךָ', 'אֶצְלֵךְ'],
  ['בשבילך', 'בִּשְׁבִילְךָ', 'בִּשְׁבִילֵךְ'],
  ['עבורך', 'עֲבוּרְךָ', 'עֲבוּרֵךְ'],
  ['שמך', 'שִׁמְךָ', 'שְׁמֵךְ'],
  ['אמרת', 'אָמַרְתָּ', 'אָמַרְתְּ'],
  ['רצית', 'רָצִיתָ', 'רָצִית'],
  ['ביקשת', 'בִּיקַּשְׁתָּ', 'בִּיקַּשְׁתְּ'],
  ['קיבלת', 'קִיבַּלְתָּ', 'קִיבַּלְתְּ'],
  ['שלחת', 'שָׁלַחְתָּ', 'שָׁלַחַתְּ'],
  ['התקשרת', 'הִתְקַשַּׁרְתָּ', 'הִתְקַשַּׁרְתְּ'],
  ['ציינת', 'צִיַּנְתָּ', 'צִיַּנְתְּ'],
  ['שילמת', 'שִׁילַּמְתָּ', 'שִׁילַּמְתְּ'],
  ['עשית', 'עָשִׂיתָ', 'עָשִׂית'],
  ['בחרת', 'בָּחַרְתָּ', 'בָּחַרְתְּ'],
  ['הזכרת', 'הִזְכַּרְתָּ', 'הִזְכַּרְתְּ'],
  ['קנית', 'קָנִיתָ', 'קָנִית'],
  ['היית', 'הָיִיתָ', 'הָיִית'],
  ['ידעת', 'יָדַעְתָּ', 'יָדַעַתְּ'],
  ['שמעת', 'שָׁמַעְתָּ', 'שָׁמַעַתְּ'],
].map(([word, male, female, prefixes = true]) => ({ word, male, female, prefixes }));

/** A gender list as kept: a word with a way to say it to a man, a woman or both; each word once. */
export function cleanGenderWords(list) {
  const out = [];
  const seen = new Set();
  for (const x of Array.isArray(list) ? list : []) {
    if (out.length >= PRONUNCIATION_MAX) break;
    if (!x || typeof x !== 'object') continue;
    const word = String(x.word || '').replace(/\s+/g, ' ').trim().slice(0, PRON_WORD_MAX);
    const male = String(x.male || '').replace(/\s+/g, ' ').trim().slice(0, PRON_SAY_MAX);
    const female = String(x.female || '').replace(/\s+/g, ' ').trim().slice(0, PRON_SAY_MAX);
    const key = pronKey(word);
    if (!key || (!male && !female) || seen.has(key)) continue;
    seen.add(key);
    out.push({ word, male, female, prefixes: x.prefixes !== false });
  }
  return out;
}

/** The agent's gender list: its own once the tab changed it, the fixed set until then. */
export function genderWordsOf(voice) {
  const v = voice && typeof voice === 'object' ? voice : {};
  return Array.isArray(v.genderWords) ? cleanGenderWords(v.genderWords) : GENDER_WORDS;
}

/**
 * What the voice reads a call's words with, talking to a man ('male'), a
 * woman ('female') or someone not known yet (''): the agent's own list, then
 * the gender list for that person. A word on the agent's own list wins.
 */
export function wordsFor(settings, gender) {
  const s = settings && typeof settings === 'object' ? settings : {};
  const own = Array.isArray(s.pronunciation) ? s.pronunciation : [];
  if (gender !== 'male' && gender !== 'female') return own;
  const by = (Array.isArray(s.genderWords) ? s.genderWords : [])
    .filter((w) => w && w[gender])
    .map((w) => ({ word: w.word, say: w[gender], prefixes: w.prefixes !== false }));
  return by.length ? [...own, ...by] : own;
}

/**
 * Speaks `text` with a model and voice. The audio (16-bit little-endian mono
 * PCM) is handed to `onAudio(buffer, rate)` as it arrives, each piece a whole
 * number of samples. Held and settled on the platform's tokens: a model priced
 * by the character is settled at once; any other is asked of OpenRouter in the
 * background. Aborting `signal` stops it (the text is paid for all the same).
 * `words` is the agent's pronunciation list (pronounce): the voice reads the
 * text with them. Returns `{ seconds, rate, cost }`.
 */
export async function speak({ cfg, meta = {}, model, voice, text, words, speed, instructions, language, signal, tab = null, onAudio = () => {}, fetchImpl = fetch }) {
  const input = pronounce(String(text || ''), words).trim();
  if (!input) return { seconds: 0, rate: 24000, cost: 0 };
  if (isCartesia(model)) return speakCartesia({ cfg, meta, model, voice, text: input, speed, language, signal, tab, onAudio, fetchImpl });
  const info = (await openRouterSpeechModels({ fetchImpl }).catch(() => [])).find((m) => m.id === model) || null;
  const est = speechEstimate(info, input.length, input.length / 12) * 1.5;
  /* On a turn's tab (audioTab), the clause draws on the turn's hold, and its cost is settled with the turn's. */
  const { key, hold, orgId } = tab ? { key: await tab.reserve(est), hold: null, orgId: null } : await holdAudio({ cfg, meta, est });
  const giveBack = () => (tab ? tab.refund(est) : releaseAudio(hold));
  const settle = (cost) => (tab ? tab.charge(model, cost) : settleAudio({ orgId, meta, model, cost, hold, fetchImpl }));

  const body = { model, input, response_format: 'pcm' };
  if (voice) body.voice = String(voice);
  const sp = Number(speed);
  if (info && info.speed && Number.isFinite(sp) && sp !== 1) body.speed = Math.min(Math.max(sp, info.speed.min), info.speed.max);
  if (instructions && info && info.instructions) body.instructions = String(instructions).slice(0, 500);

  let r;
  try {
    r = await fetchImpl(`${OPENROUTER_BASE}/audio/speech`, { method: 'POST', headers: orHeaders(key), body: JSON.stringify(body), signal });
  } catch (err) {
    await giveBack();
    throw err;
  }
  if (!r.ok || !r.body) {
    const t = await r.text().catch(() => '');
    let said = `HTTP ${r.status}`;
    try { const j = JSON.parse(t); said = (j.error && j.error.message) || said; } catch { if (t) said = t.slice(0, 300); }
    await giveBack();
    await logError({ agentId: agentOf(meta), source: 'openrouter', message: `Speech failed (${model}): ${String(said).slice(0, 400)}`, context: { model, voice: voice || null, from: meta.source || null, org: orgId } });
    throw fail(`The answer could not be spoken: ${said}`, 'TTS', r.status || 502);
  }
  const rate = Number(((r.headers.get('content-type') || '').match(/rate=(\d+)/) || [])[1]) || 24000;
  const genId = r.headers.get('x-generation-id');

  let bytes = 0;
  try {
    bytes = await pipePcm(r.body, rate, onAudio);
  } catch (err) {
    if (!(signal && signal.aborted)) {
      await settle(speechEstimate(info, input.length, (err.bytes || 0) / (rate * 2)));
      throw err;
    }
    bytes = err.bytes || 0;
  }
  const seconds = bytes / (rate * 2);
  const estimate = speechEstimate(info, input.length, seconds);
  if (info && info.perChar) {
    await settle(estimate);
    return { seconds, rate, cost: estimate };
  }
  const real = genId ? generationCost(genId, key, fetchImpl).then((c) => (c === null ? estimate : c)) : Promise.resolve(estimate);
  /* A tab waits for the real figure as it closes, in the background; alone, it is settled in the background. */
  if (tab) tab.charge(model, real);
  else await later(real.then((cost) => settleAudio({ orgId, meta, model, cost, hold, fetchImpl })));
  return { seconds, rate, cost: estimate };
}

/* The chatbot a speech failure is recorded under, so its owner sees it (api/_errorLog.js recentErrors). */
const agentOf = (meta) => (meta && meta.itemType === 'agent' && meta.itemId ? meta.itemId : null);

/* A wait that ends early, with an AbortError, when `signal` fires. */
const waitFor = (ms, signal) => new Promise((resolve, reject) => {
  const stop = () => { clearTimeout(t); reject(Object.assign(new Error('Aborted'), { name: 'AbortError' })); };
  const t = setTimeout(() => { if (signal) signal.removeEventListener('abort', stop); resolve(); }, ms);
  if (!signal) return;
  if (signal.aborted) stop(); else signal.addEventListener('abort', stop, { once: true });
});

/*
 * Hands streamed 16-bit PCM to `onAudio(buffer, rate)`, each piece a whole
 * number of samples. Returns the bytes handed on; an error thrown midway
 * carries them as `err.bytes`.
 */
async function pipePcm(body, rate, onAudio) {
  let bytes = 0;
  let carry = null;
  try {
    for await (const chunk of body) {
      let buf = Buffer.from(chunk);
      if (carry) { buf = Buffer.concat([carry, buf]); carry = null; }
      if (buf.length % 2) { carry = buf.subarray(buf.length - 1); buf = buf.subarray(0, buf.length - 1); }
      if (!buf.length) continue;
      bytes += buf.length;
      try { onAudio(buf, rate); } catch { /* the listener's trouble is its own */ }
    }
  } catch (err) {
    err.bytes = bytes;
    throw err;
  }
  return bytes;
}

/*
 * The Cartesia voice a call speaks with: its own when it is one of Cartesia's
 * (an id), else the first Hebrew voice of the gender its name suggests (a
 * call set up on another model, or none: 'sarah' → a woman's).
 */
export function cartesiaVoiceOf(voice) {
  if (isCartesiaVoice(voice)) return String(voice);
  return CARTESIA_DEFAULT_VOICE[voiceGender('', voice) === 'male' ? 'male' : 'female'];
}

/*
 * speak, on Cartesia (api/_cartesia.js): its key, its voices, its price by
 * the character. The text is paid for once it is sent, also when the call
 * cuts it off. When Cartesia is already speaking as many sentences as its plan
 * allows, it is asked again (CARTESIA_BUSY_WAITS_MS): a sentence dropped there
 * was written in the conversation and never heard (2026-12-22).
 */
async function speakCartesia({ cfg, meta, model, voice, text, speed, language, signal, tab = null, onAudio, fetchImpl }) {
  const key = await cartesiaKey();
  if (!key) throw fail('Cartesia voices are not set up on this platform: it has no Cartesia key.', 'TTS', 503);
  const cost = text.length * cartesiaPerChar();
  const est = cost * 1.2;
  /* On a turn's tab (audioTab), as in speak. */
  const { hold, orgId } = tab ? (await tab.reserve(est), { hold: null, orgId: null }) : await holdAudio({ cfg, meta, est });
  const giveBack = () => (tab ? tab.refund(est) : releaseAudio(hold));
  const settle = () => (tab ? tab.charge(model, cost) : settleAudio({ orgId, meta, model, cost, hold, fetchImpl }));
  const rate = 24000;
  const voiceId = cartesiaVoiceOf(voice);
  const { url, init } = cartesiaRequest({ key, model, voice: voiceId, text, speed, language, rate, signal });

  let r;
  let refusal = null;
  try {
    for (let tries = 0; ; tries++) {
      r = await fetchImpl(url, init);
      if (r.ok && r.body) { refusal = null; break; }
      refusal = await cartesiaRefusal(r);
      if (!cartesiaBusy(r.status, refusal.code) || tries >= CARTESIA_BUSY_WAITS_MS.length) break;
      await waitFor(CARTESIA_BUSY_WAITS_MS[tries], signal);
    }
  } catch (err) {
    await giveBack();
    throw err;
  }
  if (refusal) {
    const { said } = refusal;
    await giveBack();
    await logError({ agentId: agentOf(meta), source: 'cartesia', message: `Speech failed (${model}): ${said}`, context: { model, voice: voiceId, from: meta.source || null, org: orgId } });
    throw fail(`The answer could not be spoken: ${said}`, 'TTS', r.status && r.status >= 400 ? r.status : 502);
  }

  let bytes = 0;
  try {
    bytes = await pipePcm(r.body, rate, onAudio);
  } catch (err) {
    bytes = err.bytes || 0;
    if (!(signal && signal.aborted)) {
      await settle();
      throw err;
    }
  }
  await settle();
  return { seconds: bytes / (rate * 2), rate, cost };
}

/* ─────────────────── one turn's audio, held and settled together ─────────────────── */

/* What a turn's answer is held for ahead, before its length is known: about this many characters of speech. */
export const TAB_AHEAD_CHARS = 400;

/**
 * What `chars` characters of speech with `model` may cost, from the catalog
 * as it was last fetched (never waits for it): for holding ahead.
 */
export function speechAhead(model, chars = TAB_AHEAD_CHARS) {
  if (isCartesia(model)) return chars * cartesiaPerChar() * 1.2;
  const list = caches.tts ? caches.tts.list : [];
  const info = list.find((m) => m.id === model) || null;
  return speechEstimate(info, chars, chars / 12) * 1.5;
}

/**
 * A voice turn's tab: its transcription and every clause of its answer draw
 * on one hold, and are settled together when the turn is over, in the
 * background (close). Holding and settling each clause on its own took a
 * database write before every clause was spoken and one after; a busy line
 * of calls was mostly that. Money still fails closed: nothing is sent until
 * the tab holds at least what it may cost, and a turn that says more than was
 * held ahead holds more before it goes on.
 *
 *   reserve(est)    holds what one call may cost (USD) and returns the key to
 *                   send it with; the first one also holds `ahead()` more, for
 *                   what is still to come in the turn. Throws the refusal.
 *   refund(est)     a call that failed before it cost anything
 *   charge(model, cost)   what a call cost (a number, or a promise of one)
 *   close()         settles: one row per model, with what it cost in the turn,
 *                   and gives back the rest of what was held. Never throws.
 */
export function audioTab({ cfg, meta = {}, ahead = () => 0, fetchImpl = fetch } = {}) {
  let chain = Promise.resolve();
  let key = '';
  let orgId = null;
  let held = 0;
  let used = 0;
  let first = true;
  const holds = [];
  const costs = [];
  let closed = null;

  const reserve = (est) => {
    const amount = Math.max(Number(est) || 0, 0);
    const step = chain.then(async () => {
      if (closed) throw fail('The turn is over.', 'TAB_CLOSED', 409);
      used += amount;
      if (used <= held) return key;
      let want = used - held;
      if (first) want += Math.max(Number(ahead()) || 0, 0);
      try {
        const h = await holdAudio({ cfg, meta, est: want });
        key = h.key;
        orgId = h.orgId;
        holds.push(h.hold);
        held += want;
        first = false;
        return key;
      } catch (err) {
        used -= amount;
        throw err;
      }
    });
    chain = step.catch(() => {});
    return step;
  };

  const refund = (est) => {
    chain = chain.then(() => { used = Math.max(used - (Math.max(Number(est) || 0, 0)), 0); });
    return chain;
  };

  const charge = (model, cost) => { costs.push({ model: String(model || 'unknown'), cost: Promise.resolve(cost) }); };

  /* A hold that settles a call without giving anything back: the turn's hold is given back once, with its first row. */
  const nothingHeld = (h) => (!h || h.legacy ? h : { ...h, scopes: (h.scopes || []).map((x) => ({ ...x, amt: 0 })) });

  const close = () => {
    if (closed) return closed;
    closed = (async () => {
      await chain;
      const byModel = new Map();
      for (const c of costs) {
        const v = Number(await c.cost.catch(() => 0));
        byModel.set(c.model, (byModel.get(c.model) || 0) + (Number.isFinite(v) && v > 0 ? v : 0));
      }
      if (!holds.length) return;
      const [main, ...more] = holds;
      let i = 0;
      for (const [model, cost] of byModel) {
        try {
          await settleAudio({ orgId, meta, model, cost: Math.round(cost * 1e6) / 1e6, hold: i === 0 ? main : nothingHeld(main), fetchImpl });
        } catch (err) {
          console.warn('[voice] a turn\'s audio could not be settled:', err.message);
        }
        i++;
      }
      if (!byModel.size) await releaseAudio(main);
      for (const h of more) await releaseAudio(h);
    })().catch((err) => console.warn('[voice] a turn\'s tab could not close:', err.message));
    return closed;
  };

  return { reserve, refund, charge, close, get held() { return held; }, get used() { return used; } };
}

/* ─────────────────── answers, a clause at a time ─────────────────── */

/**
 * Text as it should be spoken: no Markdown, no links read out letter by
 * letter, no emoji.
 */
export function speakable(text) {
  return String(text || '')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`([^`]*)`/g, '$1')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/https?:\/\/\S+/g, '')
    .replace(/^\s{0,3}(#{1,6}|[-*•]|\d+[.)])\s+/gm, '')
    .replace(/[*_~#>|]+/g, '')
    .replace(/[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE0F}]/gu, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/*
 * Where an answer can be cut and spoken while the rest is still coming. The
 * first piece is cut early, at a comma, so the chatbot starts speaking as soon
 * as it can; later ones run to the end of a sentence, so the voice keeps its
 * intonation.
 */
const SENTENCE_END = /[.!?…]+["'”’)]*\s|[\n]/g;
const CLAUSE_END = /[,;:،—–]\s/g;

/**
 * The next piece of `buffer` ready to be spoken, or null to wait for more:
 * `{ clause, rest }`. `first` is whether nothing was spoken yet. With `final`,
 * whatever is left is the last piece.
 */
export function nextClause(buffer, { first = false, final = false, firstMin = 12 } = {}) {
  const text = String(buffer || '');
  if (!text.trim()) return null;
  const cut = (at) => {
    const clause = speakable(text.slice(0, at));
    return clause ? { clause, rest: text.slice(at) } : { clause: '', rest: text.slice(at) };
  };
  let m;
  SENTENCE_END.lastIndex = 0;
  while ((m = SENTENCE_END.exec(text))) {
    const at = m.index + m[0].length;
    if (speakable(text.slice(0, at)).length >= 2) return cut(at);
  }
  const minClause = first ? firstMin : 70;
  CLAUSE_END.lastIndex = 0;
  while ((m = CLAUSE_END.exec(text))) {
    const at = m.index + m[0].length;
    if (speakable(text.slice(0, at)).length >= minClause) return cut(at);
  }
  if (text.length > 240) {
    const space = text.lastIndexOf(' ', 220);
    return cut(space > 40 ? space + 1 : 220);
  }
  if (final) return cut(text.length);
  return null;
}

/* ─────────────────── what the chatbot is told on a call ─────────────────── */

/** Added to the chatbot's prompt for a voice call. */
export function callInstructions(language, { hangUp = false, transfer = false, keypad = '', handoff = false } = {}) {
  const he = language === 'he';
  /* Tools that run without a word: saving a detail is quiet, and hanging up or transferring says its own thing. */
  const silent = [hangUp ? 'end_call' : '', transfer ? 'transfer_call' : '', handoff ? 'transfer_to_agent' : '', 'save_conversation_detail'].filter(Boolean);
  const quiet = silent.length > 1 ? `${silent.slice(0, -1).join(', ')} and ${silent.at(-1)}` : silent[0];
  return [
    '## Voice call',
    'You are speaking with the person on a live voice call: everything you write is read out loud by a voice, the moment you write it.',
    '- Answer briefly: one to three short sentences. Say the most useful thing first.',
    '- Write only words to be spoken: no Markdown, lists, headings, emoji, links or code.',
    '- Write numbers, dates, times and amounts the way they are said out loud.',
    '- Ask one question at a time, then stop and let the person answer.',
    /* A Hebrew call gets a Hebrew example: given the English one, Claude Haiku said "One moment, let me save the details." on a Hebrew call (2026-12-21). */
    `- Before using a tool other than ${quiet}, say in a few words that you are checking (for example ${he ? '"רגע אחד"' : '"one moment, let me check"'}), in the person\'s language. The table tools (table_list, table_find and the rest) answer at once: use them without a word first, not even ${he ? '"רגע אחד"' : '"one moment"'}.`,
    '- After a tool has run, go on from where you stopped: never say again what you already said in this answer, and never mention the tool or its result (no "done", no "saved").',
    '- If a message of yours ends with "[the person interrupted here]", they cut in: do not repeat what was cut off unless they ask.',
    /* On a phone line short answers come back as words that sound alike: "בעיר" as "ביי יאללה", and the agent hung up (2026-12-21). */
    '- What the person says reaches you through speech recognition, often over a phone line, and short words are sometimes heard as other words that sound alike. When what you got makes no sense as an answer to what you just asked, it was probably misheard: do not act on it, ask again briefly in other words. Never hang up, transfer or save anything because of a reply that may have been misheard.',
    hangUp ? '- When the conversation is over, say a short goodbye and, in the same reply, call end_call to hang up. Do not hang up while the person still needs something. Never say that you are hanging up or ending the call: the goodbye is the last thing they hear.' : '',
    transfer ? '- When the person should speak with someone else, or asks for a person or a department, pick the destination by the descriptions on transfer_call, tell them in a few words that you are transferring them, and call transfer_call. Never say a phone number or an extension out loud.' : '',
    handoff ? '- When another AI agent should take this call over, by the descriptions on transfer_to_agent, tell the person in one short sentence who continues with them, and call transfer_to_agent. It answers them right after you, in its own voice.' : '',
    keypad ? keypadInstruction(keypad, he) : '',
    /* After the table tools, whose results are in English, Claude Haiku once answered a Hebrew caller in English (2026-12-21). */
    he ? '- Speak Hebrew unless the person speaks another language, also right after using a tool: its results may be in English, your words are not.' : '',
  ].filter(Boolean).join('\n');
}

/* ─────────────────── passing the call on ─────────────────── */

/* When the caller may cut the agent off (agent.voice.interrupt): any time, not while the opening is said, or never. */
export const INTERRUPT = ['always', 'not-opening', 'never'];

/* What is heard while the agent works on its answer (agent.voice.thinkingSound), and the office behind the
   whole call (agent.voice.background); '' for neither. api/_callSounds.js plays them on a phone call,
   mobile/call-sounds.js in a browser. */
export const THINKING_SOUNDS = ['typing', 'paper'];
export const BACKGROUND_LEVELS = ['low', 'medium', 'high'];

const TRANSFER_MAX = 20;
/* A number as dialled: an international one (+972…), or a local one in digits. */
const DIALLABLE = /^\+?[0-9]{3,16}$/;
/* Keys pressed once the other end answers: digits, * and #, and w for half a second's wait. */
const KEYS = /^[0-9*#w]{1,24}$/;

/**
 * Where a call can be passed on to, as set on the agent
 * (agent.voice.transfer): `{ on, targets: [{ id, name, number, ext, description }] }`.
 * `number` is what is dialled, `ext` the keys pressed once it answers (an
 * extension behind a switchboard), `description` when to send a caller there
 * (the model chooses by it). Anything that cannot be dialled is left out.
 */
export function cleanTransfer(t) {
  const src = t && typeof t === 'object' ? t : {};
  const seen = new Set();
  const targets = [];
  for (const x of Array.isArray(src.targets) ? src.targets : []) {
    if (!x || typeof x !== 'object' || targets.length >= TRANSFER_MAX) continue;
    const name = String(x.name || '').replace(/\s+/g, ' ').trim().slice(0, 60);
    const number = String(x.number || '').replace(/[\s().-]+/g, '');
    const ext = String(x.ext || '').replace(/\s+/g, '').toLowerCase();
    if (!name || seen.has(name.toLowerCase()) || !DIALLABLE.test(number) || (ext && !KEYS.test(ext))) continue;
    seen.add(name.toLowerCase());
    targets.push({
      id: typeof x.id === 'string' && /^[\w-]{1,40}$/.test(x.id) ? x.id : `t${targets.length + 1}`,
      name, number, ext,
      description: String(x.description || '').replace(/\s+/g, ' ').trim().slice(0, 400),
    });
  }
  return { on: src.on === true, targets };
}

/** The transfer_call tool for a call, or null when the agent cannot pass calls on. */
export function transferTool(transfer) {
  const t = cleanTransfer(transfer);
  if (!t.on || !t.targets.length) return null;
  const list = t.targets.map((x) => `- "${x.name}"${x.description ? `: ${x.description}` : ''}`).join('\n');
  return {
    name: 'transfer_call',
    description: [
      'Transfer this phone call to a person or a department. In the same reply, first tell the caller in a few words that you are transferring them, then call this; the line is passed on once they have heard you.',
      'Choose the destination by these descriptions:',
      list,
    ].join('\n'),
    parameters: {
      type: 'object',
      properties: { to: { type: 'string', enum: t.targets.map((x) => x.name), description: 'The destination\'s name, exactly as listed.' } },
      required: ['to'],
    },
  };
}

/** The destination a transfer_call asked for, by its name (or id), or null. */
export function transferTarget(transfer, to) {
  const t = cleanTransfer(transfer);
  const want = String(to || '').trim().toLowerCase();
  return t.targets.find((x) => x.name.toLowerCase() === want || x.id === to) || null;
}

/**
 * What is said when a transfer did not go through and the call is back with
 * the agent: in the call's language, or (when either will do) the one the
 * caller last spoke, `sample`.
 */
export function transferFailedLine({ language, gender, why = '', sample = '' }) {
  const he = language === 'he' || (language !== 'en' && (isHebrew(sample) || !String(sample || '').trim()));
  const busy = why === 'busy';
  if (!he) {
    return busy ? 'Sorry, the line is busy right now. Is there anything else I can help with?' : 'Sorry, I could not get through just now. Is there anything else I can help with?';
  }
  const f = gender !== 'male';
  if (busy) return f ? 'מצטערת, הקו תפוס כרגע. אפשר לעזור במשהו אחר?' : 'מצטער, הקו תפוס כרגע. אפשר לעזור במשהו אחר?';
  return f ? 'מצטערת, לא הצלחתי להעביר את השיחה כרגע. אפשר לעזור במשהו אחר?' : 'מצטער, לא הצלחתי להעביר את השיחה כרגע. אפשר לעזור במשהו אחר?';
}
/** The end key's name as the chatbot should say it. */
const KEY_NAMES = { '*': ['star (*)', 'כוכבית'], '#': ['the pound key (#)', 'סולמית'] };

/* A phone call where the caller can type on the keypad (agent.voice.keypad): what they type, and how to ask for it. */
function keypadInstruction(end, he) {
  const [en, heName] = KEY_NAMES[end] || KEY_NAMES['*'];
  return [
    `- The person can also type on their phone's keypad. What they type reaches you as "${KEYPAD_MARK}…]", exactly as they typed it (they press ${end} at the end, which is not included).`,
    `- When you need a number, such as an ID number, a phone number or an order number, ask them to type it on the keypad and press ${en} at the end${he ? ` (in Hebrew: "${heName}")` : ''}. A number typed on the keypad is exact: prefer it to one you heard.`,
  ].join('\n');
}

/** How keys the caller typed on a phone call reach the chatbot, as their turn. */
export const KEYPAD_MARK = '[typed on the keypad: ';
export const keypadText = (keys) => `${KEYPAD_MARK}${keys}]`;

/* ─────────────────── while a tool runs ─────────────────── */

/**
 * What a tool says on a call when it runs long, as set on the tool
 * (tool.announce): `{ after: seconds, mode: 'fixed' | 'ai', text }`, or null
 * when it says nothing. With 'ai', `text` is an optional hint at what to say.
 */
export function announceOf(tool) {
  const a = tool && tool.announce;
  if (!a || typeof a !== 'object' || (a.mode !== 'fixed' && a.mode !== 'ai')) return null;
  const text = typeof a.text === 'string' ? a.text.trim().slice(0, 300) : '';
  if (a.mode === 'fixed' && !text) return null;
  const after = a.after === '' || a.after === null ? NaN : Number(a.after);   // left empty: the default
  return { mode: a.mode, text, after: Number.isFinite(after) ? Math.min(Math.max(after, 0), 120) : 3 };
}

const isHebrew = (s) => /[\u0590-\u05FF]/.test(String(s || ''));

/** The line said when nothing better is to hand: still working, in their language and the chatbot's gender. */
export function stillWorkingLine({ language, gender, heard }) {
  const he = language === 'he' || (!language && isHebrew(heard));
  if (he) return gender === 'male' ? 'רק עוד רגע, אני עדיין בודק.' : 'רק עוד רגע, אני עדיין בודקת.';
  return 'Just a moment, I\'m still on it.';
}

/**
 * A line the model writes to fill the wait while a tool runs: one short
 * sentence, in the person's language, on the call's model, counted like any
 * other call. '' when it cannot be had.
 */
export async function announcementLine({ cfg, meta, tool, hint = '', heard = '', said = '', language = '', gender = '', signal }) {
  const he = language === 'he' || (!language && isHebrew(heard));
  const form = gender === 'female' ? ' You are a woman: in Hebrew, use the feminine forms.' : gender === 'male' ? ' You are a man: in Hebrew, use the masculine forms.' : '';
  const body = {
    messages: [
      { role: 'system', content: [
        'You are on a live voice call. You started a task a moment ago and it is taking a while.',
        `The task: ${String(tool.name || '')}${tool.description ? ` (${String(tool.description).slice(0, 300)})` : ''}.`,
        'Write one short sentence (at most 12 words) to say out loud now, so the person knows you are still on it. Do not invent results.',
        said.trim() ? 'They already heard what you said before the task, so do not say it again: say, in other words, that it is taking a moment longer.' : '',
        hint ? `What to say, roughly: ${hint}` : '',
        he ? 'Write it in Hebrew.' : 'Write it in the language the person speaks.',
        form.trim(),
        'Write only the sentence: no quotes, no Markdown.',
      ].filter(Boolean).join('\n') },
      { role: 'user', content: `The person said: ${String(heard || '').slice(0, 500)}${said.trim() ? `\nYou said: ${said.trim().slice(-300)}` : ''}` },
    ],
    max_tokens: 60,
    reasoning: { effort: 'none' },
  };
  const out = await llmStream({ cfg, body, meta, signal });
  if (!out.ok) return '';
  return speakable(replyText(out.data)).split('\n')[0].replace(/^["'“”״]+|["'“”״]+$/g, '').trim().slice(0, 200);
}

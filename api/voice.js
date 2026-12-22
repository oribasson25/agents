import { sql } from './_db.js';
import { requireSession } from './_auth.js';
import { member, accessTo, allows } from './_access.js';
import { getUserSettings, resolveApiConfig } from './_settings.js';
import { loadAgent } from './_branches.js';
import { appBaseUrl } from './_agentRunner.js';
import { voiceReady } from './_llm.js';
import { rateLimit } from './_throttle.js';
import { speechModels, transcriptionModels, speak, cleanTransfer, cleanPronunciation, genderWordsOf, GENDER_WORDS, INTERRUPT, THINKING_SOUNDS, BACKGROUND_LEVELS, VOICE_DEFAULTS, MAX_SEGMENT_SECONDS } from './_voice.js';
import { voiceTurn } from './_voiceCall.js';
import { cleanDetails } from './_sessionMeta.js';
import { cleanStart } from './_startTools.js';
import { cleanRecords } from './_handoff.js';
import { callLinks } from './_handoffTurn.js';

/**
 * Voice calls with an AI Chatbot, from the editor's Voice call tab.
 *
 *   GET  ?op=models → { ready, why, code, defaults, tts: [...], stt: [...] }
 *        the speech and transcription models, their voices, and what they cost
 *   POST { op: 'speak', model, voice, text?, words?, speed?, gender?, language?, agentId? }
 *        → the voice saying a sample (or `text`), as audio/pcm (16-bit mono; rate in Content-Type);
 *        `words`: a pronunciation list (agent.voice.pronunciation) it reads `text` with
 *   POST { op: 'turn', agentId, branch?, history, prior?, audio?, settings, start?, caller?, details? }   (caller: the last turn's 'caller' event, given back;
 *                                   details: the test conversation's details so far, which the page keeps and writes)
 *        → text/event-stream, one JSON event per `data:` line:
 *          heard {text}            what the person said this turn (prior + the audio, transcribed)
 *          empty                   the audio had no words; nothing more follows
 *          text  {d}               the answer, as it is written
 *          tool  {name}            a tool started
 *          say   {seq, text}       a clause that will be spoken
 *          audio {seq, rate, data} its audio, base64 16-bit mono PCM, in order
 *          said  {seq}             its audio is complete
 *          done  {text, tools}     the turn is over
 *          error {message, code}
 *
 * `start` is what the chatbot's start tools returned (api/_startTools.js):
 * the tab runs them itself as the call opens, as the test chat does, and
 * sends them with every turn.
 *
 * Passed to another chatbot (transfer_to_agent, api/_handoff.js): `done`
 * carries `handoff`, and the tab goes on with that one in its voice, sending
 * `agentId` (whoever answers now, on its draft), `entryId` (the chatbot the
 * call began with), `handoffs` (the call's log) and, for its first words,
 * `takeover`. Each one is run only if this member may see it.
 *
 * A turn runs the chatbot as saved on the branch on screen (the editor saves
 * as you type), with the call's own settings from the request. The browser
 * starts a turn as soon as the person pauses and cancels it if they carry on
 * talking (vercel.json: supportsCancellation); cancelling stops the model and
 * the speech, and what they used so far is counted.
 *
 * Every model, transcription and speech call is held and settled on the
 * organization's 8Legs tokens like any other (api/_llm.js), counted to the
 * member and, when they may see it, to the chatbot. Voice runs only on the
 * platform's tokens: an organization on its own key is told so.
 */

const MODEL_ID = /^[\w.-]+\/[\w.:-]+$/;
const VOICE_ID = /^[\w.:\- ]{1,80}$/;
const MAX_AUDIO_BYTES = 3_500_000;   // ~55 s of 16 kHz speech, under Vercel's 4.5 MB request limit
const MAX_HISTORY = 40;
const MAX_MESSAGE_CHARS = 4000;

/* The call's settings as sent, checked; anything missing or malformed falls back. */
export function cleanSettings(s, saved = {}) {
  const v = { ...(saved && typeof saved === 'object' ? saved : {}), ...(s && typeof s === 'object' ? s : {}) };
  const model = (x, fallback) => (typeof x === 'string' && MODEL_ID.test(x) ? x : fallback);
  const gender = v.gender === 'female' || v.gender === 'male' ? v.gender : '';
  const speed = Number(v.speed);
  return {
    stt: model(v.stt, VOICE_DEFAULTS.stt),
    /* A short turn is also heard by a model that knows the conversation, and the answer waits for it (api/_hearing.js). */
    checkHearing: v.checkHearing !== false,
    tts: model(v.tts, VOICE_DEFAULTS.tts),
    voice: typeof v.voice === 'string' && VOICE_ID.test(v.voice) ? v.voice : '',
    gender,
    language: v.language === 'he' || v.language === 'en' ? v.language : '',
    speed: Number.isFinite(speed) && speed >= 0.5 && speed <= 2 ? speed : 1,
    model: model(v.model, ''),
    /* The chatbot may hang up (end_call) unless the tab says not. */
    hangUp: v.hangUp !== false,
    /* The caller speaks first: the opening message is not said on calls. */
    skipOpening: v.skipOpening === true,
    /* When the caller may cut the agent off: any time, not while the opening is said, or never. */
    interrupt: INTERRUPT.includes(v.interrupt) ? v.interrupt : 'always',
    /* What is heard while it thinks, and the office behind the whole call; '' for nothing (whatever carries the call plays them). */
    thinkingSound: THINKING_SOUNDS.includes(v.thinkingSound) ? v.thinkingSound : '',
    background: BACKGROUND_LEVELS.includes(v.background) ? v.background : '',
    /* Where it may pass the call on to (transfer_call). */
    transfer: cleanTransfer(v.transfer),
    /* On phone calls, what the caller types on the keypad reaches the chatbot, sent when they press this key. */
    keypad: v.keypad === true,
    keypadEnd: v.keypadEnd === '#' ? '#' : '*',
    /* How it says words it would otherwise get wrong (api/_voice.js pronounce): the voice only, on every call. */
    pronunciation: cleanPronunciation(v.pronunciation),
    /* Words said one way to a man and another to a woman: the fixed set until the tab changes them (api/_voice.js wordsFor). */
    genderWords: genderWordsOf(v),
  };
}

export { INTERRUPT };

/* The conversation so far, as the browser holds it: the person's and the chatbot's words only. */
export function cleanHistory(history) {
  return (Array.isArray(history) ? history : [])
    .filter((m) => m && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string' && m.content.trim())
    .map((m) => ({ role: m.role, content: m.content.slice(0, MAX_MESSAGE_CHARS) }))
    .slice(-MAX_HISTORY);
}

const SAMPLE = {
  he: { female: 'שלום, אני העוזרת הקולית שלך. במה אפשר לעזור?', male: 'שלום, אני העוזר הקולי שלך. במה אפשר לעזור?' },
  en: { female: 'Hi, I\'m your voice assistant. How can I help?', male: 'Hi, I\'m your voice assistant. How can I help?' },
};

async function priceFactor(orgId) {
  if (!orgId) return 1;
  try {
    const [b] = await sql`select markup_pct from org_billing where org_id = ${orgId}`;
    return 1 + Number((b && b.markup_pct) || 0) / 100;
  } catch { return 1; }
}

async function models(req, res, user, me) {
  const cfg = resolveApiConfig(await getUserSettings(user.userId), {});
  const [ready, tts, stt, factor] = await Promise.all([
    voiceReady(cfg, { orgId: me.orgId, userId: user.userId }),
    speechModels().catch(() => []),
    transcriptionModels().catch(() => []),
    priceFactor(me.orgId),
  ]);
  const round = (v) => (v === null || v === undefined ? null : Math.round(v * factor * 1e5) / 1e5);
  return res.json({
    ready: !!ready.ok, why: ready.why || '', code: ready.code || '',
    defaults: VOICE_DEFAULTS,
    /* The words every agent says by whom it talks to, until its tab changes them. */
    genderWords: GENDER_WORDS,
    tts: tts.map((m) => ({
      id: m.id, name: m.name, provider: m.provider, about: m.about, voices: m.voices, speed: m.speed, he: m.he, ms: m.ms,
      /* USD per 1,000 characters spoken, what the organization is charged; null when priced otherwise. */
      per1k: m.perChar ? round(m.price.prompt * 1000) : null,
    })),
    stt: stt.map((m) => ({ id: m.id, name: m.name, about: m.about, he: m.he, ms: m.ms, perMin: round(m.perMin) })),
  });
}

/** The chatbot a call is counted to: only one this member may see. */
async function itemFor(user, me, agentId) {
  if (typeof agentId !== 'string' || !agentId) return null;
  const { level } = await accessTo(user, 'agent', agentId.slice(0, 80), me).catch(() => ({ level: 'none' }));
  return allows(level, 'view') ? agentId.slice(0, 80) : null;
}

/* Abort when the browser goes away: it cancels a turn by dropping the request. */
function onGone(req, res, controller) {
  const stop = () => { if (!res.writableEnded) controller.abort(); };
  req.on('error', stop);
  req.on('aborted', stop);
  res.on('close', stop);
}

async function preview(req, res, user, me) {
  const b = req.body || {};
  const s = cleanSettings({ tts: b.model, voice: b.voice, speed: b.speed, gender: b.gender, language: b.language, pronunciation: b.words });
  const lang = s.language === 'en' ? 'en' : 'he';
  const text = typeof b.text === 'string' && b.text.trim() ? b.text.trim().slice(0, 300) : SAMPLE[lang][s.gender || 'female'];
  const cfg = resolveApiConfig(await getUserSettings(user.userId), {});
  const itemId = await itemFor(user, me, b.agentId);
  const meta = { orgId: me.orgId, userId: user.userId, source: 'voice', itemType: itemId ? 'agent' : null, itemId };
  const controller = new AbortController();
  onGone(req, res, controller);
  let started = false;
  try {
    await speak({
      cfg, meta, model: s.tts, voice: s.voice, text, words: s.pronunciation, speed: s.speed, language: s.language, signal: controller.signal,
      onAudio: (buf, rate) => {
        if (!started) {
          started = true;
          res.writeHead(200, { 'Content-Type': `audio/pcm;rate=${rate};channels=1`, 'Cache-Control': 'no-store' });
        }
        res.write(buf);
      },
    });
    if (!started) return res.status(502).json({ error: { message: 'The voice sent no audio.' } });
    return res.end();
  } catch (err) {
    if (started) return res.end();
    if (controller.signal.aborted) return res.end();
    return res.status(err.status && err.status >= 400 && err.status < 600 ? err.status : 502).json({ error: { message: err.message, code: err.code || '' } });
  }
}

async function turn(req, res, user, me) {
  const b = req.body || {};
  const agentId = typeof b.agentId === 'string' ? b.agentId.slice(0, 80) : '';
  if (!agentId) return res.status(400).json({ error: { message: 'agentId is required' } });
  const branch = typeof b.branch === 'string' && b.branch ? b.branch.slice(0, 80) : 'main';
  const prior = typeof b.prior === 'string' ? b.prior.slice(0, MAX_MESSAGE_CHARS) : '';
  /* Another chatbot took the call over: it answers, from its draft, told what it was handed. */
  const entryId = typeof b.entryId === 'string' && b.entryId ? b.entryId.slice(0, 80) : agentId;
  const passed = entryId !== agentId;
  const records = passed ? cleanRecords(b.handoffs) : [];
  const takeover = b.takeover === true && passed && records.length > 0;
  let wav = null;
  if (b.audio !== undefined && b.audio !== null && b.audio !== '') {
    if (typeof b.audio !== 'string') return res.status(400).json({ error: { message: 'audio must be base64 WAV' } });
    wav = Buffer.from(b.audio, 'base64');
    if (wav.length > MAX_AUDIO_BYTES) return res.status(413).json({ error: { message: `A stretch of speech may be up to ${MAX_SEGMENT_SECONDS} seconds.` } });
  }
  if (!wav && !prior.trim() && !takeover) return res.status(400).json({ error: { message: 'audio or prior is required' } });

  let loaded;
  try {
    loaded = passed
      ? await loadAgent({ agentId, user, branch: 'draft' }).catch((err) => (err.code === 'NO_BRANCH' ? loadAgent({ agentId, user }) : Promise.reject(err)))
      : await loadAgent({ agentId, user, branch });
  } catch (err) {
    if (err.code === 'NO_BRANCH') return res.status(404).json({ error: { message: err.message } });
    throw err;
  }
  if (!loaded) return res.status(404).json({ error: { message: 'Agent not found' } });

  const settings = cleanSettings(b.settings, loaded.agent.voice);
  /* A call runs on the model chosen for calls, not the chatbot's own: by default
     the one measured fastest to its first word in Hebrew. */
  const cfg = resolveApiConfig(await getUserSettings(user.userId), { model: settings.model || VOICE_DEFAULTS.model });
  const agent = { ...loaded.agent, voice: { ...(loaded.agent.voice || {}), ...settings }, apiConfig: cfg };
  const meta = { orgId: me.orgId, userId: user.userId, source: 'voice', itemType: 'agent', itemId: agentId };

  /* Whom it may pass the call to and ask, as on a phone call, the others on their drafts. */
  const links = await callLinks({ entryId, baseUrl: appBaseUrl(req), audience: 'internal', version: 'draft' })({ agent, agentId, records, takeover })
    .catch(() => ({}));

  const controller = new AbortController();
  onGone(req, res, controller);
  res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-store, no-transform', 'X-Accel-Buffering': 'no' });
  await voiceTurn({
    ...links, takeover,
    agent, agentId, settings, history: cleanHistory(b.history), prior, wav, cfg, meta,
    baseUrl: appBaseUrl(req), signal: controller.signal, start: cleanStart(b.start), caller: b.caller, details: cleanDetails(b.details),
    emit: (ev) => {
      if (res.writableEnded || res.destroyed) return;
      const out = ev.t === 'audio' ? { ...ev, data: ev.data.toString('base64') } : ev;
      res.write(`data: ${JSON.stringify(out)}\n\n`);
    },
  });
  return res.end();
}

export default async function handler(req, res) {
  const user = await requireSession(req, res);
  if (!user) return;
  const me = await member(user);
  if (!me || !me.orgId) return res.status(401).json({ error: { message: 'unauthorized' } });

  if (req.method === 'GET') {
    if (req.query.op === 'models') return models(req, res, user, me);
    return res.status(400).json({ error: { message: 'op must be models' } });
  }
  if (req.method !== 'POST') return res.status(405).end();

  const op = (req.body || {}).op;
  if (op !== 'speak' && op !== 'turn') return res.status(400).json({ error: { message: 'op must be speak or turn' } });
  /* A person talks far slower than this; a script does not, and every turn is paid for. */
  const ok = await rateLimit(`voice-${op}:${user.userId}`, op === 'turn' ? 60 : 30, 60);
  if (!ok) {
    res.setHeader('Retry-After', '60');
    return res.status(429).json({ error: { message: 'Too many requests. Wait a minute and try again.' } });
  }
  try {
    return op === 'speak' ? await preview(req, res, user, me) : await turn(req, res, user, me);
  } catch (err) {
    console.error('[voice] error:', err.message);
    if (res.headersSent) return res.end();
    return res.status(500).json({ error: { message: 'Something went wrong. Please try again.' } });
  }
}

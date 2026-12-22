import crypto from 'crypto';
import { sql } from '../_db.js';
import { jwtSecret } from '../_auth.js';
import { getUserSettings, resolveApiConfig } from '../_settings.js';
import { branchForSession, loadForConversation } from '../_branches.js';
import { waitUntil } from '@vercel/functions';
import { appBaseUrl, saveSession } from '../_agentRunner.js';
import { keptTools } from '../_toolOutcome.js';
import { rateLimit, clientIp } from '../_throttle.js';
import { speak, VOICE_DEFAULTS } from '../_voice.js';
import { voiceTurn } from '../_voiceCall.js';
import { cleanSettings, cleanHistory } from '../voice.js';
import { callerDetails } from '../_callerGender.js';
import { applyDetails, getMeta, mergeChanges } from '../_sessionMeta.js';
import { ensureStart, startTools } from '../_startTools.js';
import { callLinks } from '../_handoffTurn.js';
import { openingFor } from '../_convVars.js';
import { logError } from '../_errorLog.js';
import { cleanVideo, cleanFrames, frameAncestors } from '../_video.js';
import { videoPage, offPage } from '../_videoPage.js';
import { isAnalyzer } from '../_analyzer.js';

/**
 * A chatbot's video call: a page any website may frame (its Video call tab
 * gives the code), where a visitor talks with the chatbot out loud and can
 * show it things with their camera or by sharing their screen
 * (api/_video.js says how it sees). Nobody signs in.
 *
 *   GET                                  → the page (api/_videoPage.js; its script is mobile/video-call.js)
 *   POST { op: 'start' }                 → { token, seconds, opening }
 *   POST { op: 'greet', token }          → the opening message, spoken (audio/pcm), once per call
 *   POST { op: 'turn', token, history, prior?, audio?, frames?, caller? }
 *        → text/event-stream, the same events as api/voice.js 'turn', and 'seen'
 *
 * The chatbot answers as its public conversations get it: main, or the branch
 * the traffic split draws for the call (kept in the call's token), with the
 * settings of its Voice call tab and its own tools, knowledge and tables, as a
 * phone call does. It may ask another chatbot (ask_agent); passing the call to
 * another chatbot (transfer_to_agent) is not offered on video calls yet.
 *
 * What a visitor cannot change: which chatbot answers, and on which version;
 * how long the call lasts (agent.video.minutes, in a signed token) and how many
 * turns it has; the models and the voice. Every call is counted to the
 * chatbot's organization as a public conversation (the org's public cap and
 * the chatbot's monthly limit hold), and kept as a conversation of the chatbot
 * (source 'video'). The pictures are never stored: the conversation keeps the
 * line about them.
 *
 * Only the page itself may call the ops (its Origin is this host), and only
 * the sites set in agent.video.sites may frame the page (frame-ancestors).
 */

const GRACE_SECONDS = 20;                 // the last answer may finish after the clock runs out
const STARTS_PER_IP_MINUTE = 6;
const STARTS_PER_AGENT_MINUTE = 60;
const TURNS_PER_IP_MINUTE = 60;
const TURNS_PER_MINUTE_OF_CALL = 40;     // a pause sends a turn, and talking on resends it
const MAX_AUDIO_BYTES = 1_600_000;        // ~50 s of 16 kHz speech; with the pictures, under Vercel's 4.5 MB
const MAX_HISTORY = 40;
const MAX_MESSAGE_CHARS = 2000;

/* ─────────────────── the call's token ─────────────────── */

const tokenKey = () => crypto.createHash('sha256').update(`${jwtSecret()}:video-call`).digest();
const b64u = (buf) => Buffer.from(buf).toString('base64url');

export function signVideoCall({ id, agentId, branchId, exp }) {
  const body = b64u(JSON.stringify({ i: id, a: agentId, b: branchId || '', e: exp }));
  const sig = b64u(crypto.createHmac('sha256', tokenKey()).update(body).digest());
  return `${body}.${sig}`;
}

/** The call a token stands for, `{ id, agentId, branchId, exp }`, or null when it is not one of ours. */
export function readVideoCall(token) {
  if (typeof token !== 'string' || token.length > 600) return null;
  const [body, sig] = token.split('.');
  if (!body || !sig) return null;
  const want = crypto.createHmac('sha256', tokenKey()).update(body).digest();
  let got;
  try { got = Buffer.from(sig, 'base64url'); } catch { return null; }
  if (got.length !== want.length || !crypto.timingSafeEqual(got, want)) return null;
  try {
    const d = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
    if (typeof d.i !== 'string' || typeof d.a !== 'string' || typeof d.b !== 'string' || !Number.isFinite(d.e)) return null;
    return { id: d.i, agentId: d.a, branchId: d.b || null, exp: d.e };
  } catch { return null; }
}

const sessionOf = (call) => `video_${call.id}`;

/* ─────────────────── the chatbot ─────────────────── */

/**
 * The chatbot as a video call runs it: `branchId` undefined draws a version
 * for a new call (main or a branch of the traffic split), null is main. Null
 * when there is no such chatbot or its video calls are off.
 */
export async function videoSetup(agentId, branchId) {
  if (typeof agentId !== 'string' || !agentId || agentId.length > 80) return null;
  const [a] = await sql`select data, user_id, org_id from agents where id = ${agentId}`;
  if (!a || !a.org_id) return null;
  const chosenBranch = branchId === undefined ? await branchForSession(agentId, null) : branchId;
  const chosen = (chosenBranch && await loadForConversation(agentId, chosenBranch)) || { agent: a.data, branchId: null };
  const base = chosen.agent || a.data || {};
  const video = cleanVideo(base.video);
  /* A recording analyzer does not talk, on any channel. */
  if (!video.enabled || isAnalyzer(a.data) || isAnalyzer(base)) return null;
  const settings = cleanSettings(null, base.voice);
  /* A voice that needs one named (ElevenLabs) says nothing without it: the default for the chatbot's gender. */
  if (!settings.voice) settings.voice = VOICE_DEFAULTS.voice[settings.gender || 'female'];
  /* No keypad in a browser, and no line to transfer: a transfer_call needs a phone call. */
  settings.keypad = false;
  settings.transfer = cleanSettings(null, {}).transfer;
  const cfg = resolveApiConfig(a.user_id ? await getUserSettings(a.user_id) : null, { model: settings.model || VOICE_DEFAULTS.model });
  return {
    agentId,
    branchId: chosen.branchId || null,
    base,
    video,
    settings,
    cfg,
    agent: { ...base, voice: { ...(base.voice || {}), ...settings }, apiConfig: cfg },
    meta: { orgId: a.org_id, ownerId: a.user_id || null, source: 'video', itemType: 'agent', itemId: agentId, public: true },
    opening: !settings.skipOpening ? openingFor(base) : '',
  };
}

/* ─────────────────── checks every request passes ─────────────────── */

/* The ops are the page's own: a browser on another site is turned away. */
export function sameSite(req) {
  const origin = String((req.headers && req.headers.origin) || '');
  const host = String((req.headers && (req.headers['x-forwarded-host'] || req.headers.host)) || '');
  if (!origin || !host) return false;
  try { return new URL(origin).host === host; } catch { return false; }
}

const refuse = (res, status, message, code) => res.status(status).json({ error: { message, code } });

function onGone(req, res, controller) {
  const stop = () => { if (!res.writableEnded) controller.abort(); };
  req.on('error', stop);
  req.on('aborted', stop);
  res.on('close', stop);
}

/* ─────────────────── ops ─────────────────── */

async function start(req, res, agentId) {
  const ip = clientIp(req);
  const ok = (await rateLimit(`video-start-ip:${ip}`, STARTS_PER_IP_MINUTE, 60))
    && (await rateLimit(`video-start-agent:${agentId}`, STARTS_PER_AGENT_MINUTE, 60));
  if (!ok) { res.setHeader('Retry-After', '60'); return refuse(res, 429, 'Too many calls. Wait a minute and try again.', 'SLOW_DOWN'); }
  const setup = await videoSetup(agentId, undefined);
  if (!setup) return refuse(res, 404, 'Video calls are not available here.', 'VIDEO_OFF');
  const id = crypto.randomBytes(12).toString('hex');
  const seconds = setup.video.minutes * 60;
  const exp = Date.now() + seconds * 1000;
  const call = { id, agentId, branchId: setup.branchId, exp };
  /* The chatbot's start tools run now, beside the opening message; a turn that comes first waits for them (ensureStart). */
  if (startTools(setup.agent).length) {
    waitUntil(ensureStart({ sessionId: sessionOf(call), agentId, source: 'video', agent: setup.agent, branchId: setup.branchId, baseUrl: appBaseUrl(req), facts: { channel: 'video' } }).catch(() => []));
  }
  return res.json({ token: signVideoCall(call), seconds, opening: setup.opening });
}

async function greet(req, res, call, setup) {
  if (!setup.opening) return refuse(res, 409, 'no opening', 'NO_OPENING');
  if (!(await rateLimit(`video-greet:${call.id}`, 1, 3600))) return refuse(res, 409, 'already greeted', 'GREETED');
  const s = setup.settings;
  const controller = new AbortController();
  onGone(req, res, controller);
  let started = false;
  try {
    await speak({
      cfg: setup.cfg, meta: setup.meta, model: s.tts, voice: s.voice, text: setup.opening, words: s.pronunciation, speed: s.speed, language: s.language, signal: controller.signal,
      onAudio: (buf, rate) => {
        if (!started) {
          started = true;
          res.writeHead(200, { 'Content-Type': `audio/pcm;rate=${rate};channels=1`, 'Cache-Control': 'no-store' });
        }
        res.write(buf);
      },
    });
    if (!started) return refuse(res, 502, 'no audio', 'NO_AUDIO');
    return res.end();
  } catch (err) {
    if (started || controller.signal.aborted) return res.end();
    console.error(`[video] greeting agent=${call.agentId}:`, err.message);
    return refuse(res, 503, 'unavailable', err.code || '');
  }
}

async function turn(req, res, call, setup) {
  const b = req.body || {};
  const ip = clientIp(req);
  if (!(await rateLimit(`video-turn-ip:${ip}`, TURNS_PER_IP_MINUTE, 60))) { res.setHeader('Retry-After', '60'); return refuse(res, 429, 'slow down', 'SLOW_DOWN'); }
  if (!(await rateLimit(`video-call:${call.id}`, setup.video.minutes * TURNS_PER_MINUTE_OF_CALL, setup.video.minutes * 60 + 600))) return refuse(res, 410, 'call over', 'CALL_OVER');

  const prior = typeof b.prior === 'string' ? b.prior.slice(0, MAX_MESSAGE_CHARS) : '';
  let wav = null;
  if (b.audio !== undefined && b.audio !== null && b.audio !== '') {
    if (typeof b.audio !== 'string' || b.audio.length > Math.ceil(MAX_AUDIO_BYTES * 4 / 3) + 8) return refuse(res, 413, 'too long', 'TOO_LONG');
    wav = Buffer.from(b.audio, 'base64');
  }
  if (!wav && !prior.trim()) return refuse(res, 400, 'audio or prior is required', 'NO_AUDIO');
  const history = cleanHistory(b.history).slice(-MAX_HISTORY).map((m) => ({ role: m.role, content: m.content.slice(0, MAX_MESSAGE_CHARS) }));
  /* Only what the call allows to be shown. */
  const frames = cleanFrames(b.frames).filter((f) => (f.source === 'screen' ? setup.video.screen : setup.video.camera));

  const sessionId = sessionOf(call);
  const baseUrl = appBaseUrl(req);
  const [known, start, links] = await Promise.all([
    getMeta(sessionId).catch(() => null),
    startTools(setup.agent).length
      ? ensureStart({ sessionId, agentId: call.agentId, source: 'video', agent: setup.agent, branchId: setup.branchId, baseUrl, facts: { channel: 'video' } }).catch(() => [])
      : [],
    callLinks({ entryId: call.agentId, baseUrl })({ agent: setup.agent, agentId: call.agentId, records: [] }).catch(() => ({})),
  ]);

  const controller = new AbortController();
  onGone(req, res, controller);
  res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-store, no-transform', 'X-Accel-Buffering': 'no' });
  let heard = '';
  let note = '';
  let caller = null;
  let change = null;
  let answer = null;
  let ran = [];
  let failed = '';
  const began = Date.now();
  await voiceTurn({
    agent: setup.agent, agentId: call.agentId, settings: setup.settings, history, prior, wav, cfg: setup.cfg, meta: setup.meta,
    baseUrl, signal: controller.signal, caller: b.caller, details: known, start,
    consult: links.consult || null,
    video: setup.video, frames,
    emit: (ev) => {
      if (ev.t === 'heard') heard = ev.text;
      if (ev.t === 'seen') note = ev.note || '';
      if (ev.t === 'caller') caller = ev.caller;
      if (ev.t === 'details') change = ev.details || change;
      if (ev.t === 'done') { answer = ev.text; change = ev.details || null; ran = keptTools(ev.tools); }
      if (ev.t === 'error') failed = ev.code || 'error';
      if (res.writableEnded) return;
      /* Which tools ran, what they were given and what knowledge was read stay on the server. */
      const out = ev.t === 'audio' ? { ...ev, data: ev.data.toString('base64') }
        : ev.t === 'done' ? { t: 'done', text: ev.text, ended: ev.ended }
        : ev.t === 'tool' || ev.t === 'tool-done' || ev.t === 'details' ? null
        : ev.t === 'error' ? { t: 'error', code: ev.code || '', seq: ev.seq, message: 'error' }
        : ev;
      if (out) res.write(`data: ${JSON.stringify(out)}\n\n`);
    },
  });
  res.end();
  /* One line a turn, with no words or address in it, so a call that went quiet can be traced. */
  console.info(`[video] turn agent=${call.agentId.slice(0, 8)} call=${call.id.slice(0, 8)} ms=${Date.now() - began} frames=${frames.length} seen=${!!note} heard=${!!heard} answered=${answer !== null} cut=${controller.signal.aborted} error=${failed || '-'}`);
  /* The call so far, kept with the chatbot's conversations: the note about the pictures, never the pictures. */
  if (heard && answer !== null) {
    const opening = setup.opening ? [{ role: 'assistant', content: setup.opening }] : [];
    const earlier = setup.opening ? history.filter((m, i) => !(i === 0 && m.role === 'assistant')) : history;
    const messages = [...opening, ...earlier, { role: 'user', content: note ? `${note}\n${heard}` : heard }, { role: 'assistant', content: answer, ...(ran.length ? { tools: ran } : {}) }];
    const kept = await saveSession(sessionId, call.agentId, messages, 'video', setup.branchId).catch(() => false);
    if (kept) await applyDetails(sessionId, mergeChanges(change, caller ? { set: callerDetails(caller), remove: [] } : null)).catch(() => {});
  }
}

/* ─────────────────── the page ─────────────────── */

async function page(req, res, agentId) {
  const setup = await videoSetup(agentId, null).catch(() => null);
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Cache-Control', 'no-store');
  const nonce = crypto.randomBytes(16).toString('base64');
  /* The page uses the camera and the microphone, so it has an origin of its own (no sandbox, unlike the chat widget):
     its script is the platform's own, every value of the chatbot's goes in as text, and nothing else may run. */
  const csp = (ancestors) => [
    "default-src 'none'",
    `script-src 'self' 'nonce-${nonce}' blob: 'wasm-unsafe-eval'`,
    "style-src 'unsafe-inline'",
    "img-src data: blob:",
    "media-src blob: data:",
    "connect-src 'self'",
    "worker-src 'self' blob:",
    "base-uri 'none'",
    "form-action 'none'",
    /* None: any page may frame it. */
    ...(ancestors ? [`frame-ancestors ${ancestors}`] : []),
  ].join('; ');
  if (!setup) {
    res.setHeader('Content-Security-Policy', csp(''));
    return res.status(404).send(offPage());
  }
  res.setHeader('Content-Security-Policy', csp(frameAncestors(setup.video)));
  return res.status(200).send(videoPage({ agentId, setup, query: req.query || {}, nonce }));
}

export default async function handler(req, res) {
  const agentId = String((req.query && req.query.agentId) || '').slice(0, 80);
  if (req.method === 'GET') {
    try { return await page(req, res, agentId); } catch (err) {
      console.error('[video] page:', err.message);
      return res.status(500).send('Something went wrong.');
    }
  }
  if (req.method !== 'POST') return res.status(405).end();
  if (!sameSite(req)) return refuse(res, 403, 'forbidden', 'FORBIDDEN');
  const op = (req.body || {}).op;
  try {
    if (op === 'start') return await start(req, res, agentId);
    if (op !== 'greet' && op !== 'turn') return refuse(res, 400, 'op must be start, greet or turn', 'BAD_OP');
    const call = readVideoCall((req.body || {}).token);
    if (!call || call.agentId !== agentId) return refuse(res, 401, 'no call', 'NO_CALL');
    if (Date.now() > call.exp + GRACE_SECONDS * 1000) return refuse(res, 410, 'call over', 'CALL_OVER');
    const setup = await videoSetup(call.agentId, call.branchId);
    if (!setup) return refuse(res, 404, 'Video calls are not available here.', 'VIDEO_OFF');
    return op === 'greet' ? await greet(req, res, call, setup) : await turn(req, res, call, setup);
  } catch (err) {
    console.error(`[video] agent=${agentId} error:`, err.message);
    await logError({ agentId, source: 'video', message: err.message, context: { op, code: err.code || null } }).catch(() => {});
    if (res.headersSent) return res.end();
    return refuse(res, 500, 'Something went wrong.', 'ERROR');
  }
}

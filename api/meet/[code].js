import crypto from 'node:crypto';
import { rateLimit, clientIp } from '../_throttle.js';
import { rawBody } from '../_analyzer.js';
import { logError } from '../_errorLog.js';
import { livekitConfig, livekitHosts } from '../_livekit.js';
import { platformLivekit } from '../_llm.js';
import {
  meetingByCode, personOf, knock, passFor, beat, decide, lock, leave, setLanguage, setSettings, closeMeeting,
  hearSentence, translateLine, speakTranslation, keepPart, pageMeeting, PART_BYTES,
} from '../_meetings.js';
import { meetingPage, noMeetingPage, pageLanguage } from '../_meetingPage.js';

/**
 * A meeting's page and what it does (api/_meetings.js). Anyone with the link
 * may open it; nobody signs in. A page speaks for one person: the id the
 * meeting gave them and a key their browser made (kept on that device), whose
 * hash the meeting keeps.
 *
 *   GET                                        → the page (api/_meetingPage.js; its script is mobile/meeting.js)
 *   POST { op: 'knock', name, lang, key, person?, pass? }  → { person, state, … as poll }
 *   POST { op: 'poll', person, key }           → { state } and, once let in, { url, token, me, meeting }
 *   POST { op: 'beat', person, key, here }     → { status, meeting, people, waiting (the host's) }
 *   POST { op: 'admit' | 'deny' | 'remove', person, key, who }   the host's
 *   POST { op: 'lock', person, key, on }       the host's
 *   POST { op: 'settings', person, key, settings }   the host's: the AI switches
 *   POST { op: 'end', person, key }            the host's: ends it for everyone
 *   POST { op: 'leave', person, key }
 *   POST { op: 'lang', person, key, lang }     the language they speak
 *   POST { op: 'speak', person, key, audio }   one sentence, 16 kHz WAV (base64) → { line }
 *   POST { op: 'hear', person, key, line, lang, voice }
 *        → { text } (captions), or the translation spoken: audio/pcm, its text in X-Text
 *   POST ?op=rec&part=<n>  (X-Meeting-Person, X-Meeting-Key)   the host's recording, raw MP3
 *
 * Only the page itself may call the ops (its Origin is this host).
 */

const KNOCKS_PER_IP_MINUTE = 12;
const KNOCKS_PER_MEETING_MINUTE = 60;
const OPS_PER_IP_MINUTE = 600;
const PER_PERSON_MINUTE = { poll: 60, beat: 30, speak: 50, hear: 200, rec: 20, admit: 60, deny: 60, remove: 30, lock: 20, settings: 20, end: 10, leave: 20, lang: 20 };
const MAX_AUDIO_BYTES = 1_400_000;       // ~43 s of 16 kHz speech; the page sends at most 20 s

/* The ops are the page's own: a browser on another site is turned away. */
function sameSite(req) {
  const origin = String((req.headers && req.headers.origin) || '');
  const host = String((req.headers && (req.headers['x-forwarded-host'] || req.headers.host)) || '');
  if (!origin || !host) return false;
  try { return new URL(origin).host === host; } catch { return false; }
}

const refuse = (res, status, message, code) => res.status(status).json({ error: { message, code } });

async function page(req, res, code) {
  const lang = pageLanguage(req);
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Permissions-Policy', 'camera=(self), microphone=(self), display-capture=(self), autoplay=(self)');
  const nonce = crypto.randomBytes(16).toString('base64');
  const m = await meetingByCode(code).catch(() => null);
  const cfg = livekitConfig(await platformLivekit().catch(() => null));
  const csp = [
    "default-src 'none'",
    `script-src 'self' 'nonce-${nonce}' blob:`,
    "style-src 'unsafe-inline'",
    "font-src 'self'",
    "img-src 'self' data: blob:",
    "media-src 'self' blob: data:",
    `connect-src 'self' ${livekitHosts(cfg).join(' ')}`.trim(),
    "worker-src 'self' blob:",
    "base-uri 'none'",
    "form-action 'none'",
    "frame-ancestors 'none'",
  ].join('; ');
  res.setHeader('Content-Security-Policy', csp);
  if (!m) return res.status(404).send(noMeetingPage(lang));
  return res.status(200).send(meetingPage({ code, meeting: pageMeeting(m), lang, nonce }));
}

/* The host's recording: raw bytes, the person in headers (never in the address, which is logged). */
async function rec(req, res, m) {
  const p = await personOf(m, String(req.headers['x-meeting-person'] || ''), String(req.headers['x-meeting-key'] || ''));
  if (!p) return refuse(res, 401, 'Not in this meeting.', 'NOT_IN');
  if (!(await rateLimit(`meet-rec:${p.id}`, PER_PERSON_MINUTE.rec, 60))) return refuse(res, 429, 'slow down', 'SLOW_DOWN');
  const bytes = await rawBody(req, PART_BYTES);
  return res.json(await keepPart(m, p, Number(req.query.part), bytes));
}

async function speakOp(res, m, p, b) {
  if (typeof b.audio !== 'string' || !b.audio || b.audio.length > Math.ceil(MAX_AUDIO_BYTES * 4 / 3) + 8) return refuse(res, 413, 'The sentence is too long.', 'TOO_LONG');
  const line = await hearSentence(m, p, Buffer.from(b.audio, 'base64'));
  return res.json({ line });
}

async function hearOp(req, res, m, p, b) {
  const voice = b.voice === 'female' || b.voice === 'male' ? b.voice : '';
  const { text } = await translateLine(m, p, { lineId: b.line, lang: String(b.lang || ''), voice });
  if (!voice) return res.json({ text });
  const controller = new AbortController();
  const stop = () => { if (!res.writableEnded) controller.abort(); };
  req.on('aborted', stop);
  res.on('close', stop);
  let started = false;
  try {
    await speakTranslation(m, p, {
      text, lang: String(b.lang), voice, signal: controller.signal,
      onAudio: (buf, rate) => {
        if (!started) {
          started = true;
          res.writeHead(200, {
            'Content-Type': `audio/pcm;rate=${rate};channels=1`,
            'Cache-Control': 'no-store',
            'X-Text': encodeURIComponent(text),
          });
        }
        res.write(buf);
      },
    });
  } catch (err) {
    if (started || controller.signal.aborted) return res.end();
    throw err;
  }
  if (!started) return res.json({ text });
  return res.end();
}

export default async function handler(req, res) {
  const code = String((req.query && req.query.code) || '').toLowerCase().slice(0, 20);
  if (req.method === 'GET') {
    try { return await page(req, res, code); } catch (err) {
      console.error('[meet] page:', err.message);
      return res.status(500).send('Something went wrong.');
    }
  }
  if (req.method !== 'POST') return res.status(405).end();
  if (!sameSite(req)) return refuse(res, 403, 'forbidden', 'FORBIDDEN');
  const ip = clientIp(req);
  if (!(await rateLimit(`meet-ip:${ip}`, OPS_PER_IP_MINUTE, 60))) { res.setHeader('Retry-After', '60'); return refuse(res, 429, 'Too many requests. Wait a minute.', 'SLOW_DOWN'); }
  let op = '';
  try {
    const m = await meetingByCode(code);
    if (!m) return refuse(res, 404, 'No such meeting.', 'NOT_FOUND');
    if (req.query && req.query.op === 'rec') { op = 'rec'; return await rec(req, res, m); }

    const b = req.body && typeof req.body === 'object' ? req.body : {};
    op = String(b.op || '');
    if (op === 'knock') {
      const ok = (await rateLimit(`meet-knock-ip:${ip}`, KNOCKS_PER_IP_MINUTE, 60)) && (await rateLimit(`meet-knock:${m.id}`, KNOCKS_PER_MEETING_MINUTE, 60));
      if (!ok) { res.setHeader('Retry-After', '60'); return refuse(res, 429, 'Too many tries. Wait a minute and try again.', 'SLOW_DOWN'); }
      const p = await knock(m, { name: b.name, lang: b.lang, key: b.key, personId: b.person, pass: b.pass });
      return res.json({ person: p.id, ...(await passFor(m, p)) });
    }

    if (!PER_PERSON_MINUTE[op] || op === 'rec') return refuse(res, 400, 'Unknown op.', 'BAD_OP');
    const p = await personOf(m, b.person, b.key);
    if (!p) return refuse(res, 401, 'Not in this meeting.', 'NOT_IN');
    if (!(await rateLimit(`meet-${op}:${p.id}`, PER_PERSON_MINUTE[op], 60))) { res.setHeader('Retry-After', '10'); return refuse(res, 429, 'slow down', 'SLOW_DOWN'); }

    if (op === 'poll') return res.json(await passFor(m, p));
    if (op === 'beat') return res.json(await beat(m, p, { here: b.here !== false }));
    if (op === 'leave') { await leave(m, p); return res.json({ ok: true }); }
    if (op === 'lang') { await setLanguage(m, p, String(b.lang || '')); return res.json({ ok: true }); }
    if (op === 'speak') return await speakOp(res, m, p, b);
    if (op === 'hear') return await hearOp(req, res, m, p, b);
    if (p.kind !== 'host' || p.state !== 'admitted') return refuse(res, 403, 'Only the host can do that.', 'NOT_HOST');
    if (op === 'admit' || op === 'deny' || op === 'remove') { await decide(m, p, { who: b.who, op }); return res.json(await beat(m, p)); }
    if (op === 'lock') { const x = await lock(m, p, b.on === true); return res.json(await beat(x, p)); }
    if (op === 'settings') { const x = await setSettings(m, p, b.settings); return res.json(await beat(x, p)); }
    if (op === 'end') { await closeMeeting(m, { why: 'host' }); return res.json({ status: 'ended' }); }
    return refuse(res, 400, 'Unknown op.', 'BAD_OP');
  } catch (err) {
    if (res.headersSent) return res.end();
    if (err.status && err.status < 500) return refuse(res, err.status, err.message, err.code || '');
    /* The organization's tokens: a cap, or not set up. Said as it is, so the page can show it. */
    if (err.status === 402 || err.status === 503) return refuse(res, err.status, err.message, err.code || '');
    console.error(`[meet] ${op || 'op'} error:`, err.message);
    await logError({ source: 'meeting', message: err.message, context: { op, code: err.code || null } }).catch(() => {});
    return refuse(res, 500, 'Something went wrong.', 'ERROR');
  }
}

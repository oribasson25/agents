import crypto from 'crypto';
import { sql } from './_db.js';
import { jwtSecret } from './_auth.js';
import { getUserSettings, resolveApiConfig } from './_settings.js';
import { appBaseUrl, saveSession } from './_agentRunner.js';
import { rateLimit, clientIp } from './_throttle.js';
import { speak, VOICE_DEFAULTS } from './_voice.js';
import { voiceTurn } from './_voiceCall.js';
import { callerDetails } from './_callerGender.js';
import { applyDetails, getMeta, mergeChanges } from './_sessionMeta.js';
import { getTable, addRow } from './_tables.js';
import { cleanSettings, cleanHistory } from './voice.js';

/**
 * The voice demo on the front page: anyone may talk, out loud, with one AI
 * Chatbot of the platform's own (the "8Legs – Demo Agent" in the admin
 * organization), for a few minutes. Nobody signs in, so everything a call may
 * do is decided here, not by the browser:
 *
 *   POST { op: 'start', lang }            → { token, seconds, greeting }
 *   POST { op: 'greet', token }           → the greeting, spoken (audio/pcm), once per call
 *   POST { op: 'turn', token, history, prior?, audio?, caller? }   (caller: the last turn's 'caller' event, given back)
 *        → text/event-stream, the same events as api/voice.js 'turn'
 *
 * What a stranger cannot change:
 *  - which chatbot answers (VOICE_DEMO_AGENT_ID, or the one below), and that
 *    it runs with no tools, tables, automations or email of its own: it talks
 *    from its prompt and its knowledge, and reaches no one's data. The one
 *    thing it can do is save_lead, defined here: it adds a visitor's details
 *    as a row to one fixed table (DEMO_LEADS_TABLE_ID), whose own automation
 *    emails the team. It cannot read that table, choose another one, or say
 *    where anything is sent, and it is limited per call, address and day;
 *  - the models and the voice (the fastest that speak Hebrew, api/_voice.js);
 *  - how long a call lasts (CALL_SECONDS, in a signed token) and how many
 *    turns it has.
 * How many calls may start is not limited (the owner's choice, 2026-12-14):
 * the org's public cap and a limit on the chatbot in Team › Usage & limits
 * are what bound the cost.
 * Every call is charged to the chatbot's organization as a public call (the
 * org's public cap applies) and counted to the chatbot, so a monthly limit set
 * on it in Team › Usage & limits holds too. VOICE_DEMO_OFF=1 turns it off.
 * Each call is kept as a conversation (source 'demo') under the chatbot.
 */

export const DEMO_AGENT_ID = process.env.VOICE_DEMO_AGENT_ID || '7c43a4d8-be0c-4292-a819-7e7a94659712';
/* "Demo voice leads", in the demo chatbot's organization; a new row there emails the team. */
const LEADS_TABLE_ID = process.env.DEMO_LEADS_TABLE_ID || '495f2713-a197-45d7-a5b3-a4bd86420fec';
const LEADS_PER_CALL = 3;               // one, and room to correct it
const LEADS_PER_IP_DAY = 4;
const LEADS_PER_DAY = 50;

export const CALL_SECONDS = 180;        // a demo call: three minutes
const GRACE_SECONDS = 20;               // the last answer may finish after the clock runs out
const TURNS_PER_CALL = 60;              // a pause sends a turn; three minutes of talk needs far fewer
const TURNS_PER_IP_MINUTE = 60;      // a pause sends a turn, and talking on resends it; past this a turn is skipped, the call goes on
const MAX_AUDIO_BYTES = 1_000_000;      // ~30 s of 16 kHz speech
const MAX_HISTORY = 16;
const MAX_MESSAGE_CHARS = 1000;

export const GREETING = {
  he: 'היי, אני הסוכנת של 8Legs. אפשר לשאול אותי כל דבר על הפלטפורמה, ולמה היא מתאימה לעסק שלכם.',
  en: "Hi, I'm the 8Legs agent. Ask me anything about the platform, and why it's a good fit for your business.",
};

/*
 * How the voice reads the brand. Written "8Legs", a voice reads the 8 in the
 * call's language ("shmone legs") and, in a Hebrew sentence, switches to
 * English for the Latin letters, which also changes how the voice sounds. So
 * the voice is handed the name as it is said, in the call's own script: in
 * English "Eight Legs", in Hebrew the English words written in Hebrew letters.
 * Only the speech changes; the caption and the conversation keep "8Legs".
 */
const BRAND_SAID = {
  en: { name: 'Eight Legs', world: 'Eight Legs dot world', ai: 'Eight Legs A.I.' },
  he: { name: 'אייט לגס', world: 'אייט לגס דוט וורלד', ai: 'אייט לגס איי איי' },
};
const BRAND = /(?:8|eight|שמונה|אייט)[\s\-]*(?:legs|לגס|לגז|רגליים)(?:\.(world|ai)\b)?/gi;
/* In a Hebrew call, the few Latin words the agent says most, for the same reason. */
const HE_TERMS = [
  [/\bAI\b/g, 'איי איי'],
  [/\bWhats\s?App\b/gi, 'וואטסאפ'],
  [/\bMCP\b/g, 'אם סי פי'],
  [/\bChat\s?GPT\b/gi, "צ'אט ג'י פי טי"],
  [/\bClaude\b/g, 'קלוד'],
];
export function brandSaid(lang) {
  const he = lang === 'he';
  const w = BRAND_SAID[he ? 'he' : 'en'];
  return (text) => {
    let out = String(text || '').replace(BRAND, (_, tld) => (tld ? w[tld.toLowerCase()] : w.name));
    if (he) for (const [re, said] of HE_TERMS) out = out.replace(re, said);
    return out;
  };
}

/* The voice every demo call speaks in: fixed here, never taken from the request. */
function demoSettings(lang) {
  return cleanSettings({
    stt: VOICE_DEFAULTS.stt,
    tts: VOICE_DEFAULTS.tts,
    model: VOICE_DEFAULTS.model,
    voice: VOICE_DEFAULTS.voice.female,
    gender: 'female',
    language: lang,
    speed: 1,
    hangUp: true,
  });
}

/* ─────────────────── the call's token ─────────────────── */

const tokenKey = () => crypto.createHash('sha256').update(`${jwtSecret()}:voice-demo`).digest();
const b64u = (buf) => Buffer.from(buf).toString('base64url');

export function signCall({ id, lang, exp }) {
  const body = b64u(JSON.stringify({ i: id, l: lang, e: exp }));
  const sig = b64u(crypto.createHmac('sha256', tokenKey()).update(body).digest());
  return `${body}.${sig}`;
}

/** The call a token stands for, `{ id, lang, exp }`, or null when it is not one of ours. */
export function readCall(token) {
  if (typeof token !== 'string' || token.length > 400) return null;
  const [body, sig] = token.split('.');
  if (!body || !sig) return null;
  const want = crypto.createHmac('sha256', tokenKey()).update(body).digest();
  let got;
  try { got = Buffer.from(sig, 'base64url'); } catch { return null; }
  if (got.length !== want.length || !crypto.timingSafeEqual(got, want)) return null;
  try {
    const d = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
    if (typeof d.i !== 'string' || (d.l !== 'he' && d.l !== 'en') || !Number.isFinite(d.e)) return null;
    return { id: d.i, lang: d.l, exp: d.e };
  } catch { return null; }
}

/* ─────────────────── the chatbot ─────────────────── */

async function demoAgent() {
  const [row] = await sql`select data, user_id, org_id from agents where id = ${DEMO_AGENT_ID}`;
  if (!row) return null;
  const a = row.data || {};
  /* It talks and nothing else: whatever the chatbot is given later in the
     editor, the demo never reaches a tool, a table, an automation or a mailbox. */
  const agent = {
    ...a,
    tools: [],
    tables: [],
    automations: [],
    emailEnabled: false,
    canEndConversation: false,
    scrapeUrl: '',
    scrapeUrls: [],
  };
  return { agent, userId: row.user_id || null, orgId: row.org_id || null };
}

/* ─────────────────── leaving details ─────────────────── */

const SAVE_LEAD = {
  name: 'save_lead',
  description: 'Pass the visitor\'s details to the 8Legs team so the team gets back to them. Call it once, after the visitor agreed and confirmed their details. Needs a name and a phone number or an email.',
  parameters: {
    type: 'object',
    properties: {
      name: { type: 'string', description: 'The visitor\'s name' },
      phone: { type: 'string', description: 'Phone number, digits only, if they gave one' },
      email: { type: 'string', description: 'Email address, if they gave one' },
      business: { type: 'string', description: 'Their business, in a few words' },
      need: { type: 'string', description: 'What they need, in one short sentence' },
    },
    required: ['name'],
  },
};

/* One line of plain text, no longer than `max`: what a stranger says goes into an email. */
function field(v, max) {
  return String(v ?? '').replace(/[\u0000-\u001f\u007f<>]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
}

/*
 * `call` is `{ id, lang }`, `who` keys the limits (an address, or a caller's
 * number), `demo.userId` owns the leads table. On a phone call `callerNumber`
 * is who is calling: an empty phone in the lead means that number.
 */
export function leadTool(call, who, demo, callerNumber = '') {
  const definition = callerNumber
    ? { ...SAVE_LEAD, parameters: { ...SAVE_LEAD.parameters, properties: { ...SAVE_LEAD.parameters.properties, phone: { type: 'string', description: 'Leave empty to use the number they are calling from (ask if that is the number to call back); otherwise the other number they gave, digits only' } } } }
    : SAVE_LEAD;
  return {
    definition,
    run: async (inputs) => {
      const name = field(inputs.name, 80);
      const phoneRaw = field(inputs.phone, 30) || field(callerNumber, 30);
      const phone = /^[+\d][\d\s\-()]{5,24}$/.test(phoneRaw) && phoneRaw.replace(/\D/g, '').length >= 7 ? phoneRaw : '';
      const emailRaw = field(inputs.email, 120).toLowerCase();
      const email = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(emailRaw) ? emailRaw : '';
      if (!name) return 'Not saved: ask for their name first.';
      if (!phone && !email) return 'Not saved: ask for a phone number or an email address, and repeat it back to check it.';
      const lead = (await rateLimit(`demo-lead-call:${call.id}`, LEADS_PER_CALL, 900))
        && (await rateLimit(`demo-lead-ip-day:${who}`, LEADS_PER_IP_DAY, 86400))
        && (await rateLimit('demo-lead-day', LEADS_PER_DAY, 86400));
      if (!lead) {
        console.info(`[voice demo] lead refused: limit call=${call.id.slice(0, 8)}`);
        return 'Not saved: no more details can be taken from this call right now. Tell the visitor kindly that the details are already with the team if they gave them earlier in this call; otherwise suggest they start at 8legs.world.';
      }
      try {
        const table = await getTable(LEADS_TABLE_ID, demo.userId);
        if (!table) throw new Error('no leads table');
        await addRow(table, {
          name, phone, email,
          business: field(inputs.business, 120),
          need: field(inputs.need, 300),
          language: call.lang,
          call: call.id.slice(0, 8),
          left_at: new Date().toLocaleString('he-IL', { timeZone: 'Asia/Jerusalem' }),
        }, 'demo-voice');
        console.info(`[voice demo] lead saved call=${call.id.slice(0, 8)}`);
        return 'Saved. The 8Legs team will get back to them. Thank them by name.';
      } catch (err) {
        console.error('[voice demo] lead not saved:', err.message);
        return 'Not saved because of a technical problem. Apologize briefly and suggest they start at 8legs.world.';
      }
    },
  };
}

/* ─────────────────── checks every request passes ─────────────────── */

/* The page that calls this is the platform's own: a browser on another site is turned away. */
function sameSite(req) {
  const origin = String((req.headers && req.headers.origin) || '');
  const host = String((req.headers && (req.headers['x-forwarded-host'] || req.headers.host)) || '');
  if (!origin || !host) return false;
  try { return new URL(origin).host === host; } catch { return false; }
}

const busy = (res, message, code = 'DEMO_BUSY') => {
  console.info(`[voice demo] refused: ${code} (${message})`);
  res.setHeader('Retry-After', '60');
  return res.status(429).json({ error: { message, code } });
};

function onGone(req, res, controller) {
  const stop = () => { if (!res.writableEnded) controller.abort(); };
  req.on('error', stop);
  req.on('aborted', stop);
  res.on('close', stop);
}

/* ─────────────────── ops ─────────────────── */

async function start(req, res) {
  const lang = (req.body || {}).lang === 'he' ? 'he' : 'en';
  const id = crypto.randomBytes(12).toString('hex');
  const exp = Date.now() + CALL_SECONDS * 1000;
  return res.json({ token: signCall({ id, lang, exp }), seconds: CALL_SECONDS, greeting: GREETING[lang] });
}

async function greet(req, res, call, demo) {
  if (!(await rateLimit(`demo-greet:${call.id}`, 1, 900))) return res.status(409).json({ error: { message: 'already greeted' } });
  const s = demoSettings(call.lang);
  const cfg = resolveApiConfig(await getUserSettings(demo.userId), { model: s.model });
  const meta = { orgId: demo.orgId, ownerId: demo.userId, source: 'voice', itemType: 'agent', itemId: DEMO_AGENT_ID, public: true };
  const controller = new AbortController();
  onGone(req, res, controller);
  let started = false;
  try {
    await speak({
      cfg, meta, model: s.tts, voice: s.voice, text: brandSaid(call.lang)(GREETING[call.lang]), speed: s.speed, language: call.lang, signal: controller.signal,
      onAudio: (buf, rate) => {
        if (!started) {
          started = true;
          res.writeHead(200, { 'Content-Type': `audio/pcm;rate=${rate};channels=1`, 'Cache-Control': 'no-store' });
        }
        res.write(buf);
      },
    });
    if (!started) return res.status(502).json({ error: { message: 'no audio' } });
    return res.end();
  } catch (err) {
    if (started || controller.signal.aborted) return res.end();
    console.error('[voice demo] greeting:', err.message);
    return res.status(503).json({ error: { message: 'unavailable', code: err.code || '' } });
  }
}

async function turn(req, res, call, demo) {
  const b = req.body || {};
  const ip = clientIp(req);
  if (!(await rateLimit(`demo-turn-ip:${ip}`, TURNS_PER_IP_MINUTE, 60))) return busy(res, 'slow down', 'SLOW_DOWN');
  if (!(await rateLimit(`demo-call:${call.id}`, TURNS_PER_CALL, 900))) return res.status(410).json({ error: { message: 'call over', code: 'CALL_OVER' } });

  const prior = typeof b.prior === 'string' ? b.prior.slice(0, MAX_MESSAGE_CHARS) : '';
  let wav = null;
  if (b.audio !== undefined && b.audio !== null && b.audio !== '') {
    if (typeof b.audio !== 'string' || b.audio.length > Math.ceil(MAX_AUDIO_BYTES * 4 / 3) + 8) return res.status(413).json({ error: { message: 'too long' } });
    wav = Buffer.from(b.audio, 'base64');
  }
  if (!wav && !prior.trim()) return res.status(400).json({ error: { message: 'audio or prior is required' } });
  const history = cleanHistory(b.history).slice(-MAX_HISTORY).map((m) => ({ role: m.role, content: m.content.slice(0, MAX_MESSAGE_CHARS) }));

  const settings = demoSettings(call.lang);
  const cfg = resolveApiConfig(await getUserSettings(demo.userId), { model: settings.model });
  const agent = { ...demo.agent, voice: { ...(demo.agent.voice || {}), ...settings }, apiConfig: cfg };
  const meta = { orgId: demo.orgId, ownerId: demo.userId, source: 'voice', itemType: 'agent', itemId: DEMO_AGENT_ID, public: true };

  const controller = new AbortController();
  onGone(req, res, controller);
  res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-store, no-transform', 'X-Accel-Buffering': 'no' });
  let heard = '';
  let caller = null;
  let change = null;
  let answer = null;
  let failed = '';
  let spoken = 0;
  const began = Date.now();
  /* What the chatbot kept of this call so far (api/_sessionMeta.js). */
  const known = await getMeta(`demo_${call.id}`);
  await voiceTurn({
    agent, agentId: DEMO_AGENT_ID, settings, history, prior, wav, cfg, meta,
    baseUrl: appBaseUrl(req), signal: controller.signal,
    sayAs: brandSaid(call.lang), firstClause: 40, caller: b.caller, details: known,
    extraTools: [leadTool(call, ip, demo)],
    emit: (ev) => {
      if (ev.t === 'heard') heard = ev.text;
      if (ev.t === 'caller') caller = ev.caller;
      if (ev.t === 'done') { answer = ev.text; change = ev.details || null; }
      if (ev.t === 'error') failed = ev.code || 'error';
      if (ev.t === 'say') spoken++;
      if (res.writableEnded) return;
      /* Which tools ran, and what they were given, stays on the server. */
      const out = ev.t === 'audio' ? { ...ev, data: ev.data.toString('base64') }
        : ev.t === 'done' ? { t: 'done', text: ev.text, ended: ev.ended }
        : ev.t === 'tool' || ev.t === 'tool-done' ? null
        : ev.t === 'error' ? { t: 'error', code: ev.code || '', seq: ev.seq, message: 'error' }
        : ev;
      if (out) res.write(`data: ${JSON.stringify(out)}\n\n`);
    },
  });
  res.end();
  /* One line a turn, with no words or address in it, so a call that went quiet can be traced. */
  console.info(`[voice demo] turn call=${call.id.slice(0, 8)} lang=${call.lang} ms=${Date.now() - began} heard=${!!heard} pieces=${spoken} answered=${answer !== null} cut=${controller.signal.aborted} error=${failed || '-'}`);
  /* The call so far, kept with the chatbot's conversations so its owner sees what visitors ask. */
  if (heard && answer !== null) {
    const messages = [{ role: 'assistant', content: GREETING[call.lang] }, ...history.filter((m, i) => !(i === 0 && m.role === 'assistant')), { role: 'user', content: heard }, { role: 'assistant', content: answer }];
    const kept = await saveSession(`demo_${call.id}`, DEMO_AGENT_ID, messages, 'demo', null).catch(() => false);
    if (kept) await applyDetails(`demo_${call.id}`, mergeChanges(change, caller ? { set: callerDetails(caller), remove: [] } : null));
  }
}

export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).end();
  if (process.env.VOICE_DEMO_OFF === '1') return res.status(503).json({ error: { message: 'off', code: 'DEMO_OFF' } });
  if (!sameSite(req)) return res.status(403).json({ error: { message: 'forbidden' } });
  const op = (req.body || {}).op;
  try {
    if (op === 'start') return await start(req, res);
    if (op !== 'greet' && op !== 'turn') return res.status(400).json({ error: { message: 'op must be start, greet or turn' } });
    const call = readCall((req.body || {}).token);
    if (!call) return res.status(401).json({ error: { message: 'no call', code: 'NO_CALL' } });
    if (Date.now() > call.exp + GRACE_SECONDS * 1000) return res.status(410).json({ error: { message: 'call over', code: 'CALL_OVER' } });
    const demo = await demoAgent();
    if (!demo || !demo.orgId) return res.status(503).json({ error: { message: 'off', code: 'DEMO_OFF' } });
    return op === 'greet' ? await greet(req, res, call, demo) : await turn(req, res, call, demo);
  } catch (err) {
    console.error('[voice demo] error:', err.message);
    if (res.headersSent) return res.end();
    return res.status(500).json({ error: { message: 'error' } });
  }
}

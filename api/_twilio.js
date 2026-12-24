import crypto from 'node:crypto';

/**
 * Phone calls through Twilio: a number is in the platform's own Twilio account
 * (TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN) or in an organization's own
 * (api/_twilioAccounts.js), and each number sends its calls to
 * api/phone/twilio.js, which hands the call's audio to api/phone/stream.js
 * over a Media Stream. Every function here takes the account it works in.
 *
 * Here: the account, checking that a request came from Twilio, the short-lived
 * pass a call's stream connects with, the few REST calls the numbers page
 * makes, and the audio a phone line carries (8 kHz μ-law) to and from the
 * 16-bit PCM the speech models use.
 */

const API = 'https://api.twilio.com/2010-04-01';

/** The platform's Twilio account, or null when it is not set up. */
export function twilioAccount() {
  const clean = (v) => String(v || '').replace(/[\s\u0000-\u001f\u007f]+/g, '');
  const sid = clean(process.env.TWILIO_ACCOUNT_SID);
  const token = clean(process.env.TWILIO_AUTH_TOKEN);
  return /^AC[0-9a-f]{32}$/i.test(sid) && token ? { sid, token } : null;
}

/* ─────────────────── requests from Twilio ─────────────────── */

/** What Twilio signs a request with (X-Twilio-Signature): the URL, then each POST field, by name. */
export function twilioSignature(token, url, params = {}) {
  const data = url + Object.keys(params).sort().map((k) => k + (params[k] ?? '')).join('');
  return crypto.createHmac('sha1', token).update(Buffer.from(data, 'utf8')).digest('base64');
}

const same = (a, b) => {
  const x = Buffer.from(String(a || ''));
  const y = Buffer.from(String(b || ''));
  return x.length === y.length && x.length > 0 && crypto.timingSafeEqual(x, y);
};

/**
 * Whether a webhook request was signed by Twilio with this account's token.
 * `urls` are the addresses it may have been sent to (Twilio signs the one it
 * used, and some of its libraries add :443), `params` the form fields.
 */
export function fromTwilio(token, signature, urls, params) {
  if (!token || !signature) return false;
  const tries = [];
  for (const u of urls) {
    tries.push(u);
    try {
      /* URL drops a default port when one is set, so it is written in by hand. */
      const p = new URL(u);
      if (!p.port) tries.push(`${p.protocol}//${p.hostname}:${p.protocol === 'https:' ? 443 : 80}${p.pathname}${p.search}`);
    } catch { /* not a URL; the plain try stands */ }
  }
  return tries.some((u) => same(twilioSignature(token, u, params), signature));
}

/* ─────────────────── calls that come in over SIP ─────────────────── */

/*
 * A call sent to the account's SIP Domain (a PBX or contact centre passing a
 * call on) comes to the same webhook as a call to a number, with To and From
 * as SIP addresses and, as `SipHeader_<name>` fields, the INVITE's X- headers
 * and its User-to-User header. Twilio drops custom headers on BYOC trunks.
 */

const MAX_SIP_HEADERS = 20;
const MAX_SIP_NAME = 64;
const MAX_SIP_VALUE = 512;

/** The user part of a SIP address ('sip:+97243767977@x.sip.twilio.com;transport=tls' → '+97243767977'); anything else as it is. */
export function sipUser(address) {
  const s = String(address || '').trim();
  const m = /^sips?:([^@;?]*)@/i.exec(s);
  if (!m) return s;
  try { return decodeURIComponent(m[1]); } catch { return m[1]; }
}

const MAX_SIP_TOTAL = 2000;     // all of them together: they ride in the call's TwiML

/**
 * SIP headers by name, kept only as a header can be: a plain name, each value
 * on one line and cut to length, at most 20 of them and 2000 characters in all.
 */
export function cleanSipHeaders(headers) {
  const out = {};
  if (!headers || typeof headers !== 'object' || Array.isArray(headers)) return out;
  let total = 0;
  for (const [name, raw] of Object.entries(headers)) {
    if (!/^[A-Za-z0-9][A-Za-z0-9-]*$/.test(name) || name.length > MAX_SIP_NAME) continue;
    if (Object.keys(out).length >= MAX_SIP_HEADERS) break;
    const value = String(raw ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, MAX_SIP_VALUE);
    total += name.length + value.length;
    if (total > MAX_SIP_TOTAL) break;
    out[name] = value;
  }
  return out;
}

/** The SIP headers in a webhook's fields (`SipHeader_X-Customer-Id=123`), by name: `{ 'X-Customer-Id': '123' }`. */
export function sipHeaders(fields = {}) {
  const named = Object.entries(fields || {})
    .filter(([key]) => key.startsWith('SipHeader_'))
    .map(([key, value]) => [key.slice('SipHeader_'.length), value]);
  return cleanSipHeaders(Object.fromEntries(named));
}

/* ─────────────────── a call's pass to its stream ─────────────────── */

const passKey = (token) => crypto.createHash('sha256').update(`8legs-phone-stream:${token}`).digest();
const passSig = (token, fields) => crypto.createHmac('sha256', passKey(token)).update(fields.join('|')).digest('base64url');
/* What the pass vouches for; `sip` (the call's SIP headers as sent on to the stream) only when there are any,
   and `target` (the campaign target an outbound call is to, api/_campaigns.js) only on such a call. */
const passFields = (callSid, numberId, from, exp, sip, target) => [callSid, numberId, from, exp, ...(sip ? [sip] : []), ...(target ? [`t:${target}`] : [])];

/**
 * The pass api/phone/twilio.js puts in a call's TwiML, and the stream checks
 * before it answers: which number was called, by whom, with which SIP headers,
 * for this call only, and only for `ttl` seconds. Nobody but Twilio sees the
 * TwiML.
 */
export function streamPass(token, { callSid, numberId, from = '', sip = '', target = '' }, ttl = 120, now = Date.now()) {
  const exp = Math.floor(now / 1000) + ttl;
  return `${numberId}.${exp}.${passSig(token, passFields(callSid, numberId, from, exp, sip, target))}`;
}

/** The number id a pass is for, when it is good for this call (this caller, these SIP headers); otherwise null. */
export function checkPass(token, pass, { callSid, from = '', sip = '', target = '' }, now = Date.now()) {
  if (!token || typeof pass !== 'string' || !callSid) return null;
  const m = /^([\w-]{1,80})\.(\d{1,12})\.([\w-]{20,})$/.exec(pass);
  if (!m) return null;
  const [, numberId, exp, sig] = m;
  if (Number(exp) * 1000 < now) return null;
  return same(passSig(token, passFields(callSid, numberId, from, Number(exp), sip, target)), sig) ? numberId : null;
}

/* ─────────────────── TwiML ─────────────────── */

const xml = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');

/** Connect the call's audio to the stream at `url`, with these parameters; when the stream ends, the call does. */
export function streamTwiml(url, params = {}) {
  const ps = Object.entries(params).map(([k, v]) => `<Parameter name="${xml(k)}" value="${xml(v)}"/>`).join('');
  return `<?xml version="1.0" encoding="UTF-8"?><Response><Connect><Stream url="${xml(url)}">${ps}</Stream></Connect></Response>`;
}

/**
 * Pass the call on to `number` (an extension behind a switchboard: `ext`, the
 * keys pressed once it answers; w is half a second's wait, and a second's is
 * put before them unless they say otherwise). The caller hears it ring until
 * the other end picks up. When it is over, or nobody answers, Twilio asks
 * `action` what next. With no `callerId` the other end sees who is calling.
 */
export function transferTwiml({ number, ext = '', action, callerId = '', timeout = 25 }) {
  const to = e164(number) || String(number || '').replace(/[^0-9+]/g, '');
  const keys = String(ext || '').replace(/[^0-9*#w]/gi, '').toLowerCase();
  const digits = keys ? ` sendDigits="${xml(keys.startsWith('w') ? keys : `ww${keys}`)}"` : '';
  const from = callerId ? ` callerId="${xml(callerId)}"` : '';
  return `<?xml version="1.0" encoding="UTF-8"?><Response><Dial action="${xml(action)}" method="POST" timeout="${Math.round(timeout)}" answerOnBridge="true"${from}><Number${digits}>${xml(to)}</Number></Dial></Response>`;
}

/**
 * Where Twilio asks what next once a transfer is over or did not go through
 * (api/phone/transfer.js): the destination's name, its number and keys, and
 * which try this is. Twilio signs the address with the query, so these come
 * back as they were sent.
 */
export function transferActionUrl(base, { to = '', number = '', ext = '', n = 1 }) {
  return `${base}/api/phone/transfer?${new URLSearchParams({ to: String(to).slice(0, 60), num: String(number), ext: String(ext || ''), n: String(n) })}`;
}

/** The call is over. */
export function hangupTwiml() {
  return '<?xml version="1.0" encoding="UTF-8"?><Response><Hangup/></Response>';
}

/** Turn the call away: the caller hears it ring out as busy. */
export function rejectTwiml() {
  return '<?xml version="1.0" encoding="UTF-8"?><Response><Reject reason="busy"/></Response>';
}

/* ─────────────────── numbers in the account ─────────────────── */

/** A phone number as E.164 (+ and digits), or '' when it cannot be one. An Israeli 0-number becomes +972. */
export function e164(input) {
  let s = String(input || '').replace(/[\s().-]/g, '');
  if (s.startsWith('00')) s = `+${s.slice(2)}`;
  if (/^0\d{8,9}$/.test(s)) s = `+972${s.slice(1)}`;
  return /^\+[1-9]\d{6,14}$/.test(s) ? s : '';
}

async function rest(account, path, { method = 'GET', form = null, fetchImpl = fetch } = {}) {
  const r = await fetchImpl(`${API}/Accounts/${account.sid}${path}`, {
    method,
    headers: {
      Authorization: `Basic ${Buffer.from(`${account.sid}:${account.token}`).toString('base64')}`,
      ...(form ? { 'Content-Type': 'application/x-www-form-urlencoded' } : {}),
    },
    body: form ? new URLSearchParams(form).toString() : undefined,
    signal: AbortSignal.timeout(15000),
  });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) {
    const err = new Error(r.status === 401 ? 'Twilio did not accept the account\'s SID and token.' : `Twilio answered ${r.status}: ${data.message || ''}`.trim());
    err.status = r.status === 401 ? 503 : 502;
    err.twilioStatus = r.status;
    throw err;
  }
  return data;
}

/** The account itself, which its SID and token open: `{ name, status }` (status 'active', 'suspended' or 'closed'). */
export async function accountInfo(account, { fetchImpl } = {}) {
  const a = await rest(account, '.json', { fetchImpl });
  return { name: String(a.friendly_name || '').slice(0, 120), status: String(a.status || '') };
}

const MAX_LISTED = 1000;

/** Every number the account holds (at most a thousand): `[{ sid, number, name, voice, voiceUrl }]`. */
export async function listNumbers(account, { fetchImpl } = {}) {
  const data = await rest(account, `/IncomingPhoneNumbers.json?PageSize=${MAX_LISTED}`, { fetchImpl });
  return (data.incoming_phone_numbers || []).map((n) => ({
    sid: n.sid, number: n.phone_number, name: n.friendly_name || '',
    voice: !(n.capabilities && n.capabilities.voice === false), voiceUrl: n.voice_url || '',
  }));
}

/** The number as the account holds it: `{ sid, number, name, voice }`, or null when the account does not have it. */
export async function findNumber(account, number, { fetchImpl } = {}) {
  const data = await rest(account, `/IncomingPhoneNumbers.json?PhoneNumber=${encodeURIComponent(number)}`, { fetchImpl });
  const n = (data.incoming_phone_numbers || []).find((x) => x.phone_number === number);
  if (!n) return null;
  return { sid: n.sid, number: n.phone_number, name: n.friendly_name || '', voice: !(n.capabilities && n.capabilities.voice === false) };
}

/** Where the number sends its calls ('' for nowhere). */
export async function pointNumber(account, numberSid, voiceUrl, { fetchImpl } = {}) {
  if (!/^PN[0-9a-f]{32}$/i.test(numberSid || '')) throw new Error('Not a Twilio number id.');
  await rest(account, `/IncomingPhoneNumbers/${numberSid}.json`, {
    method: 'POST', fetchImpl,
    form: voiceUrl ? { VoiceUrl: voiceUrl, VoiceMethod: 'POST', VoiceApplicationSid: '' } : { VoiceUrl: '' },
  });
}

/* ─────────────────── a call's recording and record ─────────────────── */

const CALL_SID = /^CA[0-9a-f]{32}$/i;
const RECORDING_SID = /^RE[0-9a-f]{32}$/i;

/**
 * Starts recording a call that is on, both sides in two channels (the caller
 * on one, what they heard on the other). Returns `{ sid, status }`.
 */
export async function startRecording(account, callSid, { fetchImpl } = {}) {
  if (!CALL_SID.test(callSid || '')) throw new Error('Not a Twilio call id.');
  const r = await rest(account, `/Calls/${callSid}/Recordings.json`, {
    method: 'POST', fetchImpl, form: { RecordingChannels: 'dual', RecordingTrack: 'both' },
  });
  return { sid: r.sid, status: r.status || '' };
}

/** What Twilio knows of a call once it is over: how long it was billed, its price, its status. */
export async function callRecord(account, callSid, { fetchImpl } = {}) {
  if (!CALL_SID.test(callSid || '')) return null;
  const c = await rest(account, `/Calls/${callSid}.json`, { fetchImpl });
  return {
    status: c.status || '', direction: c.direction || '',
    from: c.from_formatted || c.from || '', to: c.to_formatted || c.to || '',
    startTime: c.start_time || null, endTime: c.end_time || null,
    duration: c.duration !== null && c.duration !== undefined ? Number(c.duration) : null,
    price: c.price !== null && c.price !== undefined ? Math.abs(Number(c.price)) : null, priceUnit: c.price_unit || '',
    callerName: c.caller_name || '', forwardedFrom: c.forwarded_from || '',
  };
}

/**
 * A recording's audio, as Twilio serves it (an MP3, both channels), for
 * passing on to a browser: `range` is the browser's Range header. Twilio may
 * answer with the audio or with a redirect to where it is kept; a redirect is
 * not followed, so the caller can send the browser there.
 */
export async function recordingAudio(account, recordingSid, { range = '', fetchImpl = fetch, timeoutMs = 20000 } = {}) {
  if (!RECORDING_SID.test(recordingSid || '')) throw new Error('Not a Twilio recording id.');
  return fetchImpl(`${API}/Accounts/${account.sid}/Recordings/${recordingSid}.mp3`, {
    redirect: 'manual',
    headers: {
      Authorization: `Basic ${Buffer.from(`${account.sid}:${account.token}`).toString('base64')}`,
      ...(range ? { Range: range } : {}),
    },
    /* The wait covers reading the body too: a whole recording downloaded to a slow connection is given longer (timeoutMs). */
    signal: AbortSignal.timeout(timeoutMs),
  });
}

/* ─────────────────── calls we place ─────────────────── */

/**
 * Calls `to` from one of the account's numbers (`from`). When it is answered,
 * Twilio asks `url` what to do; `statusCallback` hears when it ends (however:
 * answered, busy, no answer, failed), and `amdCallback` whether a person or a
 * machine answered (answering machine detection, told while the call goes on,
 * so a person is not kept waiting for it). Returns `{ sid, status }`.
 */
export async function placeCall(account, { to, from, url, statusCallback, amdCallback = '', timeout = 25 }, { fetchImpl } = {}) {
  if (!e164(to) || !e164(from)) throw new Error('Not a phone number.');
  const form = {
    To: e164(to), From: e164(from), Url: url, Method: 'POST',
    StatusCallback: statusCallback, StatusCallbackMethod: 'POST',
    Timeout: String(Math.min(Math.max(Number(timeout) || 25, 10), 60)),
  };
  if (amdCallback) Object.assign(form, { MachineDetection: 'Enable', AsyncAmd: 'true', AsyncAmdStatusCallback: amdCallback, AsyncAmdStatusCallbackMethod: 'POST' });
  const r = await rest(account, '/Calls.json', { method: 'POST', fetchImpl, form });
  return { sid: r.sid || '', status: r.status || '' };
}

/** Gives a call that is on new TwiML to follow from here (its stream, if any, ends). */
export async function redirectCall(account, callSid, twiml, { fetchImpl } = {}) {
  if (!CALL_SID.test(callSid || '')) throw new Error('Not a Twilio call id.');
  await rest(account, `/Calls/${callSid}.json`, { method: 'POST', fetchImpl, form: { Twiml: twiml } });
}

/** The CallSid a call's conversation id ends with (`call:<from>:<CallSid>`). */
export function callSidOf(sessionId) {
  const m = /:(CA[0-9a-f]{32})$/i.exec(String(sessionId || ''));
  return m ? m[1] : '';
}

/* ─────────────────── the audio on a phone line ─────────────────── */

export const LINE_RATE = 8000;

/* G.711 μ-law, as phone lines carry it. */
const ULAW_TO_PCM = new Int16Array(256);
for (let i = 0; i < 256; i++) {
  const u = ~i & 0xff;
  const t = (((u & 0x0f) << 3) + 0x84) << ((u & 0x70) >> 4);
  ULAW_TO_PCM[i] = u & 0x80 ? 0x84 - t : t - 0x84;
}

function ulawByte(sample) {
  let s = sample;
  const sign = s < 0 ? 0x80 : 0;
  if (sign) s = -s;
  if (s > 32635) s = 32635;
  s += 0x84;
  let exp = 7;
  for (let mask = 0x4000; (s & mask) === 0 && exp > 0; exp--, mask >>= 1);
  return ~(sign | (exp << 4) | ((s >> (exp + 3)) & 0x0f)) & 0xff;
}

/** μ-law bytes (a Buffer) → 16-bit samples. */
export function fromUlaw(bytes) {
  const out = new Int16Array(bytes.length);
  for (let i = 0; i < bytes.length; i++) out[i] = ULAW_TO_PCM[bytes[i]];
  return out;
}

/** 16-bit samples → μ-law bytes (a Buffer). */
export function toUlaw(pcm) {
  const out = Buffer.alloc(pcm.length);
  for (let i = 0; i < pcm.length; i++) out[i] = ulawByte(pcm[i]);
  return out;
}

/** 16-bit little-endian PCM in a Buffer → samples (a Buffer's bytes need not be aligned). */
export function samplesOf(buf) {
  const n = buf.length >> 1;
  const out = new Int16Array(n);
  for (let i = 0; i < n; i++) out[i] = buf.readInt16LE(i * 2);
  return out;
}

/**
 * Down to the phone line's 8 kHz, a piece at a time: each sample the average
 * of the ones it stands for, the remainder carried to the next piece.
 */
export class LineResampler {
  constructor(rate) {
    this.ratio = Math.max(1, Number(rate) || LINE_RATE) / LINE_RATE;
    this.carry = new Int16Array(0);
    this.pos = 0;
  }
  push(pcm) {
    const b = new Int16Array(this.carry.length + pcm.length);
    b.set(this.carry);
    b.set(pcm, this.carry.length);
    const out = [];
    let p = this.pos;
    while (p + this.ratio <= b.length + 1e-9) {
      const a = Math.floor(p);
      const e = Math.min(b.length, Math.max(a + 1, Math.floor(p + this.ratio)));
      let sum = 0;
      for (let j = a; j < e; j++) sum += b[j];
      out.push(Math.round(sum / (e - a)));
      p += this.ratio;
    }
    const keep = Math.min(b.length, Math.floor(p));
    this.carry = b.slice(keep);
    this.pos = p - keep;
    return Int16Array.from(out);
  }
}

/** 16-bit mono samples as a WAV file, as the transcription models take it. */
export function wavOf(frames, rate = LINE_RATE) {
  const n = frames.reduce((sum, f) => sum + f.length, 0);
  const buf = Buffer.alloc(44 + n * 2);
  buf.write('RIFF', 0); buf.writeUInt32LE(36 + n * 2, 4); buf.write('WAVE', 8); buf.write('fmt ', 12);
  buf.writeUInt32LE(16, 16); buf.writeUInt16LE(1, 20); buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(rate, 24); buf.writeUInt32LE(rate * 2, 28); buf.writeUInt16LE(2, 32); buf.writeUInt16LE(16, 34);
  buf.write('data', 36); buf.writeUInt32LE(n * 2, 40);
  let at = 44;
  for (const f of frames) for (let i = 0; i < f.length; i++, at += 2) buf.writeInt16LE(f[i], at);
  return buf;
}

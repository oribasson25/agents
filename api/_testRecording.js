import crypto from 'node:crypto';
import { sql } from './_db.js';
import { jwtSecret } from './_auth.js';
import { downloadName, attachmentHeader } from './_download.js';

/**
 * The recordings of voice tests (Manual tests). The editor's voice call runs
 * in the browser, which records both sides as MP3 (mobile/call-recording.js)
 * and sends the parts as the call goes on; here they are kept, given to an
 * <audio> under a signed address, and deleted after KEEP_DAYS. A phone call's
 * recording is Twilio's (api/_twilio.js), an analyzer's is api/_analyzer.js.
 */
export const KEEP_DAYS = 30;
export const PART_BYTES = 256 * 1024;            // the browser sends about 75 KB at a time (15 seconds)
const MAX_PARTS = 300;                           // more than the hour it records
const MAX_BYTES = 25 * 1024 * 1024;
/* A recording arrives while its call is on, and a little after: never onto an old conversation. */
const OPEN_HOURS = 3;
const SEND_BYTES = 1024 * 1024;                  // at most this much in one answer to a player

const fail = (message, status, code) => Object.assign(new Error(message), { status, code });

/** The MP3 a recording's first part begins with: an MPEG audio frame. */
const isMp3 = (b) => b.length > 4 && b[0] === 0xff && (b[1] & 0xe0) === 0xe0 && (b[1] & 0x06) === 0x02;

/** The test conversation a recording may be sent for now, `{ agent_id }`, or null. */
export async function testOpenForRecording(sessionId) {
  const [row] = await sql`
    select agent_id from chat_sessions
    where id = ${sessionId} and source = 'test' and started_at > now() - ${`${OPEN_HOURS} hours`}::interval`;
  return row || null;
}

/** Keeps part `n`. Parts come in order; one that is already here is left as it is, so sending it again does no harm. */
export async function keepPart(sessionId, n, bytes) {
  if (!Number.isInteger(n) || n < 0) throw fail('part is the number of the part, from 0.', 400, 'BAD_PART');
  if (!bytes.length) throw fail('The part is empty.', 400, 'BAD_PART');
  if (n === 0 && !isMp3(bytes)) throw fail('This is not a recording of a test call.', 415, 'BAD_AUDIO');
  const [have] = await sql`select count(*)::int as parts, coalesce(sum(bytes), 0)::int as size from test_recording_parts where session_id = ${sessionId}`;
  if (n < have.parts) return { ok: true, parts: have.parts };
  if (n > have.parts) throw fail(`Part ${have.parts} comes first.`, 409, 'PART_ORDER');
  if (n >= MAX_PARTS || have.size + bytes.length > MAX_BYTES) throw fail('The recording is as long as one may be.', 413, 'TOO_LARGE');
  await sql`
    insert into test_recording_parts (session_id, n, bytes, data)
    values (${sessionId}, ${n}, ${bytes.length}, decode(${bytes.toString('base64')}, 'base64'))
    on conflict (session_id, n) do nothing`;
  return { ok: true, parts: n + 1 };
}

const expiry = (at) => new Date(new Date(at).getTime() + KEEP_DAYS * 86400_000);

function signature(sessionId, exp) {
  return crypto.createHmac('sha256', `8legs-test-recording:${jwtSecret()}`).update(`${sessionId}\n${exp}`).digest('base64url');
}
/** A signed address for a recording, for an <audio> that cannot send the sign-in. Six hours. It names how many parts there were, so what it plays does not change while more arrive. */
export function recordingUrl(sessionId, parts, now = Date.now()) {
  const exp = Math.floor(now / 1000) + 6 * 3600;
  return `/api/test-recording?${new URLSearchParams({ audio: sessionId, parts: String(parts), exp: String(exp), sig: signature(sessionId, exp) })}`;
}
export function urlAllowed(sessionId, exp, sig, now = Date.now()) {
  if (!sessionId || !/^\d{1,12}$/.test(String(exp || '')) || typeof sig !== 'string' || Number(exp) * 1000 < now) return false;
  const want = Buffer.from(signature(sessionId, Number(exp)));
  const got = Buffer.from(sig);
  return want.length === got.length && crypto.timingSafeEqual(want, got);
}

/** A test conversation's recording, `{ url, keptUntil }`, or null when it has none. Never fails: the conversation reads without it. */
export async function recordingOf(sessionId) {
  try {
    const [r] = await sql`select count(*)::int as parts, min(created_at) as at from test_recording_parts where session_id = ${sessionId}`;
    if (!r || !r.parts || expiry(r.at) < new Date()) return null;
    return { url: recordingUrl(sessionId, r.parts), keptUntil: expiry(r.at).toISOString() };
  } catch (err) {
    console.warn('[test recording] could not be read:', err.message);
    return null;
  }
}

/** Which of these conversations have a recording. */
export async function recordedAmong(sessionIds) {
  if (!sessionIds.length) return new Set();
  try {
    const rows = await sql`select session_id from test_recording_parts where n = 0 and session_id = any(${sessionIds}::text[])`;
    return new Set(rows.map((r) => r.session_id));
  } catch (err) {
    console.warn('[test recording] could not be listed:', err.message);
    return new Set();
  }
}

/** Answers a signed request for a recording: a range at a time to a player, whole to a download (?download=1&name=, api/_download.js). */
export async function sendRecording(req, res) {
  const id = String(req.query.audio || '').slice(0, 120);
  if (!urlAllowed(id, req.query.exp, req.query.sig)) return res.status(403).json({ error: 'This link has expired. Open the conversation again.' });
  const upTo = Number(req.query.parts) || MAX_PARTS;
  const parts = await sql`select n, bytes, created_at from test_recording_parts where session_id = ${id} and n < ${upTo} order by n`;
  if (!parts.length || parts[0].n !== 0 || expiry(parts[0].created_at) < new Date()) {
    return res.status(404).json({ error: `The recording is no longer kept: recordings of tests are kept for ${KEEP_DAYS} days, then only their text.` });
  }
  let size = 0;
  for (const p of parts) { p.from = size; size += p.bytes; }

  const download = req.query.download === '1';
  let start = 0;
  let end = size - 1;
  const range = !download && typeof req.headers.range === 'string' ? req.headers.range.match(/^bytes=(\d*)-(\d*)$/) : null;
  if (range) {
    if (range[1] === '' && range[2] !== '') start = Math.max(size - Number(range[2]), 0);
    else { start = Number(range[1]) || 0; if (range[2] !== '') end = Math.min(Number(range[2]), size - 1); }
    if (start >= size || start > end) { res.writeHead(416, { 'Content-Range': `bytes */${size}` }); return res.end(); }
    /* At most so much in one answer; a player asks again for the rest. */
    end = Math.min(end, start + SEND_BYTES - 1);
  }
  res.writeHead(range ? 206 : 200, {
    'Content-Type': 'audio/mpeg',
    'Accept-Ranges': 'bytes',
    'Content-Length': String(end - start + 1),
    ...(range ? { 'Content-Range': `bytes ${start}-${end}/${size}` } : {}),
    'Cache-Control': 'private, max-age=3600',
    'Content-Disposition': download ? attachmentHeader(downloadName(req.query.name, 'recording', 'mp3')) : 'inline',
    'X-Content-Type-Options': 'nosniff',
  });
  /* Sent a megabyte or so at a time, as it is read. */
  const wanted = parts.filter((p) => p.from + p.bytes > start && p.from <= end);
  for (let i = 0; i < wanted.length; i += 12) {
    const some = wanted.slice(i, i + 12);
    const rows = await sql`
      select n, encode(data, 'base64') as data from test_recording_parts
      where session_id = ${id} and n between ${some[0].n} and ${some[some.length - 1].n} order by n`;
    const from = some[0].from;
    const bytes = Buffer.concat(rows.map((r) => Buffer.from(r.data, 'base64')));
    if (!res.write(bytes.subarray(Math.max(0, start - from), end - from + 1))) await new Promise((ok) => res.once('drain', ok));
  }
  return res.end();
}

/** Deletes the recordings past their days, whole (api/cron/analyzer.js). */
export async function forgetOldRecordings() {
  const gone = await sql`
    delete from test_recording_parts where session_id in (
      select session_id from test_recording_parts
      where n = 0 and created_at < now() - ${`${KEEP_DAYS} days`}::interval limit 50)
    returning n`;
  return gone.length;
}

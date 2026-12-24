import crypto from 'node:crypto';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { checkAuthOrToken, jwtSecret } from '../_auth.js';
import { sql } from '../_db.js';
import { member, accessTo, allows, visible, isOrgAdmin } from '../_access.js';
import { STALE_SECONDS } from '../_phoneLive.js';
import { callRecord, recordingAudio, callSidOf } from '../_twilio.js';
import { accountOfCall } from '../_twilioAccounts.js';
import { downloadName, attachmentHeader } from '../_download.js';

/**
 * The organization's phone calls: the ones going on now, and the last few.
 * Only calls answered by a chatbot the member may see.
 *
 *   GET            → { calls: [{ id, number, numberId, caller, agentId, agentName, agentAvatar,
 *                                live, state, startedAt, endedAt }] }   the last 15, newest first
 *   GET ?id=<id>   → { call: { …the same, lines, events, info, callSid, twilio,
 *                              recording: { url, at } | { error } | null } }
 *                    one call: what was said so far, its log, what it ran on, how Twilio
 *                    billed it once it is over, and where its recording plays from
 *   GET ?audio=<id>&exp=&sig=   the recording itself (an MP3 of both sides), for an <audio>
 *                    element, which cannot send the sign-in: the address is signed instead,
 *                    and only ?id= hands it out, for a few hours
 *       …&download=1&name=<file name>   the same recording as a file to keep: whole, never
 *                    a redirect to Twilio, and named (api/_download.js)
 *
 * A call is live while its function keeps writing it (api/_phoneLive.js); one
 * that stopped being written for STALE_SECONDS is over, whatever it says.
 */

const AUDIO_HOURS = 6;

function audioSig(id, exp) {
  return crypto.createHmac('sha256', `8legs-call-recording:${jwtSecret()}`).update(`${id}\n${exp}`).digest('base64url');
}
export function audioUrl(id, now = Date.now()) {
  const exp = Math.floor(now / 1000) + AUDIO_HOURS * 3600;
  return `/api/phone/calls?${new URLSearchParams({ audio: id, exp: String(exp), sig: audioSig(id, exp) })}`;
}
export function audioAllowed(id, exp, sig, now = Date.now()) {
  if (!id || !/^\d{1,12}$/.test(String(exp || '')) || typeof sig !== 'string' || Number(exp) * 1000 < now) return false;
  const want = Buffer.from(audioSig(id, Number(exp)));
  const got = Buffer.from(sig);
  return want.length === got.length && crypto.timingSafeEqual(want, got);
}

function shape(r, full) {
  const fresh = r.updated_at && Date.now() - new Date(r.updated_at).getTime() < STALE_SECONDS * 1000;
  const live = r.status === 'live' && fresh;
  const out = {
    id: r.id, number: r.number, numberId: r.number_id || null, caller: r.caller,
    agentId: r.agent_id || null, agentName: r.agent_name || '', agentAvatar: r.agent_avatar || null,
    live, state: live ? r.state : 'ended',
    startedAt: r.started_at, endedAt: r.ended_at || (live ? null : r.updated_at),
  };
  if (!full) return out;
  const rec = r.recording || null;
  return {
    ...out,
    lines: Array.isArray(r.lines) ? r.lines : [],
    events: Array.isArray(r.events) ? r.events : [],
    info: r.info || null,
    callSid: r.call_sid || callSidOf(r.id) || null,
    twilio: r.twilio || null,
    recording: rec && rec.sid ? { url: audioUrl(r.id), at: Number(rec.at) || 0 } : rec && rec.error ? { error: rec.error } : null,
  };
}

/* Twilio's word on a call once it is over (its price comes a little after), kept once it is final.
   From the account the call went through: the platform's, or the organization's own. */
async function withTwilio(r) {
  const callSid = r.call_sid || callSidOf(r.id);
  const account = await accountOfCall(r);
  const over = r.status === 'ended' || Date.now() - new Date(r.updated_at).getTime() > STALE_SECONDS * 1000;
  const final = r.twilio && r.twilio.status === 'completed' && r.twilio.price !== null;
  const recent = Date.now() - new Date(r.started_at).getTime() < 7 * 86400_000;
  if (!callSid || !account || !over || final || !recent) return r;
  try {
    const t = await Promise.race([callRecord(account, callSid), new Promise((_, no) => setTimeout(() => no(new Error('slow')), 4000))]);
    if (!t) return r;
    await sql`update phone_calls set twilio = ${JSON.stringify(t)}::jsonb where id = ${r.id}`.catch(() => {});
    return { ...r, twilio: t };
  } catch {
    return r;
  }
}

/* The recording, from Twilio to the browser: where Twilio keeps it, or the bytes passed on.
   A download (?download=1) is always the bytes, whole, with a file name: a
   browser does not keep a file under its name from another site's address. */
const DOWNLOAD_MS = 280_000;
async function sendAudio(req, res) {
  const id = String(req.query.audio || '').slice(0, 120);
  if (!audioAllowed(id, req.query.exp, req.query.sig)) return res.status(403).json({ error: 'This link has expired. Open the call again.' });
  const download = req.query.download === '1';
  const [r] = await sql`select recording, twilio_account_id from phone_calls where id = ${id}`;
  const sid = r && r.recording && r.recording.sid;
  /* An organization's own account that was disconnected since: its recordings are no longer ours to fetch. */
  const account = sid ? await accountOfCall(r) : null;
  if (!sid || !account) return res.status(404).json({ error: 'This call has no recording.' });
  let up = await recordingAudio(account, sid, download
    ? { timeoutMs: DOWNLOAD_MS }
    : { range: typeof req.headers.range === 'string' ? req.headers.range : '' });
  if (up.status >= 300 && up.status < 400 && up.headers.get('location')) {
    if (!download) {
      res.setHeader('Cache-Control', 'private, max-age=60');
      return res.redirect(302, up.headers.get('location'));
    }
    up = await fetch(up.headers.get('location'), { signal: AbortSignal.timeout(DOWNLOAD_MS) });
  }
  if (!up.ok) {
    /* Twilio finishes the file a little after the call is over. */
    return res.status(404).json({ error: up.status === 404 ? 'The recording is not ready yet. It is, a minute or two after the call ends.' : `Twilio answered ${up.status}.` });
  }
  const headers = { 'Content-Type': up.headers.get('content-type') || 'audio/mpeg', 'Cache-Control': 'private, max-age=3600', 'Accept-Ranges': 'bytes' };
  for (const h of ['content-length', 'content-range']) if (up.headers.get(h)) headers[h.replace(/(^|-)\w/g, (x) => x.toUpperCase())] = up.headers.get(h);
  if (download) {
    headers['Content-Type'] = 'audio/mpeg';
    headers['Content-Disposition'] = attachmentHeader(downloadName(req.query.name, 'call recording', 'mp3'));
    delete headers['Accept-Ranges'];
  }
  res.writeHead(up.status, headers);
  if (!up.body) return res.end();
  await pipeline(Readable.fromWeb(up.body), res).catch(() => {});
}

export default async function handler(req, res) {
  if (req.method !== 'GET') return res.status(405).end();
  if (req.query && req.query.audio) {
    try { return await sendAudio(req, res); }
    catch (err) {
      console.error('[phone calls] recording:', err.message);
      if (!res.headersSent) return res.status(502).json({ error: 'The recording could not be fetched.' });
      return res.end();
    }
  }
  const user = await checkAuthOrToken(req, res);
  if (!user) return;
  const me = await member(user);
  if (!me || !me.orgId) return res.status(401).json({ error: 'unauthorized' });
  res.setHeader('Cache-Control', 'no-store');

  try {
    const id = typeof req.query.id === 'string' ? req.query.id.slice(0, 120) : '';
    if (id) {
      const [r] = await sql`
        select c.*, a.data->>'name' as agent_name, a.data->'avatar' as agent_avatar
        from phone_calls c left join agents a on a.id = c.agent_id
        where c.id = ${id} and c.org_id = ${me.orgId}
      `;
      if (!r) return res.status(404).json({ error: 'No such call.' });
      if (r.agent_id) {
        const { level } = await accessTo(user, 'agent', r.agent_id, me).catch(() => ({ level: 'none' }));
        if (!allows(level, 'view')) return res.status(404).json({ error: 'No such call.' });
      } else if (!me.isPlatformAdmin && !isOrgAdmin(me)) {
        return res.status(404).json({ error: 'No such call.' });
      }
      return res.json({ call: shape(await withTwilio(r), true) });
    }
    const rows = await sql`
      select c.id, c.number, c.number_id, c.caller, c.agent_id, c.status, c.state, c.started_at, c.updated_at, c.ended_at, c.org_id,
             a.data->>'name' as agent_name, a.data->'avatar' as agent_avatar
      from phone_calls c left join agents a on a.id = c.agent_id
      where c.org_id = ${me.orgId}
      order by c.started_at desc
      limit 15
    `;
    /* Calls of chatbots this member may see; one whose chatbot was deleted, for the admin only. */
    const seen = await visible(me, 'agent', rows.filter((r) => r.agent_id), (r) => r.org_id, (r) => r.agent_id);
    const ok = new Set(seen.map(({ row }) => row.id));
    const admin = me.isPlatformAdmin || isOrgAdmin(me);
    return res.json({ calls: rows.filter((r) => ok.has(r.id) || (!r.agent_id && admin)).map((r) => shape(r, false)) });
  } catch (err) {
    console.error('[phone calls] error:', err.message);
    return res.status(500).json({ error: 'Something went wrong. Please try again.' });
  }
}

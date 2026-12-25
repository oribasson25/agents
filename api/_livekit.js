import crypto from 'crypto';

/**
 * LiveKit, the media server meetings run on (api/_meetings.js). A meeting's
 * video and sound go between the people's browsers through LiveKit; nothing
 * of it passes through 8Legs. What 8Legs does is decide who may come in: a
 * browser gets a room token from us only once the meeting's host let that
 * person in, and the token names one room and one person.
 *
 * Where it is: the project the platform admin pasted in Admin › Platform
 * (platform_billing, the secret sealed), else LIVEKIT_URL
 * (wss://<project>.livekit.cloud, or ws://localhost:7880 for
 * `livekit-server --dev`), LIVEKIT_API_KEY and LIVEKIT_API_SECRET. No SDK: a
 * token is a JWT signed with the secret (HS256), and the room service is
 * Twirp, JSON over HTTP, called with a token of its own.
 *
 * The free plan's minutes are the whole platform's, so the minutes every
 * meeting used are counted on our side (api/_meetings.js minutesThisMonth).
 */

/** `{ url, key, secret, http }` from what was stored (or the environment's LIVEKIT_*), or null. */
export function livekitConfig(stored = null, env = process.env) {
  const pick = stored && stored.url && stored.key && stored.secret
    ? stored
    : { url: env.LIVEKIT_URL, key: env.LIVEKIT_API_KEY, secret: env.LIVEKIT_API_SECRET };
  const url = String(pick.url || '').trim().replace(/\/$/, '');
  const key = String(pick.key || '').trim();
  const secret = String(pick.secret || '').trim();
  if (!url || !key || !secret || !/^wss?:\/\/[^/\s]+$/.test(url)) return null;
  return { url, key, secret, http: url.replace(/^ws/, 'http') };
}

/** What the meeting page may connect to: the project's host, and LiveKit Cloud's regional hosts beside it. */
export function livekitHosts(cfg) {
  if (!cfg) return [];
  const host = new URL(cfg.http).host;
  if (/\.livekit\.cloud$/i.test(host)) return ['wss://*.livekit.cloud', 'https://*.livekit.cloud'];
  return [cfg.url, cfg.http];
}

const b64url = (buf) => Buffer.from(buf).toString('base64').replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');

/** A JWT signed with the API secret, as LiveKit reads it. */
export function signToken(cfg, claims, seconds = 300, now = Date.now()) {
  const iat = Math.floor(now / 1000);
  const body = { iss: cfg.key, nbf: iat - 5, iat, exp: iat + seconds, ...claims };
  const head = b64url(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const pay = b64url(JSON.stringify(body));
  const sig = b64url(crypto.createHmac('sha256', cfg.secret).update(`${head}.${pay}`).digest());
  return `${head}.${pay}.${sig}`;
}

/** Reads a JWT LiveKit signed (a webhook's), or null when it is not ours or is out of date. */
export function readToken(cfg, token, now = Date.now()) {
  const parts = String(token || '').replace(/^Bearer\s+/i, '').split('.');
  if (parts.length !== 3) return null;
  const want = b64url(crypto.createHmac('sha256', cfg.secret).update(`${parts[0]}.${parts[1]}`).digest());
  const a = Buffer.from(want);
  const b = Buffer.from(parts[2]);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  let claims;
  try { claims = JSON.parse(Buffer.from(parts[1].replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8')); } catch { return null; }
  const t = Math.floor(now / 1000);
  if (claims.iss !== cfg.key) return null;
  if (claims.exp && t > claims.exp + 30) return null;
  if (claims.nbf && t < claims.nbf - 30) return null;
  return claims;
}

/**
 * The token a person joins a room with. It is good for joining for a few
 * minutes; once in, LiveKit renews it by itself, so a dropped connection
 * comes back. What it may do: publish its camera, microphone and screen,
 * hear and see everyone, and send data (the meeting's lines); never manage
 * the room, which only our API does.
 */
export function joinToken(cfg, { room, identity, name, metadata = '', canPublish = true, seconds = 300, now = Date.now() }) {
  return signToken(cfg, {
    sub: identity,
    name: String(name || '').slice(0, 80),
    metadata: String(metadata || '').slice(0, 2000),
    video: {
      room, roomJoin: true, canSubscribe: true, canPublish, canPublishData: true,
      canPublishSources: ['camera', 'microphone', 'screen_share', 'screen_share_audio'],
      canUpdateOwnMetadata: false,
    },
  }, seconds, now);
}

/* A token for the room service: create and delete rooms, and manage the people in one. */
function serviceToken(cfg, room) {
  return signToken(cfg, { video: { roomCreate: true, roomList: true, ...(room ? { room, roomAdmin: true } : {}) } }, 60);
}

async function twirp(cfg, method, body, { room = null, fetchImpl = fetch } = {}) {
  const r = await fetchImpl(`${cfg.http}/twirp/livekit.RoomService/${method}`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${serviceToken(cfg, room)}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const text = await r.text();
  let d = {};
  try { d = text ? JSON.parse(text) : {}; } catch { d = { msg: text.slice(0, 200) }; }
  if (!r.ok) {
    const err = new Error(`LiveKit ${method}: ${d.msg || d.message || `HTTP ${r.status}`}`);
    err.status = r.status;
    err.code = d.code || 'LIVEKIT';
    throw err;
  }
  return d;
}

/**
 * Whether LiveKit takes these keys: `{ ok, why }`. Lists the rooms, which
 * needs a key and secret of the project at that address.
 */
export async function checkLivekit(cfg, { fetchImpl = fetch } = {}) {
  if (!cfg) return { ok: false, why: 'the address must start with wss:// and the key and secret are both needed' };
  try {
    await twirp(cfg, 'ListRooms', {}, { fetchImpl });
    return { ok: true };
  } catch (err) {
    if (err.status === 401 || err.status === 403) return { ok: false, why: 'the key or the secret is not right' };
    return { ok: false, why: err.message || 'it did not answer' };
  }
}

/**
 * Makes the room before anyone joins, so its limits hold from the first
 * person: at most `max` people, and it closes by itself a while after the
 * last one leaves.
 */
export function createRoom(cfg, { room, max, emptySeconds = 300, metadata = '' }, opts) {
  return twirp(cfg, 'CreateRoom', { name: room, max_participants: max, empty_timeout: emptySeconds, departure_timeout: 60, metadata }, opts);
}

/** Closes the room: everyone in it is disconnected. A room that is not there is not an error. */
export async function deleteRoom(cfg, room, opts) {
  try { return await twirp(cfg, 'DeleteRoom', { room }, opts); } catch (err) {
    if (err.status === 404 || err.code === 'not_found') return {};
    throw err;
  }
}

/** Takes one person out of the room now. Not being in it is not an error. */
export async function removeParticipant(cfg, room, identity, opts = {}) {
  try { return await twirp(cfg, 'RemoveParticipant', { room, identity }, { ...opts, room }); } catch (err) {
    if (err.status === 404 || err.code === 'not_found') return {};
    throw err;
  }
}

/** Who is in the room now: [{ identity, name, joinedAt }]. */
export async function listParticipants(cfg, room, opts = {}) {
  try {
    const d = await twirp(cfg, 'ListParticipants', { room }, { ...opts, room });
    return (d.participants || []).map((p) => ({ identity: p.identity, name: p.name || '', joinedAt: Number(p.joined_at || p.joinedAt || 0) }));
  } catch (err) {
    if (err.status === 404 || err.code === 'not_found') return [];
    throw err;
  }
}

/**
 * Sends the people in the room a message (JSON), all of them or the ones
 * named: someone is knocking, the meeting is about to end.
 */
export function sendData(cfg, room, message, { to = [], topic = 'meeting', ...opts } = {}) {
  const data = Buffer.from(JSON.stringify(message)).toString('base64');
  return twirp(cfg, 'SendData', { room, data, kind: 'RELIABLE', destination_identities: to, topic }, { ...opts, room });
}

/**
 * A webhook from LiveKit, checked: its Authorization header is a token of
 * ours whose `sha256` is the body's. Returns the event, or null.
 */
export function readWebhook(cfg, rawBody, authorization, now = Date.now()) {
  const claims = readToken(cfg, authorization, now);
  if (!claims || !claims.sha256) return null;
  const hash = crypto.createHash('sha256').update(rawBody).digest('base64');
  const a = Buffer.from(hash);
  const b = Buffer.from(String(claims.sha256));
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try { return JSON.parse(Buffer.from(rawBody).toString('utf8')); } catch { return null; }
}

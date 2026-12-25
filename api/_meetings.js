import crypto from 'node:crypto';
import { sql } from './_db.js';
import { jwtSecret } from './_auth.js';
import { isOrgAdmin } from './_access.js';
import { platformLivekit, llmFetch, replyText, voiceReady } from './_llm.js';
import { getUserSettings, resolveApiConfig } from './_settings.js';
import { transcribe, speak, VOICE_DEFAULTS } from './_voice.js';
import { downloadName, attachmentHeader } from './_download.js';
import {
  livekitConfig, createRoom, deleteRoom, removeParticipant, sendData, joinToken,
} from './_livekit.js';

/**
 * Meetings: the organization's own video meetings, on LiveKit (api/_livekit.js).
 *
 * Someone in the organization makes a meeting and shares its link (/m/<code>).
 * Anyone who opens it types their name and asks to come in; the meeting's
 * host lets each one in, or not. Members of the organization ask like anyone
 * else. Only once let in does a browser get a room token, which names the
 * room and the person. Up to MAX_PEOPLE at once, up to MAX_MINUTES from the
 * moment the host opened it; then it ends for everyone.
 *
 * What the models do is each a switch of the meeting's (settings), and off it
 * costs nothing:
 *   transcribe  every sentence is written down (speech to text), with who said it
 *   translate   each person may hear anyone else translated into their language,
 *               in a woman's or a man's voice, or read it as captions
 *   summary     at the end, a summary, decisions, tasks and open questions
 *   record      the host's browser records the sound as MP3 (no model; free)
 * Speech, translation and voices are paid with the organization's 8Legs
 * tokens, like voice calls, charged to the meeting (item 'meeting'). A
 * guest's speech is the host's organization's.
 *
 * Each browser cuts its own microphone into sentences and sends one only when
 * something needs it (mobile/meeting.js): the transcript, or someone who
 * listens to that person translated. Each listener asks for the sentences of
 * the people they chose, in the language and voice they chose (translateLine);
 * a translation is made once per language and voice, and kept.
 *
 * LiveKit's free plan has 5,000 minutes a month for the whole platform (a
 * minute is one person connected for one minute). The minutes are counted
 * here, from when each person joined to when they were last seen, and no new
 * meeting opens once they come near the cap the platform admin set.
 */

export const MAX_PEOPLE = 8;
export const MAX_MINUTES = 60;
export const WARN_MINUTES = 55;
export const LANGUAGES = ['he', 'en', 'ar', 'ru', 'es'];
export const LANGUAGE_NAMES = { he: 'Hebrew', en: 'English', ar: 'Arabic', ru: 'Russian', es: 'Spanish' };
export const DEFAULT_SETTINGS = { transcribe: true, translate: true, summary: true, record: false, language: 'he' };
/* New meetings stop at this share of the month's minutes, so the ones on now can finish. */
export const MINUTES_STOP_AT = 0.95;
/* Someone not seen for this long is no longer in the meeting. */
const HERE_SECONDS = 45;
/* A meeting nobody has been in for this long is over. */
const IDLE_MINUTES = 5;
const MAX_WAITING = 30;
export const KEEP_DAYS = 30;
export const PART_BYTES = 256 * 1024;
const MAX_PARTS = 400;
const MAX_BYTES = 40 * 1024 * 1024;
const SEND_BYTES = 1024 * 1024;
/* Translation: fast, good in Hebrew and Arabic, and no reasoning. */
export const TRANSLATE_MODEL = VOICE_DEFAULTS.model;
const MAX_LINE_CHARS = 1500;

const fail = (message, status, code) => Object.assign(new Error(message), { status, code });

/* ─────────────────── settings, codes, ids ─────────────────── */

/** A meeting's switches, from what was sent (`base` for what was not). A summary needs the transcript. */
export function cleanSettings(raw, base = DEFAULT_SETTINGS) {
  const s = raw && typeof raw === 'object' ? raw : {};
  const on = (k) => (s[k] === undefined ? !!base[k] : s[k] === true);
  const out = {
    transcribe: on('transcribe'),
    translate: on('translate'),
    summary: on('summary'),
    record: on('record'),
    language: LANGUAGES.includes(s.language) ? s.language : (LANGUAGES.includes(base.language) ? base.language : 'he'),
  };
  if (!out.transcribe) out.summary = false;
  return out;
}

/** Whether a meeting spends tokens on anything at all. */
export const usesModels = (settings) => !!(settings.transcribe || settings.translate || settings.summary);

const ALPHA = 'abcdefghjkmnpqrstuvwxyz';
/** A link's code, abc-defg-hij: 23^10 of them, and asking to join is rate limited. */
export function newCode() {
  const r = crypto.randomBytes(10);
  let s = '';
  for (let i = 0; i < 10; i++) s += ALPHA[r[i] % ALPHA.length];
  return `${s.slice(0, 3)}-${s.slice(3, 7)}-${s.slice(7)}`;
}
export const isCode = (c) => typeof c === 'string' && /^[a-z]{3}-[a-z]{4}-[a-z]{3}$/.test(c);
const newId = (prefix) => `${prefix}_${crypto.randomBytes(12).toString('base64url')}`;
/** The LiveKit room of a meeting. */
export const roomOf = (m) => m.id;

const iso = (t) => (t ? new Date(t).toISOString() : null);
export const endsAtOf = (m) => (m.started_at ? new Date(new Date(m.started_at).getTime() + MAX_MINUTES * 60_000) : null);
const settingsOf = (m) => cleanSettings(m.settings || {});

/** A meeting as the screens and tools read it. */
export function shapeMeeting(m, { base = '' } = {}) {
  return {
    id: m.id,
    code: m.code,
    link: `${base}/m/${m.code}`,
    title: m.title || '',
    status: m.status,
    settings: settingsOf(m),
    startsAt: iso(m.starts_at),
    startedAt: iso(m.started_at),
    endedAt: iso(m.ended_at),
    endsAt: iso(endsAtOf(m)),
    locked: !!m.locked,
    hostUserId: m.host_user_id || null,
    hostName: m.host_name || undefined,
    people: m.people === undefined ? undefined : Number(m.people),
    minutes: m.seconds === undefined ? undefined : Math.round(Number(m.seconds || 0) / 60),
    summaryStatus: m.summary_status || '',
    summary: m.summary || null,
    createdAt: iso(m.created_at),
  };
}

/* ─────────────────── LiveKit and the month's minutes ─────────────────── */

/** The platform's LiveKit project, or null when there is none yet. */
export async function livekit() {
  return livekitConfig(await platformLivekit().catch(() => null));
}

/** People-minutes every meeting used this month (UTC), the whole platform's. */
export async function minutesThisMonth() {
  const [r] = await sql`
    select coalesce(sum(extract(epoch from (coalesce(left_at, seen_at, joined_at) - joined_at))), 0)::float as s
    from meeting_people where joined_at >= date_trunc('month', now())`;
  return Math.round(Number((r && r.s) || 0) / 60);
}

/** `{ used, cap, stopAt, open }`: whether a new meeting may open now. */
export async function minutesState() {
  const [used, lk] = await Promise.all([minutesThisMonth(), platformLivekit().catch(() => null)]);
  const cap = lk && Number.isFinite(lk.minutesCap) ? lk.minutesCap : 5000;
  const stopAt = Math.floor(cap * MINUTES_STOP_AT);
  return { used, cap, stopAt, open: used < stopAt };
}

/* ─────────────────── who may run a meeting ─────────────────── */

/** The meeting's host, and the organization's admins, run it from the app. */
export const mayRun = (me, m) => !!me && !!m && (me.isPlatformAdmin || m.host_user_id === me.userId || (isOrgAdmin(me) && m.org_id === me.orgId));

async function meetingFor(me, id) {
  if (typeof id !== 'string' || !id || id.length > 80) throw fail('No such meeting.', 404, 'NOT_FOUND');
  const [m] = await sql`select * from meetings where id = ${id}`;
  if (!m || (m.org_id !== me.orgId && !me.isPlatformAdmin) || !mayRun(me, m)) throw fail('No such meeting.', 404, 'NOT_FOUND');
  return m;
}

/* ─────────────────── the app's side ─────────────────── */

/** The meetings someone sees: their own, and every one of the organization for its admin. */
export async function listMeetings(me, { base = '', limit = 100 } = {}) {
  const all = isOrgAdmin(me);
  const rows = await sql`
    select m.*, u.username as host_name,
           (select count(*) from meeting_people p where p.meeting_id = m.id and p.joined_at is not null) as people,
           (select coalesce(sum(extract(epoch from (coalesce(p.left_at, p.seen_at, p.joined_at) - p.joined_at))), 0)
              from meeting_people p where p.meeting_id = m.id and p.joined_at is not null) as seconds
    from meetings m left join users u on u.id = m.host_user_id
    where m.org_id = ${me.orgId} and (${all} or m.host_user_id = ${me.userId})
    order by case m.status when 'live' then 0 when 'scheduled' then 1 else 2 end,
             coalesce(m.starts_at, m.created_at) desc
    limit ${Math.min(Math.max(Number(limit) || 100, 1), 300)}`;
  return rows.map((m) => shapeMeeting(m, { base }));
}

/** One meeting: who came, what was said, the recording and what it cost. */
export async function getMeeting(me, id, { base = '' } = {}) {
  const m = await meetingFor(me, id);
  const [people, lines, rec, [cost], [host]] = await Promise.all([
    sql`select id, kind, name, language, state, knocked_at, admitted_at, joined_at, left_at, seen_at from meeting_people where meeting_id = ${m.id} order by knocked_at`,
    sql`select id, person_id, name, at_ms, lang, text, translations from meeting_lines where meeting_id = ${m.id} order by id limit 5000`,
    recordingOf(m.id),
    sql`select coalesce(sum(coalesce(charged_usd, cost_usd)), 0)::float as usd, count(*)::int as calls from llm_usage where item_type = 'meeting' and item_id = ${m.id}`.catch(() => [{ usd: 0, calls: 0 }]),
    sql`select username from users where id = ${m.host_user_id || ''}`,
  ]);
  const seconds = (p) => (p.joined_at ? Math.max(0, (new Date(p.left_at || p.seen_at || p.joined_at) - new Date(p.joined_at)) / 1000) : 0);
  return {
    meeting: shapeMeeting({ ...m, host_name: host ? host.username : undefined }, { base }),
    people: people.map((p) => ({
      id: p.id, kind: p.kind, name: p.name, language: p.language, state: p.state,
      knockedAt: iso(p.knocked_at), joinedAt: iso(p.joined_at), leftAt: iso(p.left_at || (m.status === 'ended' ? p.seen_at : null)),
      minutes: Math.round(seconds(p) / 60),
    })),
    lines: lines.map((l) => ({ id: Number(l.id), person: l.person_id, name: l.name, atMs: l.at_ms, lang: l.lang, text: l.text, translations: l.translations || {} })),
    recording: rec,
    cost: { usd: Math.round(Number((cost && cost.usd) || 0) * 10000) / 10000, calls: (cost && cost.calls) || 0 },
    minutes: Math.round(people.reduce((n, p) => n + seconds(p), 0) / 60),
  };
}

function cleanTitle(t) {
  return String(t || '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 120);
}
function cleanWhen(t) {
  if (t === null || t === '') return null;
  const d = new Date(t);
  return Number.isFinite(d.getTime()) ? d : undefined;
}

/**
 * Makes a meeting (no id) or changes one. `{ title, startsAt, settings }`;
 * what is left out stays as it is. A meeting that ended cannot change; one
 * that is on hears its new switches at once.
 */
export async function saveMeeting(me, input, { base = '' } = {}) {
  const b = input && typeof input === 'object' ? input : {};
  if (!b.id) {
    const title = cleanTitle(b.title) || 'Meeting';
    const settings = cleanSettings(b.settings);
    const startsAt = cleanWhen(b.startsAt);
    for (let tries = 0; tries < 4; tries++) {
      try {
        const [m] = await sql`
          insert into meetings (id, org_id, host_user_id, code, title, settings, starts_at)
          values (${newId('mt')}, ${me.orgId}, ${me.userId}, ${newCode()}, ${title}, ${JSON.stringify(settings)}::jsonb, ${startsAt || null})
          returning *`;
        return shapeMeeting(m, { base });
      } catch (err) {
        if (err.code !== '23505') throw err;   // a code taken already: draw another
      }
    }
    throw fail('Could not make a link for the meeting. Try again.', 500, 'NO_CODE');
  }
  const m = await meetingFor(me, String(b.id));
  if (m.status === 'ended') throw fail('This meeting has ended. Make a new one.', 409, 'ENDED');
  const title = b.title === undefined ? m.title : (cleanTitle(b.title) || m.title);
  const settings = b.settings === undefined ? settingsOf(m) : cleanSettings(b.settings, settingsOf(m));
  const when = b.startsAt === undefined ? undefined : cleanWhen(b.startsAt);
  const startsAt = when === undefined ? m.starts_at : when;
  const locked = b.locked === undefined ? m.locked : b.locked === true;
  const [saved] = await sql`
    update meetings set title = ${title}, settings = ${JSON.stringify(settings)}::jsonb, starts_at = ${startsAt || null},
           locked = ${locked}, updated_at = now()
    where id = ${m.id} returning *`;
  if (saved.status === 'live') await tellRoom(saved, { t: 'settings', settings, locked: saved.locked });
  return shapeMeeting(saved, { base });
}

/** Deletes a meeting with everything of it; one that is on ends first. */
export async function deleteMeeting(me, id) {
  const m = await meetingFor(me, id);
  if (m.status === 'live') await closeMeeting(m, { why: 'deleted', summarize: false });
  await sql`delete from meetings where id = ${m.id}`;
  return { id: m.id, title: m.title };
}

/** Ends a meeting from the app. */
export async function endMeetingFor(me, id) {
  const m = await meetingFor(me, id);
  if (m.status === 'ended') return m;
  return (await closeMeeting(m, { why: 'host' })) || m;
}

/** Makes the summary again (it failed, or the transcript is fuller now): it is written after the answer. */
export async function resummarize(me, id) {
  const m = await meetingFor(me, id);
  if (m.status !== 'ended') throw fail('The summary is made when the meeting ends.', 409, 'NOT_ENDED');
  if (m.summary_status === 'working') return m;
  const [x] = await sql`update meetings set summary_status = 'pending', updated_at = now() where id = ${m.id} returning *`;
  await summarizeLater(m.id);
  return x;
}

/* ─────────────────── the host's pass ─────────────────── */

/*
 * The app hands the host a pass in the link's #fragment (never sent to a
 * server, so never logged): with it the meeting page lets them straight in,
 * as its host, on this device. Ten minutes.
 */
const passKey = () => crypto.createHash('sha256').update(`${jwtSecret()}:meeting-pass`).digest();
const b64u = (v) => Buffer.from(v).toString('base64url');

export async function hostPass(me, id) {
  const m = await meetingFor(me, id);
  if (m.status === 'ended') throw fail('This meeting has ended. Make a new one.', 409, 'ENDED');
  return { code: m.code, pass: signPass({ meetingId: m.id, userId: me.userId, name: me.username }) };
}

export function signPass({ meetingId, userId, name }, now = Date.now()) {
  const body = b64u(JSON.stringify({ m: meetingId, u: userId, n: String(name || '').slice(0, 60), e: now + 10 * 60_000 }));
  return `${body}.${b64u(crypto.createHmac('sha256', passKey()).update(body).digest())}`;
}

export function readPass(token, now = Date.now()) {
  if (typeof token !== 'string' || token.length > 600) return null;
  const [body, sig] = token.split('.');
  if (!body || !sig) return null;
  const want = crypto.createHmac('sha256', passKey()).update(body).digest();
  let got;
  try { got = Buffer.from(sig, 'base64url'); } catch { return null; }
  if (got.length !== want.length || !crypto.timingSafeEqual(got, want)) return null;
  try {
    const d = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
    if (typeof d.m !== 'string' || typeof d.u !== 'string' || !Number.isFinite(d.e) || d.e < now) return null;
    return { meetingId: d.m, userId: d.u, name: d.n || '' };
  } catch { return null; }
}

/* ─────────────────── the meeting page's side ─────────────────── */

export async function meetingByCode(code) {
  if (!isCode(code)) return null;
  const [m] = await sql`select * from meetings where code = ${code}`;
  return m || null;
}

const hashKey = (k) => crypto.createHash('sha256').update(String(k)).digest('hex');
/** A device's key: random, made by the browser, kept in its storage for this meeting. */
export const goodKey = (k) => typeof k === 'string' && /^[A-Za-z0-9_-]{32,128}$/.test(k);

/** The person a page speaks for, when its key is theirs. */
export async function personOf(m, personId, key) {
  if (!goodKey(key) || typeof personId !== 'string' || personId.length > 60) return null;
  const [p] = await sql`select * from meeting_people where id = ${personId} and meeting_id = ${m.id}`;
  if (!p || !p.key_hash) return null;
  const a = Buffer.from(p.key_hash, 'hex');
  const b = Buffer.from(hashKey(key), 'hex');
  return a.length === b.length && crypto.timingSafeEqual(a, b) ? p : null;
}

export function cleanName(n) {
  return String(n || '').replace(/[\u0000-\u001f\u007f<>]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 40);
}
const cleanLang = (l, fallback) => (LANGUAGES.includes(l) ? l : fallback);

/**
 * Someone asks to come in. With the host's pass they are in at once, as its
 * host; with a key the meeting knows (they were here before, on this device)
 * they come back without asking again, unless they were taken out; anyone
 * else waits for the host. Returns the person.
 */
export async function knock(m, { name, lang, key, personId, pass }) {
  if (m.status === 'ended') throw fail('This meeting has ended.', 410, 'ENDED');
  if (!goodKey(key)) throw fail('The page sent no key.', 400, 'BAD_KEY');
  const language = cleanLang(lang, settingsOf(m).language);
  const passOf = pass ? readPass(pass) : null;
  if (pass && (!passOf || passOf.meetingId !== m.id)) throw fail('This host link has expired. Open the meeting again from 8Legs.', 401, 'BAD_PASS');

  if (passOf) {
    const shown = cleanName(name) || cleanName(passOf.name) || 'Host';
    const [had] = await sql`select id from meeting_people where meeting_id = ${m.id} and kind = 'host' and user_id = ${passOf.userId} order by knocked_at limit 1`;
    if (had) {
      const [p] = await sql`
        update meeting_people set name = ${shown}, language = ${language}, key_hash = ${hashKey(key)}, state = 'admitted',
               admitted_at = coalesce(admitted_at, now()), left_at = null, seen_at = now()
        where id = ${had.id} returning *`;
      return p;
    }
    const [p] = await sql`
      insert into meeting_people (id, meeting_id, kind, user_id, name, language, state, key_hash, admitted_at, seen_at)
      values (${newId('mp')}, ${m.id}, 'host', ${passOf.userId}, ${shown}, ${language}, 'admitted', ${hashKey(key)}, now(), now())
      returning *`;
    return p;
  }

  const known = personId ? await personOf(m, personId, key) : null;
  if (known) {
    if (known.state === 'removed') throw fail('The host took you out of this meeting.', 403, 'REMOVED');
    const shown = cleanName(name) || known.name;
    if (known.state === 'admitted' || known.state === 'left') {
      if (known.state === 'left' && !(await roomForOneMore(m, known.id))) throw fail(`The meeting is full: up to ${MAX_PEOPLE} people.`, 409, 'FULL');
      const [p] = await sql`update meeting_people set state = 'admitted', name = ${shown}, language = ${language}, left_at = null, seen_at = now() where id = ${known.id} returning *`;
      return p;
    }
    if (m.locked) throw fail('The host locked the meeting: no one new can come in.', 423, 'LOCKED');
    /* Knocking still, or asking again after a no. */
    const [p] = await sql`
      update meeting_people set state = 'knocking', name = ${shown}, language = ${language}, seen_at = now(),
             knocked_at = case when state = 'denied' then now() else knocked_at end
      where id = ${known.id} returning *`;
    if (known.state === 'denied') await tellHosts(m, { t: 'knock', id: p.id, name: p.name });
    return p;
  }

  if (m.locked) throw fail('The host locked the meeting: no one new can come in.', 423, 'LOCKED');
  const shown = cleanName(name);
  if (!shown) throw fail('Type your name.', 400, 'NO_NAME');
  const [{ n }] = await sql`select count(*)::int as n from meeting_people where meeting_id = ${m.id} and state = 'knocking' and seen_at > now() - interval '1 minute'`;
  if (n >= MAX_WAITING) throw fail('Too many people are waiting to come in. Try again in a minute.', 429, 'BUSY');
  const [p] = await sql`
    insert into meeting_people (id, meeting_id, kind, name, language, state, key_hash, seen_at)
    values (${newId('mp')}, ${m.id}, 'guest', ${shown}, ${language}, 'knocking', ${hashKey(key)}, now())
    returning *`;
  await tellHosts(m, { t: 'knock', id: p.id, name: p.name });
  return p;
}

/** Whether one more can come in: those in the room, and those let in a moment ago who are on their way. */
async function roomForOneMore(m, exceptId = '') {
  const [{ n }] = await sql`
    select count(*)::int as n from meeting_people
    where meeting_id = ${m.id} and state = 'admitted' and id <> ${exceptId}
      and (seen_at > now() - ${`${HERE_SECONDS} seconds`}::interval or admitted_at > now() - interval '2 minutes')`;
  return n < MAX_PEOPLE;
}

/**
 * What a waiting or admitted page learns when it asks: its state, and once
 * it is in, the room's address and a token for it. The host's first visit
 * opens the room.
 */
export async function passFor(m, p) {
  await sql`update meeting_people set seen_at = now() where id = ${p.id}`;
  if (m.status === 'ended') return { state: 'ended' };
  if (p.state !== 'admitted') return { state: p.state, started: m.status === 'live' };
  const cfg = await livekit();
  if (!cfg) throw fail('Meetings are not set up on this platform yet.', 503, 'NO_LIVEKIT');
  let meeting = m;
  if (m.status !== 'live') {
    if (p.kind !== 'host') return { state: 'knocking', started: false };
    meeting = await openRoom(m, cfg);
  }
  if (overTime(meeting)) {
    await closeMeeting(meeting, { why: 'time' });
    return { state: 'ended' };
  }
  return {
    state: 'admitted',
    url: cfg.url,
    token: joinToken(cfg, {
      room: roomOf(meeting), identity: p.id, name: p.name,
      metadata: JSON.stringify({ kind: p.kind, lang: p.language }), seconds: 600,
    }),
    me: { id: p.id, name: p.name, kind: p.kind, lang: p.language },
    meeting: pageMeeting(meeting),
    recParts: p.kind === 'host' ? await recordedParts(meeting.id) : undefined,
  };
}

/** What every page knows of the meeting. */
export function pageMeeting(m) {
  return {
    title: m.title || '',
    status: m.status,
    settings: settingsOf(m),
    startedAt: iso(m.started_at),
    endsAt: iso(endsAtOf(m)),
    warnAt: m.started_at ? new Date(new Date(m.started_at).getTime() + WARN_MINUTES * 60_000).toISOString() : null,
    locked: !!m.locked,
    maxPeople: MAX_PEOPLE,
  };
}

const overTime = (m) => m.status === 'live' && m.started_at && Date.now() > endsAtOf(m).getTime() + 15_000;

async function openRoom(m, cfg) {
  const minutes = await minutesState();
  if (!minutes.open) throw fail(`No new meetings can start this month: the platform has used ${minutes.used} of its ${minutes.cap} meeting minutes. They start again on the 1st.`, 429, 'MINUTES_USED');
  await createRoom(cfg, { room: roomOf(m), max: MAX_PEOPLE, emptySeconds: IDLE_MINUTES * 60 });
  const [opened] = await sql`
    update meetings set status = 'live', started_at = coalesce(started_at, now()), updated_at = now()
    where id = ${m.id} and status <> 'ended' returning *`;
  if (!opened) throw fail('This meeting has ended.', 410, 'ENDED');
  return opened;
}

/**
 * A page that is in the meeting says so, every few seconds: when they were
 * last seen is how their minutes are counted. Answers what changed: the
 * meeting, the people in it, and for a host who is waiting at the door.
 */
export async function beat(m, p, { here = true } = {}) {
  if (m.status === 'live' && overTime(m)) {
    await closeMeeting(m, { why: 'time' });
    return { status: 'ended' };
  }
  if (p.state === 'admitted' && here && m.status === 'live') {
    await sql`update meeting_people set seen_at = now(), joined_at = coalesce(joined_at, now()) where id = ${p.id}`;
  } else {
    await sql`update meeting_people set seen_at = now() where id = ${p.id}`;
  }
  if (p.state !== 'admitted') return { status: m.status, state: p.state };
  const people = await sql`
    select id, kind, name, language, state, seen_at, joined_at from meeting_people
    where meeting_id = ${m.id} and (state = 'admitted' or (state = 'knocking' and seen_at > now() - interval '30 seconds'))
    order by knocked_at`;
  const live = (x) => x.state === 'admitted' && x.joined_at && x.seen_at && Date.now() - new Date(x.seen_at).getTime() < HERE_SECONDS * 1000;
  return {
    status: m.status,
    state: p.state,
    meeting: pageMeeting(m),
    people: people.filter((x) => x.state === 'admitted').map((x) => ({ id: x.id, name: x.name, kind: x.kind, lang: x.language, here: live(x) })),
    waiting: p.kind === 'host' ? people.filter((x) => x.state === 'knocking').map((x) => ({ id: x.id, name: x.name, lang: x.language })) : undefined,
  };
}

/** The host lets someone in, or does not, or takes them out. */
export async function decide(m, host, { who, op }) {
  if (host.kind !== 'host' || host.state !== 'admitted') throw fail('Only the host can do that.', 403, 'NOT_HOST');
  if (m.status === 'ended') throw fail('This meeting has ended.', 410, 'ENDED');
  const [p] = await sql`select * from meeting_people where id = ${String(who || '')} and meeting_id = ${m.id}`;
  if (!p) throw fail('That person is not here.', 404, 'NOT_FOUND');
  if (p.kind === 'host' && op === 'remove') throw fail('A host cannot be taken out.', 409, 'HOST');
  if (op === 'admit') {
    if (p.state === 'admitted') return p;
    if (!(await roomForOneMore(m))) throw fail(`The meeting is full: up to ${MAX_PEOPLE} people.`, 409, 'FULL');
    const [x] = await sql`update meeting_people set state = 'admitted', admitted_at = now(), left_at = null where id = ${p.id} and state in ('knocking', 'denied') returning *`;
    return x || p;
  }
  if (op === 'deny') {
    const [x] = await sql`update meeting_people set state = 'denied' where id = ${p.id} and state = 'knocking' returning *`;
    return x || p;
  }
  if (op === 'remove') {
    const [x] = await sql`update meeting_people set state = 'removed', left_at = coalesce(left_at, now()) where id = ${p.id} returning *`;
    const cfg = await livekit();
    if (cfg && m.status === 'live') await removeParticipant(cfg, roomOf(m), p.id).catch((err) => console.warn('[meetings] remove:', err.message));
    await tellRoom(m, { t: 'people' });
    return x;
  }
  throw fail('op is admit, deny or remove.', 400, 'BAD_OP');
}

/** The host locks the door (no one new may ask), or opens it. */
export async function lock(m, host, on) {
  if (host.kind !== 'host') throw fail('Only the host can do that.', 403, 'NOT_HOST');
  const [x] = await sql`update meetings set locked = ${on === true}, updated_at = now() where id = ${m.id} returning *`;
  await tellRoom(x, { t: 'settings', settings: settingsOf(x), locked: x.locked });
  return x;
}

/** The host switches the meeting's AI parts on or off from the room; everyone hears of it at once. */
export async function setSettings(m, host, raw) {
  if (host.kind !== 'host') throw fail('Only the host can do that.', 403, 'NOT_HOST');
  if (m.status === 'ended') throw fail('This meeting has ended.', 410, 'ENDED');
  const settings = cleanSettings(raw, settingsOf(m));
  const [x] = await sql`update meetings set settings = ${JSON.stringify(settings)}::jsonb, updated_at = now() where id = ${m.id} returning *`;
  await tellRoom(x, { t: 'settings', settings, locked: x.locked });
  return x;
}

/** Someone leaves (the page closes, or they press Leave). */
export async function leave(m, p) {
  await sql`update meeting_people set state = case when state = 'admitted' then 'left' else state end, left_at = coalesce(left_at, now()), seen_at = now() where id = ${p.id}`;
}

/** A person changes the language they speak. */
export async function setLanguage(m, p, lang) {
  if (!LANGUAGES.includes(lang)) throw fail(`The language is one of ${LANGUAGES.join(', ')}.`, 400, 'BAD_LANG');
  await sql`update meeting_people set language = ${lang} where id = ${p.id}`;
  await tellRoom(m, { t: 'people' });
}

/**
 * Ends a meeting: everyone is sent out and the room closed. Minutes stop at
 * when each was last seen. Without the transcript switch, what was written
 * for the translations goes; with the summary switch, the summary is made.
 * Returns the meeting, or null when it had ended already.
 */
export async function closeMeeting(m, { why = 'ended', summarize: sum = true } = {}) {
  const s = settingsOf(m);
  const [ended] = await sql`
    update meetings set status = 'ended', ended_at = now(), updated_at = now(),
           summary_status = ${sum && s.summary ? 'pending' : ''}
    where id = ${m.id} and status <> 'ended' returning *`;
  if (!ended) return null;
  await sql`
    update meeting_people set left_at = coalesce(left_at, seen_at, now()),
           state = case when state in ('admitted', 'knocking') then 'left' else state end
    where meeting_id = ${m.id}`;
  if (m.status === 'live') {
    const cfg = await livekit();
    if (cfg) {
      await sendData(cfg, roomOf(m), { t: 'ended', why }).catch(() => {});
      await deleteRoom(cfg, roomOf(m)).catch((err) => console.warn('[meetings] close room:', err.message));
    }
  }
  if (!s.transcribe) await sql`delete from meeting_lines where meeting_id = ${m.id}`;
  if (sum && s.summary) await summarizeLater(m.id);
  return ended;
}

/* The summary, after the answer is sent; one cut short is picked up by the sweep. */
async function summarizeLater(id) {
  const work = summarize(id).catch((err) => console.warn('[meetings] summary:', err.message));
  try {
    const { waitUntil } = await import('@vercel/functions');
    waitUntil(work);
  } catch { /* not in a Vercel request: it runs on its own */ }
}

/* What the people in the room are told, by LiveKit: never fails the request that tells them. */
async function tellRoom(m, message, to = []) {
  if (m.status !== 'live') return;
  const cfg = await livekit();
  if (!cfg) return;
  await sendData(cfg, roomOf(m), message, { to }).catch((err) => console.warn('[meetings] tell:', err.message));
}
async function tellHosts(m, message) {
  if (m.status !== 'live') return;
  const hosts = await sql`select id from meeting_people where meeting_id = ${m.id} and kind = 'host' and state = 'admitted'`;
  if (hosts.length) await tellRoom(m, message, hosts.map((h) => h.id));
}

/* ─────────────────── what is said, and translated ─────────────────── */

async function configOf(m) {
  const s = m.host_user_id ? await getUserSettings(m.host_user_id) : null;
  return resolveApiConfig(s, { model: TRANSLATE_MODEL });
}
const metaOf = (m, p) => ({ orgId: m.org_id, userId: (p && p.user_id) || m.host_user_id || null, source: 'meeting', itemType: 'meeting', itemId: m.id });

/** Whether the organization can pay for speech now: `{ ok, why, code }`. */
export async function aiReady(orgId) {
  return voiceReady({ orgId }, { orgId });
}

/* Words to compare: letters and digits only. */
const flat = (s) => String(s || '').normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

/*
 * A translation someone's speakers played, heard again by their microphone,
 * comes back as their own sentence: dropped when it is one that was made in
 * this meeting in the last half minute.
 */
async function isEcho(m, p, text) {
  const t = flat(text);
  if (t.length < 4) return false;
  const rows = await sql`
    select translations from meeting_lines
    where meeting_id = ${m.id} and person_id <> ${p.id} and created_at > now() - interval '30 seconds'`;
  return rows.some((r) => Object.values(r.translations || {}).some((x) => {
    const f = flat(x);
    return f && (f === t || (t.length >= 12 && (f.includes(t) || t.includes(f))));
  }));
}

/**
 * One sentence someone said (16 kHz WAV from their browser): written down,
 * kept, and sent to everyone in the room. Null when it had no words, or was
 * a translation heard back.
 */
export async function hearSentence(m, p, wav) {
  const s = settingsOf(m);
  if (!s.transcribe && !s.translate) throw fail('Nothing in this meeting needs what is said.', 409, 'NOT_NEEDED');
  if (m.status !== 'live') throw fail('The meeting is not on.', 409, 'NOT_LIVE');
  if (p.state !== 'admitted') throw fail('You are not in the meeting.', 403, 'NOT_IN');
  const cfg = await configOf(m);
  const { text } = await transcribe({ cfg, meta: metaOf(m, p), model: VOICE_DEFAULTS.stt, wav, language: p.language || s.language });
  const said = String(text || '').replace(/\s+/g, ' ').trim().slice(0, MAX_LINE_CHARS);
  if (!/[\p{L}\p{N}]/u.test(said)) return null;
  if (await isEcho(m, p, said)) return null;
  const atMs = Math.max(0, Date.now() - new Date(m.started_at || Date.now()).getTime());
  const [line] = await sql`
    insert into meeting_lines (meeting_id, person_id, name, at_ms, lang, text)
    values (${m.id}, ${p.id}, ${p.name}, ${Math.round(atMs)}, ${p.language || s.language}, ${said})
    returning id, person_id, name, at_ms, lang, text`;
  const out = { id: Number(line.id), person: line.person_id, name: line.name, atMs: line.at_ms, lang: line.lang, text: line.text };
  await tellRoom(m, { t: 'line', ...out });
  return out;
}

/** The prompt a sentence is translated with. */
export function translationPrompt({ name, from, to, voice, before = [] }) {
  const who = name || 'the speaker';
  const forms = voice === 'female' ? 'feminine' : voice === 'male' ? 'masculine' : '';
  return [
    `You translate a live video meeting, one sentence at a time, for someone who ${voice ? `hears it in a ${voice === 'female' ? 'woman\'s' : 'man\'s'} voice` : 'reads it as captions'}.`,
    `Translate what ${who} just said from ${LANGUAGE_NAMES[from] || 'its language'} into ${LANGUAGE_NAMES[to]}.`,
    forms ? `When ${who} speaks of themselves, use ${forms} forms, to match the voice.` : '',
    'Keep names, numbers, products and terms as they are. Say it the way a person would say it out loud: natural, short, nothing added.',
    'If it is already in the target language, return it as it is. Answer with the translation only.',
    before.length ? `\nSaid just before, for context only:\n${before.map((l) => `${l.name}: ${l.text}`).join('\n')}` : '',
  ].filter(Boolean).join('\n');
}

/**
 * A sentence in another language, for a listener: as text (captions) or
 * spoken (`voice` 'female' | 'male'). Made once per language and voice, and
 * kept with the sentence. Returns `{ text, line }`; speakTranslation speaks it.
 */
export async function translateLine(m, p, { lineId, lang, voice = '' }) {
  const s = settingsOf(m);
  if (!s.translate) throw fail('Translation is off in this meeting.', 409, 'TRANSLATE_OFF');
  if (!LANGUAGES.includes(lang)) throw fail(`The language is one of ${LANGUAGES.join(', ')}.`, 400, 'BAD_LANG');
  if (p.state !== 'admitted') throw fail('You are not in the meeting.', 403, 'NOT_IN');
  const v = voice === 'female' || voice === 'male' ? voice : '';
  const [line] = await sql`select * from meeting_lines where id = ${Number(lineId) || 0} and meeting_id = ${m.id}`;
  if (!line) throw fail('No such sentence.', 404, 'NOT_FOUND');
  const keyOf = v ? `${lang}:${v}` : lang;
  const kept = (line.translations || {})[keyOf];
  if (kept) return { text: kept, line };
  if (line.lang === lang) return { text: line.text, line };
  const before = (await sql`
    select name, text from meeting_lines where meeting_id = ${m.id} and id < ${line.id} order by id desc limit 3`).reverse();
  const cfg = await configOf(m);
  const { ok, data } = await llmFetch({
    cfg: { ...cfg, provider: 'openrouter', model: TRANSLATE_MODEL },
    meta: metaOf(m, p),
    body: {
      messages: [
        { role: 'system', content: translationPrompt({ name: line.name, from: line.lang, to: lang, voice: v, before }) },
        { role: 'user', content: line.text },
      ],
      max_tokens: 600,
      temperature: 0.2,
      reasoning: { effort: 'none' },
    },
  });
  if (!ok) throw fail((data && data.error && data.error.message) || 'The translation failed.', 502, 'TRANSLATE');
  const text = String(replyText(data) || '').replace(/^["“”]+|["“”]+$/g, '').trim().slice(0, MAX_LINE_CHARS);
  if (!text) throw fail('The translation came back empty.', 502, 'TRANSLATE');
  await sql`update meeting_lines set translations = translations || ${JSON.stringify({ [keyOf]: text })}::jsonb where id = ${line.id}`;
  return { text, line };
}

/** Speaks a translation in the chosen voice: 16-bit PCM to `onAudio(buffer, rate)`. */
export async function speakTranslation(m, p, { text, lang, voice, signal, onAudio }) {
  const cfg = await configOf(m);
  return speak({
    cfg, meta: metaOf(m, p), model: VOICE_DEFAULTS.tts, voice: VOICE_DEFAULTS.voice[voice === 'male' ? 'male' : 'female'],
    text, language: lang, signal, onAudio,
  });
}

/* ─────────────────── the summary ─────────────────── */

const clock = (ms) => {
  const s = Math.floor((Number(ms) || 0) / 1000);
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
};

export function summaryPrompt(m, lines) {
  const language = LANGUAGE_NAMES[settingsOf(m).language] || 'Hebrew';
  let transcript = lines.map((l) => `[${clock(l.at_ms)}] ${l.name}: ${l.text}`).join('\n');
  if (transcript.length > 120_000) transcript = `${transcript.slice(0, 60_000)}\n…\n${transcript.slice(-60_000)}`;
  return {
    system: [
      `You sum up a video meeting from its transcript. Write in ${language}, plainly, the way the people in it talk.`,
      'Return only JSON, with no fence around it:',
      '{"summary": "a short paragraph: what the meeting was about and where it ended up",',
      ' "decisions": ["each thing that was decided"],',
      ' "tasks": [{"task": "what is to be done", "who": "who took it on, or \\"\\""}],',
      ' "questions": ["what was left open"]}',
      'Only what was really said. An empty list where there was none. Names as they were said.',
    ].join('\n'),
    user: `Meeting: ${m.title || 'Meeting'}\n\nTranscript:\n${transcript}`,
  };
}

export function parseSummary(text) {
  const t = String(text || '').trim().replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '');
  const at = t.indexOf('{');
  const end = t.lastIndexOf('}');
  if (at < 0 || end < at) return null;
  let d;
  try { d = JSON.parse(t.slice(at, end + 1)); } catch { return null; }
  const list = (v) => (Array.isArray(v) ? v.map((x) => String(x || '').trim()).filter(Boolean).slice(0, 40) : []);
  return {
    summary: String(d.summary || '').trim().slice(0, 4000),
    decisions: list(d.decisions),
    tasks: (Array.isArray(d.tasks) ? d.tasks : []).map((x) => (typeof x === 'string' ? { task: x.trim(), who: '' } : { task: String((x && x.task) || '').trim(), who: String((x && x.who) || '').trim() })).filter((x) => x.task).slice(0, 40),
    questions: list(d.questions),
  };
}

/** Makes a meeting's summary (claimed first, so two never run). Returns the meeting. */
export async function summarize(meetingId) {
  const [m] = await sql`
    update meetings set summary_status = 'working', updated_at = now()
    where id = ${meetingId} and summary_status = 'pending' returning *`;
  if (!m) return null;
  try {
    const lines = await sql`select name, at_ms, text from meeting_lines where meeting_id = ${m.id} order by id limit 4000`;
    if (!lines.length) {
      const [x] = await sql`update meetings set summary_status = 'done', summary = ${JSON.stringify({ summary: '', decisions: [], tasks: [], questions: [], empty: true })}::jsonb where id = ${m.id} returning *`;
      return x;
    }
    const s = m.host_user_id ? await getUserSettings(m.host_user_id) : null;
    const cfg = resolveApiConfig(s, {});
    const prompt = summaryPrompt(m, lines);
    const { ok, data } = await llmFetch({
      cfg,
      meta: metaOf(m, null),
      body: { max_tokens: 3000, messages: [{ role: 'system', content: prompt.system }, { role: 'user', content: prompt.user }] },
    });
    if (!ok) throw new Error((data && data.error && data.error.message) || 'The model refused the call.');
    const parsed = parseSummary(replyText(data));
    if (!parsed) throw new Error('The model did not answer with the summary.');
    const [x] = await sql`update meetings set summary_status = 'done', summary = ${JSON.stringify(parsed)}::jsonb where id = ${m.id} returning *`;
    return x;
  } catch (err) {
    const [x] = await sql`update meetings set summary_status = 'failed', summary = ${JSON.stringify({ error: String(err.message || err).slice(0, 300) })}::jsonb where id = ${m.id} returning *`;
    return x;
  }
}

/* ─────────────────── the recording ─────────────────── */

const isMp3 = (b) => b.length > 4 && b[0] === 0xff && (b[1] & 0xe0) === 0xe0 && (b[1] & 0x06) === 0x02;
const expiry = (at) => new Date(new Date(at).getTime() + KEEP_DAYS * 86400_000);

async function recordedParts(meetingId) {
  const [r] = await sql`select count(*)::int as n from meeting_recording_parts where meeting_id = ${meetingId}`.catch(() => [{ n: 0 }]);
  return (r && r.n) || 0;
}

/* The recording's last part is sent as the host leaves or the meeting ends: it is taken for a few minutes after. */
const TAIL_MS = 3 * 60_000;
const lately = (t) => !!t && Date.now() - new Date(t).getTime() < TAIL_MS;

/** Keeps part `n` of the host's recording. Parts come in order; one sent again does no harm. */
export async function keepPart(m, p, n, bytes) {
  const hostHere = p.kind === 'host' && (p.state === 'admitted' || (p.state === 'left' && lately(p.left_at)));
  if (!hostHere) throw fail('Only the host\'s browser records.', 403, 'NOT_HOST');
  if (!settingsOf(m).record) throw fail('This meeting is not recorded.', 409, 'NOT_RECORDED');
  if (m.status !== 'live' && !(m.status === 'ended' && lately(m.ended_at))) throw fail('The meeting is not on.', 409, 'NOT_LIVE');
  if (!Number.isInteger(n) || n < 0) throw fail('part is the number of the part, from 0.', 400, 'BAD_PART');
  if (!bytes.length) throw fail('The part is empty.', 400, 'BAD_PART');
  if (n === 0 && !isMp3(bytes)) throw fail('This is not a recording.', 415, 'BAD_AUDIO');
  const [have] = await sql`select count(*)::int as parts, coalesce(sum(bytes), 0)::int as size from meeting_recording_parts where meeting_id = ${m.id}`;
  if (n < have.parts) return { ok: true, parts: have.parts };
  if (n > have.parts) throw fail(`Part ${have.parts} comes first.`, 409, 'PART_ORDER');
  if (n >= MAX_PARTS || have.size + bytes.length > MAX_BYTES) throw fail('The recording is as long as one may be.', 413, 'TOO_LARGE');
  await sql`
    insert into meeting_recording_parts (meeting_id, n, bytes, data)
    values (${m.id}, ${n}, ${bytes.length}, decode(${bytes.toString('base64')}, 'base64'))
    on conflict (meeting_id, n) do nothing`;
  return { ok: true, parts: n + 1 };
}

function signature(id, exp) {
  return crypto.createHmac('sha256', `8legs-meeting-recording:${jwtSecret()}`).update(`${id}\n${exp}`).digest('base64url');
}
export function recordingUrl(id, parts, now = Date.now()) {
  const exp = Math.floor(now / 1000) + 6 * 3600;
  return `/api/meetings?${new URLSearchParams({ audio: id, parts: String(parts), exp: String(exp), sig: signature(id, exp) })}`;
}
export function urlAllowed(id, exp, sig, now = Date.now()) {
  if (!id || !/^\d{1,12}$/.test(String(exp || '')) || typeof sig !== 'string' || Number(exp) * 1000 < now) return false;
  const want = Buffer.from(signature(id, Number(exp)));
  const got = Buffer.from(sig);
  return want.length === got.length && crypto.timingSafeEqual(want, got);
}

/** A meeting's recording, `{ url, keptUntil, parts }`, or null. Never fails. */
export async function recordingOf(id) {
  try {
    const [r] = await sql`select count(*)::int as parts, min(created_at) as at from meeting_recording_parts where meeting_id = ${id}`;
    if (!r || !r.parts || expiry(r.at) < new Date()) return null;
    return { url: recordingUrl(id, r.parts), keptUntil: expiry(r.at).toISOString(), parts: r.parts };
  } catch (err) {
    console.warn('[meetings] recording could not be read:', err.message);
    return null;
  }
}

/** Answers a signed request for a recording: a range at a time to a player, whole to a download. */
export async function sendRecording(req, res) {
  const id = String(req.query.audio || '').slice(0, 80);
  if (!urlAllowed(id, req.query.exp, req.query.sig)) return res.status(403).json({ error: 'This link has expired. Open the meeting again.' });
  const upTo = Number(req.query.parts) || MAX_PARTS;
  const parts = await sql`select n, bytes, created_at from meeting_recording_parts where meeting_id = ${id} and n < ${upTo} order by n`;
  if (!parts.length || parts[0].n !== 0 || expiry(parts[0].created_at) < new Date()) {
    return res.status(404).json({ error: `The recording is no longer kept: meeting recordings are kept for ${KEEP_DAYS} days.` });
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
    end = Math.min(end, start + SEND_BYTES - 1);
  }
  res.writeHead(range ? 206 : 200, {
    'Content-Type': 'audio/mpeg',
    'Accept-Ranges': 'bytes',
    'Content-Length': String(end - start + 1),
    ...(range ? { 'Content-Range': `bytes ${start}-${end}/${size}` } : {}),
    'Cache-Control': 'private, max-age=3600',
    'Content-Disposition': download ? attachmentHeader(downloadName(req.query.name, 'meeting', 'mp3')) : 'inline',
    'X-Content-Type-Options': 'nosniff',
  });
  const wanted = parts.filter((p) => p.from + p.bytes > start && p.from <= end);
  for (let i = 0; i < wanted.length; i += 12) {
    const some = wanted.slice(i, i + 12);
    const rows = await sql`
      select n, encode(data, 'base64') as data from meeting_recording_parts
      where meeting_id = ${id} and n between ${some[0].n} and ${some[some.length - 1].n} order by n`;
    const from = some[0].from;
    const bytes = Buffer.concat(rows.map((r) => Buffer.from(r.data, 'base64')));
    if (!res.write(bytes.subarray(Math.max(0, start - from), end - from + 1))) await new Promise((ok) => res.once('drain', ok));
  }
  return res.end();
}

/* ─────────────────── every minute (api/cron/meetings.js) ─────────────────── */

/**
 * Ends the meetings past their hour, and the ones nobody has been in for
 * IDLE_MINUTES; makes the summaries that are waiting (a few at a time); and
 * once an hour forgets recordings past their days.
 */
export async function sweepMeetings(now = new Date()) {
  const out = { ended: 0, summarized: 0, forgot: 0 };
  const due = await sql`
    select m.* from meetings m
    where m.status = 'live' and (
      m.started_at < now() - ${`${MAX_MINUTES * 60 + 30} seconds`}::interval
      or (m.started_at < now() - ${`${IDLE_MINUTES} minutes`}::interval
          and not exists (select 1 from meeting_people p where p.meeting_id = m.id and p.state = 'admitted'
                          and p.seen_at > now() - ${`${IDLE_MINUTES} minutes`}::interval)))
    limit 50`;
  for (const m of due) {
    const over = Date.now() > endsAtOf(m).getTime();
    if (await closeMeeting(m, { why: over ? 'time' : 'empty' }).catch((err) => console.warn('[meetings] sweep close:', err.message))) out.ended++;
  }
  /* A summary that was claimed and never finished (the function stopped) is tried again. */
  await sql`update meetings set summary_status = 'pending' where summary_status = 'working' and updated_at < now() - interval '10 minutes'`;
  const waiting = await sql`select id from meetings where summary_status = 'pending' and updated_at < now() - interval '1 minute' order by ended_at limit 1`;
  for (const w of waiting) {
    if (await summarize(w.id).catch((err) => console.warn('[meetings] sweep summary:', err.message))) out.summarized++;
  }
  if (now.getUTCMinutes() === 17) {
    const gone = await sql`
      delete from meeting_recording_parts where meeting_id in (
        select meeting_id from meeting_recording_parts where n = 0 and created_at < now() - ${`${KEEP_DAYS} days`}::interval)
      returning 1`;
    out.forgot = gone.length;
  }
  return out;
}

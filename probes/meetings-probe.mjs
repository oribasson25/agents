/**
 * Meetings (api/_meetings.js, api/_livekit.js, api/meet/[code].js,
 * api/_meetingPage.js, api/meetings.js): video meetings on a link, where the
 * host lets each person in, with AI parts that are each a switch.
 *
 *   - the switches: a summary needs the transcript, and all off spends nothing;
 *   - a link's code is hard to guess and checked by its shape;
 *   - the host's pass is signed, for one meeting, and out of date in ten minutes;
 *   - a room token names one room and one person, may never manage the room,
 *     and is signed with the project's secret; LiveKit's own tokens are read
 *     back only when signed with it;
 *   - the meeting page: its title as text, its script only with the nonce,
 *     connect-src only to the project's hosts, nothing framing it; another
 *     site's page cannot call its ops; a page without its key is not anyone;
 *   - translation prompts follow the voice's gender; summaries are read from
 *     what a model answers, fenced or not;
 *   - a recording's link is signed and runs out;
 *   - the MCP tools, the guide, the manual's section and the app's screen are
 *     there, and ending a meeting waits for the person's OK;
 *   - vercel.json: the page's address, the sweep every minute, and no more
 *     than 50 functions.
 *
 * Run: node --import ./probes/stub-db.mjs probes/meetings-probe.mjs
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import crypto from 'node:crypto';

const ROOT = new URL('..', import.meta.url).pathname.replace(/\/$/, '');
process.env.JWT_SECRET = 'meetings-probe-secret';
process.env.APP_URL = 'https://platform.test';
delete process.env.LIVEKIT_URL;
delete process.env.LIVEKIT_API_KEY;
delete process.env.LIVEKIT_API_SECRET;

let failed = 0;
let passed = 0;
const check = async (label, fn) => {
  try { await fn(); passed++; console.log(`✓ ${label}`); } catch (err) { failed++; console.log(`✗ ${label}\n    ${err.stack || err.message}`); }
};

/* ── a database that knows one meeting ──────────────────────────────────── */
const MEETING = {
  id: 'mt_probe1', org_id: 'o1', host_user_id: 'u1', code: 'abc-defg-hjk', title: 'Weekly </script><img src=x onerror=alert(1)>',
  status: 'scheduled', settings: { transcribe: true, translate: true, summary: true, record: false, language: 'he' },
  starts_at: null, started_at: null, ended_at: null, locked: false, summary_status: '', summary: null,
  created_at: new Date().toISOString(), updated_at: new Date().toISOString(),
};
const queries = [];
globalThis.__db = (text, p) => {
  const t = text.replace(/\s+/g, ' ').trim();
  queries.push(t);
  if (t.startsWith('select * from meetings where code =')) return p[0] === MEETING.code ? [MEETING] : [];
  if (t.startsWith('select * from platform_billing')) return [{ id: true, livekit_url: null, livekit_key: null, livekit_secret: null }];
  if (t.startsWith('insert into auth_throttle')) return [{ fails: 1, locked_until: null }];
  if (t.startsWith('delete from auth_throttle')) return [];
  if (t.startsWith('select * from meeting_people where id =')) return [];
  if (t.startsWith('insert into error_log')) return [];
  return [];
};

const M = await import(`${ROOT}/api/_meetings.js`);
const LK = await import(`${ROOT}/api/_livekit.js`);
const P = await import(`${ROOT}/api/_meetingPage.js`);
const handler = (await import(`${ROOT}/api/meet/[code].js`)).default;

/* A response that keeps what was sent. */
function fakeRes() {
  const res = {
    statusCode: 200, headers: {}, body: undefined, ended: false,
    setHeader(k, v) { this.headers[k.toLowerCase()] = v; return this; },
    status(c) { this.statusCode = c; return this; },
    json(o) { this.body = o; this.ended = true; return this; },
    send(s) { this.body = s; this.ended = true; return this; },
    end() { this.ended = true; return this; },
    writeHead(c, h) { this.statusCode = c; Object.assign(this.headers, h); return this; },
    write() { return true; },
    on() {}, once() {},
    get headersSent() { return false; },
  };
  return res;
}
const get = (code, headers = {}) => ({ method: 'GET', query: { code }, headers: { host: 'platform.test', ...headers } });
const post = (code, body, headers = {}) => ({ method: 'POST', query: { code }, body, headers: { host: 'platform.test', origin: 'https://platform.test', 'x-forwarded-for': '203.0.113.9', ...headers }, socket: {} });

/* ── the switches ───────────────────────────────────────────────────────── */
await check('switches: every one on but the recording by default; a summary needs the transcript', () => {
  assert.deepEqual(M.cleanSettings(undefined), { transcribe: true, translate: true, summary: true, record: false, language: 'he' });
  assert.equal(M.cleanSettings({ transcribe: false, summary: true }).summary, false);
  assert.equal(M.cleanSettings({ record: 'yes' }).record, false, 'only true switches a switch on');
  assert.equal(M.cleanSettings({ language: 'fr' }).language, 'he');
  assert.equal(M.cleanSettings({ language: 'es' }).language, 'es');
  const base = { transcribe: false, translate: true, summary: false, record: true, language: 'ar' };
  assert.deepEqual(M.cleanSettings({ translate: false }, base), { transcribe: false, translate: false, summary: false, record: true, language: 'ar' });
});
await check('all AI switches off: the meeting spends nothing', () => {
  assert.equal(M.usesModels(M.cleanSettings({ transcribe: false, translate: false, summary: false, record: true })), false);
  assert.equal(M.usesModels(M.cleanSettings({ transcribe: false, translate: true })), true);
});
await check('languages: Hebrew, English, Arabic, Russian and Spanish, each named for the model and the page', () => {
  assert.deepEqual(M.LANGUAGES, ['he', 'en', 'ar', 'ru', 'es']);
  for (const l of M.LANGUAGES) { assert.ok(M.LANGUAGE_NAMES[l]); assert.ok(P.LANGUAGE_LABELS[l]); }
  assert.equal(M.MAX_PEOPLE, 8);
  assert.equal(M.MAX_MINUTES, 60);
});

/* ── codes ──────────────────────────────────────────────────────────────── */
await check('a link\'s code: abc-defg-hij, letters that cannot be misread, rarely twice', () => {
  const seen = new Set();
  for (let i = 0; i < 2000; i++) {
    const c = M.newCode();
    assert.ok(M.isCode(c), c);
    assert.ok(!/[ilo]/.test(c), `misreadable: ${c}`);
    seen.add(c);
  }
  assert.ok(seen.size > 1995);
  for (const bad of ['ABC-defg-hij', 'abc-defg-hi', '../etc/passwd', 'abc-defg-hij ', null, 7]) assert.equal(M.isCode(bad), false, String(bad));
});

/* ── the host's pass ────────────────────────────────────────────────────── */
await check('the host\'s pass: read back as signed, for ten minutes, and not when changed', () => {
  const now = Date.now();
  const pass = M.signPass({ meetingId: 'mt_1', userId: 'u1', name: 'Dana' }, now);
  assert.deepEqual(M.readPass(pass, now + 60_000), { meetingId: 'mt_1', userId: 'u1', name: 'Dana' });
  assert.equal(M.readPass(pass, now + 11 * 60_000), null, 'out of date');
  const [body, sig] = pass.split('.');
  const forged = Buffer.from(JSON.stringify({ m: 'mt_2', u: 'u1', n: 'Dana', e: now + 600_000 })).toString('base64url');
  assert.equal(M.readPass(`${forged}.${sig}`, now), null, 'another meeting with the same signature');
  assert.equal(M.readPass(`${body}.${sig.slice(0, -2)}xx`, now), null);
  assert.equal(M.readPass('x'.repeat(700), now), null);
  assert.equal(M.readPass(undefined, now), null);
});
await check('a device\'s key and a name: checked, and a name cannot carry markup', () => {
  assert.ok(M.goodKey(crypto.randomBytes(32).toString('base64url')));
  assert.equal(M.goodKey('short'), false);
  assert.equal(M.goodKey('a'.repeat(32) + '<'), false);
  assert.equal(M.cleanName('  <b>Dana</b>\u0000\n '), 'b Dana /b');
  assert.equal(M.cleanName('x'.repeat(80)).length, 40);
});

/* ── LiveKit ────────────────────────────────────────────────────────────── */
const CFG = LK.livekitConfig({ url: 'wss://probe-abc.livekit.cloud', key: 'APIprobe', secret: 's'.repeat(40) });
await check('LiveKit: what the admin stored comes first, the environment after, and a bad address is none', () => {
  assert.equal(CFG.http, 'https://probe-abc.livekit.cloud');
  assert.equal(LK.livekitConfig(null, {}), null);
  const env = { LIVEKIT_URL: 'ws://localhost:7880/', LIVEKIT_API_KEY: 'devkey', LIVEKIT_API_SECRET: 'secret' };
  assert.equal(LK.livekitConfig(null, env).url, 'ws://localhost:7880');
  assert.equal(LK.livekitConfig({ url: 'wss://a.livekit.cloud', key: 'k', secret: 's' }, env).key, 'k');
  assert.equal(LK.livekitConfig({ url: 'https://a.livekit.cloud', key: 'k', secret: 's' }, {}), null);
  assert.equal(LK.livekitConfig({ url: 'wss://a.livekit.cloud/path', key: 'k', secret: 's' }, {}), null);
  assert.deepEqual(LK.livekitHosts(CFG), ['wss://*.livekit.cloud', 'https://*.livekit.cloud']);
  assert.deepEqual(LK.livekitHosts(null), []);
});
await check('a room token: one room, one person, signed with the secret, never the room\'s admin', () => {
  const now = Date.now();
  const tok = LK.joinToken(CFG, { room: 'mt_1', identity: 'mp_1', name: 'Dana', metadata: '{"kind":"guest"}', seconds: 600, now });
  const [h, p, s] = tok.split('.');
  const want = crypto.createHmac('sha256', CFG.secret).update(`${h}.${p}`).digest('base64url');
  assert.equal(s, want);
  const c = JSON.parse(Buffer.from(p, 'base64url').toString());
  assert.equal(c.iss, 'APIprobe');
  assert.equal(c.sub, 'mp_1');
  assert.equal(c.video.room, 'mt_1');
  assert.equal(c.video.roomJoin, true);
  assert.ok(!c.video.roomAdmin && !c.video.roomCreate && !c.video.roomList, 'no management');
  assert.equal(c.video.canUpdateOwnMetadata, false);
  assert.equal(c.exp - c.iat, 600);
  assert.deepEqual(LK.readToken(CFG, tok, now).sub, 'mp_1');
  assert.equal(LK.readToken({ ...CFG, secret: 'other' }, tok, now), null);
  assert.equal(LK.readToken(CFG, tok, now + 3600_000), null, 'out of date');
});

/* ── the page ───────────────────────────────────────────────────────────── */
await check('the page: the title as text, scripts only with the nonce, Hebrew right to left', () => {
  const html = P.meetingPage({ code: MEETING.code, meeting: M.pageMeeting(MEETING), lang: 'he', nonce: 'N0NCE' });
  assert.ok(html.includes('dir="rtl"'));
  assert.ok(!html.includes('<img src=x'), 'the title is escaped');
  assert.ok(!/<\/script><img/.test(html));
  const scripts = html.match(/<script\b[^>]*>/g);
  for (const s of scripts) assert.ok(s.includes('nonce="N0NCE"') || s.includes('type="application/json"'), s);
  assert.ok(!/[\u2028\u2029]/.test(html));
  const cfg = JSON.parse(html.match(/<script type="application\/json" id="mt-config">([\s\S]*?)<\/script>/)[1]);
  assert.equal(cfg.meeting.title, MEETING.title);
  assert.equal(cfg.meeting.maxPeople, 8);
  assert.ok(!('host_user_id' in cfg.meeting) && !('org_id' in cfg.meeting), 'the page learns nothing of the organization');
});
await check('the page\'s words: both languages say the same things, and the Hebrew has no slash forms', () => {
  assert.deepEqual(Object.keys(P.STRINGS.he).sort(), Object.keys(P.STRINGS.en).sort());
  for (const [k, v] of Object.entries(P.STRINGS.he)) assert.ok(!/[\u0590-\u05ff]\/[\u0590-\u05ff]/.test(v), `${k}: ${v}`);
});
await check('GET /m/<code>: the page, with a CSP that lets in only the nonce, this site and LiveKit', async () => {
  const res = fakeRes();
  await handler(get(MEETING.code, { 'accept-language': 'he-IL,he;q=0.9' }), res);
  assert.equal(res.statusCode, 200);
  const csp = res.headers['content-security-policy'];
  const nonce = csp.match(/'nonce-([^']+)'/)[1];
  assert.ok(res.body.includes(`nonce="${nonce}"`));
  assert.ok(/frame-ancestors 'none'/.test(csp));
  assert.ok(/default-src 'none'/.test(csp));
  assert.ok(!/unsafe-eval/.test(csp));
  assert.match(csp, /connect-src 'self'(;|$)/, 'no LiveKit project yet: only this site');
  assert.equal(res.headers['referrer-policy'], 'no-referrer');
  assert.ok(res.body.includes('dir="rtl"'), 'a Hebrew browser gets the Hebrew page');
});
await check('GET a code there is no meeting for: 404, the same short page for anything', async () => {
  for (const code of ['zzz-zzzz-zzz', '<script>', '']) {
    const res = fakeRes();
    await handler(get(code), res);
    assert.equal(res.statusCode, 404);
    assert.ok(!res.body.includes('<script>'));
  }
});
await check('ops from another site\'s page, or with no Origin, are refused', async () => {
  for (const origin of ['https://evil.test', '', 'null']) {
    const res = fakeRes();
    await handler(post(MEETING.code, { op: 'knock', name: 'Eve', key: 'k'.repeat(40) }, { origin }), res);
    assert.equal(res.statusCode, 403, origin);
  }
});
await check('a page without its key is no one: every op but knock is refused', async () => {
  for (const op of ['poll', 'beat', 'admit', 'end', 'speak', 'hear', 'settings']) {
    const res = fakeRes();
    await handler(post(MEETING.code, { op, person: 'mp_x', key: 'k'.repeat(40) }), res);
    assert.equal(res.statusCode, 401, op);
  }
  const res = fakeRes();
  await handler(post(MEETING.code, { op: 'nope', person: 'mp_x', key: 'k'.repeat(40) }), res);
  assert.equal(res.statusCode, 400);
});
await check('knocking without a key, or with a pass that is not this meeting\'s, is refused', async () => {
  let res = fakeRes();
  await handler(post(MEETING.code, { op: 'knock', name: 'Eve' }), res);
  assert.equal(res.statusCode, 400);
  assert.equal(res.body.error.code, 'BAD_KEY');
  res = fakeRes();
  const other = M.signPass({ meetingId: 'mt_other', userId: 'u9', name: 'Eve' });
  await handler(post(MEETING.code, { op: 'knock', name: 'Eve', key: 'k'.repeat(40), pass: other }), res);
  assert.equal(res.statusCode, 401);
  assert.equal(res.body.error.code, 'BAD_PASS');
});

/* ── translation and the summary ────────────────────────────────────────── */
await check('a translation\'s prompt: the voice\'s gender for the speaker\'s own words, none for captions', () => {
  const woman = M.translationPrompt({ name: 'Dana', from: 'he', to: 'es', voice: 'female' });
  assert.ok(/feminine/.test(woman) && /Hebrew/.test(woman) && /Spanish/.test(woman));
  assert.ok(/masculine/.test(M.translationPrompt({ name: 'Avi', from: 'he', to: 'en', voice: 'male' })));
  const captions = M.translationPrompt({ name: 'Avi', from: 'ar', to: 'ru', voice: '', before: [{ name: 'Dana', text: 'שלום' }] });
  assert.ok(!/feminine|masculine/.test(captions) && /captions/.test(captions) && /Dana: שלום/.test(captions));
});
await check('a summary: read from JSON, fenced or not; a task given as a line is a task; anything else is none', () => {
  const s = M.parseSummary('```json\n{"summary":"ok","decisions":["a",""],"tasks":["call Dana",{"task":"send the deck","who":"Avi"}],"questions":[]}\n```');
  assert.deepEqual(s, { summary: 'ok', decisions: ['a'], tasks: [{ task: 'call Dana', who: '' }, { task: 'send the deck', who: 'Avi' }], questions: [] });
  assert.equal(M.parseSummary('I could not'), null);
  assert.equal(M.parseSummary('{bad json}'), null);
  const p = M.summaryPrompt({ title: 'Sync', settings: { language: 'ar' } }, [{ name: 'Dana', at_ms: 65_000, text: 'hello' }]);
  assert.ok(/Arabic/.test(p.system));
  assert.ok(p.user.includes('[01:05] Dana: hello'));
});

/* ── the recording ──────────────────────────────────────────────────────── */
await check('a recording\'s link: signed, for six hours, for one meeting', () => {
  const now = Date.now();
  const u = new URL(M.recordingUrl('mt_1', 3, now), 'https://platform.test');
  const q = Object.fromEntries(u.searchParams);
  assert.equal(q.audio, 'mt_1');
  assert.ok(M.urlAllowed('mt_1', q.exp, q.sig, now));
  assert.equal(M.urlAllowed('mt_2', q.exp, q.sig, now), false);
  assert.equal(M.urlAllowed('mt_1', String(Number(q.exp) + 1), q.sig, now), false);
  assert.equal(M.urlAllowed('mt_1', q.exp, q.sig, now + 7 * 3600_000), false);
});

/* ── the shape the app and tools read ───────────────────────────────────── */
await check('a meeting as the app reads it: its link, and its hour from when it started', () => {
  const started = '2026-12-24T10:00:00.000Z';
  const m = M.shapeMeeting({ ...MEETING, status: 'live', started_at: started }, { base: 'https://platform.test' });
  assert.equal(m.link, 'https://platform.test/m/abc-defg-hjk');
  assert.equal(m.endsAt, '2026-12-24T11:00:00.000Z');
  const pm = M.pageMeeting({ ...MEETING, status: 'live', started_at: started });
  assert.equal(pm.warnAt, '2026-12-24T10:55:00.000Z');
});

/* ── who runs a meeting ─────────────────────────────────────────────────── */
await check('who runs a meeting from the app: its host, the organization\'s admin, the platform\'s admin', () => {
  const m = { org_id: 'o1', host_user_id: 'u1' };
  assert.ok(M.mayRun({ userId: 'u1', orgId: 'o1', orgRole: 'member' }, m));
  assert.ok(M.mayRun({ userId: 'u2', orgId: 'o1', orgRole: 'admin' }, m));
  assert.ok(!M.mayRun({ userId: 'u2', orgId: 'o1', orgRole: 'member' }, m));
  assert.ok(!M.mayRun({ userId: 'u3', orgId: 'o2', orgRole: 'admin' }, m));
  assert.ok(M.mayRun({ userId: 'p', orgId: 'o9', isPlatformAdmin: true }, m));
});

/* ── MCP, guide, manual, app ────────────────────────────────────────────── */
await check('MCP: six meeting tools; reading is read-only, deleting is destructive, ending waits for an OK', async () => {
  const { toolByName } = await import(`${ROOT}/api/_mcpTools.js`);
  const { platformNeedsApproval } = await import(`${ROOT}/api/_psaReach.js`);
  for (const n of ['list_meetings', 'get_meeting', 'create_meeting', 'update_meeting', 'end_meeting', 'delete_meeting']) assert.ok(toolByName.get(n), n);
  assert.equal(toolByName.get('list_meetings').annotations.readOnlyHint, true);
  assert.equal(toolByName.get('get_meeting').annotations.readOnlyHint, true);
  assert.equal(toolByName.get('delete_meeting').annotations.destructiveHint, true);
  assert.ok(platformNeedsApproval(toolByName.get('end_meeting')));
  const { GUIDES, SERVER_INSTRUCTIONS } = await import(`${ROOT}/api/_mcpGuide.js`);
  assert.ok(GUIDES.meetings && /translate/.test(GUIDES.meetings.text));
  assert.ok(/Meetings:/.test(SERVER_INSTRUCTIONS));
});
await check('the manual has the Meetings screen, and the app has the screen and the admin\'s LiveKit card', async () => {
  const { sectionById } = await import(`${ROOT}/manual/index.js`);
  assert.ok(sectionById('meetings'));
  const html = fs.readFileSync(`${ROOT}/agentforge.html`, 'utf8');
  for (const s of ['function MeetingsView', 'function MeetingEditor', 'function MeetingDetail', 'data-livekit-key', 'data-meeting-minutes', "nav === 'meetings'"]) assert.ok(html.includes(s), s);
});
await check('vercel.json: /m/<code> is the page, the sweep runs every minute, at most 50 functions', () => {
  const v = JSON.parse(fs.readFileSync(`${ROOT}/vercel.json`, 'utf8'));
  assert.ok(v.rewrites.some((r) => r.source === '/m/:code' && r.destination === '/api/meet/:code'));
  assert.ok(v.crons.some((c) => c.path === '/api/cron/meetings' && c.schedule === '* * * * *'));
  assert.ok(Object.keys(v.functions || {}).length <= 50);
});
await check('the browser library LiveKit ships is here, with its licence', () => {
  assert.ok(fs.statSync(`${ROOT}/mobile/livekit-client.js`).size > 100_000);
  assert.ok(/Apache/.test(fs.readFileSync(`${ROOT}/mobile/livekit-client.LICENSE`, 'utf8')));
});

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);

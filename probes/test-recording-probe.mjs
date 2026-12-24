/**
 * The recording of a voice test: made in the browser as MP3
 * (mobile/call-recording-worker.js), kept a part at a time and played by a
 * signed link (api/test-recording.js, api/_testRecording.js), shown with the
 * conversation, gone after its days. No network, no database.
 *
 *   node --import ./probes/stub-db.mjs probes/test-recording-probe.mjs
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { Readable } from 'node:stream';
import { accessStub } from './access-stub.mjs';

let passed = 0;
const check = async (name, fn) => {
  try { await fn(); passed++; } catch (err) { console.error(`✗ ${name}\n  ${err.stack || err.message}`); process.exitCode = 1; }
};

/* ── the database stub ── */
const access = accessStub({
  users: { u1: { org: 'o1', role: 'admin' }, u2: { org: 'o2', role: 'admin' } },
  item: (kind, id) => (id === 'agent-A' ? { org: 'o1', user: 'u1' } : null),
});
const sessions = new Map([
  ['test-1', { agent_id: 'agent-A', source: 'test', started_at: new Date(), messages: [{ role: 'user', content: 'hi', start: 2.5 }] }],
  ['old-test', { agent_id: 'agent-A', source: 'test', started_at: new Date(Date.now() - 5 * 3600_000), messages: [] }],
  ['live-1', { agent_id: 'agent-A', source: 'widget', started_at: new Date(), messages: [] }],
]);
let parts = [];          // { session_id, n, bytes, data, created_at }
let missing = false;     // the migration has not run
globalThis.__db = (text, p) => {
  const answered = access(text, p);
  if (answered !== undefined) return answered;
  const t = text.replace(/\s+/g, ' ').trim();
  if (missing && t.includes('test_recording_parts')) throw Object.assign(new Error('relation "test_recording_parts" does not exist'), { code: '42P01' });
  const of = (id) => parts.filter((x) => x.session_id === id).sort((a, b) => a.n - b.n);
  if (t.startsWith("select agent_id from chat_sessions where id = ? and source = 'test' and started_at > now()")) {
    const s = sessions.get(p[0]);
    assert.equal(p[1], '3 hours');
    return s && s.source === 'test' && Date.now() - s.started_at < 3 * 3600_000 ? [{ agent_id: s.agent_id }] : [];
  }
  if (t.startsWith('select count(*)::int as parts, coalesce(sum(bytes)')) return [{ parts: of(p[0]).length, size: of(p[0]).reduce((n, x) => n + x.bytes, 0) }];
  if (t.startsWith('select count(*)::int as parts, min(created_at)')) return [{ parts: of(p[0]).length, at: of(p[0]).length ? of(p[0])[0].created_at : null }];
  if (t.startsWith('insert into test_recording_parts')) { parts.push({ session_id: p[0], n: p[1], bytes: p[2], data: Buffer.from(p[3], 'base64'), created_at: new Date() }); return []; }
  if (t.startsWith('select n, bytes, created_at from test_recording_parts')) return of(p[0]).filter((x) => x.n < p[1]).map(({ n, bytes, created_at }) => ({ n, bytes, created_at }));
  if (t.startsWith("select n, encode(data, 'base64')")) return of(p[0]).filter((x) => x.n >= p[1] && x.n <= p[2]).map((x) => ({ n: x.n, data: x.data.toString('base64').replace(/(.{76})/g, '$1\n') }));
  if (t.startsWith('select session_id from test_recording_parts where n = 0 and session_id = any')) return parts.filter((x) => x.n === 0 && p[0].includes(x.session_id)).map((x) => ({ session_id: x.session_id }));
  if (t.startsWith('delete from test_recording_parts where session_id in')) {
    const days = parseInt(p[0], 10);
    const old = new Set(parts.filter((x) => x.n === 0 && Date.now() - x.created_at > days * 86400_000).map((x) => x.session_id));
    const gone = parts.filter((x) => old.has(x.session_id));
    parts = parts.filter((x) => !old.has(x.session_id));
    return gone.map((x) => ({ n: x.n }));
  }
  if (t.startsWith('select cs.id, cs.ref, cs.agent_id, cs.source, cs.messages')) {
    const s = sessions.get(p[0] || p[1]);
    return s ? [{ id: p[0], ref: null, ...s, meta: {}, handoffs: [], agent_ids: [], updated_at: new Date(), message_count: s.messages.length, agent_name: 'A' }] : [];
  }
  return [];
};

const { default: handler } = await import('../api/test-recording.js');
const { default: chatSessions } = await import('../api/chat-sessions.js');
const rec = await import('../api/_testRecording.js');
const { signJWT } = await import('../api/_auth.js');
const as = (userId) => ({ authorization: `Bearer ${signJWT({ userId, username: userId, isAdmin: false, exp: Math.floor(Date.now() / 1000) + 600 })}` });

function call(fn, { method = 'GET', query = {}, bytes = null, headers = {} } = {}) {
  return new Promise((resolve, reject) => {
    const out = { status: 200, headers: {}, body: undefined, chunks: [] };
    const res = {
      setHeader() { return res; }, status(c) { out.status = c; return res; }, json(b) { out.body = b; resolve(out); return res; },
      writeHead(c, h) { out.status = c; out.headers = h; return res; }, write(b) { out.chunks.push(Buffer.from(b)); return true; },
      end() { out.bytes = Buffer.concat(out.chunks); resolve(out); return res; },
    };
    const req = Object.assign(bytes ? Readable.from([bytes]) : {}, { method, query, headers: { host: 'platform.test', ...headers } });
    Promise.resolve(fn(req, res)).catch(reject);
  });
}
const send = (id, part, bytes, user = 'u1') => call(handler, { method: 'POST', query: { id, part: String(part) }, bytes, headers: as(user) });

/* ── the browser's MP3 ── */

const file = (p) => fs.readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
/** The worker, given `secs` of a tone at `rate` that sounds for the first second of every ten. */
function record(rate, secs) {
  const out = [];
  let done = 0;
  const self = { console, postMessage: (m) => { if (m.part) out.push(Buffer.from(m.part)); if (m.done) done++; } };
  const world = vm.createContext(self);
  self.importScripts = (p) => vm.runInContext(file(p.slice(1)), world);
  vm.runInContext(file('mobile/call-recording-worker.js'), world);
  self.onmessage({ data: { rate } });
  const total = Math.round(rate * secs);
  for (let at = 0; at < total;) {
    const b = new Float32Array(Math.min(4096, total - at));
    for (let i = 0; i < b.length; i++, at++) b[i] = (at / rate) % 10 < 1 ? 0.5 * Math.sin((2 * Math.PI * 440 * at) / rate) : 0;
    self.onmessage({ data: { pcm: b } });
  }
  self.onmessage({ data: { stop: true } });
  self.onmessage({ data: { pcm: new Float32Array(4096) } });
  return { parts: out, done };
}
/** An MP3's frames, read one by one: how many, and how long they are. */
function mp3(buf) {
  const RATES = { 3: [44100, 48000, 32000], 2: [22050, 24000, 16000], 0: [11025, 12000, 8000] };
  const KBPS = [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160];
  let at = 0, frames = 0, rate = 0;
  while (at + 4 <= buf.length) {
    assert.ok(buf[at] === 0xff && (buf[at + 1] & 0xe0) === 0xe0, `a frame begins at ${at}`);
    const v = (buf[at + 1] >> 3) & 3;
    rate = RATES[v][(buf[at + 2] >> 2) & 3];
    assert.equal(KBPS[buf[at + 2] >> 4], 40);
    assert.equal(buf[at + 3] >> 6, 3, 'one channel');
    at += Math.floor((72 * 40000) / rate) + ((buf[at + 2] >> 1) & 1);
    frames++;
  }
  return { rate, secs: (frames * 576) / rate };
}

let recorded = null;
await check('a call becomes MP3 at a constant rate, in parts, whatever rate the device runs at', () => {
  for (const [rate, out] of [[48000, 24000], [44100, 22050], [16000, 16000]]) {
    const r = record(rate, 40);
    assert.equal(r.done, 1);
    assert.equal(r.parts.length, 3, 'a part about every 15 seconds, and what is left');
    const all = mp3(Buffer.concat(r.parts));
    assert.equal(all.rate, out);
    assert.ok(Math.abs(all.secs - 40) < 0.2, `${all.secs} s`);
    assert.ok(Buffer.concat(r.parts).length < 5100 * 40, '3 MB for ten minutes');
    if (rate === 48000) recorded = r.parts;
  }
});

/* ── keeping it ── */

await check('the parts are kept in order, once each, and only for a test going on now, by whoever may see its chatbot', async () => {
  assert.equal((await call(handler, { method: 'POST', query: { id: 'test-1', part: '0' }, bytes: recorded[0] })).status, 401);
  assert.equal((await send('test-1', 0, recorded[0], 'u2')).status, 404, 'another organization');
  assert.equal((await send('live-1', 0, recorded[0])).status, 404, 'a customer\'s conversation');
  assert.equal((await send('old-test', 0, recorded[0])).status, 404, 'a test of hours ago');
  assert.equal((await send('nothing', 0, recorded[0])).status, 404);
  assert.equal((await send('test-1', 0, Buffer.from('<script>alert(1)</script>'))).status, 415);
  assert.equal((await send('test-1', 1, recorded[1])).status, 409, 'the first comes first');
  assert.equal((await send('test-1', -1, recorded[1])).status, 400);
  assert.equal((await send('test-1', 0, Buffer.alloc(rec.PART_BYTES + 1, 0xff))).status, 413);
  assert.equal(parts.length, 0);
  for (const [n, p] of recorded.entries()) assert.deepEqual((await send('test-1', n, p)).body, { ok: true, parts: n + 1 });
  assert.equal((await send('test-1', 1, Buffer.from('something else'))).status, 200, 'sent again: no harm');
  assert.equal(parts.length, 3);
  assert.ok(Buffer.concat(parts.map((x) => x.data)).equals(Buffer.concat(recorded)));
});

await check('the conversation comes with a link to it, which plays it whole or from anywhere', async () => {
  const { body } = await call(chatSessions, { query: { id: 'test-1' }, headers: as('u1') });
  const { url, keptUntil } = body.session.recording;
  assert.ok(Math.abs(new Date(keptUntil) - Date.now() - 30 * 86400_000) < 60_000);
  assert.equal(body.session.messages[0].start, 2.5);
  const query = Object.fromEntries(new URL(url, 'https://x').searchParams);
  const whole = Buffer.concat(recorded);
  const get = (headers = {}, more = {}) => call(handler, { query: { ...query, ...more }, headers });
  const r = await get();
  assert.equal(r.status, 200);
  assert.equal(r.headers['Content-Type'], 'audio/mpeg');
  assert.equal(r.headers['Content-Length'], String(whole.length));
  assert.ok(r.bytes.equals(whole));
  for (const [range, from, to] of [['bytes=0-', 0, whole.length - 1], ['bytes=100-199', 100, 199], [`bytes=${recorded[0].length - 10}-${recorded[0].length + 9}`, recorded[0].length - 10, recorded[0].length + 9], ['bytes=-50', whole.length - 50, whole.length - 1]]) {
    const x = await get({ range });
    assert.equal(x.status, 206, range);
    assert.equal(x.headers['Content-Range'], `bytes ${from}-${to}/${whole.length}`);
    assert.ok(x.bytes.equals(whole.subarray(from, to + 1)), range);
  }
  assert.equal((await get({ range: `bytes=${whole.length}-` })).status, 416);
  assert.match((await get({}, { download: '1', name: 'Libi 2026-12-23' })).headers['Content-Disposition'], /^attachment; filename="Libi 2026-12-23\.mp3"/);
  /* The link says how many parts there were: what it plays does not change while more arrive. */
  const [first] = parts;
  assert.ok((await get({}, { parts: '1' })).bytes.equals(first.data));
  assert.equal((await get({}, { sig: `${query.sig.slice(0, -1)}${query.sig.endsWith('A') ? 'B' : 'A'}` })).status, 403);
  assert.equal((await get({}, { audio: 'live-1' })).status, 403, 'a link is for one conversation');
  assert.equal((await get({}, { exp: String(Number(query.exp) + 1) })).status, 403);
  assert.equal(rec.urlAllowed('test-1', query.exp, query.sig, Date.now() + 7 * 3600_000), false, 'six hours');
});

await check('after its 30 days it is not played, and is deleted whole; a newer one stays', async () => {
  const url = rec.recordingUrl('test-1', 3);
  const query = Object.fromEntries(new URL(url, 'https://x').searchParams);
  parts.push({ session_id: 'newer', n: 0, bytes: 4, data: Buffer.from('abcd'), created_at: new Date(Date.now() - 29 * 86400_000) });
  assert.equal(await rec.forgetOldRecordings(), 0);
  for (const p of parts) if (p.session_id === 'test-1') p.created_at = new Date(Date.now() - 30 * 86400_000 - (p.n ? -60_000 : 1000));
  assert.equal(await rec.recordingOf('test-1'), null);
  assert.equal((await call(handler, { query })).status, 404);
  assert.equal(await rec.forgetOldRecordings(), 3);
  assert.deepEqual(parts.map((p) => p.session_id), ['newer']);
});

await check('before the migration a test reads, and lists, as it did', async () => {
  missing = true;
  const quiet = console.warn; console.warn = () => {};
  const { body } = await call(chatSessions, { query: { id: 'test-1' }, headers: as('u1') });
  assert.equal(body.session.recording, null);
  assert.equal((await rec.recordedAmong(['test-1'])).size, 0);
  assert.equal((await send('test-1', 0, recorded[0])).status, 503);
  console.warn = quiet;
  missing = false;
});

await check('the editor\'s call is recorded: both sides, silent while muted, and says so', () => {
  const page = file('agentforge.html');
  assert.match(page, /<script src="\/mobile\/call-recording\.js"><\/script>/);
  assert.match(page, /new VoicePlayer\(ctx, out\)/);
  assert.match(page, /EightLegsCallSounds\.create\(ctx, out\)/);
  assert.match(page, /this\.rec\.mic\.gain\.value = on \? 0 : 1/);
  assert.match(page, /The call is recorded, both sides\./);
  assert.match(page, new RegExp(`const TEST_RECORDING_DAYS = ${rec.KEEP_DAYS};`));
});

console.log(`${process.exitCode ? '✗' : '✓'} test-recording-probe: ${passed} checks passed`);

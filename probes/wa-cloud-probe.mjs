/**
 * WhatsApp through Meta's Cloud API: connecting a chatbot's number with a
 * Meta account ("Continue with Facebook", Embedded Signup) or with details
 * pasted by hand, and what keeps a connected number where it is.
 *
 * - /api/agents/:id/whatsapp: a viewer sees no secret and changes nothing; a
 *   token that cannot reach the number is refused (nobody parks a number that
 *   is not theirs); Embedded Signup's code is exchanged, the number has to be
 *   in the account the person chose, the platform's app is subscribed and the
 *   number registered; a number another chatbot holds is refused;
 * - the webhook routes a number connected through the Meta account by the
 *   platform's app secret, one entered by hand by its own, and answers Meta's
 *   handshake for the platform's verify token;
 * - publishing a draft, or saving an editor's copy loaded before the number
 *   was connected, leaves the number and its switch as they are.
 *
 *   node --import ./probes/stub-db.mjs probes/wa-cloud-probe.mjs
 */
import crypto from 'node:crypto';
import { accessStub } from './access-stub.mjs';

const ROOT = new URL('..', import.meta.url).pathname.replace(/\/$/, '');
let failed = 0;
const ok = (c, label, d = '') => { if (c) console.log(`✓ ${label}`); else { console.log(`✗ ${label}${d ? ' — ' + d : ''}`); failed++; } };
for (const level of ['warn', 'error']) {
  const original = console[level];
  console[level] = (...args) => (/^\[(wa|whatsapp|errorLog|auth|throttle)/.test(String(args[0])) ? undefined : original(...args));
}

process.env.JWT_SECRET = 'probe-secret';
process.env.APP_URL = 'https://www.8legs.test';

/* ── the database ── */
const db = { wa: {}, conflict: false, agents: [], verifyHit: false, claim: [] };
const access = accessStub({
  users: { u1: { org: 'o1', role: 'admin' }, u2: { org: 'o1', role: 'member', access: 'view' } },
  item: () => ({ org: 'o1', user: 'u1' }),
});
globalThis.__db = (text, p) => {
  const a = access(text, p);
  if (a !== undefined) return a;
  const t = text.replace(/\s+/g, ' ').trim();
  if (t.startsWith("select data->'whatsapp' as wa from agents where id")) return [{ wa: db.wa }];
  if (t.startsWith("update agents set data = jsonb_set(data, '{whatsapp}'")) { db.wa = JSON.parse(p[0]); return []; }
  if (t.startsWith("select id from agents where data->'whatsapp'->>'phoneNumberId'")) return db.conflict ? [{ id: 'someone-else' }] : [];
  if (t.startsWith("select 1 from agents where data->'whatsapp'->>'verifyToken'")) return db.verifyHit ? [{ '?column?': 1 }] : [];
  if (t.startsWith('select id, data, user_id from agents where data->')) return db.agents;
  if (t.startsWith('insert into whatsapp_messages')) return db.claim;
  return [];
};

/* ── Meta, stood in for ── */
const meta = { calls: [], numberOk: true, numbers: [{ id: '555000111', display_phone_number: '+972 50-000-0111', verified_name: 'Dana Bakery' }], registerOk: true, subscribeOk: true };
globalThis.fetch = async (url, opts = {}) => {
  const u = new URL(String(url));
  const call = { path: u.pathname, query: Object.fromEntries(u.searchParams), method: opts.method || 'GET', auth: (opts.headers || {}).Authorization || '', body: opts.body ? JSON.parse(opts.body) : null };
  meta.calls.push(call);
  const json = (status, body) => ({ ok: status < 400, status, json: async () => body });
  const path = u.pathname.replace(/^\/v\d+\.\d+\//, '');
  if (path === 'oauth/access_token') {
    return call.query.code === 'good-code' && call.query.client_secret === 'platform-secret'
      ? json(200, { access_token: 'BIZ-TOKEN', token_type: 'bearer' })
      : json(400, { error: { message: 'Invalid verification code format.', code: 100 } });
  }
  if (path === '999888/phone_numbers') return json(200, { data: meta.numbers });
  if (path === '999888/subscribed_apps') return meta.subscribeOk ? json(200, { success: true }) : json(400, { error: { message: 'No permission' } });
  if (path === '555000111/register') return meta.registerOk ? json(200, { success: true }) : json(400, { error: { message: 'Two step verification PIN Mismatch.' } });
  if (path === '555000111') {
    return meta.numberOk && call.auth === 'Bearer GOOD-TOKEN-0123456789abc'
      ? json(200, { display_phone_number: '+972 50-000-0111', verified_name: 'Dana Bakery', id: '555000111' })
      : json(401, { error: { message: 'Invalid OAuth access token.', code: 190 } });
  }
  if (/\/messages$/.test(path)) return json(200, { messages: [{ id: 'wamid.out' }] });
  return json(404, { error: { message: `probe: no route for ${path}` } });
};

const { signJWT } = await import(`${ROOT}/api/_auth.js`);
const { default: waRoute } = await import(`${ROOT}/api/agents/[id]/whatsapp.js`);
const { mergeInto } = await import(`${ROOT}/api/_branches.js`);
const { default: webhook } = await import(`${ROOT}/api/whatsapp/webhook.js`);

const res = () => ({
  statusCode: 200, headers: {}, body: undefined,
  status(c) { this.statusCode = c; return this; },
  setHeader(k, v) { this.headers[k.toLowerCase()] = v; return this; },
  send(b) { this.body = b; return this; }, json(b) { this.body = b; return this; }, end() { return this; },
});
const ADMIN = `Bearer ${signJWT({ userId: 'u1', username: 'ori' })}`;
const VIEWER = `Bearer ${signJWT({ userId: 'u2', username: 'eve' })}`;
const call = async (method, body, { as = ADMIN, query = {} } = {}) => {
  const r = res();
  await waRoute({ method, body, query: { id: 'ag1', ...query }, headers: { authorization: as, host: 'evil.test' } }, r);
  return r;
};
const leaks = (r) => /BIZ-TOKEN|GOOD-TOKEN|appsecret0123456789|"pin"/.test(JSON.stringify(r.body || {}));

/* ── 1. not set up, and who may do what ─────────────────────────────────── */
delete process.env.META_APP_ID; delete process.env.META_APP_SECRET; delete process.env.META_WA_CONFIG_ID;
let r = await call('GET');
ok(r.statusCode === 200 && r.body.connected === false && r.body.meta === null, 'with no Meta app set up, the tab says so (meta: null)', JSON.stringify(r.body));
ok(r.body.webhookUrl === 'https://www.8legs.test/api/whatsapp/webhook', 'the webhook address is the platform\'s own, not the Host a request claims', r.body.webhookUrl);
r = await call('POST', { action: 'meta', code: 'good-code', wabaId: '999888', phoneNumberId: '555000111' });
ok(r.statusCode === 400 && r.body.code === 'META_NOT_SET_UP', 'Continue with Facebook is refused until the platform\'s Meta app is set up');
r = await call('POST', { action: 'manual', phoneNumberId: '555000111', accessToken: 'GOOD-TOKEN-0123456789abc', appSecret: 'appsecret0123456789' }, { as: VIEWER });
ok(r.statusCode === 403 && Object.keys(db.wa).length === 0, 'someone who may only view the chatbot cannot connect a number');

/* ── 2. by hand ──────────────────────────────────────────────────────────── */
r = await call('POST', { action: 'manual', phoneNumberId: '555000111', accessToken: 'SOMEONE-ELSES-NUMBER-xxxxxxxx', appSecret: 'appsecret0123456789' });
ok(r.statusCode === 400 && /Meta refused/.test(r.body.error) && Object.keys(db.wa).length === 0, 'a token that cannot reach the number is refused, and nothing is stored', JSON.stringify(r.body));
r = await call('POST', { action: 'manual', phoneNumberId: '+972500000111', accessToken: 'GOOD-TOKEN-0123456789abc', appSecret: 'appsecret0123456789' });
ok(r.statusCode === 400 && /phone number ID/.test(r.body.error), 'the phone number itself, instead of its ID, is refused with a pointer to the ID');
db.conflict = true;
r = await call('POST', { action: 'manual', phoneNumberId: '555000111', accessToken: 'GOOD-TOKEN-0123456789abc', appSecret: 'appsecret0123456789' });
ok(r.statusCode === 409 && Object.keys(db.wa).length === 0, 'a number another chatbot holds is refused (409)');
db.conflict = false;
r = await call('POST', { action: 'manual', phoneNumberId: '555000111', accessToken: 'GOOD-TOKEN-0123456789abc', appSecret: 'appsecret0123456789' });
ok(r.statusCode === 200 && r.body.connected && r.body.via === 'manual' && r.body.enabled && r.body.displayPhoneNumber === '+972 50-000-0111',
  'details that reach the number connect it, switched on, with the number as Meta shows it', JSON.stringify(r.body));
ok(db.wa.accessToken === 'GOOD-TOKEN-0123456789abc' && db.wa.appSecret === 'appsecret0123456789' && db.wa.verifyToken.length >= 16 && db.wa.connectedBy === 'u1',
  'the token and app secret are stored, and a verify token is made for the person to paste into Meta');
ok(!/GOOD-TOKEN|appsecret0123456789/.test(JSON.stringify(r.body)) && r.body.verifyToken === db.wa.verifyToken, 'the answer carries the verify token to paste, never the access token or app secret');
const verifyToken = db.wa.verifyToken;
r = await call('POST', { action: 'manual', phoneNumberId: '555000111', accessToken: '', appSecret: '' });
ok(r.statusCode === 200 && db.wa.accessToken === 'GOOD-TOKEN-0123456789abc' && db.wa.appSecret === 'appsecret0123456789' && db.wa.verifyToken === verifyToken,
  'entering the same number again with empty secrets keeps the stored ones (and the verify token Meta already has)');
r = await call('GET', undefined, { as: VIEWER });
ok(r.statusCode === 200 && r.body.connected && r.body.verifyToken === '' && !leaks(r), 'a viewer sees the number but no secret, the verify token included');
r = await call('POST', { action: 'enabled', enabled: false });
ok(r.statusCode === 200 && db.wa.enabled === false && db.wa.accessToken === 'GOOD-TOKEN-0123456789abc', 'switching it off keeps the connection');
r = await call('GET', undefined, { query: { check: '1' } });
ok(r.body.health && r.body.health.ok === true, 'Check the connection asks Meta with the stored token');
meta.numberOk = false;
r = await call('GET', undefined, { query: { check: '1' } });
ok(r.body.health && r.body.health.ok === false && /expired|revoked/.test(r.body.health.error), 'an expired token is reported in plain words', JSON.stringify(r.body.health));
meta.numberOk = true;
r = await call('DELETE');
ok(r.statusCode === 200 && r.body.connected === false && !db.wa.accessToken && !db.wa.phoneNumberId, 'Disconnect forgets the number and its secrets');

/* ── 3. with a Meta account (Embedded Signup) ────────────────────────────── */
process.env.META_APP_ID = '1234567890';
process.env.META_APP_SECRET = 'platform-secret';
process.env.META_WA_CONFIG_ID = '4455667788';
process.env.META_WA_VERIFY_TOKEN = 'platform-verify-token';
r = await call('GET');
ok(r.body.meta && r.body.meta.appId === '1234567890' && r.body.meta.configId === '4455667788' && !JSON.stringify(r.body).includes('platform-secret'),
  'once set up, the browser gets the app id and configuration id, never the app secret');
r = await call('POST', { action: 'meta', code: 'bad-code', wabaId: '999888', phoneNumberId: '555000111' });
ok(r.statusCode === 400 && /refused the sign-in/.test(r.body.error) && !db.wa.phoneNumberId, 'a code Meta does not accept connects nothing');
r = await call('POST', { action: 'meta', code: 'good-code', wabaId: '999888', phoneNumberId: '777' + '000222' });
ok(r.statusCode === 400 && /not in the WhatsApp Business account/.test(r.body.error) && !db.wa.phoneNumberId, 'a number that is not in the account the person chose is refused');
r = await call('POST', { action: 'meta', code: 'good-code', wabaId: '../me', phoneNumberId: '555000111' });
ok(r.statusCode === 400 && !meta.calls.some(c => c.path.includes('..')), 'ids that are not digits never reach a Graph URL');
meta.calls.length = 0;
r = await call('POST', { action: 'meta', code: 'good-code', wabaId: '999888', phoneNumberId: '555000111', businessId: '42424242' });
ok(r.statusCode === 200 && r.body.via === 'meta' && r.body.enabled && !r.body.warning, 'a finished signup connects the number, switched on', JSON.stringify(r.body));
ok(meta.calls.some(c => c.path.endsWith('/999888/subscribed_apps') && c.method === 'POST' && c.auth === 'Bearer BIZ-TOKEN'), 'the platform\'s app is subscribed to the account\'s messages with the business\'s token');
const reg = meta.calls.find(c => c.path.endsWith('/555000111/register'));
ok(reg && /^\d{6}$/.test(reg.body.pin) && reg.body.messaging_product === 'whatsapp' && db.wa.pin === reg.body.pin, 'the number is registered with a fresh six-digit PIN, which is kept');
ok(db.wa.accessToken === 'BIZ-TOKEN' && db.wa.appSecret === '' && db.wa.wabaId === '999888' && db.wa.businessId === '42424242' && db.wa.verifiedName === 'Dana Bakery',
  'the business\'s token is stored with the account; no app secret of its own (the platform\'s signs its webhooks)');
ok(!leaks(r), 'the answer carries neither the token nor the PIN');
meta.registerOk = false;
r = await call('POST', { action: 'meta', code: 'good-code', wabaId: '999888', phoneNumberId: '555000111' });
ok(r.statusCode === 200 && r.body.connected && /two-step verification/.test(r.body.warning || ''), 'a number Meta will not register is still connected, with a warning that says what to do', r.body.warning);
meta.registerOk = true;
meta.subscribeOk = false;
db.wa = {};
r = await call('POST', { action: 'meta', code: 'good-code', wabaId: '999888', phoneNumberId: '555000111' });
ok(r.statusCode === 502 && !db.wa.phoneNumberId, 'when Meta will not send the account\'s messages to the platform, nothing is connected');
meta.subscribeOk = true;

/* ── 4. the webhook ──────────────────────────────────────────────────────── */
const verify = async (token) => {
  const r = res();
  await webhook({ method: 'GET', headers: { 'x-forwarded-for': '203.0.113.9' }, query: { 'hub.mode': 'subscribe', 'hub.verify_token': token, 'hub.challenge': '8675309' } }, r);
  return r;
};
r = await verify('platform-verify-token');
ok(r.statusCode === 200 && r.body === '8675309', 'Meta\'s handshake for the platform\'s app passes with the platform\'s verify token');
db.verifyHit = false;
r = await verify('platform-verify-tokeX');
ok(r.statusCode === 403, 'a near miss of it does not');

const deliver = async (secret, wa) => {
  db.agents = [{ id: 'ag1', data: { whatsapp: { enabled: true, phoneNumberId: '555000111', ...wa } }, user_id: null }];
  db.claim = [{ message_id: 'wamid.1' }];
  const payload = { entry: [{ changes: [{ value: { metadata: { phone_number_id: '555000111' }, messages: [{ id: 'wamid.1', from: '972500000009', type: 'reaction' }] } }] }] };
  const sig = 'sha256=' + crypto.createHmac('sha256', secret).update(JSON.stringify(payload)).digest('hex');
  const r = res();
  await webhook({ method: 'POST', readable: false, body: payload, headers: { 'x-hub-signature-256': sig, host: 'x.test' } }, r);
  return r.statusCode;
};
ok((await deliver('platform-secret', { via: 'meta', accessToken: 'BIZ-TOKEN', appSecret: '' })) === 200, 'a number connected through Meta is routed by the platform\'s app secret');
ok((await deliver('some-other-secret', { via: 'meta', accessToken: 'BIZ-TOKEN', appSecret: 'some-other-secret' })) === 401,
  'a Meta-connected number ignores an app secret stored on it: only the platform\'s signs for it');
ok((await deliver('appsecret0123456789', { via: 'manual', appSecret: 'appsecret0123456789' })) === 200, 'a number entered by hand is still routed by its own app secret');
ok((await deliver('platform-secret', { via: 'manual', appSecret: 'appsecret0123456789' })) === 401, 'the platform\'s secret does not sign for a number entered by hand');
delete process.env.META_APP_SECRET;
ok((await deliver('', { via: 'meta', accessToken: 'BIZ-TOKEN' })) === 401, 'with the platform\'s secret gone, nothing is accepted for a Meta-connected number (an empty key signs nothing)');
process.env.META_APP_SECRET = 'platform-secret';

/* ── 5. drafts never move or switch off a number ─────────────────────────── */
const main = { id: 'ag1', name: 'Live', whatsapp: { enabled: true, via: 'meta', phoneNumberId: '555000111', accessToken: 'BIZ-TOKEN', wabaId: '999888' } };
const draft = { id: 'ag1', name: 'Draft', whatsapp: { enabled: false, phoneNumberId: '', accessToken: '', appSecret: '', verifyToken: '' } };
const merged = mergeInto(main, draft);
ok(merged.name === 'Draft' && merged.whatsapp.enabled === true && merged.whatsapp.via === 'meta' && merged.whatsapp.accessToken === 'BIZ-TOKEN' && merged.whatsapp.wabaId === '999888',
  'publishing a draft opened before the number was connected keeps it connected and answering', JSON.stringify(merged.whatsapp));

let stored = { ...main };
globalThis.__db = (text, p) => {
  const a = access(text, p);
  if (a !== undefined) return a;
  const t = text.replace(/\s+/g, ' ').trim();
  if (t.startsWith('select data, user_id from agents where id')) return [{ data: stored, user_id: 'u1' }];
  if (t.startsWith('update agents set data =')) { stored = JSON.parse(p[0]); return []; }
  if (t.startsWith("select id from agents where data->'whatsapp'->>'phoneNumberId'")) return [];
  return [];
};
const { saveAgent } = await import(`${ROOT}/api/_branches.js`);
await saveAgent({ agentId: 'ag1', user: { userId: 'u1' }, branch: 'main', data: { ...draft, name: 'Edited on main' } });
ok(stored.name === 'Edited on main' && stored.whatsapp.accessToken === 'BIZ-TOKEN' && stored.whatsapp.enabled === true,
  'saving an editor\'s copy straight to main keeps the number as stored');
await saveAgent({ agentId: 'ag1', user: { userId: 'u1' }, branch: 'main', data: { ...stored, whatsapp: { ...stored.whatsapp, enabled: false } }, whatsapp: 'given' });
ok(stored.whatsapp.enabled === false && stored.whatsapp.accessToken === 'BIZ-TOKEN', 'a CLI push (whatsapp: given) can still switch the number off');

console.log(failed ? `\n${failed} FAILURE(S)` : '\nall good');
process.exit(failed ? 1 : 0);

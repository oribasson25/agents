/**
 * The automation's Studio step (api/_automationConnected.js studioStep,
 * api/automation-studio.js): a picture, a presentation or a video made in
 * 8Legs Studio while the run waits, parked.
 *
 *   - its rules, and that it parks and is never made twice by a retry;
 *   - it asks the Studio function with the internal secret, as the person the
 *     run acts for; testing it on its own only plans it;
 *   - it looks again until the creation is ready, hands on whole addresses
 *     (and a small picture as a file to attach), and fails plainly when the
 *     Studio failed or the time ran out;
 *   - the function answers only an internal call, only for someone in the
 *     organization who may make things, and finds what was made;
 *   - the Studio's code is bundled with its own function, not the automations.
 *
 *   node --import ./probes/stub-db.mjs probes/automation-studio-probe.mjs
 */
process.env.JWT_SECRET = 'studio-step-probe-secret';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { accessStub } from './access-stub.mjs';

const ROOT = new URL('..', import.meta.url).pathname.replace(/\/$/, '');
const { internalSecret } = await import(`${ROOT}/api/_auth.js`);
const { checkAutomation, PARKING, STUDIO_STEP } = await import(`${ROOT}/api/_automationSpec.js`);
const { changesTheWorld } = await import(`${ROOT}/api/_automationEngine.js`);
const { CONNECTED_RUNNERS } = await import(`${ROOT}/api/_automationConnected.js`);
const { fileAllowed } = await import(`${ROOT}/api/_studioStore.js`);

let passed = 0;
const check = async (name, fn) => {
  try { await fn(); passed++; }
  catch (err) { console.error(`✗ ${name}\n  ${err.stack || err.message}`); process.exitCode = 1; }
};
const rejects = async (promise, words) => {
  try { await promise; } catch (err) { assert.match(err.message, words); return err; }
  assert.fail(`should have failed with ${words}`);
};

/* ─────────────────── an in-memory database ─────────────────── */

const people = { a: { org: 'o1', role: 'admin', username: 'Ann' }, v: { org: 'o1', role: 'member', access: 'view', username: 'Vic' }, x: { org: 'o2', role: 'admin', username: 'Xi' } };
const access = accessStub({ users: people, strict: true });
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
const db = {
  creations: [
    { id: 'cr_img', org_id: 'o1', kind: 'image', title: 'Weekly offer', status: 'ready', doc: { base: 'as_aaaaaaaaaaaaaaaa', variations: ['as_aaaaaaaaaaaaaaaa', 'as_bbbbbbbbbbbbbbbb'] }, thumb: 'as_aaaaaaaaaaaaaaaa', cost_usd: 0.08 },
    { id: 'cr_vid', org_id: 'o1', kind: 'video', title: 'Clip', status: 'ready', doc: { v: 2, pick: 't1', seconds: 8 }, thumb: null, cost_usd: 0 },
    { id: 'cr_deck', org_id: 'o1', kind: 'presentation', title: 'Deck', status: 'ready', doc: { slides: [{}, {}, {}] }, thumb: null, cost_usd: 0.02 },
  ],
  jobs: [{ id: 'j1', creation_id: 'cr_vid', org_id: 'o1', target: 't1', kind: 'clip', model: 'm', status: 'failed', progress: null, asset_id: null, error: 'the model refused the prompt', created_at: new Date() }],
  kits: [{ id: 'kit_1', org_id: 'o1', name: '8Legs', is_default: true, kit: {} }],
};
globalThis.__db = (text, p) => {
  const known = access(text, p);
  if (known) return known;
  const t = String(text).replace(/\s+/g, ' ').trim();
  if (t.startsWith('select c.*, u.username as created_by_name from studio_creations')) return db.creations.filter((c) => c.id === p[0] && c.org_id === p[1]);
  if (t.startsWith('select id, org_id, creation_id, kind, mime, name, size')) return p[0] === 'as_aaaaaaaaaaaaaaaa' ? [{ id: p[0], org_id: 'o1', kind: 'image', mime: 'image/png', name: 'x.png', size: PNG.length, parts: 1 }] : [];
  if (t.startsWith('select n, data from studio_asset_parts')) return [{ n: 0, data: PNG.toString('base64') }];
  if (t.startsWith('select id, target, kind, model, status, progress, asset_id, error')) return db.jobs.filter((j) => j.creation_id === p[0] && j.org_id === p[1]);
  if (t.startsWith('select * from studio_brand_kits where org_id')) return db.kits.filter((k) => k.org_id === p[0]);
  return [];
};

/* ─────────────────── the step's rules ─────────────────── */

const def = (config) => ({
  name: 'x', trigger: { type: 'manual' },
  steps: [{ id: 's', type: 'studio', name: '', config: { kind: 'image', words: 'This week\'s post', brandKit: '', aspect: '1:1', count: 1, slides: 8, seconds: 8, waitMinutes: 0, ...config } }],
  edges: [{ from: 'trigger', to: 's', port: 'out' }],
});
const problems = (config) => checkAutomation(def(config)).errors.join(' | ');

await check('a complete Studio step is valid; it parks, and a retry never makes it twice', () => {
  assert.equal(problems({}), '');
  assert.ok(PARKING.has('studio'));
  assert.equal(changesTheWorld(def({}).steps[0], def({})), true);
});

await check('it says what it makes, from words, in sizes the Studio makes', () => {
  assert.match(problems({ kind: 'gif' }), /picture \("image"\), a "presentation" or a "video"/);
  assert.match(problems({ words: ' ' }), /needs the words/);
  assert.match(problems({ aspect: '2:1' }), /aspect is one of/);
  assert.match(problems({ count: 5 }), /1 to 4 pictures/);
  assert.match(problems({ kind: 'presentation', slides: 40 }), /3 to 25 slides/);
  assert.match(problems({ kind: 'video', seconds: 60 }), /2 to 45 seconds/);
  assert.match(problems({ waitMinutes: 500 }), /at most 180 minutes/);
  assert.equal(problems({ count: '{{trigger.body.n}}' }), '', 'a reference is checked when the run gets to it');
  assert.equal(problems({ kind: 'video', count: 9 }), '', 'a picture\'s count means nothing to a video');
});

/* ─────────────────── the step ─────────────────── */

const ctxWith = (answer, extra = {}) => {
  const asked = [];
  const fetch = async (url, init) => {
    asked.push({ url, secret: init.headers['X-Internal-Secret'], body: JSON.parse(init.body) });
    return { status: 200, json: async () => (typeof answer === 'function' ? answer(JSON.parse(init.body)) : answer) };
  };
  return { asked, ctx: { baseUrl: 'https://app.test/', orgId: 'o1', ownerId: 'owner', actorId: 'a', fetch, ...extra } };
};

await check('it starts the making as the person the run acts for, and the run waits, parked', async () => {
  const { asked, ctx } = ctxWith({ id: 'cr_1', kind: 'image', title: 'Weekly offer', estimate: { usd: 0.12 }, status: 'making' }, { now: () => 1_000_000 });
  const r = await CONNECTED_RUNNERS.studio({ kind: 'image', words: ' Sale on {{x}} ', brandKit: ' 8Legs ', aspect: '1:1', count: '3', waitMinutes: 0 }, ctx);
  assert.equal(asked[0].url, 'https://app.test/api/automation-studio');
  assert.equal(asked[0].secret, internalSecret());
  assert.deepEqual(asked[0].body, { orgId: 'o1', userId: 'a', op: 'start', kind: 'image', words: 'Sale on {{x}}', brandKit: '8Legs', model: 'auto', improve: true, settings: { aspect: '1:1', count: 3 }, planOnly: false });
  assert.deepEqual(r.park, { kind: 'studio', creationId: 'cr_1', studioKind: 'image', startedAt: 1_000_000, until: 1_000_000 + STUDIO_STEP.waitMinutes.image * 60000, checkAt: 1_000_000 + 20000 });
  assert.equal(r.waitingOutput.link, 'https://app.test/app#studio/cr_1');
});

await check('a video waits 30 minutes by default and looks again each minute; its length is bounded', async () => {
  const { asked, ctx } = ctxWith({ id: 'cr_2', kind: 'video', title: 'Clip', status: 'making' }, { now: () => 0 });
  const r = await CONNECTED_RUNNERS.studio({ kind: 'video', words: 'A clip', seconds: 400, aspect: 'wide' }, ctx);
  assert.deepEqual(asked[0].body.settings, { seconds: 45 });
  assert.equal(r.park.until, 30 * 60000);
  assert.equal(r.park.checkAt, 60000);
});

await check('tested on its own, it only plans: the price, and nothing made', async () => {
  const { asked, ctx } = ctxWith({ id: 'cr_3', kind: 'presentation', title: 'Deck', estimate: { usd: 0.4, minutes: 2 }, status: 'planned', mediaReady: false, mediaWhy: 'no 8Legs tokens' }, { single: true });
  const r = await CONNECTED_RUNNERS.studio({ kind: 'presentation', words: 'A deck', slides: 5 }, ctx);
  assert.equal(asked[0].body.planOnly, true);
  assert.equal(r.port, 'out');
  assert.equal(r.output.planned, true);
  assert.deepEqual(r.output.estimate, { usd: 0.4, minutes: 2 });
  assert.equal(r.output.cannotMake, 'no 8Legs tokens');
  assert.match(r.output.note, /only plans it/);
});

const parked = { kind: 'studio', creationId: 'cr_1', studioKind: 'image', startedAt: 0, until: 10 * 60000, checkAt: 20000 };

await check('once ready it goes on with whole addresses, and a small picture as a file to attach', async () => {
  const { asked, ctx } = ctxWith({ id: 'cr_1', kind: 'image', title: 'Weekly offer', status: 'ready', image: '/api/studio?file=a', images: ['/api/studio?file=a', '/api/studio?file=b'], file: { name: 'Weekly offer.png', mime: 'image/png', data: 'iVBO' }, size: 70, costUsd: 0.08 }, { parked, now: () => 30000 });
  const r = await CONNECTED_RUNNERS.studio({ kind: 'image', words: 'x' }, ctx);
  assert.deepEqual(asked[0].body, { orgId: 'o1', userId: 'a', op: 'status', id: 'cr_1' });
  assert.equal(r.port, 'out');
  assert.equal(r.output.image, 'https://app.test/api/studio?file=a');
  assert.deepEqual(r.output.images, ['https://app.test/api/studio?file=a', 'https://app.test/api/studio?file=b']);
  assert.deepEqual(r.output.file, { name: 'Weekly offer.png', mime: 'image/png', data: 'iVBO' });
  assert.equal(r.output.link, 'https://app.test/app#studio/cr_1');
  const { mailFiles } = await import(`${ROOT}/api/_mail.js`);
  assert.equal(mailFiles(r.output.file)[0].name, 'Weekly offer.png', 'an email step attaches it as it is');
});

await check('a presentation hands on its PowerPoint, a video its file', async () => {
  let { ctx } = ctxWith({ id: 'cr_d', kind: 'presentation', title: 'Deck', status: 'ready', slides: 6, pptx: '/api/studio?export=pptx&id=cr_d', image: null }, { parked: { ...parked, studioKind: 'presentation' }, now: () => 1 });
  let r = await CONNECTED_RUNNERS.studio({}, ctx);
  assert.equal(r.output.pptx, 'https://app.test/api/studio?export=pptx&id=cr_d');
  assert.equal(r.output.slides, 6);
  ({ ctx } = ctxWith({ id: 'cr_v', kind: 'video', title: 'Clip', status: 'ready', video: '/api/studio?file=v', seconds: 8 }, { parked: { ...parked, studioKind: 'video' }, now: () => 1 }));
  r = await CONNECTED_RUNNERS.studio({}, ctx);
  assert.equal(r.output.video, 'https://app.test/api/studio?file=v');
});

await check('still being made: it looks again; past its time, or failed, it says so with the Studio page', async () => {
  let { ctx } = ctxWith({ id: 'cr_1', kind: 'image', status: 'making' }, { parked, now: () => 60000 });
  let r = await CONNECTED_RUNNERS.studio({}, ctx);
  assert.deepEqual(r.park, { ...parked, checkAt: 80000 });
  ({ ctx } = ctxWith({ id: 'cr_1', kind: 'image', status: 'making' }, { parked, now: () => 10 * 60000 }));
  await rejects(CONNECTED_RUNNERS.studio({}, ctx), /not ready after 10 minutes.*app#studio\/cr_1/);
  ({ ctx } = ctxWith({ id: 'cr_1', kind: 'image', status: 'failed', failure: 'no tokens left' }, { parked, now: () => 60000 }));
  await rejects(CONNECTED_RUNNERS.studio({}, ctx), /could not make it: no tokens left/);
  ({ ctx } = ctxWith({ error: 'the person this automation acts for is no longer in the organization' }, { parked, now: () => 1 }));
  await rejects(CONNECTED_RUNNERS.studio({}, ctx), /no longer in the organization/);
});

/* ─────────────────── the function ─────────────────── */

const { default: studioFn, STUDIO_STEP_LIMITS } = await import(`${ROOT}/api/automation-studio.js`);
const call = async (method, headers, body) => {
  const res = { statusCode: 200, status(c) { this.statusCode = c; return this; }, json(v) { this.payload = v; return this; }, end() { return this; } };
  await studioFn({ method, headers, body }, res);
  return res;
};
const S = { 'x-internal-secret': internalSecret() };

await check('the Studio function answers only an internal call', async () => {
  assert.equal((await call('POST', {}, {})).statusCode, 401);
  assert.equal((await call('POST', { 'x-internal-secret': 'guess' }, {})).statusCode, 401);
  assert.equal((await call('GET', S)).statusCode, 405);
});

await check('only for someone in the organization who may make things in the Studio; a brand kit by its name', async () => {
  assert.match((await call('POST', S, { op: 'status', orgId: 'o1', userId: 'x', id: 'cr_img' })).payload.error, /no longer in the organization/);
  assert.match((await call('POST', S, { op: 'status', orgId: 'o1', userId: '', id: 'cr_img' })).payload.error, /no longer in the organization/);
  assert.match((await call('POST', S, { op: 'start', orgId: 'o1', userId: 'v', kind: 'image', words: 'x' })).payload.error, /Vic cannot make things in the Studio/);
  assert.match((await call('POST', S, { op: 'start', orgId: 'o1', userId: 'a', kind: 'image', words: 'x', brandKit: 'Other' })).payload.error, /no brand kit named "Other".*there are: 8Legs/);
  assert.match((await call('POST', S, { op: 'status', orgId: 'o2', userId: 'x', id: 'cr_img' })).payload.error, /No such creation/, 'another organization\'s creation is not found');
});

await check('a ready picture: its addresses, signed, and the picture itself when small', async () => {
  const got = (await call('POST', S, { op: 'status', orgId: 'o1', userId: 'a', id: 'cr_img' })).payload;
  assert.equal(got.status, 'ready', JSON.stringify(got));
  assert.equal(got.images.length, 2);
  const u = new URL(got.image, 'https://x');
  assert.ok(fileAllowed(u.searchParams.get('file'), u.searchParams.get('exp'), u.searchParams.get('sig')));
  assert.deepEqual(got.file, { name: 'Weekly offer.png', mime: 'image/png', data: PNG.toString('base64') });
  assert.ok(STUDIO_STEP_LIMITS.inlineBytes < 1024 * 1024, 'inside a step\'s 1 MB');
});

await check('a presentation\'s PowerPoint link lasts a week; a video whose take failed is a failure', async () => {
  const deck = (await call('POST', S, { op: 'status', orgId: 'o1', userId: 'a', id: 'cr_deck' })).payload;
  assert.equal(deck.slides, 3);
  const exp = Number(new URL(deck.pptx, 'https://x').searchParams.get('exp'));
  assert.ok(exp * 1000 - Date.now() > 6.9 * 86400e3, 'a week');
  const vid = (await call('POST', S, { op: 'status', orgId: 'o1', userId: 'a', id: 'cr_vid' })).payload;
  assert.equal(vid.status, 'failed');
  assert.match(vid.failure, /refused/);
  assert.equal(vid.error, undefined, 'the function itself did not fail');
});

await check('the Studio\'s code is bundled with its own function, not with the automations', () => {
  const connected = fs.readFileSync(`${ROOT}/api/_automationConnected.js`, 'utf8');
  assert.ok(!/['"]\.\/_studio(Store|Gen|Plan)?\.js['"]/.test(connected));
  const vercel = JSON.parse(fs.readFileSync(`${ROOT}/vercel.json`, 'utf8'));
  assert.ok(vercel.functions['api/automation-studio.js'].maxDuration >= 300, 'a presentation is made after the answer, within the function\'s time');
  assert.ok(Object.keys(vercel.functions).length <= 50);
});

console.log(`${process.exitCode ? '✗' : '✓'} Studio step: ${passed} passed`);
process.exit(process.exitCode || 0);

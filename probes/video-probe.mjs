/**
 * Video calls (api/_video.js, api/video/[agentId].js, api/_videoPage.js, and
 * what they add to api/_voiceCall.js and api/_agentRunner.js): settings and
 * sites checked, pictures checked, what the chatbot is told, the pictures sent
 * with the person's words and the line about them searched with them, the
 * note that stands in for them afterwards, the call's token, the page and its
 * headers, and who may call the ops. No network, no database: fetch is a
 * stand-in and the database is the stub in neon-stub.mjs.
 *
 *   node --import ./probes/stub-db.mjs probes/video-probe.mjs
 */
import assert from 'node:assert/strict';
import { seal } from '../api/_connections.js';

let passed = 0;
const check = async (name, fn) => {
  try { await fn(); passed++; } catch (err) { console.error(`✗ ${name}\n  ${err.stack || err.message}`); process.exitCode = 1; }
};

/* ── the database stub ── */
let agentRow = null;
const searched = [];
globalThis.__db = (text, params) => {
  if (/select \* from platform_billing/.test(text)) return [{ openrouter_key: seal('sk-or-v1-PLATFORM'), default_model: 'anthropic/claude-haiku-5.5', monthly_ceiling_usd: '50' }];
  if (/left join org_model_keys k on k.org_id = o.id/.test(text)) return [{ model_source: 'platform', platform_enabled: true, provider: null, api_key: null, default_model: null }];
  if (/with want as \(/.test(text)) return [{ wanted: [{ scope: 'platform', key: '', amt: params[params.length - 1] }], held: ['platform'] }];
  if (/select data, user_id, org_id from agents where id/.test(text)) return agentRow && params[0] === agentRow.id ? [agentRow] : [];
  if (/count\(\*\)::int as docs/.test(text)) return [{ docs: 3, chars: 90000, bare: 0 }];
  if (/from knowledge_chunks c join documents d/.test(text)) { searched.push(params.map(String).join(' ')); return []; }
  return [];
};

const video = await import('../api/_video.js');
const runner = await import('../api/_agentRunner.js');
const { voiceTurn, SEEN_WAIT_MS } = await import('../api/_voiceCall.js');
const { cleanSettings } = await import('../api/voice.js');
const page = await import('../api/_videoPage.js');
const endpoint = await import('../api/video/[agentId].js');

/* A JPEG as far as the checks go: FF D8 FF, then bytes. */
const jpeg = (n = 400, fill = 7) => { const b = Buffer.alloc(n, fill); b[0] = 0xff; b[1] = 0xd8; b[2] = 0xff; return b.toString('base64'); };
const CFG = { provider: 'openrouter', model: 'anthropic/claude-haiku-5.5', defaultModel: 'anthropic/claude-haiku-5.5', ready: true, orgId: 'org-1' };
const META = { orgId: 'org-1', ownerId: 'u1', source: 'video', itemType: 'agent', itemId: 'a1', public: true };

/* ── settings ── */

await check('video settings: off by default, any website, both ways to show, ten minutes, and never neither camera nor screen', () => {
  assert.deepEqual(video.cleanVideo(undefined), { enabled: false, camera: true, screen: true, restrict: false, sites: [], hint: '', minutes: 10 });
  const v = video.cleanVideo({ enabled: true, camera: false, screen: false, minutes: 99, hint: '  ראוטרים\u0007  ' });
  assert.equal(v.camera, true, 'with both off, the camera stays');
  assert.equal(v.minutes, 10, 'out of range falls back');
  assert.equal(v.hint, 'ראוטרים');
  assert.equal(video.cleanVideo({ minutes: 25 }).minutes, 25);
  assert.equal(video.cleanVideo({ hint: 'x'.repeat(900) }).hint.length, 400);
});

await check('a site is a scheme, a host and a port, and nothing that could add to the header', () => {
  assert.equal(video.cleanSite('shop.example.com'), 'https://shop.example.com');
  assert.equal(video.cleanSite('HTTPS://Example.com/'), 'https://example.com');
  assert.equal(video.cleanSite('*.example.co.il'), 'https://*.example.co.il');
  assert.equal(video.cleanSite('http://example.com'), 'https://example.com', 'a site on the internet is https');
  assert.equal(video.cleanSite('localhost:3000'), 'http://localhost:3000', 'one\'s own computer may be http');
  for (const bad of ['example.com; script-src *', "'self'", 'example.com/path', 'javascript:alert(1)', '*', 'a..b', 'ex ample.com', 'example.com:99999', '']) {
    assert.equal(video.cleanSite(bad), '', bad);
  }
  assert.deepEqual(video.cleanVideo({ sites: ['a.com', 'A.com', 'bad site', 'b.com'] }).sites, ['https://a.com', 'https://b.com']);
});

await check('frame-ancestors: any site, or only the sites listed and the platform itself', () => {
  assert.equal(video.frameAncestors(video.cleanVideo({})), '', 'not restricted: none at all, so a page opened from a file may frame it too');
  assert.equal(video.frameAncestors(video.cleanVideo({ restrict: false, sites: ['a.com'] })), '', 'switched off, the list kept');
  assert.equal(video.frameAncestors({ restrict: true, sites: ['https://a.com', 'x; y'] }), "'self' https://a.com");
  assert.equal(video.frameAncestors(video.cleanVideo({ restrict: true, sites: [] })), "'self'", 'restricted with none listed: no other site');
  assert.equal(video.frameAncestors(null), '');
  /* Saved before there was a switch: a list meant only those sites. */
  assert.equal(video.cleanVideo({ sites: ['a.com'] }).restrict, true);
  assert.equal(video.cleanVideo({ sites: [] }).restrict, false);
  assert.equal(video.cleanVideo({ restrict: 'yes', sites: [] }).restrict, false);
});

/* ── pictures ── */

await check('pictures: JPEGs only, at most three (the last ones), a source and a facing that are known', () => {
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, ...Buffer.alloc(200)]).toString('base64');
  const out = video.cleanFrames([
    { data: jpeg(), source: 'camera', facing: 'user' },
    { data: png, source: 'camera' },
    { data: jpeg(), source: 'screen', facing: 'user' },
    { data: 'not base64!!', source: 'camera' },
    { data: jpeg(), source: 'microwave', facing: 'sideways' },
    { data: jpeg(), source: 'camera', facing: 'environment' },
  ]);
  assert.equal(out.length, 2, 'of the last three, the PNG is dropped');
  assert.deepEqual(out.map((f) => [f.source, f.facing]), [['camera', ''], ['camera', 'environment']]);
  assert.deepEqual(video.cleanFrames([{ data: jpeg(560000), source: 'camera' }]), [], 'too big');
  assert.deepEqual(video.cleanFrames('x'), []);
});

await check('the chatbot is told where each picture came from and when, and gets the pictures before the words', () => {
  const frames = video.cleanFrames([{ data: jpeg(), source: 'screen' }, { data: jpeg(), source: 'camera', facing: 'user' }]);
  const parts = video.framesForModel(frames);
  assert.equal(parts.length, 4);
  assert.match(parts[0].text, /their shared screen, while they were speaking/);
  assert.match(parts[2].text, /their camera \(front, mirrored for them\), as they finished speaking/);
  assert.match(parts[3].image_url.url, /^data:image\/jpeg;base64,\/9j\//);
  const msgs = runner.withImages([{ role: 'system', content: 'S' }, { role: 'user', content: 'a' }, { role: 'assistant', content: 'b' }, { role: 'user', content: 'מה זה?' }], parts);
  assert.equal(msgs[1].content, 'a', 'earlier turns stay text');
  assert.equal(msgs[3].content.length, 5);
  assert.deepEqual(msgs[3].content[4], { type: 'text', text: 'מה זה?' });
  assert.equal(runner.withImages(msgs, []), msgs);
});

await check('the video block: still pictures, say only what is seen, mirror, privacy, the notes, and the hint', () => {
  const told = video.videoInstructions({ hint: 'נתבים ונורות', camera: true, screen: false });
  assert.match(told, /^## Video/);
  assert.match(told, /with their camera\./);
  assert.match(told, /still pictures, not live video/);
  assert.match(told, /Never guess text or numbers you cannot read/);
  assert.match(told, /their left is the right side of the picture/);
  assert.match(told, /never say out loud passwords/);
  assert.match(told, /a note in square brackets/);
  assert.match(told, /expected to show you: נתבים ונורות/);
  assert.ok(!/"[^"]+"/.test(told), 'no quoted English example for a Hebrew call to copy');
});

await check('the note that stands in for the pictures: one line, no brackets of its own', () => {
  const frames = video.cleanFrames([{ data: jpeg(), source: 'screen' }]);
  assert.equal(video.seenNote('הגדרות [Wi-Fi]\nשגיאה 651', frames), '[showed on their screen: הגדרות Wi-Fi שגיאה 651]');
  assert.equal(video.seenNote('נתב', video.cleanFrames([{ data: jpeg(), source: 'camera' }])), '[showed on their camera: נתב]');
  assert.equal(video.seenNote('  ', frames), '');
});

await check('the line about the pictures is one call on the call\'s model, in Hebrew on a Hebrew call, counted', async () => {
  const realFetch = globalThis.fetch;
  const asked = [];
  globalThis.fetch = async (url, opts = {}) => {
    if (/\/models$/.test(String(url))) return { ok: true, status: 200, json: async () => ({ data: [] }), text: async () => '{"data":[]}' };
    if (/chat\/completions/.test(String(url))) {
      asked.push(JSON.parse(opts.body));
      const ev = { id: 'g', choices: [{ delta: { content: '"נתב TP-Link Archer AX55, נורית האינטרנט אדומה"\nעוד שורה' }, finish_reason: 'stop' }], usage: { prompt_tokens: 900, completion_tokens: 20, cost: 0.0002 } };
      return { ok: true, status: 200, headers: { get: () => null }, body: (async function* () { yield new TextEncoder().encode(`data: ${JSON.stringify(ev)}\n\n`); })() };
    }
    return { ok: false, status: 404, json: async () => ({}), text: async () => '' };
  };
  try {
    const line = await video.describeFrames({ cfg: CFG, meta: META, frames: video.cleanFrames([{ data: jpeg(), source: 'camera', facing: 'environment' }]), hint: 'נתבים', language: 'he', signal: new AbortController().signal });
    assert.equal(line, 'נתב TP-Link Archer AX55, נורית האינטרנט אדומה');
    const body = asked[0];
    assert.equal(body.model, 'anthropic/claude-haiku-5.5');
    assert.match(body.messages[0].content, /Write it in Hebrew/);
    assert.match(body.messages[0].content, /expected to show: נתבים/);
    assert.equal(body.messages[1].content[1].type, 'image_url');
    assert.equal(body.max_tokens, 120);
    assert.equal(await video.describeFrames({ cfg: CFG, meta: META, frames: [], signal: new AbortController().signal }), '', 'nothing shown, nothing asked');
  } finally { globalThis.fetch = realFetch; }
});

/* ── a turn with pictures ── */

const turnWith = async ({ frames = [], videoOn = true, describe, words = 'מה זה האור האדום?' }) => {
  const events = [];
  let asked = null;
  await voiceTurn({
    agent: { basePrompt: 'Base.', tools: [] }, agentId: 'a1', settings: { ...cleanSettings({}), language: 'he' }, history: [], prior: words,
    cfg: CFG, meta: META, baseUrl: 'http://x', signal: new AbortController().signal, emit: (e) => events.push(e),
    video: videoOn ? video.cleanVideo({ enabled: true, hint: 'נתבים' }) : null, frames, describe,
    runTurn: async (args) => { asked = args; args.onText('הנורה האדומה אומרת שאין חיבור.'); return { text: 'הנורה האדומה אומרת שאין חיבור.', tools: [], aborted: false, ended: false }; },
  });
  return { events, asked, kinds: events.map((e) => e.t) };
};
/* No speech in these turns: the stand-in for speaking answers with nothing. */
const quietFetch = async (url) => {
  if (/\/models$/.test(String(url)) || /audio\/speech\/models/.test(String(url)) || /output_modalities/.test(String(url))) return { ok: true, status: 200, json: async () => ({ data: [] }), text: async () => '{"data":[]}' };
  if (/audio\/speech$/.test(String(url))) return { ok: true, status: 200, headers: { get: (k) => (k.toLowerCase() === 'content-type' ? 'audio/pcm;rate=24000' : null) }, body: (async function* () { yield new Uint8Array([1, 0]); })() };
  return { ok: false, status: 404, json: async () => ({}), text: async () => '' };
};

await check('a turn with a picture: the chatbot gets it with the words, is told how seeing works, and its knowledge is searched with the line', async () => {
  const realFetch = globalThis.fetch;
  globalThis.fetch = quietFetch;
  try {
    const frames = video.cleanFrames([{ data: jpeg(), source: 'camera', facing: 'environment' }]);
    const { events, asked, kinds } = await turnWith({ frames, describe: async ({ frames: f, hint, language }) => { assert.equal(f.length, 1); assert.equal(hint, 'נתבים'); assert.equal(language, 'he'); return 'נתב TP-Link, נורית אדומה'; } });
    assert.equal(asked.images.length, 2, 'the label and the picture');
    assert.equal(asked.images[1].type, 'image_url');
    assert.equal(asked.lookup, 'נתב TP-Link, נורית אדומה');
    assert.match(asked.extraPrompt, /## Voice call[\s\S]*## Video/, 'the video block comes after the call\'s');
    assert.match(asked.extraPrompt, /expected to show you: נתבים/);
    const seen = events.find((e) => e.t === 'seen');
    assert.deepEqual(seen, { t: 'seen', text: 'נתב TP-Link, נורית אדומה', note: '[showed on their camera: נתב TP-Link, נורית אדומה]' });
    assert.ok(kinds.indexOf('seen') < kinds.indexOf('done'), 'the note comes before done, so the transport can keep it');
  } finally { globalThis.fetch = realFetch; }
});

await check('a line that comes late: the chatbot answers without waiting for it, and it still comes before done', async () => {
  const realFetch = globalThis.fetch;
  globalThis.fetch = quietFetch;
  try {
    const frames = video.cleanFrames([{ data: jpeg(), source: 'screen' }]);
    const t0 = Date.now();
    let answeredAt = 0;
    const events = [];
    await voiceTurn({
      agent: { basePrompt: 'Base.', tools: [] }, agentId: 'a1', settings: { ...cleanSettings({}), language: 'he' }, history: [], prior: 'מה כתוב פה?',
      cfg: CFG, meta: META, baseUrl: 'http://x', signal: new AbortController().signal, emit: (e) => events.push(e),
      video: video.cleanVideo({ enabled: true }), frames,
      describe: () => new Promise((r) => setTimeout(() => r('מסך הגדרות'), SEEN_WAIT_MS + 400)),
      runTurn: async (args) => { answeredAt = Date.now() - t0; assert.equal(args.lookup, ''); args.onText('רואה.'); return { text: 'רואה.', tools: [], aborted: false }; },
    });
    assert.ok(answeredAt >= SEEN_WAIT_MS - 50 && answeredAt < SEEN_WAIT_MS + 350, `answered after ${answeredAt} ms`);
    const kinds = events.map((e) => e.t);
    assert.ok(kinds.includes('seen') && kinds.indexOf('seen') < kinds.indexOf('done'));
  } finally { globalThis.fetch = realFetch; }
});

await check('nothing shown, or not a video call: no line is asked for, and no pictures or video block', async () => {
  const realFetch = globalThis.fetch;
  globalThis.fetch = quietFetch;
  try {
    let asks = 0;
    const describe = async () => { asks++; return 'x'; };
    const none = await turnWith({ frames: [], describe });
    assert.equal(asks, 0);
    assert.deepEqual(none.asked.images, []);
    assert.equal(none.asked.lookup, '');
    assert.match(none.asked.extraPrompt, /## Video/, 'a video call still says how seeing works');
    const voiceOnly = await turnWith({ frames: video.cleanFrames([{ data: jpeg(), source: 'camera' }]), videoOn: false, describe });
    assert.equal(asks, 0, 'pictures on a call that is not a video call are ignored');
    assert.deepEqual(voiceOnly.asked.images, []);
    assert.ok(!/## Video/.test(voiceOnly.asked.extraPrompt));
  } finally { globalThis.fetch = realFetch; }
});

await check('the model gets the picture in the person\'s last message, and knowledge is searched with the line too', async () => {
  const realFetch = globalThis.fetch;
  const bodies = [];
  globalThis.fetch = async (url, opts = {}) => {
    if (/\/models$/.test(String(url))) return { ok: true, status: 200, json: async () => ({ data: [] }), text: async () => '{"data":[]}' };
    if (/chat\/completions/.test(String(url))) {
      bodies.push(JSON.parse(opts.body));
      const ev = { id: 'g', choices: [{ delta: { content: 'זה אומר שאין חיבור.' }, finish_reason: 'stop' }], usage: { prompt_tokens: 1200, completion_tokens: 8, cost: 0.0003 } };
      return { ok: true, status: 200, headers: { get: () => null }, body: (async function* () { yield new TextEncoder().encode(`data: ${JSON.stringify(ev)}\n\n`); })() };
    }
    return { ok: false, status: 404, json: async () => ({}), text: async () => '' };
  };
  searched.length = 0;
  try {
    const parts = video.framesForModel(video.cleanFrames([{ data: jpeg(), source: 'camera', facing: 'environment' }]));
    const out = await runner.runVoiceTurn({
      agent: { basePrompt: 'Base.', apiConfig: CFG, tools: [] }, agentId: 'a1',
      messages: [{ role: 'user', content: '[showed on their camera: נתב]\nואיך מאפסים?' }, { role: 'assistant', content: 'מחזיקים את הכפתור.' }, { role: 'user', content: 'מה זה האור הזה?' }],
      baseUrl: 'http://x', meta: META, images: parts, lookup: 'נתב TP-Link Archer AX55',
    });
    assert.equal(out.text, 'זה אומר שאין חיבור.');
    const msgs = bodies[0].messages;
    assert.equal(typeof msgs[1].content, 'string', 'the earlier turn keeps its note, as text');
    assert.match(msgs[1].content, /^\[showed on their camera: נתב\]/);
    assert.ok(Array.isArray(msgs[3].content));
    assert.equal(msgs[3].content[1].type, 'image_url');
    assert.deepEqual(msgs[3].content.at(-1), { type: 'text', text: 'מה זה האור הזה?' });
    assert.ok(searched.some((q) => /archer/i.test(q) && /אור/.test(q)), 'searched with the words and the line');
  } finally { globalThis.fetch = realFetch; }
});

/* ── the call's token ── */

await check('the call\'s token: signed, says which chatbot and version, and a changed one is refused', () => {
  const tok = endpoint.signVideoCall({ id: 'c1', agentId: 'a1', branchId: 'b2', exp: 123 });
  assert.deepEqual(endpoint.readVideoCall(tok), { id: 'c1', agentId: 'a1', branchId: 'b2', exp: 123 });
  assert.equal(endpoint.readVideoCall(endpoint.signVideoCall({ id: 'c1', agentId: 'a1', branchId: null, exp: 1 })).branchId, null);
  const [body, sig] = tok.split('.');
  const other = Buffer.from(JSON.stringify({ i: 'c1', a: 'a2', b: '', e: 999 })).toString('base64url');
  assert.equal(endpoint.readVideoCall(`${other}.${sig}`), null);
  assert.equal(endpoint.readVideoCall(`${body}.x${sig.slice(1)}`), null);
  assert.equal(endpoint.readVideoCall('nope'), null);
  assert.equal(endpoint.readVideoCall(12), null);
});

/* ── the page and the endpoint ── */

const fakeRes = () => {
  const r = { statusCode: 200, headers: {}, body: '', ended: false };
  r.setHeader = (k, v) => { r.headers[k.toLowerCase()] = v; };
  r.status = (c) => { r.statusCode = c; return r; };
  r.send = (b) => { r.body = String(b); r.ended = true; return r; };
  r.json = (b) => { r.body = b; r.ended = true; return r; };
  r.end = () => { r.ended = true; return r; };
  r.on = () => r;
  return r;
};
const agentData = (video) => ({ name: 'בוט </script><script>alert(1)</script>', openingMessage: 'שלום! מה תרצו להראות לי?', avatar: '#1f8a70', voice: { language: 'he', gender: 'female' }, video });

await check('the page: the name as text, settings as JSON that cannot close its script, the scripts by nonce, Hebrew in the agent\'s gender', () => {
  const setup = { base: agentData({ enabled: true }), video: video.cleanVideo({ enabled: true, screen: false }), settings: cleanSettings({ language: 'he', gender: 'female' }), opening: 'שלום' };
  const html = page.videoPage({ agentId: 'a1', setup, query: { accent: 'red;}</style>' }, nonce: 'N0NCE' });
  assert.ok(!html.includes('<script>alert(1)'), 'the name is escaped');
  assert.ok(html.includes('בוט &lt;/script&gt;'));
  const json = /<script type="application\/json" id="vc-config">([\s\S]*?)<\/script>/.exec(html)[1];
  assert.ok(!json.includes('</'), 'nothing in the JSON closes the script');
  const cfg = JSON.parse(json);
  assert.equal(cfg.endpoint, '/api/video/a1');
  assert.equal(cfg.screen, false);
  assert.equal(cfg.strings.listening, 'מקשיבה', 'a woman agent');
  assert.match(html, /<html lang="he" dir="rtl">/);
  assert.match(html, /תשמע אתכם ותראה את מה שתבחרו להראות במצלמה\./, 'camera only');
  assert.match(html, /--accent:#1f8a70/, 'a colour that is not a colour is not used');
  assert.match(html, /<script src="\/mobile\/video-call.js" nonce="N0NCE"><\/script>/);
  assert.match(html, /id="scrBtn"[^>]* hidden>/, 'no screen button when the screen is off');
  assert.equal(page.stringsFor('he', 'male').listening, 'מקשיב');
  assert.equal(page.stringsFor('en', 'female').listening, 'Listening');
});

await check('GET: the page with the sites set as frame-ancestors and a strict CSP; off, or no such chatbot, a plain page', async () => {
  agentRow = { id: 'a1', data: agentData({ enabled: true, sites: ['shop.example.com', 'evil.com; script-src *'] }), user_id: 'u1', org_id: 'org-1' };
  const res = fakeRes();
  await endpoint.default({ method: 'GET', query: { agentId: 'a1' }, headers: {} }, res);
  assert.equal(res.statusCode, 200);
  const csp = res.headers['content-security-policy'];
  assert.match(csp, /frame-ancestors 'self' https:\/\/shop\.example\.com$/);
  assert.match(csp, /script-src 'self' 'nonce-[A-Za-z0-9+/=]+' blob: 'wasm-unsafe-eval'/);
  assert.match(csp, /connect-src 'self'/);
  assert.ok(!/sandbox/.test(csp), 'the camera needs an origin of its own');
  assert.ok(res.body.includes(`nonce="${/'nonce-([^']+)'/.exec(csp)[1]}"`));
  assert.ok(!res.headers['x-frame-options']);

  agentRow = { id: 'a1', data: agentData({ enabled: true, restrict: false, sites: ['shop.example.com'] }), user_id: 'u1', org_id: 'org-1' };
  const open = fakeRes();
  await endpoint.default({ method: 'GET', query: { agentId: 'a1' }, headers: {} }, open);
  assert.equal(open.statusCode, 200);
  assert.ok(!/frame-ancestors/.test(open.headers['content-security-policy']), 'any website: no frame-ancestors');
  assert.match(open.headers['content-security-policy'], /form-action 'none'$/);

  agentRow = { id: 'a1', data: agentData({ enabled: false }), user_id: 'u1', org_id: 'org-1' };
  const off = fakeRes();
  await endpoint.default({ method: 'GET', query: { agentId: 'a1' }, headers: {} }, off);
  assert.equal(off.statusCode, 404);
  assert.match(off.body, /Video calls are not available here/);
  const none = fakeRes();
  await endpoint.default({ method: 'GET', query: { agentId: 'nope' }, headers: {} }, none);
  assert.equal(none.statusCode, 404);
});

await check('POST: only the page itself may call; a call starts only where video calls are on, and its token is for that chatbot', async () => {
  const post = async (body, origin = 'https://www.8legs.world', agentId = 'a1') => {
    const res = fakeRes();
    await endpoint.default({ method: 'POST', query: { agentId }, headers: { origin, host: 'www.8legs.world' }, body, socket: { remoteAddress: '1.2.3.4' }, on: () => {} }, res);
    return res;
  };
  agentRow = { id: 'a1', data: agentData({ enabled: true, minutes: 5 }), user_id: 'u1', org_id: 'org-1' };
  assert.equal((await post({ op: 'start' }, 'https://evil.example')).statusCode, 403);
  assert.equal((await post({ op: 'start' }, '')).statusCode, 403);
  const ok = await post({ op: 'start' });
  assert.equal(ok.statusCode, 200);
  assert.equal(ok.body.seconds, 300);
  assert.equal(ok.body.opening, 'שלום! מה תרצו להראות לי?');
  const call = endpoint.readVideoCall(ok.body.token);
  assert.equal(call.agentId, 'a1');
  assert.ok(call.exp > Date.now() + 290000);
  /* The token of one chatbot does not run another. */
  const other = await post({ op: 'turn', token: ok.body.token, prior: 'היי' }, undefined, 'a2');
  assert.equal(other.statusCode, 401);
  assert.equal((await post({ op: 'turn', token: 'x', prior: 'היי' })).statusCode, 401);
  const late = endpoint.signVideoCall({ id: 'c9', agentId: 'a1', branchId: null, exp: Date.now() - 60000 });
  assert.equal((await post({ op: 'turn', token: late, prior: 'היי' })).statusCode, 410);
  agentRow = { id: 'a1', data: agentData({ enabled: false }), user_id: 'u1', org_id: 'org-1' };
  assert.equal((await post({ op: 'start' })).statusCode, 404, 'off');
  assert.equal((await post({ op: 'turn', token: ok.body.token, prior: 'היי' })).statusCode, 404, 'switched off during the call');
});

await check('a video call is a voice call on the agent\'s own settings, with no keypad and no transfer to a number', async () => {
  agentRow = { id: 'a1', data: { ...agentData({ enabled: true }), voice: { language: 'he', gender: 'male', keypad: true, transfer: { on: true, targets: [{ name: 'Sales', number: '+972501234567' }] }, skipOpening: true } }, user_id: 'u1', org_id: 'org-1' };
  const s = await endpoint.videoSetup('a1', null);
  assert.equal(s.settings.keypad, false);
  assert.equal(s.settings.transfer.on, false);
  assert.equal(s.settings.voice, 'george', 'the default voice for a man');
  assert.equal(s.opening, '', 'the caller speaks first');
  assert.equal(s.meta.source, 'video');
  assert.equal(s.meta.public, true);
});

await check('a video call speaks with the chatbot\'s pronunciation list', async () => {
  agentRow = { id: 'a1', data: { ...agentData({ enabled: true }), voice: { language: 'he', gender: 'female', pronunciation: [{ id: 'p1', word: 'נועה', say: 'נוֹעָה' }] } }, user_id: 'u1', org_id: 'org-1' };
  const s = await endpoint.videoSetup('a1', null);
  assert.deepEqual(s.settings.pronunciation, [{ word: 'נועה', say: 'נוֹעָה', prefixes: true }]);
  assert.deepEqual(s.agent.voice.pronunciation, s.settings.pronunciation);
});

await check('a recording analyzer has no video call, even switched on', async () => {
  agentRow = { id: 'a1', data: { ...agentData({ enabled: true }), kind: 'analyzer' }, user_id: 'u1', org_id: 'org-1' };
  assert.equal(await endpoint.videoSetup('a1', null), null);
});

console.log(`video-probe: ${passed} checks passed${process.exitCode ? ', some failed' : ''}`);

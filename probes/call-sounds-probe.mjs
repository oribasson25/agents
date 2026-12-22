/**
 * The sounds behind a call (api/_callSounds.js, mobile/call-sounds.js): the
 * thinking sound after 0.75 s of work in silence, the office behind the whole
 * call, and that neither puts off an answer, cuts one short or is taken for
 * the caller. The phone line is played out here as Twilio would play it, on a
 * clock of its own. No network, no database.
 *
 *   node --import ./probes/stub-db.mjs probes/call-sounds-probe.mjs
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const { PhoneCall } = await import('../api/_phoneCall.js');
const { LineSounds, THINK_AFTER_MS, THINKING_GAIN, BACKGROUND_GAIN } = await import('../api/_callSounds.js');
const { CALL_SOUNDS } = await import('../api/_callSoundsData.js');
const { cleanSettings } = await import('../api/voice.js');
const { VoiceGate } = await import('../api/_rnnoise.js');
const tw = await import('../api/_twilio.js');

let passed = 0;
const check = async (name, fn) => {
  try { await fn(); passed++; } catch (err) { console.error(`✗ ${name}\n  ${err.stack || err.message}`); process.exitCode = 1; }
};

const RATE = 8000;
const tone = (n, amp, hz = 300) => Int16Array.from({ length: n }, (_, i) => Math.round(amp * Math.sin((2 * Math.PI * hz * i) / RATE)));
const LOUD = tone(160, 6000);
const QUIET = new Int16Array(160);
const pcm24 = (seconds, amp = 6000) => { const b = Buffer.alloc(Math.round(24000 * seconds) * 2); for (let i = 0; i < b.length / 2; i++) b.writeInt16LE(Math.round(amp * Math.sin((2 * Math.PI * 440 * i) / 24000)), i * 2); return b; };
const rms = (a) => Math.sqrt(a.reduce((s, v) => s + v * v, 0) / Math.max(1, a.length));
const flush = async () => { for (let i = 0; i < 6; i++) await new Promise((r) => setImmediate(r)); };
const NET = 60;      // each way, ms

/* A call on a line that plays what it is sent, as Twilio does. `script(turn)` is what each turn does: [[ms after it was sent, event], …]. */
function line({ settings = {}, script = () => [], opening = '', gate = null, echo = 0, takeOver = null } = {}) {
  const clock = { t: 0 };
  const heard = [];                 // what the caller hears, by sample, from the call's start
  let end = 0;                      // where on the line what was sent ends (samples)
  const marks = [];
  const due = [];
  const sent = [];
  let clears = 0;
  let turns = 0;
  const at = (ms) => Math.round((ms * RATE) / 1000);
  const send = (m) => {
    sent.push({ at: clock.t, ...m });
    const now = at(clock.t + NET);
    if (m.event === 'media') {
      const pcm = tw.fromUlaw(Buffer.from(m.media.payload, 'base64'));
      const from = Math.max(now, end);
      for (let i = 0; i < pcm.length; i++) heard[from + i] = pcm[i];
      end = from + pcm.length;
    } else if (m.event === 'mark') marks.push({ name: m.mark.name, at: Math.max(now, end) });
    else if (m.event === 'clear') {
      clears++;
      if (end > now) { heard.length = Math.min(heard.length, now); end = now; }
      for (const x of marks) x.at = Math.min(x.at, now);
    }
  };
  const call = new PhoneCall({
    agent: {}, agentId: 'agent-1', settings: { tts: 'x/y', voice: 'sarah', speed: 1, stt: 'a/b', language: 'he', ...settings }, cfg: {}, meta: {},
    baseUrl: 'https://8legs.example', sessionId: 'call:+1:CA1', opening, gate, takeOver, readDetails: async () => ({}), details: async () => true,
    send, hangUp: () => {}, now: () => clock.t, save: async () => true,
    say: async ({ onAudio }) => { onAudio(pcm24(1), 24000); },
    turn: ({ emit, signal }) => new Promise((done) => {
      const from = clock.t;
      const list = script(++turns);
      list.forEach(([ms, ev]) => due.push({ at: from + ms, run: () => { if (!signal.aborted) emit(ev); } }));
      due.push({ at: from + (list.length ? list[list.length - 1][0] : 0) + 1, run: done });
      signal.addEventListener('abort', done);
    }),
  });
  const feed = async (pcm, ms) => {
    for (let i = 0; i < ms / 20; i++) {
      clock.t += 20;
      for (const x of marks.splice(0)) { if (at(clock.t - NET) >= x.at) call.marked(x.name); else marks.push(x); }
      for (const x of due.splice(0).sort((a, b) => a.at - b.at)) { if (x.at <= clock.t) x.run(); else due.push(x); }
      const frame = Int16Array.from(pcm);
      /* What the phone hands back of what it plays. */
      if (echo) for (let k = 0; k < 160; k++) frame[k] += Math.round((heard[at(clock.t - 20) + k] || 0) * echo);
      call.media(tw.toUlaw(frame).toString('base64'));
      await flush();
    }
  };
  /* What is heard between two moments, ms. */
  const hear = (a, b) => Array.from({ length: at(b) - at(a) }, (_, i) => heard[at(a) + i] || 0);
  return { call, clock, feed, hear, sent, clears: () => clears, turns: () => turns };
}

const answer = (ms, secs = 1) => [
  [ms - 300, { t: 'heard', text: 'שלום' }], [ms - 200, { t: 'say', seq: 0, text: 'בטח, אני כאן.' }], [ms - 200, { t: 'text', d: 'בטח, אני כאן.' }],
  [ms, { t: 'audio', seq: 0, rate: 24000, data: pcm24(secs) }], [ms, { t: 'said', seq: 0 }], [ms, { t: 'done', text: 'בטח, אני כאן.', tools: [] }],
];
/* They say something, and stop; the turn is sent 360 ms later. Returns when it was sent. */
async function ask(l) {
  await l.feed(QUIET, 200);
  await l.feed(LOUD, 600);
  while (!l.call.turn) await l.feed(QUIET, 20);
  return l.clock.t;
}
const answeredAt = (l) => { const e = l.call.events.find((x) => x.kind === 'answer'); return e.ms; };

await check('the settings: off unless chosen, and only what there is', () => {
  const d = cleanSettings({});
  assert.deepEqual([d.thinkingSound, d.background], ['', '']);
  const s = cleanSettings({}, { thinkingSound: 'typing', background: 'medium' });
  assert.deepEqual([s.thinkingSound, s.background], ['typing', 'medium']);
  const bad = cleanSettings({ thinkingSound: 'drums', background: 'loudest' });
  assert.deepEqual([bad.thinkingSound, bad.background], ['', '']);
});

await check('with no sounds, nothing is sent but the answer', async () => {
  const l = line({ script: () => answer(3000) });
  l.call.start();
  await ask(l);
  await l.feed(QUIET, 2900);
  assert.equal(l.sent.length, 0);
  await l.feed(QUIET, 1000);
  assert.equal(l.clears(), 0);
  assert.ok(l.sent.some((m) => m.event === 'media'));
});

for (const kind of ['typing', 'paper']) {
  await check(`${kind}: silence for 0.75 s, then the sound until the answer, which starts when it would have`, async () => {
    const plain = line({ script: () => answer(3000) });
    const l = line({ settings: { thinkingSound: kind }, script: () => answer(3000) });
    let sentAt = 0;
    for (const x of [plain, l]) { x.call.start(); sentAt = await ask(x); await x.feed(QUIET, 5000); }
    assert.equal(rms(l.hear(0, sentAt + THINK_AFTER_MS)), 0, 'silent until then');
    assert.ok(rms(l.hear(sentAt + THINK_AFTER_MS + NET, sentAt + THINK_AFTER_MS + NET + 300)) > 100, 'heard right after');
    assert.ok(rms(l.hear(sentAt + 2300, sentAt + 2950)) > 100, 'and until the answer');
    assert.equal(answeredAt(l), answeredAt(plain));
    /* The answer is the answer: the sound is gone, and nothing of it is missing. */
    assert.deepEqual(l.hear(sentAt + 3100, sentAt + 4900), plain.hear(sentAt + 3100, sentAt + 4900));
    assert.equal(l.call.history.length, 2);
  });
}

await check('an answer that comes within 0.75 s has no thinking sound before it', async () => {
  const l = line({ settings: { thinkingSound: 'typing' }, script: () => answer(700) });
  l.call.start();
  const sentAt = await ask(l);
  await l.feed(QUIET, 3000);
  assert.equal(rms(l.hear(0, sentAt + 690)), 0);
  assert.equal(l.clears(), 0);
});

await check('not while listening, and not while the opening is on its way', async () => {
  const l = line({ settings: { thinkingSound: 'typing' }, opening: 'שלום' });
  l.call.start();
  await l.feed(QUIET, 6000);
  assert.equal(rms(l.hear(1200, 5900)), 0);
});

await check('each wait starts at another place in the loop', () => {
  const s = new LineSounds({ thinkingSound: 'typing' });
  const first = Array.from(s.take(1600, true));
  s.take(160, false);
  assert.notDeepEqual(Array.from(s.take(1600, true)), first);
});

await check('the office: no holes from the start to the end of the call, under the voice too, and the answer on time', async () => {
  const plain = line({ opening: 'שלום', script: () => answer(2000, 2) });
  plain.call.start();
  await plain.feed(QUIET, 1500);
  await ask(plain);
  await plain.feed(QUIET, 5000);
  let before = 0;
  for (const background of ['low', 'medium', 'high']) {
    const l = line({ settings: { background }, opening: 'שלום', script: () => answer(2000, 2) });
    l.call.start();
    await l.feed(QUIET, 1500);
    const sentAt = await ask(l);
    await l.feed(QUIET, 5000);
    for (let ms = 200; ms < sentAt + 4900; ms += 20) assert.ok(l.hear(ms, ms + 20).some((v) => v !== 0), `${background}: a hole at ${ms} ms`);
    assert.equal(answeredAt(l), answeredAt(plain), background);
    const level = rms(l.hear(sentAt + 500, sentAt + 1900));
    assert.ok(level > before * 1.7, `${background} is louder: ${level} after ${before}`);
    before = level;
    /* The voice is all there: what is left without the office is small. */
    const a = l.hear(sentAt + 2100, sentAt + 4000);
    const b = plain.hear(sentAt + 2100, sentAt + 4000);
    assert.ok(rms(a.map((v, i) => v - b[i])) < 0.07 * 32768 * 0.7, background);
    assert.equal(l.call.history.length, 3);
  }
});

await check('they talk over the answer: it stops, and the office goes on', async () => {
  const l = line({ settings: { background: 'medium' }, script: () => answer(1000, 6) });
  l.call.start();
  await ask(l);
  await l.feed(QUIET, 2000);
  const cutAt = l.clock.t;
  await l.feed(LOUD, 400);
  assert.ok(l.call.events.some((e) => e.kind === 'cut'));
  assert.ok(rms(l.hear(cutAt - 300, cutAt)) > 2000);
  const after = l.hear(cutAt + 400, cutAt + 700);
  await l.feed(QUIET, 400);
  assert.ok(rms(after) < 800, 'no voice');
  for (let ms = cutAt; ms < cutAt + 600; ms += 40) assert.ok(l.hear(ms, ms + 40).some((v) => v !== 0), `a hole at ${ms - cutAt} ms after they cut in`);
});

await check('they go on talking while it thinks: the thinking sound stops', async () => {
  const l = line({ settings: { thinkingSound: 'typing' }, script: () => answer(8000) });
  l.call.start();
  await ask(l);
  await l.feed(QUIET, 2000);
  const from = l.clock.t;
  await l.feed(LOUD, 1000);
  assert.ok(rms(l.hear(from - 1000, from)) > 100);
  assert.equal(rms(l.hear(from + 160, from + 1000)), 0);
});

await check('a slow tool in the middle of an answer: what was said is heard whole, then the sound, then the rest on time', async () => {
  const script = () => [
    [500, { t: 'heard', text: 'שלום' }], [600, { t: 'say', seq: 0, text: 'רגע אחד.' }], [600, { t: 'text', d: 'רגע אחד.' }],
    [700, { t: 'audio', seq: 0, rate: 24000, data: pcm24(0.8) }], [700, { t: 'said', seq: 0 }], [710, { t: 'tool', name: 'x', id: '1' }],
    [5000, { t: 'tool-done', name: 'x', id: '1' }], [5200, { t: 'say', seq: 1, text: 'יש תור.' }], [5200, { t: 'text', d: 'יש תור.' }],
    [5500, { t: 'audio', seq: 1, rate: 24000, data: pcm24(1) }], [5500, { t: 'said', seq: 1 }], [5500, { t: 'done', text: 'רגע אחד. יש תור.', tools: [] }],
  ];
  const plain = line({ script });
  const l = line({ settings: { thinkingSound: 'typing' }, script });
  let sentAt = 0;
  for (const x of [plain, l]) { x.call.start(); sentAt = await ask(x); await x.feed(QUIET, 8000); }
  assert.deepEqual(l.hear(0, sentAt + 2200), plain.hear(0, sentAt + 2200), 'the first words, and 0.75 s of silence');
  assert.ok(rms(l.hear(sentAt + 2700, sentAt + 5400)) > 100, 'the sound');
  assert.deepEqual(l.hear(sentAt + 5600, sentAt + 7900), plain.hear(sentAt + 5600, sentAt + 7900), 'the rest, when it would have been');
});

await check('a voice that comes in small pieces, just in time, is not broken up by the office', async () => {
  const pieces = Array.from({ length: 20 }, (_, i) => [1000 + (i ? 150 : 0) + i * 100 - 200 + (i % 3) * 15, { t: 'audio', seq: 0, rate: 24000, data: pcm24(0.1) }]);
  const script = () => [[300, { t: 'heard', text: 'שלום' }], [400, { t: 'say', seq: 0, text: 'שלום' }], ...pieces, [3200, { t: 'said', seq: 0 }], [3200, { t: 'done', text: 'שלום', tools: [] }]];
  const spans = [];
  for (const background of ['', 'medium']) {
    const l = line({ settings: { background }, script });
    l.call.start();
    await ask(l);
    await l.feed(QUIET, 2600);
    const s = l.call.spans.get(0);
    spans.push(Math.round(s.end - s.start));
  }
  assert.ok(spans[1] - spans[0] <= 60, `${spans[0]} ms without, ${spans[1]} ms with`);
});

await check('what the caller\'s phone hands back of the sounds is not taken for them talking', async () => {
  for (const settings of [{ background: 'high', thinkingSound: 'typing' }, { background: 'high', thinkingSound: 'paper' }]) {
    const l = line({ settings, gate: VoiceGate.create, echo: 0.15, script: () => answer(9000) });
    await new Promise((r) => setTimeout(r, 30));
    assert.ok(l.call.gate, 'the noise filter is on');
    l.call.start();
    await l.feed(QUIET, 33000);                      // the whole office loop
    assert.equal(l.turns(), 0);
    assert.equal(l.call.events.filter((e) => e.kind === 'sound').length, 0);
    l.call.gate = null; l.call.voice = 1;            // a tone stands in for speech, which the filter would not pass
    await ask(l);
    l.call.gate = await VoiceGate.create(RATE);
    await l.feed(QUIET, 8000);
    assert.equal(l.turns(), 1, 'the typing did not drop the turn');
    assert.ok(!l.call.events.some((e) => e.kind === 'dropped'));
    l.call.end();
  }
});

await check('another chatbot takes the call: its own sounds from then on, and the thinking sound while it is loaded', async () => {
  const l = line({
    settings: { thinkingSound: 'typing', background: 'low' },
    script: (n) => (n === 1
      ? [...answer(1000).slice(0, -1), [1000, { t: 'done', text: 'מעבירה אותך', tools: [], handoff: { target: { agentId: 'b', name: 'B' }, reason: '', summary: '' } }]]
      : answer(1500)),
    takeOver: async () => ({ agent: { name: 'B' }, agentId: 'b', settings: { tts: 'x/y', voice: 'v', background: '', thinkingSound: 'paper' }, start: [] }),
  });
  l.call.start();
  await ask(l);
  await l.feed(QUIET, 6000);
  assert.ok(l.call.events.some((e) => e.kind === 'handed'));
  assert.equal(l.call.sounds.kind, 'paper');
  assert.equal(rms(l.hear(l.clock.t - 1000, l.clock.t)), 0, 'the second one has no office');
});

await check('once the call is over nothing more is sent', async () => {
  const l = line({ settings: { background: 'high', thinkingSound: 'typing' } });
  l.call.start();
  await l.feed(QUIET, 500);
  l.call.end('stopped');
  const n = l.sent.length;
  await l.feed(QUIET, 500);
  assert.equal(l.sent.length, n);
});

/* ── the browser's ── */

const src = fs.readFileSync(new URL('../mobile/call-sounds.js', import.meta.url), 'utf8');
function browser() {
  const ctx = { currentTime: 0, destination: {}, live: new Set(), decodeAudioData: async () => ({ duration: 33 }) };
  const param = (p) => { p.value = 0; p.setValueAtTime = (v) => { p.value = v; }; p.linearRampToValueAtTime = (v) => { p.value = v; }; p.setTargetAtTime = (v) => { p.value = v; }; p.cancelScheduledValues = () => {}; return p; };
  ctx.createGain = () => ({ gain: param({}), connect() {} });
  ctx.createBufferSource = () => { const s = { connect(g) { s.g = g; }, start(when, at) { s.at = at; ctx.live.add(s); }, stop() { ctx.live.delete(s); } }; return s; };
  const window = {};
  const fetched = [];
  vm.runInNewContext(src, { window, console, setTimeout, clearTimeout, Math, Promise, fetch: async (u) => { fetched.push(u); return { ok: true, arrayBuffer: async () => new ArrayBuffer(8) }; } });
  return { ctx, api: window.EightLegsCallSounds, fetched };
}

await check('the browser has the same sounds, as loud, after the same silence; its files are there', () => {
  const { api } = browser();
  const plain = (x) => JSON.parse(JSON.stringify(x));
  assert.equal(api.THINK_AFTER * 1000, THINK_AFTER_MS);
  assert.equal(api.THINKING_GAIN, THINKING_GAIN);
  assert.deepEqual(plain(api.BACKGROUND_GAIN), BACKGROUND_GAIN);
  for (const [name, s] of Object.entries(CALL_SOUNDS)) {
    assert.deepEqual(plain(api.LOOPS[name].starts).map((x) => Math.round(x * 1000)), s.starts, name);
    assert.equal(Buffer.from(s.ulaw, 'base64').length, api.LOOPS[name].secs * RATE, name);
    assert.ok(fs.statSync(new URL(`../mobile/sounds/${name}.mp3`, import.meta.url)).size > 10_000, name);
  }
});

await check('in a browser: the office from the start, typing only after 0.75 s of work in silence, and nothing after the call', async () => {
  const { ctx, api, fetched } = browser();
  const s = api.create(ctx);
  const set = { thinkingSound: 'typing', background: 'medium' };
  const run = async (secs, work, busy = false, hush = false, settings = set) => { for (let i = 0; i < Math.round(secs * 50); i++) { ctx.currentTime += 0.02; s.frame(settings, work, busy, hush); } await flush(); };
  await run(0.1, null);
  await run(0.1, null);
  assert.equal(ctx.live.size, 1);
  assert.equal([...ctx.live][0].g.gain.value, BACKGROUND_GAIN.medium);
  const turn = {};
  await run(0.7, turn);
  assert.equal(ctx.live.size, 1);
  await run(0.1, turn);
  assert.equal(ctx.live.size, 2);
  await run(0.1, turn, false, true);
  assert.equal(ctx.live.size, 1, 'not while they talk');
  await run(0.1, turn);
  assert.equal(ctx.live.size, 2, 'a cough does not start the wait again');
  await run(0.1, turn, true);
  assert.equal(ctx.live.size, 1, 'not under its voice');
  await run(0.7, turn);
  assert.equal(ctx.live.size, 1);
  await run(0.1, turn);
  assert.equal(ctx.live.size, 2, 'again while a tool runs in the middle of an answer');
  await run(0.1, {});
  assert.equal(ctx.live.size, 1, 'another turn is another wait');
  await run(0.1, null, false, false, { ...set, background: 'high' });
  assert.equal([...ctx.live][0].g.gain.value, BACKGROUND_GAIN.high, 'a change in the tab is heard at once');
  s.close();
  assert.equal(ctx.live.size, 0);
  await run(2, turn);
  assert.equal(ctx.live.size, 0);
  assert.deepEqual([...new Set(fetched)].sort(), ['/mobile/sounds/office.mp3', '/mobile/sounds/typing.mp3']);
});

await check('every surface hands its call the sounds the tab chose', () => {
  const page = fs.readFileSync(new URL('../agentforge.html', import.meta.url), 'utf8');
  const video = fs.readFileSync(new URL('../mobile/video-call.js', import.meta.url), 'utf8');
  assert.match(page, /<script src="\/mobile\/call-sounds\.js"><\/script>/);
  assert.match(page, /this\.sounds\.frame\(this\.voiceNow\(\), this\.work\(\)/);
  assert.match(video, /this\.sounds\.frame\(C\.sounds, this\.work\(\)/);
});

await check('in a browser: with both off nothing is fetched', async () => {
  const { ctx, api, fetched } = browser();
  const s = api.create(ctx);
  for (let i = 0; i < 100; i++) { ctx.currentTime += 0.02; s.frame({ thinkingSound: '', background: '' }, {}, false, false); }
  assert.equal(fetched.length, 0);
  assert.equal(ctx.live.size, 0);
});

console.log(`${passed} call sound checks passed${process.exitCode ? ', some failed' : ''}`);
process.exit(process.exitCode || 0);

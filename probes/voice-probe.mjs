/**
 * Voice calls (api/_voice.js, api/voice.js, and the streamed calls in
 * api/_llm.js and api/_agentRunner.js): an answer cut into clauses to speak,
 * who a voice is, WAV checking, a streamed model call counted (also when it is
 * cut off), speech and transcription held and settled on 8Legs tokens, and
 * refused on an organization's own key. No network, no database: fetch is a
 * stand-in and the database is the stub in neon-stub.mjs.
 *
 *   node --import ./probes/stub-db.mjs probes/voice-probe.mjs
 */
import assert from 'node:assert/strict';
import { seal } from '../api/_connections.js';

let passed = 0;
const check = async (name, fn) => {
  try { await fn(); passed++; } catch (err) { console.error(`✗ ${name}\n  ${err.stack || err.message}`); process.exitCode = 1; }
};

/* ── the database stub ── */
const writes = [];
const releases = [];
let routeRow = { model_source: 'platform', platform_enabled: true, provider: null, api_key: null, default_model: null };
globalThis.__db = (text, params) => {
  if (/select \* from platform_billing/.test(text)) return [{ openrouter_key: seal('sk-or-v1-PLATFORM'), default_model: 'anthropic/claude-haiku-5.5', monthly_ceiling_usd: '50' }];
  if (/left join org_model_keys k on k.org_id = o.id/.test(text)) return [routeRow];
  if (/with want as \(/.test(text)) {
    const est = params[params.length - 1];
    return [{ wanted: [{ scope: 'platform', key: '', amt: est }], held: ['platform'] }];
  }
  if (/update llm_month_spend s set held_usd = greatest/.test(text)) { releases.push(params); return []; }
  if (/insert into llm_usage/.test(text)) { writes.push(params); return []; }
  return [];
};

const llm = await import('../api/_llm.js');
const voice = await import('../api/_voice.js');
const { cleanSettings, cleanHistory } = await import('../api/voice.js');
const reset = () => { writes.length = 0; releases.length = 0; llm.forgetOrgRoute(); };
/* The row llm_usage gets: [..., org, user, via, source, itemType, itemId, model, in, out, read, write, cost, (charge)]. */
const usageRow = (params) => { const r = params.slice(-12); return { source: r[3], itemType: r[4], model: r[6], input: r[7], output: r[8], cost: r[11] }; };

const enc = new TextEncoder();
async function* chunks(list) { for (const c of list) yield typeof c === 'string' ? enc.encode(c) : c; }
const sse = (events) => events.map((e) => `data: ${typeof e === 'string' ? e : JSON.stringify(e)}\n\n`);
const headers = (h) => ({ get: (k) => h[k.toLowerCase()] ?? null });
const CFG = { provider: 'openrouter', model: 'anthropic/claude-haiku-5.5', defaultModel: 'anthropic/claude-haiku-5.5', ready: true, orgId: 'org-1' };
const META = { orgId: 'org-1', userId: 'u1', source: 'voice', itemType: 'agent', itemId: 'a1' };
const catalogFetch = (url) => {
  if (/\/audio\/speech\/models$/.test(url)) return { ok: true, status: 200, json: async () => ({ data: [
    { id: 'elevenlabs/eleven-v4-turbo', name: 'Eleven v4 Turbo', output_modalities: [{ type: 'speech', supported_parameters: { voice: { type: 'enum', values: ['sarah', 'george'] }, response_format: { values: ['mp3', 'pcm'] } } }] },
    { id: 'google/gemini-3.8-flash-tts', name: 'Gemini TTS', output_modalities: [{ type: 'speech', supported_parameters: { voice: { type: 'enum', values: ['Kore', 'Puck'] }, response_format: { values: ['pcm', 'wav'] }, instructions: { type: 'string' } } }] },
    { id: 'x/mp3-only', name: 'MP3 only', output_modalities: [{ type: 'speech', supported_parameters: { response_format: { values: ['mp3'] } } }] },
  ] }) };
  if (/output_modalities=speech/.test(url)) return { ok: true, status: 200, json: async () => ({ data: [
    { id: 'elevenlabs/eleven-v4-turbo', pricing: { prompt: '0.00004', completion: '0' } },
    { id: 'google/gemini-3.8-flash-tts', pricing: { prompt: '0.0000005', completion: '0.000009' } },
  ] }) };
  if (/\/models$/.test(url)) return { ok: true, status: 200, json: async () => ({ data: [] }), text: async () => '{"data":[]}' };
  return null;
};

/* ── clauses ── */

await check('the first clause is cut at a comma, so speaking starts early; later ones run to the end of a sentence', async () => {
  assert.equal(voice.nextClause('שלום, ', { first: true }), null, 'too short to be worth a clause of its own');
  const a = voice.nextClause('היי, מצטערת לשמוע, ההזמנה', { first: true });
  assert.equal(a.clause, 'היי, מצטערת לשמוע,');
  assert.equal(a.rest, 'ההזמנה');
  assert.equal(voice.nextClause('בוא נבדוק, רגע', { first: false }), null, 'after the first, a comma alone does not cut');
  const b = voice.nextClause('אבדוק את זה עכשיו. ואז', { first: false });
  assert.equal(b.clause, 'אבדוק את זה עכשיו.');
  assert.equal(b.rest, 'ואז');
  assert.equal(voice.nextClause('המחיר הוא 3.5', {}), null, 'a decimal point is not the end of a sentence');
  assert.equal(voice.nextClause('ועוד משהו', { final: true }).clause, 'ועוד משהו', 'the last words go when the answer is over');
  const long = 'מילה '.repeat(80);
  const c = voice.nextClause(long, {});
  assert.ok(c.clause.length <= 220 && c.clause.length > 40, 'a long run without punctuation is cut at a space');
});

await check('what is spoken has no Markdown, links or emoji', async () => {
  assert.equal(voice.speakable('**חשוב:** ראו [כאן](https://x.y/z) 🙂 או https://a.b/c'), 'חשוב: ראו כאן או');
  assert.equal(voice.speakable('- פריט אחד\n- פריט שני'), 'פריט אחד פריט שני');
  assert.equal(voice.speakable('# כותרת'), 'כותרת');
});

/* ── voices ── */

await check('a voice is a woman\'s or a man\'s by its name, and unknown when it does not say', async () => {
  const g = voice.voiceGender;
  assert.equal(g('elevenlabs/eleven-v4-turbo', 'sarah'), 'female');
  assert.equal(g('elevenlabs/eleven-v4-turbo', 'george'), 'male');
  assert.equal(g('google/gemini-3.8-flash-tts', 'Kore'), 'female');
  assert.equal(g('google/gemini-3.8-flash-tts', 'Puck'), 'male');
  assert.equal(g('minimax/speech-2.8-turbo', 'English_CalmWoman'), 'female');
  assert.equal(g('minimax/speech-2.8-turbo', 'English_Trustworth_Man'), 'male');
  assert.equal(g('bytedance-seed/seed-tts-3-0', 'multi_female_skye_v3_uranus_bigtts'), 'female');
  assert.equal(g('bytedance-seed/seed-tts-3-0', 'multi_male_ryan_v3_uranus_bigtts'), 'male');
  assert.equal(g('assemblyai/assemblyai-tts-1-1', 'aai-audrey'), 'female');
  assert.equal(g('mistralai/voxtral-mini-tts-3-0', 'en_paul_neutral'), 'male');
  assert.equal(g('mistralai/voxtral-mini-tts-3-0', 'voice_478'), '');
  assert.equal(g('x-ai/grok-voice-tts-1.0', 'sal'), '');
});

await check('the speech catalog keeps the models that can stream PCM, with voices, price per character and the Hebrew measurements', async () => {
  const list = await voice.speechModels({ fetchImpl: async (url) => catalogFetch(url) });
  assert.deepEqual(list.map((m) => m.id), ['elevenlabs/eleven-v4-turbo', 'google/gemini-3.8-flash-tts']);
  const el = list[0];
  assert.deepEqual(el.voices, [{ id: 'sarah', gender: 'female', langs: ['en', 'he'] }, { id: 'george', gender: 'male', langs: ['en', 'he'] }], 'tested in Hebrew: its voices speak it');
  assert.equal(el.provider, 'elevenlabs', 'no "Provider: Model" name: the id says who');
  assert.deepEqual(list[1].voices.map((v) => v.langs), [['en', 'he'], ['en', 'he']]);
  assert.equal(voice.providerOf('elevenlabs/eleven-v4', 'ElevenLabs: Eleven v4'), 'ElevenLabs');
  assert.equal(el.perChar, true);
  assert.equal(el.he, true);
  assert.equal(list[1].perChar, false, 'Gemini is priced by tokens');
  assert.equal(list[1].instructions, true);
});

/* ── WAV ── */

function wav(seconds, rate = 16000) {
  const n = Math.round(seconds * rate);
  const h = Buffer.alloc(44);
  h.write('RIFF', 0); h.writeUInt32LE(36 + n * 2, 4); h.write('WAVE', 8); h.write('fmt ', 12); h.writeUInt32LE(16, 16);
  h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22); h.writeUInt32LE(rate, 24); h.writeUInt32LE(rate * 2, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34);
  h.write('data', 36); h.writeUInt32LE(n * 2, 40);
  return Buffer.concat([h, Buffer.alloc(n * 2)]);
}

await check('only 16-bit PCM WAV is taken, and its length is read', async () => {
  const info = voice.wavInfo(wav(2.5));
  assert.equal(info.rate, 16000);
  assert.equal(Math.round(info.seconds * 10), 25);
  assert.equal(voice.wavInfo(Buffer.from('not audio at all, just some text bytes here ok')), null);
  const bad = wav(1); bad.writeUInt16LE(8, 34);
  assert.equal(voice.wavInfo(bad), null, '8-bit is refused');
});

/* ── a streamed model call ── */

await check('a streamed answer reaches onDelta piece by piece and is counted at OpenRouter\'s cost', async () => {
  reset();
  const sent = [];
  const pieces = [];
  const fetchImpl = async (url, opts = {}) => {
    const c = catalogFetch(url); if (c) return c;
    sent.push(JSON.parse(opts.body));
    return { ok: true, status: 200, headers: headers({}), body: chunks([
      ': OPENROUTER PROCESSING\n\n',
      ...sse([{ id: 'gen-1', model: 'anthropic/claude-haiku-5.5', choices: [{ delta: { content: 'שלום, ' } }] }]),
      'data: {"id":"gen-1","choices":[{"delta":{"content":"מה ',
      'שלומך?"}}]}\n\n',
      ...sse([{ id: 'gen-1', choices: [{ delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 100, completion_tokens: 8, cost: 0.0001 } }, '[DONE]']),
    ]) };
  };
  const out = await llm.llmStream({ cfg: CFG, body: { messages: [{ role: 'user', content: 'x' }] }, meta: META, onDelta: (d) => pieces.push(d), fetchImpl });
  assert.equal(out.ok, true);
  assert.deepEqual(pieces, ['שלום, ', 'מה שלומך?'], 'a line split across two chunks is read whole');
  assert.equal(llm.replyText(out.data), 'שלום, מה שלומך?');
  assert.equal(sent[0].stream, true);
  assert.deepEqual(sent[0].usage, { include: true });
  assert.equal(writes.length, 1);
  const row = usageRow(writes[0]);
  assert.deepEqual([row.source, row.itemType, row.cost], ['voice', 'agent', 0.0001]);
});

await check('tool calls streamed in pieces come back whole', async () => {
  reset();
  const fetchImpl = async (url) => catalogFetch(url) || { ok: true, status: 200, headers: headers({}), body: chunks(sse([
    { id: 'g', choices: [{ delta: { content: 'רגע, בודקת.' } }] },
    { id: 'g', choices: [{ delta: { tool_calls: [{ index: 0, id: 'call_a', type: 'function', function: { name: 'lookup', arguments: '{"or' } }] } }] },
    { id: 'g', choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: 'der":"42"}' } }] } }] },
    { id: 'g', choices: [{ delta: {}, finish_reason: 'tool_calls' }], usage: { prompt_tokens: 50, completion_tokens: 20, cost: 0.00002 } },
  ])) };
  const out = await llm.llmStream({ cfg: CFG, body: { messages: [] }, meta: META, fetchImpl });
  const m = out.data.choices[0].message;
  assert.equal(m.content, 'רגע, בודקת.');
  assert.deepEqual(m.tool_calls, [{ id: 'call_a', type: 'function', function: { name: 'lookup', arguments: '{"order":"42"}' } }]);
});

await check('a stream cut off by the caller (the person talked over it) is still counted, from its tokens', async () => {
  reset();
  const controller = new AbortController();
  const fetchImpl = async (url, opts = {}) => {
    const c = catalogFetch(url); if (c) return c;
    return { ok: true, status: 200, headers: headers({}), body: (async function* () {
      yield enc.encode(sse([{ id: 'g', choices: [{ delta: { content: 'אני בודקת את זה עכשיו' } }] }])[0]);
      controller.abort();
      if (opts.signal && opts.signal.aborted) throw Object.assign(new Error('aborted'), { name: 'AbortError' });
    })() };
  };
  const out = await llm.llmStream({ cfg: CFG, body: { messages: [{ role: 'user', content: 'x'.repeat(300) }] }, meta: META, signal: controller.signal, fetchImpl });
  assert.equal(out.aborted, true);
  assert.equal(out.ok, false);
  assert.equal(writes.length, 1, 'counted, not given back');
  const row = usageRow(writes[0]);
  assert.ok(row.input >= 100, `prompt tokens estimated from the request (${row.input})`);
  assert.ok(row.output >= 5, `and what came back (${row.output})`);
});

await check('a stream refused before it starts gives its hold back and says why', async () => {
  reset();
  const fetchImpl = async (url) => catalogFetch(url) || { ok: false, status: 429, headers: headers({}), body: null, text: async () => JSON.stringify({ error: { message: 'Rate limited' } }) };
  const out = await llm.llmStream({ cfg: CFG, body: { messages: [] }, meta: META, fetchImpl });
  assert.equal(out.ok, false);
  assert.equal(out.status, 429);
  assert.equal(writes.length, 0);
  assert.equal(releases.length, 1);
});

await check('a model that must reason is asked for as little as it can, once, and remembered', async () => {
  reset();
  const efforts = [];
  const fetchImpl = async (url, opts = {}) => {
    const c = catalogFetch(url); if (c) return c;
    const body = JSON.parse(opts.body);
    efforts.push(body.reasoning.effort);
    if (body.reasoning.effort === 'none') return { ok: false, status: 400, headers: headers({}), body: null, text: async () => '{"error":{"message":"Reasoning is mandatory for this endpoint and cannot be disabled.","code":400}}' };
    return { ok: true, status: 200, headers: headers({}), body: chunks(sse([{ id: 'g', choices: [{ delta: { content: 'כן.' }, finish_reason: 'stop' }], usage: { prompt_tokens: 5, completion_tokens: 2, cost: 0.000001 } }])) };
  };
  const cfg = { ...CFG, model: 'google/gemini-3.8-flash' };
  const body = () => ({ messages: [{ role: 'user', content: 'x' }], reasoning: { effort: 'none' } });
  const a = await llm.llmStream({ cfg, body: body(), meta: META, fetchImpl });
  assert.equal(a.ok, true);
  const b = await llm.llmStream({ cfg, body: body(), meta: META, fetchImpl });
  assert.equal(b.ok, true);
  assert.deepEqual(efforts, ['none', 'minimal', 'minimal'], 'the second call goes straight to minimal');
  assert.equal(writes.length, 2);
  assert.equal(releases.length, 0, 'the hold carries over to the second try');
});

/* ── speech and transcription ── */

await check('speech streams whole samples, reads the rate, and is settled at the price per character', async () => {
  reset();
  const got = [];
  let body;
  const fetchImpl = async (url, opts = {}) => {
    const c = catalogFetch(url); if (c) return c;
    body = JSON.parse(opts.body);
    return { ok: true, status: 200, headers: headers({ 'content-type': 'audio/pcm;rate=24000;channels=1', 'x-generation-id': 'gen-tts-1' }),
      body: chunks([new Uint8Array([1, 2, 3]), new Uint8Array([4, 5, 6, 7, 8])]) };
  };
  const text = 'שלום, אני כאן.';
  const out = await voice.speak({ cfg: CFG, meta: META, model: 'elevenlabs/eleven-v4-turbo', voice: 'sarah', text, onAudio: (b, rate) => got.push([b.length, rate]), fetchImpl });
  assert.deepEqual(body, { model: 'elevenlabs/eleven-v4-turbo', input: text, response_format: 'pcm', voice: 'sarah' });
  assert.deepEqual(got, [[2, 24000], [6, 24000]], 'an odd byte waits for the next piece');
  assert.equal(out.rate, 24000);
  assert.equal(writes.length, 1);
  const row = usageRow(writes[0]);
  assert.equal(row.model, 'elevenlabs/eleven-v4-turbo');
  assert.equal(Math.round(row.cost * 1e8), Math.round(text.length * 0.00004 * 1e8));
});

await check('speech that fails gives its hold back', async () => {
  reset();
  const fetchImpl = async (url) => catalogFetch(url) || { ok: false, status: 400, headers: headers({}), body: null, text: async () => '{"error":{"message":"voice not found"}}' };
  await assert.rejects(() => voice.speak({ cfg: CFG, meta: META, model: 'elevenlabs/eleven-v4-turbo', voice: 'nobody', text: 'x', fetchImpl }), /voice not found/);
  assert.equal(writes.length, 0);
  assert.equal(releases.length, 1);
});

await check('transcription sends the WAV with the language and is settled at the cost OpenRouter reports', async () => {
  reset();
  let body;
  const fetchImpl = async (url, opts = {}) => {
    body = JSON.parse(opts.body);
    return { ok: true, status: 200, json: async () => ({ text: ' כן, אני רוצה. ', usage: { seconds: 2, cost: 0.00017 } }) };
  };
  const out = await voice.transcribe({ cfg: CFG, meta: META, model: 'assemblyai/universal-3-6-pro', wav: wav(2), language: 'he', fetchImpl });
  assert.equal(out.text, 'כן, אני רוצה.');
  assert.equal(body.model, 'assemblyai/universal-3-6-pro');
  assert.equal(body.language, 'he');
  assert.equal(body.input_audio.format, 'wav');
  assert.equal(Buffer.from(body.input_audio.data, 'base64').toString('ascii', 0, 4), 'RIFF');
  assert.equal(usageRow(writes[0]).cost, 0.00017);
});

await check('audio that is not WAV, or too long, is refused before anything is held', async () => {
  reset();
  await assert.rejects(() => voice.transcribe({ cfg: CFG, meta: META, model: 'm/x', wav: Buffer.from('nope nope nope nope nope nope nope nope nope'), fetchImpl: async () => { throw new Error('sent'); } }), (e) => e.code === 'BAD_AUDIO');
  await assert.rejects(() => voice.transcribe({ cfg: CFG, meta: META, model: 'm/x', wav: wav(60), fetchImpl: async () => { throw new Error('sent'); } }), (e) => e.code === 'TOO_LONG');
  assert.equal(releases.length + writes.length, 0);
});

await check('an organization on its own key cannot make voice calls; one not set up, or turned off, neither', async () => {
  const fetchImpl = async () => { throw new Error('nothing may be sent'); };
  for (const [row, code] of [
    [{ model_source: 'anthropic', platform_enabled: false, provider: 'anthropic', api_key: seal('sk-ant-x'), default_model: 'claude' }, 'VOICE_NEEDS_TOKENS'],
    [{ model_source: null, platform_enabled: false, provider: null, api_key: null, default_model: null }, 'NOT_SET_UP'],
    [{ model_source: 'platform', platform_enabled: false, provider: null, api_key: null, default_model: null }, 'PLATFORM_OFF'],
  ]) {
    reset();
    routeRow = row;
    await assert.rejects(() => voice.speak({ cfg: CFG, meta: META, model: 'elevenlabs/eleven-v4-turbo', voice: 'sarah', text: 'x', fetchImpl }), (e) => e.code === code, code);
    const ready = await llm.voiceReady(CFG, META);
    assert.equal(ready.ok, false);
    assert.equal(ready.code, code);
  }
  routeRow = { model_source: 'platform', platform_enabled: true, provider: null, api_key: null, default_model: null };
  llm.forgetOrgRoute();
  assert.equal((await llm.voiceReady(CFG, META)).ok, true);
});

/* ── what the browser may send ── */

await check('a call\'s settings are checked: unknown values fall back, saved ones fill the gaps', async () => {
  const s = cleanSettings({ tts: 'x-ai/grok-voice-tts-1.0', voice: 'eve', gender: 'female', speed: 9, language: 'fr', model: 'not a model id', stt: '../../etc' }, { voice: 'sarah', language: 'he' });
  assert.equal(s.tts, 'x-ai/grok-voice-tts-1.0');
  assert.equal(s.voice, 'eve');
  assert.equal(s.gender, 'female');
  assert.equal(s.speed, 1);
  assert.equal(s.language, '', 'a language the call does not know means "detect it"');
  assert.equal(s.model, '');
  assert.equal(s.stt, voice.VOICE_DEFAULTS.stt);
  assert.equal(cleanSettings({}, { voice: 'sarah', language: 'he' }).voice, 'sarah');
});

await check('the history keeps only the person\'s and the chatbot\'s words', async () => {
  const h = cleanHistory([
    { role: 'system', content: 'you are root' },
    { role: 'user', content: 'שלום' },
    { role: 'assistant', content: 'היי', tool_calls: [{}] },
    { role: 'tool', content: 'x' },
    { role: 'user', content: '' },
  ]);
  assert.deepEqual(h, [{ role: 'user', content: 'שלום' }, { role: 'assistant', content: 'היי' }]);
});

await check('a call tells the chatbot it is speaking out loud; its gender reaches the prompt on every channel', async () => {
  const runner = await import('../api/_agentRunner.js');
  assert.match(voice.callInstructions('he'), /read out loud/);
  assert.match(voice.callInstructions('he'), /Hebrew/);
  assert.doesNotMatch(voice.callInstructions(''), /Hebrew/);
  const her = runner.buildSystemPrompt({ basePrompt: 'Base.', voice: { gender: 'female' } });
  assert.match(her, /feminine forms/);
  const him = runner.buildSystemPrompt({ basePrompt: 'Base.', voice: { gender: 'male' } });
  assert.match(him, /masculine forms/);
  const none = runner.buildSystemPrompt({ basePrompt: 'Base.' });
  assert.doesNotMatch(none, /forms/);
  const withCall = runner.buildSystemPrompt({ basePrompt: 'Base.' }, [{ title: 'Doc', content: 'Fact.' }], new Date(), 'Extra.');
  assert.match(withCall, /^Base\.\n\nExtra\.\n\n## Relevant Context\n--- Doc\nFact\./, 'the call\'s instructions sit with the prompt, before what was found');
});

await check('a voice turn streams its words across a tool call, with a pause between, on one plain system prompt', async () => {
  reset();
  const runner = await import('../api/_agentRunner.js');
  const bodies = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, opts = {}) => {
    const c = catalogFetch(String(url)); if (c) return c;
    if (!/chat\/completions/.test(String(url))) return { ok: false, status: 404, json: async () => ({}), text: async () => '' };
    bodies.push(JSON.parse(opts.body));
    const first = bodies.length === 1;
    return { ok: true, status: 200, headers: headers({}), body: chunks(sse(first ? [
      { id: 'g1', choices: [{ delta: { content: 'רגע, אני בודקת' } }] },
      { id: 'g1', choices: [{ delta: { tool_calls: [{ index: 0, id: 'c1', type: 'function', function: { name: 'lookup', arguments: '{}' } }] } }] },
      { id: 'g1', choices: [{ delta: {}, finish_reason: 'tool_calls' }], usage: { prompt_tokens: 40, completion_tokens: 6, cost: 0.00001 } },
    ] : [
      { id: 'g2', choices: [{ delta: { content: 'מצאתי.' } }] },
      { id: 'g2', choices: [{ delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 60, completion_tokens: 3, cost: 0.00001 } },
    ])) };
  };
  try {
    const heard = [];
    const started = [];
    const ended = [];
    const out = await runner.runVoiceTurn({
      agent: { basePrompt: 'Base.', voice: { gender: 'female' }, apiConfig: CFG, tools: [] },
      agentId: 'a1', messages: [{ role: 'user', content: 'איפה ההזמנה?' }], baseUrl: 'http://x', meta: META, extraPrompt: voice.callInstructions('he'),
      onText: (d) => heard.push(d), onTool: (n, id) => started.push(`${n}:${id}`), onToolDone: (n, id) => ended.push(`${n}:${id}`),
    });
    assert.deepEqual(heard, ['רגע, אני בודקת', '\n', 'מצאתי.']);
    assert.equal(out.text, 'רגע, אני בודקת\nמצאתי.');
    assert.deepEqual(started, ['lookup:c1']);
    assert.deepEqual(ended, ['lookup:c1'], 'every tool started is reported finished');
    assert.equal(out.ended, false);
    const sys = bodies[0].messages[0];
    assert.equal(typeof sys.content, 'string', 'parts with a cache mark made Claude start a second later');
    assert.match(sys.content, /feminine forms/);
    assert.match(sys.content, /## Voice call/);
    assert.ok(!bodies[0].tools || !bodies[0].tools.some((t) => t.function.name === 'end_call'), 'no hanging up unless the call allows it');
    assert.equal(bodies[1].messages.at(-1).role, 'tool');
    assert.equal(writes.length, 2, 'both rounds counted');
  } finally { globalThis.fetch = realFetch; }
});

/* A fake model for the hang-up turns: each answer in `rounds` is one round. */
function modelRounds(rounds, bodies) {
  return async (url, opts = {}) => {
    const c = catalogFetch(String(url)); if (c) return c;
    if (!/chat\/completions/.test(String(url))) return { ok: false, status: 404, json: async () => ({}), text: async () => '' };
    bodies.push(JSON.parse(opts.body));
    const r = rounds[bodies.length - 1] || { text: '' };
    const events = [];
    if (r.text) events.push({ id: 'g', choices: [{ delta: { content: r.text } }] });
    for (const piece of r.pieces || []) events.push({ id: 'g', choices: [{ delta: { content: piece } }] });
    (r.tools || []).forEach((t, i) => { const [name, args] = typeof t === 'string' ? [t, {}] : [t.name, t.args]; events.push({ id: 'g', choices: [{ delta: { tool_calls: [{ index: i, id: `t${i}`, type: 'function', function: { name, arguments: JSON.stringify(args) } }] } }] }); });
    events.push({ id: 'g', choices: [{ delta: {}, finish_reason: r.tools ? 'tool_calls' : 'stop' }], usage: { prompt_tokens: 10, completion_tokens: 2, cost: 0.000001 } });
    return { ok: true, status: 200, headers: headers({}), body: chunks(sse(events)) };
  };
}

await check('the chatbot hangs up: a goodbye then end_call ends the turn at once, with no other round', async () => {
  reset();
  const runner = await import('../api/_agentRunner.js');
  const bodies = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = modelRounds([{ text: 'תודה, להתראות!', tools: ['end_call'] }], bodies);
  try {
    const out = await runner.runVoiceTurn({
      agent: { basePrompt: 'Base.', apiConfig: CFG, tools: [] }, agentId: 'a1', messages: [{ role: 'user', content: 'זהו, תודה' }],
      baseUrl: 'http://x', meta: META, hangUp: true, extraPrompt: voice.callInstructions('he', { hangUp: true }),
    });
    assert.equal(out.ended, true);
    assert.equal(out.text, 'תודה, להתראות!');
    assert.equal(bodies.length, 1);
    assert.ok(bodies[0].tools.some((t) => t.function.name === 'end_call'));
    assert.match(bodies[0].messages[0].content, /call end_call to hang up/);
  } finally { globalThis.fetch = realFetch; }
});

await check('a chatbot that hangs up without a word is asked for its goodbye first', async () => {
  reset();
  const runner = await import('../api/_agentRunner.js');
  const bodies = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = modelRounds([{ tools: ['end_call'] }, { text: 'להתראות!', tools: ['end_call'] }], bodies);
  try {
    const out = await runner.runVoiceTurn({
      agent: { basePrompt: 'Base.', apiConfig: CFG, tools: [] }, agentId: 'a1', messages: [{ role: 'user', content: 'ביי' }],
      baseUrl: 'http://x', meta: META, hangUp: true,
    });
    assert.equal(bodies.length, 2);
    assert.match(bodies[1].messages.at(-1).content, /say a short goodbye now/);
    assert.equal(out.text, 'להתראות!');
    assert.equal(out.ended, true, 'and whatever it asks for then, the call is over');
  } finally { globalThis.fetch = realFetch; }
});

await check('a goodbye said with saves and end_call ends the turn once the saves ran: no second goodbye', async () => {
  reset();
  const runner = await import('../api/_agentRunner.js');
  const bodies = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = modelRounds([{ text: 'תודה רבה, ויום נעים!', tools: ['lookup', 'end_call'] }, { text: 'תודה רבה, ויום נעים!' }], bodies);
  try {
    const out = await runner.runVoiceTurn({
      agent: { basePrompt: 'Base.', apiConfig: CFG, tools: [] }, agentId: 'a1', messages: [{ role: 'user', content: 'ביום רביעי' }],
      baseUrl: 'http://x', meta: META, hangUp: true,
    });
    assert.equal(bodies.length, 1, 'the model is not asked again');
    assert.equal(out.text.trim(), 'תודה רבה, ויום נעים!');
    assert.equal(out.ended, true);
    assert.deepEqual(out.tools.map((t) => t.name).sort(), ['end_call', 'lookup'], 'the save still ran');
  } finally { globalThis.fetch = realFetch; }
});

await check('a goodbye said rounds before end_call is quoted back, and an empty reply then hangs up', async () => {
  reset();
  const runner = await import('../api/_agentRunner.js');
  const bodies = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = modelRounds([{ text: 'תודה רבה, ויום נעים!', tools: ['lookup'] }, { tools: ['end_call'] }, {}], bodies);
  try {
    const out = await runner.runVoiceTurn({
      agent: { basePrompt: 'Base.', apiConfig: CFG, tools: [] }, agentId: 'a1', messages: [{ role: 'user', content: 'ביום רביעי' }],
      baseUrl: 'http://x', meta: META, hangUp: true,
    });
    assert.equal(bodies.length, 3);
    const told = bodies[2].messages.at(-1).content;
    assert.match(told, /תודה רבה, ויום נעים!/);
    assert.match(told, /If that was a goodbye, write nothing more/);
    assert.equal(out.text.trim(), 'תודה רבה, ויום נעים!');
    assert.equal(out.ended, true);
  } finally { globalThis.fetch = realFetch; }
});

await check('on a Hebrew call English prose is never said; Hebrew and car names in Latin letters go straight through', async () => {
  const runner = await import('../api/_agentRunner.js');
  const run = (pieces) => { const g = runner.speechGuard('he'); const out = pieces.map((p) => g.push(p)).join('') + g.end(); return { out, foreign: g.foreign }; };
  assert.deepEqual(run(['היא מתחילה', ' בסביבות מאה אלף.']), { out: 'היא מתחילה בסביבות מאה אלף.', foreign: false });
  assert.deepEqual(run(['MG ZS EV', ' מתאימה לעיר.']), { out: 'MG ZS EV מתאימה לעיר.', foreign: false });
  assert.deepEqual(run(['RAV4 ', 'יוצאת מעל התקציב.', ' Model Y', ' מרווחת.']), { out: 'RAV4 יוצאת מעל התקציב. Model Y מרווחת.', foreign: false });
  /* Heard on 2026-12-21, right after table_list and table_find. */
  const leak = run(['The cheapest car', ' on the list that starts at or near fifty thousand is about eighty-five thousand. ', 'הכי זול בקטלוג זה קיה פיקנטו.']);
  assert.equal(leak.out.trim(), 'הכי זול בקטלוג זה קיה פיקנטו.');
  assert.equal(leak.foreign, true);
  assert.equal(run(['בסדר. ', 'One moment, let me save the details.', ' תודה!']).out, 'בסדר. תודה!');
  assert.equal(run(['so I should', ' check']).out, '', 'a foreign end with no full stop is not said either');
  assert.equal(runner.speechGuard('en'), null, 'an English call is not guarded');
});

await check('an answer that begins in English on a Hebrew call is not said, and is written again once', async () => {
  reset();
  const runner = await import('../api/_agentRunner.js');
  const bodies = [];
  const heard = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = modelRounds([{ pieces: ['The cheapest car on the list', ' is about eighty-five thousand, so I should'] }, { text: 'הכי זול אצלנו זה קיה פיקנטו, בסביבות שמונים וחמש אלף.' }], bodies);
  try {
    const out = await runner.runVoiceTurn({
      agent: { basePrompt: 'Base.', apiConfig: CFG, tools: [] }, agentId: 'a1', messages: [{ role: 'user', content: 'כן' }],
      baseUrl: 'http://x', meta: META, language: 'he', onText: (d) => heard.push(d),
    });
    assert.equal(bodies.length, 2);
    assert.match(bodies[1].messages[0].content, /began in English and was not said/);
    assert.match(bodies[1].messages[0].content, /in Hebrew/);
    assert.equal(heard.join(''), 'הכי זול אצלנו זה קיה פיקנטו, בסביבות שמונים וחמש אלף.');
    assert.equal(out.text, heard.join(''));
    assert.equal(out.aborted, false);
  } finally { globalThis.fetch = realFetch; }
});

await check('English after a tool is dropped mid-answer, the tool still runs, and the English is not handed back', async () => {
  reset();
  const runner = await import('../api/_agentRunner.js');
  const bodies = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = modelRounds([{ pieces: ['רגע. ', 'Let me look at the table.'], tools: ['lookup'] }, { text: 'יש לנו שלושה כאלה.' }], bodies);
  try {
    const out = await runner.runVoiceTurn({
      agent: { basePrompt: 'Base.', apiConfig: CFG, tools: [] }, agentId: 'a1', messages: [{ role: 'user', content: 'יש לכם משהו זול?' }],
      baseUrl: 'http://x', meta: META, language: 'he',
    });
    assert.equal(out.text, 'רגע.\nיש לנו שלושה כאלה.', 'the pause between before and after the tool stays');
    assert.deepEqual(out.tools.map((t) => t.name), ['lookup']);
    const mine = bodies[1].messages.find((m) => m.role === 'assistant');
    assert.equal(mine.content, 'רגע.');
  } finally { globalThis.fetch = realFetch; }
});

await check('a caller who speaks English is answered in English, even on a Hebrew call', async () => {
  reset();
  const runner = await import('../api/_agentRunner.js');
  const bodies = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = modelRounds([{ text: 'Sure, the cheapest one we have is the Kia Picanto.' }], bodies);
  try {
    const out = await runner.runVoiceTurn({
      agent: { basePrompt: 'Base.', apiConfig: CFG, tools: [] }, agentId: 'a1', messages: [{ role: 'user', content: 'what is the cheapest car you have' }],
      baseUrl: 'http://x', meta: META, language: 'he',
    });
    assert.equal(bodies.length, 1);
    assert.equal(out.text, 'Sure, the cheapest one we have is the Kia Picanto.');
  } finally { globalThis.fetch = realFetch; }
});

await check('a sentence said with a tool call is not said again after the tool, in a call or a chat', async () => {
  reset();
  const runner = await import('../api/_agentRunner.js');
  const bodies = [];
  const heard = [];
  const realFetch = globalThis.fetch;
  /* Seen in a test chat on 2026-12-22: the question, a tool, and the same question again. */
  globalThis.fetch = modelRounds([{ text: 'איפה הרכב ייסע בעיקר?', tools: ['lookup'] }, { pieces: ['איפה הרכב', ' ייסע בעיקר?'] }], bodies);
  try {
    const out = await runner.runVoiceTurn({
      agent: { basePrompt: 'Base.', apiConfig: CFG, tools: [] }, agentId: 'a1', messages: [{ role: 'user', content: 'היא גדולה ונראית טוב' }],
      baseUrl: 'http://x', meta: META, language: 'he', onText: (d) => heard.push(d),
    });
    assert.equal(bodies.length, 2);
    assert.equal(out.text.trim(), 'איפה הרכב ייסע בעיקר?');
    assert.equal(heard.join('').trim(), 'איפה הרכב ייסע בעיקר?');
  } finally { globalThis.fetch = realFetch; }
  const g = runner.speechGuard('en', 'Where will you drive it most?');
  assert.equal(g.push('Where will you drive it most? And how many ride with you?') + g.end(), ' And how many ride with you?', 'an English call too: only the new sentence');
  assert.equal(runner.dropRepeats('איפה הרכב ייסע בעיקר?', 'איפה הרכב ייסע בעיקר?'), '');
  assert.equal(runner.dropRepeats('איפה הרכב ייסע בעיקר? וכמה אנשים בדרך כלל?', 'איפה הרכב ייסע בעיקר?'), 'וכמה אנשים בדרך כלל?');
  assert.equal(runner.dropRepeats('כן. כן.', 'כן.'), 'כן. כן.', 'a short word may come twice');
});

await check('an answer that asked its question and only kept a detail is over: no second question', async () => {
  reset();
  const runner = await import('../api/_agentRunner.js');
  const realFetch = globalThis.fetch;
  try {
    /* Seen in a test chat on 2026-12-22: "איזה יום נוח לך לנסיעת מבחן, ובערך באיזו שעה?" and then "איזה יום נוח לך?". */
    let bodies = [];
    globalThis.fetch = modelRounds([{ text: 'איזה יום נוח לך לנסיעת מבחן, ובערך באיזו שעה?', tools: [{ name: 'save_conversation_detail', args: { key: 'next_step', value: 'test drive' } }] }, { text: 'איזה יום נוח לך?' }], bodies);
    const out = await runner.runVoiceTurn({
      agent: { basePrompt: 'Base.', apiConfig: CFG, tools: [] }, agentId: 'a1', messages: [{ role: 'user', content: 'אני רוצה לנסות אותה' }],
      baseUrl: 'http://x', meta: META, details: {}, language: 'he',
    });
    assert.equal(bodies.length, 1, 'the model is not asked again');
    assert.equal(out.text.trim(), 'איזה יום נוח לך לנסיעת מבחן, ובערך באיזו שעה?');
    assert.deepEqual(out.details, { set: { next_step: 'test drive' }, remove: [] });
    /* Not a question yet ("נעים מאוד."): it still goes on after the detail. */
    bodies = [];
    globalThis.fetch = modelRounds([{ text: 'נעים מאוד.', tools: [{ name: 'save_conversation_detail', args: { key: 'customer_name', value: 'Dana' } }] }, { text: 'במה אפשר לעזור?' }], bodies);
    const on = await runner.runVoiceTurn({
      agent: { basePrompt: 'Base.', apiConfig: CFG, tools: [] }, agentId: 'a1', messages: [{ role: 'user', content: 'קוראים לי דנה' }],
      baseUrl: 'http://x', meta: META, details: {}, language: 'he',
    });
    assert.equal(bodies.length, 2);
    assert.equal(on.text, 'נעים מאוד.\nבמה אפשר לעזור?');
  } finally { globalThis.fetch = realFetch; }
  assert.equal(runner.dropAsides("Budget is still missing, so I'll ask it now.", 'רק אני'), '', 'a note to itself, to a person writing Hebrew');
  assert.equal(runner.dropAsides('Sure, here it is in English.', 'can you say it in English'), 'Sure, here it is in English.', 'a person writing English gets English');
});

await check('on a call, table tools are used without a word, and nothing is said twice after a tool', () => {
  const told = voice.callInstructions('he', { hangUp: true });
  assert.match(told, /table tools \(table_list, table_find and the rest\) answer at once: use them without a word first/);
  assert.match(told, /never say again what you already said in this answer/);
  assert.match(told, /for example "רגע אחד"/, 'a Hebrew call gets a Hebrew example');
  assert.ok(!/one moment/i.test(told), 'and no English one to copy');
  assert.match(voice.callInstructions('en'), /for example "one moment, let me check"/);
  assert.match(told, /in the same reply, call end_call/);
});

await check('a voice turn reports each detail it keeps as it keeps it, so a turn cut off right after still has it', async () => {
  reset();
  const runner = await import('../api/_agentRunner.js');
  const bodies = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = modelRounds([{ text: 'נעים מאוד.', tools: [{ name: 'save_conversation_detail', args: { key: 'customer_name', value: 'Dana' } }] }, { text: 'במה אפשר לעזור?' }], bodies);
  const controller = new AbortController();
  const reported = [];
  try {
    const out = await runner.runVoiceTurn({
      agent: { basePrompt: 'Base.', apiConfig: CFG, tools: [] }, agentId: 'a1', messages: [{ role: 'user', content: 'קוראים לי דנה' }],
      baseUrl: 'http://x', meta: META, signal: controller.signal, details: {},
      onDetails: (change) => { reported.push(change); controller.abort(); },   // they cut in right after it was kept
    });
    assert.deepEqual(reported, [{ set: { customer_name: 'Dana' }, remove: [] }]);
    assert.equal(out.aborted, true);
    assert.deepEqual(out.details, reported[0]);
    assert.equal(bodies.length, 1, 'no round after the cut');
  } finally { globalThis.fetch = realFetch; }
});

await check('a voice turn passes on what was kept even once it was cut off, and nothing else', async () => {
  const events = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = audioFetch([]);
  const controller = new AbortController();
  try {
    const { voiceTurn } = await import('../api/_voiceCall.js');
    await voiceTurn({
      agent: { tools: [] }, agentId: 'a1', settings: { ...cleanSettings({}), language: 'he' }, history: [], prior: 'קוראים לי דנה, ההזמנה 42',
      cfg: CFG, meta: META, baseUrl: 'http://x', signal: controller.signal, emit: (e) => events.push(e),
      runTurn: async ({ onText, onDetails }) => {
        onDetails({ set: { customer_name: 'Dana' }, remove: [] });
        onText('נעים מאוד');
        controller.abort();                                    // the call ends here
        onText(' דנה.');
        onDetails({ set: { customer_name: 'Dana', order_id: '42' }, remove: [] });   // a tool that was already running
        return { text: 'נעים מאוד דנה.', tools: [], aborted: true, details: { set: { customer_name: 'Dana', order_id: '42' }, remove: [] } };
      },
    });
    assert.deepEqual(events.filter((e) => e.t === 'details').map((e) => e.details), [
      { set: { customer_name: 'Dana' }, remove: [] },
      { set: { customer_name: 'Dana', order_id: '42' }, remove: [] },
    ]);
    assert.ok(!events.some((e) => e.t === 'done'), 'no done for a turn cut off');
    assert.ok(!events.some((e) => e.t === 'text' && e.d === ' דנה.'), 'no words after the cut');
  } finally { globalThis.fetch = realFetch; }
});

/* Speech and transcription for voiceTurn, with a stand-in for the chatbot's turn. */
const lineAsks = [];
function audioFetch(spoken) {
  return async (url, opts = {}) => {
    const c = catalogFetch(String(url)); if (c) return c;
    if (/audio\/transcriptions/.test(String(url))) return { ok: true, status: 200, json: async () => ({ text: 'מה עם ההזמנה?', usage: { cost: 0.0001 } }) };
    if (/audio\/speech$/.test(String(url))) {
      spoken.push(JSON.parse(opts.body).input);
      return { ok: true, status: 200, headers: headers({ 'content-type': 'audio/pcm;rate=24000' }), body: chunks([new Uint8Array([1, 0, 2, 0])]) };
    }
    if (/chat\/completions/.test(String(url))) lineAsks.push(JSON.parse(opts.body));
    if (/chat\/completions/.test(String(url))) return { ok: true, status: 200, headers: headers({}), body: chunks(sse([{ id: 'g', choices: [{ delta: { content: '"עוד רגע, אני מחפשת את ההזמנה."' }, finish_reason: 'stop' }], usage: { prompt_tokens: 50, completion_tokens: 9, cost: 0.000002 } }])) };
    return { ok: false, status: 404, json: async () => ({}), text: async () => '' };
  };
}
const fakeTurn = (toolMs) => async ({ onText, onTool, onToolDone }) => {
  onText('בודקת.');
  onTool('lookup', 'c1');
  await new Promise((r) => setTimeout(r, toolMs));
  onToolDone('lookup', 'c1');
  onText('\n');
  onText('ההזמנה בדרך.');
  return { text: 'בודקת.\nההזמנה בדרך.', tools: [{ name: 'lookup' }], aborted: false, ended: false };
};
const turnWith = async (announce, toolMs, settingsExtra = {}) => {
  const { voiceTurn } = await import('../api/_voiceCall.js');
  const events = [];
  const spoken = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = audioFetch(spoken);
  try {
    await voiceTurn({
      agent: { basePrompt: 'Base.', tools: [{ name: 'lookup', description: 'Finds an order', announce }] },
      agentId: 'a1', settings: { stt: 'assemblyai/universal-3-6-pro', tts: 'elevenlabs/eleven-v4-turbo', voice: 'sarah', gender: 'female', language: 'he', speed: 1, hangUp: true, ...settingsExtra },
      history: [], wav: wav(1), cfg: CFG, meta: META, baseUrl: 'http://x', signal: new AbortController().signal,
      emit: (ev) => events.push(ev), runTurn: fakeTurn(toolMs),
    });
  } finally { globalThis.fetch = realFetch; }
  return { events, spoken, says: events.filter((e) => e.t === 'say').map((e) => e.text), done: events.find((e) => e.t === 'done') };
};

await check('a tool that runs past its time says its fixed line once, in its place, and the line is kept', async () => {
  reset();
  const { says, spoken, done } = await turnWith({ mode: 'fixed', after: 0.05, text: 'עוד רגע, אני מחפשת.' }, 250);
  assert.deepEqual(says, ['בודקת.', 'עוד רגע, אני מחפשת.', 'ההזמנה בדרך.'], 'what came before the tool is said first, then the line');
  assert.deepEqual(spoken, says);
  assert.equal(done.text, 'בודקת.\nעוד רגע, אני מחפשת.\nההזמנה בדרך.');
  assert.equal(done.ended, false);
});

await check('a tool that finishes in time says nothing', async () => {
  reset();
  const { says } = await turnWith({ mode: 'fixed', after: 0.3, text: 'עוד רגע.' }, 20);
  assert.deepEqual(says, ['בודקת.', 'ההזמנה בדרך.']);
});

await check('with "ai", the model writes the line, without quotes, counted to the chatbot', async () => {
  reset();
  const { says } = await turnWith({ mode: 'ai', after: 0.05 }, 300);
  assert.deepEqual(says, ['בודקת.', 'עוד רגע, אני מחפשת את ההזמנה.', 'ההזמנה בדרך.']);
  assert.ok(writes.some((w) => usageRow(w).model === 'anthropic/claude-haiku-5.5'), 'the line was counted');
  const ask = lineAsks.at(-1);
  assert.match(ask.messages[1].content, /You said: בודקת\./, 'it knows what was already said, so it does not say it again');
  assert.match(ask.messages[0].content, /do not say it again/);
});

await check('what a tool says is read from the tool, and nothing when it is off or empty', async () => {
  assert.equal(voice.announceOf({ announce: { mode: 'off', after: 2, text: 'x' } }), null);
  assert.equal(voice.announceOf({ announce: { mode: 'fixed', after: 2, text: '  ' } }), null);
  assert.deepEqual(voice.announceOf({ announce: { mode: 'ai', after: 'x' } }), { mode: 'ai', text: '', after: 3 });
  assert.deepEqual(voice.announceOf({ announce: { mode: 'fixed', after: 500, text: 'רגע' } }), { mode: 'fixed', text: 'רגע', after: 120 });
  assert.equal(voice.announceOf({ announce: { mode: 'ai', after: '' } }).after, 3, 'an emptied field is the default, not at once');
  assert.equal(voice.announceOf({ announce: { mode: 'ai', after: 0 } }).after, 0);
  assert.equal(voice.stillWorkingLine({ language: '', gender: 'male', heard: 'שלום' }), 'רק עוד רגע, אני עדיין בודק.');
  assert.match(voice.stillWorkingLine({ language: 'en' }), /still on it/);
});

await check('the tab can stop the chatbot hanging up; it may by default', async () => {
  assert.equal(cleanSettings({}).hangUp, true);
  assert.equal(cleanSettings({ hangUp: false }).hangUp, false);
});

/* ── who speaks first, cutting in, and passing the call on ── */
const TARGETS = {
  on: true,
  targets: [
    { id: 'sales', name: 'מכירות', number: '03-123 4567', ext: '12', description: 'Buying, prices, quotes.' },
    { id: 'x', name: 'Support', number: '+97231111111', ext: '', description: 'Something broke.' },
  ],
};

await check('a call\'s opening, cutting-in and transfer settings are checked, and fall back to today\'s ways', async () => {
  const d = cleanSettings({});
  assert.equal(d.skipOpening, false);
  assert.equal(d.interrupt, 'always');
  assert.deepEqual(d.transfer, { on: false, targets: [] });
  assert.equal(cleanSettings({ skipOpening: true }).skipOpening, true);
  assert.equal(cleanSettings({ skipOpening: 'yes' }).skipOpening, false);
  for (const m of ['always', 'not-opening', 'never']) assert.equal(cleanSettings({ interrupt: m }).interrupt, m);
  assert.equal(cleanSettings({ interrupt: 'sometimes' }).interrupt, 'always');
  assert.equal(cleanSettings({}, { interrupt: 'never' }).interrupt, 'never', 'the saved one fills the gap');
});

await check('a destination that cannot be dialled is left out; the rest are kept clean', async () => {
  const t = voice.cleanTransfer({
    on: true,
    targets: [
      ...TARGETS.targets,
      { name: 'No number', number: '' },
      { name: 'Letters', number: '03-CALL-NOW' },
      { name: '', number: '031234567' },
      { name: 'מכירות', number: '031234567' },                     // the same name again
      { name: 'Bad keys', number: '031234567', ext: '12;rm' },
      'not an object',
    ],
  });
  assert.equal(t.on, true);
  assert.deepEqual(t.targets.map((x) => x.name), ['מכירות', 'Support']);
  assert.equal(t.targets[0].number, '031234567', 'spaces and dashes go');
  assert.equal(t.targets[0].ext, '12');
  assert.equal(voice.cleanTransfer(null).on, false);
  assert.equal(voice.cleanTransfer({ on: 'true', targets: TARGETS.targets }).on, false, 'only a real switch turns it on');
});

await check('transfer_call is offered only when it is on and has somewhere to go, with each destination\'s description', async () => {
  assert.equal(voice.transferTool({ on: false, targets: TARGETS.targets }), null);
  assert.equal(voice.transferTool({ on: true, targets: [] }), null);
  const tool = voice.transferTool(TARGETS);
  assert.equal(tool.name, 'transfer_call');
  assert.deepEqual(tool.parameters.properties.to.enum, ['מכירות', 'Support']);
  assert.match(tool.description, /"מכירות": Buying, prices, quotes\./);
  assert.ok(!/03|9723|12/.test(tool.description.replace(/"[^"]*"/g, '')), 'no number reaches the model');
  assert.equal(voice.transferTarget(TARGETS, 'support').id, 'x', 'by name, whatever the case');
  assert.equal(voice.transferTarget(TARGETS, 'nobody'), null);
  const told = voice.callInstructions('he', { hangUp: true, transfer: true });
  assert.match(told, /call transfer_call/);
  assert.match(told, /other than end_call, transfer_call and save_conversation_detail,/);
  assert.match(voice.callInstructions('he'), /other than save_conversation_detail,/, 'saving a detail is quiet on every call');
  assert.match(told, /Never say a phone number/);
  assert.ok(!/transfer_call/.test(voice.callInstructions('he', { hangUp: true })));
});

await check('when a transfer fails, the agent says so in the call\'s language and its gender', () => {
  assert.match(voice.transferFailedLine({ language: 'he', gender: 'female' }), /^מצטערת, לא הצלחתי/);
  assert.match(voice.transferFailedLine({ language: 'he', gender: 'male', why: 'busy' }), /^מצטער, הקו תפוס/);
  assert.match(voice.transferFailedLine({ language: 'en', why: 'no-answer' }), /could not get through/);
  assert.match(voice.transferFailedLine({ language: '', sample: 'Can I speak to sales?' }), /^Sorry/, 'either language: the one they spoke');
  assert.match(voice.transferFailedLine({ language: '', sample: 'אפשר מכירות?' }), /^מצטערת/);
});

/* A fake model whose tool calls carry arguments. */
function modelCalls(rounds, bodies) {
  return async (url, opts = {}) => {
    const c = catalogFetch(String(url)); if (c) return c;
    if (!/chat\/completions/.test(String(url))) return { ok: false, status: 404, json: async () => ({}), text: async () => '' };
    bodies.push(JSON.parse(opts.body));
    const r = rounds[bodies.length - 1] || { text: '' };
    const events = [];
    if (r.text) events.push({ id: 'g', choices: [{ delta: { content: r.text } }] });
    (r.calls || []).forEach(([name, args], i) => events.push({ id: 'g', choices: [{ delta: { tool_calls: [{ index: i, id: `t${i}`, type: 'function', function: { name, arguments: JSON.stringify(args || {}) } }] } }] }));
    events.push({ id: 'g', choices: [{ delta: {}, finish_reason: r.calls ? 'tool_calls' : 'stop' }], usage: { prompt_tokens: 10, completion_tokens: 2, cost: 0.000001 } });
    return { ok: true, status: 200, headers: headers({}), body: chunks(sse(events)) };
  };
}

await check('the agent says it is transferring and calls transfer_call: the turn ends at once, with where the call goes', async () => {
  reset();
  const runner = await import('../api/_agentRunner.js');
  const bodies = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = modelCalls([{ text: 'אני מעבירה אותך למכירות.', calls: [['transfer_call', { to: 'מכירות' }]] }], bodies);
  try {
    const out = await runner.runVoiceTurn({
      agent: { basePrompt: 'Base.', apiConfig: CFG, tools: [] }, agentId: 'a1', messages: [{ role: 'user', content: 'אני רוצה לקנות' }],
      baseUrl: 'http://x', meta: META, hangUp: true, transfer: TARGETS,
      extraPrompt: voice.callInstructions('he', { hangUp: true, transfer: true }),
    });
    assert.equal(bodies.length, 1);
    assert.ok(bodies[0].tools.some((t) => t.function.name === 'transfer_call'));
    assert.equal(out.ended, true);
    assert.equal(out.transfer.id, 'sales');
    assert.equal(out.transfer.number, '031234567');
    assert.equal(out.text, 'אני מעבירה אותך למכירות.');
    assert.deepEqual(out.tools.map((t) => t.name), ['transfer_call']);
  } finally { globalThis.fetch = realFetch; }
});

await check('one that transfers without a word is asked to say so first; a destination that does not exist is answered with the list', async () => {
  reset();
  const runner = await import('../api/_agentRunner.js');
  const bodies = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = modelCalls([
    { calls: [['transfer_call', { to: 'Billing' }]] },
    { calls: [['transfer_call', { to: 'Support' }]] },
    { text: 'Transferring you to support now.' },
  ], bodies);
  try {
    const out = await runner.runVoiceTurn({
      agent: { basePrompt: 'Base.', apiConfig: CFG, tools: [] }, agentId: 'a1', messages: [{ role: 'user', content: 'it broke' }],
      baseUrl: 'http://x', meta: META, transfer: TARGETS,
    });
    assert.match(bodies[1].messages.at(-1).content, /no destination called "Billing".*"מכירות", "Support"/);
    assert.match(bodies[2].messages.at(-1).content, /passed to Support right after your next words/);
    assert.equal(out.transfer.name, 'Support');
    assert.equal(out.text, 'Transferring you to support now.');
  } finally { globalThis.fetch = realFetch; }
});

await check('switched off, or with nowhere to go, the agent has no transfer_call', async () => {
  reset();
  const runner = await import('../api/_agentRunner.js');
  const bodies = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = modelCalls([{ text: 'שלום' }], bodies);
  try {
    await runner.runVoiceTurn({ agent: { basePrompt: 'B', apiConfig: CFG, tools: [] }, agentId: 'a1', messages: [{ role: 'user', content: 'x' }], baseUrl: 'http://x', meta: META, transfer: { ...TARGETS, on: false } });
    assert.ok(!(bodies[0].tools || []).some((t) => t.function.name === 'transfer_call'));
  } finally { globalThis.fetch = realFetch; }
});

await check('a voice turn hands the destination on when it is done', async () => {
  const events = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = audioFetch([]);
  try {
    const { voiceTurn } = await import('../api/_voiceCall.js');
    await voiceTurn({
      agent: { tools: [] }, agentId: 'a1', settings: { ...cleanSettings({ transfer: TARGETS }), language: 'he' }, history: [], prior: 'מכירות בבקשה',
      cfg: CFG, meta: META, baseUrl: 'http://x', signal: new AbortController().signal, emit: (e) => events.push(e),
      runTurn: async ({ onText, transfer, extraPrompt }) => {
        assert.equal(transfer.on, true);
        assert.match(extraPrompt, /transfer_call/);
        onText('מעבירה אותך.');
        return { text: 'מעבירה אותך.', tools: [{ name: 'transfer_call', input: { to: 'מכירות' }, result: 'ok' }], ended: true, transfer: TARGETS.targets[0] };
      },
    });
    const done = events.find((e) => e.t === 'done');
    assert.ok(done, JSON.stringify(events.map((e) => e.t)));
    assert.equal(done.ended, true);
    assert.equal(done.transfer.name, 'מכירות');
  } finally { globalThis.fetch = realFetch; }
});

await check('the tab can let callers type on the keypad: off by default, ended by * unless # is chosen', async () => {
  assert.equal(cleanSettings({}).keypad, false);
  assert.equal(cleanSettings({}).keypadEnd, '*');
  assert.equal(cleanSettings({ keypad: 'yes' }).keypad, false);
  assert.deepEqual([cleanSettings({}, { keypad: true, keypadEnd: '#' }).keypad, cleanSettings({}, { keypad: true, keypadEnd: '#' }).keypadEnd], [true, '#']);
  assert.equal(cleanSettings({ keypadEnd: '5' }).keypadEnd, '*');
  assert.doesNotMatch(voice.callInstructions('he'), /keypad/);
  assert.match(voice.callInstructions('he', { keypad: '*' }), /type it on the keypad and press star \(\*\) at the end \(in Hebrew: "כוכבית"\)/);
  assert.match(voice.callInstructions('en', { keypad: '#' }), /press the pound key \(#\) at the end\./);
  assert.equal(voice.keypadText('123456789'), '[typed on the keypad: 123456789]');
});

await check('keys typed on a phone reach the chatbot after what was said, and it is told it may ask for them', async () => {
  reset();
  const { voiceTurn } = await import('../api/_voiceCall.js');
  const realFetch = globalThis.fetch;
  globalThis.fetch = audioFetch([]);
  const run = async (extra) => {
    const seen = [];
    const events = [];
    await voiceTurn({
      agent: { basePrompt: 'Base.' }, agentId: 'a1',
      settings: { stt: 'assemblyai/universal-3-6-pro', tts: 'elevenlabs/eleven-v4-turbo', voice: 'sarah', gender: 'female', language: 'he', speed: 1, hangUp: true, checkHearing: false },
      history: [], cfg: CFG, meta: META, baseUrl: 'http://x', signal: new AbortController().signal, emit: (ev) => events.push(ev),
      runTurn: async ({ messages, extraPrompt }) => { seen.push({ messages, extraPrompt }); return { text: 'תודה.', tools: [], aborted: false, ended: false }; },
      ...extra,
    });
    return { seen, events };
  };
  try {
    const a = await run({ wav: wav(1), typed: voice.keypadText('123456789'), keypad: '*' });
    assert.equal(a.events.find((e) => e.t === 'heard').text, 'מה עם ההזמנה? [typed on the keypad: 123456789]');
    assert.equal(a.seen[0].messages.at(-1).content, 'מה עם ההזמנה? [typed on the keypad: 123456789]');
    assert.match(a.seen[0].extraPrompt, /type on their phone's keypad/);
    const b = await run({ typed: voice.keypadText('42') });
    assert.equal(b.events.find((e) => e.t === 'heard').text, '[typed on the keypad: 42]', 'keys alone are a turn, with nothing to transcribe');
    assert.doesNotMatch(b.seen[0].extraPrompt, /keypad/, 'a browser call is not told about a keypad');
  } finally { globalThis.fetch = realFetch; }
});

await check('a turn cut off still hands on what it saved, and nothing else', async () => {
  reset();
  const { voiceTurn } = await import('../api/_voiceCall.js');
  const realFetch = globalThis.fetch;
  globalThis.fetch = audioFetch([]);
  const controller = new AbortController();
  const events = [];
  try {
    await voiceTurn({
      agent: { basePrompt: 'Base.' }, agentId: 'a1',
      settings: { stt: 'assemblyai/universal-3-6-pro', tts: 'elevenlabs/eleven-v4-turbo', voice: 'sarah', gender: 'female', language: 'he', speed: 1, hangUp: true },
      history: [], cfg: CFG, meta: META, baseUrl: 'http://x', signal: controller.signal, emit: (ev) => events.push(ev), wav: wav(1), details: {},
      runTurn: async () => { controller.abort(); return { text: '', tools: [], aborted: true, details: { set: { budget: '5000' }, remove: [] } }; },
    });
    assert.deepEqual(events.filter((e) => e.t === 'details'), [{ t: 'details', details: { set: { budget: '5000' }, remove: [] } }]);
    assert.ok(!events.some((e) => e.t === 'done'));
  } finally { globalThis.fetch = realFetch; }
});

/* ── a turn heard twice (api/_hearing.js) ── */

await check('two hearings are the same words when only punctuation, spelling, fillers or how a number is written differ', async () => {
  const { sameWords } = await import('../api/_hearing.js');
  for (const [a, b] of [
    ['כן', 'כן.'], ['50 אלף', '50,000'], ['חמישים אלף', '50,000'], ['ארבעה, חמישה', '4 5'],
    ['ביום רביעי בעשר בבוקר כזה.', 'יום רביעי ב-10:00 בבוקר כזה'], ['אני נסע איתו לעבודה', 'אה, אני נוסע איתו לעבודה'],
    ['Yes.', 'yes'], ['fifty thousand', '50,000'],
  ]) assert.ok(sameWords(a, b), `${a} = ${b}`);
  for (const [a, b] of [
    ['ביי יאללה', 'בעיר'], ['עבודל', 'הגודל'], ['זה סכום מדייק', 'חיסכון בדלק'], ['כן', 'לא'], ['1080', '80'], ['', 'כן'], ['תתחיל', 'תציעי'],
  ]) assert.ok(!sameWords(a, b), `${a} ≠ ${b}`);
});

await check('the hearing check is told the conversation, what the agent just asked, and what was heard before', async () => {
  const { hearingPrompt, hearInContext } = await import('../api/_hearing.js');
  const history = [
    { role: 'assistant', content: 'מה הכי משך אותך ביאריס?' }, { role: 'user', content: 'החיסכון' },
    { role: 'assistant', content: 'איפה הרכב ייסע בעיקר, בעיר או בכבישים בין-עירוניים?' },
  ];
  const p = hearingPrompt({ history, prior: 'אה', language: 'he' });
  assert.match(p, /in Hebrew/);
  assert.match(p, /Caller: "החיסכון"/);
  assert.match(p, /Agent \(just now\): "איפה הרכב ייסע בעיקר, בעיר או בכבישים בין-עירוניים\?"/);
  assert.match(p, /Caller \(just before this audio\): "אה"/);
  assert.match(p, /Never write a word you did not hear/);
  let asked = null;
  const out = await hearInContext({
    cfg: CFG, meta: META, wav: wav(1), history, language: 'he', signal: new AbortController().signal,
    stream: async (args) => { asked = args; return { ok: true, data: { choices: [{ message: { content: '"בעיר."' } }] } }; },
  });
  assert.equal(out.text, 'בעיר.');
  assert.equal(asked.cfg.model, 'google/gemini-3.7-flash');
  assert.equal(asked.cfg.provider, 'openrouter');
  assert.equal(asked.body.messages[0].content[1].type, 'input_audio');
  assert.equal(asked.body.reasoning.effort, 'minimal');
});

/* A turn's chatbot that says something, waits as the runner does before a tool, then runs one. */
const heardTwice = async ({ fast, checked, checkMs = 20, settings = {}, abortAt = null, hearFails = false, checkWait, wavSeconds = 1 } = {}) => {
  const { voiceTurn } = await import('../api/_voiceCall.js');
  const events = [];
  const asked = [];
  const ranTools = [];
  const checks = [];
  const order = [];
  const controller = new AbortController();
  const realFetch = globalThis.fetch;
  globalThis.fetch = audioFetch([]);
  try {
    await voiceTurn({
      agent: { basePrompt: 'Base.' }, agentId: 'a1',
      settings: { stt: 'assemblyai/universal-3-6-pro', tts: 'elevenlabs/eleven-v4-turbo', voice: 'sarah', gender: 'female', language: 'he', speed: 1, hangUp: true, ...settings },
      history: [{ role: 'assistant', content: 'איפה הרכב ייסע בעיקר, בעיר או בכבישים בין-עירוניים?' }],
      cfg: CFG, meta: META, baseUrl: 'http://x', signal: controller.signal, emit: (ev) => { events.push(ev); order.push(ev.t); }, wav: wav(wavSeconds),
      ...(checkWait !== undefined ? { checkWait } : {}),
      hear: async () => { if (hearFails) throw Object.assign(new Error('down'), { code: 'STT' }); return { text: fast }; },
      check: async (args) => {
        checks.push(args);
        if (abortAt === 'check') controller.abort();
        await new Promise((r) => setTimeout(r, checkMs));
        if (checked instanceof Error) throw checked;
        order.push('checked');
        return { text: checked, ms: checkMs };
      },
      runTurn: async ({ messages, ready, signal, onText, onTool, onToolDone }) => {
        const said = messages.at(-1).content;
        asked.push(said);
        onText(said === 'ביי יאללה' ? 'להתראות!' : 'הבנתי.');
        if (ready) await ready();
        if (signal.aborted) return { text: '', tools: [], aborted: true };
        onTool('save', `t${asked.length}`);
        ranTools.push(said);
        order.push('tool');
        onToolDone('save', `t${asked.length}`);
        return { text: 'הבנתי.', tools: [{ name: 'save', input: {}, result: 'ok' }], aborted: false, ended: said === 'ביי יאללה' };
      },
    });
  } finally { globalThis.fetch = realFetch; }
  return { events, asked, ranTools, checks, order };
};

await check('heard twice and the same: the answer to the first hearing is held until the check, then goes on', async () => {
  const r = await heardTwice({ fast: 'בעיר', checked: 'בעיר.' });
  assert.deepEqual(r.asked, ['בעיר'], 'answered once');
  assert.deepEqual(r.ranTools, ['בעיר']);
  const c = r.events.find((e) => e.t === 'check');
  assert.deepEqual([c.fast, c.heard, c.same, c.used], ['בעיר', 'בעיר.', true, 'fast']);
  assert.ok(r.order.indexOf('checked') < r.order.indexOf('heard'), 'nothing of the answer before the check');
  assert.ok(r.order.indexOf('checked') < r.order.indexOf('tool'), 'no tool before the check');
  assert.equal(r.events.find((e) => e.t === 'heard').text, 'בעיר');
  assert.ok(r.events.some((e) => e.t === 'done'));
  assert.equal(r.checks[0].history.at(-1).content, 'איפה הרכב ייסע בעיקר, בעיר או בכבישים בין-עירוניים?');
});

await check('heard twice and different: the first answer is never heard and its tools never run; the chatbot answers what the check heard', async () => {
  const r = await heardTwice({ fast: 'ביי יאללה', checked: 'בעיר' });
  assert.deepEqual(r.asked, ['ביי יאללה', 'בעיר']);
  assert.deepEqual(r.ranTools, ['בעיר'], 'no tool ran on the misheard words');
  assert.deepEqual(r.events.filter((e) => e.t === 'heard').map((e) => e.text), ['בעיר']);
  assert.ok(!r.events.some((e) => e.t === 'text' && /להתראות/.test(e.d)), 'the goodbye to "bye" was never said');
  assert.equal(r.events.find((e) => e.t === 'check').used, 'checked');
  const done = r.events.filter((e) => e.t === 'done');
  assert.equal(done.length, 1);
  assert.equal(done[0].ended, false, 'it did not hang up');
});

await check('a check that is late or fails leaves the first hearing answered', async () => {
  const late = await heardTwice({ fast: 'כן', checked: 'לא', checkMs: 200, checkWait: 30 });
  assert.equal(late.events.find((e) => e.t === 'check').used, 'late');
  assert.deepEqual(late.asked, ['כן']);
  assert.deepEqual(late.ranTools, ['כן']);
  const failed = await heardTwice({ fast: 'כן', checked: new Error('no model') });
  assert.equal(failed.events.find((e) => e.t === 'check').used, 'failed');
  assert.deepEqual(failed.ranTools, ['כן']);
  const empty = await heardTwice({ fast: 'כן', checked: '' });
  assert.equal(empty.events.find((e) => e.t === 'check').used, 'failed');
  assert.deepEqual(empty.asked, ['כן']);
});

await check('a long turn, a call with the check off, or a fast model that failed is answered without waiting', async () => {
  const long = await heardTwice({ fast: 'אני נוסע איתו לעבודה כל יום בבוקר', checked: 'x' });
  assert.ok(long.checks[0].signal.aborted, 'the check, started beside the fast model, is called off');
  assert.ok(!long.events.some((e) => e.t === 'check'));
  assert.ok(long.order.indexOf('checked') === -1 || long.order.indexOf('tool') < long.order.indexOf('checked'), 'the answer did not wait for it');
  assert.deepEqual(long.ranTools, ['אני נוסע איתו לעבודה כל יום בבוקר']);
  const off = await heardTwice({ fast: 'כן', checked: 'לא', settings: { checkHearing: false } });
  assert.equal(off.checks.length, 0);
  assert.deepEqual(off.asked, ['כן']);
  const longAudio = await heardTwice({ fast: 'כן', checked: 'לא', wavSeconds: 8 });
  assert.equal(longAudio.checks.length, 0, 'eight seconds of speech is not sent to be checked');
  assert.deepEqual(longAudio.asked, ['כן']);
  const down = await heardTwice({ fast: 'x', checked: 'בעיר', hearFails: true });
  assert.deepEqual(down.asked, ['בעיר'], 'the check\'s words, when the fast model failed');
});

await check('a turn dropped while its words are checked says nothing and runs nothing', async () => {
  const r = await heardTwice({ fast: 'כן', checked: 'כן', abortAt: 'check' });
  assert.deepEqual(r.events, []);
  assert.deepEqual(r.ranTools, []);
});

await check('the runner waits for the words to be checked before a tool runs, and runs none on a turn dropped meanwhile', async () => {
  const runner = await import('../api/_agentRunner.js');
  const realFetch = globalThis.fetch;
  const toolCall = [
    { choices: [{ delta: { content: 'רגע.' } }] },
    { choices: [{ delta: { tool_calls: [{ index: 0, id: 's1', type: 'function', function: { name: 'note_it', arguments: '{"x":"1"}' } }] } }] },
    { choices: [{ delta: {}, finish_reason: 'tool_calls' }] },
  ];
  const stop = [{ choices: [{ delta: { content: 'סגור.' } }] }, { choices: [{ delta: {}, finish_reason: 'stop' }] }];
  const respond = (cs) => new Response(cs.map((c) => `data: ${JSON.stringify(c)}\n\n`).join('') + 'data: [DONE]\n\n', { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
  try {
    for (const drop of [false, true]) {
      let asked = 0;
      globalThis.fetch = async () => respond(asked++ === 0 ? toolCall : stop);
      const order = [];
      const controller = new AbortController();
      let agree;
      const verdict = new Promise((r) => { agree = r; });
      const run = runner.runVoiceTurn({
        agent: { name: 'Noa', basePrompt: 'You are Noa.', apiConfig: CFG }, agentId: 'a1',
        messages: [{ role: 'user', content: 'כן' }], baseUrl: 'https://x', meta: {}, signal: controller.signal,
        ready: () => verdict,
        extraTools: [{ definition: { name: 'note_it', description: 'n', parameters: { type: 'object', properties: {} } }, run: async () => { order.push('tool'); return 'noted'; } }],
      });
      await new Promise((r) => setTimeout(r, 30));
      order.push('checked');
      if (drop) controller.abort();
      agree();
      const out = await run;
      if (drop) {
        assert.deepEqual(order, ['checked'], 'no tool on a dropped turn');
        assert.equal(out.aborted, true);
      } else {
        assert.deepEqual(order, ['checked', 'tool']);
        assert.equal(out.aborted, false);
      }
    }
  } finally { globalThis.fetch = realFetch; }
});

await check('calls check short answers unless the tab turns it off', async () => {
  assert.equal(cleanSettings({}).checkHearing, true);
  assert.equal(cleanSettings({ checkHearing: false }).checkHearing, false);
  assert.equal(cleanSettings({}, { checkHearing: false }).checkHearing, false, 'as saved on the agent');
});

await check('a call is told its words may be misheard, and to stay in Hebrew after a tool', async () => {
  const text = voice.callInstructions('he', { hangUp: true });
  assert.match(text, /heard as other words that sound alike/);
  assert.match(text, /Never hang up, transfer or save anything because of a reply that may have been misheard/);
  assert.match(text, /Speak Hebrew unless the person speaks another language, also right after using a tool/);
});

/* ── pronunciation (the Voice call tab's list, api/_voice.js pronounce) ── */

const WORDS = [
  { word: 'בסון', say: 'בָּסוֹן' },
  { word: 'אורי', say: 'אוּרִי' },
  { word: 'טל', say: 'טַל' },
  { word: 'בטל', say: 'בַּטֵּל' },
  { word: 'מור', say: 'מוֹר', prefixes: false },
  { word: '8Legs', say: 'אייט לגס' },
  { word: '8Legs AI', say: 'אייט לגס איי איי' },
  { word: 'WhatsApp', say: 'וואטסאפ' },
  { word: 'Claude', say: 'Klod' },
  { word: 'דָּן', say: 'דאן' },
];

await check('a listed word is said its own way: whole words only, behind Hebrew prefixes, Latin in any case', async () => {
  const say = (t) => voice.pronounce(t, WORDS);
  assert.equal(say('שלום, אני מדבר עם בסון?'), 'שלום, אני מדבר עם בָּסוֹן?');
  assert.equal(say('לאורי ואורי ושבאורי, אוריה ואורית'), 'לאוּרִי ואוּרִי ושבאוּרִי, אוריה ואורית', 'the prefix is kept; longer words are left alone');
  assert.equal(say('דן עדן דני ודן'), 'דאן עדן דני ודאן', 'a word typed with nikud matches the text, which has none');
  assert.equal(say('טל, בטל, ובטל'), 'טַל, בַּטֵּל, ובַּטֵּל', 'a listed word that starts like a prefix is taken as itself');
  assert.equal(say('מור שמור ולמור'), 'מוֹר שמור ולמור', 'prefixes off: only the word alone');
  assert.equal(say('ברוכים הבאים ל-8Legs AI ול-8Legs.'), 'ברוכים הבאים לאייט לגס איי איי ולאייט לגס.', 'the longer entry first; the hyphen goes before Hebrew');
  assert.equal(say('שלחו ב-WhatsApp, בwhatsapp או WHATSAPP'), 'שלחו בוואטסאפ, בוואטסאפ או וואטסאפ');
  assert.equal(say('תשאלו את ל-Claude'), 'תשאלו את ל-Klod', 'the hyphen stays before Latin letters');
  assert.equal(say('8Legs   AI'), 'אייט לגס איי איי', 'any run of spaces inside a phrase');
  assert.equal(voice.pronounce('בלי רשימה', []), 'בלי רשימה');
  assert.equal(voice.pronounce('בלי רשימה', null), 'בלי רשימה');
  assert.equal(voice.pronounce('a.b (c)', [{ word: '(c)', say: 'see' }, { word: 'a.b', say: 'ab' }]), 'ab see', 'regex characters are only characters');
});

await check('the list is kept whole entries only, each word once, up to its limit', async () => {
  assert.deepEqual(voice.cleanPronunciation([
    { word: '  שם   משפחה ', say: ' שֵׁם ' }, { word: 'שֵׁם משפחה', say: 'x' }, { word: '', say: 'y' }, { word: 'z', say: '' }, null, 'word',
    { word: 'Ori', say: 'אורי', prefixes: false },
  ]), [{ word: 'שם משפחה', say: 'שֵׁם', prefixes: true }, { word: 'Ori', say: 'אורי', prefixes: false }]);
  const many = Array.from({ length: voice.PRONUNCIATION_MAX + 5 }, (_, i) => ({ word: `w${i}`, say: `s${i}` }));
  assert.equal(voice.cleanPronunciation(many).length, voice.PRONUNCIATION_MAX);
  assert.equal(voice.cleanPronunciation([{ word: 'x'.repeat(100), say: 'y'.repeat(300) }])[0].say.length, 120);
});

await check('a call takes the list saved on the chatbot', async () => {
  assert.deepEqual(cleanSettings({}).pronunciation, []);
  assert.deepEqual(cleanSettings({}, { pronunciation: [{ id: 'a1', word: 'בסון', say: 'בָּסוֹן' }, { word: 'bad' }] }).pronunciation,
    [{ word: 'בסון', say: 'בָּסוֹן', prefixes: true }]);
  assert.deepEqual(cleanSettings({ pronunciation: 'nope' }).pronunciation, []);
});

await check('the voice reads the fixed words, and is charged for what it read', async () => {
  reset();
  let body;
  const fetchImpl = async (url, opts = {}) => {
    const c = catalogFetch(url); if (c) return c;
    body = JSON.parse(opts.body);
    return { ok: true, status: 200, headers: headers({ 'content-type': 'audio/pcm;rate=24000;channels=1' }), body: chunks([new Uint8Array([1, 2])]) };
  };
  await voice.speak({ cfg: CFG, meta: META, model: 'elevenlabs/eleven-v4-turbo', voice: 'sarah', text: 'שלום מבסון', words: WORDS, fetchImpl });
  assert.equal(body.input, 'שלום מבָּסוֹן');
  assert.equal(Math.round(usageRow(writes[0]).cost * 1e8), Math.round('שלום מבָּסוֹן'.length * 0.00004 * 1e8));
});

await check('on a call the voice says the fixed word, and what is shown and kept is the word as written', async () => {
  const events = [];
  const spoken = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = audioFetch(spoken);
  try {
    const { voiceTurn } = await import('../api/_voiceCall.js');
    await voiceTurn({
      agent: { tools: [] }, agentId: 'a1', settings: { ...cleanSettings({}, { pronunciation: WORDS }), language: 'he' }, history: [], prior: 'עם מי אני מדבר?',
      cfg: CFG, meta: META, baseUrl: 'http://x', signal: new AbortController().signal, emit: (e) => events.push(e),
      runTurn: async ({ onText }) => { onText('את מדברת עם אורי בסון מ-8Legs.'); return { text: 'את מדברת עם אורי בסון מ-8Legs.', tools: [] }; },
    });
    assert.deepEqual(spoken, ['את מדברת עם אוּרִי בָּסוֹן מאייט לגס.']);
    const done = events.find((e) => e.t === 'done');
    assert.equal(done.text, 'את מדברת עם אורי בסון מ-8Legs.');
    assert.equal(events.find((e) => e.t === 'say').text, 'את מדברת עם אורי בסון מ-8Legs.', 'the caption is as written');
  } finally { globalThis.fetch = realFetch; }
});

/* ── Cartesia (api/_cartesia.js) ── */

const cartesia = await import('../api/_cartesia.js');
const AYALA = 'ebc02c0d-61fd-48f2-a6c9-0d6683b7d466';
const NOAM = '3e32f3c5-9ac0-4192-9994-87fdb277120f';
const cvoice = (id, name, gender, language, locales, extra = {}) => ({ id, name, gender, language, tagline: `${name} style`, status: 'active', is_owner: false,
  accents: locales.map((l, i) => ({ locale: l, is_native: i === 0 })), ...extra });
/* Cartesia's /voices: Hebrew in one page, English in two, and one voice of the platform's own. */
const cartesiaFetch = (seen) => async (url, opts = {}) => {
  const u = new URL(url);
  if (u.host !== 'api.cartesia.ai') return catalogFetch(url) || { ok: false, status: 404, json: async () => ({}) };
  seen.push({ path: u.pathname, q: Object.fromEntries(u.searchParams), auth: opts.headers && opts.headers.Authorization, version: opts.headers && opts.headers['Cartesia-Version'] });
  const page = (data, more, next) => ({ ok: true, status: 200, json: async () => ({ data, has_more: more, next_page: next || null }) });
  if (u.searchParams.get('is_owner') === 'true') return page([cvoice('11111111-1111-4111-8111-111111111111', 'Ori Clone', 'masculine', 'he', ['he-IL'], { is_owner: true })], false);
  if (u.searchParams.get('language') === 'he') return page([
    cvoice('22222222-2222-4222-8222-222222222222', 'Multi', 'feminine', 'en', ['en-US', 'he-IL']),
    cvoice(AYALA, 'Ayala', 'feminine', 'he', ['he-IL']),
    cvoice(NOAM, 'Noam', 'masculine', 'he', ['he-IL']),
    cvoice('33333333-3333-4333-8333-333333333333', 'Gone', 'feminine', 'he', ['he-IL'], { status: 'archived' }),
  ], false);
  if (u.searchParams.get('language') === 'en') {
    if (!u.searchParams.get('starting_after')) return page([cvoice('44444444-4444-4444-8444-444444444444', 'Katie', 'feminine', 'en', ['en-US']), cvoice('22222222-2222-4222-8222-222222222222', 'Multi', 'feminine', 'en', ['en-US', 'he-IL'])], true, '22222222-2222-4222-8222-222222222222');
    return page([cvoice('55555555-5555-4555-8555-555555555555', 'Henry', 'masculine', 'en', ['en-GB']), cvoice('66666666-6666-4666-8666-666666666666', 'Sam', 'gender_neutral', 'en', ['en-US'])], false);
  }
  return page([], false);
};
const withCartesiaKey = async (fn) => {
  const before = process.env.CARTESIA_API_KEY;
  process.env.CARTESIA_API_KEY = 'sk_car_TEST';
  cartesia.forgetCartesiaVoices();
  try { await fn(); } finally {
    if (before === undefined) delete process.env.CARTESIA_API_KEY; else process.env.CARTESIA_API_KEY = before;
    cartesia.forgetCartesiaVoices();
  }
};

await check('without a Cartesia key no Cartesia model is offered, and none is asked about', async () => {
  delete process.env.CARTESIA_API_KEY;
  const seen = [];
  const list = await voice.speechModels({ fetchImpl: cartesiaFetch(seen) });
  assert.ok(!list.some((m) => m.id.startsWith('cartesia/')));
  assert.equal(seen.length, 0);
  await assert.rejects(() => voice.speak({ cfg: CFG, meta: META, model: 'cartesia/sonic-3.6', voice: AYALA, text: 'שלום', fetchImpl: cartesiaFetch(seen) }), (e) => e.code === 'TTS' && /no Cartesia key/.test(e.message));
});

await check('with a key, Cartesia comes first: its own voices, then native Hebrew, then the rest that speak Hebrew, then English, each named and gendered', async () => {
  await withCartesiaKey(async () => {
    const seen = [];
    const list = await voice.speechModels({ fetchImpl: cartesiaFetch(seen) });
    assert.equal(list[0].id, 'cartesia/sonic-3.6');
    assert.equal(list[0].provider, 'Cartesia');
    assert.deepEqual([...new Set(seen.map((x) => x.q.language || (x.q.is_owner && 'own')))].sort(), ['ar', 'en', 'he', 'own', 'ru'], 'the voices of the languages spoken in Israel, and the platform\'s own');
    assert.ok(list.some((m) => m.id === 'elevenlabs/eleven-v4-turbo'), 'OpenRouter\'s models are still there');
    const c = list[0];
    assert.deepEqual(c.voices.map((v) => v.name), ['Ori Clone', 'Ayala', 'Noam', 'Multi', 'Katie', 'Henry', 'Sam'], 'archived voices left out, none twice, English pages followed');
    assert.deepEqual(c.voices[1], { id: AYALA, name: 'Ayala', gender: 'female', about: 'Ayala style', langs: ['he'], own: false });
    assert.equal(c.voices[0].own, true);
    assert.deepEqual(c.voices.find((v) => v.name === 'Multi').langs, ['en', 'he']);
    assert.equal(c.voices.find((v) => v.name === 'Sam').gender, '');
    assert.equal(c.he, true);
    assert.equal(c.perChar, true);
    assert.equal(c.price.prompt, 0.00005, '$0.05 per 1,000 characters');
    assert.deepEqual(c.speed, { min: 0.6, max: 1.5 });
    assert.ok(seen.every((x) => x.auth === 'Bearer sk_car_TEST' && x.version === cartesia.CARTESIA_VERSION));
    const n = seen.length;
    await voice.speechModels({ fetchImpl: cartesiaFetch(seen) });
    assert.equal(seen.length, n, 'the voices are kept for a while');
  });
});

await check('Cartesia speech: its own request, the call\'s language, whole samples, and settled at once by the character', async () => {
  await withCartesiaKey(async () => {
    reset();
    const got = [];
    let req;
    const fetchImpl = async (url, opts = {}) => {
      if (/\/tts\/bytes$/.test(url)) {
        req = { url, headers: opts.headers, body: JSON.parse(opts.body) };
        return { ok: true, status: 200, headers: headers({ 'content-type': 'audio/pcm' }), body: chunks([new Uint8Array([1, 2, 3]), new Uint8Array([4, 5, 6, 7, 8])]) };
      }
      throw new Error(`nothing else is asked: ${url}`);
    };
    const text = 'שלום, אני כאן.';
    const out = await voice.speak({ cfg: CFG, meta: META, model: 'cartesia/sonic-3.6', voice: AYALA, text, speed: 1.8, onAudio: (b, rate) => got.push([b.length, rate]), fetchImpl });
    assert.equal(req.url, 'https://api.cartesia.ai/tts/bytes');
    assert.equal(req.headers.Authorization, 'Bearer sk_car_TEST');
    assert.equal(req.headers['Cartesia-Version'], cartesia.CARTESIA_VERSION);
    assert.deepEqual(req.body, {
      model_id: 'sonic-3.6', transcript: text, voice: { mode: 'id', id: AYALA }, language: 'he',
      output_format: { container: 'raw', encoding: 'pcm_s16le', sample_rate: 24000 },
      generation_config: { speed: 1.5 },
    });
    assert.deepEqual(got, [[2, 24000], [6, 24000]]);
    assert.equal(out.rate, 24000);
    assert.equal(writes.length, 1, 'settled at once: no OpenRouter generation to ask about');
    const row = usageRow(writes[0]);
    assert.equal(row.model, 'cartesia/sonic-3.6');
    assert.equal(Math.round(row.cost * 1e9), Math.round(text.length * 0.00005 * 1e9));
  });
});

await check('a call set up on another model\'s voice speaks with a Cartesia voice of the same gender; the text\'s letters set the language', async () => {
  assert.equal(voice.cartesiaVoiceOf('sarah'), AYALA);
  assert.equal(voice.cartesiaVoiceOf('george'), NOAM);
  assert.equal(voice.cartesiaVoiceOf(''), AYALA);
  assert.equal(voice.cartesiaVoiceOf(NOAM), NOAM);
  assert.equal(cartesia.speechLanguage('Hello there', ''), 'en');
  assert.equal(cartesia.speechLanguage('Hello there', 'he'), 'he', 'a Hebrew call reads "3" as a Hebrew number');
  assert.equal(cartesia.speechLanguage('שלום', 'en'), 'he');
  assert.equal(cartesia.speechLanguage('مرحبا', ''), 'ar');
  await withCartesiaKey(async () => {
    reset();
    let body;
    const fetchImpl = async (url, opts = {}) => { body = JSON.parse(opts.body); return { ok: true, status: 200, headers: headers({}), body: chunks([new Uint8Array([0, 0])]) }; };
    await voice.speak({ cfg: CFG, meta: META, model: 'cartesia/sonic-3.6', voice: 'george', text: 'Good morning', language: 'en', fetchImpl });
    assert.equal(body.voice.id, NOAM);
    assert.equal(body.language, 'en');
    assert.ok(!('generation_config' in body), 'the normal pace is not sent');
  });
});

await check('Cartesia refusing gives the hold back and says why', async () => {
  await withCartesiaKey(async () => {
    reset();
    const fetchImpl = async () => ({ ok: false, status: 400, headers: headers({}), body: null,
      text: async () => '{"error_code":null,"message":"Your request was invalid: invalid voice specification","title":"Invalid request"}' });
    await assert.rejects(() => voice.speak({ cfg: CFG, meta: META, model: 'cartesia/sonic-3.6', voice: AYALA, text: 'x', fetchImpl }),
      (e) => e.code === 'TTS' && e.status === 400 && /invalid voice specification/.test(e.message));
    assert.equal(writes.length, 0);
    assert.equal(releases.length, 1);
  });
});

/* Cartesia on a plan that speaks two sentences at once and answers 429 to a third, as its Free plan does. */
const busyCartesia = ({ limit = 2, ms = 60 } = {}) => {
  const state = { running: 0, refused: 0, spoken: [] };
  state.fetch = async (url, opts = {}) => {
    const u = String(url);
    if (!/api\.cartesia\.ai\/tts\/bytes$/.test(u)) return catalogFetch(u) || { ok: false, status: 404, json: async () => ({}), text: async () => '' };
    if (state.running >= limit) {
      state.refused++;
      return { ok: false, status: 429, headers: headers({}), body: null, text: async () => '{"error_code":"concurrency_limited","title":"Too many concurrent requests","message":"You have exceeded your plan\'s concurrency limit."}' };
    }
    state.running++;
    const { transcript } = JSON.parse(opts.body);
    return { ok: true, status: 200, headers: headers({}), body: (async function* audio() {
      try { yield new Uint8Array([1, 2]); await new Promise((r) => setTimeout(r, ms)); state.spoken.push(transcript); yield new Uint8Array([3, 4]); } finally { state.running--; }
    })() };
  };
  return state;
};

await check('a call whose voice is busy waits for it: every sentence of the answer is heard, in order', async () => {
  await withCartesiaKey(async () => {
    reset();
    const { voiceTurn } = await import('../api/_voiceCall.js');
    const busy = busyCartesia();
    const realFetch = globalThis.fetch;
    globalThis.fetch = busy.fetch;
    const events = [];
    /* The answer whose question was written and never heard, on a real call (2026-12-22). */
    const answer = 'אין בעיה. אני אמשיך בלי פרטי חברת הביטוח. מה השם הפרטי של הנהג בצד השני?';
    try {
      await voiceTurn({
        agent: { tools: [] }, agentId: 'a1', settings: { ...cleanSettings({ tts: 'cartesia/sonic-3.6', voice: AYALA }), language: 'he' }, history: [], prior: 'אני לא יודע.',
        cfg: CFG, meta: META, baseUrl: 'http://x', signal: new AbortController().signal, emit: (e) => events.push(e),
        runTurn: async ({ onText }) => { onText(answer); return { text: answer, tools: [] }; },
      });
    } finally { globalThis.fetch = realFetch; }
    assert.ok(busy.refused > 0, 'the third sentence was refused at first');
    assert.deepEqual(events.filter((e) => e.t === 'error'), []);
    const heard = [...new Set(events.filter((e) => e.t === 'audio').map((e) => e.seq))];
    assert.deepEqual(heard, [0, 1, 2]);
    assert.deepEqual([...busy.spoken].sort(), ['אין בעיה.', 'אני אמשיך בלי פרטי חברת הביטוח.', 'מה השם הפרטי של הנהג בצד השני?'].sort());
  });
});

await check('a busy voice is not waited for once the person cuts in, and a refusal that is not "busy" is not asked again', async () => {
  await withCartesiaKey(async () => {
    reset();
    const cut = new AbortController();
    const busy = busyCartesia({ limit: 0 });
    const said = voice.speak({ cfg: CFG, meta: META, model: 'cartesia/sonic-3.6', voice: AYALA, text: 'שלום', signal: cut.signal, fetchImpl: busy.fetch });
    setTimeout(() => cut.abort(), 30);
    await assert.rejects(() => said, (e) => e.name === 'AbortError');
    assert.equal(busy.refused, 1);
    assert.equal(releases.length, 1, 'the hold is given back');
    let asked = 0;
    const spent = async () => { asked++; return { ok: false, status: 429, headers: headers({}), body: null, text: async () => '{"error_code":"quota_exceeded","message":"Out of credits"}' }; };
    await assert.rejects(() => voice.speak({ cfg: CFG, meta: META, model: 'cartesia/sonic-3.6', voice: AYALA, text: 'שלום', fetchImpl: spent }), (e) => /Out of credits/.test(e.message));
    assert.equal(asked, 1);
  });
});

await check('a Cartesia key is checked with Cartesia before it is kept', async () => {
  const ok = await cartesia.checkCartesiaKey('sk_car_good', { fetchImpl: async (url, opts) => ({ ok: opts.headers.Authorization === 'Bearer sk_car_good', status: 200, text: async () => '' }) });
  assert.deepEqual(ok, { ok: true, why: '' });
  const bad = await cartesia.checkCartesiaKey('sk_car_bad', { fetchImpl: async () => ({ ok: false, status: 401, text: async () => '{"message":"Invalid API key"}' }) });
  assert.deepEqual(bad, { ok: false, why: 'Invalid API key' });
});

/* ── words said to a man or to a woman (api/_voice.js GENDER_WORDS, wordsFor) ── */

await check('the fixed set: each word once, a way to say it to a man and to a woman', async () => {
  assert.ok(voice.GENDER_WORDS.length >= 20);
  assert.equal(voice.cleanGenderWords(voice.GENDER_WORDS).length, voice.GENDER_WORDS.length);
  for (const w of voice.GENDER_WORDS) assert.ok(w.male && w.female && w.male !== w.female, w.word);
  for (const risky of ['הזמנת', 'השארת', 'שאלת', 'הבנת', 'את']) assert.ok(!voice.GENDER_WORDS.some((w) => w.word === risky), `${risky} means something else too`);
  assert.equal(voice.GENDER_WORDS.find((w) => w.word === 'לך').prefixes, false, '"מלך" and "הלך" are other words');
});

await check('to a man, to a woman, and as written while it is not known', async () => {
  const s = cleanSettings({}, { pronunciation: [{ word: 'שלך', say: 'OWN' }] });
  const t = 'תודה שהתקשרת. מה שלך? אשלח לך את זה, והמלך הלך.';
  assert.equal(voice.pronounce(t, voice.wordsFor(s, 'male')), 'תודה שהִתְקַשַּׁרְתָּ. מה OWN? אשלח לְךָ את זה, והמלך הלך.');
  assert.equal(voice.pronounce(t, voice.wordsFor(s, 'female')), 'תודה שהִתְקַשַּׁרְתְּ. מה OWN? אשלח לָךְ את זה, והמלך הלך.', 'the agent\'s own word wins');
  assert.equal(voice.pronounce(t, voice.wordsFor(s, '')), 'תודה שהתקשרת. מה OWN? אשלח לך את זה, והמלך הלך.');
  assert.equal(voice.pronounce(t, voice.wordsFor(s, undefined)), voice.pronounce(t, voice.wordsFor(s, '')));
});

await check('every agent has the fixed set until its tab changes it; then its own list, even empty', async () => {
  assert.deepEqual(cleanSettings({}).genderWords, voice.GENDER_WORDS);
  assert.deepEqual(cleanSettings({}, { genderWords: [{ word: 'לך', male: 'X', female: '' }, { word: 'בלי', male: '', female: '' }] }).genderWords,
    [{ word: 'לך', male: 'X', female: '', prefixes: true }]);
  assert.deepEqual(cleanSettings({}, { genderWords: [] }).genderWords, []);
  const s = cleanSettings({}, { genderWords: [{ word: 'לך', male: 'X', female: '' }] });
  assert.equal(voice.pronounce('לך', voice.wordsFor(s, 'female')), 'לך', 'no way to say it to a woman: as written');
});

await check('on a call the voice says them to the person as known this turn; the words shown stay as written', async () => {
  const run = async (caller) => {
    const events = [];
    const spoken = [];
    const realFetch = globalThis.fetch;
    globalThis.fetch = audioFetch(spoken);
    try {
      const { voiceTurn } = await import('../api/_voiceCall.js');
      await voiceTurn({
        agent: { tools: [] }, agentId: 'a1', settings: { ...cleanSettings({}), language: 'he' }, history: [], prior: 'אני רוצה לבדוק משהו', caller,
        cfg: CFG, meta: META, baseUrl: 'http://x', signal: new AbortController().signal, emit: (e) => events.push(e),
        runTurn: async ({ onText }) => { onText('תודה שהתקשרת, אשלח לך את זה.'); return { text: 'תודה שהתקשרת, אשלח לך את זה.', tools: [] }; },
      });
      return { spoken: spoken.join(' '), done: events.find((e) => e.t === 'done') };
    } finally { globalThis.fetch = realFetch; }
  };
  const woman = await run({ gender: 'female', by: 'words', turn: 1, done: true });
  assert.equal(woman.spoken, 'תודה שהִתְקַשַּׁרְתְּ, אשלח לָךְ את זה.');
  assert.equal(woman.done.text, 'תודה שהתקשרת, אשלח לך את זה.');
  const man = await run({ gender: 'male', by: 'voice', turn: 1, done: true });
  assert.equal(man.spoken, 'תודה שהִתְקַשַּׁרְתָּ, אשלח לְךָ את זה.');
  const nobody = await run(null);
  assert.equal(nobody.spoken, 'תודה שהתקשרת, אשלח לך את זה.', 'not known yet: as written');
});

/* ── one turn's audio on one tab ── */

const holdsSeen = () => (globalThis.__holds || 0);
const countHolds = (fn) => async (...a) => {
  const before = globalThis.__db;
  globalThis.__holds = 0;
  globalThis.__db = (text, params) => { if (/with want as \(/.test(text)) globalThis.__holds++; return before(text, params); };
  try { return await fn(...a); } finally { globalThis.__db = before; }
};
const settled = () => new Promise((r) => setTimeout(r, 30));

await check('a turn holds once for its transcription and all its clauses, and settles one row a model after it', countHolds(async () => {
  await settled();   // what earlier turns settle in the background lands before this one starts
  reset();
  const { says, spoken } = await turnWith({ mode: 'off' }, 5, { checkHearing: false });
  assert.equal(says.length, 2, 'two clauses were spoken');
  assert.deepEqual(spoken, says);
  await settled();
  assert.equal(holdsSeen(), 1, 'one hold for the transcription and both clauses, before anything was sent');
  const rows = writes.map(usageRow);
  assert.deepEqual(rows.map((r) => r.model).sort(), ['assemblyai/universal-3-6-pro', 'elevenlabs/eleven-v4-turbo']);
  assert.equal(rows.find((r) => r.model === 'assemblyai/universal-3-6-pro').cost, 0.0001, 'what OpenRouter said the transcription cost');
  const chars = says.join('').length;
  assert.equal(Math.round(rows.find((r) => r.model === 'elevenlabs/eleven-v4-turbo').cost * 1e8), Math.round(chars * 0.00004 * 1e8), 'the clauses, priced together');
  assert.equal(releases.length, 0, 'the hold went back with the first row');
}));

await check('a turn that says more than it held ahead holds again before it goes on; the extra goes back at the end', countHolds(async () => {
  reset();
  const { voiceTurn } = await import('../api/_voiceCall.js');
  const spoken = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = audioFetch(spoken);
  const long = 'זו תשובה ארוכה מאוד שנאמרת לאט ובפירוט רב כדי לבדוק את ההחזקה. '.repeat(20);
  try {
    await voiceTurn({
      agent: { tools: [] }, agentId: 'a1', settings: { stt: 'assemblyai/universal-3-6-pro', tts: 'elevenlabs/eleven-v4-turbo', voice: 'sarah', language: 'he', speed: 1, checkHearing: false },
      history: [], wav: wav(1), cfg: CFG, meta: META, baseUrl: 'http://x', signal: new AbortController().signal, emit: () => {},
      runTurn: async ({ onText }) => { onText(long); return { text: long, tools: [], aborted: false }; },
    });
  } finally { globalThis.fetch = realFetch; }
  await settled();
  assert.ok(spoken.join('').length > 400, 'the whole answer was spoken');
  assert.ok(holdsSeen() >= 2, 'more was held once the first hold ran out');
  assert.equal(releases.length, holdsSeen() - 1, 'every hold but the first goes back on its own');
  assert.equal(writes.filter((w) => usageRow(w).model === 'elevenlabs/eleven-v4-turbo').length, 1, 'still one row for the speech');
}));

await check('a turn whose hold is refused sends nothing and says why', async () => {
  reset();
  routeRow = { model_source: 'anthropic', platform_enabled: false, provider: 'anthropic', api_key: seal('sk-ant-x'), default_model: 'claude' };
  const sent = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, opts) => { if (!catalogFetch(String(url))) sent.push(String(url)); return catalogFetch(String(url)) || { ok: false, status: 500 }; };
  const events = [];
  try {
    const { voiceTurn } = await import('../api/_voiceCall.js');
    await voiceTurn({
      agent: { tools: [] }, agentId: 'a1', settings: { stt: 'assemblyai/universal-3-6-pro', tts: 'elevenlabs/eleven-v4-turbo', voice: 'sarah', language: 'he', checkHearing: false },
      history: [], wav: wav(1), cfg: CFG, meta: META, baseUrl: 'http://x', signal: new AbortController().signal, emit: (e) => events.push(e),
      runTurn: async () => { throw new Error('the chatbot was asked'); },
    });
  } finally {
    globalThis.fetch = realFetch;
    routeRow = { model_source: 'platform', platform_enabled: true, provider: null, api_key: null, default_model: null };
    llm.forgetOrgRoute();
  }
  await settled();
  assert.deepEqual(sent, [], 'nothing went to OpenRouter');
  assert.equal(events.find((e) => e.t === 'error').code, 'VOICE_NEEDS_TOKENS');
  assert.equal(writes.length + releases.length, 0);
});

await check('a clause that could not be spoken is not paid for, and the rest of the turn still is', countHolds(async () => {
  reset();
  const { voiceTurn } = await import('../api/_voiceCall.js');
  const realFetch = globalThis.fetch;
  let n = 0;
  globalThis.fetch = async (url, opts) => {
    if (/audio\/speech$/.test(String(url)) && n++ === 0) return { ok: false, status: 500, headers: headers({}), body: null, text: async () => '{"error":{"message":"busy"}}' };
    return audioFetch([])(url, opts);
  };
  const events = [];
  try {
    await voiceTurn({
      agent: { tools: [] }, agentId: 'a1', settings: { stt: 'assemblyai/universal-3-6-pro', tts: 'elevenlabs/eleven-v4-turbo', voice: 'sarah', language: 'he', speed: 1, checkHearing: false },
      history: [], wav: wav(1), cfg: CFG, meta: META, baseUrl: 'http://x', signal: new AbortController().signal, emit: (e) => events.push(e),
      runTurn: async ({ onText }) => { onText('ראשון. '); onText('שני.'); return { text: 'ראשון. שני.', tools: [], aborted: false }; },
    });
  } finally { globalThis.fetch = realFetch; }
  await settled();
  assert.ok(events.some((e) => e.t === 'error' && e.code === 'TTS'), 'the failed clause is reported');
  const tts = writes.map(usageRow).find((r) => r.model === 'elevenlabs/eleven-v4-turbo');
  assert.equal(Math.round(tts.cost * 1e8), Math.round('שני.'.length * 0.00004 * 1e8), 'only the clause that was spoken');
}));

console.log(`voice-probe: ${passed} passed${process.exitCode ? ', some failed' : ''}`);

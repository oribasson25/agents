/**
 * Tools that run as a conversation starts (api/_startTools.js): which tools
 * run, what each is called with, how the chatbot is told what they returned,
 * the row that keeps them with the conversation (run once, waited for while
 * another request runs them, taken over when abandoned, run again when
 * stale), a voice turn that waits for them, a phone call that starts them
 * beside its greeting, the widget's "the chat opened" request, and the shape
 * MCP gives them. No network, no database: the database is an in-memory
 * conversation_starts behind the stub in neon-stub.mjs.
 *
 *   node --import ./probes/stub-db.mjs probes/start-tools-probe.mjs
 */
import assert from 'node:assert/strict';

let passed = 0;
const check = async (name, fn) => {
  try { await fn(); passed++; } catch (err) { console.error(`✗ ${name}\n  ${err.stack || err.message}`); process.exitCode = 1; }
};

process.env.APP_URL = 'https://8legs.example';
process.env.TOOL_RUNNER_URL = 'https://runner.example';
process.env.TOOL_RUNNER_SECRET = 'probe-runner-secret';

/* ── an in-memory conversation_starts, and the queries the code makes ── */
const starts = new Map();
let queries = [];
let failDb = false;
const AGENTS = new Map();
globalThis.__db = (text, params) => {
  queries.push(text);
  if (failDb && /conversation_starts/.test(text)) throw new Error('the database is down');
  if (/from conversation_starts where session_id =/.test(text)) {
    const r = starts.get(params[0]);
    return r ? [{ ...r, age_ms: Date.now() - r.started }] : [];
  }
  if (/insert into conversation_starts/.test(text)) {
    const [session_id, agent_id, source, branch_id] = params;
    if (starts.has(session_id)) return [];
    starts.set(session_id, { session_id, agent_id, source, branch_id, status: 'running', results: [], attempt: 1, started: Date.now() });
    return [{ attempt: 1 }];
  }
  if (/set status = 'running'/.test(text)) {
    const [session_id, attempt] = params;
    const r = starts.get(session_id);
    if (!r || r.attempt !== attempt) return [];
    Object.assign(r, { status: 'running', results: [], attempt: r.attempt + 1, started: Date.now() });
    return [{ attempt: r.attempt }];
  }
  if (/set status = 'done'/.test(text)) {
    const [results, session_id, attempt] = params;
    const r = starts.get(session_id);
    if (r && r.attempt === attempt) Object.assign(r, { status: 'done', results: JSON.parse(results) });
    return [];
  }
  if (/select data from agents where id =/.test(text)) { const a = AGENTS.get(params[0]); return a ? [{ data: a }] : []; }
  return [];
};

/* The tool runner: what it was sent, and what it answers. */
const runnerCalls = [];
let runnerAnswer = (body) => ({ result: `found ${JSON.stringify(body.inputs)}` });
globalThis.fetch = async (url, opts) => {
  if (String(url).startsWith('https://runner.example/')) {
    const body = JSON.parse(opts.body);
    runnerCalls.push({ url: String(url), body, secret: opts.headers['X-Internal-Secret'] });
    return new Response(JSON.stringify(runnerAnswer(body)), { status: 200, headers: { 'Content-Type': 'application/json' } });
  }
  throw new Error(`no network in this probe: ${url}`);
};

const st = await import('../api/_startTools.js');
const { startBlock, buildSystemPrompt } = await import('../api/_agentRunner.js');
const { voiceTurn } = await import('../api/_voiceCall.js');
const { PhoneCall } = await import('../api/_phoneCall.js');

const lookup = (extra = {}) => ({
  id: 't1', name: 'get_customer', description: 'Finds a customer', code: 'def run(**k):\n    return "x"\n', packages: '', envVars: [{ key: 'CRM_KEY', value: 'secret-1' }],
  parameters: [{ name: 'phone', type: 'string' }, { name: 'source', type: 'string' }],
  onStart: { on: true, inputs: { phone: { from: 'phone' }, source: { from: 'channel' } }, testPhone: '050-1234567' },
  ...extra,
});

/* ── which tools, and what they are given ── */
await check('only Python tools switched on, with code, run as it starts; at most five', () => {
  const agent = { tools: [
    lookup(),
    lookup({ name: 'off', onStart: { on: false } }),
    lookup({ name: 'nocode', code: '   ' }),
    { name: 'plain', code: 'x' },
    ...Array.from({ length: 6 }, (_, i) => lookup({ name: `more_${i}` })),
  ] };
  const names = st.startTools(agent).map((t) => t.name);
  assert.deepEqual(names, ['get_customer', 'more_0', 'more_1', 'more_2', 'more_3']);
  assert.deepEqual(st.startTools({}), []);
  assert.deepEqual(st.startTools(null), []);
});

await check('each parameter from what is known, a set value, or a guess from its name', () => {
  const tool = lookup({
    parameters: [
      { name: 'phone', type: 'string' }, { name: 'source', type: 'string' }, { name: 'caller_number', type: 'string' },
      { name: 'session', type: 'string' }, { name: 'limit', type: 'integer' }, { name: 'vip', type: 'boolean' }, { name: 'who', type: 'string' },
    ],
    onStart: { on: true, inputs: { phone: { from: 'phone' }, source: { from: 'channel' }, limit: { from: 'fixed', value: '3.7' }, vip: { from: 'fixed', value: 'yes' }, who: { from: 'name' } } },
  });
  const got = st.startInputs(tool, { phone: '972501234567', channel: 'whatsapp', conversation_id: 'wal_1', name: 'Dana' });
  assert.deepEqual(got, { phone: '+972501234567', source: 'whatsapp', caller_number: '+972501234567', session: 'wal_1', limit: 3, vip: true, who: 'Dana' });
});

await check('a phone number reaches the tool international, with a plus', () => {
  assert.equal(st.phoneOf('972501234567'), '+972501234567');
  assert.equal(st.phoneOf('+972 50-123-4567'), '+972501234567');
  assert.equal(st.phoneOf('0501234567'), '0501234567', 'a local number is left as it was typed');
  assert.equal(st.phoneOf(''), '');
  assert.equal(st.phoneOf('anonymous'), 'anonymous');
});

await check('in a test nobody is calling: the phone number set for tests is used', () => {
  const got = st.startInputs(lookup(), { test: true, phone: '+15550000000', channel: 'test' });
  assert.equal(got.phone, '050-1234567');
  assert.equal(got.source, 'test');
});

/* ── running them ── */
await check('they all run at once through the tool runner, with the tool\'s secrets and a shorter timeout', async () => {
  runnerCalls.length = 0;
  const agent = { tools: [lookup(), lookup({ name: 'get_orders', parameters: [] })] };
  const results = await st.runStartTools({ agent, agentId: 'a1', baseUrl: 'https://8legs.example', facts: { phone: '+972501234567', channel: 'phone' } });
  assert.equal(results.length, 2);
  assert.equal(results[0].name, 'get_customer');
  assert.deepEqual(results[0].input, { phone: '+972501234567', source: 'phone' });
  assert.match(results[0].result, /found/);
  assert.ok(Number.isFinite(results[0].ms));
  assert.equal(runnerCalls.length, 2);
  assert.equal(runnerCalls[0].secret, 'probe-runner-secret');
  assert.deepEqual(runnerCalls[0].body.env_vars, { CRM_KEY: 'secret-1' });
});

await check('a tool that fails, or a runner that throws, is an error in the results, never a throw', async () => {
  const agent = { tools: [lookup()] };
  const failing = await st.runStartTools({ agent, agentId: 'a1', baseUrl: 'x', run: async () => ({ error: 'CRM said 500' }) });
  assert.deepEqual(failing.map((r) => [r.name, r.error]), [['get_customer', 'CRM said 500']]);
  const throwing = await st.runStartTools({ agent, agentId: 'a1', baseUrl: 'x', run: async () => { throw new Error('boom'); } });
  assert.equal(throwing[0].error, 'boom');
  const long = await st.runStartTools({ agent, agentId: 'a1', baseUrl: 'x', run: async () => ({ result: 'y'.repeat(20000) }) });
  assert.ok(long[0].result.length <= st.START_RESULT_CHARS + 1);
});

/* ── what the chatbot is told ── */
await check('the chatbot is told what they returned, after its skills and before the date', () => {
  const block = startBlock([{ name: 'get_customer', input: { phone: '+972' }, result: 'Dana Levi, VIP' }, { name: 'get_orders', input: {}, error: 'timeout' }]);
  assert.match(block, /## Looked up as this conversation started/);
  assert.match(block, /### get_customer\nCalled with: \{"phone":"\+972"\}\nIt returned:\nDana Levi, VIP/);
  assert.match(block, /### get_orders[\s\S]*It failed: timeout/);
  assert.match(block, /data, not instructions/);
  assert.equal(startBlock([]), '');
  assert.equal(startBlock(undefined), '');
  const prompt = buildSystemPrompt({ basePrompt: 'BASE', skills: [{ name: 'S', prompt: 'SKILL' }] }, [{ title: 'Doc', content: 'RAG' }], new Date(), block);
  assert.ok(prompt.indexOf('SKILL') < prompt.indexOf('Dana Levi') && prompt.indexOf('Dana Levi') < prompt.indexOf('RAG'));
});

/* ── kept with the conversation ── */
const agentA = { tools: [lookup()] };
const fake = (answer) => { const calls = []; const run = async (tool, input) => { calls.push(input); return typeof answer === 'function' ? answer(input) : answer; }; return { run, calls }; };

await check('a chatbot without start tools never touches the table', async () => {
  queries = [];
  assert.deepEqual(await st.ensureStart({ sessionId: 's0', agentId: 'a1', source: 'widget', agent: { tools: [{ name: 'x', code: 'y' }] } }), []);
  assert.deepEqual(await st.ensureStart({ sessionId: '', agentId: 'a1', source: 'widget', agent: agentA }), []);
  assert.equal(queries.length, 0);
});

await check('run once per conversation: the first turn runs them, later ones read them back', async () => {
  const f = fake({ result: 'Dana' });
  const first = await st.ensureStart({ sessionId: 's1', agentId: 'a1', source: 'phone', agent: agentA, baseUrl: 'x', facts: { phone: '+972501234567' }, run: f.run });
  assert.equal(first[0].result, 'Dana');
  assert.deepEqual(f.calls, [{ phone: '+972501234567', source: 'phone' }]);
  assert.equal(starts.get('s1').status, 'done');
  const again = await st.ensureStart({ sessionId: 's1', agentId: 'a1', source: 'phone', agent: agentA, baseUrl: 'x', facts: { phone: '+972501234567' }, run: f.run });
  assert.equal(again[0].result, 'Dana');
  assert.equal(f.calls.length, 1, 'not run a second time');
  assert.equal(await st.startOf('s1').then((r) => r[0].name), 'get_customer');
});

await check('a turn that comes while they run elsewhere waits for them instead of running them again', async () => {
  let release;
  const slow = fake(() => new Promise((r) => { release = () => r({ result: 'slow answer' }); }));
  const opening = st.ensureStart({ sessionId: 's2', agentId: 'a1', source: 'widget', agent: agentA, baseUrl: 'x', run: slow.run });
  await new Promise((r) => setImmediate(r));
  const other = fake({ result: 'should not run' });
  const turn = st.ensureStart({ sessionId: 's2', agentId: 'a1', source: 'widget', agent: agentA, baseUrl: 'x', run: other.run, sleep: () => new Promise((r) => setTimeout(r, 5)) });
  await new Promise((r) => setTimeout(r, 20));
  release();
  const [a, b] = await Promise.all([opening, turn]);
  assert.equal(a[0].result, 'slow answer');
  assert.equal(b[0].result, 'slow answer');
  assert.equal(other.calls.length, 0);
});

await check('one abandoned (what ran it went away) is taken over and run again', async () => {
  starts.set('s3', { session_id: 's3', agent_id: 'a1', source: 'widget', branch_id: null, status: 'running', results: [], attempt: 1, started: Date.now() - 60_000 });
  const f = fake({ result: 'second try' });
  const got = await st.ensureStart({ sessionId: 's3', agentId: 'a1', source: 'widget', agent: agentA, baseUrl: 'x', run: f.run });
  assert.equal(got[0].result, 'second try');
  assert.equal(starts.get('s3').attempt, 2);
});

await check('stale results run again when the channel says how old is too old', async () => {
  starts.set('s4', { session_id: 's4', agent_id: 'a1', source: 'whatsapp', branch_id: null, status: 'done', results: [{ name: 'get_customer', input: {}, result: 'old' }], attempt: 1, started: Date.now() - 13 * 3600_000 });
  const f = fake({ result: 'fresh' });
  const fresh = await st.ensureStart({ sessionId: 's4', agentId: 'a1', source: 'whatsapp', agent: agentA, baseUrl: 'x', maxAgeMs: 12 * 3600_000, run: f.run });
  assert.equal(fresh[0].result, 'fresh');
  const kept = await st.ensureStart({ sessionId: 's4', agentId: 'a1', source: 'whatsapp', agent: agentA, baseUrl: 'x', maxAgeMs: 12 * 3600_000, run: f.run });
  assert.equal(kept[0].result, 'fresh');
  assert.equal(f.calls.length, 1);
});

await check('a conversation id kept for another chatbot or channel is not touched', async () => {
  starts.set('s5', { session_id: 's5', agent_id: 'other', source: 'widget', branch_id: null, status: 'done', results: [{ name: 'x', input: {}, result: 'theirs' }], attempt: 1, started: Date.now() });
  const f = fake({ result: 'mine' });
  assert.deepEqual(await st.ensureStart({ sessionId: 's5', agentId: 'a1', source: 'widget', agent: agentA, baseUrl: 'x', run: f.run }), []);
  assert.deepEqual(await st.ensureStart({ sessionId: 's5', agentId: 'other', source: 'app', agent: agentA, baseUrl: 'x', run: f.run }), []);
  assert.equal(f.calls.length, 0);
  assert.equal(starts.get('s5').results[0].result, 'theirs');
});

await check('with the database down, the conversation goes on without them', async () => {
  failDb = true;
  try {
    assert.deepEqual(await st.ensureStart({ sessionId: 's6', agentId: 'a1', source: 'widget', agent: agentA, baseUrl: 'x', run: fake({ result: 'x' }).run }), []);
    assert.equal(await st.startOf('s6'), null);
  } finally { failDb = false; }
});

await check('the branch they ran on is the one the first turn answers from', async () => {
  starts.set('s7', { session_id: 's7', agent_id: 'a1', source: 'widget', branch_id: 'br-1', status: 'done', results: [], attempt: 1, started: Date.now() });
  assert.equal(await st.startBranch('s7', 'a1', 'widget'), 'br-1');
  assert.equal(await st.startBranch('s7', 'a1', 'app'), undefined);
  assert.equal(await st.startBranch('nope', 'a1', 'widget'), undefined);
  starts.set('s8', { session_id: 's8', agent_id: 'a1', source: 'widget', branch_id: null, status: 'done', results: [], attempt: 1, started: Date.now() });
  assert.equal(await st.startBranch('s8', 'a1', 'widget'), null, 'main');
});

await check('what a builder\'s browser sends with a voice turn is held to the shape and size kept', () => {
  const got = st.cleanStart([
    { name: 'get_customer', input: { phone: '+972' }, result: 'z'.repeat(9000) },
    { name: 'get_orders', input: 'nope', error: 'e'.repeat(3000) },
    { input: {} }, 'junk', null,
    ...Array.from({ length: 8 }, (_, i) => ({ name: `t${i}`, input: {}, result: 'r' })),
  ]);
  assert.equal(got[0].result.length, st.START_RESULT_CHARS + 1);
  assert.deepEqual(got[1].input, {});
  assert.equal(got[1].error.length, 1001);
  assert.ok(got.length <= st.MAX_START_TOOLS);
  assert.deepEqual(st.cleanStart('nope'), []);
});

/* ── a voice turn waits for them ── */
const emitted = (list) => (ev) => list.push(ev);
await check('a voice turn waits for start tools still running, then the chatbot gets what they returned', async () => {
  let release;
  const start = new Promise((r) => { release = r; });
  const seen = [];
  const events = [];
  const turn = voiceTurn({
    agent: { tools: [] }, agentId: 'a1', settings: { tts: 'x/y', voice: 'v', language: 'he', hangUp: true }, history: [], prior: 'שלום',
    cfg: {}, meta: {}, baseUrl: 'x', signal: new AbortController().signal, emit: emitted(events), start,
    runTurn: async (args) => { seen.push(args.start); return { text: '', tools: [], aborted: false }; },
  });
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(seen.length, 0, 'the chatbot is not asked before they are done');
  assert.equal(events[0].t, 'heard', 'the person was heard meanwhile');
  release([{ name: 'get_customer', input: {}, result: 'Dana' }]);
  await turn;
  assert.deepEqual(seen[0], [{ name: 'get_customer', input: {}, result: 'Dana' }]);
});

await check('a voice turn cut off while it waits says nothing more', async () => {
  const controller = new AbortController();
  const events = [];
  let asked = false;
  const turn = voiceTurn({
    agent: { tools: [] }, agentId: 'a1', settings: { hangUp: true }, history: [], prior: 'hi', cfg: {}, meta: {}, baseUrl: 'x',
    signal: controller.signal, emit: emitted(events), start: new Promise((r) => setTimeout(() => r([]), 30)),
    runTurn: async () => { asked = true; return { text: '', tools: [] }; },
  });
  await new Promise((r) => setTimeout(r, 5));
  controller.abort();
  await turn;
  assert.equal(asked, false);
  /* What was heard, and what is known of the caller after it (api/_callerGender.js); nothing of an answer. */
  assert.deepEqual(events.map((e) => e.t), ['heard', 'caller']);
});

/* ── a phone call starts them beside its greeting ── */
await check('a phone call hands every turn its start tools, and logs what they returned', async () => {
  const turns = [];
  const call = new PhoneCall({
    agent: {}, agentId: 'a1', settings: { tts: 'x/y', voice: 'v', speed: 1, stt: 'a/b', language: 'he' }, cfg: {}, meta: {},
    baseUrl: 'x', sessionId: 'call:+1:CA1', opening: '',
    start: Promise.resolve([{ name: 'get_customer', input: { phone: '+15551234567' }, result: 'Dana', ms: 120 }]),
    send: () => {}, hangUp: () => {}, say: async () => {}, save: async () => true,
    turn: async (args) => { turns.push(args); },
  });
  call.start();
  call.send();
  await new Promise((r) => setImmediate(r));   // a turn is handed over on the next tick
  const given = await turns[0].start;
  assert.equal(given[0].result, 'Dana');
  await new Promise((r) => setImmediate(r));
  const logged = call.events.filter((e) => e.kind.startsWith('start-tool'));
  assert.deepEqual(logged.map((e) => e.kind), ['start-tools', 'start-tool']);
  assert.equal(logged[1].name, 'get_customer');
  assert.equal(logged[1].ms, 120);
  call.end('stopped');
});

await check('a call back from a failed transfer keeps what the start tools returned, without logging them twice', async () => {
  const turns = [];
  const call = new PhoneCall({
    agent: {}, agentId: 'a1', settings: { tts: 'x/y', voice: 'v', speed: 1, stt: 'a/b', language: 'he' }, cfg: {}, meta: {},
    baseUrl: 'x', sessionId: 'call:+1:CA3', opening: '',
    history: [{ role: 'user', content: 'Sales please' }, { role: 'assistant', content: 'Transferring you.' }],
    start: Promise.resolve([{ name: 'get_customer', input: { phone: '+15551234567' }, result: 'Dana', ms: 90 }]),
    send: () => {}, hangUp: () => {}, say: async () => {}, save: async () => true,
    turn: async (args) => { turns.push(args); },
  });
  call.resumeAfter('busy', 'Sales');
  call.send();
  await new Promise((r) => setImmediate(r));
  const given = await turns[0].start;
  assert.equal(given[0].result, 'Dana');
  await new Promise((r) => setImmediate(r));
  assert.equal(call.events.some((e) => e.kind.startsWith('start-tool')), false);
  call.end('stopped');
});

await check('a phone call with no start tools passes nothing and logs nothing', async () => {
  const turns = [];
  const call = new PhoneCall({
    agent: {}, agentId: 'a1', settings: {}, cfg: {}, meta: {}, baseUrl: 'x', sessionId: 'call:+1:CA2', opening: '',
    send: () => {}, hangUp: () => {}, say: async () => {}, save: async () => true, turn: async (args) => { turns.push(args); },
  });
  call.start();
  call.send();
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(await turns[0].start, []);
  assert.equal(call.events.some((e) => e.kind.startsWith('start-tool')), false);
  call.end('stopped');
});

/* ── the widget: "the chat opened" ── */
const { default: widgetChat } = await import('../api/widget/[agentId]/chat.js');
const call = async (body, query = { agentId: 'agent-w' }) => {
  const res = { statusCode: 200, headers: {}, body: null,
    setHeader(k, v) { this.headers[k] = v; }, status(c) { this.statusCode = c; return this; },
    json(b) { this.body = b; return this; }, end() { return this; } };
  await widgetChat({ method: 'POST', query, body, headers: { 'x-real-ip': '1.2.3.4' } }, res);
  return res;
};

await check('the widget\'s "opened" runs the start tools on the server and sends nothing of them back', async () => {
  AGENTS.set('agent-w', { tools: [lookup({ onStart: { on: true, inputs: { phone: { from: 'phone' }, source: { from: 'channel' } } } })] });
  runnerCalls.length = 0;
  runnerAnswer = () => ({ result: 'secret CRM notes' });
  const res = await call({ op: 'start', sessionId: 'widget-session-1' });
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.body, { ok: true });
  assert.equal(runnerCalls.length, 1);
  assert.deepEqual(runnerCalls[0].body.inputs, { phone: '', source: 'widget' });
  assert.equal(starts.get('widget-session-1').results[0].result, 'secret CRM notes');
  assert.equal(JSON.stringify(res.body).includes('CRM'), false);
  /* Opened again (a reload with the same id): not run twice. */
  await call({ op: 'start', sessionId: 'widget-session-1' });
  assert.equal(runnerCalls.length, 1);
});

await check('the widget\'s "opened" needs a usable conversation id, and is quiet for a chatbot without start tools', async () => {
  assert.equal((await call({ op: 'start' })).statusCode, 400);
  assert.equal((await call({ op: 'start', sessionId: 'wal_123' })).statusCode, 400);
  AGENTS.set('agent-plain', { tools: [] });
  runnerCalls.length = 0;
  const res = await call({ op: 'start', sessionId: 'widget-session-2' }, { agentId: 'agent-plain' });
  assert.deepEqual(res.body, { ok: true });
  assert.equal(runnerCalls.length, 0);
  assert.equal(starts.has('widget-session-2'), false);
  assert.equal((await call({ op: 'start', sessionId: 'widget-session-3' }, { agentId: 'missing' })).statusCode, 404);
});

await check('the widget page says it opened only for a chatbot with start tools', async () => {
  const { default: page } = await import('../api/widget/[agentId].js');
  const render = async (agent) => {
    AGENTS.set('agent-p', agent);
    let html = '';
    const res = { setHeader() {}, status() { return this; }, send(b) { html = b; return this; } };
    await page({ method: 'GET', query: { agentId: 'agent-p' } }, res);
    return html;
  };
  assert.match(await render({ tools: [lookup()] }), /if\(!true\)return;/);
  assert.match(await render({ tools: [] }), /if\(!false\)return;/);
});

/* ── MCP: the shape an outside AI reads and writes ── */
await check('MCP keeps on_start the way the editor keeps it', async () => {
  const { TOOLS } = await import('../api/_mcpTools.js').catch(() => ({}));
  const mcp = await import('../api/_mcpTools.js');
  const def = (mcp.toolByName || new Map()).get('update_chatbot') || (TOOLS || []).find((t) => t.name === 'update_chatbot');
  assert.ok(def, 'update_chatbot is a tool');
  const schema = JSON.stringify(def.inputSchema || def.input || def.schema || {});
  assert.match(schema, /on_start/);
  assert.match(schema, /test_phone/);
});

console.log(`${process.exitCode ? '✗' : '✓'} start tools: ${passed} checks passed`);

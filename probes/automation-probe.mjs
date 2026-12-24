/**
 * Automations: the rules a definition must keep, how references are filled,
 * when a schedule fires, and how the engine walks a graph.
 *
 *   node probes/automation-probe.mjs
 *
 * No database and no network: the engine is handed a fake fetch and a clock.
 */
import assert from 'node:assert/strict';
import {
  checkAutomation, resolve, resolveJsonText, compare, loopBodies, ownerOf, portsOf, blankAutomation, parkedContainers,
} from '../api/_automationSpec.js';
import { advance, freshState, maskSecrets, clip } from '../api/_automationEngine.js';
import { buildRequest, fillConfig, assertPublicUrl } from '../api/_automationSteps.js';
import { nextRun, nextCron, parseCron } from '../api/_schedule.js';

let passed = 0;
const check = async (name, fn) => {
  try { await fn(); passed++; }
  catch (err) { console.error(`✗ ${name}\n  ${err.message}`); process.exitCode = 1; }
};

const step = (id, type, config = {}, more = {}) => ({ id, type, name: '', config, ...more });
const edge = (from, to, port = 'out') => ({ from, to, port });
const auto = (steps, edges, trigger = { type: 'manual', config: {} }) => ({ name: 'T', trigger, steps, edges });

/** Runs a definition to the end with a fake world; returns the result and the log. */
async function run(def, input = {}, world = {}) {
  const { automation, errors } = checkAutomation(def);
  assert.deepEqual(errors, [], `definition should be valid: ${errors.join('; ')}`);
  const log = [];
  let clock = world.start || 1_000_000;
  const state = world.state || freshState();
  const ctx = {
    secrets: world.secrets || {},
    baseUrl: 'https://platform.test',
    allowPrivate: true,
    fetch: world.fetch || (async () => { throw new Error('no network in this probe'); }),
    recordStep: async (r) => { log.push(r); },
    saveState: async () => {},
    now: () => clock,
    sleep: async (ms) => { clock += ms; },
    deadline: world.deadline,
    callAutomation: world.callAutomation,
    ...(world.ctx || {}),
  };
  const result = await advance({ definition: automation, input, state, ctx });
  return { result, log, state, tick: (ms) => { clock += ms; }, ctx, automation };
}

const jsonResponse = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

/* ─────────────────── references ─────────────────── */

await check('a lone reference keeps its type', () => {
  const scope = { trigger: { n: 5, list: [1, 2], who: { name: 'Dana' } } };
  assert.equal(resolve('{{trigger.n}}', scope), 5);
  assert.deepEqual(resolve('{{ trigger.list }}', scope), [1, 2]);
  assert.equal(resolve('Hi {{trigger.who.name}}, {{trigger.n}} new', scope), 'Hi Dana, 5 new');
  assert.equal(resolve('{{trigger.list[1]}}', scope), 2);
  assert.equal(resolve('{{trigger.missing.deep}}', scope), null);
  assert.equal(resolve('a{{trigger.missing}}b', scope), 'ab');
  assert.deepEqual(resolve({ a: ['{{trigger.n}}'] }, scope), { a: [5] });
});

await check('a JSON body survives a value with quotes in it', () => {
  const scope = { trigger: { name: 'He said "hi"', count: 3 } };
  assert.deepEqual(resolveJsonText('{"name": "{{trigger.name}}"}', scope), { name: 'He said "hi"' });
  assert.deepEqual(resolveJsonText('{"count": {{trigger.count}}, "n": {{trigger.name}}}', scope), { count: 3, n: 'He said "hi"' });
  assert.throws(() => resolveJsonText('{"a": }', scope), /not valid JSON/);
  assert.equal(resolveJsonText('  ', scope), undefined);
});

await check('comparisons treat numbers as numbers', () => {
  assert.equal(compare('10', 'gt', 9), true);
  assert.equal(compare('10', 'gt', '9'), true);
  assert.equal(compare('abc', 'contains', 'b'), true);
  assert.equal(compare(['a', 'b'], 'contains', 'b'), true);
  assert.equal(compare('', 'empty'), true);
  assert.equal(compare([], 'empty'), true);
  assert.equal(compare(0, 'empty'), false);
  assert.equal(compare('80', 'eq', 80), true);
});

/* ─────────────────── what makes a definition valid ─────────────────── */

await check('a blank automation is valid', () => {
  assert.deepEqual(checkAutomation(blankAutomation('New')).errors, []);
});

await check('bad ids, duplicate ids and unknown types are refused', () => {
  const { errors } = checkAutomation(auto([
    step('Bad-Id', 'set'), step('a', 'set'), step('a', 'set'), step('b', 'nope'), step('secrets', 'set'),
  ], []));
  assert.equal(errors.length, 4);
});

await check('a circle is refused', () => {
  const { errors } = checkAutomation(auto(
    [step('a', 'set'), step('b', 'set')],
    [edge('trigger', 'a'), edge('a', 'b'), edge('b', 'a')]));
  assert.ok(errors.some(e => e.includes('circle')));
});

await check('edges to nowhere and from ports that do not exist are dropped', () => {
  const { automation } = checkAutomation(auto(
    [step('a', 'if', { conditions: [{ left: 1, op: 'eq', right: 1 }] }), step('b', 'set')],
    [edge('trigger', 'a'), edge('a', 'b', 'out'), edge('a', 'b', 'yes'), edge('a', 'gone', 'yes'), edge('a', 'b', 'yes')]));
  assert.deepEqual(automation.edges, [edge('trigger', 'a'), edge('a', 'b', 'yes')]);
});

await check('only a loop\'s own steps may lead into its body', () => {
  const def = auto(
    [step('l', 'loop', { items: '{{trigger.items}}' }), step('in', 'set'), step('after', 'set'), step('x', 'set')],
    [edge('trigger', 'l'), edge('l', 'in', 'each'), edge('l', 'after', 'done'), edge('trigger', 'x'), edge('x', 'in')]);
  assert.ok(checkAutomation(def).errors.some(e => e.includes('inside the loop')));
  assert.deepEqual([...loopBodies(def).l], ['in']);
  assert.equal(ownerOf(def).in, 'l');
  assert.equal(ownerOf(def).after, null);
});

await check('a switch\'s ports are its cases', () => {
  assert.deepEqual(portsOf(step('s', 'switch', { cases: [{ id: 'hot' }, { id: 'cold' }] })), ['hot', 'cold', 'default']);
});

await check('warnings: a step nothing leads to, a reference to nothing', () => {
  const { warnings, errors } = checkAutomation(auto([step('a', 'set', { fields: [{ key: 'x', value: '{{ghost.y}}' }] })], []));
  assert.deepEqual(errors, []);
  assert.equal(warnings.length, 2);
});

/* ─────────────────── schedules ─────────────────── */

await check('every N counts in whole minutes', () => {
  const after = new Date('2026-11-16T10:00:30Z');
  assert.equal(nextRun({ mode: 'every', every: 15, unit: 'minutes' }, after).toISOString(), '2026-11-16T10:15:00.000Z');
  assert.equal(nextRun({ mode: 'every', every: 2, unit: 'hours' }, after).toISOString(), '2026-11-16T12:00:00.000Z');
});

await check('a daily time is in Israel time, summer and winter', () => {
  /* Winter: Israel is UTC+2, so 09:00 is 07:00Z. */
  assert.equal(nextRun({ mode: 'daily', time: '09:00', days: [0, 1, 2, 3, 4, 5, 6] }, new Date('2026-11-16T10:00:00Z')).toISOString(),
               '2026-11-17T07:00:00.000Z');
  /* Summer: UTC+3, so 09:00 is 06:00Z. */
  assert.equal(nextRun({ mode: 'daily', time: '09:00', days: [0, 1, 2, 3, 4, 5, 6] }, new Date('2026-07-01T10:00:00Z')).toISOString(),
               '2026-07-02T06:00:00.000Z');
  /* Sundays only: 16 Nov 2026 is a Monday, the next Sunday is the 22nd. */
  assert.equal(nextRun({ mode: 'daily', time: '08:30', days: [0] }, new Date('2026-11-16T10:00:00Z')).toISOString(),
               '2026-11-22T06:30:00.000Z');
});

await check('cron: steps, lists and ranges', () => {
  assert.equal(nextCron('*/5 * * * *', new Date('2026-11-16T10:02:00Z')).toISOString(), '2026-11-16T10:05:00.000Z');
  assert.equal(nextCron('0 0 1 1 *', new Date('2026-11-16T10:02:00Z')).toISOString(), '2026-12-31T22:00:00.000Z');
  assert.deepEqual([...parseCron('0 9-11,14 * * 1-5').hours], [9, 10, 11, 14]);
  assert.throws(() => parseCron('* * *'), /five parts/);
  assert.throws(() => parseCron('61 * * * *'), /not a valid/);
});

/* ─────────────────── the walk ─────────────────── */

await check('steps run in order and read each other', async () => {
  const { result, log } = await run(auto(
    [step('a', 'set', { fields: [{ key: 'n', value: '{{trigger.n}}' }, { key: 'who', value: 'Hi {{trigger.name}}' }] }),
     step('out', 'output', { fields: [{ key: 'echo', value: '{{a.n}}' }, { key: 'text', value: '{{a.who}}' }] })],
    [edge('trigger', 'a'), edge('a', 'out')]), { n: 7, name: 'Dana' });
  assert.equal(result.status, 'done');
  assert.deepEqual(result.output, { echo: 7, text: 'Hi Dana' });
  assert.deepEqual(log.map(l => l.stepId), ['a', 'out']);
});

await check('an If runs one side and skips the other all the way down', async () => {
  const def = auto(
    [step('check', 'if', { conditions: [{ left: '{{trigger.score}}', op: 'gte', right: 80 }] }),
     step('hot', 'set', { fields: [{ key: 'v', value: 'hot' }] }),
     step('cold', 'set', { fields: [{ key: 'v', value: 'cold' }] }),
     step('cold2', 'set', { fields: [{ key: 'v', value: 'cold2' }] }),
     step('join', 'set', { fields: [{ key: 'hot', value: '{{hot.v}}' }, { key: 'cold', value: '{{cold.v}}' }] })],
    [edge('trigger', 'check'), edge('check', 'hot', 'yes'), edge('check', 'cold', 'no'), edge('cold', 'cold2'),
     edge('hot', 'join'), edge('cold2', 'join')]);
  const hot = await run(def, { score: 90 });
  assert.deepEqual(hot.log.map(l => l.stepId), ['check', 'hot', 'join']);
  assert.deepEqual(hot.state.outputs.join, { hot: 'hot', cold: null });
  assert.equal(hot.state.nodes.cold2, 'dead');
  const cold = await run(def, { score: 10 });
  assert.deepEqual(cold.log.map(l => l.stepId), ['check', 'cold', 'cold2', 'join']);
});

await check('a step two branches lead into runs once, after both', async () => {
  const { log } = await run(auto(
    [step('join', 'set', { fields: [{ key: 'a', value: '{{a.v}}' }, { key: 'b', value: '{{b.v}}' }] }),
     step('a', 'set', { fields: [{ key: 'v', value: 1 }] }),
     step('b', 'set', { fields: [{ key: 'v', value: 2 }] })],
    [edge('trigger', 'a'), edge('trigger', 'b'), edge('a', 'join'), edge('b', 'join')]));
  assert.deepEqual(log.map(l => l.stepId), ['a', 'b', 'join']);
  assert.deepEqual(log[2].output, { a: 1, b: 2 });
});

await check('a switch goes the way of the matching case', async () => {
  const def = auto(
    [step('s', 'switch', { value: '{{trigger.kind}}', cases: [{ id: 'vip', value: 'vip' }, { id: 'new', value: 'new' }] }),
     step('v', 'set'), step('n', 'set'), step('d', 'set')],
    [edge('trigger', 's'), edge('s', 'v', 'vip'), edge('s', 'n', 'new'), edge('s', 'd', 'default')]);
  assert.deepEqual((await run(def, { kind: 'new' })).log.map(l => l.stepId), ['s', 'n']);
  assert.deepEqual((await run(def, { kind: 'other' })).log.map(l => l.stepId), ['s', 'd']);
});

await check('a loop runs its body per item, then goes on', async () => {
  const { result, log, state } = await run(auto(
    [step('each', 'loop', { items: '{{trigger.people}}' }),
     step('greet', 'set', { fields: [{ key: 'text', value: '{{index}}: hi {{item.name}} from {{trigger.from}}' }] }),
     step('out', 'output', { fields: [{ key: 'count', value: '{{each.count}}' }, { key: 'all', value: '{{each.results}}' }] })],
    [edge('trigger', 'each'), edge('each', 'greet', 'each'), edge('each', 'out', 'done')]),
    { from: 'Ori', people: [{ name: 'A' }, { name: 'B' }] });
  assert.equal(result.status, 'done');
  assert.deepEqual(result.output, { count: 2, all: [{ text: '0: hi A from Ori' }, { text: '1: hi B from Ori' }] });
  assert.deepEqual(log.map(l => [l.stepId, l.iteration]), [['greet', 0], ['greet', 1], ['each', null], ['out', null]]);
  assert.equal(state.outputs.greet, undefined, 'a body step\'s result does not leak out of its pass');
});

await check('a loop inside a loop', async () => {
  const { result } = await run(auto(
    [step('rows', 'loop', { items: '{{trigger.rows}}' }),
     step('cells', 'loop', { items: '{{item}}' }),
     step('cell', 'set', { fields: [{ key: 'v', value: '{{item}}' }] }),
     step('out', 'output', { fields: [{ key: 'r', value: '{{rows.results}}' }] })],
    [edge('trigger', 'rows'), edge('rows', 'cells', 'each'), edge('cells', 'cell', 'each'), edge('rows', 'out', 'done')]),
    { rows: [[1, 2], [3]] });
  assert.deepEqual(result.output.r.map(x => x.results), [[{ v: 1 }, { v: 2 }], [{ v: 3 }]]);
});

await check('a loop refuses what is not a list, and too long a list', async () => {
  const def = auto([step('l', 'loop', { items: '{{trigger.x}}' })], [edge('trigger', 'l')]);
  assert.match((await run(def, { x: 'nope' })).result.error, /not a list/);
  assert.match((await run(def, { x: Array(501).fill(1) })).result.error, /at most 500/);
  assert.equal((await run(def, { x: '[1,2]' })).result.status, 'done', 'a list written as text is still a list');
});

/* ─────────────────── failing ─────────────────── */

await check('a failed step stops the run and says which', async () => {
  const { result, log } = await run(auto(
    [step('call', 'http', { url: 'https://api.test/x' }, { name: 'Get lead' }), step('after', 'set')],
    [edge('trigger', 'call'), edge('call', 'after')]),
    {}, { fetch: async () => jsonResponse({ message: 'nope' }, 500) });
  assert.equal(result.status, 'failed');
  assert.match(result.error, /^Get lead: The server answered 500/);
  assert.equal(result.failedStep, 'call');
  assert.equal(log.length, 1);
  assert.equal(log[0].output.status, 500, 'the failed answer is kept for the log');
});

await check('"carry on after an error" hands the error to the next step', async () => {
  const { result, log } = await run(auto(
    [step('call', 'http', { url: 'https://api.test/x' }, { onError: 'continue' }),
     step('out', 'output', { fields: [{ key: 'e', value: '{{call.error}}' }, { key: 's', value: '{{call.status}}' }] })],
    [edge('trigger', 'call'), edge('call', 'out')]),
    {}, { fetch: async () => jsonResponse({}, 404) });
  assert.equal(result.status, 'done');
  assert.match(result.output.e, /answered 404/);
  assert.equal(result.output.s, 404);
  assert.equal(log[0].status, 'failed');
});

await check('retries try again before giving up', async () => {
  let calls = 0;
  const { result } = await run(auto(
    [step('call', 'http', { url: 'https://api.test/x' }, { retries: 2 })], [edge('trigger', 'call')]),
    {}, { fetch: async () => (++calls < 3 ? jsonResponse({}, 503) : jsonResponse({ ok: 1 })) });
  assert.equal(result.status, 'done');
  assert.equal(calls, 3);
});

/* ─────────────────── HTTP ─────────────────── */

await check('an HTTP step builds the request its settings describe', async () => {
  let sent;
  const { state } = await run(auto(
    [step('call', 'http', {
      method: 'post', url: 'api.test/leads/{{trigger.id}}',
      params: [{ key: 'q', value: '{{trigger.name}}' }, { key: 'off', value: '1', on: false }],
      headers: [{ key: 'X-Trace', value: 't-{{trigger.id}}' }],
      auth: { type: 'bearer', token: '{{secrets.API_KEY}}' },
      bodyType: 'json', body: '{"name": "{{trigger.name}}", "n": {{trigger.id}}}',
    })], [edge('trigger', 'call')]),
    { id: 42, name: 'Dana "D"' },
    { secrets: { API_KEY: 'sk-secret-123' }, fetch: async (url, init) => { sent = { url, ...init }; return jsonResponse({ id: 'L1' }); } });
  /* Header names arrive as the guarded fetch sends them: lower case. */
  const sentHeaders = new Headers(sent.headers);
  assert.equal(sent.url, 'https://api.test/leads/42?q=Dana+%22D%22');
  assert.equal(sent.method, 'POST');
  assert.equal(sentHeaders.get('authorization'), 'Bearer sk-secret-123');
  assert.equal(sentHeaders.get('x-trace'), 't-42');
  assert.equal(sentHeaders.get('content-type'), 'application/json');
  assert.deepEqual(JSON.parse(sent.body), { name: 'Dana "D"', n: 42 });
  assert.deepEqual(state.outputs.call.body, { id: 'L1' });
  assert.equal(state.outputs.call.status, 200);
});

await check('basic auth, api key in the query, form body', () => {
  const basic = buildRequest({ url: 'https://a.test', auth: { type: 'basic', username: 'u', password: 'p' } });
  assert.equal(basic.headers.Authorization, `Basic ${Buffer.from('u:p').toString('base64')}`);
  const key = buildRequest({ url: 'https://a.test', auth: { type: 'apikey', key: 'k', value: 'v', in: 'query' } });
  assert.equal(key.url, 'https://a.test/?k=v');
  const form = buildRequest({ method: 'POST', url: 'https://a.test', bodyType: 'form', form: [{ key: 'a', value: 'b c' }] });
  assert.equal(form.body, 'a=b+c');
  assert.equal(buildRequest({ method: 'GET', url: 'https://a.test', bodyType: 'text', body: 'x' }).body, undefined);
});

await check('addresses inside the network are refused', async () => {
  for (const url of ['http://localhost/x', 'http://127.0.0.1/', 'http://169.254.169.254/latest', 'http://10.0.0.5/',
                     'http://[::1]/', 'http://192.168.1.1/', 'ftp://example.com/', 'http://metadata.google.internal/']) {
    await assert.rejects(assertPublicUrl(url), undefined, url);
  }
});

await check('redirects are followed, and checked', async () => {
  const hops = [];
  const { state } = await run(auto([step('call', 'http', { url: 'https://a.test/1' })], [edge('trigger', 'call')]), {}, {
    fetch: async (url) => {
      hops.push(url);
      return hops.length === 1
        ? new Response(null, { status: 302, headers: { location: '/2' } })
        : jsonResponse({ done: true });
    } });
  assert.deepEqual(hops, ['https://a.test/1', 'https://a.test/2']);
  assert.deepEqual(state.outputs.call.body, { done: true });
});

/* ─────────────────── code ─────────────────── */

await check('a code step sends its inputs and secrets to the runner, and reads JSON back', async () => {
  let sent;
  const { state, log } = await run(auto(
    [step('calc', 'code', { code: 'def run(**i):\n    return {"x": f"{{literal}}"}', packages: 'requests, pandas',
                            inputs: [{ key: 'score', value: '{{trigger.score}}' }] })],
    [edge('trigger', 'calc')]), { score: 9 }, {
    secrets: { TOKEN: 'tok-12345' },
    fetch: async (url, init) => {
      sent = { url, headers: init.headers, body: JSON.parse(init.body) };
      return jsonResponse({ result: JSON.stringify({ __8legs: true, value: { double: 18 }, printed: 'hello\n' }) });
    } });
  assert.equal(sent.url, 'https://platform.test/api/run-tool');
  assert.ok(sent.headers['X-Internal-Secret']);
  assert.deepEqual(sent.body.inputs, { score: 9 });
  assert.deepEqual(sent.body.packages, ['requests', 'pandas']);
  assert.deepEqual(sent.body.env_vars, { TOKEN: 'tok-12345' });
  assert.ok(sent.body.code.includes('f"{{literal}}"'), 'the code itself is not filled in');
  assert.deepEqual(state.outputs.calc, { double: 18 });
  assert.deepEqual(log[0].output, { result: { double: 18 }, printed: 'hello\n' });
});

await check('a code error is the step\'s error', async () => {
  const { result } = await run(auto([step('c', 'code', { code: 'x' })], [edge('trigger', 'c')]), {}, {
    fetch: async () => jsonResponse({ error: 'Runtime error: boom' }) });
  assert.match(result.error, /Runtime error: boom/);
});

/* ─────────────────── secrets and size ─────────────────── */

await check('secret values never reach the log', async () => {
  const { log } = await run(auto(
    [step('call', 'http', { url: 'https://a.test', headers: [{ key: 'X-Key', value: '{{secrets.K}}' }] })],
    [edge('trigger', 'call')]), {}, {
    secrets: { K: 'super-secret-value' },
    fetch: async () => jsonResponse({ echoed: 'super-secret-value' }) });
  assert.ok(!JSON.stringify(log).includes('super-secret-value'));
  assert.equal(log[0].output.body.echoed, '••••');
  assert.deepEqual(maskSecrets({ a: 'x' }, { S: 'abc' }), { a: 'x' }, 'too short a value is not masked');
});

await check('a large result is kept as a note and its start', () => {
  const big = { text: 'x'.repeat(5000) };
  assert.equal(clip(big, 10000), big);
  const cut = clip(big, 1000);
  assert.equal(cut.__truncated, true);
  assert.equal(cut.preview.length, 2000);
});

/* ─────────────────── waiting and handing over ─────────────────── */

await check('a short wait happens in place', async () => {
  const { result, log } = await run(auto(
    [step('w', 'wait', { amount: 5, unit: 'seconds' }), step('a', 'set')], [edge('trigger', 'w'), edge('w', 'a')]));
  assert.equal(result.status, 'done');
  assert.deepEqual(log.map(l => l.stepId), ['w', 'a']);
});

await check('a long wait parks the run, and it carries on afterwards', async () => {
  const def = auto(
    [step('before', 'set', { fields: [{ key: 'v', value: 1 }] }),
     step('w', 'wait', { amount: 2, unit: 'hours' }),
     step('after', 'output', { fields: [{ key: 'v', value: '{{before.v}}' }] })],
    [edge('trigger', 'before'), edge('before', 'w'), edge('w', 'after')]);
  const first = await run(def, {}, { start: 1_000_000 });
  assert.equal(first.result.status, 'waiting');
  assert.equal(first.result.resumeAt, 1_000_000 + 2 * 3600 * 1000);
  assert.deepEqual(first.log.map(l => [l.stepId, l.status]), [['before', 'done'], ['w', 'waiting']]);

  /* The state goes through the database as JSON. */
  const stored = JSON.parse(JSON.stringify(first.state));
  const early = await run(def, {}, { state: JSON.parse(JSON.stringify(stored)), start: 1_000_000 + 60_000 });
  assert.equal(early.result.status, 'waiting', 'woken early, it goes back to waiting');
  assert.equal(early.log.length, 0);

  const later = await run(def, {}, { state: stored, start: 1_000_000 + 2 * 3600 * 1000 + 1 });
  assert.equal(later.result.status, 'done');
  assert.deepEqual(later.result.output, { v: 1 });
  assert.deepEqual(later.log.map(l => l.stepId), ['w', 'after'], 'the step before the wait is not run again');
});

await check('out of time: the run is handed over and picks up where it stopped', async () => {
  const def = auto(
    [step('a', 'set', { fields: [{ key: 'v', value: 1 }] }), step('b', 'set', { fields: [{ key: 'v', value: '{{a.v}}' }] })],
    [edge('trigger', 'a'), edge('a', 'b')]);
  let ticks = 0;
  const first = await run(def, {}, { deadline: 1_000_000, ctx: { now: () => 1_000_000 + (ticks++ > 2 ? 10 : 0) } });
  assert.equal(first.result.status, 'queued');
  assert.deepEqual(first.log.map(l => l.stepId), ['a']);
  const second = await run(def, {}, { state: JSON.parse(JSON.stringify(first.state)) });
  assert.equal(second.result.status, 'done');
  assert.deepEqual(second.log.map(l => l.stepId), ['b']);
});

await check('Run automation hands over fields and takes the answer', async () => {
  let got;
  const { state } = await run(auto(
    [step('sub', 'call', { automationId: 'other', fields: [{ key: 'n', value: '{{trigger.n}}' }] })],
    [edge('trigger', 'sub')]), { n: 3 }, {
    callAutomation: async (id, input) => { got = { id, input }; return { doubled: 6 }; } });
  assert.deepEqual(got, { id: 'other', input: { n: 3 } });
  assert.deepEqual(state.outputs.sub, { doubled: 6 });
});

await check('fillConfig leaves code alone and fills the rest', () => {
  const filled = fillConfig(step('c', 'code', { code: 'x = "{{trigger.a}}"', inputs: [{ key: 'a', value: '{{trigger.a}}' }] }), { trigger: { a: 1 } });
  assert.equal(filled.code, 'x = "{{trigger.a}}"');
  assert.deepEqual(filled.inputs, [{ key: 'a', value: 1 }]);
});

/* ─────────────────── as files ─────────────────── */

const { automationToFiles, filesToAutomation } = await import('../api/_automationFiles.js');

const everything = checkAutomation(auto([
  step('score', 'code', { code: 'def run(**i):\n    return {"s": 1}\n', packages: 'requests', inputs: [{ key: 'lead', value: '{{trigger.body}}' }] }, { name: 'Score', retries: 2 }),
  step('hot', 'if', { match: 'all', conditions: [{ left: '{{score.s}}', op: 'gte', right: 1 }] }),
  step('crm', 'http', { method: 'POST', url: 'https://api.test/leads', params: [], headers: [{ key: 'X', value: '1', on: true }], auth: { type: 'bearer', token: '{{secrets.T}}' }, bodyType: 'json', body: '{"a": 1}', form: [], timeout: 30, failOnStatus: true }, { onError: 'continue' }),
  step('kind', 'switch', { value: '{{trigger.body.kind}}', cases: [{ id: 'vip', value: 'vip' }] }),
  step('each', 'loop', { items: '{{crm.body.items}}' }),
  step('note', 'set', { fields: [{ key: 'n', value: '{{item}}' }] }),
  step('pause', 'wait', { amount: 2, unit: 'hours' }),
  step('ask', 'approval', { connection: 'Office', to: '972500000002', text: 'ok?', timeoutHours: 4 }),
  step('tell', 'whatsapp', { connection: 'Office', to: '{{trigger.from}}', text: 'hi' }),
  step('mail', 'email', { connection: 'Sales', to: 'a@b.c', cc: '', subject: 's', body: 'b' }),
  step('look', 'email_search', { connection: 'Sales', query: 'from:x', limit: 5 }),
  step('file', 'table', { table: 't1', action: 'add', q: '', limit: 20, rowId: '', fields: [{ key: 'who', value: 'x' }] }),
  step('bot', 'agent', { agentId: 'a1', message: 'hello' }),
  step('think', 'ai', { prompt: 'classify', json: true, model: '' }),
  step('sub', 'call', { automationId: 'other', fields: [] }),
  step('done', 'output', { fields: [{ key: 'ok', value: true }] }),
], [
  edge('trigger', 'score'), edge('score', 'hot'), edge('hot', 'crm', 'yes'), edge('hot', 'kind', 'no'), edge('kind', 'pause', 'vip'),
  edge('kind', 'pause', 'default'), edge('crm', 'each'), edge('each', 'note', 'each'), edge('each', 'ask', 'done'),
  edge('ask', 'tell', 'yes'), edge('ask', 'mail', 'no'), edge('ask', 'look', 'timeout'), edge('tell', 'file'), edge('file', 'bot'),
  edge('bot', 'think'), edge('think', 'sub'), edge('sub', 'done'),
], { type: 'webhook', config: { respond: 'wait', secret: 'HOOK' } }));

await check('every kind of step is a valid automation', () => {
  assert.deepEqual(everything.errors, []);
  assert.deepEqual(portsOf(everything.automation.steps.find(s => s.id === 'ask')), ['yes', 'no', 'timeout']);
});

await check('an automation survives the trip to files and back, unchanged', () => {
  const files = automationToFiles(everything.automation, 'auto-1');
  assert.deepEqual(Object.keys(files).sort(), ['.gitignore', 'AGENTS.md', 'CLAUDE.md', 'automation.json', 'layout.json', 'steps/score.py']);
  assert.equal(files['steps/score.py'], 'def run(**i):\n    return {"s": 1}\n');
  const json = JSON.parse(files['automation.json']);
  assert.equal(json.steps[0].config.code, undefined, 'the code is in its own file, not in the JSON');
  assert.deepEqual(json.edges[0], { from: 'trigger', to: 'score' }, '"out" goes unsaid');
  assert.equal(json.steps[0].position, undefined, 'where a step sits is not in the logic');
  const back = filesToAutomation(files, { id: 'auto-1' });
  assert.deepEqual(back.errors, []);
  assert.deepEqual(back.automation, everything.automation);
});

await check('a folder with no layout is placed by the platform', () => {
  const files = automationToFiles(everything.automation, 'auto-1');
  delete files['layout.json'];
  const { automation, errors } = filesToAutomation(files, { id: 'auto-1' });
  assert.deepEqual(errors, []);
  const x = (id) => automation.steps.find(s => s.id === id).position.x;
  assert.ok(x('score') > automation.trigger.position.x && x('hot') > x('score') && x('done') > x('sub'));
});

await check('what is wrong with a folder is said, and nothing comes back', () => {
  const base = automationToFiles(everything.automation, 'auto-1');
  const broken = (change) => { const f = { ...base }; change(f); return filesToAutomation(f, { id: 'auto-1' }); };
  const edit = (fn) => (f) => { const j = JSON.parse(f['automation.json']); fn(j); f['automation.json'] = JSON.stringify(j); };

  assert.match(broken(f => { f['automation.json'] = '{'; }).errors[0], /automation\.json/);
  assert.match(broken(f => { delete f['steps/score.py']; }).errors[0], /steps\/score\.py is missing/);
  assert.match(broken(f => { f['steps/ghost.py'] = 'x'; }).errors[0], /no Code step called "ghost"/);
  assert.match(broken(f => { f['notes.txt'] = 'x'; }).errors[0], /not part of an automation/);
  assert.match(broken(edit(j => { j.edges[0].to = 'scor'; })).errors[0], /leads to "scor", which is not a step/);
  assert.match(broken(edit(j => { j.edges[2].port = 'maybe'; })).errors[0], /by "maybe"; it has "yes", "no"/);
  assert.match(broken(edit(j => { j.id = 'someone-else'; })).errors[0], /must not be changed/);
  assert.match(broken(edit(j => { j.trigger.type = 'telepathy'; })).errors[0], /trigger\.type must be one of/);
  assert.match(broken(edit(j => { j.edges.push({ from: 'done', to: 'score' }); })).errors[0], /no way out/);
  assert.equal(broken(f => { f['automation.json'] = '{'; }).automation, null);
});

await check('settings not filled in do not stop a draft being pushed', () => {
  const files = automationToFiles(checkAutomation(auto([step('call', 'http', { url: '' })], [edge('trigger', 'call')])).automation, 'a');
  const { automation, errors } = filesToAutomation(files, { id: 'a' });
  assert.deepEqual(errors, []);
  assert.ok(checkAutomation(automation).errors.some(e => e.includes('needs a URL')), 'but it is still unfinished');
});

/* ─────────────────── waiting for a person ─────────────────── */

await check('an approval parks the run, and the answer decides the way out', async () => {
  const def = auto(
    [step('ask', 'approval', { connection: 'Office', to: '972500000002', text: 'Refund {{trigger.amount}}?', timeoutHours: 2 }),
     step('yes', 'set', { fields: [{ key: 'v', value: 'approved by {{ask.by}}' }] }),
     step('no', 'set', { fields: [{ key: 'v', value: 'declined' }] }),
     step('late', 'set', { fields: [{ key: 'v', value: 'nobody answered' }] })],
    [edge('trigger', 'ask'), edge('ask', 'yes', 'yes'), edge('ask', 'no', 'no'), edge('ask', 'late', 'timeout')]);
  const asked = [];
  const connected = {
    approval: async (config, ctx) => {
      const now = ctx.now();
      if (ctx.parked) {
        if (ctx.parked.answer) return { output: { answer: ctx.parked.answer.answer, by: ctx.parked.phone }, port: ctx.parked.answer.answer };
        if (now >= ctx.parked.until) return { output: { answer: 'timeout' }, port: 'timeout' };
        return { park: ctx.parked };
      }
      asked.push(config.text);
      return { park: { kind: 'approval', phone: config.to, until: now + 2 * 3600 * 1000 } };
    },
  };
  const first = await run(def, { amount: 120 }, { start: 1_000_000, ctx: { connected } });
  assert.equal(first.result.status, 'waiting');
  assert.deepEqual(asked, ['Refund 120?']);
  assert.equal(first.state.wait.phone, '972500000002');
  assert.deepEqual(first.log.map(l => [l.stepId, l.status]), [['ask', 'waiting']]);

  const parked = () => JSON.parse(JSON.stringify(first.state));
  const early = await run(def, { amount: 120 }, { state: parked(), start: 1_000_000 + 60_000, ctx: { connected } });
  assert.equal(early.result.status, 'waiting', 'woken with no answer and time left, it goes on waiting');
  assert.equal(asked.length, 1, 'and does not ask again');

  const answered = parked();
  answered.wait.answer = { answer: 'yes', text: 'כן' };
  const yes = await run(def, { amount: 120 }, { state: answered, start: 1_000_000 + 120_000, ctx: { connected } });
  assert.equal(yes.result.status, 'done');
  assert.deepEqual(yes.log.map(l => [l.stepId, l.port]), [['ask', 'yes'], ['yes', 'out']]);
  assert.deepEqual(yes.state.outputs.yes, { v: 'approved by 972500000002' });
  assert.equal(yes.state.wait, null);

  const late = await run(def, { amount: 120 }, { state: parked(), start: 1_000_000 + 3 * 3600 * 1000, ctx: { connected } });
  assert.deepEqual(late.log.map(l => l.stepId), ['ask', 'late']);
});

await check('an approval inside a loop asks for each item: the loop runs its items as passes', () => {
  const { errors, automation } = checkAutomation(auto(
    [step('l', 'loop', { items: '{{trigger.x}}' }), step('ask', 'approval', { connection: 'c', to: '1', text: 't' })],
    [edge('trigger', 'l'), edge('l', 'ask', 'each')]));
  assert.ok(!errors.some(e => e.includes('inside a loop')), errors.join('; '));
  assert.deepEqual(parkedContainers(automation), { l: true });
});

/* ─────────────────── connections, mail, WhatsApp ─────────────────── */

globalThis.__db = (text) => {
  if (/^\s*update connections/.test(text)) return [];
  throw new Error('unrouted: ' + String(text).trim().slice(0, 60));
};
const { seal, unseal, signState, readState } = await import('../api/_connections.js');
const { sendMail, searchMail, mailSince } = await import('../api/_mail.js');
const { recipientOf, jidOfRecipient } = await import('../api/_waOutbox.js');
const { readAnswer } = await import('../api/_automationConnected.js');

await check('tokens are sealed, and a sealed value that was touched is refused', () => {
  const sealed = seal({ access_token: 'ya29.secret', refresh_token: 'r' });
  assert.ok(!sealed.includes('ya29'));
  assert.deepEqual(unseal(sealed), { access_token: 'ya29.secret', refresh_token: 'r' });
  assert.notEqual(seal({ a: 1 }), seal({ a: 1 }), 'no two sealings look alike');
  assert.throws(() => unseal(sealed.slice(0, -2) + 'xx'), /cannot be read/);
  assert.throws(() => unseal('plain'), /cannot be read/);
});

await check('a sign-in\'s state is signed and short-lived', () => {
  const state = signState({ orgId: 'o1', provider: 'gmail', name: 'Sales' });
  assert.equal(readState(state).orgId, 'o1');
  assert.equal(readState(state.replace(/.$/, c => (c === 'a' ? 'b' : 'a'))), null);
  assert.equal(readState('nonsense'), null);
  assert.equal(readState(undefined), null);
});

const mailbox = (kind) => ({ id: 'c1', kind, name: 'Sales', account: 'sales@example.com',
                             data: { sealed: seal({ access_token: 'tok', refresh_token: 'ref', expires_at: Date.now() + 3600e3 }) } });

await check('Gmail: a Hebrew subject and body arrive whole', async () => {
  let sent;
  const out = await sendMail(mailbox('gmail'), { to: 'dana@example.com, noa@example.com', subject: 'אישור הזמנה', body: 'שלום דנה' },
    { fetchImpl: async (url, init) => { sent = { url, init }; return jsonResponse({ id: 'm1' }); } });
  assert.equal(out.id, 'm1');
  assert.deepEqual(out.to, ['dana@example.com', 'noa@example.com']);
  assert.equal(sent.init.headers.Authorization, 'Bearer tok');
  const raw = Buffer.from(JSON.parse(sent.init.body).raw, 'base64url').toString('utf8');
  assert.ok(raw.includes('To: dana@example.com, noa@example.com'));
  assert.ok(raw.includes(`Subject: =?UTF-8?B?${Buffer.from('אישור הזמנה').toString('base64')}?=`));
  assert.equal(Buffer.from(raw.split('\r\n\r\n')[1].replace(/\r\n/g, ''), 'base64').toString('utf8'), 'שלום דנה');
});

await check('Microsoft 365: send goes to Graph as text', async () => {
  let sent;
  await sendMail(mailbox('microsoft'), { to: 'dana@example.com', cc: 'boss@example.com', subject: 'Hi', body: 'Body' },
    { fetchImpl: async (url, init) => { sent = { url, body: JSON.parse(init.body) }; return new Response(null, { status: 202 }); } });
  assert.equal(sent.url, 'https://graph.microsoft.com/v1.0/me/sendMail');
  assert.deepEqual(sent.body.message.toRecipients, [{ emailAddress: { address: 'dana@example.com' } }]);
  assert.deepEqual(sent.body.message.ccRecipients, [{ emailAddress: { address: 'boss@example.com' } }]);
  assert.equal(sent.body.message.body.contentType, 'Text');
});

const gmailApi = (messages) => async (url) => {
  const u = new URL(url);
  if (u.pathname.endsWith('/messages')) return jsonResponse({ messages: messages.map(m => ({ id: m.id })) });
  const m = messages.find(x => u.pathname.endsWith(`/messages/${x.id}`));
  return jsonResponse({ id: m.id, internalDate: String(m.at), snippet: 'snip',
    payload: { headers: [{ name: 'From', value: m.from }, { name: 'Subject', value: m.subject }],
               parts: [{ mimeType: 'text/plain', body: { data: Buffer.from(m.text).toString('base64url') } }] } });
};

await check('mail is read into one shape, whichever mailbox', async () => {
  const found = await searchMail(mailbox('gmail'), { query: 'from:dana', limit: 5 },
    { fetchImpl: gmailApi([{ id: 'a', at: 1_800_000_000_000, from: 'Dana Levi <dana@example.com>', subject: 'Order', text: 'Where is it?' }]) });
  assert.deepEqual(found, [{ id: 'a', from: 'dana@example.com', fromName: 'Dana Levi', to: '', subject: 'Order', text: 'Where is it?', date: new Date(1_800_000_000_000).toISOString(), attachments: [] }]);
  const ms = await searchMail(mailbox('microsoft'), { query: 'order' }, { fetchImpl: async () => jsonResponse({ value: [
    { id: 'g1', subject: 'Order', from: { emailAddress: { address: 'dana@example.com', name: 'Dana' } }, toRecipients: [], receivedDateTime: '2026-11-16T10:00:00Z', body: { content: 'Where?' } }] }) });
  assert.deepEqual(ms[0], { id: 'g1', from: 'dana@example.com', fromName: 'Dana', to: '', subject: 'Order', text: 'Where?', date: '2026-11-16T10:00:00Z', attachments: [] });
});

await check('"mail since" gives only what is newer, oldest first', async () => {
  const since = new Date(1_800_000_000_000).toISOString();
  const fresh = await mailSince(mailbox('gmail'), { since, query: '' }, { fetchImpl: gmailApi([
    { id: 'new2', at: 1_800_000_120_000, from: 'b@x.co', subject: '2', text: 't' },
    { id: 'old', at: 1_800_000_000_000, from: 'a@x.co', subject: '0', text: 't' },
    { id: 'new1', at: 1_800_000_060_000, from: 'a@x.co', subject: '1', text: 't' }]) });
  assert.deepEqual(fresh.map(m => m.id), ['new1', 'new2']);
});

await check('waiting for a WhatsApp reply: two ways out, a pass for each item in a loop, and it says what it needs', () => {
  const w = step('wait', 'wa_reply', { connection: 'Office', from: '{{trigger.from}}', amount: 30, unit: 'minutes' });
  assert.deepEqual(portsOf(w), ['reply', 'timeout']);
  assert.deepEqual(checkAutomation(auto([w], [edge('trigger', 'wait')])).errors, []);
  const empty = checkAutomation(auto([step('wait', 'wa_reply', { connection: '', from: '', amount: 0, unit: 'minutes' })], [edge('trigger', 'wait')]));
  assert.equal(empty.errors.length, 3);
  assert.deepEqual(empty.structural, [], 'an unfinished one is still a draft that can be saved');
  const looped = checkAutomation(auto([step('l', 'loop', { items: '{{trigger.x}}' }), w], [edge('trigger', 'l'), edge('l', 'wait', 'each')]));
  assert.ok(!looped.errors.some(e => e.includes('inside a loop')), looped.errors.join('; '));
  assert.deepEqual(parkedContainers(looped.automation), { l: true });
});

await check('a reply wakes the wait with what was written; silence leaves by timeout', async () => {
  const { CONNECTED_RUNNERS } = await import('../api/_automationConnected.js');
  const parked = { kind: 'reply', numberId: 'n1', phone: '972500000009', until: 2_000_000 };
  const still = await CONNECTED_RUNNERS.wa_reply({}, { parked, now: () => 1_500_000 });
  assert.deepEqual(still, { park: parked }, 'woken early with nothing said, it goes on waiting');
  const said = await CONNECTED_RUNNERS.wa_reply({}, { parked: { ...parked, answer: { text: 'כן, מחר ב-10', name: 'Dana', kind: 'text', at: 'T' } }, now: () => 1_500_000 });
  assert.equal(said.port, 'reply');
  assert.deepEqual(said.output, { replied: true, text: 'כן, מחר ב-10', from: '972500000009', name: 'Dana', kind: 'text', at: 'T' });
  const silent = await CONNECTED_RUNNERS.wa_reply({}, { parked, now: () => 2_000_001 });
  assert.equal(silent.port, 'timeout');
  assert.equal(silent.output.replied, false);
  assert.equal(silent.output.text, '', 'so an If on the text reads as empty, not as an error');
});

await check('a conversation: ask, wait, look at the answer, ask again', async () => {
  const def = auto(
    [step('ask1', 'set', { fields: [{ key: 'sent', value: 'Which day?' }] }),
     step('r1', 'wa_reply', { connection: 'Office', from: '{{trigger.from}}', amount: 1, unit: 'hours' }),
     step('is_sunday', 'if', { match: 'all', conditions: [{ left: '{{r1.text}}', op: 'contains', right: 'ראשון' }] }),
     step('ask2', 'set', { fields: [{ key: 'sent', value: 'What time on Sunday?' }] }),
     step('r2', 'wa_reply', { connection: 'Office', from: '{{trigger.from}}', amount: 1, unit: 'hours' }),
     step('done', 'output', { fields: [{ key: 'day', value: '{{r1.text}}' }, { key: 'time', value: '{{r2.text}}' }] }),
     step('other', 'output', { fields: [{ key: 'day', value: '{{r1.text}}' }] }),
     step('gave_up', 'output', { fields: [{ key: 'gave_up', value: true }] })],
    [edge('trigger', 'ask1'), edge('ask1', 'r1'), edge('r1', 'is_sunday', 'reply'), edge('r1', 'gave_up', 'timeout'),
     edge('is_sunday', 'ask2', 'yes'), edge('is_sunday', 'other', 'no'), edge('ask2', 'r2'),
     edge('r2', 'done', 'reply'), edge('r2', 'gave_up', 'timeout')]);
  /* The real step, with the one thing it needs from the database stood in for. */
  const { CONNECTED_RUNNERS } = await import('../api/_automationConnected.js');
  const connected = { wa_reply: (config, ctx) => (ctx.parked
    ? CONNECTED_RUNNERS.wa_reply(config, ctx)
    : { park: { kind: 'reply', numberId: 'n1', phone: config.from, until: ctx.now() + 3600e3 } }) };
  const input = { from: '972500000009' };
  const say = (state, text) => { const s = JSON.parse(JSON.stringify(state)); s.wait.answer = { text, name: 'Dana' }; return s; };

  const a = await run(def, input, { ctx: { connected } });
  assert.equal(a.result.status, 'waiting');
  assert.equal(a.state.wait.stepId, 'r1');
  assert.equal(a.state.wait.phone, '972500000009');

  const b = await run(def, input, { state: say(a.state, 'יום ראשון'), ctx: { connected } });
  assert.equal(b.result.status, 'waiting', 'the second question waits for its own answer');
  assert.equal(b.state.wait.stepId, 'r2');
  assert.equal(b.state.wait.answer, undefined, 'the first answer is not mistaken for the second');
  assert.deepEqual(b.log.map(l => [l.stepId, l.status, l.port]), [['r1', 'done', 'reply'], ['is_sunday', 'done', 'yes'], ['ask2', 'done', 'out'], ['r2', 'waiting', null]]);

  const c = await run(def, input, { state: say(b.state, '10:00'), ctx: { connected } });
  assert.equal(c.result.status, 'done');
  assert.deepEqual(c.result.output, { day: 'יום ראשון', time: '10:00' });

  const elsewhere = await run(def, input, { state: say(a.state, 'שלישי'), ctx: { connected } });
  assert.deepEqual(elsewhere.result.output, { day: 'שלישי' });
  const silent = await run(def, input, { state: JSON.parse(JSON.stringify(a.state)), start: 1_000_000 + 2 * 3600e3, ctx: { connected } });
  assert.deepEqual(silent.result.output, { gave_up: true });
});

await check('a phone call: two ways out, a pass for each item in a loop, and it says what it needs', () => {
  const c = step('call', 'phone_call', { agentId: 'a1', to: '{{trigger.row.phone}}', variables: [{ key: 'car type', value: '{{trigger.row.car}}' }] });
  assert.deepEqual(portsOf(c), ['answered', 'no_answer']);
  assert.deepEqual(checkAutomation(auto([c], [edge('trigger', 'call')])).errors, []);
  const empty = checkAutomation(auto([step('call', 'phone_call', { agentId: '', to: '' })], [edge('trigger', 'call')]));
  assert.equal(empty.errors.length, 2, empty.errors.join('; '));
  const looped = checkAutomation(auto([step('l', 'loop', { items: '{{trigger.x}}' }), c], [edge('trigger', 'l'), edge('l', 'call', 'each')]));
  assert.ok(!looped.errors.some(e => e.includes('inside a loop')), looped.errors.join('; '));
  assert.deepEqual(parkedContainers(looped.automation), { l: true });
});

await check('a phone call parks the run, looks again by itself, and goes on with how the call went', async () => {
  const def = auto(
    [step('call', 'phone_call', { agentId: 'a1', to: '{{trigger.phone}}', variables: [{ key: 'car type', value: '{{trigger.car}}' }] }),
     step('talked', 'output', { fields: [{ key: 'outcome', value: '{{call.outcome}}' }, { key: 'car', value: '{{call.fields.car}}' }] }),
     step('missed', 'output', { fields: [{ key: 'missed', value: '{{call.status}}' }] })],
    [edge('trigger', 'call'), edge('call', 'talked', 'answered'), edge('call', 'missed', 'no_answer')]);
  const placed = [];
  let result = null;
  const connected = {
    phone_call: (config, ctx) => {
      const now = ctx.now();
      if (ctx.parked) {
        if (result) return { output: result, port: result.answered ? 'answered' : 'no_answer' };
        if (now >= ctx.parked.until) return { output: { answered: false, status: 'timeout' }, port: 'no_answer' };
        return { park: { ...ctx.parked, checkAt: Math.min(ctx.parked.until, now + 600e3) } };
      }
      placed.push({ to: config.to, variables: config.variables, stepId: ctx.stepId });
      return { park: { kind: 'call', targetId: 't1', phone: config.to, until: now + 24 * 3600e3, checkAt: now + 600e3 } };
    },
  };
  const input = { phone: '0501234567', car: 'Kia Picanto' };
  const a = await run(def, input, { start: 1_000_000, ctx: { connected } });
  assert.equal(a.result.status, 'waiting');
  assert.equal(a.result.resumeAt, 1_000_000 + 600e3, 'it wakes to look again before the day is up');
  assert.deepEqual(placed, [{ to: '0501234567', variables: [{ key: 'car type', value: 'Kia Picanto' }], stepId: 'call' }], 'the variables are filled from the run');
  const b = await run(def, input, { state: JSON.parse(JSON.stringify(a.state)), start: 1_000_000 + 600e3, ctx: { connected } });
  assert.equal(b.result.status, 'waiting', 'nothing yet: it goes on waiting');
  assert.equal(b.result.resumeAt, 1_000_000 + 1200e3);
  assert.equal(placed.length, 1, 'and does not call again');
  result = { answered: true, status: 'talked', outcome: 'מעוניין', fields: { car: 'Kia' } };
  const c = await run(def, input, { state: JSON.parse(JSON.stringify(b.state)), start: 1_000_000 + 900e3, ctx: { connected } });
  assert.equal(c.result.status, 'done');
  assert.deepEqual(c.result.output, { outcome: 'מעוניין', car: 'Kia' });
  result = null;
  const late = await run(def, input, { state: JSON.parse(JSON.stringify(a.state)), start: 1_000_000 + 25 * 3600e3, ctx: { connected } });
  assert.deepEqual(late.result.output, { missed: 'timeout' });
});

await check('the real phone call step: an example when tested alone, the call\'s own result when woken', async () => {
  const { CONNECTED_RUNNERS } = await import('../api/_automationConnected.js');
  const single = await CONNECTED_RUNNERS.phone_call({ agentId: 'a1', to: '050', fields: [{ key: 'car', value: 'which car' }] }, { single: true });
  assert.equal(single.port, 'answered');
  assert.deepEqual(single.output.fields, { car: '' }, 'later steps can be wired to the fields it notes');
  const prev = globalThis.__db;
  const target = { id: 't1', status: 'pending', phone: '+972501234567' };
  const dropped = [];
  globalThis.__db = (text, p) => {
    const t = String(text).replace(/\s+/g, ' ').trim();
    if (t.startsWith('select * from call_campaign_targets where id')) return [target];
    if (t.startsWith('select messages from chat_sessions')) return [{ messages: [{ role: 'assistant', content: 'שלום דנה' }, { role: 'user', content: 'כן' }] }];
    if (t.startsWith('update call_campaign_targets set status = \'skipped\'')) { dropped.push(p[0]); return []; }
    throw new Error('unrouted: ' + t.slice(0, 80));
  };
  try {
    const parked = { kind: 'call', targetId: 't1', phone: '+972501234567', until: 2_000_000 };
    const still = await CONNECTED_RUNNERS.phone_call({}, { parked, now: () => 1_500_000 });
    assert.deepEqual(still, { park: { ...parked, checkAt: 2_000_000 } }, 'still to be called: it waits, and looks again no later than its end');
    Object.assign(target, { status: 'done', outcome: 'מעוניין', summary: 'Wants a test drive', details: { car: 'Kia' }, attempts: 1, duration: 64, session_id: 's1' });
    const done = await CONNECTED_RUNNERS.phone_call({}, { parked, now: () => 1_500_000 });
    assert.equal(done.port, 'answered');
    assert.equal(done.output.status, 'talked');
    assert.equal(done.output.transcript, 'Agent: שלום דנה\nPerson: כן');
    assert.deepEqual(done.output.fields, { car: 'Kia' });
    Object.assign(target, { status: 'failed', outcome: '', session_id: null });
    const failed = await CONNECTED_RUNNERS.phone_call({}, { parked, now: () => 1_500_000 });
    assert.deepEqual([failed.port, failed.output.status], ['no_answer', 'not_reached']);
    Object.assign(target, { status: 'pending' });
    const timeout = await CONNECTED_RUNNERS.phone_call({}, { parked, now: () => 2_000_001 });
    assert.deepEqual([timeout.port, timeout.output.status, dropped], ['no_answer', 'timeout', ['t1']], 'given up on, the call is not placed any more');
  } finally { globalThis.__db = prev; }
});

await check('a call campaign: one way out, a pass for each item in a loop, and it says what it needs', () => {
  const c = step('camp', 'campaign', { agentId: 'a1', people: '{{trigger.attachments}}' });
  assert.deepEqual(portsOf(c), ['out']);
  assert.deepEqual(checkAutomation(auto([c], [edge('trigger', 'camp')])).errors, []);
  const empty = checkAutomation(auto([step('camp', 'campaign', { agentId: '', people: '' })], [edge('trigger', 'camp')]));
  assert.equal(empty.errors.length, 2, empty.errors.join('; '));
  const marketing = checkAutomation(auto([step('camp', 'campaign', { agentId: 'a1', people: '{{x}}', kind: 'marketing' })], [edge('trigger', 'camp')]));
  assert.ok(marketing.errors.some(e => e.includes('agreed in writing')), marketing.errors.join('; '));
  const long = checkAutomation(auto([step('camp', 'campaign', { agentId: 'a1', people: '{{x}}', waitDays: 45 })], [edge('trigger', 'camp')]));
  assert.ok(long.errors.some(e => e.includes('30 days')), long.errors.join('; '));
  const looped = checkAutomation(auto([step('l', 'loop', { items: '{{trigger.x}}' }), c], [edge('trigger', 'l'), edge('l', 'camp', 'each')]));
  assert.ok(!looped.errors.some(e => e.includes('inside a loop')), looped.errors.join('; '));
  assert.deepEqual(parkedContainers(looped.automation), { l: true });
});

await check('a call campaign\'s people: the phone and name columns found by themselves, the row kept whole', async () => {
  const { contactsFromRows, cleanContacts } = await import('../api/_campaigns.js');
  const rows = [
    { 'שם': 'דנה לוי', 'טלפון': '050-1234567', 'רכב מבוקש': 'קיה נירו', 'תקציב': 160000 },
    { 'שם': 'רון', 'טלפון': 541112222, 'רכב מבוקש': 'MG ZS EV' },
    { 'שם': 'כפול', 'טלפון': '+972501234567' },
    { 'שם': 'בלי טלפון', 'טלפון': 'אין' },
  ];
  const got = contactsFromRows(rows);
  assert.deepEqual([got.phoneColumn, got.nameColumn], ['טלפון', 'שם']);
  assert.deepEqual(got.contacts[0], { ...rows[0], phone: '050-1234567', name: 'דנה לוי' });
  const { people, bad } = cleanContacts(got.contacts);
  assert.deepEqual(people.map(p => [p.phone, p.name]), [['+972501234567', 'דנה לוי'], ['+972541112222', 'רון']], 'each number once; a number cell lost its leading zero');
  assert.equal(bad, 1);
  assert.deepEqual(people[0].context, { 'שם': 'דנה לוי', 'טלפון': '050-1234567', 'רכב מבוקש': 'קיה נירו', 'תקציב': '160000' },
    'the whole row goes to the agent: {{טלפון}} keeps the number as the file wrote it');

  const byValues = contactsFromRows([{ 'לקוח': 'א', 'מס': '0521112222' }, { 'לקוח': 'ב', 'מס': '0533334444' }]);
  assert.deepEqual([byValues.phoneColumn, byValues.nameColumn], ['מס', 'לקוח'], 'no column says phone: the one whose values are numbers');
  const split = contactsFromRows([{ 'שם פרטי': 'דנה', 'שם משפחה': 'לוי', 'נייד': '0501112222' }]);
  assert.equal(split.contacts[0].name, 'דנה לוי', 'a first and a last name put together');
  const named = contactsFromRows([{ 'Mobile ': '0501112222', 'Office': '039999999' }], { phoneColumn: 'office' });
  assert.equal(named.phoneColumn, 'Office', 'the column asked for, by a looser match');
  assert.throws(() => contactsFromRows(rows, { phoneColumn: 'פקס' }), /no column "פקס"/);
  assert.throws(() => contactsFromRows([{ 'שם': 'א', 'עיר': 'חיפה' }]), /found no phone number column \(its columns: שם, עיר\)/);
  assert.deepEqual(contactsFromRows(['0501112222', '0502223333']).contacts, [{ phone: '0501112222' }, { phone: '0502223333' }], 'a list of numbers');
});

await check('the real Call campaign step tested alone: reads the Excel file and shows whom it would call, calling nobody', async () => {
  const { CONNECTED_RUNNERS } = await import('../api/_automationConnected.js');
  const { writeXlsx } = await import('../api/_sheets.js');
  const book = writeXlsx({ columns: ['שם', 'טלפון', 'רכב מבוקש'], rows: [{ 'שם': 'דנה', 'טלפון': '050-1234567', 'רכב מבוקש': 'קיה נירו' }, { 'שם': 'רון', 'טלפון': '052-7654321' }] });
  const prev = globalThis.__db;
  globalThis.__db = (text) => { throw new Error('the database is not touched: ' + String(text).slice(0, 60)); };
  try {
    const out = await CONNECTED_RUNNERS.campaign({ agentId: 'a1', people: { data: book.toString('base64'), name: 'leads.xlsx' } }, { single: true, orgId: 'o1' });
    assert.equal(out.port, 'out');
    assert.equal(out.output.wouldCall, 2);
    assert.deepEqual([out.output.phoneColumn, out.output.nameColumn], ['טלפון', 'שם']);
    assert.deepEqual(out.output.columns, ['שם', 'טלפון', 'רכב מבוקש']);
    assert.deepEqual(out.output.firstPeople[0], { name: 'דנה', phone: '+972501234567', 'שם': 'דנה', 'טלפון': '050-1234567', 'רכב מבוקש': 'קיה נירו' });
    const rows = await CONNECTED_RUNNERS.campaign({ agentId: 'a1', people: { rows: [{ phone: '0501112222' }], text: '' } }, { single: true });
    assert.equal(rows.output.wouldCall, 1, 'a Read document step\'s whole output: its rows');
    await assert.rejects(CONNECTED_RUNNERS.campaign({ agentId: 'a1', people: '' }, { single: true }), /has nobody to call/);
    await assert.rejects(CONNECTED_RUNNERS.campaign({ agentId: 'a1', people: { data: Buffer.from('%PDF-1.7\nx').toString('base64'), name: 'a.pdf' } }, { single: true, baseUrl: '' }),
      /could not read the list of people|found no spreadsheet/);
  } finally { globalThis.__db = prev; }
});

await check('the real Call campaign step woken: waits while it runs, then hands on the report (text, HTML, Excel)', async () => {
  const { CONNECTED_RUNNERS } = await import('../api/_automationConnected.js');
  const { readSheet } = await import('../api/_sheets.js');
  const prev = globalThis.__db;
  const campaign = { id: 'c1', org_id: 'o1', name: 'לידים <מייל>', status: 'running', kind: 'service', note: '', started_at: '2026-12-22T08:00:00Z', finished_at: null,
                     settings: { source: 'list', language: 'he', fields: [{ name: 'שלב הבא', description: '' }], run: { runId: 'r1' } } };
  const targets = [
    { status: 'done', name: 'דנה', phone: '+972501234567', outcome: 'מעוניין', summary: 'רוצה <b>נסיעת מבחן</b>', details: { 'שלב הבא': 'נסיעת מבחן' }, attempts: 1, duration: 95, ref: 'abc23', context: { 'רכב מבוקש': 'קיה נירו', 'טלפון': '050-1234567' } },
    { status: 'failed', name: 'רון', phone: '+972527654321', outcome: '', summary: '', details: {}, attempts: 3, duration: null, ref: null, context: {} },
    { status: 'skipped', name: '', phone: '+972531112222', outcome: 'opted_out', summary: '', details: {}, attempts: 0, duration: null, ref: null, context: {} },
  ];
  const detached = [];
  globalThis.__db = (text, p) => {
    const t = String(text).replace(/\s+/g, ' ').trim();
    if (t.startsWith('select * from call_campaigns where id')) return p[0] === 'c1' ? [campaign] : [];
    if (t.startsWith('select t.*, cs.ref from call_campaign_targets t')) return targets;
    if (t.startsWith('update call_campaigns set settings = settings - \'run\'')) { detached.push(p[0]); return []; }
    throw new Error('unrouted: ' + t.slice(0, 80));
  };
  try {
    const parked = { kind: 'campaign', campaignId: 'c1', until: 2_000_000_000 };
    const still = await CONNECTED_RUNNERS.campaign({}, { parked, orgId: 'o1', now: () => 1_000_000_000 });
    assert.deepEqual(still, { park: { ...parked, checkAt: 1_000_000_000 + 15 * 60e3 } }, 'still calling: it waits, and looks again within the quarter hour');

    Object.assign(campaign, { status: 'done', finished_at: '2026-12-22T12:00:00Z' });
    const done = await CONNECTED_RUNNERS.campaign({}, { parked, orgId: 'o1', baseUrl: 'https://www.8legs.world', now: () => 1_000_000_000 });
    const r = done.output;
    assert.equal(done.port, 'out');
    assert.deepEqual([r.finished, r.total, r.talked, r.notReached, r.optedOut, r.reachRate, r.minutes], [true, 3, 1, 1, 1, 33, 2]);
    assert.deepEqual(r.outcomes, { 'מעוניין': 1 });
    assert.deepEqual(r.people[0], { name: 'דנה', phone: '050-1234567', status: 'talked', statusText: 'דיבר', outcome: 'מעוניין', summary: 'רוצה <b>נסיעת מבחן</b>',
                                    fields: { 'שלב הבא': 'נסיעת מבחן' }, attempts: 1, duration: 95, link: 'https://www.8legs.world/app#conversation/abc23' });
    assert.equal(r.people[2].statusText, 'ביקש לא להתקשר');
    assert.equal(r.people[2].outcome, '', 'an internal word is not an outcome');
    assert.match(r.text, /^דוח קמפיין: לידים <מייל>\nמצב: הסתיים/);
    assert.match(r.text, /1\. דנה \(050-1234567\): דיבר · מעוניין\n {3}רוצה <b>נסיעת מבחן<\/b>\n {3}שלב הבא: נסיעת מבחן\n {3}https:\/\/www\.8legs\.world\/app#conversation\/abc23/);
    assert.ok(r.html.startsWith('<div dir="rtl"'), 'a Hebrew report reads right to left');
    assert.ok(r.html.includes('לידים &lt;מייל&gt;') && r.html.includes('רוצה &lt;b&gt;נסיעת מבחן&lt;/b&gt;'), 'what people said is escaped');
    assert.ok(!r.html.includes('<b>נסיעת'), 'nothing a caller said becomes HTML');
    assert.equal(r.file.mime, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    assert.equal(r.file.name, 'דוח קמפיין - לידים מייל.xlsx');
    const sheet = readSheet(Buffer.from(r.file.data, 'base64'), { name: r.file.name });
    assert.deepEqual(sheet.columns, ['שם', 'טלפון', 'סטטוס', 'תוצאה', 'סיכום', 'שלב הבא', 'ניסיונות', 'משך (שניות)', 'קישור לשיחה', 'רכב מבוקש']);
    assert.deepEqual(sheet.rows[0]['רכב מבוקש'], 'קיה נירו', 'what the list said of them comes after the results');
    assert.equal(sheet.rows.length, 3);

    Object.assign(campaign, { status: 'running', finished_at: null });
    const late = await CONNECTED_RUNNERS.campaign({}, { parked, orgId: 'o1', now: () => 2_000_000_001 });
    assert.deepEqual([late.port, late.output.finished, late.output.timedOut, detached], ['out', false, true, ['c1']], 'given up on: the report so far, and the campaign goes on by itself');
    await assert.rejects(CONNECTED_RUNNERS.campaign({}, { parked: { ...parked, campaignId: 'gone' }, orgId: 'o1', now: () => 1 }), /deleted before it finished/);
  } finally { globalThis.__db = prev; }
});

await check('the dialler wakes the run when its campaign is done, and pauses a campaign whose run was stopped', async () => {
  const calls = await import('../api/_campaigns.js');
  const prev = globalThis.__db;
  const env = { sid: process.env.TWILIO_ACCOUNT_SID, token: process.env.TWILIO_AUTH_TOKEN };
  process.env.TWILIO_ACCOUNT_SID = `AC${'0'.repeat(32)}`;
  process.env.TWILIO_AUTH_TOKEN = 'x';
  const finished = { id: 'c-done', org_id: 'o1', status: 'running', settings: { source: 'list', run: { runId: 'r1' } } };
  const orphan = { id: 'c-orphan', org_id: 'o1', status: 'running', settings: { source: 'list', run: { runId: 'r2' } } };
  const writes = [];
  globalThis.__db = (text, p) => {
    const t = String(text).replace(/\s+/g, ' ').trim();
    if (t.startsWith('select t.*, c.settings, c.org_id')) return [];
    if (t.startsWith('select * from call_campaigns where status = \'running\'')) return [finished, orphan];
    if (t.startsWith('select count(*) filter')) return p[0] === 'c-done' ? [{ pending: 0, calling: 0 }] : [{ pending: 4, calling: 0 }];
    if (t.startsWith('select status, state->\'wait\'->>\'campaignId\'')) return p[0] === 'r2' ? [{ status: 'stopped', campaign: 'c-orphan' }] : [];
    if (t.startsWith('update')) { writes.push([t, p]); return []; }
    throw new Error('unrouted: ' + t.slice(0, 80));
  };
  try {
    const report = await calls.tick({ baseUrl: 'https://x' });
    assert.equal(report.done, 1);
    assert.ok(writes.some(([t, p]) => t.startsWith('update call_campaigns set status = \'done\'') && p[0] === 'c-done'));
    assert.ok(writes.some(([t, p]) => t.startsWith('update automation_runs set resume_at = now()') && p.includes('r1') && p.includes('c-done')), 'the run waiting for it is woken');
    const paused = writes.find(([t]) => t.startsWith('update call_campaigns set status = \'paused\', settings = settings - \'run\''));
    assert.ok(paused && paused[1].includes('c-orphan'), 'its run was stopped: it is paused, and is its own from now on');
    assert.equal(report.placed, 0, 'and calls nobody');
  } finally {
    globalThis.__db = prev;
    if (env.sid === undefined) delete process.env.TWILIO_ACCOUNT_SID; else process.env.TWILIO_ACCOUNT_SID = env.sid;
    if (env.token === undefined) delete process.env.TWILIO_AUTH_TOKEN; else process.env.TWILIO_AUTH_TOKEN = env.token;
  }
});

await check('Send email: HTML, and the report attached as Excel', async () => {
  const { mailFiles } = await import('../api/_mail.js');
  const data = Buffer.from('PK\x03\x04 a workbook').toString('base64');
  assert.deepEqual(mailFiles(''), []);
  const [one] = mailFiles({ name: 'דוח קמפיין.xlsx', mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', data });
  assert.equal(one.name, 'דוח קמפיין.xlsx');
  assert.equal(one.bytes.toString(), 'PK\x03\x04 a workbook');
  assert.equal(mailFiles(`data:text/csv;base64,${Buffer.from('a,b').toString('base64')}`)[0].mime, 'text/csv');
  assert.equal(mailFiles(JSON.stringify([{ name: 'a.txt', data }, { name: 'b\r\nBcc: x@y.z', data }]))[1].name, 'b Bcc: x@y.z', 'a name cannot start a header');
  assert.throws(() => mailFiles('just words'), /can attach a file/);
  assert.throws(() => mailFiles({ name: 'big', data: Buffer.alloc(3.5 * 1048576).toString('base64') }), /more than 3 MB/);
  const sent = [];
  const fetchImpl = async (url, init) => { sent.push({ url, body: JSON.parse(init.body) }); return new Response(JSON.stringify({ id: 'm1' }), { status: 200, headers: { 'content-type': 'application/json' } }); };
  const { sendMail } = await import('../api/_mail.js');
  const { seal } = await import('../api/_connections.js');
  const conn = { kind: 'gmail', account: 'me@example.com', data: { sealed: seal({ access_token: 't', expires_at: Date.now() + 3600e3 }) } };
  const out = await sendMail(conn, { to: 'boss@example.com', subject: 'דוח', body: '<div dir="rtl">שלום</div>', html: true, attachments: { name: 'דוח.xlsx', mime: 'application/vnd.ms-excel', data } }, { fetchImpl });
  const raw = Buffer.from(sent[0].body.raw, 'base64url').toString('utf8');
  assert.match(raw, /Content-Type: multipart\/mixed; boundary="8legs-/);
  assert.match(raw, /Content-Type: text\/html; charset=utf-8/);
  assert.match(raw, /Content-Disposition: attachment; filename\*=UTF-8''%D7%93%D7%95%D7%97\.xlsx/);
  assert.deepEqual(out.attached, ['דוח.xlsx']);
});

await check('one call asked for directly (an app\'s button, place_call): only what a call may be given, and refused plainly', async () => {
  const calls = await import('../api/_campaigns.js');
  const given = calls.callInput({ agentId: 'a1', to: '050-1234567', runId: 'r1', automationId: 'x', stepId: 's', orgId: 'o2', attempts: 9, retryMinutes: 5,
    variables: [{ key: 'car type', value: 'Mazda 3' }], fields: ['day', 7], outcomes: ['Booked', { no: 1 }], language: 'fr', onlyInHours: 'yes' });
  assert.equal(given.runId, undefined, 'never which run waits for it');
  assert.equal(given.orgId, undefined);
  assert.deepEqual([given.attempts, given.retryMinutes, given.language, given.onlyInHours], [5, 30, 'he', false]);
  assert.deepEqual(given.variables, { 'car type': 'Mazda 3' });
  assert.deepEqual(given.fields, ['day']);
  assert.deepEqual(given.outcomes, ['Booked']);
  assert.deepEqual(calls.callInput({ variables: { car_type: 'Kia' } }).variables, { car_type: 'Kia' }, 'variables as { name: value } too');
  assert.deepEqual(['+972501234567', '+12025550123', '+447700900123', '+35312345678', '+79161234567'].map(calls.countryCode), ['972', '1', '44', '353', '7']);
  const prev = globalThis.__db;
  let busy = [];
  globalThis.__db = (text) => {
    const t = String(text).replace(/\s+/g, ' ').trim();
    if (t.startsWith('select t.id from call_campaign_targets t join call_campaigns c')) return busy;
    if (t.startsWith('select number from phone_numbers where org_id')) return [{ number: '+972521111111' }];
    /* The organization's number, in the platform's Twilio account, which this probe has not set up. */
    if (t.startsWith('select * from phone_numbers where org_id')) return [{ id: 'num-1', org_id: 'o1', number: '+972521111111', twilio_account_id: null }];
    throw new Error('unrouted: ' + t.slice(0, 80));
  };
  try {
    const place = (call, more = {}) => calls.placeDirectCall({ orgId: 'o1', via: { by: 'api', userId: 'u1' }, baseUrl: 'https://x', call, ...more });
    await assert.rejects(place({ agentId: 'a1', to: 'tomorrow' }), (e) => e.status === 400 && /not a phone number/.test(e.message));
    await assert.rejects(place({ agentId: 'a1', to: '' }), (e) => e.status === 400 && /which number/.test(e.message));
    await assert.rejects(place({ agentId: 'a1', to: '+12025550123' }, { sameCountryOnly: true }), (e) => e.status === 403 && /same country/.test(e.message), 'an app open to anyone: the calling number\'s country only');
    busy = [{ id: 't9' }];
    await assert.rejects(place({ agentId: 'a1', to: '0501234567' }), (e) => e.status === 409 && /t9/.test(e.message), 'a number being called is not called twice at once');
    busy = [];
    await assert.rejects(place({ agentId: 'a1', to: '0501234567' }), (e) => e.status === 503, 'calls not set up: said so, nothing kept');
  } finally { globalThis.__db = prev; }
});

await check('who a WhatsApp message goes to', () => {
  assert.equal(recipientOf('+972 54-555 0118'), '972545550118');
  assert.equal(recipientOf('054-555-0118'), '972545550118', 'a leading 0 is an Israeli number');
  assert.equal(recipientOf('120363041234567890@g.us'), '120363041234567890@g.us');
  assert.equal(recipientOf('972545550118@s.whatsapp.net'), '972545550118');
  assert.equal(recipientOf('dana'), null);
  assert.equal(recipientOf('123'), null);
  assert.equal(jidOfRecipient('972545550118'), '972545550118@s.whatsapp.net');
  assert.equal(jidOfRecipient('1203@g.us'), '1203@g.us');
});

await check('what counts as yes and as no', () => {
  for (const t of ['yes', 'Yes!', 'כן', ' מאשר ', 'ok', '👍', 'אישור']) assert.equal(readAnswer(t), 'yes', t);
  for (const t of ['no', 'לא', 'No.', 'דחה', '👎']) assert.equal(readAnswer(t), 'no', t);
  for (const t of ['yes but later', 'who is this?', '', 'כן, אבל', 'nope maybe']) assert.equal(readAnswer(t), null, t);
});

console.log(`automation-probe: ${passed} checks passed${process.exitCode ? ' — with failures above' : ''}`);

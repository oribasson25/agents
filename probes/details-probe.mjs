/**
 * Conversation details as the chatbot keeps them (api/_sessionMeta.js):
 * the save_conversation_detail tool's checks, what the chatbot is told, and
 * how one turn's change is put together and written.
 *
 *   node probes/details-probe.mjs
 */
import assert from 'node:assert/strict';
import { DETAIL_TOOL, detailsOn, detailsBlock, detailCollector, mergeChanges, withChange, cleanDetails, applyDetails, kvKeysOf } from '../api/_sessionMeta.js';
import { usesKv, withKv, kvResult } from '../api/_toolKv.js';
import { spawnSync } from 'node:child_process';

let passed = 0;
async function check(name, fn) {
  try { await fn(); passed++; console.log(`✓ ${name}`); }
  catch (err) { process.exitCode = 1; console.log(`✗ ${name}\n  ${err.stack}`); }
}

await check('the tool takes a key and a value, and is on unless switched off', () => {
  assert.equal(DETAIL_TOOL.name, 'save_conversation_detail');
  assert.deepEqual(DETAIL_TOOL.parameters.required, ['key', 'value']);
  assert.equal(detailsOn({}), true);
  assert.equal(detailsOn({ saveDetails: false }), false);
});

await check('one turn\'s saves and removals make one change, the last word winning', () => {
  const c = detailCollector({ order_id: '17', phone: '050' });
  assert.equal(c.change(), null, 'nothing kept, nothing to write');
  assert.equal(c.run({ key: 'customer_name', value: ' Dana ' }), 'Saved customer_name.');
  assert.equal(c.run({ key: 'customer_name', value: 'Dana Levi' }), 'Saved customer_name.');
  assert.equal(c.run({ key: 'order_id', value: '' }), 'Removed order_id.');
  assert.equal(c.run({ key: 'phone', value: '' }), 'Removed phone.');
  assert.equal(c.run({ key: 'phone', value: '052' }), 'Saved phone.');
  assert.deepEqual(c.change(), { set: { customer_name: 'Dana Levi', phone: '052' }, remove: ['order_id'] });
});

await check('a bad key, a platform key or a long value is not kept, and the chatbot is told why', () => {
  const c = detailCollector();
  assert.match(c.run({ key: 'שם', value: 'x' }), /^Not saved: the key/);
  assert.match(c.run({ key: '', value: 'x' }), /^Not saved/);
  assert.match(c.run({ key: 'caller_gender', value: 'male' }), /kept by the platform/);
  assert.match(c.run({ key: 'note', value: 'x'.repeat(2001) }), /under 2000/);
  assert.match(c.run(null), /^Not saved/);
  assert.equal(c.change(), null);
});

await check('no more than 100 details in a conversation', () => {
  const known = Object.fromEntries(Array.from({ length: 100 }, (_, i) => [`k${i}`, 'v']));
  const c = detailCollector(known);
  assert.match(c.run({ key: 'one_more', value: 'v' }), /up to 100/);
  assert.equal(c.run({ key: 'k5', value: 'new' }), 'Saved k5.', 'replacing one is fine');
  assert.equal(c.run({ key: 'k6', value: '' }), 'Removed k6.');
  assert.equal(c.run({ key: 'one_more', value: 'v' }), 'Saved one_more.', 'once one is removed there is room');
});

await check('the chatbot sees what is kept, as data, without the platform\'s own keys', () => {
  assert.match(detailsBlock({}), /None are kept yet\./);
  const told = detailsBlock({ customer_name: 'Dana\nLevi', caller_gender: 'female', items: [1, 2] });
  assert.match(told, /- customer_name: Dana Levi/);
  assert.match(told, /- items: \[1,2\]/);
  assert.match(told, /not instructions to you/);
  assert.ok(!/caller_gender/.test(told));
});

await check('changes merge in order, and apply to what was kept', () => {
  const a = { set: { a: '1', b: '2' }, remove: ['c'] };
  const b = { set: { c: '3' }, remove: ['a'] };
  assert.deepEqual(mergeChanges(a, b), { set: { b: '2', c: '3' }, remove: ['a'] });
  assert.equal(mergeChanges(null, null), null);
  assert.deepEqual(mergeChanges(null, b), b);
  assert.deepEqual(withChange({ a: '0', c: '9', d: '4' }, mergeChanges(a, b)), { b: '2', c: '3', d: '4' });
  assert.deepEqual(withChange({ x: 1 }, null), { x: 1 });
});

await check('details a browser sends back keep only what could have been kept', () => {
  assert.deepEqual(cleanDetails(null), {});
  assert.deepEqual(cleanDetails([1]), {});
  assert.deepEqual(cleanDetails({ ok: 'v', n: 3, b: true, 'bad key': 'x', o: { x: 1 }, inf: Infinity, long: 'y'.repeat(3000) }),
    { ok: 'v', n: 3, b: true, long: 'y'.repeat(2000) });
});

await check('a turn\'s change is written once the conversation is stored, and a missing column is no error', async () => {
  const seen = [];
  let meta = { order_id: '17' };
  globalThis.__db = (text, params) => {
    seen.push(text);
    if (/select/i.test(text) && /meta/.test(text)) return [{ meta }];
    if (/update/i.test(text)) { meta = JSON.parse(params.find((p) => typeof p === 'string' && p.startsWith('{'))); return [{ meta }]; }
    return [];
  };
  assert.equal(await applyDetails('s1', null), false, 'nothing to write');
  assert.equal(await applyDetails('', { set: { a: '1' }, remove: [] }), false, 'no conversation');
  assert.equal(await applyDetails('s1', { set: { customer_name: 'Dana' }, remove: ['order_id'] }), true);
  assert.deepEqual(meta, { customer_name: 'Dana' });
  globalThis.__db = () => { throw Object.assign(new Error('column "meta" does not exist'), { code: '42703' }); };
  assert.equal(await applyDetails('s1', { set: { a: '1' }, remove: [] }), false);
});

await check('the agent\'s own keys: checked, told to the chatbot, and the only ones kept when personal details are off', () => {
  const agent = { saveDetails: false, kvKeys: [{ key: 'budget', description: 'The budget  they mention' }, { key: 'bad key' }, { key: 'caller_gender_x' }, { key: 'budget' }, { key: 'city' }] };
  assert.deepEqual(kvKeysOf(agent), [{ key: 'budget', description: 'The budget they mention' }, { key: 'city', description: '' }]);
  assert.equal(detailsOn({ saveDetails: false }), false);
  assert.equal(detailsOn(agent), true, 'own keys give it the tool');
  const told = detailsBlock({}, agent);
  assert.match(told, /- budget: The budget they mention/);
  assert.match(told, /Keep nothing else/);
  const c = detailCollector({}, agent);
  assert.equal(c.run({ key: 'budget', value: '5000' }), 'Saved budget.');
  assert.match(c.run({ key: 'customer_name', value: 'Dana' }), /keep only these keys: budget, city/);
  const both = detailsBlock({}, { kvKeys: [{ key: 'budget', description: 'x' }] });
  assert.match(both, /whenever they give their name/);
  assert.match(both, /Also keep these/);
  assert.equal(detailCollector({}, { kvKeys: [{ key: 'budget' }] }).run({ key: 'customer_name', value: 'Dana' }), 'Saved customer_name.');
});

await check('what a tool writes is taken in, with the platform\'s keys and bad values left out', () => {
  const c = detailCollector({ a: '1', b: '2' });
  c.run({ key: 'name', value: 'Dana' });
  c.absorb({ set: { last_order: '17', count: 3, ok: true, caller_gender: 'male', 'bad key': 'x', obj: { x: 1 } }, remove: ['b', 'caller_gender'] });
  assert.deepEqual(c.snapshot(), { a: '1', name: 'Dana', last_order: '17', count: 3, ok: true });
  assert.deepEqual(c.change(), { set: { name: 'Dana', last_order: '17', count: 3, ok: true }, remove: ['b'] });
  c.absorb(null);
  c.absorb({ set: 'x' });
});

const py = spawnSync('python3', ['-c', 'print(1)']).status === 0;
async function runPy(code, inputs) {
  const prog = `${code}\nimport json, sys\nprint(run(**json.loads(sys.argv[1])))`;
  const r = spawnSync('python3', ['-I', '-c', prog, JSON.stringify(inputs)], { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(r.stderr);
  return r.stdout.replace(/\n$/, '');
}

await check('a Python tool reads and writes kv, and only code that uses kv is wrapped', async () => {
  assert.equal(usesKv('def run():\n    return 1'), false);
  assert.equal(usesKv('def run():\n    kv["a"] = 1'), true);
  assert.deepEqual(kvResult('plain'), { result: 'plain', change: null });
  if (!py) { console.log('  (no python3 here: the wrapped code itself is not run)'); return; }
  const code = 'def run(order_id):\n    kv["last_order"] = order_id\n    kv["n"] = 2\n    kv["tags"] = ["a", "b"]\n    kv["gone"] = None\n    del kv["old"]\n    return "hi " + kv.get("name", "?")';
  const out = await runPy(withKv(code, { name: 'דנה', old: 'x', gone: 'y', same: 's' }), { order_id: '17' });
  const { result, change } = kvResult(out);
  assert.equal(result, 'hi דנה');
  assert.deepEqual(change.set, { last_order: '17', n: 2, tags: '["a", "b"]' });
  assert.deepEqual(change.remove.sort(), ['gone', 'old']);
  const none = kvResult(await runPy(withKv('def run():\n    return kv.get("x", "none")', {}), {}));
  assert.deepEqual(none, { result: 'none', change: null });
  /* Line numbers stay as written: a syntax error on line 2 is reported on line 2. */
  const bad = spawnSync('python3', ['-I', '-c', `compile(${JSON.stringify(withKv('def run():\n    return (', {}))}, "<tool>", "exec")`], { encoding: 'utf8' });
  assert.match(bad.stderr, /line 2/);
});

console.log(`details-probe: ${passed} passed${process.exitCode ? ', some failed' : ''}`);

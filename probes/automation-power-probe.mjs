/**
 * Automations, the second round: several triggers, platform events, waiting
 * until a time or a condition, approval by email or in the app, branches side
 * by side, waiting steps in a loop, SQL, the browser, documents from
 * templates, and Studio.
 *
 *   node --import ./probes/stub-db.mjs probes/automation-power-probe.mjs
 */
import assert from 'node:assert/strict';
import {
  checkAutomation, triggersOf, triggerById, isTriggerId, portsOf, EVENT_TRIGGERS, parseWhen, waitTarget,
} from '../api/_automationSpec.js';
import { CONNECTED_RUNNERS, approvalEmail, approvalToken } from '../api/_automationConnected.js';
import { approvalByToken, answerApproval } from '../api/_approvals.js';
import { page as approvalPage } from '../api/approvals.js';
import { advance, freshState } from '../api/_automationEngine.js';
import { pickTrigger } from '../api/_automations.js';
import { eventMatches, fireEvent, conversationInput } from '../api/_automationEvents.js';

let passed = 0;
const check = async (name, fn) => {
  try { await fn(); passed++; }
  catch (err) { console.error(`✗ ${name}\n  ${err.stack || err.message}`); process.exitCode = 1; }
};

const step = (id, type, config = {}, more = {}) => ({ id, type, name: '', config, ...more });
const edge = (from, to, port = 'out') => ({ from, to, port });

async function run(def, input = {}, world = {}) {
  const { automation, errors } = checkAutomation(def);
  assert.deepEqual(errors, [], `definition should be valid: ${errors.join('; ')}`);
  const log = [];
  let clock = world.start || 1_000_000;
  const state = world.state || freshState();
  const ctx = {
    secrets: {}, baseUrl: 'https://platform.test', allowPrivate: true,
    fetch: async () => { throw new Error('no network in this probe'); },
    recordStep: async (r) => { log.push(r); },
    saveState: async () => {},
    now: () => clock,
    sleep: async (ms) => { clock += ms; },
    ...(world.ctx || {}),
  };
  const result = await advance({ definition: automation, input, state, ctx });
  return { result, log, state, tick: (ms) => { clock += ms; }, automation };
}

/* ─────────────────── several triggers ─────────────────── */

const twoWays = {
  name: 'Two ways in',
  trigger: { type: 'manual', config: { fields: [] } },
  moreTriggers: [{ id: 'trigger_2', type: 'tag_added', config: { tagIds: [] } }],
  steps: [
    step('by_hand', 'set', { fields: [{ key: 'how', value: 'hand {{run.trigger}}' }] }),
    step('by_tag', 'set', { fields: [{ key: 'how', value: 'tag {{trigger.tag.name}} {{run.triggerType}}' }] }),
    step('after', 'set', { fields: [{ key: 'seen', value: '{{run.trigger}}' }] }),
  ],
  edges: [edge('trigger', 'by_hand'), edge('trigger_2', 'by_tag'), edge('by_hand', 'after'), edge('by_tag', 'after')],
};

await check('more triggers are kept, each with its own id and connections', () => {
  const { automation, errors } = checkAutomation(twoWays);
  assert.deepEqual(errors, []);
  assert.equal(automation.moreTriggers.length, 1);
  assert.deepEqual(triggersOf(automation).map((t) => `${t.id}:${t.type}`), ['trigger:manual', 'trigger_2:tag_added']);
  assert.equal(automation.edges.filter((e) => e.from === 'trigger_2').length, 1);
  assert.equal(triggerById(automation, 'trigger_2').type, 'tag_added');
  assert.equal(triggerById(automation, 'nope').id, 'trigger', 'an unknown id falls back to the first');
  assert.deepEqual(portsOf({ id: 'trigger_2' }), ['out']);
  assert.ok(isTriggerId('trigger_7') && !isTriggerId('trigger_x') && !isTriggerId('triggers'));
});

await check('one webhook and one manual trigger at most; steps may not take a trigger\'s name', () => {
  const r = checkAutomation({ name: 'x', trigger: { type: 'webhook' }, moreTriggers: [{ id: 'trigger_2', type: 'webhook' }], steps: [step('trigger_3', 'set')], edges: [] });
  assert.ok(r.errors.some((e) => /one Webhook trigger/.test(e)));
  assert.ok(r.errors.some((e) => /"trigger_3" is a reserved name/.test(e)));
  const many = checkAutomation({ name: 'x', trigger: { type: 'manual' }, moreTriggers: Array.from({ length: 9 }, (_, i) => ({ id: `trigger_${i + 2}`, type: 'tag_added' })), steps: [], edges: [] });
  assert.ok(many.errors.some((e) => /at most 8 triggers/.test(e)));
});

await check('a run follows only the connections of the trigger that started it', async () => {
  const byTag = await run(twoWays, { tag: { name: 'VIP' } }, { state: { ...freshState(), trigger: 'trigger_2' } });
  assert.equal(byTag.result.status, 'done');
  assert.equal(byTag.state.nodes.by_hand, 'dead');
  assert.equal(byTag.state.outputs.by_tag.how, 'tag VIP tag_added');
  assert.equal(byTag.state.outputs.after.seen, 'trigger_2', 'a step both lead to runs once, after the one that fired');
  const byHand = await run(twoWays, {});
  assert.equal(byHand.state.nodes.by_tag, 'dead');
  assert.equal(byHand.state.outputs.by_hand.how, 'hand trigger');
});

await check('which trigger a run starts by', () => {
  const def = checkAutomation({ ...twoWays, trigger: { type: 'schedule', config: { mode: 'every', every: 1, unit: 'hours' } },
    moreTriggers: [{ id: 'trigger_2', type: 'manual', config: {} }, { id: 'trigger_3', type: 'email', config: { connection: 'm' } }] }).automation;
  assert.equal(pickTrigger(def, 'trigger_3', 'email'), 'trigger_3');
  assert.equal(pickTrigger(def, null, 'manual'), 'trigger_2', 'a person pressing Run starts it by its Manual trigger');
  assert.equal(pickTrigger(def, null, 'agent'), 'trigger_2');
  assert.equal(pickTrigger(def, 'trigger_9', 'schedule'), 'trigger');
});

/* ─────────────────── platform events ─────────────────── */

await check('the event triggers are known', () => {
  assert.deepEqual(EVENT_TRIGGERS.sort(), ['analysis_done', 'campaign_done', 'conversation_end', 'issue_opened', 'tag_added']);
  for (const type of EVENT_TRIGGERS) {
    const r = checkAutomation({ name: 'x', trigger: { type, config: {} }, steps: [], edges: [] });
    assert.deepEqual(r.errors, [], type);
  }
});

await check('an event starts only the triggers whose settings it matches', () => {
  assert.ok(eventMatches('conversation_end', {}, { agentId: 'a1', channel: 'phone', customerMessages: 3 }));
  assert.ok(!eventMatches('conversation_end', { agentIds: ['a2'] }, { agentId: 'a1' }));
  assert.ok(!eventMatches('conversation_end', { channels: ['whatsapp'] }, { agentId: 'a1', channel: 'phone' }));
  assert.ok(!eventMatches('conversation_end', { minMessages: 2 }, { customerMessages: 1 }), 'a call nobody spoke on is left out');
  assert.ok(eventMatches('tag_added', { tagIds: ['t1'] }, { tagId: 't1', itemType: 'conversation' }));
  assert.ok(!eventMatches('tag_added', { tagIds: ['t1'] }, { tagId: 't1', itemType: 'run' }), 'conversations only, unless asked');
  assert.ok(eventMatches('tag_added', { items: 'any' }, { tagId: 't9', itemType: 'run' }));
  assert.ok(eventMatches('analysis_done', { when: 'below', score: 60 }, { score: 42 }));
  assert.ok(!eventMatches('analysis_done', { when: 'below', score: 60 }, { score: 60 }));
  assert.ok(!eventMatches('analysis_done', { when: 'below', score: 60 }, { score: null }), 'no score is not a low score');
  assert.ok(eventMatches('analysis_done', { when: 'failed' }, { passed: false }));
  assert.ok(eventMatches('campaign_done', { campaignIds: [] }, { campaignId: 'c1' }));
  assert.ok(eventMatches('issue_opened', { severities: ['high', 'critical'] }, { severity: 'high' }));
  assert.ok(!eventMatches('issue_opened', { severities: ['critical'] }, { severity: 'low' }));
});

await check('an event starts each matching live automation once, by its matching trigger', async () => {
  const prev = globalThis.__db;
  const inserted = [];
  const published = (id, more) => ({
    id, org_id: 'o1', enabled: true, trigger_state: { since: new Date(Date.now() - 60_000).toISOString() },
    published: checkAutomation({ name: id, trigger: { type: 'manual', config: {} }, moreTriggers: more, steps: [step('s', 'set', { fields: [] })], edges: [edge('trigger', 's')] }).automation,
  });
  globalThis.__db = (text, params) => {
    if (/from automations a/.test(text)) {
      return [
        published('a1', [{ id: 'trigger_2', type: 'issue_opened', config: { severities: ['low'] } }, { id: 'trigger_3', type: 'issue_opened', config: { severities: ['high'] } }]),
        published('a2', [{ id: 'trigger_2', type: 'issue_opened', config: { severities: ['critical'] } }]),
        { ...published('a3', [{ id: 'trigger_2', type: 'issue_opened', config: {} }]), trigger_state: { since: new Date(Date.now() + 60_000).toISOString() } },
      ];
    }
    if (/insert into automation_runs/.test(text)) { inserted.push(params); return []; }
    if (/update automation_runs/.test(text)) return [];
    return [];
  };
  try {
    let built = 0;
    const runs = await fireEvent({ orgId: 'o1', type: 'issue_opened', ev: { severity: 'high' },
                                   input: () => { built++; return { issue: { key: 'ISS-0001' } }; } });
    assert.equal(runs.length, 1, 'a2 wants critical ones; a3 was published after the event');
    const state = JSON.parse(inserted[0].find((p) => typeof p === 'string' && p.includes('"nodes"')));
    assert.equal(state.trigger, 'trigger_3');
    const input = JSON.parse(inserted[0].find((p) => typeof p === 'string' && p.includes('ISS-0001')));
    assert.equal(input.event, 'issue_opened');
    assert.equal(built, 1, 'what it hands in is built once, and only because someone listens');
  } finally { globalThis.__db = prev; }
});

await check('a conversation is handed in by its ref and link, never its id', () => {
  const c = conversationInput({
    id: 'call:+972501234567:CA123', ref: 'K7Q2', agent_id: 'a1', source: 'phone', summary: 's',
    messages: [{ role: 'assistant', content: 'שלום' }, { role: 'user', content: 'היי' }],
    started_at: '2026-12-22T10:00:00Z', updated_at: '2026-12-22T10:03:00Z', meta: { details: { name: 'Dana' } },
  }, { base: 'https://www.8legs.world', agentName: 'Noa' });
  assert.equal(c.conversation.link, 'https://www.8legs.world/app#conversation/K7Q2');
  assert.equal(c.conversation.phone, '+972501234567');
  assert.equal(c.conversation.customerMessages, 1);
  assert.deepEqual(c.conversation.details, { name: 'Dana' });
  assert.ok(!JSON.stringify(c).includes('CA123'), 'the id is not handed in');
  assert.match(c.transcript, /Customer: היי/);
});

/* ─────────────────── "wait until" ─────────────────── */

await check('dates are read as people and tables write them, in Israel time', () => {
  const iso = (v) => { const t = parseWhen(v); return t === null ? null : new Date(t).toISOString(); };
  assert.equal(iso('2026-12-24 09:30'), '2026-12-24T07:30:00.000Z');        /* winter: +02:00 */
  assert.equal(iso('2026-07-01 09:30'), '2026-07-01T06:30:00.000Z');        /* summer: +03:00 */
  assert.equal(iso('24/12/2026 09:30'), '2026-12-24T07:30:00.000Z');
  assert.equal(iso('24.12.26'), '2026-12-23T22:00:00.000Z');
  assert.equal(iso('2026-12-24T09:30:00Z'), '2026-12-24T09:30:00.000Z');
  assert.equal(iso('31/02/2026'), null);
  assert.equal(iso('next tuesday'), null);
  assert.equal(new Date(waitTarget({ at: '2026-12-24 09:30', offsetAmount: 1, offsetUnit: 'days' })).toISOString(), '2026-12-23T07:30:00.000Z');
  assert.equal(new Date(waitTarget({ at: '2026-12-24 09:30', offsetAmount: 2, offsetUnit: 'hours', offsetDir: 'after' })).toISOString(), '2026-12-24T09:30:00.000Z');
});

const remind = (wait) => ({
  name: 'Reminder', trigger: { type: 'manual', config: { fields: [] } },
  steps: [step('w', 'wait', wait), step('after', 'set', { fields: [{ key: 'ok', value: 'yes' }] })],
  edges: [edge('trigger', 'w'), edge('w', 'after')],
});

await check('a wait until a time parks the run until then, a day before an appointment', async () => {
  const start = Date.parse('2026-12-20T10:00:00Z');
  const def = remind({ mode: 'until', at: '{{trigger.when}}', offsetAmount: 1, offsetUnit: 'days' });
  const first = await run(def, { when: '2026-12-24 09:30' }, { start });
  assert.equal(first.result.status, 'waiting');
  assert.equal(first.result.resumeAt, Date.parse('2026-12-23T07:30:00Z'));
  assert.equal(first.state.wait.kind, 'until');
  const again = await run(def, { when: '2026-12-24 09:30' }, { start: Date.parse('2026-12-23T07:30:01Z'), state: first.state });
  assert.equal(again.result.status, 'done');
  assert.equal(again.state.outputs.after.ok, 'yes');
  /* A time already past goes on at once, and says it was late. */
  const late = await run(def, { when: '2026-12-01 09:00' }, { start });
  assert.equal(late.result.status, 'done');
  assert.equal(late.state.outputs.w.late, true);
  const bad = await run(def, { when: 'soon' }, { start });
  assert.equal(bad.result.status, 'failed');
  assert.match(bad.result.error, /not a date and time it can read/);
});

await check('a wait until a row holds looks every few minutes, by met or by timeout', async () => {
  let status = 'pending';
  const looked = [];
  const connected = { table: async (config) => { looked.push(config); return { output: { table: 'Orders', row: { id: config.rowId, Status: status } }, port: 'out' }; } };
  const def = {
    name: 'Until paid', trigger: { type: 'manual', config: { fields: [] } },
    steps: [step('w', 'wait', { mode: 'condition', table: 't1', rowId: '{{trigger.rowId}}', match: 'all',
                                conditions: [{ left: '{{row.Status}}', op: 'eq', right: 'paid' }], every: 5, amount: 2, unit: 'days' }),
            step('paid', 'set', { fields: [{ key: 'ok', value: '{{w.row.Status}}' }] }),
            step('late', 'set', { fields: [{ key: 'ok', value: 'gave up' }] })],
    edges: [edge('trigger', 'w'), edge('w', 'paid', 'met'), edge('w', 'late', 'timeout')],
  };
  assert.deepEqual(portsOf(def.steps[0]), ['met', 'timeout']);
  const start = 5_000_000;
  const first = await run(def, { rowId: 'r1' }, { start, ctx: { connected } });
  assert.equal(first.result.status, 'waiting');
  assert.equal(first.result.resumeAt, start + 5 * 60000, 'looks again in 5 minutes');
  assert.equal(looked[0].action, 'get');
  assert.equal(looked[0].rowId, 'r1');
  const still = await run(def, { rowId: 'r1' }, { start: start + 5 * 60000, state: first.state, ctx: { connected } });
  assert.equal(still.result.status, 'waiting');
  status = 'paid';
  const met = await run(def, { rowId: 'r1' }, { start: start + 10 * 60000, state: still.state, ctx: { connected } });
  assert.equal(met.result.status, 'done');
  assert.equal(met.state.outputs.paid.ok, 'paid');
  status = 'pending';
  const again = await run(def, { rowId: 'r1' }, { start, ctx: { connected } });
  const out = await run(def, { rowId: 'r1' }, { start: start + 3 * 86400000, state: again.state, ctx: { connected } });
  assert.equal(out.result.status, 'done');
  assert.equal(out.state.outputs.late.ok, 'gave up');
});

await check('waiting until a time or a row cannot sit inside a loop yet', () => {
  const def = {
    name: 'Loop wait', trigger: { type: 'manual', config: { fields: [] } },
    steps: [step('each', 'loop', { items: '{{trigger.list}}' }), step('w', 'wait', { mode: 'until', at: '{{item.when}}' })],
    edges: [edge('trigger', 'each'), edge('each', 'w', 'each')],
  };
  const { errors } = checkAutomation(def);
  assert.ok(errors.some((e) => /cannot sit inside a loop/.test(e)), errors.join('; '));
});

/* ─────────────────── approval by email or in the app ─────────────────── */

await check('an approval\'s settings depend on where it asks', () => {
  const base = { name: 'Ask', trigger: { type: 'manual', config: { fields: [] } }, edges: [edge('trigger', 'a')] };
  const problems = (config) => checkAutomation({ ...base, steps: [step('a', 'approval', config)] }).errors.join('; ');
  assert.match(problems({ channel: 'email', to: 'boss@example.com', text: 'OK?' }), /pick the mailbox/);
  assert.doesNotMatch(problems({ channel: 'email', connection: 'Gmail', to: 'boss@example.com', text: 'OK?' }), /approval|mailbox|ask/i);
  assert.doesNotMatch(problems({ channel: 'app', text: 'OK?' }), /needs who to ask/);
  assert.match(problems({ channel: 'fax', text: 'OK?' }), /whatsapp, email or app/);
  assert.match(problems({ channel: 'app', text: 'OK?', fields: [{ key: 'bad key', value: '' }] }), /letters, digits/);
});

await check('asking in the app parks the run with the values to approve; the answer may change them', async () => {
  const asked = await CONNECTED_RUNNERS.approval(
    { channel: 'app', text: 'Send this reply?', to: 'Dana@Example.com', fields: [{ key: 'reply', value: 'Hi, the price is 100' }], timeoutHours: 2 },
    { now: () => 1000, runId: '00000000-0000-4000-8000-000000000001', stepId: 'ask', baseUrl: 'https://platform.test' });
  assert.equal(asked.park.kind, 'approval');
  assert.equal(asked.park.channel, 'app');
  assert.deepEqual(asked.park.people, ['dana@example.com']);
  assert.deepEqual(asked.park.fields, { reply: 'Hi, the price is 100' });
  assert.equal(asked.park.until, 1000 + 2 * 3600 * 1000);
  const parked = { ...asked.park, stepId: 'ask', answer: { answer: 'yes', fields: { reply: 'Hi, the price is 90', other: 'x' }, by: 'dana', text: '' } };
  const done = await CONNECTED_RUNNERS.approval({}, { now: () => 2000, parked });
  assert.equal(done.port, 'yes');
  assert.deepEqual(done.output.fields, { reply: 'Hi, the price is 90' }, 'only the values it offered');
  assert.deepEqual(done.output.changed, ['reply']);
  assert.equal(done.output.by, 'dana');
  const timedOut = await CONNECTED_RUNNERS.approval({}, { now: () => asked.park.until + 1, parked: { ...asked.park } });
  assert.equal(timedOut.port, 'timeout');
});

await check('an approval link is the run and a signature; the page escapes what it shows', async () => {
  const runId = '00000000-0000-4000-8000-000000000002';
  const wait = { kind: 'approval', channel: 'email', stepId: 'ask', nonce: 'n1', question: 'Pay <b>now</b>?', fields: { amount: '"100"' }, until: Date.now() + 3600e3, email: 'boss@example.com' };
  const token = approvalToken(runId, 'ask', 'n1');
  const prev = globalThis.__db;
  let wrote = null;
  globalThis.__db = (text, params) => {
    const t = String(text).replace(/\s+/g, ' ');
    if (t.includes('from automation_runs r join automations a')) return [{ id: runId, org_id: 'o1', automation_id: 'a1', mode: 'live', status: 'waiting', wait, automation_name: 'Pay', started_at: new Date() }];
    if (t.startsWith(' update automation_runs') || t.startsWith('update automation_runs')) { wrote = JSON.parse(params[0]); return [{ id: runId }]; }
    return [];
  };
  try {
    assert.ok(await approvalByToken(token), 'its own token opens it');
    assert.equal(await approvalByToken(`${runId}.${'x'.repeat(32)}`), null, 'a made-up signature does not');
    assert.equal(await approvalByToken(`${token}.<script>`), null, 'nor a token with more on it');
    assert.equal(await approvalByToken(approvalToken(runId, 'ask', 'other-nonce')), null, 'nor one for another question');
    const run = await approvalByToken(token);
    const html = approvalPage({ runId, automation: 'Pay', question: wait.question, title: '', fields: wait.fields, open: true, until: null }, token, 'yes');
    assert.ok(!html.includes('<b>now</b>') && html.includes('&lt;b&gt;now&lt;/b&gt;'), 'the question is escaped');
    assert.ok(html.includes('&quot;100&quot;'), 'the values are escaped');
    const sneaky = approvalPage({ runId, automation: 'x', question: 'q', fields: {}, open: true }, '</script><script>alert(1)</script>', '');
    assert.ok(!sneaky.includes('</script><script>alert(1)'), 'a token cannot close the script');
    const answered = await answerApproval(run, { answer: 'yes', fields: { amount: '90', extra: 'no' }, note: 'ok', by: 'boss@example.com' });
    assert.equal(answered.ok, true);
    assert.deepEqual(wrote.fields, { amount: '90' });
    assert.equal(wrote.answer, 'yes');
    assert.equal((await answerApproval(run, { answer: 'maybe' })).ok, false);
  } finally { globalThis.__db = prev; }
  const mail = approvalEmail({ question: 'לאשר <x>?', fields: { body: 'a & b' }, link: 'https://platform.test/approve/t' });
  assert.match(mail, /dir="rtl"/);
  assert.match(mail, /לאשר &lt;x&gt;\?/);
  assert.match(mail, /approve\/t\?a=yes/);
  assert.match(mail, /a &amp; b/);
});

console.log(`automation-power-probe: ${passed} checks passed${process.exitCode ? ' — with failures above' : ''}`);

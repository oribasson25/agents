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
  checkAutomation, triggersOf, triggerById, isTriggerId, portsOf, EVENT_TRIGGERS,
} from '../api/_automationSpec.js';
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

console.log(`automation-power-probe: ${passed} checks passed${process.exitCode ? ' — with failures above' : ''}`);

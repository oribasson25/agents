/**
 * The model gateway (api/_llm.js) and how settings resolve: an organization
 * runs on the platform's OpenRouter key (8Legs tokens, once the platform admin
 * turns them on), on its own Claude or OpenAI key, or on nothing until its
 * admin chooses. No network, no database: fetch is a recorder and the
 * database is the stub in neon-stub.mjs.
 *
 *   node --import ./probes/stub-db.mjs probes/llm-probe.mjs
 */
import assert from 'node:assert/strict';
import { seal } from '../api/_connections.js';
import { chatUsage, replyText } from '../api/_llm.js';
import { resolveApiConfig, configUsable, getUserSettings } from '../api/_settings.js';

let passed = 0;
const check = async (name, fn) => {
  try { await fn(); passed++; } catch (err) { console.error(`✗ ${name}\n  ${err.stack || err.message}`); process.exitCode = 1; }
};

/* ── the database stub ── */
const writes = [];
const errors = [];
let platformRow = { openrouter_key: seal('sk-or-v1-PLATFORM'), default_model: 'anthropic/claude-sonnet-4.5', monthly_ceiling_usd: '50' };
let spent = 0;
let settingsRow = null;
let routeRow = { model_source: 'platform', platform_enabled: true, provider: null, api_key: null, default_model: null };   // where the org under test runs
let orgCap = null;       // org_billing.monthly_cap_usd for the org under test; null: none of its own
let orgCharged = 0;      // what it was charged this month on the platform's tokens
let limits = { item: null, member: null };   // usage_limits for the item and member under test
let used = { item: 0, member: 0 };           // what they were charged this month
const releases = [];
let failUsage = false;   // the llm_usage row cannot be written
globalThis.__db = (text, params) => {
  if (/select \* from platform_billing/.test(text)) return platformRow ? [platformRow] : [];
  if (/left join org_model_keys k on k.org_id = o.id/.test(text) && /where o.id = /.test(text)) return routeRow ? [routeRow] : [];
  /* The hold (api/_llm.js reserve): one statement that holds on every counter
     with a cap. Its SQL is checked against a real Postgres separately; here it
     answers as that statement would for the state below: a counter holds
     while what it has spent is under its cap. */
  if (/with want as \(/.test(text)) {
    const [platformKey, ceiling, publicKey, , publicDefault, orgKey, , itemKey, , , , memberKey, , , est] = params;
    const wanted = [];
    const held = [];
    if (platformKey !== null) {
      wanted.push({ scope: 'platform', key: '', amt: est });
      if (spent < Number(ceiling)) held.push('platform');
    }
    if (publicKey && publicDefault !== null) { wanted.push({ scope: 'org-public', key: publicKey, amt: est }); held.push('org-public'); }
    if (orgKey && orgCap !== null) {
      wanted.push({ scope: 'org', key: orgKey, amt: est });
      if (Number(orgCap) > 0 && orgCharged < Number(orgCap)) held.push('org');
    }
    if (itemKey && limits.item !== null) {
      wanted.push({ scope: 'item', key: itemKey, amt: est });
      if (Number(limits.item) > 0 && used.item < Number(limits.item)) held.push('item');
    }
    if (memberKey && limits.member !== null) {
      wanted.push({ scope: 'member', key: memberKey, amt: est });
      if (Number(limits.member) > 0 && used.member < Number(limits.member)) held.push('member');
    }
    return [{ wanted, held }];
  }
  if (/update llm_month_spend s set held_usd = greatest/.test(text)) { releases.push(params); return []; }
  if (/select spent_usd as usd from llm_month_spend/.test(text)) return [{ usd: String(spent) }];
  if (/insert into llm_usage/.test(text)) { if (failUsage) throw new Error('disk full'); writes.push(params); return []; }
  if (/insert into error_log/.test(text)) { errors.push(params); return []; }
  if (/select org_id from users/.test(text)) return [{ org_id: 'org-from-user' }];
  if (/from users u\s+left join user_settings/.test(text)) return settingsRow ? [settingsRow] : [];
  return [];
};

/* Each check gets the gateway fresh, so the minute-long caches start empty. */
let n = 0;
const fresh = () => import(`../api/_llm.js?probe=${++n}`);

/* ── fetch that answers like OpenRouter and remembers what it was sent ── */
function recorder(answer) {
  const calls = [];
  const fetchImpl = async (url, opts = {}) => {
    /* The public model list the gateway reads to price a call: answered, not counted as a call. */
    if (/\/models$/.test(url) && typeof answer !== 'function' && !(answer.json && Array.isArray(answer.json.data))) {
      return { ok: true, status: 200, text: async () => '{"data":[]}', json: async () => ({ data: [] }) };
    }
    calls.push({ url, headers: opts.headers || {}, body: opts.body ? JSON.parse(opts.body) : null });
    const { status = 200, json } = typeof answer === 'function' ? answer(url) : answer;
    return { ok: status >= 200 && status < 300, status, text: async () => JSON.stringify(json), json: async () => json };
  };
  return { calls, fetchImpl };
}
const chatAnswer = (extra = {}) => ({ json: { id: 'gen-1', model: 'anthropic/claude-sonnet-4.5', choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: 'hi' } }],
  usage: { prompt_tokens: 1200, completion_tokens: 80, prompt_tokens_details: { cached_tokens: 1000, cache_write_tokens: 0 }, cost: 0.00213 }, ...extra } });

const CFG = { provider: 'openrouter', apiKey: '', model: 'anthropic/claude-sonnet-4.5', ollamaHost: '', ready: true, orgId: 'org-1' };

await check('a call goes to OpenRouter with the platform key, on the organization\'s model', async () => {
  writes.length = 0;
  const { llmFetch } = await fresh();
  const { calls, fetchImpl } = recorder(chatAnswer());
  const out = await llmFetch({ cfg: CFG, body: { model: 'openai/gpt-5-pro', messages: [{ role: 'user', content: 'x' }] }, meta: { userId: 'u1', source: 'test-chat', itemType: 'agent', itemId: 'a1' }, fetchImpl });
  assert.equal(out.ok, true);
  assert.equal(calls[0].url, 'https://openrouter.ai/api/v1/chat/completions');
  assert.equal(calls[0].headers.Authorization, 'Bearer sk-or-v1-PLATFORM');
  assert.equal(calls[0].body.model, 'anthropic/claude-sonnet-4.5', 'a member cannot pick a pricier model by editing the request');
  assert.ok(!JSON.stringify(calls[0].body).includes('sk-or'), 'the key is never in the body');
  assert.equal(calls[0].body.stream, false, 'never streamed: a stream cannot be counted');
  assert.deepEqual(calls[0].body.usage, { include: true }, 'and OpenRouter is asked for the cost');
});

await check('the call is written to llm_usage with the tokens and the cost OpenRouter reported', async () => {
  const row = writes[0];
  assert.ok(row, 'a row was written');
  // The statement first reads the markup and works out the charge, moves the counters, then writes the row.
  const [markupOrg, own, chargeCost] = row;
  assert.deepEqual([markupOrg, own, chargeCost], ['org-1', false, 0.00213], 'charged to the same organization, on OpenRouter\'s cost');
  const [org, user, via, source, itemType, itemId, model, input, output, read, write, cost] = row.slice(-12);
  assert.deepEqual([org, user, via, source, itemType, itemId], ['org-1', 'u1', 'openrouter', 'test-chat', 'agent', 'a1']);
  assert.equal(model, 'anthropic/claude-sonnet-4.5');
  assert.deepEqual([input, output, read, write], [1200, 80, 1000, 0]);
  assert.equal(cost, 0.00213);
});

await check('a call that cost money and could not be recorded is in the error log, with what it cost', async () => {
  writes.length = 0; errors.length = 0; releases.length = 0;
  failUsage = true;
  try {
    const { llmFetch } = await fresh();
    const { fetchImpl } = recorder(chatAnswer());
    const out = await llmFetch({ cfg: CFG, body: { messages: [{ role: 'user', content: 'x' }] }, meta: { source: 'agents' }, fetchImpl });
    assert.equal(out.ok, true, 'the person still gets the answer');
  } finally { failUsage = false; }
  assert.equal(writes.length, 0);
  const logged = errors.find((e) => e[1] === 'billing');
  assert.ok(logged, 'an error_log row with source billing');
  assert.match(logged[2], /could not be recorded: disk full/);
  const ctx = JSON.parse(logged[3]);
  assert.deepEqual([ctx.org, ctx.cost, ctx.input, ctx.output, ctx.from], ['org-1', 0.00213, 1200, 80, 'agents']);
  assert.equal(releases.length, 1, 'and the hold is given back');
});

await check('a 200 with an error inside is not a success and is not counted; what was held is given back', async () => {
  writes.length = 0; releases.length = 0;
  const { llmFetch } = await fresh();
  const { fetchImpl } = recorder({ json: { error: { message: 'upstream failed', code: 502 } } });
  const out = await llmFetch({ cfg: CFG, body: { messages: [] }, fetchImpl });
  assert.equal(out.ok, false);
  assert.equal(out.status, 502);
  assert.equal(writes.length, 0);
  assert.equal(releases.length, 1, 'the hold on the platform\'s counter is released');
});

await check('a failed call that OpenRouter still charged for is counted', async () => {
  writes.length = 0;
  const { llmFetch } = await fresh();
  const { fetchImpl } = recorder({ json: { error: { message: 'cut off' }, usage: { prompt_tokens: 10, completion_tokens: 900, cost: 0.02 } } });
  const out = await llmFetch({ cfg: CFG, body: { messages: [] }, fetchImpl });
  assert.equal(out.ok, false);
  assert.equal(writes.length, 1);
  assert.equal(writes[0].slice(-1)[0], 0.02);
});

await check('a call that cannot reach OpenRouter gives its hold back', async () => {
  releases.length = 0;
  const { llmFetch } = await fresh();
  await assert.rejects(() => llmFetch({ cfg: CFG, body: { messages: [] }, fetchImpl: async () => { throw new Error('ECONNRESET'); } }), /ECONNRESET/);
  assert.equal(releases.length, 1);
});

await check('OpenRouter refusing the platform\'s account says so in OpenRouter\'s words, and is logged', async () => {
  const { llmFetch } = await fresh();
  for (const [status, json, words] of [[402, { error: { code: 402, message: 'Insufficient credits' } }, 'Insufficient credits'],
                                       [403, { error: { code: 403, message: 'Workspace budget limit exceeded' } }, 'Workspace budget limit exceeded']]) {
    errors.length = 0;
    const { fetchImpl } = recorder({ status, json });
    const out = await llmFetch({ cfg: CFG, body: { messages: [] }, meta: { source: 'assistant' }, fetchImpl });
    assert.equal(out.ok, false);
    assert.equal(out.status, status);
    assert.equal(out.data.error.code, 'PROVIDER_REFUSED');
    assert.ok(out.data.error.message.includes(words), out.data.error.message);
    assert.ok(errors.some((e) => e[1] === 'openrouter' && e[2].includes(words)), 'written to the error log');
  }
});

await check('at the monthly ceiling every call is refused before anything is sent', async () => {
  spent = 50.0001;
  const { llmFetch, pingConfig } = await fresh();
  const { calls, fetchImpl } = recorder(chatAnswer());
  await assert.rejects(() => llmFetch({ cfg: CFG, body: { messages: [] }, fetchImpl }), (e) => e.code === 'BUDGET' && e.status === 402);
  assert.equal(calls.length, 0);
  assert.equal((await pingConfig(CFG, { fetchImpl })).ok, false);
  spent = 49.99;
  const again = await fresh();
  assert.equal((await again.llmFetch({ cfg: CFG, body: { messages: [] }, fetchImpl })).ok, true, 'just under it, calls go through');
  spent = 0;
});

await check('an organization at its monthly cap on 8Legs tokens is refused before anything is sent; under it the call goes through', async () => {
  const { calls, fetchImpl } = recorder(chatAnswer());
  orgCap = '20'; orgCharged = 20;
  let gw = await fresh();
  await assert.rejects(() => gw.llmFetch({ cfg: CFG, body: { messages: [] }, fetchImpl }), (e) => e.code === 'ORG_CAP' && e.status === 402 && gw.isStopped(e));
  orgCap = '0'; orgCharged = 0;
  gw = await fresh();
  await assert.rejects(() => gw.llmFetch({ cfg: CFG, body: { messages: [] }, fetchImpl }), (e) => e.code === 'ORG_CAP', 'a cap of 0 stops it outright');
  assert.equal(calls.length, 0);
  orgCap = '20'; orgCharged = 19.99;
  assert.equal((await (await fresh()).llmFetch({ cfg: CFG, body: { messages: [] }, fetchImpl })).ok, true);
  orgCap = null; orgCharged = 0;
  assert.equal((await (await fresh()).llmFetch({ cfg: CFG, body: { messages: [] }, fetchImpl })).ok, true, 'no cap: only the platform\'s ceiling applies');
});

await check('an organization that has not chosen a model source reaches nothing; its strangers get the stop message', async () => {
  const { calls, fetchImpl } = recorder(chatAnswer());
  routeRow = { model_source: null, platform_enabled: false, provider: null, api_key: null, default_model: null };
  const gw = await fresh();
  await assert.rejects(() => gw.llmFetch({ cfg: CFG, body: { messages: [] }, meta: { source: 'agents', public: true }, fetchImpl }),
    (e) => e.code === 'NOT_SET_UP' && gw.isStopped(e) && /Settings › Models/.test(e.message));
  const ping = await gw.pingConfig(CFG, { fetchImpl });
  assert.equal(ping.ok, false);
  assert.equal(calls.length, 0, 'not one call on the platform\'s key');
  routeRow = { model_source: 'platform', platform_enabled: true, provider: null, api_key: null, default_model: null };
});

await check('on 8Legs tokens that the platform admin has not turned on, nothing is sent', async () => {
  const { calls, fetchImpl } = recorder(chatAnswer());
  routeRow = { model_source: 'platform', platform_enabled: false, provider: null, api_key: null, default_model: null };
  const gw = await fresh();
  await assert.rejects(() => gw.llmFetch({ cfg: CFG, body: { messages: [] }, fetchImpl }), (e) => e.code === 'PLATFORM_OFF' && gw.isStopped(e));
  assert.equal(calls.length, 0);
  routeRow = { model_source: 'platform', platform_enabled: true, provider: null, api_key: null, default_model: null };
});

await check('strangers get the stop message in their language, in the admin\'s words when written', async () => {
  const { stopMessage, isStopped, STOP_MESSAGE_DEFAULT } = await fresh();
  assert.equal(await stopMessage('מתי אתם פתוחים?'), STOP_MESSAGE_DEFAULT.he);
  assert.equal(await stopMessage('when do you open?'), STOP_MESSAGE_DEFAULT.en);
  platformRow = { ...platformRow, stop_message_he: 'נחזור בקרוב', stop_message_en: '' };
  const again = await fresh();
  assert.equal(await again.stopMessage('שלום'), 'נחזור בקרוב');
  assert.equal(await again.stopMessage('hi'), STOP_MESSAGE_DEFAULT.en, 'an empty one falls back to the built-in text');
  platformRow = { ...platformRow, stop_message_he: '', stop_message_en: '' };
  assert.equal(isStopped({ code: 'ORG_CAP' }) && isStopped({ code: 'BUDGET' }) && isStopped({ code: 'NOT_SET_UP' }) && !isStopped({ code: 'NO_MODEL' }), true);
});

await check('an item or a member at its monthly limit is refused; under it, the call goes through', async () => {
  const { calls, fetchImpl } = recorder(chatAnswer());
  const meta = { userId: 'u1', source: 'test-chat', itemType: 'agent', itemId: 'a1' };
  limits = { item: '2', member: null }; used = { item: 2, member: 0 };
  let gw = await fresh();
  await assert.rejects(() => gw.llmFetch({ cfg: CFG, body: { messages: [] }, meta, fetchImpl }), (e) => e.code === 'ITEM_LIMIT' && gw.isStopped(e));
  limits = { item: null, member: '0' }; used = { item: 0, member: 0 };
  gw = await fresh();
  await assert.rejects(() => gw.llmFetch({ cfg: CFG, body: { messages: [] }, meta, fetchImpl }), (e) => e.code === 'MEMBER_LIMIT' && !gw.isStopped(e),
    'a member\'s limit of 0 stops them at once, and is not the stop message for strangers');
  assert.equal(calls.length, 0);
  limits = { item: '2', member: '5' }; used = { item: 1.99, member: 4.99 };
  assert.equal((await (await fresh()).llmFetch({ cfg: CFG, body: { messages: [] }, meta, fetchImpl })).ok, true);
  limits = { item: null, member: null }; used = { item: 0, member: 0 };
});

await check('on 8Legs tokens an item may run any OpenRouter model; on an own key, that provider\'s', async () => {
  const platform = { provider: 'openrouter', source: 'platform', model: 'org/default', ready: true, org_id: 'org-9' };
  assert.equal(resolveApiConfig(platform, { model: 'openai/gpt-5-pro' }).model, 'openai/gpt-5-pro', 'every OpenRouter model is allowed');
  assert.equal(resolveApiConfig(platform, { model: 'not a model id' }).model, 'org/default', 'something that is no model id falls back');
  assert.equal(resolveApiConfig(platform, { model: '' }).model, 'org/default');
  const claude = { provider: 'anthropic', source: 'anthropic', model: 'claude-sonnet-5-5', ready: true, org_id: 'org-9' };
  assert.equal(resolveApiConfig(claude, { model: 'claude-opus-5-5' }).model, 'claude-opus-5-5');
  assert.equal(resolveApiConfig(claude, { model: 'anthropic/claude-haiku-4.5' }).model, 'claude-haiku-4-5', 'a model saved on 8Legs tokens is translated');
  assert.equal(resolveApiConfig(claude, { model: 'openai/gpt-4o' }).model, 'claude-sonnet-5-5', 'another provider\'s falls back to the default');
  const openai = { provider: 'openai', source: 'openai', model: 'gpt-4o', ready: true, org_id: 'org-9' };
  assert.equal(resolveApiConfig(openai, { model: 'openai/gpt-4.1' }).model, 'gpt-4.1');
  assert.equal(resolveApiConfig(openai, { model: 'claude-opus-5-5' }).model, 'gpt-4o');
});

await check('a ceiling of 0 stops every call, as a limit of 0 does (migration 037 turned old zeros into 100000)', async () => {
  platformRow = { ...platformRow, monthly_ceiling_usd: '0' };
  const { llmFetch } = await fresh();
  const { fetchImpl, calls } = recorder(chatAnswer());
  await assert.rejects(() => llmFetch({ cfg: CFG, body: { messages: [] }, fetchImpl }), (e) => e.code === 'BUDGET');
  assert.equal(calls.length, 0);
  platformRow = { ...platformRow, monthly_ceiling_usd: '50' };
});

await check('strangers on an organization that used its share of the ceiling get the stop message; its members do not', async () => {
  const { llmFetch, isStopped } = await fresh();
  const { fetchImpl } = recorder(chatAnswer());
  const realDb = globalThis.__db;
  globalThis.__db = (text, params) => {
    if (/with want as \(/.test(text)) {
      const [, , publicKey, , , , , , , , , , , , est] = params;
      const wanted = [{ scope: 'platform', key: '', amt: est }];
      if (publicKey) wanted.push({ scope: 'org-public', key: publicKey, amt: est });
      return [{ wanted, held: ['platform'] }];
    }
    return realDb(text, params);
  };
  try {
    await assert.rejects(() => llmFetch({ cfg: CFG, body: { messages: [] }, meta: { source: 'agents', public: true }, fetchImpl }),
      (e) => e.code === 'ORG_PUBLIC_CAP' && isStopped(e));
    assert.equal((await llmFetch({ cfg: CFG, body: { messages: [] }, meta: { source: 'test-chat', userId: 'u1' }, fetchImpl })).ok, true);
  } finally {
    globalThis.__db = realDb;
  }
});

await check('a database that cannot be read refuses the call (money fails closed)', async () => {
  const { llmFetch } = await fresh();
  const { fetchImpl, calls } = recorder(chatAnswer());
  const realDb = globalThis.__db;
  globalThis.__db = (text, params) => {
    if (/with want as \(/.test(text)) throw Object.assign(new Error('connection reset'), { code: '08006' });
    return realDb(text, params);
  };
  try {
    await assert.rejects(() => llmFetch({ cfg: CFG, body: { messages: [] }, fetchImpl }), (e) => e.code === 'BILLING_UNAVAILABLE' && e.status === 503);
    assert.equal(calls.length, 0);
  } finally {
    globalThis.__db = realDb;
  }
});

await check('the estimate held grows with what the answer may cost', async () => {
  const { estimateCostUsd } = await fresh();
  const small = estimateCostUsd('nobody/knows', { messages: [{ role: 'user', content: 'hi' }], max_tokens: 100 });
  const big = estimateCostUsd('nobody/knows', { messages: [{ role: 'user', content: 'hi' }], max_tokens: 8000 });
  assert.ok(small > 0 && big > small * 10, `${small} → ${big}`);
  const picture = estimateCostUsd('nobody/knows', { messages: [{ role: 'user', content: [{ type: 'image_url', image_url: { url: 'data:image/png;base64,' + 'A'.repeat(2_000_000) } }] }], max_tokens: 100 });
  assert.ok(picture < 0.05, 'a picture counts as about 1,500 tokens, not as its base64');
});

await check('/api/llm passes on only what the screens use, and never a stream', async () => {
  const { allowedBody } = await import('../api/llm.js');
  for (const k of ['stream', 'models', 'provider', 'plugins', 'transforms', 'route']) {
    assert.ok(allowedBody({ messages: [], [k]: k === 'stream' ? true : ['x'] }).error, k);
  }
  const ok = allowedBody({ messages: [{ role: 'user', content: 'x' }], max_tokens: 100000, tools: [{ type: 'function', function: { name: 'f' } }], temperature: 0.3, model: 'whatever', foo: 1 });
  assert.equal(ok.body.max_tokens, 8192, 'capped');
  assert.deepEqual(Object.keys(ok.body).sort(), ['max_tokens', 'messages', 'temperature', 'tools']);
  assert.ok(allowedBody({ messages: [{ role: 'developer', content: 'x' }] }).error, 'an unknown role is refused');
});

await check('no platform key, or no model → refused before anything is sent', async () => {
  const { fetchImpl, calls } = recorder(chatAnswer());
  platformRow = { ...platformRow, openrouter_key: '' };
  let gw = await fresh();
  await assert.rejects(() => gw.llmFetch({ cfg: CFG, body: { messages: [] }, fetchImpl }), (e) => e.code === 'NO_PLATFORM_KEY');
  platformRow = { ...platformRow, openrouter_key: seal('sk-or-v1-PLATFORM') };
  gw = await fresh();
  await assert.rejects(() => gw.llmFetch({ cfg: { ...CFG, model: '' }, body: { messages: [] }, fetchImpl }), (e) => e.code === 'NO_MODEL');
  assert.equal(calls.length, 0);
});

await check('an SDK-free caller with no org in meta is counted against the owner\'s organization', async () => {
  writes.length = 0;
  const { llmFetch } = await fresh();
  const { fetchImpl } = recorder(chatAnswer());
  await llmFetch({ cfg: { ...CFG, orgId: null }, body: { messages: [] }, meta: { ownerId: 'owner-1', source: 'jarvis', itemType: 'number', itemId: 'n1' }, fetchImpl });
  const [org, user] = writes[0].slice(-12);
  assert.equal(org, 'org-from-user');
  assert.equal(user, null, 'the owner paid; nobody in the browser set it off');
});

await check('web search: OpenRouter\'s web plugin on the organization\'s model, with the sources back', async () => {
  const { webSearch } = await fresh();
  const { calls, fetchImpl } = recorder({ json: { model: 'x', choices: [{ finish_reason: 'stop', message: { content: 'Open 9 to 5.',
    annotations: [{ type: 'url_citation', url_citation: { url: 'https://shop.example/hours', title: 'Hours' } }] } }], usage: { cost: 0.006 } } });
  const out = await webSearch({ cfg: CFG, query: 'shop hours', fetchImpl });
  assert.deepEqual(calls[0].body.plugins, [{ id: 'web', max_results: 5 }]);
  assert.equal(calls[0].body.model, CFG.model);
  assert.equal(out.answer, 'Open 9 to 5.');
  assert.deepEqual(out.sources, [{ url: 'https://shop.example/hours', title: 'Hours' }]);
});

await check('the model list carries what the picker shows: prices, date, a plain description, the end date', async () => {
  const { openRouterModels } = await fresh();
  const { fetchImpl } = recorder({ json: { data: [{ id: 'openai/gpt-x', name: 'OpenAI: GPT X', created: 1790000000, context_length: 400000,
    description: 'The **same** model as [GPT Y](https://openrouter.ai/openai/gpt-y),\n served faster.', expiration_date: '2026-12-31',
    pricing: { prompt: '0.00000125', completion: '0.00001' }, supported_parameters: ['tools'], architecture: { input_modalities: ['text', 'image'] } },
    { id: 'openrouter/auto', name: 'Auto Router', pricing: { prompt: '-1', completion: '-1' } }] } });
  const list = await openRouterModels({ fetchImpl });
  const m = list.find((x) => x.id === 'openai/gpt-x');
  const auto = list.find((x) => x.id === 'openrouter/auto');
  assert.equal(m.about, 'The same model as GPT Y, served faster.');
  assert.deepEqual([m.created, m.expires, m.inputPerM, m.outputPerM, m.tools, m.images], [1790000000, '2026-12-31', 1.25, 10, true, true]);
  assert.deepEqual([auto.inputPerM, auto.outputPerM, auto.expires], [null, null, null], 'a router priced per request has no per-token price');
});

await check('chatUsage and replyText read OpenRouter\'s answer, and tolerate junk', async () => {
  assert.deepEqual(chatUsage({ prompt_tokens: 5, completion_tokens: 2, prompt_tokens_details: { cached_tokens: 3, cache_write_tokens: 1 }, cost: 0.5 }),
    { input: 5, output: 2, read: 3, write: 1, cost: 0.5 });
  assert.deepEqual(chatUsage({ prompt_tokens: -4, completion_tokens: 'x' }), { input: 0, output: 0, read: 0, write: 0, cost: null });
  assert.equal(replyText({ choices: [{ message: { content: [{ type: 'text', text: 'a' }, { type: 'text', text: 'b' }] } }] }), 'ab');
  assert.equal(replyText({}), '');
});

/* ── settings ── */

await check('settings: on 8Legs tokens, the organization\'s own model wins over the default', async () => {
  settingsRow = { assistant_language: 'he', language_chosen: true, org_id: 'org-9', source: 'platform', platform_enabled: true,
                  platform_model: 'openai/gpt-4o-mini', platform_ready: true, key_provider: null, key_model: '' };
  const s = await getUserSettings('u9');
  assert.equal(s.provider, 'openrouter');
  assert.equal(s.api_key, '');
  assert.equal(s.model, 'openai/gpt-4o-mini');
  const cfg = resolveApiConfig(s, { apiConfig: { provider: 'claude', apiKey: 'sk-ant-AGENT' } });
  assert.deepEqual(cfg, { provider: 'openrouter', source: 'platform', apiKey: '', model: 'openai/gpt-4o-mini', defaultModel: 'openai/gpt-4o-mini', ollamaHost: '', ready: true, orgId: 'org-9' },
    'an agent\'s own stored key never comes back into play');
  assert.equal(configUsable(cfg), true);
});

await check('settings: on an own key, its provider and model; the key itself never reaches a config', async () => {
  settingsRow = { ...settingsRow, source: 'anthropic', key_provider: 'anthropic', key_model: 'claude-sonnet-5-5' };
  const s = await getUserSettings('u9');
  const cfg = resolveApiConfig(s);
  assert.deepEqual([cfg.provider, cfg.model, cfg.apiKey, configUsable(cfg)], ['anthropic', 'claude-sonnet-5-5', '', true]);
  settingsRow = { ...settingsRow, key_provider: 'openai' };
  assert.equal(configUsable(resolveApiConfig(await getUserSettings('u9'))), false, 'a key of the other provider is not this source');
});

await check('settings: not chosen, tokens not turned on, no model or no platform key → not usable', async () => {
  for (const patch of [{ source: null }, { source: 'platform', platform_enabled: false }, { source: 'platform', platform_model: '' },
                       { source: 'platform', platform_ready: false }]) {
    settingsRow = { assistant_language: 'en', language_chosen: true, org_id: 'org-9', source: 'platform', platform_enabled: true,
                    platform_model: 'x/y', platform_ready: true, key_provider: null, key_model: '', ...patch };
    assert.equal(configUsable(resolveApiConfig(await getUserSettings('u9'))), false, JSON.stringify(patch));
  }
});

await check('settings: someone with no settings at all still resolves, unusable', async () => {
  const cfg = resolveApiConfig(null);
  assert.equal(cfg.provider, 'none');
  assert.equal(configUsable(cfg), false);
});

await check('pingConfig asks OpenRouter about the platform key', async () => {
  const { pingConfig } = await fresh();
  const { calls, fetchImpl } = recorder({ json: { data: { label: 'x', limit: 50, limit_remaining: 49, usage_monthly: 1 } } });
  const r = await pingConfig(CFG, { fetchImpl });
  assert.equal(r.ok, true);
  assert.equal(calls[0].url, 'https://openrouter.ai/api/v1/key');
  assert.equal(calls[0].headers.Authorization, 'Bearer sk-or-v1-PLATFORM');
});

await check('a question whose vector is slow to come is sent again beside it, and every try is counted', async () => {
  const { embedTexts } = await fresh();
  writes.length = 0;
  const vec = new Array(1024).fill(0.5);
  const sent = [];
  const fetchImpl = (url, opts) => {
    sent.push({ url, body: JSON.parse(opts.body), signal: opts.signal });
    if (sent.length === 1) return new Promise((_, no) => opts.signal.addEventListener('abort', () => no(opts.signal.reason)));   // hangs
    return Promise.resolve({ ok: true, status: 200, json: async () => ({ data: [{ index: 0, embedding: vec }], usage: { prompt_tokens: 8, cost: 0.00000008 } }) });
  };
  const waiting = [];
  const out = await embedTexts({ cfg: CFG, texts: ['זה יקר?'], meta: { source: 'knowledge' }, fetchImpl, backups: [20, 5000], later: (p) => waiting.push(p) });
  assert.equal(out.vectors[0].length, 1024);
  assert.equal(out.sent, 2);
  assert.equal(sent.length, 2);
  assert.equal(sent[0].signal.aborted, true, 'the one that hung is dropped');
  assert.deepEqual(sent[0].body.provider, { zdr: true });
  assert.deepEqual(sent[1].body.provider, { sort: 'latency', zdr: true }, 'data retention stays off on every try');
  assert.equal(waiting.length, 1, 'the vectors do not wait for the call to be written down');
  await Promise.all(waiting);
  assert.equal(writes.length, 1);
  assert.ok(writes[0].includes(16) && writes[0].includes(0.00000016), 'both tries are counted');
});

await check('a document\'s vectors are asked for once, and written down before they are returned', async () => {
  const { embedTexts } = await fresh();
  writes.length = 0;
  let calls = 0;
  const fetchImpl = async () => { calls += 1; return { ok: true, status: 200, json: async () => ({ data: [{ index: 0, embedding: new Array(1024).fill(0.1) }], usage: { prompt_tokens: 5, cost: 0.00000005 } }) }; };
  await embedTexts({ cfg: CFG, texts: ['א'], fetchImpl });
  assert.equal(calls, 1);
  assert.equal(writes.length, 1);
  await assert.rejects(() => embedTexts({ cfg: CFG, texts: ['א'], fetchImpl: async () => ({ ok: false, status: 503, json: async () => ({}) }) }), (e) => e.code === 'EMBED_FAILED' && e.status === 503);
});

console.log(`${process.exitCode ? '✗' : '✓'} llm-probe: ${passed} checks passed`);

/**
 * Open sign-up and an organization's own model key.
 *
 * What this holds to:
 *  - anyone can sign up with a username, a password and a phone, and gets an
 *    organization of their own as its admin, with no invitation code;
 *  - that organization reaches no model until its admin chooses: no model
 *    source, the platform's tokens off;
 *  - on its own key, a call goes to Anthropic or OpenAI with that key, never
 *    to OpenRouter, nobody is charged, and the answer comes back in the
 *    chat-completions shape every caller reads;
 *  - the translation to Anthropic's Messages API keeps system prompts, tools,
 *    tool calls and results, pictures and JSON schemas, and only asks for what
 *    the current models accept;
 *  - the email to buy tokens names the organization and goes to the platform admin.
 *
 *   node --import ./probes/stub-db.mjs probes/signup-probe.mjs
 */
import assert from 'node:assert/strict';

const ROOT = new URL('..', import.meta.url).pathname.replace(/\/$/, '');
process.env.JWT_SECRET = 'signup-probe-secret';

let passed = 0;
const check = async (name, fn) => {
  try { await fn(); passed++; } catch (err) { console.error(`✗ ${name}\n  ${err.stack || err.message}`); process.exitCode = 1; }
};

/* ── the database: a recorder that answers what these paths read ── */
const seen = [];
const users = new Map();     // username -> id
let route = { model_source: null, platform_enabled: false, provider: null, api_key: null, default_model: null };
let signupsFromIp = 0;
globalThis.__db = (text, params) => {
  const q = text.replace(/\s+/g, ' ').trim();
  seen.push({ q, params });
  if (/^select id from users where username = /.test(q)) return users.has(params[0]) ? [{ id: users.get(params[0]) }] : [];
  if (/^insert into users/.test(q)) { users.set(params[1], params[0]); return []; }
  if (/^insert into auth_throttle/.test(q) && String(params[0]).startsWith('rl:signup-ip:')) {
    signupsFromIp++;
    return [{ fails: signupsFromIp, locked_until: signupsFromIp > 5 ? new Date(Date.now() + 60_000).toISOString() : null }];
  }
  if (/left join org_model_keys k on k.org_id = o.id/.test(q) && /where o.id = /.test(q)) return [route];
  if (/with want as \(/.test(q)) {
    /* An own-key call holds only on the item's and member's limits; none are set here. */
    return [{ wanted: [], held: [] }];
  }
  return [];
};

const { seal } = await import(`${ROOT}/api/_connections.js`);

async function call(file, method, { body, headers = {} } = {}) {
  const { default: handler } = await import(`${ROOT}/api/${file}`);
  const res = { statusCode: 200, payload: undefined,
    status(c) { this.statusCode = c; return this; }, json(v) { this.payload = v; return this; }, setHeader() {}, end() { return this; } };
  await handler({ method, query: {}, body, headers: { host: 'platform.test', 'x-real-ip': '10.1.1.1', ...headers } }, res);
  return res;
}

/* ── sign-up ─────────────────────────────────────────────────────────────── */

await check('anyone signs up with a username, password and phone, no invitation code', async () => {
  seen.length = 0;
  const r = await call('auth/register.js', 'POST', { body: { username: 'dana', password: 'long-enough-1', phone: '050-1234567', orgName: 'Dana Bakery' } });
  assert.equal(r.statusCode, 201, JSON.stringify(r.payload));
  assert.ok(r.payload.token, 'signed in at once');
  const org = seen.find((s) => /^insert into organizations/.test(s.q));
  assert.ok(org && org.params[1] === 'Dana Bakery', 'the organization is named as asked');
  assert.ok(/signed_up, kind\) values \(\?, \?, null, true, \?\)/.test(org.q), 'and marked as signed up on its own');
  assert.equal(org.params[2], 'organization', 'a sign-up that does not say is an organization');
  const person = seen.find((s) => /^insert into users/.test(s.q));
  assert.ok(/'admin', 'edit'\)/.test(person.q), 'the person signing up is its admin');
  assert.equal(person.params[3], '050-1234567');
});

await check('a new organization reaches no model until its admin chooses: no source, the platform\'s tokens off', async () => {
  const billing = seen.find((s) => /^insert into org_billing/.test(s.q));
  assert.ok(billing, 'its billing row is written with the organization');
  assert.ok(/values \(\?, null, false\)/.test(billing.q), billing.q);
  assert.ok(!seen.some((s) => /balance|org_topups|invite/.test(s.q)), 'no balance, no top-up, no invitation code anywhere');
});

await check('a name with no organization name names the organization after the person', async () => {
  seen.length = 0;
  const r = await call('auth/register.js', 'POST', { body: { username: 'yossi', password: 'long-enough-1', phone: '+972501234567' } });
  assert.equal(r.statusCode, 201);
  assert.equal(seen.find((s) => /^insert into organizations/.test(s.q)).params[1], 'yossi');
});

await check('a personal account is one person: its organization is personal and named after them', async () => {
  seen.length = 0;
  const r = await call('auth/register.js', 'POST', { body: { kind: 'personal', username: 'noa', password: 'long-enough-1', phone: '050-7654321', orgName: 'Ignored Ltd' } });
  assert.equal(r.statusCode, 201, JSON.stringify(r.payload));
  const org = seen.find((s) => /^insert into organizations/.test(s.q));
  assert.equal(org.params[1], 'noa', 'named after the person, whatever else was sent');
  assert.equal(org.params[2], 'personal');
  assert.ok(/'admin', 'edit'\)/.test(seen.find((s) => /^insert into users/.test(s.q)).q), 'its person is its admin');
  assert.ok(/values \(\?, null, false\)/.test(seen.find((s) => /^insert into org_billing/.test(s.q)).q), 'and it reaches no model until they choose');
});

await check('an organization asked for by name must have one; an unknown kind is refused', async () => {
  seen.length = 0;
  const noName = await call('auth/register.js', 'POST', { body: { kind: 'organization', username: 'orgless', password: 'long-enough-1', phone: '0501234567', orgName: '   ' } });
  assert.equal(noName.statusCode, 400);
  assert.equal((await call('auth/register.js', 'POST', { body: { kind: 'team', username: 'odd', password: 'long-enough-1', phone: '0501234567' } })).statusCode, 400);
  assert.ok(!seen.some((s) => /^insert into organizations/.test(s.q)), 'nothing was made');
  const named = await call('auth/register.js', 'POST', { body: { kind: 'organization', username: 'avi', password: 'long-enough-1', phone: '0501234567', orgName: 'Avi Clinic' } });
  assert.equal(named.statusCode, 201);
  const org = seen.find((s) => /^insert into organizations/.test(s.q));
  assert.deepEqual([org.params[1], org.params[2]], ['Avi Clinic', 'organization']);
});

await check('sign-up refuses a taken name, a short password and something that is no phone number', async () => {
  assert.equal((await call('auth/register.js', 'POST', { body: { username: 'dana', password: 'long-enough-1', phone: '0501234567' } })).statusCode, 409);
  assert.equal((await call('auth/register.js', 'POST', { body: { username: 'new1', password: 'short', phone: '0501234567' } })).statusCode, 400);
  assert.equal((await call('auth/register.js', 'POST', { body: { username: 'new2', password: 'long-enough-1', phone: 'call me' } })).statusCode, 400);
  assert.equal((await call('auth/register.js', 'POST', { body: { username: 'new3', password: 'long-enough-1' } })).statusCode, 400);
});

await check('one address cannot make organizations without end', async () => {
  let last;
  for (let i = 0; i < 6; i++) last = await call('auth/register.js', 'POST', { body: { username: `bulk${i}`, password: 'long-enough-1', phone: '0501234567' } });
  assert.equal(last.statusCode, 429);
});

await check('the invitation code is gone: its endpoints and module no longer exist', async () => {
  const fs = await import('node:fs');
  for (const f of ['api/auth/invite-check.js', 'api/_invites.js', 'api/admin/invite-codes.js']) assert.ok(!fs.existsSync(`${ROOT}/${f}`), f);
});

/* ── the translation to Anthropic ───────────────────────────────────────── */

const P = await import(`${ROOT}/api/_providers.js`);

await check('to Anthropic: system prompts, tools, tool calls and results, pictures, a schema', async () => {
  const req = P.toAnthropic({
    max_tokens: 300,
    temperature: 0.2,
    messages: [
      { role: 'system', content: 'You are Maya.' },
      { role: 'assistant', content: 'Hi! How can I help?' },
      { role: 'user', content: [{ type: 'text', text: 'What is this?' }, { type: 'image_url', image_url: { url: 'data:image/png;base64,AAAA' } }] },
      { role: 'assistant', content: '', tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'lookup', arguments: '{"q":"cake"}' } }] },
      { role: 'tool', tool_call_id: 'call_1', content: 'a cake' },
      { role: 'user', content: 'thanks' },
    ],
    tools: [{ type: 'function', function: { name: 'lookup', description: 'Look up', parameters: { type: 'object', properties: { q: { type: 'string' } } } } }],
    tool_choice: 'required',
    response_format: { type: 'json_schema', json_schema: { name: 'x', schema: { type: 'object', properties: {}, additionalProperties: false } } },
  }, 'claude-sonnet-5-5');
  assert.equal(req.model, 'claude-sonnet-5-5');
  assert.equal(req.system[0].text, 'You are Maya.');
  assert.ok(req.system.some((b) => /You opened this conversation with: Hi!/.test(b.text)), 'a greeting that came first becomes context');
  assert.equal(req.messages[0].role, 'user', 'the conversation opens with the person');
  assert.deepEqual(req.messages[0].content[1], { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'AAAA' } });
  assert.deepEqual(req.messages[1].content[0], { type: 'tool_use', id: 'call_1', name: 'lookup', input: { q: 'cake' } });
  assert.deepEqual(req.messages[2].content[0], { type: 'tool_result', tool_use_id: 'call_1', content: 'a cake' });
  assert.equal(req.messages[2].content[1].text, 'thanks', 'the result and the next words travel in one turn');
  assert.deepEqual(req.tools[0], { name: 'lookup', description: 'Look up', input_schema: { type: 'object', properties: { q: { type: 'string' } } } });
  assert.deepEqual(req.tool_choice, { type: 'auto' }, 'forcing a tool is refused by the current models, so it asks instead');
  assert.deepEqual(req.output_config, { format: { type: 'json_schema', schema: { type: 'object', properties: {}, additionalProperties: false } } });
  assert.equal(req.temperature, undefined, 'sampling parameters are refused by the current models');
  assert.ok(req.max_tokens >= 8192, 'room to think before answering');
  assert.deepEqual(req.cache_control, { type: 'ephemeral' }, 'the stable start is cached');
  assert.deepEqual([req.betas, req.fallbacks], [['server-side-fallback-2026-07-01'], 'default'], 'a refusal falls back to another model');
});

await check('to Anthropic: tool history with no tools defined travels as text; an older model gets no fallback', async () => {
  const req = P.toAnthropic({ messages: [
    { role: 'user', content: 'x' },
    { role: 'assistant', content: null, tool_calls: [{ id: 'c', function: { name: 'f', arguments: '{}' } }] },
    { role: 'tool', tool_call_id: 'c', content: 'out' },
  ] }, 'claude-haiku-4-5');
  assert.ok(!JSON.stringify(req.messages).includes('tool_use'));
  assert.equal(req.fallbacks, undefined);
  assert.equal(req.tools, undefined);
});

await check('web search on a Claude key uses Anthropic\'s own search tool', async () => {
  const req = P.toAnthropic({ messages: [{ role: 'user', content: 'hours?' }], plugins: [{ id: 'web', max_results: 5 }] }, 'claude-opus-5-5');
  assert.deepEqual(req.tools, [{ type: 'web_search_20260209', name: 'web_search', max_uses: 5 }]);
});

await check('from Anthropic: text, tool calls, citations and usage in the chat-completions shape', async () => {
  const data = P.fromAnthropic({
    id: 'msg_1', model: 'claude-sonnet-5-5', stop_reason: 'tool_use',
    content: [
      { type: 'thinking', thinking: '', signature: 'x' },
      { type: 'text', text: 'Open 9 to 5.', citations: [{ type: 'web_search_result_location', url: 'https://shop.example', title: 'Shop' }] },
      { type: 'tool_use', id: 'tu_1', name: 'lookup', input: { q: 'x' } },
    ],
    usage: { input_tokens: 100, output_tokens: 20, cache_read_input_tokens: 900, cache_creation_input_tokens: 0 },
  });
  const m = data.choices[0].message;
  assert.equal(m.content, 'Open 9 to 5.');
  assert.deepEqual(m.tool_calls, [{ id: 'tu_1', type: 'function', function: { name: 'lookup', arguments: '{"q":"x"}' } }]);
  assert.deepEqual(m.annotations, [{ type: 'url_citation', url_citation: { url: 'https://shop.example', title: 'Shop' } }]);
  assert.equal(data.choices[0].finish_reason, 'tool_calls');
  assert.deepEqual([data.usage.prompt_tokens, data.usage.completion_tokens, data.usage.prompt_tokens_details.cached_tokens], [1000, 20, 900]);
});

await check('model ids: a provider\'s id priced from OpenRouter\'s catalog, and an old id translated', async () => {
  assert.equal(P.catalogIdOf('anthropic', 'claude-sonnet-5-5'), 'anthropic/claude-sonnet-5.5');
  assert.equal(P.catalogIdOf('anthropic', 'claude-opus-5'), 'anthropic/claude-opus-5');
  assert.equal(P.catalogIdOf('openai', 'gpt-4o'), 'openai/gpt-4o');
  assert.equal(P.providerIdOf('anthropic', 'anthropic/claude-sonnet-4.5'), 'claude-sonnet-4-5');
  assert.equal(P.providerIdOf('openai', 'anthropic/claude-sonnet-4.5'), '');
});

await check('to Anthropic: blank text, another provider\'s tool ids and a closing assistant turn do not reach the API', async () => {
  const req = P.toAnthropic({
    messages: [
      { role: 'user', content: 'hi' },
      { role: 'assistant', content: '   ', tool_calls: [{ id: 'functions.lookup:0', function: { name: 'lookup', arguments: '{}' } }] },
      { role: 'tool', tool_call_id: 'functions.lookup:0', content: 'ok' },
      { role: 'user', content: [{ type: 'text', text: '  ' }] },
      { role: 'assistant', content: 'Done.' },
    ],
    tools: [{ type: 'function', function: { name: 'lookup', parameters: { type: 'object', properties: {} } } }],
  }, 'claude-sonnet-5-5');
  const all = JSON.stringify(req.messages);
  assert.ok(!/"text":"\s*"/.test(all), 'no blank text block');
  assert.equal(req.messages[1].content[0].id, 'functions_lookup_0');
  assert.equal(req.messages[2].content[0].tool_use_id, 'functions_lookup_0', 'the result keeps pointing at its call');
  assert.equal(req.messages[req.messages.length - 1].role, 'user', 'it ends with the person');
});

await check('a provider\'s error never carries the key, even masked', async () => {
  const { fetchImpl } = fakeFetch(() => ({ status: 401, json: { error: { message: 'Incorrect API key provided: sk-proj-****abcd. You can find your API key at https://platform.openai.com.' } } }));
  const r = await P.openaiChat({ key: 'sk-proj-REAL', body: { model: 'gpt-4o', messages: [] }, fetchImpl });
  assert.equal(r.ok, false);
  assert.ok(!/sk-/.test(r.data.error.message), r.data.error.message);
});

await check('a call that belongs to no organization reaches nothing', async () => {
  const { orgRoute } = await import(`${ROOT}/api/_llm.js?probe=noorg`);
  const r = await orgRoute(null);
  assert.equal(r.source, null);
  assert.equal(r.platformEnabled, false);
});

/* ── a call on an organization's own key ───────────────────────────────── */

function fakeFetch(answer) {
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    const headers = init.headers && typeof init.headers.entries === 'function' ? Object.fromEntries(init.headers.entries())
      : Object.fromEntries(Object.entries(init.headers || {}).map(([k, v]) => [k.toLowerCase(), v]));
    calls.push({ url: String(url), headers, body: init.body ? JSON.parse(init.body) : null });
    const { status = 200, json } = answer(String(url));
    return new Response(JSON.stringify(json), { status, headers: { 'content-type': 'application/json', 'request-id': 'req_1' } });
  };
  return { calls, fetchImpl };
}

let n = 0;
const fresh = () => import(`${ROOT}/api/_llm.js?probe=${++n}`);

await check('on a Claude key the call goes to Anthropic with that key, and comes back as chat-completions', async () => {
  seen.length = 0;
  route = { model_source: 'anthropic', platform_enabled: false, provider: 'anthropic', api_key: seal('sk-ant-ORG'), default_model: 'claude-sonnet-5-5' };
  const { llmFetch } = await fresh();
  const { calls, fetchImpl } = fakeFetch(() => ({ json: { id: 'msg_1', type: 'message', role: 'assistant', model: 'claude-sonnet-5-5', stop_reason: 'end_turn',
    content: [{ type: 'text', text: 'Shalom' }], usage: { input_tokens: 10, output_tokens: 3 } } }));
  const cfg = { provider: 'anthropic', source: 'anthropic', model: 'claude-sonnet-5-5', ready: true, orgId: 'org-own' };
  const out = await llmFetch({ cfg, body: { messages: [{ role: 'user', content: 'hi' }] }, meta: { userId: 'u1', source: 'test-chat' }, fetchImpl });
  const sent = calls.filter((c) => !c.url.includes('openrouter.ai'));
  assert.equal(out.ok, true, JSON.stringify(out.data));
  assert.equal(out.data.choices[0].message.content, 'Shalom');
  assert.ok(sent[0].url.startsWith('https://api.anthropic.com/v1/messages'), sent[0].url);
  assert.equal(sent[0].headers.authorization, 'Bearer sk-ant-ORG', 'the organization\'s key, as the official SDK sends it');
  assert.equal(sent[0].headers['anthropic-beta'], 'server-side-fallback-2026-07-01');
  assert.equal(sent[0].body.fallbacks, 'default');
  assert.equal(sent[0].body.betas, undefined, 'the beta travels as a header, not in the body');
  assert.ok(!calls.some((c) => c.url.includes('openrouter') && (c.url.includes('/chat/') || c.headers.authorization)),
    'never through the platform\'s key (only OpenRouter\'s public price list may be read, to estimate the cost)');
  const row = seen.find((s) => /insert into llm_usage/.test(s.q));
  assert.ok(row, 'the call is written down');
  assert.ok(row.params.includes('anthropic'), 'as made on the organization\'s own Anthropic key');
  assert.ok(row.params.includes(true), 'and charged nothing (own)');
});

await check('on an OpenAI key the request goes to OpenAI as it is, less what only OpenRouter takes', async () => {
  route = { model_source: 'openai', platform_enabled: false, provider: 'openai', api_key: seal('sk-proj-ORG'), default_model: 'gpt-4o' };
  const { llmFetch } = await fresh();
  const { calls, fetchImpl } = fakeFetch(() => ({ json: { id: 'c1', model: 'gpt-4o', choices: [{ message: { role: 'assistant', content: 'hey' }, finish_reason: 'stop' }],
    usage: { prompt_tokens: 5, completion_tokens: 1 } } }));
  const cfg = { provider: 'openai', source: 'openai', model: 'gpt-4o', ready: true, orgId: 'org-own' };
  const out = await llmFetch({ cfg, body: { messages: [{ role: 'user', content: [{ type: 'text', text: 'hi', cache_control: { type: 'ephemeral' } }] }], max_tokens: 50 }, fetchImpl });
  const sent = calls.filter((c) => !c.url.includes('openrouter.ai'));
  assert.equal(out.ok, true);
  assert.equal(sent[0].url, 'https://api.openai.com/v1/chat/completions');
  assert.equal(sent[0].headers.authorization, 'Bearer sk-proj-ORG');
  assert.equal(sent[0].body.usage, undefined);
  assert.equal(sent[0].body.max_completion_tokens, 50);
  assert.equal(sent[0].body.messages[0].content[0].cache_control, undefined);
});

await check('a model the key does not reach runs on the organization\'s default', async () => {
  route = { model_source: 'openai', platform_enabled: false, provider: 'openai', api_key: seal('sk-proj-ORG'), default_model: 'gpt-4o' };
  const { llmFetch } = await fresh();
  const { calls, fetchImpl } = fakeFetch((url) => url.endsWith('/models')
    ? { json: { data: [{ id: 'gpt-4o', created: 1 }, { id: 'gpt-4o-mini', created: 2 }] } }
    : { json: { model: 'gpt-4o', choices: [{ message: { content: 'ok' } }], usage: {} } });
  await llmFetch({ cfg: { provider: 'openai', source: 'openai', model: 'gpt-imaginary', ready: true, orgId: 'org-own' }, body: { messages: [] }, fetchImpl });
  assert.equal(calls.find((c) => c.url.endsWith('/chat/completions')).body.model, 'gpt-4o');
});

await check('an OpenAI key that is refused says so in OpenAI\'s words', async () => {
  const { fetchImpl } = fakeFetch(() => ({ status: 401, json: { error: { message: 'Incorrect API key provided' } } }));
  const r = await P.checkKey({ provider: 'openai', key: 'sk-bad', fetchImpl });
  assert.equal(r.ok, false);
  assert.match(r.why, /did not accept/);
});

/* ── buying tokens ──────────────────────────────────────────────────────── */

await check('the email to buy tokens goes to the platform admin and names the organization', async () => {
  const { tokenEmail, TOKENS_EMAIL } = await import(`${ROOT}/api/org/models.js`);
  assert.equal(TOKENS_EMAIL, 'oribasson25@gmail.com');
  const he = tokenEmail({ lang: 'he', orgId: 'org-1', orgName: 'מאפיית דנה', username: 'dana', phone: '050-1234567', amount: 50, note: '' });
  assert.ok(he.startsWith('mailto:oribasson25@gmail.com?subject='));
  const body = decodeURIComponent(he.split('&body=')[1]);
  for (const part of ['מאפיית דנה', 'org-1', 'dana', '050-1234567', '$50']) assert.ok(body.includes(part), part);
  const en = decodeURIComponent(tokenEmail({ lang: 'en', orgId: 'o', orgName: 'Shop', username: 'u', phone: 'p', amount: null }).split('subject=')[1]);
  assert.ok(en.startsWith('Token purchase request: Shop'));
});

console.log(`${process.exitCode ? '✗' : '✓'} signup-probe: ${passed} checks passed`);

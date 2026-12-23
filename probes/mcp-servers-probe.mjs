/**
 * The organization's MCP servers (api/_mcpServers.js, api/_mcpClient.js,
 * api/org/mcp-servers.js, api/org/mcp-oauth.js, api/agents/[id]/mcp.js): other
 * servers' tools, connected once, that AI Agents, automations, cron jobs and
 * apps use.
 *
 *   - every member reads the list; only the organization's admin connects,
 *     changes and removes; another organization reaches none of it;
 *   - a header's value, a sign-in's tokens and a client secret are sealed in
 *     the database and never come back out; what a tool answers has them,
 *     and the organization's secret variables, masked;
 *   - a value left empty keeps the one it had, only on the same site;
 *   - Streamable HTTP and the older HTTP+SSE both work, tools are read past
 *     the first page, and a server that is down or refuses the key says so;
 *   - OAuth: the server's sign-in is found, the platform registers itself,
 *     PKCE and a nonce cookie guard the way back, and a refused token is
 *     renewed once;
 *   - an AI Agent gets the tools of the servers it was given, less those
 *     left out, as server__tool, and runs them in a turn; its test chat too;
 *   - the automation step runs a tool with {{ }} values in its JSON.
 *
 * Run: node --import ./probes/stub-db.mjs probes/mcp-servers-probe.mjs
 */
import assert from 'node:assert/strict';
import { startFakeMcp } from './fake-mcp-server.mjs';

const ROOT = new URL('..', import.meta.url).pathname.replace(/\/$/, '');
process.env.JWT_SECRET = 'mcp-servers-probe-secret';
process.env.APP_URL = 'https://platform.test';

let failed = 0;
let passed = 0;
const check = async (label, fn) => {
  try { await fn(); passed++; console.log(`✓ ${label}`); } catch (err) { failed++; console.log(`✗ ${label}\n    ${err.stack || err.message}`); }
};

const { signJWT } = await import(`${ROOT}/api/_auth.js`);
const { encryptSecret, decryptSecret } = await import(`${ROOT}/api/_connections.js`);
const { netGuardTesting } = await import(`${ROOT}/api/_netGuard.js`);
const { accessStub } = await import('./access-stub.mjs');
const servers = await import(`${ROOT}/api/_mcpServers.js`);
const client = await import(`${ROOT}/api/_mcpClient.js`);
const { CONNECTED_RUNNERS } = await import(`${ROOT}/api/_automationConnected.js`);
const { checkAutomation } = await import(`${ROOT}/api/_automationSpec.js`);
const { fillConfig } = await import(`${ROOT}/api/_automationSteps.js`);
const { changesTheWorld } = await import(`${ROOT}/api/_automationEngine.js`);

/* The fake server listens on 127.0.0.1: let the platform's network guard through, as only probes may. */
netGuardTesting.allowPrivate = true;
const KEY = 'sekret-key-123';
const TOKEN = 'access-token-abc';
const fake = await startFakeMcp({ key: KEY, token: TOKEN });

/* ── an in-memory platform ──────────────────────────────────────────────── */
const AG = '11111111-1111-4111-8111-111111111111';
const db = {
  users: {
    a: { org: 'o1', role: 'admin', access: 'edit', username: 'acme-admin' },
    e: { org: 'o1', role: 'member', access: 'edit', username: 'editor' },
    v: { org: 'o1', role: 'member', access: 'view', username: 'viewer' },
    x: { org: 'o2', role: 'admin', access: 'edit', username: 'stranger' },
  },
  agents: new Map([[AG, { org: 'o1', user: 'a', data: { name: 'Sales', basePrompt: 'I am Sales.' } }]]),
  vars: [{ org_id: 'o1', name: 'FAKE_KEY', secret: true, value: encryptSecret(KEY) }],
  mcp: [],
  errors: [],
};
const access = accessStub({
  strict: true,
  users: db.users,
  item: (kind, id) => (kind === 'agent' && db.agents.has(id) ? { org: db.agents.get(id).org, user: db.agents.get(id).user } : null),
});
const JSON_COLS = new Set(['auth', 'tools', 'info']);
const literal = (v) => {
  const t = v.replace(/::jsonb$/, '').trim();
  if (t === 'null') return null;
  if (t === 'now()') return new Date().toISOString();
  if (/^'.*'$/.test(t)) { const s = t.slice(1, -1); return /^[[{]/.test(s) ? JSON.parse(s) : s; }
  throw new Error(`literal? ${v}`);
};
const rowsOf = (org) => db.mcp.filter((s) => s.org_id === org);
const withName = (s) => ({ ...s, updated_by_name: s.updated_by ? (db.users[s.updated_by] || {}).username || null : null });

globalThis.__db = (text, p) => {
  const t = text.replace(/\s+/g, ' ').trim();
  const known = access(t, p);
  if (known !== undefined) return known;
  if (t.startsWith('select name, secret, value from org_variables where org_id')) return db.vars.filter((v) => v.org_id === p[0]);
  if (t.startsWith('select v.name, v.secret, v.value from org_variables v join agents a')) {
    const ag = db.agents.get(p[0]);
    return ag ? db.vars.filter((v) => v.org_id === ag.org) : [];
  }
  if (t.startsWith('select id, data from org_tools where org_id') || t.startsWith('select t.id, t.data from org_tools')) return [];
  if (t.startsWith('insert into error_log')) { db.errors.push(p); return []; }
  /* the model, for a turn: the platform's, ready */
  if (/select \* from platform_billing/.test(t)) return [{ openrouter_key: encryptSecret('sk-or-v1-PLATFORM'), default_model: 'anthropic/claude-haiku-5.5', monthly_ceiling_usd: '50' }];
  if (/left join org_model_keys k on k.org_id = o.id/.test(t)) return [{ model_source: 'platform', platform_enabled: true, provider: null, api_key: null, default_model: null }];
  if (/with want as \(/.test(t)) return [{ wanted: [{ scope: 'platform', key: '', amt: p[p.length - 1] }], held: ['platform'] }];
  if (/left join platform_billing p on p.id = true/.test(t)) {
    return [{ assistant_language: 'en', language_chosen: true, org_id: 'o1', source: 'platform', platform_enabled: true, platform_model: 'anthropic/claude-haiku-5.5', platform_ready: true, key_provider: null, key_model: '' }];
  }

  /* org_mcp_servers */
  if (t.startsWith('select s.*, u.username as updated_by_name from org_mcp_servers s left join users u on u.id = s.updated_by where s.org_id')) {
    return rowsOf(p[0]).sort((x, y) => x.name.toLowerCase().localeCompare(y.name.toLowerCase())).map(withName);
  }
  if (t.startsWith('select s.*, u.username as updated_by_name from org_mcp_servers s left join users u on u.id = s.updated_by where s.id')) {
    return db.mcp.filter((s) => s.id === p[0] && s.org_id === p[1]).map(withName);
  }
  if (t.startsWith('select s.*, null as updated_by_name from org_mcp_servers s join agents a on a.org_id = s.org_id where a.id')) {
    const ag = db.agents.get(p[0]);
    return ag ? rowsOf(ag.org).map((s) => ({ ...s, updated_by_name: null })) : [];
  }
  if (t.startsWith('select org_id from agents where id')) { const ag = db.agents.get(p[0]); return ag ? [{ org_id: ag.org }] : []; }
  if (t.startsWith('select slug from org_mcp_servers where org_id')) return rowsOf(p[0]).filter((s) => s.id !== p[1]).map((s) => ({ slug: s.slug }));
  if (t.startsWith('select id from org_mcp_servers where org_id = ? and lower(name) = lower(?) and id <> ?')) {
    return rowsOf(p[0]).filter((s) => s.name.toLowerCase() === String(p[1]).toLowerCase() && s.id !== p[2]).map((s) => ({ id: s.id }));
  }
  if (t.startsWith('select count(*)::int as n from org_mcp_servers')) return [{ n: rowsOf(p[0]).length }];
  if (t.startsWith('insert into org_mcp_servers')) {
    const [id, org_id, name, slug, url, transport, auth, sealed, enabled, created_by, updated_by] = p;
    db.mcp.push({ id, org_id, name, slug, url, transport, auth: JSON.parse(auth), sealed, enabled, created_by, updated_by,
      tools: [], info: {}, status: 'new', problem: null, checked_at: null, created_at: new Date().toISOString(), updated_at: new Date().toISOString() });
    return [];
  }
  if (t.startsWith('delete from org_mcp_servers')) {
    const i = db.mcp.findIndex((s) => s.id === p[0] && s.org_id === p[1]);
    return i < 0 ? [] : db.mcp.splice(i, 1).map((s) => ({ id: s.id }));
  }
  if (t.startsWith('update org_mcp_servers set')) {
    const m = t.match(/^update org_mcp_servers set (.*) where (id = \?(?: and org_id = \?)?)$/);
    if (!m) throw new Error('unrouted update: ' + t);
    let i = 0;
    const changes = {};
    for (const part of m[1].split(/,\s*(?=[a-z_]+ = )/)) {
      const [col, val] = part.split(/ = (.*)/s);
      if (val.trim().startsWith('?')) {
        const v = p[i++];
        changes[col.trim()] = JSON_COLS.has(col.trim()) ? JSON.parse(v) : v;
      } else changes[col.trim()] = literal(val);
    }
    const id = p[i++];
    const org = m[2].includes('org_id') ? p[i++] : null;
    const row = db.mcp.find((s) => s.id === id && (!org || s.org_id === org));
    if (row) Object.assign(row, changes);
    return [];
  }
  return [];
};

/* ── calling the routes ─────────────────────────────────────────────────── */
const tokenOf = (id) => `Bearer ${signJWT({ userId: id, username: db.users[id].username, tv: 0, exp: Math.floor(Date.now() / 1000) + 600 })}`;
async function call(file, method, { as, query = {}, body, cookie } = {}) {
  const { default: handler } = await import(`${ROOT}/api/${file}`);
  const res = { statusCode: 200, payload: undefined, headers: {}, location: null,
    status(c) { this.statusCode = c; return this; }, json(v) { this.payload = v; return this; },
    setHeader(k, v) { this.headers[k.toLowerCase()] = v; }, end() { return this; },
    redirect(c, url) { this.statusCode = c; this.location = url; return this; } };
  await handler({ method, query, body, headers: { authorization: as ? tokenOf(as) : '', host: 'platform.test', ...(cookie ? { cookie } : {}) } }, res);
  return res;
}
const route = 'org/mcp-servers.js';
const put = (as, server) => call(route, 'PUT', { as, body: { server } });
const op = (as, body) => call(route, 'POST', { as, body });
const list = async (as) => (await call(route, 'GET', { as })).payload;
const rowNamed = (name) => db.mcp.find((s) => s.name === name);

/* ── connecting one, and who may ────────────────────────────────────────── */
let fakeId;
await check('the admin connects a server: its tools are read past the first page, named for the model, their schemas tidied', async () => {
  const r = await put('a', { name: 'Fake', url: `${fake.base}/mcp` });
  assert.equal(r.statusCode, 200, JSON.stringify(r.payload));
  const s = r.payload.server;
  fakeId = s.id;
  assert.equal(s.status, 'ok', s.problem);
  assert.deepEqual(s.tools.map((t) => t.name), ['echo', 'add', 'fail', 'whoami']);
  assert.deepEqual(s.tools.map((t) => t.modelName), ['fake__echo', 'fake__add', 'fake__fail', 'fake__whoami']);
  assert.equal(s.tools[0].inputSchema.$schema, undefined, '$schema is left out');
  assert.equal(s.info.transport, 'http');
  assert.equal(s.info.serverName, 'fake');
});

await check('a member sees the list but may not connect, change or remove; another organization sees none of it', async () => {
  const l = await list('v');
  assert.equal(l.canEdit, false);
  assert.equal(l.servers.length, 1);
  assert.equal((await put('e', { name: 'Nope', url: `${fake.base}/mcp` })).statusCode, 403);
  assert.equal((await call(route, 'DELETE', { as: 'e', query: { id: fakeId } })).statusCode, 403);
  assert.equal((await op('e', { op: 'refresh', id: fakeId })).statusCode, 403);
  assert.deepEqual((await list('x')).servers, []);
  assert.equal((await op('x', { op: 'call', id: fakeId, tool: 'echo', arguments: { text: 'hi' } })).statusCode, 404);
  assert.equal(db.mcp.length, 1);
});

await check('two servers cannot share a name, and an address is checked', async () => {
  assert.equal((await put('a', { name: 'fake', url: `${fake.base}/mcp` })).statusCode, 409);
  assert.equal((await put('a', { name: 'Bad', url: 'ftp://example.com/mcp' })).statusCode, 400);
  assert.equal((await put('a', { name: 'Bad', url: 'https://user:pw@example.com/mcp' })).statusCode, 400);
});

await check('trying a tool from the screen: its words, its data, a tool that fails, one that is not there', async () => {
  let r = await op('e', { op: 'call', id: fakeId, tool: 'add', arguments: { a: 2, b: 3 } });
  assert.equal(r.statusCode, 200, JSON.stringify(r.payload));
  assert.deepEqual(r.payload.result.data, { sum: 5 });
  assert.equal(r.payload.result.isError, false);
  r = await op('a', { op: 'call', id: fakeId, tool: 'fake__echo', arguments: { text: 'hi' } });
  assert.equal(r.payload.result.text, 'echo: hi', 'the name the model knows it by works too');
  r = await op('a', { op: 'call', id: fakeId, tool: 'fail' });
  assert.equal(r.payload.result.isError, true);
  assert.equal(r.payload.result.text, 'it broke');
  r = await op('a', { op: 'call', id: fakeId, tool: 'nothing_here' });
  assert.equal(r.statusCode, 400);
  assert.equal((await op('v', { op: 'call', id: fakeId, tool: 'echo', arguments: { text: 'x' } })).statusCode, 403, 'a viewer may not run one');
});

await check('the older HTTP+SSE servers, and answers that come as an event stream, work too', async () => {
  let r = await put('a', { name: 'Legacy', url: `${fake.base}/sse` });
  assert.equal(r.payload.server.status, 'ok', r.payload.server.problem);
  assert.equal(r.payload.server.info.transport, 'sse');
  r = await op('a', { op: 'call', id: r.payload.server.id, tool: 'add', arguments: { a: 1, b: 1 } });
  assert.deepEqual(r.payload.result.data, { sum: 2 });
  r = await put('a', { name: 'Streamy', url: `${fake.base}/mcp-sse` });
  assert.equal(r.payload.server.status, 'ok', r.payload.server.problem);
  r = await op('a', { op: 'call', id: r.payload.server.id, tool: 'echo', arguments: { text: 'streamed' } });
  assert.equal(r.payload.result.text, 'echo: streamed');
});

await check('a server that is not there says so, in words', async () => {
  const r = await put('a', { name: 'Gone', url: 'http://127.0.0.1:9/mcp' });
  assert.equal(r.payload.server.status, 'error');
  assert.ok(r.payload.server.problem, 'a problem is given');
});

/* ── a key in a header ──────────────────────────────────────────────────── */
let keyedId;
await check('a key in a header, from a secret global variable: sealed, never shown, masked in what the tool says', async () => {
  const r = await put('a', { name: 'Keyed', url: `${fake.base}/keyed`, auth: 'headers', headers: [{ key: 'x-api-key', value: '{{vars.FAKE_KEY}}' }] });
  const s = r.payload.server;
  keyedId = s.id;
  assert.equal(s.status, 'ok', s.problem);
  assert.deepEqual(s.headers, [{ key: 'x-api-key', set: true }]);
  const row = rowNamed('Keyed');
  assert.ok(!row.sealed.includes('vars.FAKE_KEY') && !JSON.stringify(row.auth).includes('vars'), 'the value is sealed');
  const back = await op('a', { op: 'call', id: keyedId, tool: 'whoami' });
  assert.ok(!back.payload.result.text.includes(KEY), back.payload.result.text);
  assert.match(back.payload.result.text, /^you sent /);
  const seen = fake.log.filter((x) => x.path === '/keyed').at(-1);
  assert.equal(seen.headers['x-api-key'], KEY, 'the server got the real key');
});

await check('a key typed in as it is is sealed too, and never comes back to anyone', async () => {
  const r = await put('a', { id: keyedId, name: 'Keyed', url: `${fake.base}/keyed`, auth: 'headers', headers: [{ key: 'x-api-key', value: KEY }] });
  assert.equal(r.payload.server.status, 'ok', r.payload.server.problem);
  const row = rowNamed('Keyed');
  assert.ok(!row.sealed.includes(KEY));
  assert.equal(decryptSecret(row.sealed).headers['x-api-key'], KEY);
  for (const who of ['a', 'e', 'v']) assert.ok(!JSON.stringify(await list(who)).includes(KEY), who);
  assert.ok(!JSON.stringify(r.payload).includes(KEY));
});

await check('a header left empty keeps its value on the same site; on another site it must be typed again', async () => {
  let r = await put('a', { id: keyedId, name: 'Keyed', url: `${fake.base}/keyed`, auth: 'headers', headers: [{ key: 'x-api-key', value: '' }] });
  assert.equal(r.payload.server.status, 'ok', r.payload.server.problem);
  const other = fake.base.replace('127.0.0.1', 'localhost');
  r = await put('a', { id: keyedId, name: 'Keyed', url: `${other}/keyed`, auth: 'headers', headers: [{ key: 'x-api-key', value: '' }] });
  assert.equal(r.statusCode, 400, 'the key does not follow the address to another site');
  assert.match(r.payload.error, /needs a value/);
  assert.equal(decryptSecret(rowNamed('Keyed').sealed).headers['x-api-key'], KEY, 'and the stored one is untouched');
});

await check('headers the platform sets itself are refused, and a wrong key says which', async () => {
  for (const key of ['Host', 'Content-Length', 'Mcp-Session-Id']) {
    const r = await put('a', { name: 'Own', url: `${fake.base}/mcp`, auth: 'headers', headers: [{ key, value: 'x' }] });
    assert.equal(r.statusCode, 400, key);
  }
  const r = await put('a', { name: 'Wrong', url: `${fake.base}/keyed`, auth: 'headers', headers: [{ key: 'x-api-key', value: 'not-the-key' }] });
  assert.notEqual(r.payload.server.status, 'ok');
  assert.match(r.payload.server.problem, /key/i);
});

/* ── an automation's step ───────────────────────────────────────────────── */
await check('the automation step runs a tool, hands on text and data, and fails the run when the tool fails (unless told not to)', async () => {
  const ctx = { orgId: 'o1', ownerId: 'a', actorId: 'a', baseUrl: 'https://platform.test' };
  let r = await CONNECTED_RUNNERS.mcp({ server: 'Fake', tool: 'add', arguments: { a: 4, b: 5 }, timeout: 20 }, ctx);
  assert.equal(r.port, 'out');
  assert.deepEqual(r.output.data, { sum: 9 });
  assert.equal(r.output.server, 'Fake');
  await assert.rejects(CONNECTED_RUNNERS.mcp({ server: 'Fake', tool: 'fail' }, ctx), /answered that it failed/);
  r = await CONNECTED_RUNNERS.mcp({ server: 'Fake', tool: 'fail', failOnError: false }, ctx);
  assert.equal(r.output.isError, true);
  await assert.rejects(CONNECTED_RUNNERS.mcp({ server: 'Fake', tool: 'echo' }, { ...ctx, orgId: 'o2' }), /could not run/, 'another organization\'s server is not found');
  await assert.rejects(CONNECTED_RUNNERS.mcp({ server: 'Keyed', tool: 'whoami', arguments: [1] }, ctx), /object/);
});

await check('its JSON takes {{ }} values safely, its settings are checked, and it counts as changing the world', async () => {
  const step = { id: 'mcp_1', type: 'mcp', config: { server: 'Fake', tool: 'echo', arguments: '{"text": "{{trigger.body.text}}"}' } };
  const filled = fillConfig(step, { trigger: { body: { text: 'say "hi"\nnow' } } });
  assert.deepEqual(filled.arguments, { text: 'say "hi"\nnow' });
  const r = await CONNECTED_RUNNERS.mcp(filled, { orgId: 'o1' });
  assert.equal(r.output.text, 'echo: say "hi"\nnow');
  const spec = (config) => ({ trigger: { type: 'manual', config: {} }, steps: [{ id: 'mcp_1', type: 'mcp', config: { server: 'Fake', tool: 'echo', ...config } }], edges: [] });
  const problems = (config) => { try { return JSON.stringify(checkAutomation(spec(config))); } catch (e) { return e.message; } };
  assert.match(problems({ arguments: '{not json' }), /JSON/i);
  assert.match(problems({ server: '' }), /server/i);
  assert.equal(changesTheWorld(step, spec({})), true);
});

/* ── an AI Agent ────────────────────────────────────────────────────────── */
await check('an AI Agent gets the tools of the servers it was given, less those left out, and none of a server switched off', async () => {
  const agent = { ...db.agents.get(AG).data, mcp: [{ server: fakeId, off: ['fail'] }] };
  db.agents.get(AG).data = agent;
  const got = await servers.withMcpTools(agent, AG);
  assert.deepEqual(got.mcpTools.map((t) => t.name), ['fake__echo', 'fake__add', 'fake__whoami']);
  assert.match(got.mcpTools[0].description, /a tool of the Fake MCP server/);
  assert.equal((await servers.withMcpTools({ name: 'x' }, AG)).mcpTools, undefined, 'none given, none had');
  const own = servers.mcpToolsFor({ mcp: [{ server: fakeId }], tools: [{ name: 'fake__echo' }] }, await servers.listMcpServers('o1'));
  assert.ok(!own.some((t) => t.name === 'fake__echo'), 'its own tool of the same name wins');
  const out = await servers.runAgentMcpTool(got.mcpTools[0], { text: 'from the agent' }, { agentId: AG });
  assert.deepEqual(out, { text: 'echo: from the agent', failed: false });
});

await check('a turn: the model is given the tools, calls one, and reads what it answered', async () => {
  const realFetch = globalThis.fetch;
  const bodies = [];
  globalThis.fetch = async (url, opts = {}) => {
    const u = String(url);
    if (/\/models/.test(u)) return { ok: true, status: 200, json: async () => ({ data: [{ id: 'anthropic/claude-haiku-5.5' }] }), text: async () => '{"data":[]}' };
    if (!/chat\/completions/.test(u)) return realFetch(url, opts);
    const body = JSON.parse(opts.body);
    bodies.push(body);
    const message = bodies.length === 1
      ? { role: 'assistant', content: null, tool_calls: [{ id: 'c1', type: 'function', function: { name: 'fake__add', arguments: '{"a":20,"b":22}' } }] }
      : { role: 'assistant', content: 'It is 42.' };
    return { ok: true, status: 200, text: async () => JSON.stringify({ id: 'g', model: 'anthropic/claude-haiku-5.5', choices: [{ message, finish_reason: 'stop' }], usage: { prompt_tokens: 5, completion_tokens: 2, cost: 0.000001 } }) };
  };
  try {
    const runner = await import(`${ROOT}/api/_agentRunner.js`);
    const CFG = { provider: 'openrouter', source: 'platform', model: 'anthropic/claude-haiku-5.5', defaultModel: 'anthropic/claude-haiku-5.5', ready: true, orgId: 'o1', apiKey: 'sk-or-v1-PROBE' };
    const out = await runner.runAgentTurn({ agent: { ...db.agents.get(AG).data, apiConfig: CFG }, agentId: AG, messages: [{ role: 'user', content: 'what is 20 + 22?' }], baseUrl: 'https://platform.test' });
    const names = (bodies[0].tools || []).map((t) => t.function.name);
    assert.ok(names.includes('fake__add') && !names.includes('fake__fail'), names.join(','));
    const toolMsg = bodies[1].messages.find((m) => m.role === 'tool');
    assert.ok(toolMsg && /"sum":\s*42/.test(toolMsg.content), JSON.stringify(bodies[1].messages));
    assert.match(String(out.text || out.reply || ''), /42/);
  } finally { globalThis.fetch = realFetch; }
});

await check('the test chat asks for the tools with view access and runs one only with edit access', async () => {
  const mcp = [{ server: fakeId, off: [] }];
  let r = await call(`agents/[id]/mcp.js`, 'POST', { as: 'v', query: { id: AG }, body: { op: 'tools', mcp } });
  assert.equal(r.statusCode, 200);
  assert.deepEqual(r.payload.tools.map((t) => t.function.name), ['fake__echo', 'fake__add', 'fake__fail', 'fake__whoami']);
  r = await call(`agents/[id]/mcp.js`, 'POST', { as: 'v', query: { id: AG }, body: { tool: 'fake__echo', inputs: { text: 'x' }, mcp } });
  assert.equal(r.payload.code, 'READ_ONLY');
  r = await call(`agents/[id]/mcp.js`, 'POST', { as: 'a', query: { id: AG }, body: { tool: 'fake__echo', inputs: { text: 'tested' }, mcp } });
  assert.deepEqual(r.payload, { result: 'echo: tested', failed: false });
  r = await call(`agents/[id]/mcp.js`, 'POST', { as: 'a', query: { id: AG }, body: { tool: 'fake__fail', inputs: {}, mcp } });
  assert.equal(r.payload.failed, true);
  r = await call(`agents/[id]/mcp.js`, 'POST', { as: 'x', query: { id: AG }, body: { op: 'tools', mcp } });
  assert.equal(r.statusCode, 404, 'another organization cannot reach the agent');
});

await check('a server switched off gives an agent nothing and refuses to run', async () => {
  const r = await put('a', { id: fakeId, enabled: false });
  assert.equal(r.payload.server.status, 'off');
  const got = await servers.mcpToolsFor(db.agents.get(AG).data, await servers.listMcpServers('o1'));
  assert.deepEqual(got, []);
  assert.equal((await op('a', { op: 'call', id: fakeId, tool: 'echo', arguments: { text: 'x' } })).statusCode, 409);
  await put('a', { id: fakeId, enabled: true });
});

/* ── OAuth ──────────────────────────────────────────────────────────────── */
let secureId;
let signIn;
await check('an OAuth server is saved without being called, and signing in finds its sign-in page and registers the platform', async () => {
  let r = await put('a', { name: 'Secure', url: `${fake.base}/secure`, auth: 'oauth' });
  assert.equal(r.statusCode, 200, JSON.stringify(r.payload));
  secureId = r.payload.server.id;
  assert.equal(r.payload.server.oauth.signedIn, false);
  assert.equal((await op('e', { op: 'sign_in', id: secureId })).statusCode, 403, 'only the admin signs in');
  r = await op('a', { op: 'sign_in', id: secureId });
  assert.equal(r.statusCode, 200, JSON.stringify(r.payload));
  const url = new URL(r.payload.url);
  assert.equal(`${url.origin}${url.pathname}`, `${fake.base}/auth/authorize`);
  assert.equal(url.searchParams.get('client_id'), 'client-xyz');
  assert.equal(url.searchParams.get('redirect_uri'), 'https://platform.test/api/org/mcp-oauth');
  assert.equal(url.searchParams.get('code_challenge_method'), 'S256');
  assert.ok(url.searchParams.get('code_challenge') && url.searchParams.get('state'));
  assert.equal(url.searchParams.get('resource'), `${fake.base}/secure`);
  assert.match(r.headers['set-cookie'], /HttpOnly/i);
  const reg = fake.log.find((x) => x.path === '/auth/register');
  assert.deepEqual(JSON.parse(reg.body).redirect_uris, ['https://platform.test/api/org/mcp-oauth']);
  assert.ok(!JSON.stringify(rowNamed('Secure').auth).includes(url.searchParams.get('code_challenge')), 'nothing secret outside the seal');
  signIn = { state: url.searchParams.get('state'), cookie: r.headers['set-cookie'].split(';')[0] };
});

await check('the way back needs this browser\'s cookie and a state this platform signed', async () => {
  let r = await call('org/mcp-oauth.js', 'GET', { query: { code: 'good-code', state: signIn.state } });
  assert.match(r.location, /mcp_error=/, 'no cookie');
  r = await call('org/mcp-oauth.js', 'GET', { query: { code: 'good-code', state: `${signIn.state}x` }, cookie: signIn.cookie });
  assert.match(r.location, /mcp_error=/, 'a state that was changed');
  r = await call('org/mcp-oauth.js', 'GET', { query: { error: 'access_denied' }, cookie: signIn.cookie });
  assert.match(r.location, /mcp_error=/);
  assert.equal(rowNamed('Secure').status === 'ok', false);
});

await check('signing in: the code is traded with the PKCE verifier, the tokens are sealed, and the tools are read', async () => {
  const r = await call('org/mcp-oauth.js', 'GET', { query: { code: 'good-code', state: signIn.state }, cookie: signIn.cookie });
  assert.equal(r.location, `https://platform.test/app?mcp=ok&server=${encodeURIComponent(secureId)}`, r.location);
  const traded = fake.log.filter((x) => x.path === '/auth/token').at(-1);
  assert.ok(new URLSearchParams(traded.body).get('code_verifier'), 'the verifier was sent');
  const row = rowNamed('Secure');
  assert.ok(!row.sealed.includes(TOKEN) && !JSON.stringify(row.auth).includes(TOKEN));
  assert.equal(decryptSecret(row.sealed).accessToken, TOKEN);
  assert.equal(decryptSecret(row.sealed).pending, undefined, 'the waiting sign-in is gone');
  const l = await list('a');
  const s = l.servers.find((x) => x.id === secureId);
  assert.equal(s.oauth.signedIn, true);
  assert.equal(s.status, 'ok', s.problem);
  assert.ok(!JSON.stringify(l).includes(TOKEN) && !JSON.stringify(l).includes('refresh-1'));
  const again = await call('org/mcp-oauth.js', 'GET', { query: { code: 'good-code', state: signIn.state }, cookie: signIn.cookie });
  assert.match(again.location, /mcp_error=/, 'the same sign-in cannot be finished twice');
});

await check('a refused token is renewed once with the refresh token, and the answer never shows either', async () => {
  const row = rowNamed('Secure');
  const secret = decryptSecret(row.sealed);
  row.sealed = encryptSecret({ ...secret, accessToken: 'stale-token' });
  const before = fake.refreshes.n;
  const r = await op('a', { op: 'call', id: secureId, tool: 'whoami' });
  assert.equal(r.statusCode, 200, JSON.stringify(r.payload));
  assert.equal(fake.refreshes.n, before + 1);
  assert.ok(!r.payload.result.text.includes(TOKEN), r.payload.result.text);
  assert.equal(decryptSecret(rowNamed('Secure').sealed).accessToken, `${TOKEN}-2`);
});

await check('signing out forgets the tokens', async () => {
  const r = await op('a', { op: 'sign_out', id: secureId });
  assert.equal(r.payload.server.oauth.signedIn, false);
  const sealed = rowNamed('Secure').sealed;
  const secret = sealed ? decryptSecret(sealed) : {};
  assert.equal(secret.accessToken, undefined);
  assert.equal(secret.refreshToken, undefined);
});

/* ── removing one ───────────────────────────────────────────────────────── */
await check('removing a server takes its tools from every agent at once', async () => {
  assert.equal((await call(route, 'DELETE', { as: 'a', query: { id: fakeId } })).statusCode, 200);
  servers.forgetMcpSessions && servers.forgetMcpSessions();
  assert.ok(!db.mcp.some((s) => s.id === fakeId));
  assert.deepEqual(servers.mcpToolsFor(db.agents.get(AG).data, await servers.listMcpServers('o1')), []);
  assert.equal((await call(route, 'DELETE', { as: 'a', query: { id: fakeId } })).statusCode, 404);
});

await check('the MCP client reads an event stream that never ends, and keeps a server\'s session for the next call', async () => {
  const events = [];
  async function* chunks() { yield Buffer.from('event: message\ndata: {"a"'); yield Buffer.from(':1}\n\n: note\n\ndata: two\ndata: lines\n\n'); }
  for await (const e of client.sseEvents(chunks())) events.push(e);
  assert.deepEqual(events.map((e) => e.data), ['{"a":1}', 'two\nlines']);
  const first = fake.sessions.size;
  await op('a', { op: 'call', id: rowNamed('Streamy').id, tool: 'echo', arguments: { text: '1' } });
  await op('a', { op: 'call', id: rowNamed('Streamy').id, tool: 'echo', arguments: { text: '2' } });
  assert.ok(fake.sessions.size - first <= 1, 'one session for two calls');
});

await fake.close();
console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);

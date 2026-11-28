/**
 * The sidebar's dots (api/_changes.js, api/changes.js): which writes count as
 * a change, one row per changed thing, the CLI's writes noted only when they
 * succeed, and what the screen is given. A database kept in memory.
 *
 *   node --import ./probes/stub-db.mjs probes/changes-probe.mjs
 */
import assert from 'node:assert/strict';
import { changeOf, recordChange, noteWrite, watchWrite, sectionMarks, markSeen } from '../api/_changes.js';
import { signJWT } from '../api/_auth.js';

let passed = 0;
const check = async (name, fn) => {
  try { await fn(); passed++; } catch (err) { console.error(`✗ ${name}\n  ${err.stack || err.message}`); process.exitCode = 1; }
};

/* ── a database in memory ── */
const db = { changes: [], unread: 0, approvals: 0, names: { 'a-1': 'bobi', 't-1': 'Leads' }, unknown: [] };
const key = (c) => `${c.user_id}|${c.area}|${c.item_id}`;
globalThis.__db = (text, p) => {
  const t = String(text).replace(/\s+/g, ' ').trim();
  if (t.startsWith('insert into unseen_changes')) {
    const [user_id, area, item_id, item_name, action, via] = p;
    const old = db.changes.find(c => key(c) === `${user_id}|${area}|${item_id}`);
    if (old) Object.assign(old, { item_name: item_name || old.item_name, action, via, times: old.times + 1, changed_at: new Date(Date.now() + db.changes.length) });
    else db.changes.push({ user_id, area, item_id, item_name, action, via, times: 1, changed_at: new Date(Date.now() + db.changes.length) });
    return [];
  }
  if (t.startsWith('select c.area, c.item_id, c.action, c.via, c.changed_at')) {
    return db.changes.filter(c => c.user_id === p[0])
      .sort((a, b) => b.changed_at - a.changed_at)
      .map(c => ({ area: c.area, item_id: c.item_id, action: c.action, via: c.via, changed_at: c.changed_at, name: db.names[c.item_id] || c.item_name || null }));
  }
  if (t.startsWith('delete from unseen_changes')) {
    db.changes = db.changes.filter(c => !(c.user_id === p[0] && c.area === p[1]));
    return [];
  }
  if (t.includes('from psa_messages m join psa_agents a')) return [{ n: db.unread }];
  if (t.startsWith("select count(*)::int as n from psa_approvals")) return [{ n: db.approvals }];
  if (t.includes('from users u left join organizations o')) return [{ id: p[0], username: 'dana', is_admin: false, org_id: 'org-1', org_role: 'admin', org_access: 'edit', must_change_password: false, org_name: 'Org', token_version: 0 }];
  db.unknown.push(t.slice(0, 90));
  return [];
};

const tick = () => new Promise(r => setTimeout(r, 10));

/* ── which writes are changes ── */
await check('writes to a chatbot, an app, an automation and a table are changes in their section', () => {
  assert.deepEqual(changeOf('PUT', 'agents/a-1', {}, { id: 'a-1', name: 'bobi' }), { area: 'agents', itemId: 'a-1', itemName: 'bobi', action: 'update' });
  assert.deepEqual(changeOf('POST', 'agents', { id: 'a-2', name: 'New bot' }, { ok: true }), { area: 'agents', itemId: 'a-2', itemName: 'New bot', action: 'create' });
  assert.deepEqual(changeOf('DELETE', 'apps/p-1', undefined, { ok: true }), { area: 'apps', itemId: 'p-1', itemName: '', action: 'delete' });
  assert.deepEqual(changeOf('POST', 'automations', { name: 'Daily' }, { id: 'm-1', name: 'Daily' }), { area: 'automations', itemId: 'm-1', itemName: 'Daily', action: 'create' });
  assert.equal(changeOf('POST', 'tables/t-1/rows', { row: {} }, { row: { id: 'r' } }).area, 'tables');
  assert.equal(changeOf('POST', 'tables/t-1/rows', { row: {} }, {}).action, 'update', 'rows change the table, they do not make one');
  assert.equal(changeOf('PUT', 'automations/m-1/secrets', {}, {}).area, 'automations');
  assert.equal(changeOf('POST', 'agents/a-1/branches', { action: 'publish' }, {}).itemId, 'a-1');
});
await check('a knowledge document belongs to its chatbot', () => {
  assert.deepEqual(changeOf('PATCH', 'documents/d-9', {}, { id: 'd-9', agent_id: 'a-1', title: 'FAQ' }), { area: 'agents', itemId: 'a-1', itemName: '', action: 'update' });
});
await check('the CLI\'s full paths read the same as the MCP server\'s', () => {
  assert.deepEqual(changeOf('PUT', '/api/agents/a-1/files?branch=main', {}, {}), { area: 'agents', itemId: 'a-1', itemName: '', action: 'update' });
  assert.equal(changeOf('PUT', '/api/apps/p%2F1/files', {}, {}).itemId, 'p/1');
});
await check('reads, searches, test runs and tool runs are not changes', () => {
  assert.equal(changeOf('GET', 'agents/a-1', null, { name: 'bobi' }), null);
  assert.equal(changeOf('POST', 'agents/a-1/retrieve', { query: 'x' }, {}), null);
  assert.equal(changeOf('POST', 'automations/m-1/run', { mode: 'test' }, {}), null);
  assert.equal(changeOf('POST', 'automations/m-1/test-step', {}, {}), null);
  assert.equal(changeOf('POST', 'tool-run', {}, {}), null);
  assert.equal(changeOf('PUT', 'chat-sessions', {}, {}), null);
  assert.equal(changeOf('POST', 'org/billing', {}, {}), null);
  assert.equal(changeOf('DELETE', 'automation-runs/r-1', {}, {}), null);
});

/* ── one row per changed thing ── */
await check('a thing changed again is one change, with the latest action and way in', async () => {
  db.changes = [];
  for (let i = 0; i < 5; i++) await recordChange({ userId: 'u1', via: 'mcp', area: 'tables', itemId: 't-1', itemName: '', action: 'update' });
  await recordChange({ userId: 'u1', via: 'cli', area: 'tables', itemId: 't-1', itemName: 'Leads', action: 'update' });
  assert.equal(db.changes.length, 1);
  assert.equal(db.changes[0].times, 6);
  assert.equal(db.changes[0].via, 'cli');
  assert.equal(db.changes[0].item_name, 'Leads');
});
await check('an unknown section is not noted', async () => {
  db.changes = [];
  await recordChange({ userId: 'u1', via: 'mcp', area: 'billing', itemId: 'x', action: 'update' });
  assert.equal(db.changes.length, 0);
});
await check('noteWrite never throws, even when the database does', async () => {
  const saved = globalThis.__db;
  globalThis.__db = () => { throw new Error('db down'); };
  const quiet = console.error;
  console.error = () => {};
  try { await noteWrite({ userId: 'u1', via: 'mcp', method: 'PUT', path: 'agents/a-1', resBody: {} }); }
  finally { globalThis.__db = saved; console.error = quiet; }
});

/* ── the CLI: noted when it succeeds, and the answer is not held up ── */
function fakeRes() {
  const res = { statusCode: 200, sent: [], ended: 0 };
  res.status = (c) => { res.statusCode = c; return res; };
  res.end = (b) => { res.ended++; res.sent.push(b); return res; };
  res.json = (b) => res.end(JSON.stringify(b));   // as Vercel's helper does
  return res;
}
await check('a successful CLI write is noted, and answered at once', async () => {
  db.changes = [];
  const res = fakeRes();
  watchWrite({ method: 'PUT', url: '/api/agents/a-1/files', body: { files: {} } }, res, 'u1', 'cli');
  res.status(200).json({ ok: true, name: 'bobi' });
  assert.equal(res.ended, 1, 'the answer went out once, straight away');
  await tick();
  assert.equal(db.changes.length, 1);
  assert.deepEqual([db.changes[0].area, db.changes[0].item_id, db.changes[0].via], ['agents', 'a-1', 'cli']);
});
await check('a refused CLI write is not noted', async () => {
  db.changes = [];
  const res = fakeRes();
  watchWrite({ method: 'PUT', url: '/api/agents/a-1/files', body: {} }, res, 'u1', 'cli');
  res.status(403).json({ error: 'no' });
  await tick();
  assert.equal(db.changes.length, 0);
  assert.equal(res.ended, 1);
});
await check('a CLI read is not watched at all', () => {
  const res = fakeRes();
  const before = res.json;
  watchWrite({ method: 'GET', url: '/api/agents', body: undefined }, res, 'u1', 'cli');
  assert.equal(res.json, before);
});

/* ── what the screen is given ── */
await check('marks: a count per section, up to three names (current ones first), and the latest way in', async () => {
  db.changes = [];
  await recordChange({ userId: 'u1', via: 'cli', area: 'agents', itemId: 'a-1', itemName: 'old name', action: 'update' });
  await recordChange({ userId: 'u1', via: 'mcp', area: 'agents', itemId: 'a-gone', itemName: 'Deleted bot', action: 'delete' });
  await recordChange({ userId: 'u1', via: 'mcp', area: 'tables', itemId: 't-1', itemName: '', action: 'update' });
  await recordChange({ userId: 'u2', via: 'mcp', area: 'apps', itemId: 'p-1', itemName: 'Not mine', action: 'update' });
  const m = await sectionMarks('u1');
  assert.deepEqual(Object.keys(m).sort(), ['agents', 'tables']);
  assert.equal(m.agents.changes, 2);
  assert.deepEqual([...m.agents.names].sort(), ['Deleted bot', 'bobi'], 'a rename shows its new name; a deleted thing keeps the one it had');
  assert.equal(m.agents.via, 'mcp');
  assert.deepEqual(m.tables.names, ['Leads']);
});
await check('opening a section clears only that section, only for that person', async () => {
  await markSeen('u1', 'agents');
  assert.deepEqual(db.changes.map(c => `${c.user_id}:${c.area}`).sort(), ['u1:tables', 'u2:apps']);
  await markSeen('u1', 'nonsense');
  assert.equal(db.changes.length, 2);
});

/* ── the endpoint ── */
const { default: handler } = await import('../api/changes.js');
const auth = `Bearer ${signJWT({ userId: 'u1', username: 'dana', isAdmin: false, tv: 0, exp: Math.floor(Date.now() / 1000) + 600 })}`;
async function call(method, body) {
  const res = { statusCode: 200, headers: {}, body: undefined };
  res.status = (c) => { res.statusCode = c; return res; };
  res.setHeader = (k, v) => { res.headers[k.toLowerCase()] = v; return res; };
  res.json = (b) => { res.body = b; return res; };
  await handler({ method, headers: { authorization: auth }, body, query: {} }, res);
  return res;
}
await check('GET gives the marks, the group\'s unread answers and its waiting cards, never cached', async () => {
  db.unread = 3;
  const r = await call('GET');
  assert.equal(r.statusCode, 200);
  assert.equal(r.headers['cache-control'], 'no-store');
  assert.deepEqual(r.body.marks.psa, { unread: 3, approvals: 0 });
  assert.equal(r.body.marks.tables.changes, 1);
  db.unread = 0;
  db.approvals = 2;
  assert.deepEqual((await call('GET')).body.marks.psa, { unread: 0, approvals: 2 }, 'a card waiting for the person is a dot too');
  db.approvals = 0;
  assert.equal((await call('GET')).body.marks.psa, undefined, 'no dot for the group when everything is read and answered');
});
await check('POST { seen } clears a section; anything else is refused', async () => {
  assert.equal((await call('POST', { seen: 'tables' })).statusCode, 200);
  assert.equal(db.changes.filter(c => c.user_id === 'u1').length, 0);
  assert.equal((await call('POST', { seen: 'psa' })).statusCode, 400);
  assert.equal((await call('DELETE')).statusCode, 405);
});
await check('no sign-in, no marks', async () => {
  const res = { statusCode: 200, headers: {}, status(c) { this.statusCode = c; return this; }, json() { return this; }, setHeader() { return this; } };
  await handler({ method: 'GET', headers: {}, query: {} }, res);
  assert.equal(res.statusCode, 401);
});
await check('every statement was one the probe knows', () => {
  assert.deepEqual(db.unknown, []);
});

console.log(`changes-probe: ${passed} passed`);

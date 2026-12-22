/**
 * The SQL step: a database connection, its sealed settings, the query's
 * :names sent as parameters, the step wired end to end, and the function that
 * alone holds the database drivers.
 *
 *   node --import ./probes/stub-db.mjs probes/automation-sql-probe.mjs
 *
 * No database server and no network: drivers, DNS and fetch are stood in for.
 */
process.env.JWT_SECRET = 'sql-probe-secret';
process.env.CONNECTIONS_KEY = process.env.CONNECTIONS_KEY || 'sql-probe-connections-key-0123456789abcdef';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const ROOT = new URL('..', import.meta.url).pathname.replace(/\/$/, '');
const { accessStub } = await import('./access-stub.mjs');
const { signJWT, internalSecret } = await import(`${ROOT}/api/_auth.js`);
const { bindParams, isReadOnlyQuery, databaseSettings, queryNames, accountOf, askDatabase, SQL_LIMITS } = await import(`${ROOT}/api/_sqlQuery.js`);
const { runQuery, publicAddress } = await import(`${ROOT}/api/_sqlRun.js`);
const { checkAutomation } = await import(`${ROOT}/api/_automationSpec.js`);
const { changesTheWorld } = await import(`${ROOT}/api/_automationEngine.js`);
const { fillConfig } = await import(`${ROOT}/api/_automationSteps.js`);
const { CONNECTED_RUNNERS } = await import(`${ROOT}/api/_automationConnected.js`);
const { seal, unseal } = await import(`${ROOT}/api/_connections.js`);

let passed = 0;
const check = async (name, fn) => {
  try { await fn(); passed++; }
  catch (err) { console.error(`✗ ${name}\n  ${err.stack || err.message}`); process.exitCode = 1; }
};
const rejects = async (promise, words) => {
  try { await promise; } catch (err) { assert.match(err.message, words); return err; }
  assert.fail(`should have failed with ${words}`);
};

/* ─────────────────── the world: connections, people, fetch ─────────────────── */

const db = { connections: [] };
const access = accessStub({
  users: { admin: { org: 'o1', role: 'admin' }, member: { org: 'o1', role: 'member' }, other: { org: 'o2', role: 'admin' } },
});
const flat = (t) => String(t).replace(/\s+/g, ' ').trim();
function route(text, p) {
  const t = flat(text);
  const byId = (id, org) => db.connections.filter(c => c.id === id && (org === undefined || c.org_id === org));
  if (t.startsWith('select id from connections where org_id = ? and lower(name) = lower(?) and id <> ?')) {
    return db.connections.filter(c => c.org_id === p[0] && c.name.toLowerCase() === String(p[1]).toLowerCase() && c.id !== p[2]).map(c => ({ id: c.id }));
  }
  if (t.startsWith('insert into connections (id, org_id, kind, name, account, data, created_by, shared)') && t.includes("'database'")) {
    db.connections.push({ id: p[0], org_id: p[1], kind: 'database', name: p[2], account: p[3], data: JSON.parse(p[4]), created_by: p[5], shared: false, problem: null, created_at: 'now' });
    return [];
  }
  if (t.startsWith('select id, kind, data from connections where id = ? and org_id = ?')) return byId(p[0], p[1]);
  if (t.startsWith('select kind from connections where id = ? and org_id = ?')) return byId(p[0], p[1]);
  if (t.startsWith('update connections set account = ?, data = ?::jsonb, problem = null')) {
    for (const c of byId(p[2], p[3])) { c.account = p[0]; c.data = JSON.parse(p[1]); c.problem = null; }
    return [];
  }
  if (t.startsWith('update connections set problem = null where id = ? and org_id = ?')) { for (const c of byId(p[0], p[1])) c.problem = null; return []; }
  if (t.startsWith('update connections set problem = ? where id = ? and org_id = ?')) { for (const c of byId(p[1], p[2])) c.problem = p[0]; return []; }
  if (t.startsWith('update connections set problem = null where id = ?')) { for (const c of byId(p[0])) c.problem = null; return []; }
  if (t.startsWith('select * from connections where org_id = ? order by')) return db.connections.filter(c => c.org_id === p[0]);
  if (t.startsWith('select * from connections where org_id = ? and (lower(name) = lower(?) or id = ?)')) {
    return db.connections.filter(c => c.org_id === p[0] && (c.name.toLowerCase() === String(p[1]).toLowerCase() || c.id === p[2]));
  }
  if (t.startsWith('select is_admin, org_id, org_role from users where id = ?')) {
    return { admin: [{ is_admin: false, org_id: 'o1', org_role: 'admin' }], member: [{ is_admin: false, org_id: 'o1', org_role: 'member' }] }[p[0]] || [];
  }
  if (t.startsWith('select n.id, n.label, n.phone from wa_numbers')) return [];
  throw new Error(`unrouted: ${t.slice(0, 120)}`);
}
globalThis.__db = (text, p) => access(text, p) ?? route(text, p);

const jwt = (id) => `Bearer ${signJWT({ userId: id, username: id, isAdmin: false })}`;
async function call(path, method, { as, query = {}, body, headers = {} } = {}) {
  const { default: handler } = await import(`${ROOT}/api/${path}`);
  const res = { statusCode: 200, payload: undefined,
    status(c) { this.statusCode = c; return this; }, json(v) { this.payload = v; return this; },
    setHeader() {}, end() { return this; } };
  await handler({ method, query, body, headers: { host: 'app.example.test', ...(as ? { authorization: jwt(as) } : {}), ...headers } }, res);
  return res;
}

/* What reached the function that runs queries, and what it answered. */
const asked = [];
let answer = () => ({ rows: [{ ok: 1 }], first: { ok: 1 }, count: 1, columns: ['ok'], rowCount: 1, truncated: false });
const fakeFetch = async (url, init) => {
  const body = JSON.parse(init.body);
  asked.push({ url, secret: init.headers['X-Internal-Secret'], body });
  const out = answer(body);
  return { status: 200, json: async () => out };
};
globalThis.fetch = fakeFetch;

/* ─────────────────── settings ─────────────────── */

await check('a connection string is read into its parts, with the usual port and encryption', () => {
  const s = databaseSettings({ url: 'postgres://reader:p%40ss@db.example.com/shop?sslmode=verify-full' });
  assert.deepEqual(s, { engine: 'postgres', host: 'db.example.com', port: 5432, database: 'shop', user: 'reader', password: 'p@ss', ssl: 'verify' });
  assert.equal(databaseSettings({ url: 'mysql://u:x@h:4497/Rfam?ssl-mode=DISABLED' }).ssl, 'off');
  assert.equal(databaseSettings({ url: 'sqlserver://sa:x@sql.example.com' }).port, 1433);
  assert.equal(accountOf(s), 'postgres://reader@db.example.com:5432/shop', 'what a screen shows has no password');
});

await check('settings that cannot work are refused with words a person can act on', () => {
  assert.throws(() => databaseSettings({ engine: 'oracle', host: 'h', user: 'u' }), /postgres, mysql or mssql/);
  assert.throws(() => databaseSettings({ engine: 'postgres', host: 'a b', user: 'u' }), /server's address/);
  assert.throws(() => databaseSettings({ engine: 'postgres', host: 'h', user: 'u', port: 70000 }), /1 to 65535/);
  assert.throws(() => databaseSettings({ engine: 'postgres', host: 'h' }), /user name/);
  assert.throws(() => databaseSettings({ url: 'redis://h' }), /postgres:\/\//);
});

/* ─────────────────── the query and its parameters ─────────────────── */

await check('PostgreSQL gets $n, and a name used twice is one parameter', () => {
  const { text, values } = bindParams('select * from t where a = :a and b = :b or a2 = :a', 'postgres', { a: 1, b: 'x' });
  assert.equal(text, 'select * from t where a = $1 and b = $2 or a2 = $1');
  assert.deepEqual(values, [1, 'x']);
});

await check('MySQL gets ? in order, SQL Server @name', () => {
  const my = bindParams('update t set s = :s where id = :id and o = :s', 'mysql', { s: 'done', id: 7 });
  assert.equal(my.text, 'update t set s = ? where id = ? and o = ?');
  assert.deepEqual(my.values, ['done', 7, 'done']);
  const ms = bindParams('select top 5 * from t where id = :id and n = :n and m = :id', 'mssql', { id: 3, n: null });
  assert.equal(ms.text, 'select top 5 * from t where id = @id and n = @n and m = @id');
  assert.deepEqual(ms.values, [['id', 3], ['n', null]]);
});

await check('strings, quoted names, comments, $$ bodies and :: casts are left as written', () => {
  const q = `select ':not', "a:b", [c:d], $$ :no $$, x::int, :yes::text -- :gone\n/* :gone2 */ from t`;
  assert.deepEqual(queryNames(q), ['yes']);
  const { text } = bindParams(q, 'postgres', { yes: '1' });
  assert.ok(text.includes('$1::text') && text.includes("':not'") && text.includes('x::int'), text);
});

await check('a value never becomes part of the query, whatever it holds', () => {
  const evil = "x'; drop table orders; --";
  const { text, values } = bindParams('select * from orders where phone = :phone', 'postgres', { phone: evil });
  assert.equal(text, 'select * from orders where phone = $1');
  assert.deepEqual(values, [evil]);
  assert.deepEqual(bindParams('select :o', 'postgres', { o: { a: [1] } }).values, ['{"a":[1]}'], 'objects go as JSON text');
});

await check('a :name with no value is an error, not a quiet NULL', () => {
  assert.throws(() => bindParams('select :missing', 'postgres', {}), /:missing, which is not one of its parameters/);
});

await check('only a single reading statement counts as reading', () => {
  assert.equal(isReadOnlyQuery('select * from t'), true);
  assert.equal(isReadOnlyQuery('  -- note\n SELECT 1;'), true);
  assert.equal(isReadOnlyQuery("select ';' from t"), true, 'a ; inside a string is not a second statement');
  assert.equal(isReadOnlyQuery('select 1; delete from t'), false);
  assert.equal(isReadOnlyQuery('select * into copy from t'), false);
  assert.equal(isReadOnlyQuery('update t set a = 1'), false);
  assert.equal(isReadOnlyQuery('with x as (delete from t returning *) select * from x'), false);
  assert.equal(isReadOnlyQuery(''), false);
});

/* ─────────────────── the step's rules ─────────────────── */

const sqlDef = (config) => ({
  name: 'x', trigger: { type: 'manual' },
  steps: [{ id: 'q', type: 'sql', name: '', config: { connection: 'Shop', query: 'select * from orders where phone = :phone', params: [{ key: 'phone', value: '{{trigger.phone}}' }], limit: 500, timeout: 30, ...config } }],
  edges: [{ from: 'trigger', to: 'q', port: 'out' }],
});
const problems = (config) => checkAutomation(sqlDef(config)).errors.join(' | ');

await check('a complete SQL step is valid', () => {
  assert.equal(problems({}), '');
});

await check('the step refuses {{ }} in the query and asks for :name instead', () => {
  assert.match(problems({ query: "select * from orders where phone = '{{trigger.phone}}'" }), /never into the query's text: write :name/);
});

await check('every :name needs a parameter, and parameters are simple, unique names', () => {
  assert.match(problems({ query: 'select :phone, :other', params: [{ key: 'phone', value: '1' }] }), /uses :other in the query, which is not a parameter/);
  assert.match(problems({ params: [{ key: 'phone', value: '1' }, { key: 'phone', value: '2' }] }), /"phone" twice/);
  assert.match(problems({ query: 'select 1', params: [{ key: 'bad name', value: '1' }] }), /not a simple name/);
});

await check('the connection, the query, the row limit and the wait are checked', () => {
  assert.match(problems({ connection: '' }), /pick the database connection/);
  assert.match(problems({ query: '  ', params: [] }), /needs the query/);
  assert.match(problems({ limit: 0 }), /1 to 5000 rows/);
  assert.match(problems({ limit: 5001 }), /1 to 5000 rows/);
  assert.match(problems({ timeout: 121 }), /1 to 120 seconds/);
});

await check('a reading query is safe to run again; a changing one is guarded', () => {
  const read = sqlDef({}).steps[0];
  const write = { ...read, config: { ...read.config, query: 'update orders set status = :s', params: [{ key: 's', value: 'x' }] } };
  assert.equal(changesTheWorld(read, sqlDef({})), false);
  assert.equal(changesTheWorld(write, sqlDef({})), true);
});

await check('filling the step leaves the query as written and fills only the parameters', () => {
  const step = { id: 'q', type: 'sql', config: { connection: 'Shop', query: 'select :phone -- {{trigger.phone}}', params: [{ key: 'phone', value: '{{trigger.phone}}' }] } };
  const filled = fillConfig(step, { trigger: { phone: "0501'; drop" } });
  assert.equal(filled.query, 'select :phone -- {{trigger.phone}}');
  assert.deepEqual(filled.params, [{ key: 'phone', value: "0501'; drop" }]);
});

/* ─────────────────── running a query (stand-in drivers) ─────────────────── */

const PUBLIC = '93.184.216.34';
const lookupTo = (...addresses) => async () => addresses.map(address => ({ address, family: address.includes(':') ? 6 : 4 }));
const settings = { engine: 'postgres', host: 'db.example.com', user: 'reader', password: 's3cret-pw', database: 'shop', ssl: 'require' };

function fakePg(rows = [], fail = null) {
  const seen = { cfg: null, queries: [], ended: false };
  class Client {
    constructor(cfg) { seen.cfg = cfg; }
    async connect() { if (fail) throw fail; }
    async query(q) { seen.queries.push(q); return typeof q === 'string' ? {} : { rows, fields: Object.keys(rows[0] || {}).map(name => ({ name })), rowCount: rows.length }; }
    async end() { seen.ended = true; }
  }
  return { drivers: { pg: { Client } }, seen };
}

await check('PostgreSQL connects to the address that was checked, and checks the certificate against the name', async () => {
  const { drivers, seen } = fakePg([{ id: 1 }]);
  const out = await runQuery({ settings: { ...settings, ssl: 'verify' }, query: 'select * from t where id = :id', params: { id: 1 }, drivers, lookup: lookupTo(PUBLIC) });
  assert.equal(seen.cfg.host, PUBLIC, 'pinned to the address');
  assert.equal(seen.cfg.ssl.servername, 'db.example.com');
  assert.equal(seen.cfg.ssl.rejectUnauthorized, true);
  assert.deepEqual(seen.queries[0], { text: 'select * from t where id = $1', values: [1] });
  assert.equal(seen.ended, true);
  assert.deepEqual(out.first, { id: 1 });
});

await check('rows past the limit are cut, and said to be', async () => {
  const { drivers } = fakePg(Array.from({ length: 8 }, (_, i) => ({ n: i })));
  const out = await runQuery({ settings, query: 'select n from t', limit: 5, drivers, lookup: lookupTo(PUBLIC) });
  assert.equal(out.count, 5);
  assert.equal(out.truncated, true);
  assert.deepEqual(out.columns, ['n']);
});

await check('a step tested on its own runs inside a transaction that is undone', async () => {
  const { drivers, seen } = fakePg([]);
  const out = await runQuery({ settings, query: 'delete from t', rollback: true, drivers, lookup: lookupTo(PUBLIC) });
  assert.equal(seen.queries[0], 'begin');
  assert.equal(seen.queries[seen.queries.length - 1], 'rollback');
  assert.equal(out.rolledBack, true);
});

await check('a private or internal address is never connected to', async () => {
  const { drivers, seen } = fakePg([]);
  await rejects(runQuery({ settings, query: 'select 1', drivers, lookup: lookupTo('10.0.0.5') }), /private or internal address/);
  await rejects(runQuery({ settings, query: 'select 1', drivers, lookup: lookupTo(PUBLIC, '127.0.0.1') }), /private or internal address/);
  await rejects(runQuery({ settings: { ...settings, host: '169.254.169.254' }, query: 'select 1', drivers }), /private or internal address/);
  await rejects(runQuery({ settings: { ...settings, host: 'db.internal' }, query: 'select 1', drivers }), /private or internal address/);
  await rejects(publicAddress('localhost'), /private or internal/);
  assert.equal(seen.cfg, null, 'no driver was even made');
});

await check('a database error is passed on without the password', async () => {
  const { drivers } = fakePg([], new Error('password authentication failed: s3cret-pw is wrong'));
  const err = await rejects(runQuery({ settings, query: 'select 1', drivers, lookup: lookupTo(PUBLIC) }), /password authentication failed/);
  assert.ok(!err.message.includes('s3cret-pw'), err.message);
});

await check('MySQL keeps the name for TLS and connects through a socket to the checked address, one statement only', async () => {
  const seen = { cfg: null, q: null };
  const mysql = { createConnection: async (cfg) => { seen.cfg = cfg; return { query: async (q) => { seen.q = q; return [[{ a: '1' }], [{ name: 'a' }]]; }, end: async () => {} }; } };
  const out = await runQuery({ settings: { ...settings, engine: 'mysql' }, query: 'select :x as a', params: { x: 1 }, drivers: { mysql }, lookup: lookupTo(PUBLIC) });
  assert.equal(seen.cfg.host, 'db.example.com');
  assert.equal(typeof seen.cfg.stream, 'function');
  assert.equal(seen.cfg.multipleStatements, false);
  assert.deepEqual([seen.q.sql, seen.q.values], ['select ? as a', [1]]);
  assert.deepEqual(out.rows, [{ a: '1' }]);
});

await check('SQL Server gets named inputs and a connector pinned to the checked address', async () => {
  const seen = { cfg: null, inputs: [], text: null };
  class Request { input(n, v) { seen.inputs.push([n, v]); } async query(t) { seen.text = t; const rs = [{ id: 3 }]; rs.columns = { id: {} }; return { recordset: rs, rowsAffected: [1] }; } }
  class ConnectionPool { constructor(cfg) { seen.cfg = cfg; } async connect() {} request() { return new Request(); } async close() {} }
  const out = await runQuery({ settings: { ...settings, engine: 'mssql' }, query: 'select id from t where id = :id', params: { id: 3 }, drivers: { mssql: { ConnectionPool, Request, Transaction: class {} } }, lookup: lookupTo(PUBLIC) });
  assert.equal(typeof seen.cfg.options.connector, 'function');
  assert.equal(seen.cfg.options.trustServerCertificate, true, '"require" encrypts without checking the certificate');
  assert.deepEqual(seen.inputs, [['id', 3]]);
  assert.equal(seen.text, 'select id from t where id = @id');
  assert.deepEqual(out.columns, ['id']);
});

/* ─────────────────── connections: adding, changing, checking ─────────────────── */

let dbId = null;
await check('only the organization\'s admin adds a database', async () => {
  const r = await call('connections.js', 'POST', { as: 'member', body: { kind: 'database', database: { engine: 'postgres', host: 'db.example.com', user: 'u', password: 'p' } } });
  assert.equal(r.statusCode, 403);
  assert.equal(db.connections.length, 0);
});

await check('the admin adds one: its settings are sealed, the screen sees no password, and it is signed in to at once', async () => {
  asked.length = 0;
  answer = () => ({ error: 'The database at db.example.com:5432 refused the connection.' });
  const r = await call('connections.js', 'POST', { as: 'admin', body: { kind: 'database', name: 'Shop', database: { engine: 'postgres', host: 'db.example.com', user: 'reader', password: 'pw-123456', database: 'shop' } } });
  assert.equal(r.statusCode, 201, JSON.stringify(r.payload));
  dbId = r.payload.id;
  const row = db.connections.find(c => c.id === dbId);
  assert.ok(!JSON.stringify(row).includes('pw-123456'), 'the password is not stored in the clear');
  assert.equal(unseal(row.data.sealed).password, 'pw-123456');
  assert.equal(row.account, 'postgres://reader@db.example.com:5432/shop');
  assert.equal(row.shared, false, 'kept to the admins until shared');
  assert.deepEqual(r.payload.check, { ok: false, error: 'The database at db.example.com:5432 refused the connection.' });
  assert.equal(row.problem, 'The database at db.example.com:5432 refused the connection.');
  assert.equal(asked[0].url, 'https://app.example.test/api/automation-sql');
  assert.equal(asked[0].secret, internalSecret());
  assert.deepEqual(asked[0].body, { orgId: 'o1', connectionId: dbId, check: true });
  const list = await call('connections.js', 'GET', { as: 'admin' });
  const shown = list.payload.connections.find(c => c.id === dbId);
  assert.equal(shown.engine, 'postgres');
  assert.ok(!JSON.stringify(list.payload).includes('pw-123456') && !JSON.stringify(list.payload).includes('sealed'));
});

await check('new settings keep the password when none is given, and are checked again', async () => {
  answer = () => ({ rows: [{ ok: 1 }] });
  const r = await call('connections/[id].js', 'PUT', { as: 'admin', query: { id: dbId }, body: { database: { engine: 'postgres', host: 'db2.example.com', user: 'reader', password: '', database: 'shop' } } });
  assert.equal(r.statusCode, 200, JSON.stringify(r.payload));
  const row = db.connections.find(c => c.id === dbId);
  assert.equal(unseal(row.data.sealed).password, 'pw-123456');
  assert.equal(unseal(row.data.sealed).host, 'db2.example.com');
  assert.deepEqual(r.payload.check, { ok: true });
  assert.equal(row.problem, null);
});

await check('a check is the admin\'s, and only for a database', async () => {
  const r = await call('connections/[id].js', 'POST', { as: 'admin', query: { id: dbId }, body: { check: true } });
  assert.deepEqual(r.payload, { ok: true });
  const m = await call('connections/[id].js', 'POST', { as: 'member', query: { id: dbId }, body: { check: true } });
  assert.equal(m.statusCode, 403);
  const o = await call('connections/[id].js', 'POST', { as: 'other', query: { id: dbId }, body: { check: true } });
  assert.equal(o.statusCode, 404, 'another organization does not find it');
});

/* ─────────────────── the step, end to end ─────────────────── */

const ctxFor = (more = {}) => ({ orgId: 'o1', ownerId: 'admin', actorId: 'admin', baseUrl: 'https://app.example.test', fetch: fakeFetch, ...more });

await check('the step asks the query function with the internal secret, the query as written and the parameters', async () => {
  asked.length = 0;
  answer = () => ({ rows: [{ id: 1, status: 'open' }], first: { id: 1, status: 'open' }, count: 1, columns: ['id', 'status'], rowCount: 1, truncated: false });
  const { output, port } = await CONNECTED_RUNNERS.sql({ connection: 'shop', query: 'select * from orders where phone = :phone', params: [{ key: 'phone', value: "0501'; drop" }], limit: 50, timeout: 10 }, ctxFor());
  assert.equal(port, 'out');
  assert.deepEqual(output.first, { id: 1, status: 'open' });
  assert.equal(asked[0].secret, internalSecret());
  assert.deepEqual(asked[0].body, { orgId: 'o1', connectionId: dbId, query: 'select * from orders where phone = :phone', params: { phone: "0501'; drop" }, limit: 50, timeoutSeconds: 10, rollback: false });
});

await check('testing the step on its own asks for the transaction to be undone', async () => {
  asked.length = 0;
  answer = () => ({ rows: [], rowCount: 3, rolledBack: true });
  const { output } = await CONNECTED_RUNNERS.sql({ connection: 'Shop', query: 'delete from orders', params: [] }, ctxFor({ single: true }));
  assert.equal(asked[0].body.rollback, true);
  assert.equal(output.rowCount, 3);
  assert.match(output.note, /undone/);
});

await check('a database\'s refusal fails the step in its own words', async () => {
  answer = () => ({ error: 'relation "orderz" does not exist' });
  await rejects(CONNECTED_RUNNERS.sql({ connection: 'Shop', query: 'select * from orderz', params: [] }, ctxFor()), /relation "orderz" does not exist/);
});

await check('a member cannot use a database the admin has not shared, nor a mailbox as a database', async () => {
  await rejects(CONNECTED_RUNNERS.sql({ connection: 'Shop', query: 'select 1', params: [] }, ctxFor({ ownerId: 'member', actorId: 'member' })), /has not been shared/);
  db.connections.push({ id: 'mail1', org_id: 'o1', kind: 'gmail', name: 'Inbox', account: 'a@b.c', data: {}, shared: true });
  await rejects(CONNECTED_RUNNERS.sql({ connection: 'Inbox', query: 'select 1', params: [] }, ctxFor()), /cannot use/);
  await rejects(CONNECTED_RUNNERS.sql({ connection: 'Shop', query: 'select 1', params: [] }, ctxFor({ orgId: 'o2' })), /no connection called/);
});

/* ─────────────────── the function that runs queries ─────────────────── */

await check('the query function answers only an internal call', async () => {
  const none = await call('automation-sql.js', 'POST', { body: { orgId: 'o1', connectionId: dbId, check: true } });
  assert.equal(none.statusCode, 401);
  const wrong = await call('automation-sql.js', 'POST', { body: { orgId: 'o1', connectionId: dbId, check: true }, headers: { 'x-internal-secret': 'guess' } });
  assert.equal(wrong.statusCode, 401);
  const get = await call('automation-sql.js', 'GET', { headers: { 'x-internal-secret': internalSecret() } });
  assert.equal(get.statusCode, 405);
});

await check('it runs on the organization\'s own database connection only, and refuses a private address before any driver', async () => {
  const other = await call('automation-sql.js', 'POST', { body: { orgId: 'o2', connectionId: dbId, check: true }, headers: { 'x-internal-secret': internalSecret() } });
  assert.equal(other.statusCode, 404);
  const mail = await call('automation-sql.js', 'POST', { body: { orgId: 'o1', connectionId: 'mail1', check: true }, headers: { 'x-internal-secret': internalSecret() } });
  assert.equal(mail.statusCode, 404);
  db.connections.push({ id: 'local', org_id: 'o1', kind: 'database', name: 'Local', account: '', shared: false,
    data: { engine: 'postgres', sealed: seal({ engine: 'postgres', host: '127.0.0.1', port: 5432, database: '', user: 'u', password: 'p', ssl: 'off' }) } });
  const local = await call('automation-sql.js', 'POST', { body: { orgId: 'o1', connectionId: 'local', query: 'select 1' }, headers: { 'x-internal-secret': internalSecret() } });
  assert.equal(local.statusCode, 200);
  assert.match(local.payload.error, /private or internal address/);
});

/* ─────────────────── what is bundled where ─────────────────── */

await check('only api/_sqlRun.js loads a driver, and only api/automation-sql.js loads it', () => {
  const files = fs.readdirSync(`${ROOT}/api`, { recursive: true }).filter(f => /\.(m?js)$/.test(f)).map(String);
  const drivers = files.filter(f => /import\(['"](pg|mysql2\/promise|mssql)['"]\)|from ['"](pg|mysql2|mssql)['"]/.test(fs.readFileSync(`${ROOT}/api/${f}`, 'utf8')));
  assert.deepEqual(drivers, ['_sqlRun.js']);
  const users = files.filter(f => /_sqlRun\.js/.test(fs.readFileSync(`${ROOT}/api/${f}`, 'utf8')) && f !== '_sqlRun.js' && f !== '_sqlQuery.js');
  assert.deepEqual(users, ['automation-sql.js']);
});

await check('the limits the step states are the ones the query function keeps', () => {
  assert.equal(SQL_LIMITS.rows, 5000);
  assert.equal(SQL_LIMITS.timeoutSeconds, 120);
  const vercel = JSON.parse(fs.readFileSync(`${ROOT}/vercel.json`, 'utf8'));
  assert.ok(vercel.functions['api/automation-sql.js'].maxDuration >= SQL_LIMITS.timeoutSeconds + 20, 'the function outlives the longest query');
});

await check('asking with nowhere to ask fails plainly', async () => {
  await rejects(askDatabase(null, {}), /cannot be reached from here/);
});

console.log(`${process.exitCode ? '✗' : '✓'} SQL step: ${passed} passed`);

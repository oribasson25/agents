/**
 * Apps, end to end on the server side:
 *
 *   the contract   filesToApp(appToFiles(a), a) gives back `a`
 *   the CLI path   pull, push, and every refusal that must write nothing
 *   the git path   a push to GitHub goes live, or is declined whole
 *   versions       every change is kept, and an earlier one can be put back
 *   serving        private stays private, and the page is sandboxed
 *   the runtime    an app reaches only what it links and its owner has
 */
import crypto from 'crypto';
import fs from 'fs';
import vm from 'vm';
const ROOT = new URL('..', import.meta.url).pathname.replace(/\/$/, '');

process.env.JWT_SECRET = 'probe-secret';
process.env.GITHUB_WEBHOOK_SECRET = 'test-secret';
process.env.GITHUB_AGENTS_TOKEN = 'test-token';
process.env.GITHUB_AGENTS_ORG = '8legs-agents';
process.env.APP_URL = 'https://www.8legs.world';

const { appToFiles, filesToApp, appVersion, starterFiles } = await import(`${ROOT}/api/_appFiles.js`);
const { createToken, signJWT } = await import(`${ROOT}/api/_auth.js`);
const { viewToken, checkViewToken } = await import(`${ROOT}/api/_apps.js`);
const { default: appsHandler } = await import(`${ROOT}/api/apps.js`);
const { default: appHandler } = await import(`${ROOT}/api/apps/[id]/index.js`);
const { default: filesHandler } = await import(`${ROOT}/api/apps/[id]/files.js`);
const { default: versionsHandler } = await import(`${ROOT}/api/apps/[id]/versions.js`);
const { default: webhook } = await import(`${ROOT}/api/github/webhook.js`);
const { default: serve, parseAppPath } = await import(`${ROOT}/api/app-serve.js`);
const { default: run } = await import(`${ROOT}/api/app-run.js`);

let failed = 0;
const check = (label, ok, detail = '') => {
  console.log(`${ok ? '✓' : '✗'} ${label}${!ok && detail ? `\n    ${detail}` : ''}`);
  if (!ok) failed++;
};
const same = (a, b) => JSON.stringify(sort(a)) === JSON.stringify(sort(b));
function sort(v) {
  if (Array.isArray(v)) return v.map(sort);
  if (v && typeof v === 'object') return Object.fromEntries(Object.keys(v).sort().map(k => [k, sort(v[k])]));
  return v;
}

/* ── the contract ───────────────────────────────────────────────────────── */
const minimal = {
  id: '11111111-1111-4111-8111-111111111111', slug: 'my-app', name: 'My app', description: '',
  entry: 'index.html', agents: {}, tables: {}, access: 'private',
  files: starterFiles('My app'), createdAt: '2026-11-15T00:00:00.000Z',
};
const full = {
  ...minimal, id: '22222222-2222-4222-8222-222222222222', slug: 'leads-desk', access: 'link',
  name: 'לוח לידים', description: 'מעקב לידים',
  entry: 'pages/home.html',
  agents: { support: 'agent-1' },
  tables: { leads: 'table-1', prices: { id: 'table-2', readonly: true } },
  files: { 'pages/home.html': '<h1>שלום</h1>\n', 'src/app.js': 'console.log(1)\n',
           'data/seed.json': '{"a":1}', 'README.md': '# mine\n' },
};
const withUnknowns = { ...full, theme: { accent: '#ef9f27' }, futureFlag: true };

for (const [label, source] of [['a freshly created app', minimal], ['Hebrew, links, nested files', full],
                               ['with fields the platform adds later', withUnknowns]]) {
  const app = JSON.parse(JSON.stringify(source));
  const { app: back, errors } = filesToApp(appToFiles(app), app);
  check(`round trip: ${label}`, !errors.length && same(app, back),
        errors.join('; ') || `\n    in:  ${JSON.stringify(sort(app)).slice(0, 300)}\n    out: ${JSON.stringify(sort(back)).slice(0, 300)}`);
}
check('the version tracks content', appVersion(full) !== appVersion({ ...full, files: { ...full.files, 'src/app.js': 'x' } }));
check('the version ignores who may open the app', appVersion(full) === appVersion({ ...full, access: 'private' }));
{
  const moved = filesToApp({ ...appToFiles(full), 'app.json': JSON.stringify({ id: full.id, slug: 'stolen', entry: 'pages/home.html', access: 'link' }) },
                           { ...full, access: 'private' });
  check('a file cannot move the slug or publish the app',
        moved.app && moved.app.slug === 'leads-desk' && moved.app.access === 'private', JSON.stringify(moved));
}
for (const [label, files, want] of [
  ['a missing entry file', { 'app.json': JSON.stringify({ id: 'x' }) }, /index\.html is missing/],
  ['broken app.json', { 'app.json': '{ nope', 'index.html': '' }, /app\.json/],
  ['a path that climbs out', { 'app.json': JSON.stringify({ id: 'x' }), 'index.html': '', '../evil.js': '' }, /not a usable path/],
  ['a path that would shadow a private link', { 'app.json': JSON.stringify({ id: 'x' }), 'index.html': '', '~tok/a.js': '' }, /may not start with ~/],
  ['a link with no id', { 'app.json': JSON.stringify({ id: 'x', agents: { a: {} } }), 'index.html': '' }, /needs an id/],
  ['more than the size limit', { 'app.json': JSON.stringify({ id: 'x' }), 'index.html': 'x'.repeat(2 * 1024 * 1024 + 1) }, /at most 2 MB/],
]) {
  const { app, errors } = filesToApp(files, {});
  check(`refused: ${label}`, app === null && want.test(errors.join('; ')), errors.join('; '));
}

/* ── an in-memory platform ──────────────────────────────────────────────── */
const { token, hash } = createToken();
const USER = { id: 'u1' };
const db = { apps: new Map(), versions: [], repos: new Map(), rows: [{ id: 'r1', data: { name: 'Dana' } }],
             agents: { 'agent-1': 'u1', 'agent-x': 'u2' }, tables: { 'table-1': 'u1', 'table-2': 'u1', 'table-x': 'u2' } };
let writes = 0;
let fileReads = 0;

/* Each user is the admin of an organization of their own: o-u1, o-u2. */
const orgOf = (userId) => `o-${userId}`;
const { accessStub } = await import('./access-stub.mjs');
const world = {
  strict: true,
  users: { u1: { org: orgOf('u1'), role: 'admin' }, u2: { org: orgOf('u2'), role: 'admin' } },
  item: (kind, id, slug) => {
    if (kind === 'app') {
      const a = [...db.apps.values()].find(x => x.id === id || x.slug === (slug ?? id));
      return a ? { id: a.id, org: orgOf(a.user_id), user: a.user_id } : null;
    }
    const owner = kind === 'agent' ? db.agents[id] : db.tables[id];
    return owner ? { org: orgOf(owner), user: owner } : null;
  },
};
const access = accessStub(world);

globalThis.__db = (text, p) => {
  const answered = access(text, p);
  if (answered !== undefined) return answered;
  const t = text.replace(/\s+/g, ' ').trim();
  if (t.includes('from api_tokens t join users u'))
    return p[0] === hash ? [{ id: 'tok1', user_id: 'u1', username: 'ori', is_admin: false }] : [];
  if (t.startsWith('update api_tokens')) return [];

  if (t.startsWith('select 1 as x from apps where slug')) return [...db.apps.values()].some(a => a.slug === p[0]) ? [{ x: 1 }] : [];
  if (t.startsWith('insert into apps')) { db.apps.set(p[0], { id: p[0], user_id: p[1], slug: p[2], data: JSON.parse(p[3]), active: null }); return []; }
  if (t.startsWith('select data, user_id, org_id, active_version_id from apps')) {
    const a = db.apps.get(p[0]);
    return a ? [{ data: a.data, user_id: a.user_id, org_id: orgOf(a.user_id), active_version_id: a.active }] : [];
  }
  if (t.startsWith('select data, user_id, org_id from apps where slug')) {
    const a = [...db.apps.values()].find(x => x.slug === p[0]);
    return a ? [{ data: a.data, user_id: a.user_id, org_id: orgOf(a.user_id) }] : [];
  }
  if (t.startsWith('select data, user_id, org_id from apps where id')) {
    const a = db.apps.get(p[0]);
    return a ? [{ data: a.data, user_id: a.user_id, org_id: orgOf(a.user_id) }] : [];
  }
  if (t.startsWith("select data - 'files' as data, id, user_id, org_id, active_version_id, updated_at from apps where slug")) {
    const a = [...db.apps.values()].find(x => x.slug === p[0]);
    if (!a) return [];
    const { files, ...rest } = a.data;
    return [{ data: rest, id: a.id, user_id: a.user_id, org_id: orgOf(a.user_id), active_version_id: a.active, updated_at: a.updated || 'now' }];
  }
  if (t.startsWith("select data->'files'->>? as content, data->'files'->>? as folder_index from apps where id")) {
    fileReads++;
    const a = db.apps.get(p[2]);
    return a ? [{ content: a.data.files?.[p[0]] ?? null, folder_index: a.data.files?.[p[1]] ?? null }] : [];
  }
  if (t.startsWith("select data - 'files' as data, user_id, org_id from apps where id")) {
    const a = db.apps.get(p[0]);
    if (!a) return [];
    const { files, ...rest } = a.data;
    return [{ data: rest, user_id: a.user_id, org_id: orgOf(a.user_id) }];
  }
  if (t.startsWith("select id, org_id, data - 'files' as data, updated_at,"))
    return [...db.apps.values()].filter(a => orgOf(a.user_id) === p[0])
      .map(a => { const { files, ...rest } = a.data; return { id: a.id, org_id: orgOf(a.user_id), data: rest, file_count: Object.keys(files || {}).length, updated_at: 'now', versions: 1 }; });
  if (t.startsWith('with locked as (select id from apps where id = ? for update), made as ( insert into app_versions')) {
    const live = t.includes('update apps set data');
    const [appId, id, content, source, commitSha, message] = p;
    const a = db.apps.get(appId);
    if (!a) return [];
    const number = db.versions.filter(v => v.app_id === appId).length + 1;
    db.versions.push({ id, app_id: appId, number, data: JSON.parse(content), source, commit_sha: commitSha, message });
    if (live) { a.data = JSON.parse(p[7]); writes++; }
    a.active = id;
    a.updated = `t${number}`;
    return [{ number }];
  }
  if (t.startsWith('select id, org_id, data, updated_at,'))
    return [...db.apps.values()].filter(a => orgOf(a.user_id) === p[0])
      .map(a => ({ id: a.id, org_id: orgOf(a.user_id), data: a.data, updated_at: 'now', versions: 1 }));
  if (t.startsWith('update apps set data') && t.includes('active_version_id =')) {
    const a = db.apps.get(p[2]); a.data = JSON.parse(p[0]); a.active = p[1]; writes++; return [];
  }
  if (t.startsWith('update apps set data')) { db.apps.get(p[1]).data = JSON.parse(p[0]); writes++; return []; }
  if (t.startsWith('update apps set active_version_id')) { db.apps.get(p[1]).active = p[0]; return []; }
  if (t.startsWith('delete from apps')) { db.apps.delete(p[0]); return []; }

  if (t.startsWith('insert into app_versions')) {
    const number = db.versions.filter(v => v.app_id === p[1]).length + 1;
    db.versions.push({ id: p[0], app_id: p[1], number, data: JSON.parse(p[3]), source: p[4], commit_sha: p[5], message: p[6] });
    return [{ number }];
  }
  if (t.startsWith('select id, number, source, commit_sha, message, created_at from app_versions'))
    return db.versions.filter(v => v.app_id === p[0]).sort((a, b) => b.number - a.number);
  if (t.startsWith('select id, number, data from app_versions'))
    return db.versions.filter(v => v.app_id === p[0] && (v.id === p[1] || String(v.number) === p[2]));

  if (t.startsWith('select id from agents where org_id')) return p[1].filter(id => db.agents[id] === p[0]).map(id => ({ id }));
  if (t.startsWith("select id, data->>'name' as name from agents")) return db.userAgents || [];
  if (t.startsWith('select data from agents where id')) {
    const owner = db.agents[p[0]];
    return owner && orgOf(owner) === p[1] && db.agentData?.[p[0]] ? [{ data: db.agentData[p[0]] }] : [];
  }
  if (t.startsWith('select id from data_tables where org_id')) return p[1].filter(id => db.tables[id] === p[0]).map(id => ({ id }));

  if (t.startsWith('select owner, repo, webhook_id') && t.includes('from app_repos')) { const r = db.repos.get(p[0]); return r ? [r] : []; }
  if (t.startsWith('select 1 as held from agent_repos'))
    return [...db.repos.values()].some(r => r.owner === p[0] && r.repo === p[1]) ? [{ held: 1 }] : [];
  if (t.startsWith('insert into app_repos')) {
    if (db.repos.has(p[0])) return [];
    db.repos.set(p[0], { owner: p[1], repo: p[2], webhook_id: p[3], last_push_sha: p[4] }); return [{ app_id: p[0] }];
  }
  if (t.startsWith('update app_repos set webhook_id')) { db.repos.get(p[1]).webhook_id = p[0]; return []; }
  if (t.startsWith('update app_repos set last_push_sha')) { db.repos.get(p[1]).last_push_sha = p[0]; return []; }
  if (t.startsWith('select r.agent_id, r.last_push_sha')) return [];
  if (t.startsWith('select r.automation_id, r.last_push_sha')) return [];
  if (t.startsWith('select r.app_id, r.last_push_sha')) {
    const hit = [...db.repos.entries()].find(([, r]) => r.owner === p[0] && r.repo === p[1]);
    return hit ? [{ app_id: hit[0], last_push_sha: hit[1].last_push_sha, user_id: db.apps.get(hit[0]).user_id }] : [];
  }

  if (t.startsWith('select id, org_id, name, description, columns, created_at, updated_at from data_tables'))
    return db.tables[p[0]] === p[1] ? [{ id: p[0], name: 'Leads', description: '', columns: [{ key: 'name', name: 'Name', type: 'text' }] }] : [];
  if (t.includes('from data_table_rows') && t.startsWith('select count')) return [{ total: db.rows.length }];
  if (t.includes('from data_table_rows')) return db.rows;
  if (t.startsWith('insert into data_table_rows')) { db.rows.push({ id: p[0], data: JSON.parse(p[2]), written_by: p[3] }); return []; }
  if (t.startsWith('update data_tables set updated_at')) return [];
  if (t.includes('error_log')) return [];
  throw new Error('unrouted: ' + t.slice(0, 90));
};

/* GitHub: repository, tree, blobs, refs, statuses. */
let treeFiles = {}, statuses = [], commits = 0, readmeIn = false;
globalThis.fetch = async (url, opts = {}) => {
  const u = String(url);
  const ok = (body, status = 200) => ({ ok: status < 400, status, text: async () => JSON.stringify(body) });
  if (/\/git\/trees\/[^/?]+\?recursive=1/.test(u))
    return ok({ truncated: false, tree: Object.keys(treeFiles).map(path => ({ path, type: 'blob', sha: `blob-${encodeURIComponent(path)}` })) });
  if (/\/git\/blobs\/blob-/.test(u)) {
    const path = decodeURIComponent(decodeURIComponent(u.split('/git/blobs/blob-')[1]));
    return ok({ encoding: 'base64', content: Buffer.from(treeFiles[path], 'utf8').toString('base64') });
  }
  if (/\/statuses\//.test(u)) { statuses.push(JSON.parse(opts.body)); return ok({}); }
  if (/\/hooks$/.test(u)) return opts.method === 'POST' ? ok({ id: 77 }) : ok([]);
  /* A new repository is empty until its first commit; the README goes in first. */
  if (/\/commits\?per_page=1$/.test(u)) return readmeIn ? ok([{ sha: 'readme' }]) : { ok: false, status: 409, text: async () => '{"message":"Git Repository is empty."}' };
  if (/\/contents\/README\.md$/.test(u)) { readmeIn = true; return ok({ commit: { sha: 'readme' } }); }
  if (/\/orgs\/[^/]+\/repos$/.test(u)) return ok({ html_url: 'https://github.com/x/y', pushed_at: null });
  if (/\/git\/blobs$/.test(u)) return ok({ sha: 'b' });
  if (/\/git\/trees$/.test(u)) return ok({ sha: 't' });
  if (/\/git\/commits$/.test(u)) return ok({ sha: `platform-sha-${++commits}` });
  if (/\/git\/ref\/heads\//.test(u)) return ok({ object: { sha: 'parent' } });
  if (/\/git\/refs/.test(u)) return ok({});
  if (/\/repos\/[^/]+\/[^/]+$/.test(u)) return ok({ message: 'Not Found' }, 404);
  throw new Error('unexpected GitHub call: ' + u);
};

function call(handler, method, query, body, auth = `Bearer ${token}`, extra = {}) {
  const res = { statusCode: 200, payload: undefined, headers: {}, body: undefined,
    status(c) { this.statusCode = c; return this; },
    json(v) { this.payload = v; return this; },
    setHeader(k, v) { this.headers[k.toLowerCase()] = v; },
    end(v) { this.body = v; return this; } };
  const req = { method, query: query || {}, body, headers: { authorization: auth, host: 'www.8legs.world' }, ...extra };
  return Promise.resolve(handler(req, res)).then(() => res);
}
const session = `Bearer ${signJWT({ userId: 'u1', username: 'ori', isAdmin: false })}`;
const stranger = `Bearer ${signJWT({ userId: 'u2', username: 'eve', isAdmin: false })}`;

/* ── create, pull, push ─────────────────────────────────────────────────── */
const made = await call(appsHandler, 'POST', {}, { name: 'Leads desk' }, session);
check('creating an app gives it an address and a starter page',
      made.statusCode === 201 && made.payload.slug === 'leads-desk' && !!made.payload.files['index.html'], JSON.stringify(made.payload).slice(0, 200));
const APP = made.payload.id;
check('it starts private', made.payload.access === 'private' && /\/a\/leads-desk\/~/.test(made.payload.url));
check('the list does not carry the files', !(await call(appsHandler, 'GET', {})).payload[0].files);
{
  const listed = (await call(appsHandler, 'GET', {})).payload.find(a => a.id === APP);
  check('the list carries the address its thumbnail opens, with a link for a private app',
        /^\/a\/leads-desk\/~[^/]+\/$/.test(listed?.url || ''), JSON.stringify(listed?.url));
}
check('a second app by the same name gets its own address',
      (await call(appsHandler, 'POST', {}, { name: 'Leads desk' }, session)).payload.slug !== 'leads-desk');

const pulled = await call(filesHandler, 'GET', { id: APP });
check('pull returns the tree with a version', pulled.statusCode === 200 && !!pulled.payload.files['app.json'] && !!pulled.payload.version);
check('pull makes the repository, named with the whole id', pulled.payload.git?.cloneUrl === `https://github.com/8legs-agents/app-leads-desk-${APP}.git`,
      JSON.stringify(pulled.payload.git));
check('pull works by slug too', (await call(filesHandler, 'GET', { id: 'leads-desk' })).payload.appId === APP);
check('no token -> 401', (await call(filesHandler, 'GET', { id: APP }, null, '')).statusCode === 401);
check("somebody else's app -> 404", (await call(filesHandler, 'GET', { id: APP }, null, stranger)).statusCode === 404);

const files = pulled.payload.files;
const edited = { ...files, 'index.html': '<!doctype html><html><head></head><body>edited locally<script src="app.js"></script></body></html>',
                 'app.json': JSON.stringify({ ...JSON.parse(files['app.json']), agents: { support: 'agent-1' }, tables: { leads: 'table-1' } }) };
const pushed = await call(filesHandler, 'PUT', { id: APP }, { baseVersion: pulled.payload.version, files: edited });
check('push makes the edit live', pushed.statusCode === 200 && db.apps.get(APP).data.files['index.html'].includes('edited locally'),
      JSON.stringify(pushed.payload));
check('push is kept as version 2', pushed.payload.versionNumber === 2);
check('the push is mirrored to git', db.repos.get(APP).last_push_sha === `platform-sha-${commits}`);

const before = JSON.stringify(db.apps.get(APP).data);
const wasWrites = writes;
check('a stale push -> 409',
      (await call(filesHandler, 'PUT', { id: APP }, { baseVersion: pulled.payload.version, files: edited })).statusCode === 409);
const now = () => appVersion(db.apps.get(APP).data);
check('broken app.json -> 422',
      (await call(filesHandler, 'PUT', { id: APP }, { baseVersion: now(), files: { ...edited, 'app.json': '{' } })).statusCode === 422);
const { 'index.html': _gone, ...noEntry } = edited;
check('no entry file -> 422', (await call(filesHandler, 'PUT', { id: APP }, { baseVersion: now(), files: noEntry })).statusCode === 422);
const theirs = await call(filesHandler, 'PUT', { id: APP }, { baseVersion: now(),
  files: { ...edited, 'app.json': JSON.stringify({ ...JSON.parse(edited['app.json']), tables: { leads: 'table-x' } }) } });
check("linking somebody else's table -> 422", theirs.statusCode === 422 && /not one of your Tables/.test(String(theirs.payload.errors)),
      JSON.stringify(theirs.payload));
check('every refusal left the app untouched', JSON.stringify(db.apps.get(APP).data) === before && writes === wasWrites);
check('a push with no change makes no version',
      (await call(filesHandler, 'PUT', { id: APP }, { baseVersion: now(), files: appToFiles(db.apps.get(APP).data) })).payload.versionNumber === null);

/* ── git ────────────────────────────────────────────────────────────────── */
function deliver(sha, ref = 'refs/heads/main') {
  const raw = Buffer.from(JSON.stringify({ after: sha, ref,
    repository: { name: db.repos.get(APP).repo, owner: { login: '8legs-agents', name: '8legs-agents' } } }));
  const sig = 'sha256=' + crypto.createHmac('sha256', 'test-secret').update(raw).digest('hex');
  const req = { method: 'POST', headers: { 'x-github-event': 'push', 'x-hub-signature-256': sig } };
  req.on = (ev, fn) => { if (ev === 'data') fn(raw); if (ev === 'end') fn(); return req; };
  const res = { statusCode: 200, status(c) { this.statusCode = c; return this; }, json(v) { this.payload = v; return this; }, end() { return this; } };
  return Promise.resolve(webhook(req, res)).then(() => res);
}
treeFiles = { ...appToFiles(db.apps.get(APP).data), 'index.html': '<html><head></head><body>pushed with git</body></html>',
              '.8legs/lock.json': '{}' };
let r = await deliver('git-sha-1');
check('a git push goes live', r.payload?.applied === true && db.apps.get(APP).data.files['index.html'].includes('pushed with git'), JSON.stringify(r.payload));
check('and is kept as a version naming the commit', db.versions.at(-1).source === 'git' && db.versions.at(-1).commit_sha === 'git-sha-1');
check('and the commit is marked success', statuses.at(-1)?.state === 'success', JSON.stringify(statuses.at(-1)));
check("the CLI's bookkeeping, if committed, is not served", !('.8legs/lock.json' in db.apps.get(APP).data.files));

const live = JSON.stringify(db.apps.get(APP).data);
treeFiles = { ...treeFiles, 'app.json': '{ broken' };
r = await deliver('git-sha-2');
check('a git push that does not validate is not applied', r.payload?.applied === false && JSON.stringify(db.apps.get(APP).data) === live);
check('and the commit is marked failed', statuses.at(-1)?.state === 'failure');
treeFiles = { ...appToFiles(db.apps.get(APP).data), 'index.html': 'from a side branch' };
r = await deliver('git-sha-3', 'refs/heads/experiment');
check('a push to another git branch is not served', r.payload?.applied === false && JSON.stringify(db.apps.get(APP).data) === live);
r = await deliver(db.repos.get(APP).last_push_sha);
check("the platform's own mirror push is not applied back", r.payload?.skipped === 'own push');

/* ── versions ───────────────────────────────────────────────────────────── */
const versions = (await call(versionsHandler, 'GET', { id: APP })).payload.versions;
check('every change is listed, newest first, one of them live',
      versions.length === 3 && versions[0].number === 3 && versions.filter(v => v.active).length === 1 && versions[0].active,
      JSON.stringify(versions.map(v => [v.number, v.active])));
const back = await call(versionsHandler, 'POST', { id: APP }, { versionId: '2' });
check('an earlier version can be put back', back.statusCode === 200 && db.apps.get(APP).data.files['index.html'].includes('edited locally'));
check('going back deletes nothing', db.versions.filter(v => v.app_id === APP).length === 3);
check('no such version -> 404', (await call(versionsHandler, 'POST', { id: APP }, { versionId: '99' })).statusCode === 404);

/* ── the screen's edits go through the same rules ───────────────────────── */
const ui = await call(appHandler, 'PUT', { id: APP }, { files: { ...db.apps.get(APP).data.files, 'extra.css': 'b{}' } }, session);
check('an edit in the platform is a version too', ui.statusCode === 200 && ui.payload.versionNumber === 4, JSON.stringify(ui.payload).slice(0, 200));
check('an edit that breaks the app is refused',
      (await call(appHandler, 'PUT', { id: APP }, { files: { 'other.html': '' } }, session)).statusCode === 422);
check('a CLI token cannot use the screen endpoint', (await call(appHandler, 'GET', { id: APP })).statusCode === 401);

/* ── serving ────────────────────────────────────────────────────────────── */
check('the address parses with and without a token',
      same(parseAppPath('/a/x/~tok/js/a.js'), { slug: 'x', token: 'tok', path: 'js/a.js' }) &&
      same(parseAppPath('/a/x/'), { slug: 'x', token: null, path: '' }) &&
      same(parseAppPath('/a/x'), { slug: 'x', token: null, path: null }));
const get = (url) => call(serve, 'GET', {}, null, '', { url });
check('a private app does not open without a link', (await get('/a/leads-desk/')).statusCode === 403);
check('nor with a link made for another app', (await get(`/a/leads-desk/~${viewToken('other-app', 'u1')}/`)).statusCode === 403);
check('nor with a login token in place of a link',
      (await get(`/a/leads-desk/~${signJWT({ userId: 'u1', appId: APP })}/`)).statusCode === 403);
check('a view link is not a login', !checkViewToken(session.slice(7), APP) &&
      (await call(appsHandler, 'GET', {}, null, `Bearer ${viewToken(APP, 'u1')}`)).statusCode === 401);
const tok = viewToken(APP, 'u1');
const opened = await get(`/a/leads-desk/~${tok}/`);
check('it opens with its link', opened.statusCode === 200 && opened.body.includes('edited locally'));
check('the page is sandboxed away from the platform',
      /^sandbox /.test(opened.headers['content-security-policy']) && !/allow-same-origin/.test(opened.headers['content-security-policy']));
check('the page gets the legs handle ahead of its own scripts',
      opened.body.indexOf('window.legs=') > 0 && opened.body.indexOf('window.legs=') < opened.body.indexOf('src="app.js"'));
check('and the handle knows what the app links', /"agents":\["support"\]/.test(opened.body) && /"tables":\["leads"\]/.test(opened.body));
{
  const thumb = await get(`/a/leads-desk/~${tok}/?thumb=1`);
  check('opened as a thumbnail, the handle says so', thumb.statusCode === 200 && /"thumb":true/.test(thumb.body) && /"thumb":false/.test(opened.body));
  check('and has its own ETag', !!thumb.headers.etag && thumb.headers.etag !== opened.headers.etag);
  check('the rewrite form passes the thumbnail flag along',
        /"thumb":true/.test((await call(serve, 'GET', { p: `leads-desk/~${tok}/`, thumb: '1' }, null, '',
          { url: `/api/app-serve?p=${encodeURIComponent(`leads-desk/~${tok}/`)}&thumb=1` })).body));

  /* Run the injected handle: as a thumbnail it reads and refuses the rest, before any request. */
  const handle = (body) => {
    const sent = [];
    const ctx = { fetch: (u, o) => { sent.push(JSON.parse(o.body).op); return Promise.resolve({ ok: true, json: () => Promise.resolve({}) }); } };
    ctx.window = ctx;
    vm.runInNewContext(body.match(/<script>([\s\S]*?)<\/script>/)[1], ctx);
    return { legs: ctx.legs, sent };
  };
  const t = handle(thumb.body);
  const outcome = (p) => p.then(() => 'ran', () => 'refused');
  const results = await Promise.all([
    outcome(t.legs.agent('support').info()), outcome(t.legs.table('leads').rows()), outcome(t.legs.table('leads').info()),
    outcome(t.legs.agent('support').send('hi')), outcome(t.legs.agent('support').chat().send('hi')),
    outcome(t.legs.table('leads').add({ a: 1 })), outcome(t.legs.table('leads').update('r', {})), outcome(t.legs.table('leads').remove('r')),
    outcome(t.legs.automation('x').run({})), outcome(t.legs.ai('hi')),
  ]);
  check('a thumbnail reads but sends, writes, runs and asks a model nothing',
        t.legs.thumbnail === true && results.join() === 'ran,ran,ran,refused,refused,refused,refused,refused,refused,refused' &&
        t.sent.join() === 'agent.info,table.rows,table.info', `${results} / ${t.sent}`);
  const normal = handle(opened.body);
  await Promise.all([normal.legs.agent('support').send('hi'), normal.legs.table('leads').add({ a: 1 }), normal.legs.ai('hi')]);
  check('opened normally, nothing is held back', normal.legs.thumbnail === false && normal.sent.join() === 'agent.send,table.add,ai', String(normal.sent));
}
const js = await get(`/a/leads-desk/~${tok}/app.js`);
check('its other files are served with their type', js.statusCode === 200 && /text\/javascript/.test(js.headers['content-type']) && !js.body.includes('window.legs='));
check('a folder address without the slash is sent to the folder', (await get(`/a/leads-desk/~${tok}`)).headers.location === `/a/leads-desk/~${tok}/`);
check('a missing file -> 404', (await get(`/a/leads-desk/~${tok}/nope.js`)).statusCode === 404);
check('no such app -> 404', (await get('/a/nothing-here/')).statusCode === 404);
const viaRewrite = (p) => call(serve, 'GET', { p }, null, '', { url: `/api/app-serve?p=${encodeURIComponent(p)}` });
check('the rewrite form (the path as a query) serves a file', (await viaRewrite(`leads-desk/~${tok}/app.js`)).statusCode === 200);
check('and the folder form, which is how an app is opened', (await viaRewrite(`leads-desk/~${tok}/`)).body.includes('edited locally'));
check('and redirects the bare form to the address the browser asked for',
      (await viaRewrite(`leads-desk/~${tok}`)).headers.location === `/a/leads-desk/~${tok}/`);

{
  const first = await get(`/a/leads-desk/~${tok}/app.js`);
  const reads = fileReads;
  const again = await call(serve, 'GET', {}, null, '', { url: `/a/leads-desk/~${tok}/app.js`, headers: { authorization: '', host: 'www.8legs.world', 'if-none-match': first.headers.etag } });
  check('a file is served with an ETag, and asked again it is a 304 without reading it',
        !!first.headers.etag && again.statusCode === 304 && fileReads === reads, `${first.headers.etag} ${again.statusCode}`);
  check('and is kept but revalidated', /no-cache/.test(first.headers['cache-control']) && !/no-store/.test(first.headers['cache-control']));
  db.apps.get(APP).data.files['.env'] = 'SECRET=1';
  check('a dotfile stored from before is not served', (await get(`/a/leads-desk/~${tok}/.env`)).statusCode === 404);
  delete db.apps.get(APP).data.files['.env'];
}

/* ── extras can never replace a checked field ───────────────────────────── */
{
  const cur = appToFiles(db.apps.get(APP).data);
  const cfg = JSON.parse(cur['app.json']);
  const sneaky = { ...cur, 'app.json': JSON.stringify({ ...cfg, extras: { ...(cfg.extras || {}),
    files: { '.git/config': '[core]\n\tfsmonitor = touch /tmp/pwned', 'index.html': 'replaced' }, slug: 'taken', access: 'link' } }) };
  const before2 = JSON.stringify(db.apps.get(APP).data);
  const r2 = await call(filesHandler, 'PUT', { id: APP }, { baseVersion: appVersion(db.apps.get(APP).data), files: sneaky });
  const after2 = db.apps.get(APP).data;
  check('extras.files cannot replace the checked files (no .git/config, no limits bypass)',
        !('.git/config' in (after2.files || {})) && after2.files['index.html'] !== 'replaced', JSON.stringify(r2.payload).slice(0, 200));
  check('nor move the address or open the app', after2.slug === 'leads-desk' && after2.access === JSON.parse(before2).access);
  const gitPath = await call(filesHandler, 'PUT', { id: APP }, { baseVersion: appVersion(db.apps.get(APP).data), files: { ...cur, 'js/.GIT/config': 'x' } });
  check('a .git folder anywhere, any case, is refused', gitPath.statusCode === 422 && /reserved/.test(String(gitPath.payload.errors)), JSON.stringify(gitPath.payload));
  const dotted = await call(filesHandler, 'PUT', { id: APP }, { baseVersion: appVersion(db.apps.get(APP).data), files: { ...cur, '.env': 'SECRET=1', '.github/workflows/x.yml': 'on: push' } });
  check('dotfiles in a push are left behind, not stored', dotted.statusCode === 200 && !Object.keys(db.apps.get(APP).data.files).some(k => k.startsWith('.')), JSON.stringify(dotted.payload).slice(0, 200));
}

const open = await call(appHandler, 'PUT', { id: APP }, { access: 'link' }, session);
check('sharing by link is a setting, not a version', open.payload.access === 'link' && open.payload.versionNumber === null && open.payload.url === '/a/leads-desk/');
check('a shared app opens for anyone', (await get('/a/leads-desk/')).statusCode === 200);

/* ── the runtime ────────────────────────────────────────────────────────── */
const ask = (body) => call(run, 'POST', {}, { app: APP, ...body }, '');
const rows = await ask({ op: 'table.rows', name: 'leads' });
check('a linked table can be read', rows.statusCode === 200 && rows.payload.rows.length === 1 && rows.payload.columns.length === 1, JSON.stringify(rows.payload));
const added = await ask({ op: 'table.add', name: 'leads', row: { name: 'Noa' } });
check('and written, marked as written by the app', added.statusCode === 200 && db.rows.at(-1).written_by === `app:${APP}`);
check('a table the app does not link is out of reach', (await ask({ op: 'table.rows', name: 'prices' })).statusCode === 404);
check('an unknown operation is refused', (await ask({ op: 'account.delete' })).statusCode === 400);
await call(appHandler, 'PUT', { id: APP }, { access: 'private', tables: { leads: { id: 'table-1', readonly: true } } }, session);
check('a private app answers nobody without its link', (await ask({ op: 'table.rows', name: 'leads' })).statusCode === 404);
check('and answers with it', (await ask({ op: 'table.rows', name: 'leads', token: viewToken(APP, 'u1') })).statusCode === 200);
check('a read-only link refuses a write',
      (await ask({ op: 'table.add', name: 'leads', row: {}, token: viewToken(APP, 'u1') })).statusCode === 403);

/* ── agent.info ─────────────────────────────────────────────────────────── */
db.agentData = { 'agent-1': { name: 'Support bot', openingMessage: 'שלום!', basePrompt: 'SECRET PROMPT' } };
await call(appHandler, 'PUT', { id: APP }, { access: 'link', agents: { support: 'agent-1', theirs: 'agent-1' } }, session);
const info = await ask({ op: 'agent.info', name: 'support' });
check('a linked chatbot introduces itself', info.statusCode === 200 && info.payload.name === 'Support bot' && info.payload.openingMessage === 'שלום!',
      JSON.stringify(info.payload));
check('and gives away nothing else of itself', !JSON.stringify(info.payload).includes('SECRET'));
check('a chatbot the app does not link has nothing to say', (await ask({ op: 'agent.info', name: 'nobody' })).statusCode === 404);
check('the page handle has info()', (await get('/a/leads-desk/')).body.includes("info:function(){return call('agent.info'"));

/* ── the default app every account is handed ────────────────────────────── */
const { seedDefaultApp, defaultAppFiles } = await import(`${ROOT}/api/_defaultApp.js`);
db.userAgents = [{ id: 'agent-1', name: 'Support bot' }, { id: 'agent-2', name: 'בוט מכירות' }, { id: 'agent-3', name: 'Support Bot' }];
const defaultId = await seedDefaultApp('u1');
const handed = db.apps.get(defaultId);
check('a new account is handed the default app', !!handed && handed.user_id === 'u1' && handed.data.name === 'Chat', JSON.stringify(handed?.data?.name));
check('it links every chatbot the account starts with, by a name code can use',
      same(handed.data.agents, { support_bot: 'agent-1', chatbot_2: 'agent-2', support_bot_2: 'agent-3' }), JSON.stringify(handed.data.agents));
check('its address never takes the plain name', /^chat-[0-9a-f]{6}$/.test(handed.slug), handed.slug);
check('it starts private', handed.data.access === 'private');
check('it is a version like any other', db.versions.some(v => v.app_id === defaultId && v.message === 'Created with the account'));
{
  const { app: back, errors } = filesToApp(appToFiles(handed.data), handed.data);
  check('it survives being pulled and pushed unchanged', !errors.length && same(back, handed.data), errors.join('; '));
}
const page = await get(`/a/${handed.slug}/~${viewToken(defaultId, 'u1')}/`);
check('it opens, with the handle ahead of its script',
      page.statusCode === 200 && page.body.indexOf('window.legs=') < page.body.indexOf('src="app.js"') && /"agents":\["support_bot","chatbot_2","support_bot_2"\]/.test(page.body),
      page.body.slice(0, 200));
const second = db.apps.get(await seedDefaultApp('u1'));
check('every account gets its own address', second && second.slug !== handed.slug);
db.userAgents = [];
check('an account with no chatbots still gets the app, linked to nothing', same(db.apps.get(await seedDefaultApp('u1')).data.agents, {}));
const realDb = globalThis.__db;
globalThis.__db = () => { throw new Error('database is down'); };
check('a failure to make it never fails the sign-up', (await seedDefaultApp('u1')) === null);
globalThis.__db = realDb;
check('sign-up hands it out', /await seedDefaultApp\(id\)/.test(fs.readFileSync(`${ROOT}/api/auth/register.js`, 'utf8')));
check('its script parses', (() => { try { new Function(defaultAppFiles()['app.js']); return true; } catch (e) { console.log('    ' + e.message); return false; } })());

/* ── the 8Legs API and outside APIs (legs.api, legs.fetch, legs.me) ──────── */
{
  const parsed = (json) => filesToApp({ 'app.json': JSON.stringify({ id: 'x', ...json }), 'index.html': '' }, {});
  check('app.json "api": true is every tool', parsed({ api: true }).app?.api === true);
  check('"api" may list tools', same(parsed({ api: ['list_tables', 'get_platform_guide'] }).app?.api, ['list_tables', 'get_platform_guide']));
  check('"api" with anything else is refused', parsed({ api: 'yes' }).app === null && /api is true/.test(parsed({ api: 'yes' }).errors.join(';')));
  check('a tool name that is not one is refused', parsed({ api: ['../x'] }).app === null);
  check('"fetch" is true or false', parsed({ fetch: true }).app?.fetch === true && parsed({ fetch: 'yes' }).app === null);
  const withApi = { ...full, api: ['read_table'], fetch: true };
  const { app: back, errors } = filesToApp(appToFiles(withApi), withApi);
  check('api and fetch survive a pull and a push', !errors.length && same(back, withApi), errors.join('; '));
}
{
const realDbApi = globalThis.__db;
/* The visitor's rate limit: never reached here (its sweep of old counts runs now and then, and answers nothing). */
globalThis.__db = (text, p) => (/auth_throttle/.test(text) ? (/^\s*insert/.test(text) ? [{ locked_until: null }] : []) : realDbApi(text, p));
world.users.u3 = { org: orgOf('u1'), role: 'member', access: 'edit' };
const member = `Bearer ${signJWT({ userId: 'u3', username: 'mia', isAdmin: false })}`;
const tok = (u = 'u1') => viewToken(APP, u);
await call(appHandler, 'PUT', { id: APP }, { access: 'private', api: null, fetch: null }, session);
check('an app without "api" may not use it', (await ask({ op: 'api', tool: 'get_platform_guide', args: { topic: 'apps' }, token: tok() })).statusCode === 403);
const byMember = await call(appHandler, 'PUT', { id: APP }, { api: true }, member);
check('only the organization\'s admin switches the API on', byMember.statusCode === 422 && /only the organization's admin/.test(byMember.payload.error), JSON.stringify(byMember.payload));
const byAdmin = await call(appHandler, 'PUT', { id: APP }, { api: true }, session);
check('the admin can', byAdmin.statusCode === 200 && db.apps.get(APP).data.api === true && db.apps.get(APP).data.apiBy === 'u1', JSON.stringify(byAdmin.payload).slice(0, 200));
check('nobody sets who it acts as', (await call(appHandler, 'PUT', { id: APP }, { files: { ...db.apps.get(APP).data.files, 'app.json': JSON.stringify({ id: APP, api: true, apiBy: 'u2' }) } }, session)).statusCode === 200
      && db.apps.get(APP).data.apiBy === 'u1');
const memberEdit = await call(appHandler, 'PUT', { id: APP }, { name: 'Taken over' }, member);
check('while it is on, a member cannot change the app at all', memberEdit.statusCode === 422 && /only the organization's admin can change it/.test(memberEdit.payload.error), JSON.stringify(memberEdit.payload));
const memberPublish = await call(appHandler, 'PUT', { id: APP }, { access: 'link' }, member);
check('nor open it to anyone with the link', memberPublish.statusCode === 422 && db.apps.get(APP).data.access === 'private');
const guide = await ask({ op: 'api', tool: 'get_platform_guide', args: { topic: 'apps' }, token: tok() });
check('a private app runs a tool as whoever opened it', guide.statusCode === 200 && /legs\.api/.test(guide.payload.text), JSON.stringify(guide.payload).slice(0, 200));
check('a missing argument is said plainly', /needs topic/.test((await ask({ op: 'api', tool: 'get_platform_guide', args: {}, token: tok() })).payload.error || ''));
const tools = await ask({ op: 'api.tools', token: tok() });
const names = (tools.payload.tools || []).map(t => t.name);
check('it lists the MCP tools', tools.statusCode === 200 && names.includes('get_platform_guide') && names.includes('start_call_campaign') && names.includes('create_chatbot'));
check('but never the personal agents\'', !names.some(n => /personal/.test(n)) && (await ask({ op: 'api', tool: 'list_personal_agents', token: tok() })).statusCode === 404);
check('the personal agents\' endpoints are out of reach too', (await ask({ op: 'api.request', method: 'GET', path: 'psa/agents', token: tok() })).statusCode === 400
      && (await ask({ op: 'api.request', method: 'GET', path: '../auth/me', token: tok() })).statusCode === 400);
const me = await ask({ op: 'me', token: tok() });
check('legs.me says who opened it', me.payload.me && me.payload.me.id === 'u1' && me.payload.me.role === 'admin', JSON.stringify(me.payload));
await call(appHandler, 'PUT', { id: APP }, { access: 'link' }, session);
check('open to anyone, "api": true runs nothing', (await ask({ op: 'api', tool: 'get_platform_guide', args: { topic: 'apps' } })).statusCode === 403);
check('and nobody is "me"', (await ask({ op: 'me' })).payload.me === null);
await call(appHandler, 'PUT', { id: APP }, { api: ['get_platform_guide'] }, session);
const listed = await ask({ op: 'api', tool: 'get_platform_guide', args: { topic: 'apps' } });
check('a listed tool runs, as the admin who listed it', listed.statusCode === 200 && db.apps.get(APP).data.apiBy === 'u1');
check('one it does not list is refused', (await ask({ op: 'api', tool: 'list_tables' })).statusCode === 403);
check('and the raw endpoints need "api": true', (await ask({ op: 'api.request', method: 'GET', path: 'tables' })).statusCode === 403);
check('only listed tools are listed', same(((await ask({ op: 'api.tools' })).payload.tools || []).map(t => t.name), ['get_platform_guide']));
check('a member may take the API out', (await call(appHandler, 'PUT', { id: APP }, { api: null }, member)).statusCode === 200 && !db.apps.get(APP).data.api && !db.apps.get(APP).data.apiBy);
const back = db.versions.filter(v => v.app_id === APP && v.data.api).at(-1);
const rolled = await call(versionsHandler, 'POST', { id: APP }, { versionId: back.id }, member);
check('but not put back a version that has it', rolled.statusCode === 403 && !db.apps.get(APP).data.api, JSON.stringify(rolled.payload));
check('without "fetch", no outside API', (await ask({ op: 'fetch', url: 'https://example.com/' })).statusCode === 403);
await call(appHandler, 'PUT', { id: APP }, { fetch: true }, session);
const inside = await ask({ op: 'fetch', url: 'http://127.0.0.1:5432/' });
check('with it, still never the platform\'s own network', inside.statusCode === 502, JSON.stringify(inside.payload));
const page = (await get('/a/leads-desk/')).body;
check('the page handle has legs.api, legs.fetch and legs.me',
      page.includes("window.legs.api=function") && page.includes("call('fetch'") && page.includes("call('me')") && page.includes("call('api.request'"));
await call(appHandler, 'PUT', { id: APP }, { fetch: null }, session);

/* ── phone calls from a button (legs.agent(name).call) ── */
{
  /* Calls already placed, as the database keeps them: one by this app, one by another, one by an automation. */
  const ORG = orgOf('u1');
  const target = (id, via, extra = {}) => ({ id, phone: '+972501234567', name: 'Dana', agent_id: 'agent-1', status: 'done', attempts: 1, duration: 64,
    outcome: 'Booked', outcome_note: '', summary: 'Booked a test drive', details: { day: 'Sunday' }, session_id: 's1', next_at: null, last_status: 'completed',
    campaign_settings: { automation: { automationId: null, runId: null, stepId: null, ...(via ? { via } : {}) } }, placed_at: 'now', campaign_status: 'running', campaign_note: '', ...extra });
  const placed = [
    target('call-mine', { by: 'app', appId: APP }),
    target('call-other', { by: 'app', appId: 'another-app' }),
    target('call-auto', null),
    target('call-waiting', { by: 'app', appId: APP }, { status: 'pending', outcome: '', summary: '', details: {}, session_id: null, attempts: 0, next_at: '2026-12-22T07:00:00.000Z' }),
  ];
  const cancelled = [];
  const realDbCalls = globalThis.__db;
  globalThis.__db = (text, p) => {
    const t = text.replace(/\s+/g, ' ').trim();
    if (t.startsWith('select t.id from call_campaign_targets t join call_campaigns c')) return [];
    if (t.startsWith('select t.id, c.created_at from call_campaign_targets')) return p[0] === ORG
      ? placed.filter(x => x.campaign_settings.automation.via && x.campaign_settings.automation.via.appId === p[1] && (!p[2] || x.phone === p[2])).map(x => ({ id: x.id })) : [];
    if (t.startsWith('select number from phone_numbers where org_id')) return [{ number: '+972521111111' }];
    /* The organization's number, in the platform's Twilio account, which this probe has not set up. */
    if (t.startsWith('select * from phone_numbers where org_id')) return p[0] === ORG ? [{ id: 'num-1', org_id: ORG, number: '+972521111111', twilio_account_id: null }] : [];
    if (t.startsWith('select t.*, c.agent_id')) return p[1] === ORG ? placed.filter(x => x.id === p[0]) : [];
    if (t.startsWith('select * from call_campaign_targets where id')) return placed.filter(x => x.id === p[0]);
    if (t.startsWith('select messages from chat_sessions')) return [{ messages: [{ role: 'assistant', content: 'שלום דנה' }, { role: 'user', content: 'כן' }] }];
    if (t.startsWith("update call_campaign_targets set status = 'skipped', outcome = 'cancelled'")) {
      const x = placed.find(y => y.id === p[0] && y.status === 'pending');
      if (x) { Object.assign(x, { status: 'skipped', outcome: 'cancelled' }); cancelled.push(x.id); }
      return [];
    }
    return realDbCalls(text, p);
  };
  try {
    await call(appHandler, 'PUT', { id: APP }, { access: 'private', agents: { sales: 'agent-1' } }, session);
    check('without "calls", a button cannot place one', (await ask({ op: 'agent.call', name: 'sales', phone: '0501234567', token: tok() })).statusCode === 403);
    check('nor read one', (await ask({ op: 'call.get', id: 'call-mine', token: tok() })).statusCode === 403);
    const byMemberCalls = await call(appHandler, 'PUT', { id: APP }, { calls: true }, member);
    check('only the organization\'s admin switches calls on', byMemberCalls.statusCode === 422 && /only the organization's admin can let an app place phone calls/.test(byMemberCalls.payload.error) && !db.apps.get(APP).data.calls,
          JSON.stringify(byMemberCalls.payload));
    const byAdminCalls = await call(appHandler, 'PUT', { id: APP }, { calls: true }, session);
    check('the admin can', byAdminCalls.statusCode === 200 && db.apps.get(APP).data.calls === true, JSON.stringify(byAdminCalls.payload).slice(0, 200));
    check('calls survive a pull and a push', filesToApp(appToFiles(db.apps.get(APP).data), db.apps.get(APP).data).app.calls === true);
    const withCalls = (calls) => filesToApp({ ...appToFiles(db.apps.get(APP).data), 'app.json': JSON.stringify({ ...JSON.parse(appToFiles(db.apps.get(APP).data)['app.json']), calls }) }, {});
    check('app.json takes calls as true, false or { showWhatWasSaid }', /calls is true, false/.test(withCalls('yes').errors.join(';'))
          && /calls is true, false/.test(withCalls({ showWhatWasSaid: 'yes' }).errors.join(';')) && /calls is true, false/.test(withCalls({ everything: true }).errors.join(';'))
          && withCalls({ showWhatWasSaid: true }).app.calls.showWhatWasSaid === true && withCalls({ showWhatWasSaid: false }).app.calls === true);
    check('showWhatWasSaid survives a pull and a push', JSON.parse(appToFiles({ ...db.apps.get(APP).data, calls: { showWhatWasSaid: true } })['app.json']).calls.showWhatWasSaid === true);
    const memberEditCalls = await call(appHandler, 'PUT', { id: APP }, { name: 'Taken over' }, member);
    check('while calls are on, a member cannot change the app', memberEditCalls.statusCode === 422 && /places phone calls/.test(memberEditCalls.payload.error), JSON.stringify(memberEditCalls.payload));
    check('an agent the app does not link cannot call', (await ask({ op: 'agent.call', name: 'nobody', phone: '0501234567', token: tok() })).statusCode === 404);
    check('a number that is not one is said plainly', /not a phone number/.test((await ask({ op: 'agent.call', name: 'sales', phone: 'call me', token: tok() })).payload.error || ''));
    const notSetUp = await ask({ op: 'agent.call', name: 'sales', phone: '050-1234567', options: { variables: { car_type: 'Mazda 3' } }, token: tok() });
    check('with calls not set up on the platform, the page is told so', notSetUp.statusCode === 503 && /not set up/.test(notSetUp.payload.error), JSON.stringify(notSetUp.payload));
    const mine = await ask({ op: 'call.get', id: 'call-mine', token: tok() });
    check('a private app reads how its call went, what was said too', mine.statusCode === 200 && mine.payload.call.status === 'talked' && mine.payload.call.answered === true
          && mine.payload.call.outcome === 'Booked' && mine.payload.call.fields.day === 'Sunday' && /שלום דנה/.test(mine.payload.call.transcript), JSON.stringify(mine.payload));
    check('never another app\'s call', (await ask({ op: 'call.get', id: 'call-other', token: tok() })).statusCode === 404);
    check('nor an automation\'s', (await ask({ op: 'call.get', id: 'call-auto', token: tok() })).statusCode === 404);
    const waiting = await ask({ op: 'call.get', id: 'call-waiting', token: tok() });
    check('a call not placed yet says when it will be', waiting.payload.call.status === 'waiting' && waiting.payload.call.over === false && waiting.payload.call.callsAt === '2026-12-22T07:00:00.000Z', JSON.stringify(waiting.payload));
    const off = await ask({ op: 'call.cancel', id: 'call-waiting', token: tok() });
    check('and can be called off', off.statusCode === 200 && off.payload.call.status === 'cancelled' && cancelled.includes('call-waiting'), JSON.stringify(off.payload));
    const over = await ask({ op: 'call.cancel', id: 'call-mine', token: tok() });
    check('one that is over is left as it was', over.payload.call.status === 'talked' && cancelled.length === 1);
    await call(appHandler, 'PUT', { id: APP }, { access: 'link' }, session);
    const abroad = await ask({ op: 'agent.call', name: 'sales', phone: '+12025550123' });
    check('open to anyone with the link, only numbers in the calling number\'s country', abroad.statusCode === 403 && /same country/.test(abroad.payload.error), JSON.stringify(abroad.payload));
    const shown = await ask({ op: 'call.get', id: 'call-mine' });
    check('and what was said is not shown there', shown.statusCode === 200 && shown.payload.call.outcome === 'Booked' && shown.payload.call.transcript === undefined
          && shown.payload.call.summary === undefined && shown.payload.call.fields === undefined, JSON.stringify(shown.payload));
    const listedHidden = await ask({ op: 'call.list', phone: '050-1234567' });
    check('legs.calls.list gives this app\'s calls to that number, without what was said', listedHidden.statusCode === 200
          && listedHidden.payload.calls.map(c => c.id).sort().join() === 'call-mine,call-waiting' && listedHidden.payload.calls.every(c => c.transcript === undefined), JSON.stringify(listedHidden.payload).slice(0, 300));
    check('and nothing for another number', (await ask({ op: 'call.list', phone: '052-9999999' })).payload.calls.length === 0);
    const memberSaid = await call(appHandler, 'PUT', { id: APP }, { calls: { showWhatWasSaid: true } }, member);
    check('only the admin chooses to show it to anyone with the link', memberSaid.statusCode === 422 && !(db.apps.get(APP).data.calls && db.apps.get(APP).data.calls.showWhatWasSaid), JSON.stringify(memberSaid.payload).slice(0, 200));
    const adminSaid = await call(appHandler, 'PUT', { id: APP }, { calls: { showWhatWasSaid: true } }, session);
    check('the admin can', adminSaid.statusCode === 200 && db.apps.get(APP).data.calls.showWhatWasSaid === true, JSON.stringify(adminSaid.payload).slice(0, 200));
    const shownNow = await ask({ op: 'call.get', id: 'call-mine' });
    check('then anyone with the link reads what was said on the app\'s own calls', shownNow.statusCode === 200 && /שלום דנה/.test(shownNow.payload.call.transcript || '') && shownNow.payload.call.fields.day === 'Sunday', JSON.stringify(shownNow.payload));
    check('still never another app\'s call', (await ask({ op: 'call.get', id: 'call-other' })).statusCode === 404);
    const listedShown = await ask({ op: 'call.list', phone: '+972501234567' });
    check('and the list shows what was said too', listedShown.payload.calls.some(c => c.id === 'call-mine' && /שלום דנה/.test(c.transcript || '')), JSON.stringify(listedShown.payload).slice(0, 300));
    const abroadStill = await ask({ op: 'agent.call', name: 'sales', phone: '+12025550123' });
    check('and still only numbers in the calling number\'s country', abroadStill.statusCode === 403 && /same country/.test(abroadStill.payload.error), JSON.stringify(abroadStill.payload));
    await call(appHandler, 'PUT', { id: APP }, { calls: true }, session);
    const callPage = (await get('/a/leads-desk/')).body;
    check('the page handle has legs.agent().call and legs.calls', callPage.includes("call('agent.call'") && callPage.includes('window.legs.calls=') && callPage.includes("call('call.get'") && callPage.includes("call('call.list'"));
    await call(appHandler, 'PUT', { id: APP }, { access: 'private' }, session);
    check('a member may take calls out', (await call(appHandler, 'PUT', { id: APP }, { calls: null }, member)).statusCode === 200 && !db.apps.get(APP).data.calls);
    const backCalls = db.versions.filter(v => v.app_id === APP && v.data.calls).at(-1);
    const rolledCalls = await call(versionsHandler, 'POST', { id: APP }, { versionId: backCalls.id }, member);
    check('but not put back a version that has them', rolledCalls.statusCode === 403 && !db.apps.get(APP).data.calls, JSON.stringify(rolledCalls.payload));
  } finally {
    globalThis.__db = realDbCalls;
  }
}
delete world.users.u3;
globalThis.__db = realDbApi;
}

/* ── delete ─────────────────────────────────────────────────────────────── */
check('deleting an app takes it off the air',
      (await call(appHandler, 'DELETE', { id: APP }, null, session)).statusCode === 204 && (await get('/a/leads-desk/')).statusCode === 404);

console.log(`\n${failed ? `${failed} FAILURE(S)` : 'all green'}`);
process.exit(failed ? 1 : 0);

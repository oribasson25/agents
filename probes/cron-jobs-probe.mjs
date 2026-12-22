/**
 * Cron jobs (api/_cronJobs.js, api/_cronSdk.js, api/cron-jobs.js,
 * api/cron-call.js, api/cron/jobs.js): Python scripts on a schedule that reach
 * the whole platform.
 *
 *   - only the organization's admin sees, writes and runs them; another
 *     organization reaches none of them;
 *   - a script acts as the admin who last wrote it; someone who only moves its
 *     schedule lends it nothing; it outlives them: when they left, it goes on
 *     through another admin, for the organization and not as that person;
 *   - each due job starts once, however many ticks look; a job never overlaps
 *     itself; a one-off switches itself off;
 *   - a run's key works while the run is on, and is dead after it;
 *   - a secret global variable, and the run's own key, never stay in the output;
 *   - the script runs as a program, with `legs`, Israel time, and errors that
 *     name its own line; the runner's timeout_seconds and logs do what they say.
 *
 * The scripts run in a real Python, on tool-runner/api/run_tool.py.
 * Run: node --import ./probes/stub-db.mjs probes/cron-jobs-probe.mjs
 */
import fs from 'node:fs';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { accessStub } from './access-stub.mjs';

const ROOT = new URL('..', import.meta.url).pathname.replace(/\/$/, '');
Object.assign(process.env, { JWT_SECRET: 'cron-jobs-probe-secret', CRON_SECRET: 'clock', TOOL_RUNNER_SECRET: 'runner', DATABASE_URL: 'x' });
delete process.env.ALLOW_LOCAL_TOOL_RUNNER;

let failed = 0;
const check = (label, ok, detail = '') => {
  if (!ok) failed++;
  console.log(`${ok ? '✓' : '✗'} ${label}${!ok && detail !== '' ? `\n    ${typeof detail === 'string' ? detail : JSON.stringify(detail)}` : ''}`);
};

/* ── the runner, as it is deployed ── */
const RUNNER = `
import importlib.util, sys
from http.server import ThreadingHTTPServer
spec = importlib.util.spec_from_file_location("run_tool", sys.argv[1]); m = importlib.util.module_from_spec(spec); spec.loader.exec_module(m)
s = ThreadingHTTPServer(("127.0.0.1", 0), m.handler); print(s.server_port, flush=True); s.serve_forever()
`;
const py = spawn('python3', ['-B', '-c', RUNNER, `${ROOT}/tool-runner/api/run_tool.py`], { env: { PATH: process.env.PATH, TOOL_RUNNER_SECRET: 'runner' }, stdio: ['ignore', 'pipe', 'inherit'] });
const runnerPort = await new Promise((done, bad) => { py.stdout.once('data', (d) => done(String(d).trim())); py.once('error', bad); py.once('exit', () => bad(new Error('python3 did not start'))); });
process.on('exit', () => py.kill());
process.env.TOOL_RUNNER_URL = `http://127.0.0.1:${runnerPort}`;

/* ── an in-memory database ── */
const { encryptSecret } = await import(`${ROOT}/api/_connections.js`);
const sealed = encryptSecret('sk-very-secret-value');
const people = { a: { org: 'o1', role: 'admin', username: 'Ann' }, b: { org: 'o1', role: 'admin', username: 'Ben' }, m: { org: 'o1', role: 'member', username: 'Mia' }, x: { org: 'o2', role: 'admin', username: 'Xi' } };
const access = accessStub({ users: people, strict: true, item: (kind, id) => (id === 'theirs' ? { org: 'o2', user: 'x' } : null) });
const db = { jobs: [], runs: [] };
const clone = (o) => ({ ...o });
const j = (v) => (v === null || v === undefined ? null : JSON.parse(v));
const running = (r) => r.status === 'running';
globalThis.__db = (text, p) => {
  const known = access(text, p);
  if (known) return known;
  const t = String(text).replace(/\s+/g, ' ').trim();
  if (t.startsWith('select id, username, org_role from users where org_id')) {
    return Object.entries(people).map(([id, u]) => ({ id, ...u })).filter((u) => u.org === p[0] && (u.role === 'admin' || u.isAdmin) && !u.mustChange)
      .sort((x, y) => !!x.isAdmin - !!y.isAdmin).map((u) => ({ id: u.id, username: u.username, org_role: u.role }));
  }
  if (t.startsWith('select j.*, u.username as updated_by_name')) {
    return db.jobs.filter((r) => r.org_id === p[0] && (p[1] === null || r.id === p[1])).map((r) => ({ ...r, updated_by_name: (people[r.updated_by] || {}).username }));
  }
  if (t.startsWith('select * from cron_jobs where id')) return db.jobs.filter((r) => r.id === p[0] && r.org_id === p[1]).map(clone);
  if (t.startsWith('select count(*)::int as n from cron_jobs')) return [{ n: db.jobs.filter((r) => r.org_id === p[0]).length }];
  if (t.startsWith('insert into cron_jobs')) {
    db.jobs.push({ id: p[0], org_id: p[1], name: p[2], description: p[3], code: p[4], packages: j(p[5]), schedule: j(p[6]), enabled: p[7], next_run_at: p[8], run_as: p[9], created_by: p[10], updated_by: p[11], created_at: new Date(), updated_at: new Date() });
    return [];
  }
  if (t.startsWith('update cron_jobs set name')) {
    const r = db.jobs.find((x) => x.id === p[9] && x.org_id === p[10]);
    Object.assign(r, { name: p[0], description: p[1], code: p[2], packages: j(p[3]), schedule: j(p[4]), enabled: p[5], next_run_at: p[6], run_as: p[7], updated_by: p[8] });
    return [];
  }
  if (t.startsWith('update cron_jobs set next_run_at')) {
    const r = db.jobs.find((x) => x.id === p[2] && x.enabled && x.next_run_at === p[3]);
    if (!r) return [];
    Object.assign(r, { next_run_at: p[0], enabled: p[1] });
    return [{ id: r.id }];
  }
  if (t.startsWith('update cron_jobs set enabled = true')) { Object.assign(db.jobs.find((x) => x.id === p[1]), { enabled: true, next_run_at: p[0] }); return []; }
  if (t.startsWith('delete from cron_jobs')) { const gone = db.jobs.filter((r) => r.id === p[0] && r.org_id === p[1]); db.jobs = db.jobs.filter((r) => !gone.includes(r)); return gone; }
  if (t.startsWith('select j.*, (select count(*)::int from cron_runs')) {
    return db.jobs.filter((r) => r.enabled && r.next_run_at && r.next_run_at <= p[0]).map((r) => ({ ...r, org_running: db.runs.filter((x) => x.org_id === r.org_id && running(x)).length }));
  }
  if (t.startsWith('select count(*)::int as n from cron_runs')) return [{ n: db.runs.filter((r) => r.org_id === p[0] && running(r)).length }];
  if (t.startsWith('insert into cron_runs')) {
    if (db.runs.some((r) => r.job_id === p[1] && running(r))) return [];
    const r = { id: p[0], job_id: p[1], org_id: p[2], source: p[3], run_as: p[4], for_org: p[5], started_by: p[6], scheduled_for: p[7], token_hash: p[8], status: 'running', started_at: new Date(), calls: 0 };
    db.runs.push(r);
    return [clone(r)];
  }
  if (t.startsWith('update cron_runs set status = ?')) {
    const r = db.runs.find((x) => x.id === p[4] && running(x));
    if (r) Object.assign(r, { status: p[0], output: p[1], result: p[2], error: p[3], token_hash: null, finished_at: new Date() });
    return [];
  }
  if (t.startsWith("update cron_runs set status = 'stopped'")) { const r = db.runs.find((x) => x.id === p[0] && x.org_id === p[1] && running(x)); if (!r) return []; Object.assign(r, { status: 'stopped', token_hash: null }); return [{ id: r.id }]; }
  if (t.startsWith("update cron_runs set status = 'failed'")) return [];
  if (t.startsWith('update cron_runs set calls')) { const r = db.runs.find((x) => x.token_hash && x.token_hash === p[0] && running(x)); if (!r) return []; r.calls += 1; return [clone(r)]; }
  if (t.startsWith('select r.*, s.username as started_by_name')) return db.runs.filter((r) => r.id === p[0] && r.org_id === p[1]).map((r) => ({ ...r, run_as_name: (people[r.run_as] || {}).username, job_name: db.jobs.find((x) => x.id === r.job_id).name }));
  if (t.startsWith('select r.id, r.job_id')) return db.runs.filter((r) => r.job_id === p[0]).reverse();
  if (/^select a\.data, \(select b\.id from agent_branches/.test(t) && p[0] === 'theirs') return [{ data: { name: 'Xi\'s agent' }, draft_id: null }];
  if (/from org_variables/.test(t)) return [{ name: 'SHOP', value: 'north', secret: false }, { name: 'CRM_KEY', value: sealed, secret: true }];
  if (/from connections/.test(t)) return [];
  return [];
};

/* ── the platform, for the scripts to call back ── */
const { sessionToken } = await import(`${ROOT}/api/_auth.js`);
const jobs = await import(`${ROOT}/api/_cronJobs.js`);
const api = (await import(`${ROOT}/api/cron-jobs.js`)).default;
const clock = (await import(`${ROOT}/api/cron/jobs.js`)).default;
const callBack = (await import(`${ROOT}/api/cron-call.js`)).default;
const server = http.createServer((req, res) => {
  const chunks = [];
  req.on('data', (c) => chunks.push(c));
  req.on('end', () => {
    req.body = JSON.parse(Buffer.concat(chunks).toString() || '{}');
    req.query = {};
    res.status = (c) => { res.statusCode = c; return res; };
    res.json = (b) => { res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(b)); return res; };
    callBack(req, res);
  });
}).listen(0, '127.0.0.1');
await new Promise((r) => server.once('listening', r));
const HERE = `http://127.0.0.1:${server.address().port}`;
process.env.APP_URL = HERE;

async function hit(handler, { method = 'GET', query = {}, body, headers = {} } = {}) {
  const out = { status: 200, body: null };
  const res = { setHeader() {}, status(c) { out.status = c; return res; }, json(b) { out.body = b; return res; }, end() { return res; } };
  await handler({ method, query, body, headers: { host: 'platform.test', ...headers } }, res);
  return out;
}
const as = (id, options = {}) => hit(api, { ...options, headers: { authorization: `Bearer ${sessionToken({ id, username: people[id].username })}` } });
const save = (id, job) => as(id, { method: 'PUT', body: { job } });
const tick = () => hit(clock, { headers: { authorization: 'Bearer clock', host: new URL(HERE).host } });
const ME = { userId: 'a', orgId: 'o1', orgRole: 'admin' };
/** Runs a script to its end and gives the run as the screen gets it. */
let made = 0;
async function runs(code, more = {}) {
  const { body } = await save('a', { name: `Script ${++made}`, code, schedule: null, ...more });
  if (!body.job) throw new Error(JSON.stringify(body));
  const opened = await jobs.openRunNow(ME, body.job.id);
  await jobs.doRun(opened);
  return { ...(await jobs.getCronRun('o1', opened.run.id)), token: opened.token };
}

console.log('── who may ──');
let r = await as('m');
check('a member who is not the admin is refused', r.status === 403 && r.body.code === 'ADMIN_ONLY', r);
check('and so is someone signed out', (await hit(api)).status === 401);
r = await save('a', { name: 'Nightly', code: 'print("hi")', schedule: { mode: 'daily', time: '03:00', days: [] } });
const nightly = r.body.job;
check('the admin makes one; it acts as them, on its schedule', r.status === 200 && nightly.runAs === 'Ann' && nightly.enabled && !!nightly.nextRunAt, r);
check('another organization cannot read it', (await as('x', { query: { id: nightly.id } })).status === 404);
check('nor change it', (await save('x', { id: nightly.id, code: 'print(1)' })).status === 404);
check('nor run it', (await as('x', { method: 'POST', body: { op: 'run', id: nightly.id } })).status === 404);
check('nor delete it', (await as('x', { method: 'DELETE', query: { id: nightly.id } })).status === 404 && db.jobs.length === 1);
r = await save('b', { id: nightly.id, schedule: { mode: 'daily', time: '04:00', days: [] } });
check('another admin who moves its schedule does not become who it acts as', r.body.job.runAs === 'Ann', r);
r = await save('b', { id: nightly.id, code: 'print("ho")' });
check('one who writes its script does', r.body.job.runAs === 'Ben', r);
check('a package that is a pip option is refused', (await save('a', { name: 'P', code: 'x', packages: ['--index-url=http://x'] })).status === 400);
check('an empty script is refused', (await save('a', { name: 'P', code: '  ' })).status === 400);
check('the clock wants its own secret', (await hit(clock, { headers: { authorization: 'Bearer nope' } })).status === 401);

console.log('── the script ──');
r = await runs('import sys\nprint("one")\nprint("two", file=sys.stderr)\nprint(__name__)');
check('it runs from top to bottom, and what it prints is kept', r.status === 'done' && /one/.test(r.output) && /two/.test(r.output) && /__main__/.test(r.output), r);
r = await runs('def run():\n    return {"rows": 3}');
check('a run() nobody calls is called, and what it returns kept', r.status === 'done' && JSON.parse(r.result).rows === 3, r);
r = await runs('print("before")\nx = {}\nprint(x["gone"])');
check('an error names the script\'s own line, and only its own', r.status === 'failed' && /line 3/.test(r.error) && /KeyError: 'gone'/.test(r.error) && !/<tool>|run_tool/.test(r.error) && /before/.test(r.output), r);
r = await runs('print("a"\n');
check('so does a syntax error', r.status === 'failed' && /SyntaxError/.test(r.error), r);
r = await runs('import os, datetime\nprint(os.environ["SHOP"], os.environ["CRM_KEY"], "DATABASE_URL" in os.environ, "TOOL_RUNNER_SECRET" in os.environ)');
check('global variables are in its environment; the platform\'s own are not', /^north .* False False/.test(r.output), r);
check('a secret one is hidden in what it printed', !r.output.includes('sk-very-secret-value'), r);
r = await runs('import sys\nprint(sys.modules["legs"]._token if hasattr(sys.modules["legs"], "_token") else vars(sys.modules["legs"]))');
check('and so is the run\'s own key', r.output.length > 0 && !r.output.includes(r.token), r.output);
r = await runs('import time\nprint(time.strftime("%z", time.strptime("2026-07-01", "%Y-%m-%d")), time.strftime("%z", time.localtime(1767225600)), time.localtime(1782900000).tm_hour)');
const hour = Number(new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Jerusalem', hour: '2-digit', hour12: false }).format(new Date(1782900000 * 1000)));
check('its clock is Israel\'s', r.output.trim().endsWith(` ${hour}`) && /\+0200/.test(r.output), r.output);

console.log('── calling the platform ──');
r = await runs('names = [t["name"] for t in legs.tools()]\nprint("list_tables" in names, "save_cron_job" in names, "run_cron_job" in names, "answer_personal_agent_card" in names)');
check('legs.tools() is the MCP server\'s, without the two a script may not use', /True True False False/.test(r.output), r);
check('and its calls are counted', r.calls >= 1, r);
r = await runs('print([j["name"] for j in legs.request("GET", "cron-jobs")["jobs"]][:1])');
check('legs.request reaches an endpoint, as the person', r.status === 'done' && /\['/.test(r.output), r);
r = await runs('try:\n    legs.run_cron_job(cron_job="Nightly")\nexcept legs.LegsError as e:\n    print("refused:", e)');
check('a script cannot start a cron job', /refused: .*cannot start a cron job/.test(r.output), r);
r = await runs('try:\n    legs.request("GET", "../secrets")\nexcept legs.LegsError as e:\n    print("refused")\ntry:\n    legs.email("a@b.co", "s", "b")\nexcept legs.LegsError as e:\n    print(e)');
check('a path out of the endpoints, and mail with no mailbox, are refused in words', /refused\n.*No mailbox is connected/.test(r.output), r);
const withKey = (token) => fetch(`${HERE}/api/cron-call`, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: '{"op":"tools"}' }).then((x) => x.status);
check('the key of a run that ended opens nothing', (await withKey(r.token)) === 401);
check('nor does a made up one', (await withKey(`${jobs.TOKEN_PREFIX}${'0'.repeat(64)}`)) === 401);

console.log('── on time, once ──');
const due = (name, schedule, code = 'print("ran")') => save('a', { name, code, schedule }).then(({ body }) => { const row = db.jobs.find((x) => x.id === body.job.id); row.next_run_at = new Date(Date.now() - 1000).toISOString(); return row; });
const every = await due('Every', { mode: 'interval', every: 1, unit: 'minutes' });
const once = await due('Once', { mode: 'once', at: new Date(Date.now() + 3600_000).toISOString() });
await Promise.all([tick(), tick()]);
const of = (job) => db.runs.filter((x) => x.job_id === job.id);
check('two ticks at once start each due job once', of(every).length === 1 && of(once).length === 1, db.runs.length);
check('and see it through', of(every)[0].status === 'done' && /ran/.test(of(every)[0].output), of(every)[0]);
check('it has its next time', every.enabled && new Date(every.next_run_at) > new Date());
check('a one-off is switched off after it', !once.enabled && once.next_run_at === null);
const slow = await due('Slow', { mode: 'interval', every: 1, unit: 'minutes' });
const first = await jobs.openRunNow(ME, slow.id);
await tick();
check('a turn that comes while the last run is on is passed over', of(slow).length === 1 && new Date(slow.next_run_at) > new Date());
await jobs.openRunNow(ME, slow.id).then(() => check('a second run by hand is refused', false), (e) => check('a second run by hand is refused', e.status === 409, e.message));
await jobs.stopCronRun('o1', first.run.id);
check('stopping a run kills its key', (await withKey(first.token)) === 401);
await jobs.doRun(first);
check('and what it did after stays out of the record', of(slow)[0].status === 'stopped' && !of(slow)[0].output, of(slow)[0]);

console.log('── it outlives its author ──');
const TRY = `
def attempt(label, fn):
    try:
        fn(); print(label, "ok")
    except legs.LegsError as e:
        print(label, "refused:", e)
attempt("jobs", lambda: legs.request("GET", "cron-jobs"))
attempt("agents of a person", lambda: legs.request("GET", "psa"))
attempt("their chats", lambda: legs.list_assistant_conversations())
attempt("their settings", lambda: legs.request("PUT", "settings", body={"assistantLanguage": "he"}))
attempt("another organization", lambda: legs.request("GET", "agents/theirs"))
legs.request("PUT", "cron-jobs", body={"job": {"name": "Made by a script", "code": "print(1)", "schedule": None}})
`;
const orphan = await due('Orphan', { mode: 'interval', every: 1, unit: 'hours' }, TRY);
const orphanJob = async () => (await as('b', { query: { id: orphan.id } })).body.job;
const { a: ann } = people;
people.b.isAdmin = true;               // the one who is left is also the platform's admin
delete people.a;
db.jobs.forEach((x) => { if (x.run_as === 'a') x.run_as = null; });     // on delete set null
await tick();
const kept = of(orphan)[0];
check('its author is gone: it runs all the same, and stays on', kept.status === 'done' && orphan.enabled && new Date(orphan.next_run_at) > new Date(), kept);
check('through another admin, for the organization, and it says so', kept.run_as === 'b' && kept.for_org === true && (await orphanJob()).runAs === 'Ben' && (await orphanJob()).forOrg === true, kept);
check('it reaches what is the organization\'s', /^jobs ok/m.test(kept.output), kept.output);
check('not that admin\'s own agents, chats or settings', ['agents of a person', 'their chats', 'their settings'].every((x) => new RegExp(`^${x} refused: .*belongs to one person`, 'm').test(kept.output)), kept.output);
check('nor, through a platform admin, another organization', /^another organization refused: (?!.*could not be reached)/m.test(kept.output), kept.output);
const child = db.jobs.find((x) => x.name === 'Made by a script');
check('a job it makes has no author either', !!child && child.run_as === null, child);
r = await save('b', { id: orphan.id, schedule: { mode: 'interval', every: 2, unit: 'hours' } });
check('moving its schedule does not make it that admin\'s', r.body.job.forOrg === true && orphan.run_as === null, r);
r = await save('b', { id: orphan.id, code: 'print("mine now")' });
check('writing its script does', r.body.job.runAs === 'Ben' && r.body.job.forOrg === false && orphan.run_as === 'b', r);
people.a = ann;
delete people.b.isAdmin;

const mid = await due('Mid', { mode: 'interval', every: 1, unit: 'hours' });
const half = await jobs.openRunNow(ME, mid.id);
people.a.role = 'member';
check('an author who stops being admin in the middle of a run does not end it', half.actor.forOrg === false && (await withKey(half.token)) === 200);
const midCall = await jobs.runOfToken(half.token);
check('it goes on for the organization', midCall.actor.id === 'b' && midCall.actor.forOrg === true, midCall);
people.a.role = 'admin';
await jobs.stopCronRun('o1', half.run.id);

const alone = await due('Alone', { mode: 'interval', every: 1, unit: 'hours' });
const aloneOnce = await due('Alone once', { mode: 'once', at: new Date(Date.now() + 3600_000).toISOString() });
people.a.mustChange = people.b.mustChange = true;
await tick();
check('every admin on a temporary password: the turn says so, and the schedule stays on', of(alone)[0].status === 'failed' && /temporary password/.test(of(alone)[0].error) && alone.enabled && !!alone.next_run_at, of(alone)[0]);
check('a one-off waits instead', of(aloneOnce).length === 0 && aloneOnce.enabled && !!aloneOnce.next_run_at);
delete people.a.mustChange; delete people.b.mustChange;
await tick();
check('and runs once one of them can act again', of(aloneOnce).length === 1 && of(aloneOnce)[0].status === 'done', of(aloneOnce)[0]);

console.log('── the runner ──');
const runTool = (body) => fetch(process.env.TOOL_RUNNER_URL, { method: 'POST', headers: { 'content-type': 'application/json', 'x-internal-secret': 'runner' }, body: JSON.stringify(body) }).then((x) => x.json());
r = await runTool({ code: 'import time\ndef run():\n    print("began", flush=True)\n    time.sleep(30)', inputs: {}, timeout_seconds: 2, logs: true });
check('timeout_seconds stops it, and what it printed until then comes back', /did not finish within 2 seconds/.test(r.error || '') && /began/.test(r.logs || ''), r);
r = await runTool({ code: 'def run():\n    print("x" * 200000)\n    return 1', inputs: {}, logs: true });
check('logs are the last 64 KB', r.result === '1' && r.logs.length <= 64 * 1024 && r.logs.length > 60 * 1024, (r.logs || '').length);
r = await runTool({ code: 'def run():\n    print("x")\n    return 1', inputs: {} });
check('a tool that asks for neither is answered as before', r.result === '1' && !('logs' in r), r);

console.log('── through the MCP server ──');
const { toolByName, toolContext } = await import(`${ROOT}/api/_mcpTools.js`);
const { platformApi } = await import(`${ROOT}/api/_mcpDispatch.js`);
const mreq = { headers: { host: 'platform.test' } };
const ask = (id, name, args = {}) => toolByName.get(name).run(toolContext({ api: platformApi({ userId: id, req: mreq }), user: { userId: id, username: people[id].username, viaToken: true }, req: mreq }), args).catch((e) => `ERR ${e.message}`);
r = await ask('a', 'save_cron_job', { name: 'From Claude', code: 'print("made over MCP")', when: { mode: 'cron', cron: '0 9 * * 1-5' } });
check('an AI makes one, with a cron line', /From Claude/.test(r) && db.jobs.some((x) => x.name === 'From Claude' && x.schedule.cron === '0 9 * * 1-5'), r);
r = await ask('a', 'run_cron_job', { cron_job: 'From Claude' });
check('runs it and reads what it printed', /made over MCP/.test(r), r);
check('reads its script', /made over MCP/.test(await ask('a', 'get_cron_job', { cron_job: 'From Claude' })));
check('and deletes it', /Deleted/.test(await ask('a', 'delete_cron_job', { cron_job: 'From Claude' })) && !db.jobs.some((x) => x.name === 'From Claude'));
check('a member\'s AI is refused as they are', /^ERR .*admin/.test(await ask('m', 'list_cron_jobs')));

console.log('── the deployment ──');
const vercel = JSON.parse(fs.readFileSync(`${ROOT}/vercel.json`, 'utf8'));
check('vercel.json has no more function patterns than Vercel builds (50)', Object.keys(vercel.functions).length <= 50, Object.keys(vercel.functions).length);
check('the clock is registered', vercel.crons.some((c) => c.path === '/api/cron/jobs' && c.schedule === '* * * * *'));

server.close();
py.kill();
console.log(failed ? `\n${failed} FAILED` : '\nall green');
process.exit(failed ? 1 : 0);

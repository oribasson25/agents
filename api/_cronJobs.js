/**
 * Cron jobs: Python scripts an organization keeps, run when their schedule
 * comes due or when someone presses Run, that can do whatever the platform
 * can (migrations/066-cron-jobs.sql).
 *
 * Who. A script reaches everything, so only the organization's admin (or the
 * platform's) sees, writes or runs one. A job acts as `run_as`: the admin who
 * last wrote its code. It outlives them: when they left the organization, or
 * are no longer its admin, its runs go on through another of its admins, for
 * the organization only (`for_org`, api/_mcpDispatch.js): what is that admin's
 * own stays out of the script's reach, because they did not write it. Who it is
 * is decided as each run starts, and again on every call a script makes.
 *
 * Where. The script runs in the tool runner, the separate deployment that
 * holds none of the platform's secrets (api/_toolRunner.js), inside a few
 * lines of Python that give it `legs` (api/_cronSdk.js). It reaches back to
 * /api/cron-call with a key made for that one run: only the key's hash is
 * kept, and it opens nothing once the run is over.
 *
 * When. api/cron/jobs.js looks every minute. A job never overlaps itself (one
 * `running` row per job, held by an index): a turn that comes while the last
 * run is still going is passed over. A run lasts RUN_SECONDS at most.
 */
import crypto from 'node:crypto';
import { sql } from './_db.js';
import { hashToken } from './_auth.js';
import { orgVarsOf, maskVarSecrets } from './_orgVars.js';
import { runToolCode } from './_toolRunner.js';
import { publicBase } from './_automations.js';
import { checkSchedule, scheduleKey, nextRunAfter } from './_schedule.js';
import { PLATFORM_TZ } from './_now.js';
import { CRON_PYTHON } from './_cronSdk.js';

export const CRON_LIMITS = {
  jobs: 100, name: 120, description: 1000, code: 200_000, packages: 30,
  output: 64 * 1024, result: 32 * 1024, error: 8 * 1024,
  runsKept: 300, daysKept: 30,
  orgAtOnce: 10,        // runs of one organization at the same moment
  perTick: 60,          // jobs one tick of the clock starts
};
export const RUN_SECONDS = 240;                 // the runner's MAX_RUN_TIMEOUT
const RUNNER_TIMEOUT_MS = 285 * 1000;           // installing packages, the run, and the answer; under the function's 300 s
export const STALE_AFTER = '6 minutes';         // no run can still be going
export const TOKEN_PREFIX = '8legs_run_';

const ID = /^[\w-]{1,100}$/;
const PACKAGE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}(\[[A-Za-z0-9._,-]{1,100}\])?((===?|!=|<=|>=|~=|<|>)[A-Za-z0-9.*+!_-]{1,50}(,(===?|!=|<=|>=|~=|<|>)[A-Za-z0-9.*+!_-]{1,50}){0,4})?$/;

const fail = (message, status = 400, code = 'BAD_INPUT') => Object.assign(new Error(message), { status, code });
const str = (v) => (typeof v === 'string' ? v : v === undefined || v === null ? '' : String(v));
/* Postgres text holds no NUL, and a script can print one. */
const stored = (v, n) => { const t = str(v).replace(/\u0000/g, ''); return t.length > n ? `${t.slice(0, n)}…` : t; };
const iso = (v) => (v ? new Date(v).toISOString() : null);

/** Whether this person may see, write and run the organization's cron jobs. */
export const mayUseCronJobs = (me) => !!me && !!me.orgId && (me.orgRole === 'admin' || me.isPlatformAdmin);

/*
 * Whom the organization's scripts may act as: its admins, the longest there
 * first, the platform's admin last. Not one who holds a temporary password:
 * every endpoint refuses them until they replace it. An organization never
 * loses its last admin (api/_orgs.js), so there is one as long as it exists.
 */
const adminsOf = (orgId) => sql`
  select id, username, org_role from users
  where org_id = ${orgId} and (org_role = 'admin' or is_admin) and not coalesce(must_change_password, false)
  order by coalesce(is_admin, false), created_at, id
`;

/** Of those: the author, while they still may; otherwise the one who stands in for the organization. */
function actorAmong(admins, authorId) {
  const author = authorId ? admins.find((a) => a.id === authorId) : null;
  if (author) return { id: author.id, username: author.username, forOrg: false };
  const heir = admins.find((a) => a.org_role === 'admin');
  return heir ? { id: heir.id, username: heir.username, forOrg: true } : null;
}

/** The person a job acts as now: { id, username, forOrg }, or null while the organization has no admin who can sign in. */
export const actorOf = async (authorId, orgId) => actorAmong(await adminsOf(orgId), authorId);

const NO_ACTOR = 'No admin of the organization can act for it right now: they hold a temporary password. It runs again, by itself, once one of them signs in and replaces it.';

/* ─────────────────── as people see them ─────────────────── */

function shapeRun(r, { full = false } = {}) {
  return {
    id: r.id, jobId: r.job_id, source: r.source, status: r.status,
    startedAt: iso(r.started_at), finishedAt: iso(r.finished_at), scheduledFor: iso(r.scheduled_for),
    startedBy: r.started_by_name || null, runAs: r.run_as_name || null, forOrg: !!r.for_org, calls: r.calls || 0,
    error: full ? r.error || '' : str(r.error).slice(0, 400),
    ...(full ? { output: r.output || '', result: r.result || '' } : {}),
  };
}

function shapeJob(row, admins, { code = false } = {}) {
  const actor = actorAmong(admins, row.run_as);
  return {
    id: row.id, name: row.name, description: row.description || '',
    ...(code ? { code: row.code || '' } : {}),
    packages: Array.isArray(row.packages) ? row.packages : [],
    schedule: row.schedule || null, enabled: !!row.enabled, nextRunAt: row.enabled ? iso(row.next_run_at) : null,
    runAs: actor ? actor.username : null, forOrg: !!actor && actor.forOrg, updatedBy: row.updated_by_name || null,
    createdAt: iso(row.created_at), updatedAt: iso(row.updated_at),
    lastRun: row.last_run_id ? {
      id: row.last_run_id, status: row.last_status, source: row.last_source, startedAt: iso(row.last_started_at), finishedAt: iso(row.last_finished_at), error: str(row.last_error).slice(0, 400),
    } : null,
  };
}

const jobRows = (orgId, id = null) => sql`
  select j.*, u.username as updated_by_name,
         l.id as last_run_id, l.status as last_status, l.source as last_source, l.started_at as last_started_at,
         l.finished_at as last_finished_at, l.error as last_error
  from cron_jobs j
  left join users u on u.id = j.updated_by
  left join lateral (select id, status, source, started_at, finished_at, error from cron_runs r where r.job_id = j.id order by r.started_at desc limit 1) l on true
  where j.org_id = ${orgId} and (${id}::text is null or j.id = ${id})
  order by lower(j.name), j.created_at
`;

export async function listCronJobs(orgId) {
  const [rows, admins] = await Promise.all([jobRows(orgId), adminsOf(orgId)]);
  return rows.map((r) => shapeJob(r, admins));
}

/** One job with its script and its latest runs (without what they printed: getCronRun). */
export async function getCronJob(orgId, id, { runs = 50 } = {}) {
  if (!ID.test(str(id))) throw fail('No such cron job.', 404, 'NOT_FOUND');
  const [row] = await jobRows(orgId, id);
  if (!row) throw fail('No such cron job.', 404, 'NOT_FOUND');
  const list = await sql`
    select r.id, r.job_id, r.source, r.status, r.started_at, r.finished_at, r.scheduled_for, r.calls, r.error, r.for_org,
           s.username as started_by_name, a.username as run_as_name
    from cron_runs r left join users s on s.id = r.started_by left join users a on a.id = r.run_as
    where r.job_id = ${row.id} order by r.started_at desc limit ${Math.min(200, Math.max(1, Number(runs) || 50))}
  `;
  return { job: shapeJob(row, await adminsOf(orgId), { code: true }), runs: list.map((r) => shapeRun(r)) };
}

/** One run, with what it printed and returned. */
export async function getCronRun(orgId, runId) {
  if (!ID.test(str(runId))) throw fail('No such run.', 404, 'NOT_FOUND');
  const [r] = await sql`
    select r.*, s.username as started_by_name, a.username as run_as_name, j.name as job_name
    from cron_runs r join cron_jobs j on j.id = r.job_id left join users s on s.id = r.started_by left join users a on a.id = r.run_as
    where r.id = ${runId} and r.org_id = ${orgId}
  `;
  if (!r) throw fail('No such run.', 404, 'NOT_FOUND');
  return { ...shapeRun(r, { full: true }), jobName: r.job_name };
}

/* ─────────────────── writing them ─────────────────── */

function cleanPackages(input) {
  const list = (Array.isArray(input) ? input : str(input).split(/[\n,]+(?![<>=!~])/)).map((p) => str(p).trim()).filter(Boolean);
  if (list.length > CRON_LIMITS.packages) throw fail(`A script takes up to ${CRON_LIMITS.packages} packages.`);
  for (const p of list) if (!PACKAGE.test(p)) throw fail(`"${p.slice(0, 80)}" is not a pip package name (requests, pandas==2.2.2).`);
  return [...new Set(list)];
}

/**
 * Creates or changes a job: `{ id?, name, description, code, packages,
 * schedule, enabled }`; what is left out keeps its value. `schedule: null` is
 * a job that runs only when someone runs it. Only a schedule that really
 * changed, or a job switched back on, counts again from now.
 */
export async function saveCronJob(me, input, now = new Date()) {
  const src = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
  let was = null;
  if (src.id) {
    if (!ID.test(str(src.id))) throw fail('No such cron job.', 404, 'NOT_FOUND');
    [was] = await sql`select * from cron_jobs where id = ${str(src.id)} and org_id = ${me.orgId}`;
    if (!was) throw fail('No such cron job.', 404, 'NOT_FOUND');
  }
  const given = (k) => src[k] !== undefined;
  const name = (given('name') ? str(src.name) : str(was && was.name)).trim().slice(0, CRON_LIMITS.name);
  if (!name) throw fail('Give the cron job a name.');
  const code = given('code') ? str(src.code).replace(/\r\n?/g, '\n').replace(/\u0000/g, '') : str(was && was.code);
  if (!code.trim()) throw fail('The script is empty.');
  if (code.length > CRON_LIMITS.code) throw fail(`A script is at most ${CRON_LIMITS.code.toLocaleString('en-US')} characters.`);
  const description = (given('description') ? str(src.description) : str(was && was.description)).trim().slice(0, CRON_LIMITS.description);
  const packages = given('packages') ? cleanPackages(src.packages) : ((was && was.packages) || []);

  let schedule = was ? was.schedule || null : null;
  let nextRunAt = was ? was.next_run_at : null;
  let enabled = given('enabled') ? src.enabled === true : was ? !!was.enabled : true;
  const changed = given('schedule') && (src.schedule === null ? schedule !== null : !schedule || scheduleKey(src.schedule) !== scheduleKey(schedule));
  if (changed && src.schedule === null) { schedule = null; nextRunAt = null; }
  else if (changed) {
    ({ schedule, nextRunAt } = checkSchedule(src.schedule, now));
    /* A one-off given a new time is meant to run, though the last one switched it off. */
    if (schedule.mode === 'once' && !given('enabled')) enabled = true;
  } else if (schedule && enabled && (!was.enabled || !was.next_run_at)) {
    if (schedule.mode === 'once' && new Date(schedule.at).getTime() < now.getTime() - 60 * 1000) {
      throw fail('Its one time to run has passed. Give it a new time to switch it back on.');
    }
    ({ nextRunAt } = checkSchedule(schedule, now));
  }

  /* It acts as whoever wrote what it runs. Someone who only moves its schedule
     lends it nothing. What a script writes for the organization has no author. */
  const wrote = !was || code !== was.code || JSON.stringify(packages) !== JSON.stringify(was.packages || []);
  const runAs = !wrote ? was.run_as : me.forOrg ? null : me.userId;

  const id = was ? was.id : `job-${crypto.randomUUID()}`;
  if (was) {
    await sql`
      update cron_jobs set name = ${name}, description = ${description}, code = ${code}, packages = ${JSON.stringify(packages)}::jsonb,
        schedule = ${schedule ? JSON.stringify(schedule) : null}::jsonb, enabled = ${enabled}, next_run_at = ${iso(nextRunAt)},
        run_as = ${runAs}, updated_by = ${me.userId}, updated_at = now()
      where id = ${id} and org_id = ${me.orgId}
    `;
  } else {
    const [{ n }] = await sql`select count(*)::int as n from cron_jobs where org_id = ${me.orgId}`;
    if (n >= CRON_LIMITS.jobs) throw fail(`An organization can have up to ${CRON_LIMITS.jobs} cron jobs.`, 400, 'LIMIT');
    await sql`
      insert into cron_jobs (id, org_id, name, description, code, packages, schedule, enabled, next_run_at, run_as, created_by, updated_by)
      values (${id}, ${me.orgId}, ${name}, ${description}, ${code}, ${JSON.stringify(packages)}::jsonb, ${schedule ? JSON.stringify(schedule) : null}::jsonb,
              ${enabled}, ${iso(nextRunAt)}, ${runAs}, ${me.userId}, ${me.userId})
    `;
  }
  return (await getCronJob(me.orgId, id, { runs: 1 })).job;
}

export async function deleteCronJob(orgId, id) {
  const [gone] = ID.test(str(id)) ? await sql`delete from cron_jobs where id = ${str(id)} and org_id = ${orgId} returning id, name` : [];
  if (!gone) throw fail('No such cron job.', 404, 'NOT_FOUND');
  return gone;
}

/* ─────────────────── running them ─────────────────── */

/**
 * Opens a run of a job and makes the key its script calls back with. Null
 * when the job is already running. `work` (doRun) does the rest.
 */
async function openRun(job, { source, userId = null, scheduledFor = null }) {
  const token = `${TOKEN_PREFIX}${crypto.randomBytes(32).toString('hex')}`;
  const actor = await actorOf(job.run_as, job.org_id);
  const [run] = await sql`
    insert into cron_runs (id, job_id, org_id, source, run_as, for_org, started_by, scheduled_for, token_hash)
    values (${`run-${crypto.randomUUID()}`}, ${job.id}, ${job.org_id}, ${source}, ${actor ? actor.id : null}, ${!!actor && actor.forOrg}, ${userId}, ${iso(scheduledFor)}, ${hashToken(token)})
    on conflict (job_id) where status = 'running' do nothing
    returning *
  `;
  return run ? { job, run, token, actor } : null;
}

/** The end of a run: what it printed, returned, or why it failed. Nothing, if someone stopped it meanwhile. Its key is dead either way. */
async function closeRun(run, { status, output = '', result = '', error = '' }) {
  const text = str(output).replace(/\u0000/g, '');
  await sql`
    update cron_runs set status = ${status}, finished_at = now(), token_hash = null,
      output = ${text.slice(-CRON_LIMITS.output)}, result = ${stored(result, CRON_LIMITS.result)}, error = ${stored(error, CRON_LIMITS.error)}
    where id = ${run.id} and status = 'running'
  `;
}

/* The runner speaks of "the tool"; the person who reads this wrote a script. */
function runnerSays(error) {
  const text = str(error);
  const late = /did not finish within (\d+) seconds/.exec(text);
  if (late) return `The script was stopped: it did not finish within ${late[1]} seconds. Do the work in smaller parts, or let an automation do the long part.`;
  if (/stopped without returning/.test(text)) return 'The script ended abruptly: it may have run out of memory, or stopped its own process.';
  return text.replace(/^(Runtime|Compilation) error: /, '');
}

/** Runs what openRun opened, to its end. Never throws. */
export async function doRun({ job, run, token, actor }, { host = null, fetch: doFetch } = {}) {
  let hide = [token];
  const close = ({ status, ...said }) => closeRun(run, { status, ...maskVarSecrets(said, hide) }).catch((err) => console.error('[cron jobs] could not close', run.id, err.message));
  try {
    if (!actor) return await close({ status: 'failed', error: NO_ACTOR });
    const vars = await orgVarsOf(job.org_id);
    hide = [token, ...vars.secrets];
    const base = publicBase(host);
    const said = await runToolCode({
      code: CRON_PYTHON,
      inputs: {
        script: job.code, base: base || '', token, zone: PLATFORM_TZ,
        job: { id: job.id, name: job.name, run_id: run.id, source: run.source, scheduled_for: iso(run.scheduled_for) },
      },
      packages: Array.isArray(job.packages) ? job.packages : [],
      envVars: vars.values, baseUrl: base, timeoutMs: RUNNER_TIMEOUT_MS, timeoutSeconds: RUN_SECONDS, logs: true,
      ...(doFetch ? { fetch: doFetch } : {}),
    });
    const output = said.logs || '';
    if (said.error) return await close({ status: 'failed', output, error: runnerSays(said.error) });
    let end = null;
    try { end = JSON.parse(said.result); } catch { /* not the wrapper's own words */ }
    if (!end || typeof end !== 'object') return await close({ status: 'failed', output, error: 'The script ended without saying how.' });
    return await close(end.ok ? { status: 'done', output, result: end.result } : { status: 'failed', output, error: end.error || 'The script failed.' });
  } catch (err) {
    console.error('[cron jobs] run', run.id, err.message);
    const late = err.name === 'TimeoutError' || err.name === 'AbortError';
    return close({ status: 'failed', error: late ? 'The code runner did not answer in time.' : `The script could not be run: ${err.message}` });
  }
}

/** Starts a job now, by hand. Returns what doRun works; the caller keeps it going. */
export async function openRunNow(me, id, source = 'manual') {
  const [job] = ID.test(str(id)) ? await sql`select * from cron_jobs where id = ${str(id)} and org_id = ${me.orgId}` : [];
  if (!job) throw fail('No such cron job.', 404, 'NOT_FOUND');
  await sweepCronRuns(job.id);
  const [{ n }] = await sql`select count(*)::int as n from cron_runs where org_id = ${me.orgId} and status = 'running'`;
  if (n >= CRON_LIMITS.orgAtOnce) throw fail(`${n} cron jobs are running right now, the most an organization runs at once. Wait for one to finish.`, 429, 'BUSY');
  const opened = await openRun(job, { source, userId: me.userId });
  if (!opened) throw fail('It is already running. Wait for it to finish, or stop it.', 409, 'RUNNING');
  return opened;
}

/** Stops a run: its script can no longer reach the platform, and what it does after this is not kept. */
export async function stopCronRun(orgId, runId) {
  const [r] = ID.test(str(runId)) ? await sql`
    update cron_runs set status = 'stopped', finished_at = now(), token_hash = null
    where id = ${str(runId)} and org_id = ${orgId} and status = 'running' returning id
  ` : [];
  if (!r) throw fail('That run is not running.', 409, 'NOT_RUNNING');
}

/** Runs whose function died before it could say how they ended. */
export async function sweepCronRuns(jobId = null) {
  await sql`
    update cron_runs set status = 'failed', finished_at = now(), token_hash = null,
      error = 'The run stopped answering, so how it ended is not known.'
    where status = 'running' and started_at < now() - ${STALE_AFTER}::interval and (${jobId}::text is null or job_id = ${jobId})
  `;
}

/**
 * Opens a run for every job whose time has come. Each job is claimed by moving
 * its next time on, which only one tick can do; what is over an organization's
 * share waits for the next minute, still due.
 */
export async function openDueJobs(now = new Date()) {
  const due = await sql`
    select j.*, (select count(*)::int from cron_runs r where r.org_id = j.org_id and r.status = 'running') as org_running
    from cron_jobs j
    where j.enabled and j.next_run_at is not null and j.next_run_at <= ${now.toISOString()}
    order by j.next_run_at, j.id limit 500
  `;
  const taken = new Map();
  const opened = [];
  for (const job of due) {
    if (opened.length >= CRON_LIMITS.perTick) break;
    const running = taken.has(job.org_id) ? taken.get(job.org_id) : Number(job.org_running) || 0;
    if (running >= CRON_LIMITS.orgAtOnce) continue;
    try {
      const once = !!job.schedule && job.schedule.mode === 'once';
      /* A one-off has no other turn to try on, so with no admin to act through it waits, still due. */
      if (once && !(await actorOf(job.run_as, job.org_id))) continue;
      let next = null;
      if (job.schedule && !once) next = nextRunAfter(job.schedule, job.next_run_at, now, PLATFORM_TZ);
      const [claimed] = await sql`
        update cron_jobs set next_run_at = ${iso(next)}, enabled = ${!once}
        where id = ${job.id} and enabled and next_run_at = ${iso(job.next_run_at)} returning id
      `;
      if (!claimed) continue;
      const run = await openRun(job, { source: 'schedule', scheduledFor: job.next_run_at });
      if (!run) {
        /* The last one is still going: this turn is passed over. A one-off has no other turn, so it tries again in a minute. */
        if (once) await sql`update cron_jobs set enabled = true, next_run_at = ${new Date(now.getTime() + 60_000).toISOString()} where id = ${job.id}`;
        continue;
      }
      taken.set(job.org_id, running + 1);
      opened.push(run);
    } catch (err) {
      console.error('[cron jobs] could not start', job.id, err.message);
    }
  }
  return opened;
}

/** Runs kept: the last month's, and at most CRON_LIMITS.runsKept of one job. */
export async function pruneCronRuns() {
  await sql`
    delete from cron_runs where status <> 'running' and (
      started_at < now() - ${`${CRON_LIMITS.daysKept} days`}::interval
      or id in (select id from (select id, row_number() over (partition by job_id order by started_at desc) as n from cron_runs) x where n > ${CRON_LIMITS.runsKept})
    )
  `;
}

/* ─────────────────── a script calling back ─────────────────── */

/**
 * The run a key belongs to, and the person it acts as; null when the key opens
 * nothing (any more). Counts the call. A run that began as its author goes on
 * for the organization when they leave in the middle of it; one that began for
 * the organization stays so.
 */
export async function runOfToken(token) {
  if (!str(token).startsWith(TOKEN_PREFIX)) return null;
  const [run] = await sql`
    update cron_runs set calls = calls + 1
    where token_hash = ${hashToken(str(token))} and status = 'running' and started_at > now() - ${STALE_AFTER}::interval
    returning id, job_id, org_id, run_as, for_org
  `;
  if (!run) return null;
  const actor = await actorOf(run.run_as, run.org_id);
  return actor ? { run, actor: { ...actor, forOrg: actor.forOrg || !!run.for_org } } : null;
}

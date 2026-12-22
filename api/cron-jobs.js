import { requireSession } from './_auth.js';
import { member } from './_access.js';
import {
  mayUseCronJobs, listCronJobs, getCronJob, getCronRun, saveCronJob, deleteCronJob, openRunNow, doRun, stopCronRun, CRON_LIMITS, RUN_SECONDS,
} from './_cronJobs.js';

/**
 * The organization's cron jobs (api/_cronJobs.js), on the Cron jobs screen and
 * through the MCP server. Its admin's alone: a script reaches everything the
 * admin can.
 *
 *   GET                     → { jobs }
 *   GET ?id=<job>           → { job, runs }          the script, and its latest runs
 *   GET ?run=<run>          → { run }                with what it printed and returned
 *   PUT { job }             → { job }                creates (no id) or changes it
 *   POST { op: 'run', id }  → { run }                starts it; it goes on after the answer
 *   POST { op: 'stop', run } → { ok: true }
 *   DELETE ?id=<job>        → { ok: true, deleted }
 */
export default async function handler(req, res) {
  const user = await requireSession(req, res);
  if (!user) return;
  const me = await member(user);
  if (!me || !me.orgId) return res.status(401).json({ error: 'unauthorized' });
  if (!mayUseCronJobs(me)) return res.status(403).json({ error: 'Only the organization\'s admin can use cron jobs: a script reaches everything in it.', code: 'ADMIN_ONLY' });

  const query = req.query || {};
  const body = req.body && typeof req.body === 'object' ? req.body : {};
  try {
    if (req.method === 'GET') {
      if (query.run) return res.json({ run: await getCronRun(me.orgId, String(query.run)) });
      if (query.id) return res.json(await getCronJob(me.orgId, String(query.id), { runs: query.runs }));
      return res.json({ jobs: await listCronJobs(me.orgId), limits: { seconds: RUN_SECONDS, jobs: CRON_LIMITS.jobs } });
    }
    if (req.method === 'PUT') return res.json({ job: await saveCronJob(me, body.job) });
    if (req.method === 'DELETE') {
      const gone = await deleteCronJob(me.orgId, String(query.id || ''));
      return res.json({ ok: true, deleted: gone.id, name: gone.name });
    }
    if (req.method === 'POST' && body.op === 'run') {
      const opened = await openRunNow(me, body.id, user.via === 'mcp' ? 'mcp' : 'manual');
      const work = doRun(opened, { host: req.headers.host });
      try {
        const { waitUntil } = await import('@vercel/functions');
        waitUntil(work);
      } catch { /* not inside a Vercel request: the promise runs on its own */ }
      return res.json({ run: { id: opened.run.id, jobId: opened.job.id, status: 'running', startedAt: new Date(opened.run.started_at || Date.now()).toISOString() } });
    }
    if (req.method === 'POST' && body.op === 'stop') {
      await stopCronRun(me.orgId, body.run);
      return res.json({ ok: true });
    }
    if (req.method === 'POST') return res.status(400).json({ error: 'op is "run" or "stop".' });
    return res.status(405).end();
  } catch (err) {
    if (err.status) return res.status(err.status).json({ error: err.message, code: err.code });
    console.error('[cron jobs] error:', err.message);
    return res.status(500).json({ error: 'Something went wrong. Please try again.' });
  }
}

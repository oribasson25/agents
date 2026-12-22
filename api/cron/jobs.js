import { workerAuthorized } from '../_waControl.js';
import { openDueJobs, doRun, sweepCronRuns, pruneCronRuns } from '../_cronJobs.js';

/**
 * Every minute: start the cron jobs whose time has come (api/_cronJobs.js) and
 * see them through, side by side. Each is claimed before it runs, so a tick
 * that overlaps the last one starts nothing twice, and a run ends before this
 * function's 300 seconds do.
 */
export default async function handler(req, res) {
  if (!workerAuthorized(req)) return res.status(401).json({ error: 'unauthorized' });
  if (req.method !== 'GET' && req.method !== 'POST') return res.status(405).end();

  const now = new Date();
  await sweepCronRuns().catch((err) => console.error('[cron jobs] sweep', err.message));
  const opened = await openDueJobs(now).catch((err) => { console.error('[cron jobs] due', err.message); return []; });
  await Promise.all(opened.map((o) => doRun(o, { host: req.headers.host })));
  /* Once an hour, by the minute this tick started. */
  if (now.getUTCMinutes() === 7) await pruneCronRuns().catch((err) => console.error('[cron jobs] prune', err.message));
  return res.json({ ran: opened.length });
}

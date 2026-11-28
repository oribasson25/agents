import { workerAuthorized } from '../_waControl.js';
import { fireDueTasks } from '../_psa.js';

/* This function's maxDuration (vercel.json) and what is kept back from it. */
const MAX_DURATION_MS = 300 * 1000;
const MARGIN_MS = 40 * 1000;

/**
 * Every minute: runs the Personal Service Agents Group schedules that came
 * due. Each is claimed and moved on to its next run before it is worked, so
 * an overlapping tick never runs one twice and a run that dies does not fire
 * again every minute.
 */
export default async function handler(req, res) {
  if (!workerAuthorized(req)) return res.status(401).json({ error: 'unauthorized' });
  if (req.method !== 'GET' && req.method !== 'POST') return res.status(405).end();
  try {
    const ran = await fireDueTasks({ budgetMs: MAX_DURATION_MS - MARGIN_MS, req });
    return res.json({ ran: ran.length, results: ran });
  } catch (err) {
    console.error('[psa] cron', err.message);
    return res.status(500).json({ error: err.message });
  }
}

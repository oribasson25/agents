import { workerAuthorized } from '../_waControl.js';
import { runAnalyzerTick } from '../_analyzer.js';

/**
 * Every minute: the recordings sent to analyzers that are due (a job whose
 * function died, or that failed and waits to be tried again), callbacks due
 * again, and the audio past its two days (only the text is kept after that).
 * See api/_analyzer.js.
 */
export default async function handler(req, res) {
  if (!workerAuthorized(req)) return res.status(401).json({ error: 'unauthorized' });
  if (req.method !== 'GET' && req.method !== 'POST') return res.status(405).end();
  try {
    return res.json(await runAnalyzerTick());
  } catch (err) {
    if (err.code === '42P01') return res.json({ skipped: 'migration 062 has not run' });
    console.error('[analyzer] cron', err.message);
    return res.status(500).json({ error: err.message });
  }
}

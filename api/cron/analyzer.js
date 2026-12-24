import { workerAuthorized } from '../_waControl.js';
import { runAnalyzerTick } from '../_analyzer.js';
import { forgetOldRecordings } from '../_testRecording.js';

/**
 * Every minute: the recordings sent to analyzers that are due (a job whose
 * function died, or that failed and waits to be tried again), callbacks due
 * again, and the audio past its two days (only the text is kept after that).
 * See api/_analyzer.js. Recordings of voice tests past their 30 days go here
 * too (api/_testRecording.js).
 */
export default async function handler(req, res) {
  if (!workerAuthorized(req)) return res.status(401).json({ error: 'unauthorized' });
  if (req.method !== 'GET' && req.method !== 'POST') return res.status(405).end();
  const forgotten = await forgetOldRecordings().catch((err) => { console.error('[test recording] cron', err.message); return 0; });
  try {
    return res.json({ ...(await runAnalyzerTick()), testRecordingParts: forgotten });
  } catch (err) {
    if (err.code === '42P01') return res.json({ skipped: 'migration 062 has not run' });
    console.error('[analyzer] cron', err.message);
    return res.status(500).json({ error: err.message });
  }
}

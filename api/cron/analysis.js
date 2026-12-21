import { workerAuthorized } from '../_waControl.js';
import { runAnalysisTick } from '../_analysis.js';

/**
 * Every minute: analyzes the conversations that ended, of the AI Agents that
 * have conversation analysis on (api/_analysis.js). Each conversation is
 * claimed by the statement that picks it, so an overlapping tick never reads
 * one twice.
 */
export default async function handler(req, res) {
  if (!workerAuthorized(req)) return res.status(401).json({ error: 'unauthorized' });
  if (req.method !== 'GET' && req.method !== 'POST') return res.status(405).end();
  try {
    return res.json(await runAnalysisTick());
  } catch (err) {
    console.error('[analysis] cron', err.message);
    return res.status(500).json({ error: err.message });
  }
}

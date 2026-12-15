import { workerAuthorized } from '../_waControl.js';
import { appBaseUrl } from '../_agentRunner.js';
import { tick } from '../_campaigns.js';

/* This function's maxDuration (vercel.json) and what is kept back from it. */
const MAX_DURATION_MS = 120 * 1000;
const MARGIN_MS = 20 * 1000;

/**
 * Every minute: place the calls the running call campaigns have due
 * (api/_campaigns.js tick), within their hours, a few at a time.
 */
export default async function handler(req, res) {
  if (!workerAuthorized(req)) return res.status(401).json({ error: 'unauthorized' });
  if (req.method !== 'GET' && req.method !== 'POST') return res.status(405).end();
  try {
    const report = await tick({ baseUrl: appBaseUrl(req), budgetMs: MAX_DURATION_MS - MARGIN_MS - 15000 });
    return res.json(report);
  } catch (err) {
    console.error('[campaigns] tick failed:', err.message);
    return res.status(500).json({ error: err.message });
  }
}

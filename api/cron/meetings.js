import { workerAuthorized } from '../_waControl.js';
import { sweepMeetings } from '../_meetings.js';

/**
 * Every minute (api/_meetings.js sweepMeetings): ends the meetings past their
 * hour and the ones everybody left, makes the summaries that wait, and once an
 * hour forgets recordings past their 30 days.
 */
export default async function handler(req, res) {
  if (!workerAuthorized(req)) return res.status(401).json({ error: 'unauthorized' });
  if (req.method !== 'GET' && req.method !== 'POST') return res.status(405).end();
  try {
    return res.json(await sweepMeetings(new Date()));
  } catch (err) {
    /* Before migration 074 there is nothing to sweep. */
    if (err.code === '42P01' || err.code === '42703') return res.json({ ready: false });
    console.error('[meetings] sweep:', err.message);
    return res.status(500).json({ error: 'sweep failed' });
  }
}

import { workerAuthorized } from '../_waControl.js';
import { runTaggingTick } from '../_tags.js';

/**
 * Every minute: reads the conversations that went quiet and the automation
 * runs that finished, for organizations with AI tags due on them, and writes
 * their tags (api/_tags.js). Each item is claimed by the statement that picks
 * it, so an overlapping tick never reads one twice.
 */
export default async function handler(req, res) {
  if (!workerAuthorized(req)) return res.status(401).json({ error: 'unauthorized' });
  if (req.method !== 'GET' && req.method !== 'POST') return res.status(405).end();
  try {
    return res.json(await runTaggingTick());
  } catch (err) {
    console.error('[tagging] cron', err.message);
    return res.status(500).json({ error: err.message });
  }
}

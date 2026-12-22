import { workerAuthorized } from '../_waControl.js';
import { runKnowledgeTick } from '../_knowledge.js';

/**
 * Every minute: indexes the documents that have no index yet (from before
 * migration 065, or a crawl's pages) and finishes the ones that were left half
 * done (api/_knowledge.js). Each document is claimed by the statement that
 * picks it, so an overlapping tick never does one twice. Does nothing until
 * migration 065 has run.
 */
export default async function handler(req, res) {
  if (!workerAuthorized(req)) return res.status(401).json({ error: 'unauthorized' });
  if (req.method !== 'GET' && req.method !== 'POST') return res.status(405).end();
  try {
    return res.json(await runKnowledgeTick());
  } catch (err) {
    if (['42P01', '42703'].includes(err.code)) return res.json({ waiting: 'migration 065' });
    console.error('[knowledge] cron', err.message);
    return res.status(500).json({ error: err.message });
  }
}

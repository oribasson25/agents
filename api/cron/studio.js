import { workerAuthorized } from '../_waControl.js';
import { advanceJobs } from '../_studioGen.js';
import { sql } from '../_db.js';
import { dropStaleUploads } from '../_studioStore.js';

/* This function's maxDuration (vercel.json) and what is kept back from it. */
const BUDGET_MS = 240 * 1000;

/**
 * Every minute: moves on the clips 8Legs Studio is waiting for (api/_studioGen.js
 * advanceJobs) — asks OpenRouter about each, downloads the finished ones and
 * settles what they cost — and marks a video ready once its last clip is in.
 */
export default async function handler(req, res) {
  if (!workerAuthorized(req)) return res.status(401).json({ error: 'unauthorized' });
  if (req.method !== 'GET' && req.method !== 'POST') return res.status(405).end();
  const started = Date.now();
  let moved = 0;
  try {
    while (Date.now() - started < BUDGET_MS) {
      const n = await advanceJobs({ limit: 4 });
      moved += n;
      if (!n) break;
    }
    const done = await sql`
      update studio_creations c set status = 'ready', updated_at = now()
      where c.status = 'making' and c.kind = 'video'
        and not exists (select 1 from studio_jobs j where j.creation_id = c.id and j.status in ('pending', 'running'))
        and c.updated_at < now() - interval '30 seconds'
      returning c.id
    `;
    /* Files whose upload never finished, a day on. */
    const dropped = await dropStaleUploads().catch(() => 0);
    return res.json({ moved, ready: done.length, dropped });
  } catch (err) {
    console.error('[studio] cron failed:', err.message);
    return res.status(500).json({ error: err.message });
  }
}

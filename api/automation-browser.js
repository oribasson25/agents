import { isInternalCall } from './_auth.js';
import { runBrowser } from './_browserRun.js';

/*
 * Runs an automation's Browser step: opens a site in a headless browser and
 * does the step's actions (api/_browserRun.js). Internal only
 * (X-Internal-Secret). Kept apart so Chromium is bundled with this function
 * alone.
 *
 *   POST { url, actions, timeoutSeconds }
 *
 * Answers the result, or { error, output } (200) when the site or an action
 * did not go as written: output holds what was read before it.
 */
export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).end();
  if (!isInternalCall(req)) return res.status(401).json({ error: 'unauthorized' });
  const b = req.body || {};
  try {
    return res.json(await runBrowser({ url: b.url, actions: Array.isArray(b.actions) ? b.actions : [], timeoutSeconds: b.timeoutSeconds }));
  } catch (err) {
    return res.json({ error: String((err && err.message) || err).slice(0, 1000), output: err && err.output ? err.output : null });
  }
}

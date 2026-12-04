import { requireSession } from './_auth.js';
import { listDashboards, createDashboard, OVERVIEW } from './_dashboards.js';
import { replyError } from './_monitorHttp.js';

/**
 * The dashboards this person may open — the built-in Overview first, then the
 * organization's and their own private ones — and making one.
 *
 *   GET  → { dashboards, canCreate }
 *   POST { name, description, visibility: 'org' | 'private', spec: { range, widgets } }
 */
export default async function handler(req, res) {
  const user = await requireSession(req, res);
  if (!user) return;
  try {
    if (req.method === 'GET') {
      const list = await listDashboards(user);
      return res.json({ ...list, dashboards: [{ ...OVERVIEW, canEdit: false, visibility: 'org' }, ...list.dashboards] });
    }
    if (req.method === 'POST') return res.json(await createDashboard(user, req.body || {}));
  } catch (err) {
    return replyError(res, err, 'dashboards');
  }
  return res.status(405).end();
}

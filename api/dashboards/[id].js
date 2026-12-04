import { requireSession } from '../_auth.js';
import { getDashboard, updateDashboard, deleteDashboard, computeSpec, OVERVIEW } from '../_dashboards.js';
import { replyError } from '../_monitorHttp.js';

/**
 * One dashboard, by id or name ('overview' is the built-in one).
 *
 *   GET ?data=1&range=7d  → the dashboard, with `computed`: every widget's numbers
 *   PUT { name, description, visibility, spec }
 *   DELETE
 *   POST /api/dashboards/preview { spec, range } → numbers for a spec not saved
 *        yet, for the widget editor
 */
export default async function handler(req, res) {
  const user = await requireSession(req, res);
  if (!user) return;
  const id = String(req.query.id || '');
  try {
    if (req.method === 'POST' && id === 'preview') {
      const b = req.body || {};
      return res.json(await computeSpec(user, b.spec, { range: b.range || null }));
    }
    if (req.method === 'GET') {
      const board = id.toLowerCase() === 'overview' ? { ...OVERVIEW, canEdit: false, visibility: 'org' } : await getDashboard(user, id);
      if (!board) return res.status(404).json({ error: 'Dashboard not found' });
      if (req.query.data !== '1') return res.json(board);
      return res.json({ ...board, computed: await computeSpec(user, board.spec, { range: req.query.range || null }) });
    }
    if (id.toLowerCase() === 'overview') return res.status(403).json({ error: 'The Overview is built in. Duplicate it to make one you can change.', code: 'READ_ONLY' });
    if (req.method === 'PUT') return res.json(await updateDashboard(user, id, req.body || {}));
    if (req.method === 'DELETE') return res.json(await deleteDashboard(user, id));
  } catch (err) {
    return replyError(res, err, 'dashboards');
  }
  return res.status(405).end();
}

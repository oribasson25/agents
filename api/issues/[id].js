import { requireSession } from '../_auth.js';
import { getIssue, updateIssue, deleteIssue } from '../_issues.js';
import { replyError } from '../_monitorHttp.js';

/**
 * One issue, by id or by number (ISS-0012, 12).
 *
 *   GET ?context=1   → the issue, with the messages around the one it is about
 *   PUT { title, description, severity, status, assigneeId }
 *   DELETE           → whoever opened it, or the organization's admin
 */
export default async function handler(req, res) {
  const user = await requireSession(req, res);
  if (!user) return;
  const id = req.query.id;
  try {
    if (req.method === 'GET') {
      const issue = await getIssue(user, id, { context: req.query.context === '1' });
      return issue ? res.json(issue) : res.status(404).json({ error: 'Issue not found' });
    }
    if (req.method === 'PUT') return res.json(await updateIssue(user, id, req.body || {}));
    if (req.method === 'DELETE') return res.json(await deleteIssue(user, id));
  } catch (err) {
    return replyError(res, err, 'issues');
  }
  return res.status(405).end();
}

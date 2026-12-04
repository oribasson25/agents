import { requireSession } from './_auth.js';
import { listIssues, createIssue } from './_issues.js';
import { replyError, viaOf } from './_monitorHttp.js';

/**
 * Issues this person may see, and opening one.
 *
 *   GET  ?status&severity&agentId&automationId&assignee(me|none|id)&conversationId&runId&tagId&q&sort=severity&limit&offset
 *        → { issues, total, counts: { open, in_progress, resolved, closed } }
 *   POST { title, description, severity, status, assigneeId,
 *          conversationId + messageIndex | runId + stepId | agentId | automationId }
 */
export default async function handler(req, res) {
  const user = await requireSession(req, res);
  if (!user) return;
  try {
    if (req.method === 'GET') return res.json(await listIssues(user, req.query || {}));
    if (req.method === 'POST') return res.json(await createIssue(user, req.body || {}, { via: viaOf(user) }));
  } catch (err) {
    return replyError(res, err, 'issues');
  }
  return res.status(405).end();
}

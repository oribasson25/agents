import { requireSession } from './_auth.js';
import { listTags, createTag } from './_tags.js';
import { replyError } from './_monitorHttp.js';

/**
 * The organization's tags, and making one (its admin, or whoever may edit
 * everything in it).
 *
 *   GET  ?days=30   → { tags: [{ …, conversations, runs }], canManage } — counts over those days
 *   POST { name, description, kind, appliesTo, agentIds, automationIds, opensIssue, issueSeverity, enabled }
 */
export default async function handler(req, res) {
  const user = await requireSession(req, res);
  if (!user) return;
  try {
    if (req.method === 'GET') return res.json(await listTags(user, { days: parseInt(req.query.days, 10) || 30 }));
    if (req.method === 'POST') return res.json(await createTag(user, req.body || {}));
  } catch (err) {
    return replyError(res, err, 'tags');
  }
  return res.status(405).end();
}

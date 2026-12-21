import { requireSession } from './_auth.js';
import { listTags, createTag } from './_tags.js';
import { replyError } from './_monitorHttp.js';

/**
 * The organization's tags, and making one: a general one (its admin, or
 * whoever may edit everything in it), or an AI Agent's own (also whoever may
 * edit that agent).
 *
 *   GET  ?days=30[&agent=<id>] → { tags: [{ …, conversations, runs, canEdit }], canManage, canMakeAgentTags }
 *        — counts over those days; with agent, only the tags its conversations are judged by
 *   POST { name, description, kind, appliesTo, agentIds, automationIds, opensIssue, issueSeverity, enabled }
 */
export default async function handler(req, res) {
  const user = await requireSession(req, res);
  if (!user) return;
  try {
    if (req.method === 'GET') {
      const agent = typeof req.query.agent === 'string' && req.query.agent.trim() ? req.query.agent.trim().slice(0, 100) : null;
      return res.json(await listTags(user, { days: parseInt(req.query.days, 10) || 30, agent }));
    }
    if (req.method === 'POST') return res.json(await createTag(user, req.body || {}));
  } catch (err) {
    return replyError(res, err, 'tags');
  }
  return res.status(405).end();
}

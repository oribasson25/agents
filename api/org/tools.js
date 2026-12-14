import { requireSession } from '../_auth.js';
import { member, canCreate } from '../_access.js';
import { orgToolsOf, saveOrgTool, deleteOrgTool, maskSecrets } from '../_orgTools.js';

/**
 * The organization's own tools ("global tools"), which every AI Agent of it
 * has unless one switches a tool off (api/_orgTools.js). The Tools tab of any
 * agent lists and edits them.
 *
 * Every member reads them; those who may make things in the organization (its
 * admin and org-wide editors, who can edit all its agents anyway) change them
 * and see their variables' values. Everyone else gets the variables' names only.
 *
 *   GET                 → { tools, canEdit }
 *   PUT { tool }        → { tool }        creates or replaces it (by tool.id)
 *   DELETE ?id=<id>     → { ok: true }
 */
export default async function handler(req, res) {
  const user = await requireSession(req, res);
  if (!user) return;
  const me = await member(user);
  if (!me || !me.orgId) return res.status(401).json({ error: 'unauthorized' });
  const canEdit = canCreate(me);

  try {
    if (req.method === 'GET') {
      const tools = await orgToolsOf(me.orgId);
      return res.json({ tools: canEdit ? tools : tools.map(maskSecrets), canEdit });
    }
    if (!canEdit) return res.status(403).json({ error: 'Only the organization\'s admin and its editors can change its shared tools.' });
    if (req.method === 'PUT') {
      const tool = await saveOrgTool(me.orgId, (req.body || {}).tool, me.userId);
      return res.json({ tool });
    }
    if (req.method === 'DELETE') {
      await deleteOrgTool(me.orgId, String((req.query && req.query.id) || ''));
      return res.json({ ok: true });
    }
    return res.status(405).end();
  } catch (err) {
    if (err.status) return res.status(err.status).json({ error: err.message });
    console.error('[org tools] error:', err.message);
    return res.status(500).json({ error: 'Something went wrong. Please try again.' });
  }
}

import { requireSession } from '../_auth.js';
import { member, isOrgAdmin } from '../_access.js';
import { listOrgVars, saveOrgVar, deleteOrgVar } from '../_orgVars.js';

/**
 * The organization's global variables (api/_orgVars.js), on the Global
 * variables screen.
 *
 * Every member reads them, so they know what their tools and prompts can
 * use: names, descriptions, and the values of those that are not secret.
 * Nobody ever reads a secret's value back, its admin included. Only the
 * organization's admin creates, changes and deletes them.
 *
 *   GET                       → { variables, canEdit }
 *   PUT { variable }          → { variable }   creates (no id) or changes it
 *   DELETE ?id=<id>           → { ok: true }
 */
export default async function handler(req, res) {
  const user = await requireSession(req, res);
  if (!user) return;
  const me = await member(user);
  if (!me || !me.orgId) return res.status(401).json({ error: 'unauthorized' });
  const canEdit = isOrgAdmin(me) || me.isPlatformAdmin;

  try {
    if (req.method === 'GET') {
      return res.json({ variables: await listOrgVars(me.orgId), canEdit });
    }
    if (!canEdit) return res.status(403).json({ error: 'Only the organization\'s admin can change its global variables.' });
    if (req.method === 'PUT') {
      const variable = await saveOrgVar(me.orgId, (req.body || {}).variable, me.userId);
      return res.json({ variable });
    }
    if (req.method === 'DELETE') {
      await deleteOrgVar(me.orgId, String((req.query && req.query.id) || ''));
      return res.json({ ok: true });
    }
    return res.status(405).end();
  } catch (err) {
    if (err.status) return res.status(err.status).json({ error: err.message });
    console.error('[org variables] error:', err.message);
    return res.status(500).json({ error: 'Something went wrong. Please try again.' });
  }
}

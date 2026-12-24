import { requireSession } from '../_auth.js';
import { sql } from '../_db.js';
import { member, isOrgAdmin } from '../_access.js';
import { renameConnection, deleteConnection, setConnectionShared, updateDatabaseConnection, checkDatabaseConnection, ownBase } from '../_connections.js';

/**
 * Change or remove one connection. The organization's admin only.
 *
 *   PUT     { name }      renames it
 *   PUT     { shared }    true: everyone who builds automations may use it;
 *                         false: only whoever added it and the admins
 *   PUT     { database }  a database's new settings (an empty password keeps
 *                         the old one); it is signed in to again → `check`
 *   POST    { check: true }  signs in to a database again → { ok, error? }
 *   DELETE                removes it
 */
export default async function handler(req, res) {
  const user = await requireSession(req, res);
  if (!user) return;
  const me = await member(user);
  if (!me || !me.orgId) return res.status(401).json({ error: 'unauthorized' });
  if (!me.isPlatformAdmin && !isOrgAdmin(me)) return res.status(403).json({ error: 'Only the organization\'s admin changes connections.' });
  const { id } = req.query;
  try {
    if (req.method === 'PUT') {
      const body = req.body || {};
      let out = { id };
      if (body.database && typeof body.database === 'object') {
        out = { ...out, ...(await updateDatabaseConnection({ orgId: me.orgId, id, settings: body.database })) };
        out.check = await checkDatabaseConnection({ orgId: me.orgId, id, baseUrl: ownBase(req) });
        if (body.name === undefined && typeof body.shared !== 'boolean') return res.json(out);
      }
      if (typeof body.shared === 'boolean') out = { ...out, ...(await setConnectionShared({ orgId: me.orgId, id, shared: body.shared })) };
      if (body.name !== undefined || typeof body.shared !== 'boolean') out = { ...out, ...(await renameConnection({ orgId: me.orgId, id, name: body.name })) };
      return res.json(out);
    }
    if (req.method === 'POST' && (req.body || {}).check) {
      const [row] = await sql`select kind from connections where id = ${id} and org_id = ${me.orgId}`;
      if (!row) return res.status(404).json({ error: 'No such connection.' });
      if (row.kind !== 'database') return res.status(400).json({ error: 'Only a database connection is checked this way.' });
      return res.json(await checkDatabaseConnection({ orgId: me.orgId, id, baseUrl: ownBase(req) }));
    }
    if (req.method === 'DELETE') return res.json(await deleteConnection({ orgId: me.orgId, id }));
  } catch (err) {
    return res.status(err.status || 500).json({ error: err.message, code: err.code });
  }
  return res.status(405).end();
}

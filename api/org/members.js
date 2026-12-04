import { manageableOrg, listMembers, createMember, getOrg, convertToOrganization, errorReply } from '../_orgs.js';

/**
 * The people in an organization, for its admin (or the platform admin, with
 * ?org=<id>).
 *
 *   GET   → { org: { id, name, kind }, members }
 *   POST  → { username, orgRole, orgAccess } — a new member, and once, their
 *           temporary password. Refused for a personal account.
 *   PATCH → { kind: 'organization', name } — a personal account becomes an
 *           organization that can take in people. One way.
 */
export default async function handler(req, res) {
  const scope = await manageableOrg(req, res);
  if (!scope) return;
  try {
    if (req.method === 'GET') {
      return res.json({ org: await getOrg(scope.orgId), members: await listMembers(scope.orgId) });
    }
    if (req.method === 'POST') {
      const { username, orgRole, orgAccess } = req.body || {};
      const made = await createMember({ orgId: scope.orgId, username, orgRole, orgAccess, createdBy: scope.me.username });
      return res.status(201).json(made);
    }
    if (req.method === 'PATCH') {
      const { kind, name } = req.body || {};
      if (kind !== 'organization') return res.status(400).json({ error: 'Only a change to an organization is possible.', code: 'BAD_KIND' });
      return res.json({ org: await convertToOrganization({ orgId: scope.orgId, name }) });
    }
  } catch (err) {
    return errorReply(res, err);
  }
  return res.status(405).end();
}

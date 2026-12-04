import { sql } from '../_db.js';
import { requireAdmin } from '../_auth.js';

export default async function handler(req, res) {
  const admin = await requireAdmin(req, res);
  if (!admin) return;

  if (req.method === 'GET') {
    const rows = await sql`
      select
        u.id,
        u.username,
        u.phone,
        u.is_admin,
        u.created_at,
        u.last_login_at,
        u.org_id,
        u.org_role,
        o.name as org_name, o.kind as org_kind,
        count(a.id)::int as agent_count
      from users u
      left join organizations o on o.id = u.org_id
      left join agents a on a.user_id = u.id
      group by u.id, o.name, o.kind
      order by u.created_at desc
    `;
    return res.json(rows);
  }

  res.status(405).end();
}

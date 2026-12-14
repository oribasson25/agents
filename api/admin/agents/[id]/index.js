import { sql } from '../../../_db.js';
import { requireAdmin } from '../../../_auth.js';

export default async function handler(req, res) {
  /* Admin as the database says now, not as a week-old token says. */
  const admin = await requireAdmin(req, res);
  if (!admin) return;

  const { id } = req.query;

  if (req.method === 'PUT') {
    /* Stored under this row's id whatever the body says: the interface builds
       request paths from it. */
    const agent = { ...(req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {}), id };

    /* The WhatsApp number stays as stored: it changes only through
       /api/agents/:id/whatsapp, and a copy loaded before it was connected
       must not disconnect it. */
    const [saved] = await sql`
      update agents
      set data = case when data ? 'whatsapp'
                      then jsonb_set(${JSON.stringify(agent)}::jsonb, '{whatsapp}', data->'whatsapp')
                      else ${JSON.stringify(agent)}::jsonb - 'whatsapp' end,
          updated_at = now()
      where id = ${id}
      returning data
    `;
    return res.json(saved ? saved.data : agent);
  }

  if (req.method === 'DELETE') {
    await sql`delete from agents where id = ${id}`;
    return res.status(204).end();
  }

  res.status(405).end();
}

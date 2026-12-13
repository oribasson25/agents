import { checkAuthOrToken } from '../_auth.js';
import { sql } from '../_db.js';
import { member, accessTo, allows, visible, isOrgAdmin } from '../_access.js';
import { STALE_SECONDS } from '../_phoneLive.js';

/**
 * The organization's phone calls: the ones going on now, and the last few.
 * Only calls answered by a chatbot the member may see.
 *
 *   GET            → { calls: [{ id, number, numberId, caller, agentId, agentName, agentAvatar,
 *                                live, state, startedAt, endedAt }] }   the last 15, newest first
 *   GET ?id=<id>   → { call: { …the same, lines } }   one call, with what was said so far
 *
 * A call is live while its function keeps writing it (api/_phoneLive.js); one
 * that stopped being written for STALE_SECONDS is over, whatever it says.
 */

function shape(r, withLines) {
  const fresh = r.updated_at && Date.now() - new Date(r.updated_at).getTime() < STALE_SECONDS * 1000;
  const live = r.status === 'live' && fresh;
  return {
    id: r.id, number: r.number, numberId: r.number_id || null, caller: r.caller,
    agentId: r.agent_id || null, agentName: r.agent_name || '', agentAvatar: r.agent_avatar || null,
    live, state: live ? r.state : 'ended',
    startedAt: r.started_at, endedAt: r.ended_at || (live ? null : r.updated_at),
    ...(withLines ? { lines: Array.isArray(r.lines) ? r.lines : [] } : {}),
  };
}

export default async function handler(req, res) {
  if (req.method !== 'GET') return res.status(405).end();
  const user = await checkAuthOrToken(req, res);
  if (!user) return;
  const me = await member(user);
  if (!me || !me.orgId) return res.status(401).json({ error: 'unauthorized' });
  res.setHeader('Cache-Control', 'no-store');

  try {
    const id = typeof req.query.id === 'string' ? req.query.id.slice(0, 120) : '';
    if (id) {
      const [r] = await sql`
        select c.*, a.data->>'name' as agent_name, a.data->'avatar' as agent_avatar
        from phone_calls c left join agents a on a.id = c.agent_id
        where c.id = ${id} and c.org_id = ${me.orgId}
      `;
      if (!r) return res.status(404).json({ error: 'No such call.' });
      if (r.agent_id) {
        const { level } = await accessTo(user, 'agent', r.agent_id, me).catch(() => ({ level: 'none' }));
        if (!allows(level, 'view')) return res.status(404).json({ error: 'No such call.' });
      } else if (!me.isPlatformAdmin && !isOrgAdmin(me)) {
        return res.status(404).json({ error: 'No such call.' });
      }
      return res.json({ call: shape(r, true) });
    }
    const rows = await sql`
      select c.id, c.number, c.number_id, c.caller, c.agent_id, c.status, c.state, c.started_at, c.updated_at, c.ended_at, c.org_id,
             a.data->>'name' as agent_name, a.data->'avatar' as agent_avatar
      from phone_calls c left join agents a on a.id = c.agent_id
      where c.org_id = ${me.orgId}
      order by c.started_at desc
      limit 15
    `;
    /* Calls of chatbots this member may see; one whose chatbot was deleted, for the admin only. */
    const seen = await visible(me, 'agent', rows.filter((r) => r.agent_id), (r) => r.org_id, (r) => r.agent_id);
    const ok = new Set(seen.map(({ row }) => row.id));
    const admin = me.isPlatformAdmin || isOrgAdmin(me);
    return res.json({ calls: rows.filter((r) => ok.has(r.id) || (!r.agent_id && admin)).map((r) => shape(r, false)) });
  } catch (err) {
    console.error('[phone calls] error:', err.message);
    return res.status(500).json({ error: 'Something went wrong. Please try again.' });
  }
}

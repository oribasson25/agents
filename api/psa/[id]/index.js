import { requireSession } from '../../_auth.js';
import { loadTeam, shapeAgent, updateAgent, deleteAgent, threadOf, threadUpdates, replyError } from '../../_psa.js';

/**
 * One agent of the person's group.
 *
 *   GET                       the agent and the end of its thread
 *   GET ?after=N&watch=a,b    what was added after message N, and the activity lines a, b as they are now
 *   PUT { …fields }           changes it (name, role, instructions, avatar, model, abilities, parentId)
 *   DELETE [?everyone=1]      deletes it (its reports move up); the chief with everyone deletes the group
 */
export default async function handler(req, res) {
  const user = await requireSession(req, res);
  if (!user) return;
  const id = String(req.query.id || '');
  const notFound = () => res.status(404).json({ error: 'That agent is not in your group.' });
  try {
    if (req.method === 'GET') {
      const team = await loadTeam(user.userId);
      const row = team.find((a) => a.id === id);
      if (!row) return notFound();
      const after = Number(req.query.after) || 0;
      const watch = String(req.query.watch || '').split(',').filter(Boolean);
      const [messages, updated] = await Promise.all([
        threadOf({ userId: user.userId, agentId: id, after }),
        after ? threadUpdates({ userId: user.userId, agentId: id, ids: watch }) : [],
      ]);
      return res.json({ agent: shapeAgent(row, team), messages, updated });
    }
    if (req.method === 'PUT') {
      const saved = await updateAgent({ userId: user.userId, id, patch: req.body || {} });
      if (!saved) return notFound();
      return res.json(shapeAgent(saved, await loadTeam(user.userId)));
    }
    if (req.method === 'DELETE') {
      const gone = await deleteAgent({ userId: user.userId, id, everyone: req.query.everyone === '1' });
      return gone ? res.status(204).end() : notFound();
    }
  } catch (err) {
    return replyError(res, err);
  }
  return res.status(405).end();
}

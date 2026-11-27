import { requireSession } from '../_auth.js';
import { overview, createAgent, setupGroup, shapeAgent, loadTeam, replyError } from '../_psa.js';

/**
 * The Personal Service Agents Group of the person signed in.
 *
 *   GET                                   the group: agents, schedules, whether a model can answer
 *   POST { setup, chiefName, about, starters, lang }   the first visit: the chief and the starters ticked
 *   POST { parentId, name, role, instructions, avatar, model, abilities }   hires one agent
 *
 * Everything is the person's own; nobody else, an admin included, reads it here.
 */
export default async function handler(req, res) {
  const user = await requireSession(req, res);
  if (!user) return;
  const body = req.body || {};
  try {
    if (req.method === 'GET') return res.json(await overview(user.userId));
    if (req.method === 'POST' && body.setup) {
      await setupGroup({
        userId: user.userId, chiefName: body.chiefName, about: body.about,
        starters: Array.isArray(body.starters) ? body.starters : [], lang: body.lang === 'he' ? 'he' : 'en',
      });
      return res.status(201).json(await overview(user.userId));
    }
    if (req.method === 'POST') {
      const row = await createAgent({
        userId: user.userId, parentId: body.parentId || null, name: body.name, role: body.role,
        instructions: body.instructions, avatar: body.avatar, model: body.model, abilities: body.abilities || {},
      });
      return res.status(201).json(shapeAgent(row, await loadTeam(user.userId)));
    }
  } catch (err) {
    return replyError(res, err);
  }
  return res.status(405).end();
}

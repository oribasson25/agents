import { requireSession } from '../_auth.js';
import { listMemory, saveMemory, deleteMemory, replyError } from '../_psa.js';

/**
 * What the group knows: notes the person writes (a title and text, read in
 * full) and short facts (theirs, or kept by an agent). A row with no agent is
 * the whole group's.
 *
 *   GET                                 all of it
 *   POST { title, content, agentId }    a new note or fact
 *   PUT  { id, title, content }         changes one
 *   DELETE ?id=                         removes one
 */
export default async function handler(req, res) {
  const user = await requireSession(req, res);
  if (!user) return;
  const body = req.body || {};
  try {
    if (req.method === 'GET') return res.json({ memory: await listMemory(user.userId) });
    if (req.method === 'POST') {
      const row = await saveMemory({ userId: user.userId, agentId: body.agentId || null, title: body.title, content: body.content });
      return res.status(201).json(row);
    }
    if (req.method === 'PUT') {
      if (!body.id) return res.status(400).json({ error: 'Which one? Send its id.' });
      const row = await saveMemory({ userId: user.userId, id: body.id, title: body.title, content: body.content });
      return row ? res.json(row) : res.status(404).json({ error: 'Not found.' });
    }
    if (req.method === 'DELETE') {
      return (await deleteMemory({ userId: user.userId, id: req.query.id })) ? res.status(204).end() : res.status(404).json({ error: 'Not found.' });
    }
  } catch (err) {
    return replyError(res, err);
  }
  return res.status(405).end();
}

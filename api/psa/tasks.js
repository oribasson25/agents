import { requireSession } from '../_auth.js';
import { sql } from '../_db.js';
import { createTask, updateTask, deleteTask, runTaskNow, shapeTask, TURN_MS, replyError } from '../_psa.js';

/**
 * The group's schedules.
 *
 *   GET                                               all of them
 *   POST { agentId, title, instructions, schedule }   a new one
 *   POST { run: id }                                  runs one now; its schedule stays as it was
 *   PUT  { id, …fields }                              changes one (enabled, title, instructions, agentId, schedule)
 *   DELETE ?id=                                       removes one
 */
export default async function handler(req, res) {
  const user = await requireSession(req, res);
  if (!user) return;
  const body = req.body || {};
  const notFound = () => res.status(404).json({ error: 'That schedule is not in your group.' });
  try {
    if (req.method === 'GET') {
      const rows = await sql`select * from psa_tasks where user_id = ${user.userId} order by created_at`;
      return res.json({ tasks: rows.map(shapeTask) });
    }
    if (req.method === 'POST' && body.run) {
      const done = await runTaskNow({ userId: user.userId, id: String(body.run), deadline: Date.now() + TURN_MS, req });
      return done ? res.json(done) : notFound();
    }
    if (req.method === 'POST') {
      const row = await createTask({
        userId: user.userId, agentId: String(body.agentId || ''), title: body.title,
        instructions: body.instructions, schedule: body.schedule, createdBy: 'user',
      });
      return res.status(201).json(shapeTask(row));
    }
    if (req.method === 'PUT') {
      const { id, ...patch } = body;
      const saved = await updateTask({ userId: user.userId, id: String(id || ''), patch });
      return saved ? res.json(shapeTask(saved)) : notFound();
    }
    if (req.method === 'DELETE') {
      return (await deleteTask({ userId: user.userId, id: String(req.query.id || '') })) ? res.status(204).end() : notFound();
    }
  } catch (err) {
    return replyError(res, err);
  }
  return res.status(405).end();
}

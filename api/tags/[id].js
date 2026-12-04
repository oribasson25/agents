import { requireSession } from '../_auth.js';
import { getTag, updateTag, deleteTag, backfillTag, setItemTag } from '../_tags.js';
import { replyError, viaOf } from '../_monitorHttp.js';

/**
 * One tag, by id or name.
 *
 *   GET
 *   PUT     { …fields to change }
 *   DELETE
 *   POST    { action: 'apply' | 'remove', itemType: 'conversation' | 'run', itemId }
 *             — puts the tag on one conversation or run, or takes it off
 *   POST    { action: 'backfill', days, dryRun }
 *             — how many past conversations and runs it would read, and what
 *               that might cost; without dryRun: false nothing is read
 */
export default async function handler(req, res) {
  const user = await requireSession(req, res);
  if (!user) return;
  const id = req.query.id;
  try {
    if (req.method === 'GET') {
      const tag = await getTag(user, id);
      return tag ? res.json(tag) : res.status(404).json({ error: 'Tag not found' });
    }
    if (req.method === 'PUT') return res.json(await updateTag(user, id, req.body || {}));
    if (req.method === 'DELETE') return res.json(await deleteTag(user, id));
    if (req.method === 'POST') {
      const b = req.body || {};
      if (b.action === 'backfill') return res.json(await backfillTag(user, id, { days: b.days, dryRun: b.dryRun !== false }));
      if (b.action === 'apply' || b.action === 'remove') {
        const via = viaOf(user);
        return res.json(await setItemTag(user, { itemType: b.itemType, itemId: b.itemId, tag: id, on: b.action === 'apply', via: via === 'user' ? null : via }));
      }
      return res.status(400).json({ error: 'action is apply, remove or backfill.' });
    }
  } catch (err) {
    return replyError(res, err, 'tags');
  }
  return res.status(405).end();
}

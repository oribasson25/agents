/**
 * The dots in the sidebar: what the person changed through the MCP server,
 * the CLI or their personal agents and has not looked at here yet, and their
 * personal agents' unread answers and cards waiting for their OK.
 *
 *   GET                  → { marks: { agents: { changes, names, via, at }, …, psa: { unread, approvals } } }
 *   POST { seen: area }  → they opened that section; its changes are seen
 */
import { requireSession } from './_auth.js';
import { sectionMarks, markSeen, CHANGE_AREAS } from './_changes.js';
import { unreadTotal } from './_psa.js';
import { pendingTotal } from './_psaReach.js';

export default async function handler(req, res) {
  const user = await requireSession(req, res);
  if (!user) return;
  res.setHeader('Cache-Control', 'no-store');
  try {
    if (req.method === 'GET') {
      const [marks, unread, approvals] = await Promise.all([
        sectionMarks(user.userId),
        unreadTotal(user.userId).catch(() => 0),
        pendingTotal(user.userId).catch(() => 0),
      ]);
      if (unread > 0 || approvals > 0) marks.psa = { unread, approvals };
      return res.status(200).json({ marks });
    }
    if (req.method === 'POST') {
      const area = String((req.body && req.body.seen) || '');
      if (!CHANGE_AREAS.includes(area)) return res.status(400).json({ error: 'Say which section was opened.' });
      await markSeen(user.userId, area);
      return res.status(200).json({ ok: true });
    }
    res.setHeader('Allow', 'GET, POST');
    return res.status(405).json({ error: 'Method not allowed' });
  } catch (err) {
    console.error('[changes]', err.message);
    return res.status(500).json({ error: 'Could not read what changed.' });
  }
}

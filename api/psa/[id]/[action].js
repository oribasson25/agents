import { requireSession } from '../../_auth.js';
import { rateLimit } from '../../_throttle.js';
import { runTurn, markSeen, clearThread, loadTeam, TURN_MS, LIMITS, replyError } from '../../_psa.js';
import { decideApproval } from '../../_psaReach.js';

/**
 * What is done to one agent:
 *
 *   POST chat  { text }   one turn: it works (searching, delegating, scheduling) and answers.
 *                         The screen reads the thread meanwhile, so it sees each step as it happens.
 *   POST seen             its answers so far are read
 *   POST clear            empties its thread (memory and schedules stay)
 *   POST approve { id, decision: 'approve' | 'decline', trust }
 *                         the person's answer to a card the agent put to them: approve runs it as
 *                         them now (sends the message, does the platform action); trust adds who a
 *                         message went to to their trusted list; returns the card
 */
export default async function handler(req, res) {
  const user = await requireSession(req, res);
  if (!user) return;
  const { id, action } = req.query;
  if (req.method !== 'POST') return res.status(405).end();
  const body = req.body || {};
  try {
    if (action === 'chat') {
      const text = String(body.text || '').trim();
      if (!text) return res.status(400).json({ error: 'The message is empty.' });
      if (text.length > LIMITS.message) return res.status(400).json({ error: `A message can be at most ${LIMITS.message} characters.` });
      if (!(await rateLimit(`psa:${user.userId}`, 30, 60, { failOpen: true }))) {
        return res.status(429).json({ error: 'That is a lot of messages at once. Wait a minute and try again.' });
      }
      const team = await loadTeam(user.userId);
      const agent = team.find((a) => a.id === id);
      if (!agent) return res.status(404).json({ error: 'That agent is not in your group.' });
      /* One turn at a time per agent, and a few agents at a time per person:
         a turn can fan out into delegations, so this is what bounds the cost. */
      const busy = (a) => a.busy_until && new Date(a.busy_until).getTime() > Date.now();
      if (busy(agent)) return res.status(409).json({ error: `${agent.name} is still working on something. Wait for it to finish.`, code: 'BUSY' });
      if (team.filter(busy).length >= LIMITS.busyAgents) return res.status(429).json({ error: 'Your team is busy with several things at once. Wait a moment and try again.', code: 'BUSY' });
      const done = await runTurn({ userId: user.userId, agentId: String(id), text, deadline: Date.now() + TURN_MS, person: user.username || '', req });
      return res.json(done);
    }
    if (action === 'seen') {
      await markSeen({ userId: user.userId, agentId: String(id) });
      return res.status(204).end();
    }
    if (action === 'approve') {
      const message = await decideApproval({
        userId: user.userId, agentId: String(id), id: body.id, decision: body.decision, trust: body.trust === true, req, person: user.username || '',
      });
      return res.json({ message });
    }
    if (action === 'clear') {
      const ok = await clearThread({ userId: user.userId, agentId: String(id) });
      return ok ? res.status(204).end() : res.status(404).json({ error: 'That agent is not in your group.' });
    }
  } catch (err) {
    return replyError(res, err);
  }
  return res.status(404).json({ error: `Unknown action "${action}"` });
}

import { sql } from '../../_db.js';
import { saveSession, claimSession, publicHistory, storedTranscript, validSessionId, appBaseUrl } from '../../_agentRunner.js';
import { heldTurn } from '../../_handoffTurn.js';
import { keepHandoff, replyMessages } from '../../_handoff.js';
import { avatarSvg, markColor } from '../../_mark.js';
import { getUserSettings, resolveApiConfig } from '../../_settings.js';
import { logError } from '../../_errorLog.js';
import { isStopped, stopMessage } from '../../_llm.js';
import { branchForSession, loadForConversation } from '../../_branches.js';
import { rateLimit, clientIp } from '../../_throttle.js';
import { ensureStart, startTools, startBranch } from '../../_startTools.js';
import { getMeta, applyDetails } from '../../_sessionMeta.js';

/* How often one visitor may write. A person types far slower than this; a
   script does not, and every turn is paid for by the agent's organization. */
const PER_IP_PER_MINUTE = 20;
const PER_SESSION_PER_MINUTE = 10;
/* How many conversations one visitor may open a minute: each runs the chatbot's start tools. */
const STARTS_PER_IP_PER_MINUTE = 10;

/**
 * One turn of a conversation on a chatbot's public widget (and the editor's
 * live chat, which is the same path). Anyone on the internet may call it.
 *
 *   POST { messages: [{ role: 'user'|'assistant', content }], sessionId? } → { content }
 *   POST { op: 'start', sessionId }  → { ok }   the chat was opened: the chatbot's start
 *        tools run now, beside the opening message (api/_startTools.js). What they
 *        return stays on the server, for the chatbot; the visitor never sees it.
 */
export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

  if (req.method === 'OPTIONS') return res.status(204).end();
  if (req.method !== 'POST') return res.status(405).end();

  const { agentId } = req.query;
  if ((req.body || {}).op === 'start') return start(req, res, String(agentId || ''));
  const { messages, sessionId: rawSession } = req.body || {};

  const history = publicHistory(messages);
  if (history.error) return res.status(400).json({ error: history.error });
  if (rawSession !== undefined && rawSession !== null && rawSession !== '' && !validSessionId(rawSession)) {
    return res.status(400).json({ error: 'sessionId must be up to 120 letters, digits or _ . : + -, and may not start with wa_ or wal_' });
  }
  const sessionId = rawSession || null;

  const ip = clientIp(req);
  const allowed = await Promise.all([
    rateLimit(`widget-ip:${ip}`, PER_IP_PER_MINUTE, 60),
    sessionId ? rateLimit(`widget-session:${agentId}:${sessionId}`, PER_SESSION_PER_MINUTE, 60) : true,
  ]);
  if (allowed.includes(false)) {
    res.setHeader('Retry-After', '60');
    return res.status(429).json({ error: 'Too many messages. Wait a minute and try again.' });
  }

  try {
    const [row] = await sql`select data, user_id from agents where id = ${agentId}`;
    if (!row) return res.status(404).json({ error: 'Agent not found' });

    /* A conversation id the client chose is only this chatbot's to write to:
       one already stored for another agent, or another channel, is not
       touched, and no model is called for it. */
    const [claim, settings] = await Promise.all([
      claimSession(sessionId, agentId, 'widget'),
      row.user_id ? getUserSettings(row.user_id) : null,
    ]);
    if (!claim.ok) return res.status(409).json({ error: 'This conversation cannot be continued here. Reload the page to start a new one.' });

    // Which version of the agent answers: main, or a branch taking a share of
    // conversations. Decided once per conversation and then kept on the session
    // (or on its start tools' run, when they ran as the chat opened).
    const begunOn = claim.exists ? undefined : await startBranch(sessionId, agentId, 'widget');
    const branchId = claim.exists ? claim.branchId : begunOn !== undefined ? begunOn : await branchForSession(agentId, null);
    const chosen = branchId ? await loadForConversation(agentId, branchId) : { agent: row.data, branchId: null };

    // The key, provider and model come from the owner's account settings.
    const agent = { ...chosen.agent, apiConfig: resolveApiConfig(settings, { model: chosen.agent && chosen.agent.model }) };
    const baseUrl = appBaseUrl(req);

    /* What the start tools returned: read, waited for, or run now if the page never asked. */
    const start = await ensureStart({ sessionId, agentId, source: 'widget', agent, branchId: chosen.branchId, baseUrl });
    /* With a conversation id, the chatbot sees and keeps the conversation's details (api/_sessionMeta.js). */
    const known = sessionId ? await getMeta(sessionId) : null;
    /* Answered by the chatbot that holds the conversation: this one, or one it was passed to (api/_handoffTurn.js). */
    const turn = await heldTurn({ entry: { agentId, agent }, start, sessionId, messages: history.messages, baseUrl, details: known, facts: { channel: 'widget' } });
    const finalMessages = storedTranscript(history, turn.safeMessages, replyMessages(turn.replies, agentId), turn.dlp);
    if (sessionId && await saveSession(sessionId, agentId, finalMessages, 'widget', chosen.branchId)) {
      await applyDetails(sessionId, turn.details);
      if (turn.handoff) await keepHandoff(sessionId, turn.handoff);
    }
    return res.json(widgetAnswer(turn, agentId));

  } catch (err) {
    /* The organization ran out, or the platform reached its ceiling: the
       visitor reads the platform's stop message, and the conversation is not
       stored, so the next try after a top-up starts clean. */
    if (isStopped(err)) {
      const last = history.messages[history.messages.length - 1];
      return res.json({ content: await stopMessage(last && last.content), stopped: true });
    }
    if (err.code === 'NO_API_KEY') {
      await logError({ agentId, source: 'widget', message: err.message, context: { code: 'NO_API_KEY' } });
      return res.status(503).json({ error: 'This agent is not available right now.' });
    }
    /* What went wrong is the owner's to read in the error log, not the visitor's. */
    console.error(`[widget chat] agentId=${agentId} error:`, err.message);
    await logError({ agentId, source: 'widget', message: err.message, context: { sessionId, code: err.code || null } });
    return res.status(err.status === 503 ? 503 : 500).json({ error: 'Something went wrong. Please try again.' });
  }
}

/* What a chatbot looks like on the widget: its name and its mark (drawn by avatarSvg, a hex colour and nothing of its own text). */
const lookOf = (agent) => ({ name: String((agent && agent.name) || 'Agent').slice(0, 80), avatarHtml: avatarSvg(markColor(agent && agent.avatar), 30) });

/**
 * The widget's answer: `content` is every reply in one (what pages built on
 * the first version read), `replies` each chatbot's own, labelled with who
 * wrote it when another chatbot took the conversation over (the page sends
 * the label back with the message, for Interactions), and `agent` is how the
 * chatbot that answers from now on looks, for the header.
 */
function widgetAnswer(turn, entryId) {
  const replies = turn.replies.filter((r) => r.text && r.text.trim()).map((r) => ({
    content: r.text,
    ...(r.agentId !== entryId ? { agentId: r.agentId } : {}),
    ...lookOf(r.agentId === turn.holder.agentId ? turn.holder.agent : { name: r.name }),
  }));
  return { content: turn.text, replies, agent: lookOf(turn.holder.agent), ...(turn.holder.agentId !== entryId ? { agentId: turn.holder.agentId } : {}) };
}

/**
 * The chat was opened (seen on the page): the chatbot's start tools run now,
 * beside the opening message, under this conversation's id. Once per
 * conversation; the version of the chatbot they ran on is the one its first
 * turn answers from. Nothing they return is sent back.
 */
async function start(req, res, agentId) {
  const sessionId = (req.body || {}).sessionId;
  if (!validSessionId(sessionId)) return res.status(400).json({ error: 'sessionId is required' });
  if (!(await rateLimit(`widget-start-ip:${clientIp(req)}`, STARTS_PER_IP_PER_MINUTE, 60))) {
    res.setHeader('Retry-After', '60');
    return res.status(429).json({ error: 'Too many conversations. Wait a minute and try again.' });
  }
  try {
    const [row] = await sql`select data from agents where id = ${agentId}`;
    if (!row) return res.status(404).json({ error: 'Agent not found' });
    const claim = await claimSession(sessionId, agentId, 'widget');
    /* Already under way, or somebody else's id: nothing to start. */
    if (!claim.ok || claim.exists) return res.json({ ok: true });
    const branchId = await branchForSession(agentId, null);
    const chosen = branchId ? await loadForConversation(agentId, branchId) : { agent: row.data, branchId: null };
    if (!startTools(chosen.agent).length) return res.json({ ok: true });
    await ensureStart({ sessionId, agentId, source: 'widget', agent: chosen.agent, branchId: chosen.branchId, baseUrl: appBaseUrl(req) });
    return res.json({ ok: true });
  } catch (err) {
    console.error(`[widget start] agentId=${agentId} error:`, err.message);
    return res.status(500).json({ error: 'Something went wrong.' });
  }
}

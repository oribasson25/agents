import { sql } from './_db.js';
import { requireSession } from './_auth.js';
import { accessTo, allows, refuse } from './_access.js';
import { loadAgent, MAIN } from './_branches.js';
import { readAnalysis, judge, keepAnalysis, analysisOf, hasCustomer, ANALYSIS_LIMITS } from './_analysis.js';

/**
 * Conversation analysis (api/_analysis.js), for the screens and MCP.
 *
 *   GET  ?conversationId=<id>          → { analysis }  — its analysis, or null
 *   GET  ?agentId=<id>&days=30         → { report }    — how an agent's conversations did:
 *                                         how many were analyzed, the average score, how many
 *                                         passed, and how each goal did; with the latest ones
 *   POST { conversationId, branch?, keep? } → { analysis, kept, branch }
 *        Analyzes a conversation now. By the published version's settings, or a branch's
 *        (`branch`: "draft" or a branch's name; a test conversation uses the draft when there
 *        is one). What comes back is kept as the conversation's analysis when it was made by
 *        the published settings, or the conversation is a test; otherwise (trying a draft's
 *        settings on a real conversation) it is only shown. keep: false never keeps it.
 *
 * Reading needs view access to the agent; analyzing, which calls a model the
 * organization pays for and may replace what is kept, needs edit access.
 */
export default async function handler(req, res) {
  const user = await requireSession(req, res);
  if (!user) return;
  try {
    if (req.method === 'GET') {
      if (req.query.conversationId) return await readOne(req, res, user);
      if (req.query.agentId) return await report(req, res, user);
      return res.status(400).json({ error: 'conversationId or agentId is required' });
    }
    if (req.method === 'POST') return await analyzeNow(req, res, user);
    return res.status(405).end();
  } catch (err) {
    if (err.code === 'NO_BRANCH') return res.status(404).json({ error: err.message, code: err.code });
    if (err.code === 'READ_ONLY') return res.status(403).json({ error: err.message, code: err.code });
    if (err.code === '42P01' || err.code === '42703') {
      return res.status(503).json({ error: 'Conversation analysis is not switched on yet: the database update (migrations/059-conversation-analysis.sql) has not run.', code: 'ANALYSIS_NOT_READY' });
    }
    if (err.status && err.status < 500) return res.status(err.status).json({ error: err.message, code: err.code });
    if (err.code === 'BAD_ANSWER' || err.code === 'MODEL_ERROR' || err.status === 502) return res.status(502).json({ error: err.message, code: err.code || 'MODEL_ERROR' });
    throw err;
  }
}

async function sessionRow(id) {
  const [row] = await sql`
    select cs.id, cs.agent_id, cs.source, cs.messages, cs.started_at, cs.updated_at, cs.updated_at::text as updated_at_exact,
           a.org_id, a.user_id as owner_id, a.data->>'name' as agent_name
    from chat_sessions cs join agents a on a.id = cs.agent_id
    where cs.id = ${id}
  `;
  return row || null;
}

async function readOne(req, res, user) {
  const id = String(req.query.conversationId);
  const [row] = await sql`select agent_id from chat_sessions where id = ${id}`;
  if (!row) return res.status(404).json({ error: 'Not found' });
  const { level } = await accessTo(user, 'agent', row.agent_id);
  if (!allows(level, 'view')) return res.status(404).json({ error: 'Not found' });
  return res.json({ analysis: await analysisOf(id) });
}

async function analyzeNow(req, res, user) {
  const b = req.body && typeof req.body === 'object' ? req.body : {};
  const id = typeof b.conversationId === 'string' ? b.conversationId : '';
  if (!id) return res.status(400).json({ error: 'conversationId is required' });
  const s = await sessionRow(id);
  if (!s) return res.status(404).json({ error: 'Not found' });
  const { level } = await accessTo(user, 'agent', s.agent_id);
  if (!allows(level, 'edit')) return refuse(res, level, 'this AI Agent');
  if (!hasCustomer(s.messages)) return res.status(400).json({ error: 'There is nothing to analyze: the person said nothing in this conversation.', code: 'NOTHING_SAID' });

  /* Which settings: the branch asked for; else, for a test, the draft when there is one; else what is published. */
  let branch = typeof b.branch === 'string' && b.branch.trim() ? b.branch.trim() : null;
  let loaded = null;
  if (branch) {
    loaded = await loadAgent({ agentId: s.agent_id, user, branch });
  } else if (s.source === 'test') {
    loaded = await loadAgent({ agentId: s.agent_id, user, branch: 'draft' }).catch((err) => { if (err.code === 'NO_BRANCH') return null; throw err; });
    if (!loaded) loaded = await loadAgent({ agentId: s.agent_id, user, branch: MAIN });
  } else {
    loaded = await loadAgent({ agentId: s.agent_id, user, branch: MAIN });
  }
  if (!loaded) return res.status(404).json({ error: 'Not found' });
  branch = loaded.branch;
  const settings = readAnalysis(loaded.agent);

  const result = await judge({ session: s, settings, agentName: (loaded.agent && loaded.agent.name) || s.agent_name, ownerId: s.owner_id, orgId: s.org_id });
  const keep = b.keep !== false && (branch === MAIN || s.source === 'test');
  if (keep) {
    const analysis = await keepAnalysis({ sessionId: s.id, agentId: s.agent_id, orgId: s.org_id, result, through: s.updated_at_exact, by: user.userId });
    return res.json({ analysis, kept: true, branch });
  }
  return res.json({
    analysis: {
      status: 'done', score: result.score, passed: result.passed, passScore: result.passScore, summary: result.summary,
      goals: result.goals, model: result.model, costUsd: result.cost, by: user.userId, error: null, at: new Date().toISOString(),
    },
    kept: false,
    branch,
  });
}

/** How an agent's conversations did over the last `days` days. */
async function report(req, res, user) {
  const agentId = String(req.query.agentId);
  const { level } = await accessTo(user, 'agent', agentId);
  if (!allows(level, 'view')) return res.status(404).json({ error: 'Not found' });
  const days = Math.min(365, Math.max(1, parseInt(req.query.days, 10) || 30));
  const since = new Date(Date.now() - days * 86400000).toISOString();
  const [[totals], goals, recent] = await Promise.all([
    sql`
      select count(*) filter (where status = 'done')::int as analyzed,
             count(*) filter (where status = 'failed')::int as failed,
             round(avg(score) filter (where status = 'done'))::int as average,
             count(*) filter (where passed is true)::int as passed,
             count(*) filter (where passed is false)::int as not_passed
      from conversation_analyses where agent_id = ${agentId} and updated_at >= ${since}`,
    sql`
      select g->>'id' as id, max(g->>'name') as name, max(g->>'kind') as kind,
             count(*) filter (where (g->>'na')::boolean is not true)::int as judged,
             count(*) filter (where (g->>'failed')::boolean)::int as failed,
             round(avg((g->>'points')::numeric) * 100)::int as average
      from conversation_analyses ca, jsonb_array_elements(ca.goals) g
      where ca.agent_id = ${agentId} and ca.status = 'done' and ca.updated_at >= ${since}
      group by g->>'id'
      order by max(g->>'name')`,
    sql`
      select ca.session_id, ca.score, ca.passed, ca.status, ca.updated_at, cs.source, cs.started_at
      from conversation_analyses ca join chat_sessions cs on cs.id = ca.session_id
      where ca.agent_id = ${agentId}
      order by ca.updated_at desc limit 20`,
  ]);
  return res.json({
    report: {
      days,
      analyzed: totals.analyzed,
      failed: totals.failed,
      averageScore: totals.average,
      passed: totals.passed,
      notPassed: totals.not_passed,
      goals: goals.map((g) => ({ id: g.id, name: g.name, kind: g.kind, judged: g.judged, failed: g.failed, average: g.average })),
      recent: recent.map((r) => ({ conversationId: r.session_id, score: r.score, passed: r.passed, status: r.status, source: r.source, startedAt: r.started_at, at: r.updated_at })),
      lookbackDays: ANALYSIS_LIMITS.lookbackDays,
    },
  });
}

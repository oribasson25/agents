import { sql } from './_db.js';
import { requireSession } from './_auth.js';
import { member, visible, accessTo, allows, refuse } from './_access.js';
import { validSessionId } from './_agentRunner.js';
import { tagsFor } from './_tags.js';
import { listIssues } from './_issues.js';
import { startOf } from './_startTools.js';
import { changeMeta } from './_sessionMeta.js';
import { cleanRecords } from './_handoff.js';
import { analysisOf } from './_analysis.js';
import { keptTools } from './_toolOutcome.js';
import { recordingOf, recordedAmong } from './_testRecording.js';

/* How much of what a tool was given and gave back a test keeps: more than a customer's conversation does, since a test is there to be read. */
const TEST_TOOL_CHARS = 2000;

/** The ids of the agents whose conversations this person may read. */
async function readableAgentIds(user) {
  const me = await member(user);
  if (!me) return [];
  const rows = await sql`select id, org_id from agents where org_id = ${me.orgId}`;
  return (await visible(me, 'agent', rows)).map(({ row }) => row.id);
}

/**
 * Conversations for the signed-in user's agents, with the filters the
 * Interactions view offers. Admins may pass scope=all to see every user's
 * conversations.
 *
 * Manual test chats live in the same table under source 'test', because they
 * are the same thing — a conversation with an agent. They are NOT interactions
 * though: they are the builder talking to their own agent, so they are hidden
 * unless asked for by name (source=test), which is what the agent's Manual
 * tests tab does.
 *
 * Every filter is sent as a nullable parameter and tested with
 * `(param is null or …)`, so the statement stays static and fully parameterized.
 *
 *   GET ?…filters                → { sessions, total, sources } — each with its whole transcript
 *                                  and its details (`meta`, api/_sessionMeta.js)
 *   GET ?…filters&preview=1      → the same, each with first_user_message instead of messages
 *   GET ?id=<id> | ?ref=<ref>    → { session } — one conversation, whole, with its tags,
 *                                  its summary, the issues opened about it, `start`:
 *                                  what its start tools returned (api/_startTools.js), or null,
 *                                  `meta`: its details (api/_sessionMeta.js), {} if none, and
 *                                  `analysis`: its conversation analysis (api/_analysis.js), or null,
 *                                  and, for a voice test, `recording`: { url, keptUntil } (api/_testRecording.js), or null
 *   PATCH ?id=<id> { set?, remove? } → { ok, meta } — changes its details, for whoever may
 *                                  edit the chatbot: set { key: value } (null takes a key
 *                                  off), remove [key]
 *
 * Every conversation listed carries its `tags` and `open_issues` (how many are
 * not yet resolved), and its analysis's `analysis_score`, `analysis_passed` and
 * `analysis_status` (null when it has none); `tagId` keeps only the
 * conversations with that tag, `analysis` (passed, failed, analyzed, none),
 * `minScore`/`maxScore` and `goalFailed` (a goal's id) filter by the analysis,
 * and sort=score orders by its score. A test listed says whether it was recorded
 * (`recorded`).
 *
 * Every conversation also has `ref`, a short id of its own (migration 060)
 * that a link carries: /app#conversation/<ref>. Its full id cannot go in a
 * link, since a call's and a WhatsApp chat's carry the person's number. `q`
 * finds a conversation by its ref or its id as well as by what was said.
 */
export default async function handler(req, res) {
  const user = await requireSession(req, res);
  if (!user) return;
  if (req.method === 'PUT')    return saveTestSession(req, res, user);
  if (req.method === 'DELETE') return deleteSession(req, res, user);
  if (req.method === 'PATCH')  return changeDetails(req, res, user);
  if (req.method !== 'GET') return res.status(405).end();
  if (req.query.id || req.query.ref) return oneSession(req, res, user);

  const q            = str(req.query.q);
  const agentId      = str(req.query.agentId);
  const source       = str(req.query.source);
  const from         = str(req.query.from);          // ISO date (inclusive)
  const to           = str(req.query.to);            // ISO date (inclusive, end of day added below)
  const minSeconds   = int(req.query.minSeconds);
  const maxSeconds   = int(req.query.maxSeconds);
  const minMessages  = int(req.query.minMessages);
  const tagId        = str(req.query.tagId);
  /* Conversation analysis (api/_analysis.js): passed, failed, analyzed or none; a score range; a goal that failed. */
  const analysis     = ['passed', 'failed', 'analyzed', 'none'].includes(req.query.analysis) ? req.query.analysis : null;
  const minScore     = int(req.query.minScore);
  const maxScore     = int(req.query.maxScore);
  const goalFailed   = str(req.query.goalFailed);
  const sort         = ['started', 'duration', 'messages', 'updated', 'score'].includes(req.query.sort) ? req.query.sort : 'started';
  const dir          = req.query.dir === 'asc' ? 'asc' : 'desc';
  const limit        = Math.min(parseInt(req.query.limit) || 25, 200);
  const offset       = Math.max(parseInt(req.query.offset) || 0, 0);
  const allUsers     = !!user.isAdmin && req.query.scope === 'all';
  /* A list needs a line per conversation, not its transcript: with
     preview=1 only the first thing the person said comes back, and the
     whole conversation is read by id when it is opened. */
  const full         = req.query.preview !== '1';

  const toEnd = to ? `${to}T23:59:59.999Z` : null;
  /* A conversation is readable by whoever may see the chatbot it was with. */
  const readable = allUsers ? [] : await readableAgentIds(user);

  /* The usual order (newest first) is a plain column, so the index on
     started_at serves it; the others are worked out per row. */
  const byStarted = sort === 'started' && dir === 'desc';
  const listed = byStarted
    ? sql`
    select
      cs.id, cs.ref, cs.agent_id, cs.source,
      case when ${full}::boolean then cs.messages end as messages,
      case when ${full}::boolean then null else left((select m->>'content' from jsonb_array_elements(cs.messages) m where m->>'role' = 'user' limit 1), 300) end as first_user_message,
      cs.started_at, cs.updated_at,
      greatest(extract(epoch from (cs.updated_at - cs.started_at)), 0)::int as duration_seconds,
      jsonb_array_length(cs.messages)                                      as message_count,
      coalesce(cs.meta, '{}'::jsonb)                                        as meta,
      cs.holder_id,
      case when ${full}::boolean then cs.handoffs end as handoffs,
      (select coalesce(array_agg(b.data->>'name'), '{}') from agents b where b.id = any(cs.agent_ids) and b.id <> cs.agent_id) as handed_to,
      ca.score as analysis_score, ca.passed as analysis_passed, ca.status as analysis_status,
      a.data->>'name'   as agent_name,
      a.data->>'avatar' as agent_avatar,
      u.username        as owner_username
    from chat_sessions cs
    join agents a on a.id = cs.agent_id
    left join users u on u.id = a.user_id
    left join conversation_analyses ca on ca.session_id = cs.id
    where (${allUsers}::boolean or cs.agent_id = any(${readable}::text[]) or cs.agent_ids && ${readable}::text[])
      and (${agentId}::text is null or cs.agent_id = ${agentId} or cs.agent_ids @> array[${agentId}]::text[])
      and (case when ${source}::text is null then cs.source <> 'test' else cs.source = ${source} end)
      and (${q}::text is null or cs.messages::text ilike '%' || ${q} || '%' or cs.ref = ${refOf(q)} or cs.id = ${q})
      and (${from}::timestamptz is null or cs.started_at >= ${from}::timestamptz)
      and (${toEnd}::timestamptz is null or cs.started_at <= ${toEnd}::timestamptz)
      and (${minSeconds}::int is null or extract(epoch from (cs.updated_at - cs.started_at)) >= ${minSeconds})
      and (${maxSeconds}::int is null or extract(epoch from (cs.updated_at - cs.started_at)) <= ${maxSeconds})
      and (${minMessages}::int is null or jsonb_array_length(cs.messages) >= ${minMessages})
      and (${tagId}::text is null or exists (select 1 from conversation_tags ct where ct.session_id = cs.id and ct.tag_id = ${tagId} and ct.state = 'on'))
      and (${analysis}::text is null
        or (${analysis}::text = 'passed' and ca.passed is true)
        or (${analysis}::text = 'failed' and ca.passed is false)
        or (${analysis}::text = 'analyzed' and ca.status = 'done')
        or (${analysis}::text = 'none' and ca.session_id is null))
      and (${minScore}::int is null or ca.score >= ${minScore})
      and (${maxScore}::int is null or ca.score <= ${maxScore})
      and (${goalFailed}::text is null or exists (select 1 from jsonb_array_elements(ca.goals) g where g->>'id' = ${goalFailed} and (g->>'failed')::boolean))
    order by cs.started_at desc
    limit ${limit} offset ${offset}
  `
    : sql`
    select
      cs.id, cs.ref, cs.agent_id, cs.source,
      case when ${full}::boolean then cs.messages end as messages,
      case when ${full}::boolean then null else left((select m->>'content' from jsonb_array_elements(cs.messages) m where m->>'role' = 'user' limit 1), 300) end as first_user_message,
      cs.started_at, cs.updated_at,
      greatest(extract(epoch from (cs.updated_at - cs.started_at)), 0)::int as duration_seconds,
      jsonb_array_length(cs.messages)                                      as message_count,
      coalesce(cs.meta, '{}'::jsonb)                                        as meta,
      cs.holder_id,
      case when ${full}::boolean then cs.handoffs end as handoffs,
      (select coalesce(array_agg(b.data->>'name'), '{}') from agents b where b.id = any(cs.agent_ids) and b.id <> cs.agent_id) as handed_to,
      ca.score as analysis_score, ca.passed as analysis_passed, ca.status as analysis_status,
      a.data->>'name'   as agent_name,
      a.data->>'avatar' as agent_avatar,
      u.username        as owner_username
    from chat_sessions cs
    join agents a on a.id = cs.agent_id
    left join users u on u.id = a.user_id
    left join conversation_analyses ca on ca.session_id = cs.id
    where (${allUsers}::boolean or cs.agent_id = any(${readable}::text[]) or cs.agent_ids && ${readable}::text[])
      and (${agentId}::text is null or cs.agent_id = ${agentId} or cs.agent_ids @> array[${agentId}]::text[])
      and (case when ${source}::text is null then cs.source <> 'test' else cs.source = ${source} end)
      and (${q}::text is null or cs.messages::text ilike '%' || ${q} || '%' or cs.ref = ${refOf(q)} or cs.id = ${q})
      and (${from}::timestamptz is null or cs.started_at >= ${from}::timestamptz)
      and (${toEnd}::timestamptz is null or cs.started_at <= ${toEnd}::timestamptz)
      and (${minSeconds}::int is null or extract(epoch from (cs.updated_at - cs.started_at)) >= ${minSeconds})
      and (${maxSeconds}::int is null or extract(epoch from (cs.updated_at - cs.started_at)) <= ${maxSeconds})
      and (${minMessages}::int is null or jsonb_array_length(cs.messages) >= ${minMessages})
      and (${tagId}::text is null or exists (select 1 from conversation_tags ct where ct.session_id = cs.id and ct.tag_id = ${tagId} and ct.state = 'on'))
      and (${analysis}::text is null
        or (${analysis}::text = 'passed' and ca.passed is true)
        or (${analysis}::text = 'failed' and ca.passed is false)
        or (${analysis}::text = 'analyzed' and ca.status = 'done')
        or (${analysis}::text = 'none' and ca.session_id is null))
      and (${minScore}::int is null or ca.score >= ${minScore})
      and (${maxScore}::int is null or ca.score <= ${maxScore})
      and (${goalFailed}::text is null or exists (select 1 from jsonb_array_elements(ca.goals) g where g->>'id' = ${goalFailed} and (g->>'failed')::boolean))
    order by (
      case ${sort}::text
        when 'duration' then extract(epoch from (cs.updated_at - cs.started_at))
        when 'messages' then jsonb_array_length(cs.messages)::numeric
        when 'updated'  then extract(epoch from cs.updated_at)
        when 'score'    then coalesce(ca.score, -1)::numeric
        else extract(epoch from cs.started_at)
      end
    ) * (case when ${dir}::text = 'asc' then -1 else 1 end) desc
    limit ${limit} offset ${offset}
  `;

  const counted = sql`
    select count(*)::int as total
    from chat_sessions cs
    join agents a on a.id = cs.agent_id
    left join conversation_analyses ca on ca.session_id = cs.id
    where (${allUsers}::boolean or cs.agent_id = any(${readable}::text[]) or cs.agent_ids && ${readable}::text[])
      and (${agentId}::text is null or cs.agent_id = ${agentId} or cs.agent_ids @> array[${agentId}]::text[])
      and (case when ${source}::text is null then cs.source <> 'test' else cs.source = ${source} end)
      and (${q}::text is null or cs.messages::text ilike '%' || ${q} || '%' or cs.ref = ${refOf(q)} or cs.id = ${q})
      and (${from}::timestamptz is null or cs.started_at >= ${from}::timestamptz)
      and (${toEnd}::timestamptz is null or cs.started_at <= ${toEnd}::timestamptz)
      and (${minSeconds}::int is null or extract(epoch from (cs.updated_at - cs.started_at)) >= ${minSeconds})
      and (${maxSeconds}::int is null or extract(epoch from (cs.updated_at - cs.started_at)) <= ${maxSeconds})
      and (${minMessages}::int is null or jsonb_array_length(cs.messages) >= ${minMessages})
      and (${tagId}::text is null or exists (select 1 from conversation_tags ct where ct.session_id = cs.id and ct.tag_id = ${tagId} and ct.state = 'on'))
      and (${analysis}::text is null
        or (${analysis}::text = 'passed' and ca.passed is true)
        or (${analysis}::text = 'failed' and ca.passed is false)
        or (${analysis}::text = 'analyzed' and ca.status = 'done')
        or (${analysis}::text = 'none' and ca.session_id is null))
      and (${minScore}::int is null or ca.score >= ${minScore})
      and (${maxScore}::int is null or ca.score <= ${maxScore})
      and (${goalFailed}::text is null or exists (select 1 from jsonb_array_elements(ca.goals) g where g->>'id' = ${goalFailed} and (g->>'failed')::boolean))
  `;

  // Channels actually present, for the source filter's options.
  const present = sql`
    select cs.source, count(*)::int as count
    from chat_sessions cs
    join agents a on a.id = cs.agent_id
    where (${allUsers}::boolean or cs.agent_id = any(${readable}::text[]))
      and cs.source <> 'test'
    group by cs.source
    order by cs.source
  `;

  /* Three independent questions: asked at once rather than one after another. */
  const [rows, [countRow], sources] = await Promise.all([listed, counted, present]);
  const ids = rows.map((r) => r.id);
  const [tags, issues, recorded] = await Promise.all([
    tagsFor('conversation', ids),
    ids.length ? sql`
      select session_id, count(*)::int as n from issues
      where session_id = any(${ids}::text[]) and status in ('open', 'in_progress') group by session_id` : [],
    recordedAmong(rows.filter((r) => r.source === 'test').map((r) => r.id)),
  ]);
  const openIssues = new Map(issues.map((r) => [r.session_id, r.n]));
  const sessions = rows.map((r) => ({ ...r, tags: tags.get(r.id) || [], open_issues: openIssues.get(r.id) || 0, ...(recorded.has(r.id) ? { recorded: true } : {}) }));
  return res.json({ sessions, total: countRow.total, sources, limit, offset });
}

/** One conversation, whole, for whoever may see the chatbot it was with. */
async function oneSession(req, res, user) {
  const id = str(req.query.id);
  const read = (byId, byRef) => sql`
    select cs.id, cs.ref, cs.agent_id, cs.source, cs.messages, cs.started_at, cs.updated_at, cs.summary, cs.tagged_at,
           coalesce(to_jsonb(cs) -> 'meta', '{}'::jsonb) as meta,
           to_jsonb(cs) -> 'holder_id' as holder_id,
           coalesce(to_jsonb(cs) -> 'handoffs', '[]'::jsonb) as handoffs,
           coalesce(to_jsonb(cs) -> 'agent_ids', '[]'::jsonb) as agent_ids,
           greatest(extract(epoch from (cs.updated_at - cs.started_at)), 0)::int as duration_seconds,
           jsonb_array_length(cs.messages) as message_count,
           a.data->>'name' as agent_name, a.data->>'avatar' as agent_avatar
    from chat_sessions cs join agents a on a.id = cs.agent_id
    where (${byId}::text is not null and cs.id = ${byId}) or (${byRef}::text is not null and cs.ref = ${byRef})
  `;
  /* By its id, or by its short ref (from a link): ?ref= asks for the ref
     alone, and an id that matches no conversation is tried as a ref. */
  let [row] = req.query.ref ? await read(null, refOf(req.query.ref)) : await read(id, null);
  if (!row && !req.query.ref && refOf(id)) [row] = await read(null, refOf(id));
  if (!row) return res.status(404).json({ error: 'Not found' });
  /* Every chatbot that held it (api/_handoff.js): whoever may see any of them may read it. */
  const held = Array.isArray(row.agent_ids) ? row.agent_ids.filter((x) => typeof x === 'string') : [];
  if (!(user.isAdmin && req.query.scope === 'all')) {
    const levels = await Promise.all([row.agent_id, ...held.filter((x) => x !== row.agent_id)].map((id) => accessTo(user, 'agent', id).then((r) => r.level)));
    if (!levels.some((level) => allows(level, 'view'))) return res.status(404).json({ error: 'Not found' });
  }
  const [tags, issues, start, analysis, recording, names] = await Promise.all([
    tagsFor('conversation', [row.id]),
    listIssues(user, { conversationId: row.id, limit: 50 }),
    startOf(row.id),
    analysisOf(row.id),
    row.source === 'test' ? recordingOf(row.id) : null,
    held.length ? sql`select id, data->>'name' as name, data->>'avatar' as avatar from agents where id = any(${held}::text[])` : [],
  ]);
  /* Who each chatbot that held it is, for the labels on its messages. */
  const agents = Object.fromEntries(names.map((r) => [r.id, { name: r.name || 'AI Agent', avatar: r.avatar || null }]));
  return res.json({ session: { ...row, tags: tags.get(row.id) || [], issues: issues.issues, start, analysis, recording, agents } });
}

/**
 * Upsert one manual test conversation. Written after every turn rather than on
 * close, so a shut tab does not lose the run that just revealed the bug.
 * started_at is kept from the first write; updated_at is what gives the
 * conversation its duration.
 *
 * An answer comes with the skill it was given under (`skillName`) and the
 * tools it ran (`toolCalls`), or, as MCP's test_chatbot sends a conversation
 * back, under the names they are stored by (`skill`, `tools`). What was said in
 * a recorded voice test comes with the second of the recording it begins at
 * (`start`, as in a recording sent to an analyzer).
 */
async function saveTestSession(req, res, user) {
  const { id, agentId, messages, handoffs } = req.body || {};
  if (!id || !agentId) return res.status(400).json({ error: 'id and agentId are required' });
  if (!Array.isArray(messages) || messages.length === 0) {
    return res.status(400).json({ error: 'messages must be a non-empty array' });
  }

  /* Testing is reading: anyone who may see the chatbot may talk to it. */
  const { level } = await accessTo(user, 'agent', agentId);
  if (!allows(level, 'view')) return res.status(404).json({ error: 'Agent not found' });

  // Only the conversation itself is stored — no UI bookkeeping, no typing rows.
  const clean = messages
    .filter(m => m && (m.role === 'user' || m.role === 'agent' || m.role === 'assistant'))
    .map(m => {
      const said = m.role !== 'user';
      const skill = said ? str(m.skillName || m.skill) : null;
      const tools = said ? keptTools(Array.isArray(m.toolCalls) ? m.toolCalls : m.tools, TEST_TOOL_CHARS) : [];
      return {
        role: m.role === 'agent' ? 'assistant' : m.role,
        content: typeof m.content === 'string' ? m.content : String(m.content ?? ''),
        skill: skill ? skill.slice(0, 200) : undefined,
        /* Which chatbot wrote it, once another took the conversation over (api/_handoff.js). */
        agent: said && typeof m.agent === 'string' && /^[\w-]{1,64}$/.test(m.agent) ? m.agent : undefined,
        tools: tools.length ? tools : undefined,
        start: typeof m.start === 'number' && m.start >= 0 && m.start < 86400 ? Math.round(m.start * 100) / 100 : undefined,
      };
    });
  if (clean.length === 0) return res.status(400).json({ error: 'nothing worth storing' });

  /* The id is the browser's to choose, so a conversation already stored
     under it is only replaced when it is this agent's own test: never
     somebody's widget or WhatsApp conversation, never another agent's. */
  if (!validSessionId(id)) return res.status(400).json({ error: 'id must be up to 120 letters, digits or _ . : + -, and may not start with wa_ or wal_' });
  /* Where the editor's test chat passed the conversation to another chatbot (it runs in the browser):
     kept to be shown, and nothing else (no holder, and agent_ids stays empty, so a test never lists
     under another chatbot). Sent without it (MCP's test_chatbot, which keeps its own with
     keepHandoff), the log stays as it is. */
  const sent = Array.isArray(handoffs);
  const passed = cleanRecords(handoffs);
  const written = await sql`
    insert into chat_sessions (id, agent_id, source, messages, handoffs)
    values (${id}, ${agentId}, 'test', ${JSON.stringify(clean)}::jsonb, ${JSON.stringify(passed)}::jsonb)
    on conflict (id) do update set
      messages   = excluded.messages,
      handoffs   = case when ${sent}::boolean then excluded.handoffs else chat_sessions.handoffs end,
      updated_at = now()
    where chat_sessions.agent_id = excluded.agent_id and chat_sessions.source = 'test'
    returning id
  `;
  if (!written.length) return res.status(409).json({ error: 'That conversation id is taken. Start a new test conversation.' });
  return res.json({ ok: true, id, stored: clean.length });
}

/** A conversation's details (api/_sessionMeta.js), changed by someone who may edit the chatbot it was with. */
async function changeDetails(req, res, user) {
  const id = str(req.query.id);
  if (!id) return res.status(400).json({ error: 'id is required' });
  const [found] = await sql`select agent_id from chat_sessions where id = ${id}`;
  if (!found) return res.status(404).json({ error: 'Not found' });
  const { level } = await accessTo(user, 'agent', found.agent_id);
  if (!allows(level, 'edit')) return refuse(res, level, 'this AI Agent');
  const b = req.body || {};
  try {
    const meta = await changeMeta(id, { set: b.set === undefined ? {} : b.set, remove: b.remove === undefined ? [] : b.remove });
    if (!meta) return res.status(404).json({ error: 'Not found' });
    return res.json({ ok: true, id, meta });
  } catch (err) {
    if (err.status) return res.status(err.status).json({ error: err.message, code: err.code });
    throw err;
  }
}

/** A conversation, deleted by someone who may edit the chatbot it was with. */
async function deleteSession(req, res, user) {
  const id = str(req.query.id);
  if (!id) return res.status(400).json({ error: 'id is required' });
  const [found] = await sql`select agent_id from chat_sessions where id = ${id}`;
  if (!found) return res.status(404).json({ error: 'Not found' });
  const { level } = await accessTo(user, 'agent', found.agent_id);
  if (!allows(level, 'edit')) return refuse(res, level, 'this AI Agent');
  const rows = await sql`delete from chat_sessions where id = ${id} returning id`;
  if (rows.length === 0) return res.status(404).json({ error: 'Not found' });
  return res.json({ ok: true, id });
}

function str(value) {
  const v = (value ?? '').toString().trim();
  return v === '' ? null : v;
}

/** A conversation's short ref, as typed or pasted (any case), or null when it cannot be one. */
function refOf(value) {
  const v = (str(value) || '').toLowerCase();
  return /^[2-9a-hjkmnp-z]{10}$/.test(v) ? v : null;
}

function int(value) {
  const v = str(value);
  if (v === null) return null;
  const n = parseInt(v, 10);
  return Number.isFinite(n) ? n : null;
}

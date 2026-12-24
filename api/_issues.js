/**
 * Issues: something somebody has to fix, noticed in a conversation or an
 * automation run.
 *
 * Each has a number per organization (ISS-0001, handed out by
 * issue_counters in one statement, so two at once never get the same one), a
 * title, a description, a severity (high, medium, low) and a status (open, in
 * progress, resolved, closed), and points at where it showed: a message in a
 * conversation, a step in a run, or just a chatbot or an automation. The words
 * it is about are copied into `quote`, so the issue still reads when the
 * conversation is deleted or the run is pruned.
 *
 * Who may see one is decided by what it points at: whoever may view that
 * chatbot or automation may read the issue, update it and open more like it —
 * reviewing conversations is often a viewer's whole job. An issue about
 * nothing in particular is the whole organization's. Deleting is for the
 * organization's admin and whoever opened it.
 */
import { randomUUID } from 'node:crypto';
import { sql } from './_db.js';
import { member, accessTo, allows, isOrgAdmin, readableIds, levelFor } from './_access.js';
import { recordChange } from './_changes.js';

export const SEVERITIES = ['high', 'medium', 'low'];
export const STATUSES = ['open', 'in_progress', 'resolved', 'closed'];
export const ISSUE_LIMITS = { title: 160, description: 8000, quote: 1200, list: 200 };
const VIA = ['user', 'mcp', 'cli', 'psa', 'tag'];

const fail = (message, code, status = 400) => Object.assign(new Error(message), { code, status });

/** ISS-0012 for 12. */
export const issueKey = (n) => `ISS-${String(n).padStart(4, '0')}`;

/** "ISS-0012", "iss-12", "#12" and "12" are number 12; anything else is an id. */
export function parseIssueRef(ref) {
  const s = String(ref ?? '').trim();
  const m = /^(?:iss-?|#)?0*(\d{1,9})$/i.exec(s);
  return m ? { number: parseInt(m[1], 10) } : { id: s };
}

/** The fields of a new or changed issue, checked. With `partial`, only those present. */
export function cleanIssueInput(input = {}, { partial = false } = {}) {
  const i = input && typeof input === 'object' ? input : {};
  const out = {};
  const has = (k) => !partial || i[k] !== undefined;
  if (has('title')) {
    const t = typeof i.title === 'string' ? i.title.trim().replace(/\s+/g, ' ') : '';
    if (!t) throw fail('An issue needs a title: what went wrong, in a few words.', 'BAD_ISSUE');
    out.title = t.slice(0, ISSUE_LIMITS.title);
  }
  if (has('description')) out.description = typeof i.description === 'string' ? i.description.trim().slice(0, ISSUE_LIMITS.description) : '';
  if (has('severity')) {
    const s = i.severity == null ? 'medium' : String(i.severity).toLowerCase();
    if (!SEVERITIES.includes(s)) throw fail('severity is high, medium or low.', 'BAD_ISSUE');
    out.severity = s;
  }
  if (has('status')) {
    const s = i.status == null ? 'open' : String(i.status).toLowerCase().replace(/[\s-]+/g, '_');
    if (!STATUSES.includes(s)) throw fail('status is open, in_progress, resolved or closed.', 'BAD_ISSUE');
    out.status = s;
  }
  const who = i.assigneeId !== undefined ? i.assigneeId : i.assignee;
  if (who !== undefined) out.assignee_id = who ? String(who).trim() : null;
  return out;
}

/**
 * A new issue is something the rest of the organization has not seen: it
 * marks Issues in the sidebar of everyone who may read it, except whoever
 * opened it. `via` is 'tag' when a tag opened it by itself.
 */
async function noteNewIssue({ orgId, issueId, number, title, agentId, automationId, createdBy, via }) {
  /* The automations listening for new issues (api/_automationEvents.js, loaded only now). */
  await import('./_automationEvents.js').then(async (m) => {
    const [r] = await sql`select severity, status, description, session_id from issues where id = ${issueId}`;
    if (!r) return;
    await m.emitEvent({
      orgId, type: 'issue_opened', skipAutomationId: automationId || null,
      ev: { severity: r.severity },
      input: async () => ({
        issue: { key: issueKey(number), title, description: r.description || '', severity: r.severity, status: r.status, openedBy: via || 'user' },
        ...(r.session_id ? (await m.conversationById(r.session_id)) || {} : {}),
        ...(agentId ? { agentId } : {}), ...(automationId ? { automationId } : {}),
      }),
    });
  }).catch(() => {});
  try {
    const people = await sql`select id, is_admin, org_role, org_access from users where org_id = ${orgId}`;
    const kind = agentId ? 'agent' : automationId ? 'automation' : null;
    const grants = kind
      ? new Map((await sql`select user_id, level from access_grants where kind = ${kind} and item_id = ${agentId || automationId}`).map((r) => [r.user_id, r.level]))
      : new Map();
    for (const p of people) {
      if (p.id === createdBy) continue;
      const me = { userId: p.id, isPlatformAdmin: !!p.is_admin, orgId, orgRole: p.org_role === 'admin' ? 'admin' : 'member', orgAccess: p.org_access || 'none' };
      if (kind && levelFor(me, orgId, grants.get(p.id)) === 'none') continue;
      await recordChange({ userId: p.id, via, area: 'issues', itemId: issueId, itemName: `${issueKey(number)} ${title}`.slice(0, 120), action: 'create' });
    }
  } catch (err) {
    console.error('[issues] could not mark a new issue:', err.message);
  }
}

/** The next number in an organization. */
async function nextNumber(orgId) {
  const [row] = await sql`
    insert into issue_counters (org_id, last) values (${orgId}, 1)
    on conflict (org_id) do update set last = issue_counters.last + 1
    returning last
  `;
  return row.last;
}

const contentText = (c) => (typeof c === 'string' ? c
  : Array.isArray(c) ? c.map((p) => (p && typeof p.text === 'string' ? p.text : '')).join(' ').trim()
  : c == null ? '' : String(c));

/**
 * Where a new issue points, checked against what the person may see:
 * `{ sessionId, runId, agentId, automationId, messageIndex, stepId, quote }`.
 */
async function linkFor(user, me, i) {
  const conversationId = i.conversationId || i.sessionId;
  if (conversationId) {
    const [row] = await sql`
      select cs.id, cs.agent_id, cs.messages from chat_sessions cs where cs.id = ${String(conversationId)}`;
    if (!row) throw fail('That conversation was not found.', 'NOT_FOUND', 404);
    const { level } = await accessTo(user, 'agent', row.agent_id, me);
    if (!allows(level, 'view')) throw fail('That conversation was not found.', 'NOT_FOUND', 404);
    const msgs = Array.isArray(row.messages) ? row.messages : [];
    const idx = i.messageIndex == null || i.messageIndex === '' ? null : parseInt(i.messageIndex, 10);
    if (idx !== null && !(idx >= 0 && idx < msgs.length)) throw fail(`messageIndex is 0 to ${msgs.length - 1} for this conversation.`, 'BAD_ISSUE');
    const quote = idx !== null ? contentText(msgs[idx] && msgs[idx].content) : '';
    return { session_id: row.id, agent_id: row.agent_id, message_index: idx, quote: quote.slice(0, ISSUE_LIMITS.quote) };
  }
  if (i.runId) {
    const [run] = await sql`select id, automation_id from automation_runs where id = ${String(i.runId)}`;
    if (!run) throw fail('That run was not found.', 'NOT_FOUND', 404);
    const { level } = await accessTo(user, 'automation', run.automation_id, me);
    if (!allows(level, 'view')) throw fail('That run was not found.', 'NOT_FOUND', 404);
    let quote = '';
    const stepId = i.stepId ? String(i.stepId).slice(0, 80) : null;
    if (stepId) {
      const [step] = await sql`
        select step_name, error, output from automation_run_steps
        where run_id = ${run.id} and step_id = ${stepId} order by id desc limit 1`;
      if (!step) throw fail('That run has no such step.', 'BAD_ISSUE');
      quote = step.error ? String(step.error) : JSON.stringify(step.output ?? null);
    }
    return { run_id: run.id, automation_id: run.automation_id, step_id: stepId, quote: quote.slice(0, ISSUE_LIMITS.quote) };
  }
  const agentId = i.agentId || i.chatbotId;
  if (agentId) {
    const { level, item } = await accessTo(user, 'agent', agentId, me);
    if (!item || !allows(level, 'view')) throw fail('That agent was not found.', 'NOT_FOUND', 404);
    return { agent_id: item.id };
  }
  if (i.automationId) {
    const { level, item } = await accessTo(user, 'automation', i.automationId, me);
    if (!item || !allows(level, 'view')) throw fail('That automation was not found.', 'NOT_FOUND', 404);
    return { automation_id: item.id };
  }
  return {};
}

/** The person an issue is given to, by id or username: someone in the organization. */
async function checkAssignee(orgId, ref) {
  if (!ref) return null;
  const [u] = await sql`select id from users where org_id = ${orgId} and (id = ${ref} or lower(username) = lower(${ref}))`;
  if (!u) throw fail('The assignee must be somebody in your organization (their username).', 'BAD_ISSUE');
  return u.id;
}

/** One issue of an organization, by id or by number, with the names it refers to. */
async function issueRow(orgId, { id = null, number = null }) {
  const [row] = await sql`
    select i.*, a.data->>'name' as agent_name, a.data->>'avatar' as agent_avatar, au.data->>'name' as automation_name,
           asg.username as assignee_name, cr.username as created_by_name, t.name as tag_name
    from issues i
    left join agents a on a.id = i.agent_id
    left join automations au on au.id = i.automation_id
    left join users asg on asg.id = i.assignee_id
    left join users cr on cr.id = i.created_by
    left join tags t on t.id = i.tag_id
    where i.org_id = ${orgId}
      and (${id}::text is null or i.id = ${id})
      and (${number}::int is null or i.number = ${number})
    limit 1
  `;
  return row || null;
}

/** An issue as the screens and tools read it. */
export function shapeIssue(r) {
  return {
    id: r.id,
    number: r.number,
    key: issueKey(r.number),
    title: r.title,
    description: r.description,
    severity: r.severity,
    status: r.status,
    assignee: r.assignee_id ? { id: r.assignee_id, name: r.assignee_name || '' } : null,
    conversationId: r.session_id || null,
    runId: r.run_id || null,
    agentId: r.agent_id || null,
    agentName: r.agent_name || null,
    agentAvatar: r.agent_avatar || null,
    automationId: r.automation_id || null,
    automationName: r.automation_name || null,
    messageIndex: r.message_index,
    stepId: r.step_id || null,
    quote: r.quote || '',
    tag: r.tag_id ? { id: r.tag_id, name: r.tag_name || '' } : null,
    createdBy: r.created_by_name || null,
    createdVia: r.created_via,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
    resolvedAt: r.resolved_at,
    closedAt: r.closed_at,
  };
}

/** Whether this person may read an issue, from what it points at. */
function canSee(seen, r) {
  if (seen.all) return true;
  if (r.agent_id) return seen.agents.has(r.agent_id);
  if (r.automation_id) return seen.automations.has(r.automation_id);
  return true;
}

export async function createIssue(user, input, { via = 'user' } = {}) {
  const me = await member(user);
  if (!me || !me.orgId) throw fail('Not found', 'NOT_FOUND', 404);
  const f = cleanIssueInput(input);
  const link = await linkFor(user, me, input || {});
  const assignee = await checkAssignee(me.orgId, f.assignee_id);
  const number = await nextNumber(me.orgId);
  const id = randomUUID();
  await sql`
    insert into issues (id, org_id, number, title, description, severity, status, assignee_id,
                        session_id, run_id, agent_id, automation_id, message_index, step_id, quote,
                        created_by, created_via,
                        resolved_at, closed_at)
    values (${id}, ${me.orgId}, ${number}, ${f.title}, ${f.description}, ${f.severity}, ${f.status}, ${assignee},
            ${link.session_id || null}, ${link.run_id || null}, ${link.agent_id || null}, ${link.automation_id || null},
            ${link.message_index ?? null}, ${link.step_id || null}, ${link.quote || ''},
            ${me.userId}, ${VIA.includes(via) ? via : 'user'},
            ${f.status === 'resolved' || f.status === 'closed' ? new Date().toISOString() : null},
            ${f.status === 'closed' ? new Date().toISOString() : null})
  `;
  await noteNewIssue({ orgId: me.orgId, issueId: id, number, title: f.title, agentId: link.agent_id || null,
    automationId: link.automation_id || null, createdBy: me.userId, via: VIA.includes(via) && via !== 'user' ? via : 'user' });
  return shapeIssue(await issueRow(me.orgId, { id }));
}

/**
 * An issue a tag opened by itself, once per tag and conversation (or run). Its
 * title is the tag's name and its description the model's reason.
 */
export async function openIssueFromTag({ tag, itemType, itemId, agentId = null, automationId = null, reason = '', userId = null }) {
  const sessionId = itemType === 'conversation' ? itemId : null;
  const runId = itemType === 'run' ? itemId : null;
  const [already] = sessionId
    ? await sql`select number from issues where tag_id = ${tag.id} and session_id = ${sessionId}`
    : await sql`select number from issues where tag_id = ${tag.id} and run_id = ${runId}`;
  if (already) return { key: issueKey(already.number), created: false };
  const number = await nextNumber(tag.org_id);
  const description = [reason, `Opened by the tag "${tag.name}".`].filter(Boolean).join('\n\n');
  const id = randomUUID();
  const rows = await sql`
    insert into issues (id, org_id, number, title, description, severity, session_id, run_id, agent_id,
                        automation_id, tag_id, created_by, created_via)
    values (${id}, ${tag.org_id}, ${number}, ${tag.name}, ${description}, ${tag.issue_severity || 'medium'},
            ${sessionId}, ${runId}, ${agentId}, ${automationId}, ${tag.id}, ${userId}, 'tag')
    on conflict do nothing
    returning number
  `;
  if (!rows.length) return null;
  await noteNewIssue({ orgId: tag.org_id, issueId: id, number, title: tag.name, agentId, automationId, createdBy: userId, via: 'tag' });
  return { key: issueKey(rows[0].number), created: true };
}

/** One issue by id or number ("ISS-0012"), if this person may see it; with the conversation around it. */
export async function getIssue(user, ref, { context = false } = {}) {
  const me = await member(user);
  if (!me || !me.orgId) return null;
  const r = parseIssueRef(ref);
  const row = await issueRow(me.orgId, r.number !== undefined ? { number: r.number } : { id: r.id || null });
  if (!row) return null;
  const seen = await readableIds(me);
  if (!canSee(seen, row)) return null;
  const issue = shapeIssue(row);
  if (context && row.session_id) {
    const [cs] = await sql`select messages, source, started_at from chat_sessions where id = ${row.session_id}`;
    if (cs) {
      const msgs = (Array.isArray(cs.messages) ? cs.messages : []).map((m, index) => ({ index, role: m.role, content: contentText(m.content) }));
      const at = row.message_index ?? msgs.length - 1;
      issue.conversation = {
        channel: cs.source, started: cs.started_at, messages: msgs.length,
        excerpt: msgs.slice(Math.max(0, at - 3), at + 3).filter((m) => m.role === 'user' || m.role === 'assistant'),
      };
    }
  }
  if (context && row.run_id) {
    const [run] = await sql`select status, error, started_at from automation_runs where id = ${row.run_id}`;
    if (run) issue.run = { status: run.status, error: run.error || null, started: run.started_at };
  }
  return issue;
}

/**
 * The issues this person may see, newest first, with the counts per status
 * for the tabs. Filters: status, severity, chatbot, automation, assignee
 * ('me', an id, or 'none'), conversation, run, tag, and text.
 */
export async function listIssues(user, q = {}) {
  const me = await member(user);
  if (!me || !me.orgId) return { issues: [], total: 0, counts: {} };
  const seen = await readableIds(me);
  const status = q.status && STATUSES.includes(q.status) ? q.status : null;
  const severity = q.severity && SEVERITIES.includes(q.severity) ? q.severity : null;
  const agentId = q.agentId || null;
  const automationId = q.automationId || null;
  let assignee = q.assignee === 'me' ? me.userId : q.assignee || null;
  if (assignee && assignee !== 'none' && assignee !== me.userId) {
    const [u] = await sql`select id from users where org_id = ${me.orgId} and (id = ${assignee} or lower(username) = lower(${assignee}))`;
    assignee = u ? u.id : '(nobody)';
  }
  const sessionId = q.conversationId || q.sessionId || null;
  const runId = q.runId || null;
  const tagId = q.tagId || null;
  const text = typeof q.q === 'string' && q.q.trim() ? q.q.trim().slice(0, 200) : null;
  const limit = Math.max(1, Math.min(ISSUE_LIMITS.list, parseInt(q.limit, 10) || 50));
  const offset = Math.max(0, parseInt(q.offset, 10) || 0);
  const agents = [...seen.agents];
  const automations = [...seen.automations];
  const bySeverity = q.sort === 'severity';
  /* The same filters twice, written out: one statement lists, the other counts per status for the tabs. */
  const [rows, counts] = await Promise.all([
    sql`
      select i.*, a.data->>'name' as agent_name, a.data->>'avatar' as agent_avatar, au.data->>'name' as automation_name,
             asg.username as assignee_name, cr.username as created_by_name, t.name as tag_name,
             count(*) over () as total
      from issues i
      left join agents a on a.id = i.agent_id
      left join automations au on au.id = i.automation_id
      left join users asg on asg.id = i.assignee_id
      left join users cr on cr.id = i.created_by
      left join tags t on t.id = i.tag_id
      where i.org_id = ${me.orgId}
        and (${seen.all}::boolean
             or (i.agent_id is not null and i.agent_id = any(${agents}::text[]))
             or (i.agent_id is null and i.automation_id is not null and i.automation_id = any(${automations}::text[]))
             or (i.agent_id is null and i.automation_id is null))
        and (${severity}::text is null or i.severity = ${severity})
        and (${agentId}::text is null or i.agent_id = ${agentId})
        and (${automationId}::text is null or i.automation_id = ${automationId})
        and (${assignee}::text is null or (case when ${assignee} = 'none' then i.assignee_id is null else i.assignee_id = ${assignee} end))
        and (${sessionId}::text is null or i.session_id = ${sessionId})
        and (${runId}::text is null or i.run_id = ${runId})
        and (${tagId}::text is null or i.tag_id = ${tagId})
        and (${text}::text is null or i.title ilike '%' || ${text} || '%' or i.description ilike '%' || ${text} || '%'
             or i.quote ilike '%' || ${text} || '%' or ('ISS-' || lpad(i.number::text, 4, '0')) ilike '%' || ${text} || '%')
        and (${status}::text is null or i.status = ${status})
      order by (case when ${bySeverity}::boolean then (case i.severity when 'high' then 0 when 'medium' then 1 else 2 end) else 0 end),
               i.created_at desc
      limit ${limit} offset ${offset}
    `,
    sql`
      select i.status, count(*)::int as n
      from issues i
      where i.org_id = ${me.orgId}
        and (${seen.all}::boolean
             or (i.agent_id is not null and i.agent_id = any(${agents}::text[]))
             or (i.agent_id is null and i.automation_id is not null and i.automation_id = any(${automations}::text[]))
             or (i.agent_id is null and i.automation_id is null))
        and (${severity}::text is null or i.severity = ${severity})
        and (${agentId}::text is null or i.agent_id = ${agentId})
        and (${automationId}::text is null or i.automation_id = ${automationId})
        and (${assignee}::text is null or (case when ${assignee} = 'none' then i.assignee_id is null else i.assignee_id = ${assignee} end))
        and (${sessionId}::text is null or i.session_id = ${sessionId})
        and (${runId}::text is null or i.run_id = ${runId})
        and (${tagId}::text is null or i.tag_id = ${tagId})
        and (${text}::text is null or i.title ilike '%' || ${text} || '%' or i.description ilike '%' || ${text} || '%'
             or i.quote ilike '%' || ${text} || '%' or ('ISS-' || lpad(i.number::text, 4, '0')) ilike '%' || ${text} || '%')
      group by i.status
    `,
  ]);
  const byStatus = Object.fromEntries(STATUSES.map((s) => [s, 0]));
  for (const c of counts) byStatus[c.status] = c.n;
  /* Who an issue can be given to: everyone in the organization, by name. */
  const people = q.people === '1' || q.people === true
    ? await sql`select id, username from users where org_id = ${me.orgId} order by lower(username)`
    : undefined;
  return {
    issues: rows.map(shapeIssue),
    total: rows.length ? Number(rows[0].total) : 0,
    counts: byStatus,
    ...(people ? { people } : {}),
  };
}

export async function updateIssue(user, ref, patch) {
  const me = await member(user);
  const current = await getIssue(user, ref);
  if (!current) throw fail('Issue not found', 'NOT_FOUND', 404);
  const f = cleanIssueInput(patch, { partial: true });
  const assignee = f.assignee_id !== undefined ? await checkAssignee(me.orgId, f.assignee_id) : undefined;
  const next = {
    title: f.title ?? current.title,
    description: f.description ?? current.description,
    severity: f.severity ?? current.severity,
    status: f.status ?? current.status,
  };
  const moved = next.status !== current.status;
  await sql`
    update issues set
      title = ${next.title}, description = ${next.description}, severity = ${next.severity}, status = ${next.status},
      assignee_id = case when ${assignee !== undefined}::boolean then ${assignee ?? null} else assignee_id end,
      resolved_at = case when not ${moved}::boolean then resolved_at
                         when ${next.status} in ('resolved', 'closed') then coalesce(resolved_at, now())
                         else null end,
      closed_at = case when not ${moved}::boolean then closed_at
                       when ${next.status} = 'closed' then now() else null end,
      updated_at = now()
    where id = ${current.id}
  `;
  return getIssue(user, current.id);
}

export async function deleteIssue(user, ref) {
  const me = await member(user);
  const current = await getIssue(user, ref);
  if (!current) throw fail('Issue not found', 'NOT_FOUND', 404);
  const [row] = await sql`select created_by from issues where id = ${current.id}`;
  if (!(me.isPlatformAdmin || isOrgAdmin(me) || (row && row.created_by === me.userId))) {
    throw fail('Only whoever opened an issue, or your organization\'s admin, may delete it. Closing it keeps the record.', 'READ_ONLY', 403);
  }
  await sql`delete from issues where id = ${current.id}`;
  return { ok: true, key: current.key };
}

/** For the sidebar: open issues of high severity this person may see. */
export async function openHighCount(user) {
  const r = await listIssues(user, { severity: 'high', status: 'open', limit: 1 });
  return r.counts.open || 0;
}

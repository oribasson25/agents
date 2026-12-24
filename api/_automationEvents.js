/**
 * Triggers that are things happening on the platform itself:
 *
 *   conversation_end   a conversation ended: a call hung up, the agent ended a
 *                      WhatsApp chat, or anything else went quiet for
 *                      QUIET_MINUTES (the same rule conversation analysis uses)
 *   tag_added          a tag was put on a conversation or an automation run,
 *                      by a person, by the model or by a tool's outcome
 *   analysis_done      a conversation was analyzed (api/_analysis.js), with a
 *                      condition on its score if the trigger has one
 *   campaign_done      a call campaign called everyone it was going to
 *   issue_opened       an issue was opened, by a person or by a tag
 *
 * `fireEvent` starts every live automation of the organization with a trigger
 * of that kind whose settings match, as many automations as match, each once
 * (its first matching trigger). It never throws and never holds the caller
 * up for long: whatever went wrong is logged.
 *
 * The places these happen call `emitEvent` (below), which loads this module
 * only when it is needed, so the modules that emit (tags, issues, analysis,
 * campaigns) do not import the automation engine.
 */
import { sql } from './_db.js';
import { startRun, workRun, publicBase } from './_automations.js';
import { triggersOfType, EVENT_TRIGGERS } from './_automationSpec.js';
import { transcriptText } from './_tags.js';

export const EVENT_LIMITS = {
  quietMinutes: 30,
  /* A conversation that ended longer ago than this is not announced. */
  lookbackHours: 48,
  perTick: 50,
  transcriptChars: 20000,
};

const list = (v) => (Array.isArray(v) ? v.map(String).filter(Boolean) : []);
const anyOf = (wanted, value) => !wanted.length || wanted.includes(String(value || ''));

/** Does a trigger's settings let this event through? */
export function eventMatches(type, config = {}, ev = {}) {
  const c = config || {};
  switch (type) {
    case 'conversation_end': {
      if (!anyOf(list(c.agentIds), ev.agentId)) return false;
      if (!anyOf(list(c.channels), ev.channel)) return false;
      const least = Number(c.minMessages);
      if (Number.isFinite(least) && least > 0 && (Number(ev.customerMessages) || 0) < least) return false;
      return true;
    }
    case 'tag_added': {
      if (!anyOf(list(c.tagIds), ev.tagId)) return false;
      const items = c.items === 'run' || c.items === 'any' ? c.items : 'conversation';
      return items === 'any' || items === ev.itemType;
    }
    case 'analysis_done': {
      if (!anyOf(list(c.agentIds), ev.agentId)) return false;
      const when = c.when || 'any';
      const score = ev.score === null || ev.score === undefined ? null : Number(ev.score);
      const line = Number(c.score);
      if (when === 'below') return score !== null && score < line;
      if (when === 'above') return score !== null && score >= line;
      if (when === 'failed') return ev.passed === false;
      if (when === 'passed') return ev.passed === true;
      return true;
    }
    case 'campaign_done':
      return anyOf(list(c.campaignIds), ev.campaignId) && anyOf(list(c.agentIds), ev.agentId);
    case 'issue_opened':
      return anyOf(list(c.severities), ev.severity);
    default:
      return false;
  }
}

/**
 * Starts the organization's live automations listening for `type` whose
 * trigger matches `ev` (what the trigger's settings are compared with);
 * `input` (or `ev`) is what {{trigger.…}} reads — a function to build it only
 * when some automation is listening. An automation published after the event
 * (`ev.at`, default now) is not started by it. Returns the run ids.
 */
export async function fireEvent({ orgId, type, ev = {}, input = null, skipAutomationId = null }) {
  if (!orgId || !EVENT_TRIGGERS.includes(type)) return [];
  try {
    const rows = await sql`
      select a.*, h.host as last_host
      from automations a
      left join lateral (
        select host from automation_runs r
        where r.automation_id = a.id and r.host is not null order by r.started_at desc limit 1
      ) h on true
      where a.org_id = ${orgId} and a.enabled and a.published is not null
        and (a.published->'trigger'->>'type' = ${type}
             or coalesce(a.published->'moreTriggers', '[]'::jsonb) @> ${JSON.stringify([{ type }])}::jsonb)
    `;
    const started = [];
    const at = ev.at ? new Date(ev.at) : new Date();
    let built = null;
    const given = async () => {
      if (!built) built = typeof input === 'function' ? Promise.resolve(input()) : Promise.resolve(input || ev);
      return built;
    };
    for (const row of rows || []) {
      /* An automation is not started by what it did itself (a tag on its own run). */
      if (skipAutomationId && row.id === skipAutomationId) continue;
      const since = row.trigger_state && row.trigger_state.since ? new Date(row.trigger_state.since) : null;
      if (since && since > at) continue;
      const hit = triggersOfType(row.published, type).find((t) => eventMatches(type, t.config, ev));
      if (!hit) continue;
      try {
        const runId = await startRun({ row, mode: 'live', source: 'event', host: row.last_host || null, triggerId: hit.id,
                                       input: { event: type, ...((await given()) || {}) } });
        started.push(runId);
        workRun(runId, { host: row.last_host || null }).catch((err) => console.error('[automations] event run', runId, err.message));
      } catch (err) {
        console.error(`[automations] ${row.id} did not start on ${type}:`, err.message);
      }
    }
    return started;
  } catch (err) {
    console.error(`[automations] ${type} event:`, err.message);
    return [];
  }
}

/** The app's address, for the links an event hands in. */
export const eventBase = () => publicBase(null, null) || '';

/** What the places events happen call: loads this module only then, never throws. */
export function emitEvent(args) {
  return fireEvent(args).catch(() => []);
}

/* ─────────────────── a conversation ended ─────────────────── */

const CONVERSATION_ID_PHONE = /\+\d{8,15}/;

/** A conversation as a trigger hands it in: its ref and link, never its id (it may hold a phone number). */
export function conversationInput(row, { base = null, agentName = '' } = {}) {
  const messages = Array.isArray(row.messages) ? row.messages : [];
  const customer = messages.filter((m) => m && m.role === 'user').length;
  const phone = (String(row.id || '').match(CONVERSATION_ID_PHONE) || [])[0] || '';
  const meta = row.meta && typeof row.meta === 'object' ? row.meta : {};
  return {
    conversation: {
      ref: row.ref || '',
      link: row.ref && base ? `${base}/app#conversation/${row.ref}` : '',
      channel: row.source || '',
      agentId: row.agent_id || '',
      agentName,
      startedAt: row.started_at ? new Date(row.started_at).toISOString() : null,
      endedAt: row.updated_at ? new Date(row.updated_at).toISOString() : null,
      messages: messages.length,
      customerMessages: customer,
      phone,
      summary: row.summary || '',
      details: meta.details && typeof meta.details === 'object' ? meta.details : {},
    },
    transcript: transcriptText(messages, EVENT_LIMITS.transcriptChars),
  };
}

/** One conversation, by its id, as a trigger hands it in (null when it is gone). */
export async function conversationById(sessionId) {
  const [row] = await sql`
    select cs.id, cs.ref, cs.agent_id, cs.source, cs.messages, cs.meta, cs.summary, cs.started_at, cs.updated_at,
           ag.data->>'name' as agent_name
    from chat_sessions cs left join agents ag on ag.id = cs.agent_id
    where cs.id = ${sessionId}`;
  return row ? conversationInput(row, { base: publicBase(null, null), agentName: row.agent_name || '' }) : null;
}

/**
 * Once a minute (api/cron/automations.js): conversations that ended since the
 * last look, announced to the automations listening for them. Only
 * organizations with such an automation are looked at, only conversations
 * that changed after that automation was published, and each conversation
 * once each time it ends (one that carries on and ends again is announced
 * again). The conversations are claimed in the statement that picks them.
 */
export async function announceEndedConversations({ limit = EVENT_LIMITS.perTick } = {}) {
  const listening = await sql`
    select a.org_id, min(coalesce((a.trigger_state->>'since')::timestamptz, a.updated_at)) as since
    from automations a
    where a.enabled and a.published is not null
      and (a.published->'trigger'->>'type' = 'conversation_end'
           or coalesce(a.published->'moreTriggers', '[]'::jsonb) @> '[{"type":"conversation_end"}]'::jsonb)
    group by a.org_id
  `;
  if (!listening || !listening.length) return 0;
  const orgs = listening.map((r) => r.org_id);
  const sinces = listening.map((r) => new Date(r.since || Date.now()).toISOString());
  const quiet = `${EVENT_LIMITS.quietMinutes} minutes`;
  const back = `${EVENT_LIMITS.lookbackHours} hours`;
  const ended = await sql`
    with listening as (
      select * from unnest(${orgs}::text[], ${sinces}::timestamptz[]) as l(org_id, since)
    ), picked as (
      select cs.id from chat_sessions cs
      join agents ag on ag.id = cs.agent_id
      join listening l on l.org_id = ag.org_id
      where cs.source in ('phone', 'whatsapp', 'widget', 'app')
        and cs.updated_at > greatest(l.since, now() - ${back}::interval)
        and (cs.events_through is null or cs.events_through < cs.updated_at)
        and (cs.updated_at < now() - ${quiet}::interval
          or (cs.updated_at < now() - interval '1 minute' and (
                ((cs.messages -> -1) ->> 'ended') = 'true'
                or exists (select 1 from phone_calls pc where pc.id = cs.id and pc.status = 'ended'))))
      order by cs.updated_at
      limit ${limit}
      for update of cs skip locked
    )
    update chat_sessions c set events_through = c.updated_at
    from picked where c.id = picked.id
    returning c.id, c.ref, c.agent_id, c.source, c.messages, c.meta, c.summary, c.started_at, c.updated_at,
              (select ag.org_id from agents ag where ag.id = c.agent_id) as org_id,
              (select ag.data->>'name' from agents ag where ag.id = c.agent_id) as agent_name
  `;
  const base = publicBase(null, null);
  let fired = 0;
  for (const row of ended || []) {
    const input = conversationInput(row, { base, agentName: row.agent_name || '' });
    const runs = await fireEvent({
      orgId: row.org_id, type: 'conversation_end', input,
      ev: { agentId: row.agent_id, channel: row.source, customerMessages: input.conversation.customerMessages, at: row.updated_at },
    });
    fired += runs.length;
  }
  return fired;
}

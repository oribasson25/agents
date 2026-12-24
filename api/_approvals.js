/**
 * Approvals that runs are waiting for, and their answers.
 *
 * An Approval step (api/_automationConnected.js) parks its run with
 * state.wait = { kind: 'approval', channel, question, fields, until, nonce,
 * phone | email | people }. It is answered:
 *   - on WhatsApp, by a yes or a no (api/_automationTriggers.js)
 *   - by its link (/approve/<token>, email and WhatsApp), whoever holds it:
 *     the token is the run's id and a signature over the run, the step and a
 *     nonce kept in the wait, so a link is good for that one question only
 *   - in the app (Approvals), by whoever may edit the automation, or only the
 *     people the step names when it names some
 * The answer is written into state.wait.answer and the run is woken, the
 * same as a WhatsApp reply. Only the first answer counts.
 */
import crypto from 'crypto';
import { sql } from './_db.js';
import { workRun } from './_automations.js';
import { accessTo, allows, member } from './_access.js';
import { approvalToken } from './_automationConnected.js';

export const APPROVAL_LIMITS = { note: 1000, field: 20000, listed: 100 };

const hostOf = (baseUrl) => { try { return new URL(baseUrl).host; } catch { return null; } };

/* The wait of a run that is still waiting for this approval, or null. */
async function waitingRun(runId) {
  if (!/^[0-9a-f-]{36}$/i.test(String(runId || ''))) return null;
  const [run] = await sql`
    select r.id, r.org_id, r.automation_id, r.mode, r.status, r.state->'wait' as wait, r.started_at,
           a.data->>'name' as automation_name
    from automation_runs r join automations a on a.id = r.automation_id
    where r.id = ${runId}
  `;
  return run || null;
}

const isOpen = (run) => !!run && run.status === 'waiting' && run.wait && run.wait.kind === 'approval' && !run.wait.answer;

/** The run a link's token is for, when the token is good (open or answered). */
export async function approvalByToken(token) {
  const parts = String(token || '').split('.');
  if (parts.length !== 2) return null;
  const [runId, sig] = parts;
  const run = await waitingRun(runId);
  if (!run || !run.wait || run.wait.kind !== 'approval' || !run.wait.nonce) return null;
  const want = approvalToken(run.id, run.wait.stepId || '', run.wait.nonce).split('.')[1];
  const a = Buffer.from(String(sig || '')), b = Buffer.from(want);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  return run;
}

/** What a person answering sees of it. */
export function approvalView(run) {
  const w = run.wait || {};
  return {
    runId: run.id, automationId: run.automation_id, automation: run.automation_name || '', test: run.mode === 'test',
    question: w.question || '', title: w.title || '', fields: w.fields || {}, channel: w.channel || 'whatsapp',
    askedAt: run.started_at, until: w.until ? new Date(w.until).toISOString() : null,
    open: isOpen(run), answer: w.answer ? w.answer.answer : null, answeredBy: w.answer ? w.answer.by || '' : '',
  };
}

/**
 * Writes the answer into the run and wakes it. `fields` may change only the
 * values the step offered. Returns { ok } or { ok: false, why }.
 */
export async function answerApproval(run, { answer, fields = {}, note = '', by = '', baseUrl = null }) {
  if (!isOpen(run)) return { ok: false, why: 'already' };
  if (answer !== 'yes' && answer !== 'no') return { ok: false, why: 'answer' };
  const offered = run.wait.fields || {};
  const kept = {};
  for (const k of Object.keys(offered)) {
    if (fields && fields[k] !== undefined && fields[k] !== null) kept[k] = String(fields[k]).slice(0, APPROVAL_LIMITS.field);
  }
  const given = { answer, text: String(note || '').slice(0, APPROVAL_LIMITS.note), fields: kept, by: String(by || '').slice(0, 200), at: new Date().toISOString() };
  const [woken] = await sql`
    update automation_runs
    set state = jsonb_set(state, '{wait,answer}', ${JSON.stringify(given)}::jsonb), resume_at = now()
    where id = ${run.id} and status = 'waiting' and state->'wait'->>'kind' = 'approval' and state->'wait'->'answer' is null
    returning id
  `;
  if (!woken) return { ok: false, why: 'already' };
  workRun(woken.id, { host: hostOf(baseUrl) }).catch((err) => console.error('[automations] approval run', woken.id, err.message));
  return { ok: true };
}

/* May this person answer this run's approval in the app? */
async function mayAnswer(me, run) {
  const w = run.wait || {};
  const people = Array.isArray(w.people) ? w.people : [];
  const { level } = await accessTo(null, 'automation', run.automation_id, me);
  if (level === 'none') return false;
  if (people.length) {
    const mine = [me.username, me.email].filter(Boolean).map((x) => String(x).toLowerCase());
    return people.some((p) => mine.includes(p)) || me.orgRole === 'admin';
  }
  return allows(level, 'edit');
}

/** The approvals waiting in the app for this person. */
export async function listApprovals(user) {
  const me = await member(user);
  if (!me || !me.orgId) return [];
  const rows = await sql`
    select r.id, r.org_id, r.automation_id, r.mode, r.status, r.state->'wait' as wait, r.started_at,
           a.data->>'name' as automation_name
    from automation_runs r join automations a on a.id = r.automation_id
    where r.org_id = ${me.orgId} and r.status = 'waiting'
      and r.state->'wait'->>'kind' = 'approval' and r.state->'wait'->>'channel' = 'app'
      and r.state->'wait'->'answer' is null
    order by r.started_at desc
    limit ${APPROVAL_LIMITS.listed}
  `;
  const out = [];
  for (const run of rows || []) if (await mayAnswer(me, run)) out.push(approvalView(run));
  return out;
}

/** An answer given in the app (or through MCP). */
export async function answerInApp(user, { runId, answer, fields, note, baseUrl }) {
  const me = await member(user);
  if (!me) return { ok: false, why: 'login' };
  const run = await waitingRun(runId);
  if (!run || run.org_id !== me.orgId || !run.wait || run.wait.kind !== 'approval') return { ok: false, why: 'missing' };
  if (!(await mayAnswer(me, run))) return { ok: false, why: 'denied' };
  return answerApproval(run, { answer, fields, note, by: me.username, baseUrl });
}

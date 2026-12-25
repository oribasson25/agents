import { sql } from './_db.js';

/*
 * A call as it happens, written for whoever watches it live
 * (migrations/050-phone-calls.sql, read by api/phone/calls.js).
 */

const EVERY_MS = 1000;         // at most this often while it changes (each write is the call's whole transcript, so not more)
const BEAT_MS = 15_000;        // and this often while nothing does
export const STALE_SECONDS = 45;
const MAX_LINES = 300;
const EVENTS_MS = 5000;        // the call's log is written this often while it goes, and at the end

/**
 * Starts the call's record and returns `{ changed(call), end(call) }`
 * (`twilioAccountId`: the organization's own Twilio account the call went
 * through, null for the platform's; its recording is read from there):
 * `changed` writes the call's lines and state soon (writes are in order, never
 * two at once), `end` writes them one last time as ended. A failed write is
 * logged and the next one tries again; the call itself never waits on these.
 * The call's log, its recording and what it ran on go along every few seconds
 * and at the end.
 */
export function liveCall({ id, orgId, numberId, agentId, number, caller, callSid = '', twilioAccountId = null }, { db = sql, now = Date.now, log = console.warn, every = EVERY_MS, beatMs = BEAT_MS, eventsMs = EVENTS_MS } = {}) {
  let chain = Promise.resolve().then(() => db`
    insert into phone_calls (id, org_id, number_id, agent_id, number, caller, call_sid, twilio_account_id)
    values (${id}, ${orgId}, ${numberId || null}, ${agentId || null}, ${number || ''}, ${caller || ''}, ${callSid || null}, ${twilioAccountId || null})
    on conflict (id) do nothing
  `).catch((err) => log('[phone] could not start the call\'s record:', err.message));
  let last = -Infinity;
  let lastEvents = -Infinity;
  let timer = null;
  let closed = null;
  let latest = null;

  const write = (call, final) => {
    const lines = JSON.stringify((call.lines || []).slice(-MAX_LINES));
    const state = final ? 'ended' : String(call.state || '');
    /* The log only every so often: it grows, and nobody watches it live. */
    const withLog = final || now() - lastEvents >= eventsMs;
    if (withLog) lastEvents = now();
    const events = withLog ? JSON.stringify(call.events || []) : null;
    const recording = withLog && call.recording ? JSON.stringify(call.recording) : null;
    const info = withLog && call.info ? JSON.stringify(call.info) : null;
    chain = chain.then(() => db`
      update phone_calls
      set lines = ${lines}::jsonb, state = ${state}, status = ${final ? 'ended' : 'live'},
          events = coalesce(${events}::jsonb, events), recording = coalesce(${recording}::jsonb, recording),
          info = coalesce(${info}::jsonb, info),
          updated_at = now(), ended_at = ${final ? new Date(now()).toISOString() : null}
      where id = ${id}
    `).catch((err) => log('[phone] could not write the call live:', err.message));
    return chain;
  };
  const beat = setInterval(() => { if (latest && !closed) { last = now(); write(latest, false); } }, beatMs);
  if (beat.unref) beat.unref();

  return {
    changed(call) {
      if (closed) return;
      latest = call;
      const wait = every - (now() - last);
      if (wait <= 0) { last = now(); write(call, false); return; }
      if (!timer) timer = setTimeout(() => { timer = null; if (!closed) { last = now(); write(latest, false); } }, wait);
    },
    end(call) {
      if (closed) return closed;
      clearTimeout(timer);
      clearInterval(beat);
      closed = write(call, true);
      return closed;
    },
  };
}

/**
 * A call that comes back to its agent after a transfer that did not go
 * through: the conversation so far and its record so far, so the call goes on
 * where it was. `{ history, restore: { lines, events, recording, startedAt }, sip }`,
 * `sip` being the SIP headers it came in with, if any.
 */
export async function callSoFar(id, { db = sql } = {}) {
  const [[session], [row]] = await Promise.all([
    db`select messages from chat_sessions where id = ${id}`,
    db`select lines, events, recording, info, started_at from phone_calls where id = ${id}`,
  ]);
  const history = session && Array.isArray(session.messages) ? session.messages : [];
  if (!row) return { history, restore: null };
  return {
    history,
    sip: row.info && row.info.sip && typeof row.info.sip === 'object' ? row.info.sip : null,
    restore: {
      lines: Array.isArray(row.lines) ? row.lines : [],
      events: Array.isArray(row.events) ? row.events : [],
      recording: row.recording || null,
      /* When the call's times are counted from: kept with it, or close enough, when its record started. */
      startedAt: row.info && Number.isFinite(row.info.startedAt) ? row.info.startedAt : row.started_at ? new Date(row.started_at).getTime() : undefined,
    },
  };
}

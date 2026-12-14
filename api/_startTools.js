import { sql } from './_db.js';
import { runPythonTool } from './_agentRunner.js';

/*
 * Tools that run as a conversation starts (a Python tool's "When a
 * conversation starts" switch, kept on the tool as `onStart`).
 *
 * They run while the opening message is shown or said, before the person has
 * said anything, with what is known about the conversation: who is calling,
 * the channel, its id. What they return is put in the chatbot's prompt for
 * the whole conversation (startBlock in api/_agentRunner.js), so its first
 * answer already knows it: a caller looked up by their number, an account
 * read before the first question.
 *
 *   tool.onStart = {
 *     on: true,
 *     inputs: { <parameter>: { from: 'phone' | 'name' | 'channel' | 'conversation_id' | 'fixed', value } },
 *     testPhone: '+972…',   // the number a test chat in the editor uses, where nobody is calling
 *   }
 *
 * Where each channel starts them:
 *   - a phone call: as the call is picked up, beside the greeting (api/phone/stream.js);
 *   - the widget: when the chat is first seen on the page (api/widget/[agentId]/chat.js, op 'start');
 *   - WhatsApp, apps and test_chatbot: the person writes first, so before the first answer;
 *   - the editor's test chat and Voice call tab: in the browser (agentforge.html).
 * A turn that comes before they are done waits for them (up to START_TIMEOUT_MS).
 *
 * Conversations the server keeps have their results in conversation_starts
 * (migrations/054-conversation-starts.sql), one row per conversation, so
 * every later turn reads the same results, and Interactions shows them.
 */

/** Where a parameter's value can come from, besides a value set on the tool. */
export const START_FACTS = ['phone', 'name', 'channel', 'conversation_id'];
const SOURCES = [...START_FACTS, 'fixed'];
/** At most this many tools run as a conversation starts. */
export const MAX_START_TOOLS = 5;
/** How long a tool run as a conversation starts may take. */
export const START_TIMEOUT_MS = 20000;
/** How much of what a tool returned is kept, and told to the chatbot. */
export const START_RESULT_CHARS = 6000;

const clip = (v, n) => { const t = String(v ?? ''); return t.length > n ? `${t.slice(0, n)}…` : t; };

/** The tools this chatbot runs as a conversation starts: Python tools switched on, with code. */
export function startTools(agent) {
  return ((agent && agent.tools) || [])
    .filter((t) => t && t.onStart && t.onStart.on === true && typeof t.name === 'string' && t.name && typeof t.code === 'string' && t.code.trim())
    .slice(0, MAX_START_TOOLS);
}

/**
 * Where a parameter's value comes from when the tool does not say: a
 * parameter named like a phone number gets the caller's number, and so on.
 * The editor shows the same guess (agentforge.html), so what it shows is what runs.
 */
export function guessFrom(name) {
  const n = String(name || '').toLowerCase();
  if (/phone|mobile|tel|caller|msisdn|whatsapp/.test(n)) return 'phone';
  if (/conversation|session/.test(n)) return 'conversation_id';
  if (/channel/.test(n)) return 'channel';
  return 'fixed';
}

/* A value as the parameter's type asks for it; text that is not one stays text. */
function asType(value, type) {
  const v = String(value ?? '');
  if (type === 'number' || type === 'integer') {
    if (!v.trim()) return null;
    const n = Number(v);
    if (!Number.isFinite(n)) return v;
    return type === 'integer' ? Math.trunc(n) : n;
  }
  if (type === 'boolean') return /^(true|yes|1|on|כן)$/i.test(v.trim());
  return v;
}

/**
 * A phone number as every channel gives it to a tool: international, with a
 * plus (WhatsApp sends digits alone). Anything that is not a number stays as it is.
 */
export function phoneOf(value) {
  const v = String(value ?? '').trim();
  const digits = v.replace(/[\s().-]/g, '');
  if (/^\+\d{7,15}$/.test(digits)) return digits;
  if (/^\d{7,15}$/.test(digits) && !digits.startsWith('0')) return `+${digits}`;
  return v;
}

/**
 * What a start tool is called with: each of its parameters from what is known
 * about the conversation (`facts`: phone, name, channel, conversation_id), or
 * the value set on the tool. In a test (`facts.test`) nobody is calling: the
 * phone number is the one set on the tool for tests.
 */
export function startInputs(tool, facts = {}) {
  const on = (tool && tool.onStart) || {};
  const set = on.inputs && typeof on.inputs === 'object' ? on.inputs : {};
  const out = {};
  for (const p of (tool && tool.parameters) || []) {
    if (!p || !p.name) continue;
    const s = set[p.name] && typeof set[p.name] === 'object' ? set[p.name] : {};
    const from = SOURCES.includes(s.from) ? s.from : guessFrom(p.name);
    const value = from === 'fixed' ? s.value
      : from === 'phone' ? phoneOf(facts.test ? on.testPhone : facts.phone)
      : facts[from];
    out[p.name] = asType(value, p.type);
  }
  return out;
}

/**
 * Runs this chatbot's start tools, all at once, and returns
 * `[{ name, input, result, ms } | { name, input, error, ms }]`. Never throws.
 * `run` stands in for the tool runner in probes.
 */
export async function runStartTools({ agent, agentId, baseUrl, facts = {}, run = runPythonTool }) {
  return Promise.all(startTools(agent).map(async (tool) => {
    const input = startInputs(tool, facts);
    const t0 = Date.now();
    let out;
    try { out = await run(tool, input, { agentId, baseUrl, timeoutMs: START_TIMEOUT_MS }); }
    catch (err) { out = { error: err.message || String(err) }; }
    const ms = Date.now() - t0;
    return out && out.error !== undefined
      ? { name: tool.name, input, error: clip(out.error, 1000), ms }
      : { name: tool.name, input, result: clip(out && out.result, START_RESULT_CHARS), ms };
  }));
}

/* ─────────────────── kept with the conversation ─────────────────── */

async function readStart(sessionId) {
  const [row] = await sql`
    select session_id, agent_id, source, branch_id, status, results, attempt,
           (extract(epoch from (now() - started_at)) * 1000)::bigint as age_ms
    from conversation_starts where session_id = ${sessionId}
  `;
  return row ? { ...row, age_ms: Number(row.age_ms) } : null;
}

/** What a conversation's start tools returned, once they are done: the results, or null. */
async function waitForStart(sessionId, deadline, sleep) {
  for (;;) {
    const row = await readStart(sessionId);
    if (!row) return null;
    if (row.status === 'done') return Array.isArray(row.results) ? row.results : [];
    if (Date.now() >= deadline) return null;
    await sleep(400);
  }
}

/**
 * The branch a conversation's start tools ran on, when they ran before the
 * conversation was stored (the widget runs them as it opens): its first turn
 * answers from the same version of the chatbot. Undefined when there is none.
 */
export async function startBranch(sessionId, agentId, source) {
  if (!sessionId) return undefined;
  try {
    const row = await readStart(sessionId);
    return row && row.agent_id === agentId && row.source === source ? row.branch_id || null : undefined;
  } catch { return undefined; }
}

/**
 * What this conversation's start tools returned: run now if they have not
 * run yet, waited for if they are running (the widget starts them as it
 * opens, and the person may write first), read back when they ran before.
 * `[]` when the chatbot has none, or there is no conversation id to keep
 * them under. Never throws: a conversation goes on without them.
 *
 * Once per conversation, unless `maxAgeMs` says when they are stale and
 * run again (WhatsApp's Cloud API keeps one conversation per person for
 * good). A conversation id stored for another chatbot or channel is not
 * touched. `run` and `sleep` stand in for the real ones in probes.
 */
export async function ensureStart({ sessionId, agentId, source, agent, branchId = null, baseUrl, facts = {}, maxAgeMs = 0, run, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) }) {
  if (!startTools(agent).length || !sessionId) return [];
  const all = { channel: source, conversation_id: sessionId, ...facts };
  const waitMs = START_TIMEOUT_MS + 5000;
  try {
    const row = await readStart(sessionId);
    if (row && (row.agent_id !== agentId || row.source !== source)) return [];
    const stale = row && maxAgeMs > 0 && row.age_ms > maxAgeMs;
    if (row && !stale) {
      if (row.status === 'done') return Array.isArray(row.results) ? row.results : [];
      /* Running elsewhere: wait for it. One that never finished (what ran it went away) is run again here. */
      if (row.age_ms < waitMs) {
        const done = await waitForStart(sessionId, Date.now() + (waitMs - row.age_ms), sleep);
        if (done) return done;
      }
    }
    /* Ours to run: a new row, or the one read above taken over (if nobody else took it first). */
    const [mine] = row
      ? await sql`
          update conversation_starts
             set status = 'running', results = '[]'::jsonb, started_at = now(), finished_at = null, attempt = attempt + 1
           where session_id = ${sessionId} and attempt = ${row.attempt}
          returning attempt`
      : await sql`
          insert into conversation_starts (session_id, agent_id, source, branch_id)
          values (${sessionId}, ${agentId}, ${source}, ${branchId})
          on conflict (session_id) do nothing
          returning attempt`;
    if (!mine) {
      const done = await waitForStart(sessionId, Date.now() + waitMs, sleep);
      return done || [];
    }
    if (!row && Math.random() < 0.01) prune();
    const results = await runStartTools({ agent, agentId, baseUrl, facts: all, ...(run ? { run } : {}) });
    await sql`
      update conversation_starts set status = 'done', results = ${JSON.stringify(results)}::jsonb, finished_at = now()
       where session_id = ${sessionId} and attempt = ${mine.attempt}
    `;
    return results;
  } catch (err) {
    console.warn('[start tools] could not run or read them:', err.message);
    return [];
  }
}

/* A widget opened and never written to still leaves a row: they go after a month. */
function prune() {
  sql`delete from conversation_starts where started_at < now() - interval '30 days'`.catch(() => {});
}

/** What a conversation's start tools returned, for Interactions: the results, or null. */
export async function startOf(sessionId) {
  try {
    const row = await readStart(sessionId);
    return row && row.status === 'done' && Array.isArray(row.results) && row.results.length ? row.results : null;
  } catch { return null; }
}

/**
 * Start results a signed-in builder's browser sends with a turn (the Voice
 * call tab runs them itself, as the test chat does): the shape kept, and the
 * size held to what the server would keep.
 */
export function cleanStart(start) {
  return (Array.isArray(start) ? start : []).slice(0, MAX_START_TOOLS)
    .filter((s) => s && typeof s.name === 'string' && s.name)
    .map((s) => {
      const given = s.input && typeof s.input === 'object' && !Array.isArray(s.input) ? s.input : {};
      const base = { name: s.name.slice(0, 80), input: JSON.stringify(given).length <= 2000 ? given : {} };
      return s.error !== undefined && s.error !== null
        ? { ...base, error: clip(s.error, 1000) }
        : { ...base, result: clip(s.result, START_RESULT_CHARS) };
    });
}

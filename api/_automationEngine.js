/**
 * Runs an automation: walks the graph from the trigger, one step at a time.
 *
 * How the walk goes
 * -----------------
 * Every connection ends up either *fired* or *dead*. A step runs once all the
 * connections into it are settled and at least one fired; if they are all
 * dead it is dead too, and so is everything it leads to. So after an If, the
 * side not taken is skipped all the way down, and a step two branches lead
 * into waits for both to be settled before it runs — once.
 *
 * A Loop runs the steps on its "each" side once per item, each pass with a
 * fresh set of results for those steps, then goes on from "done" — one item
 * at a time, or `concurrency` at once. A Parallel runs each of its branches
 * at the same time, and goes on from "done" once all have finished (or the
 * first, with wait: "any"); after it, every branch step's result can be used.
 *
 * Passes
 * ------
 * When a Loop's or a Parallel's steps can wait (an approval, a reply, a call,
 * a long Wait), each item or branch runs as a pass: a run of its own
 * (`ctx.passes`, source 'pass', state.scope saying which), so each waits by
 * itself and is woken by its own answer. The container waits for its passes,
 * keeping at most `concurrency` going, and is woken as each one ends.
 *
 * Staying alive
 * -------------
 * `state` is everything needed to carry on: which steps finished, what each
 * returned, which connections fired. It is handed to `ctx.saveState` after
 * every step outside a loop, so a run that has to stop — a Wait, or the
 * function running out of time — is picked up later from exactly there. A
 * loop is not saved mid-way: one interrupted is started again from its first
 * item.
 *
 * Never twice
 * -----------
 * A step that changes the world (sends mail or WhatsApp, calls an API with
 * anything but GET, runs code, writes a row, runs another automation or a
 * chatbot) is marked in `state.inflight` — and saved — before it starts, and
 * the mark is cleared with the state saved after it. A run picked up with
 * the mark still there was cut off in the middle of that step (its function
 * died), so nobody knows whether it already sent: the step fails with words
 * that say so, instead of sending a second time.
 *
 * Stopping
 * --------
 * `ctx.saveState` answers false once the run is no longer this worker's — a
 * person pressed Stop, or another worker took it over. The walk ends there
 * with status 'stopped', and so does a long loop, which asks
 * `ctx.stillRunning()` every few seconds.
 *
 * Nothing here knows about the database. `ctx` supplies the world:
 *
 *   secrets, baseUrl, fetch      what steps need
 *   vars                         the organization's global variables by name
 *                                ({{vars.NAME}}, and code steps' environment)
 *   masks                        every value to mask in the run log: the
 *                                secrets and the secret global variables
 *   deadline                     ms timestamp after which to stop and hand over
 *   hardDeadline                 ms timestamp nothing may run past (a step's
 *                                timeout and a retry's pause are cut to it)
 *   recordStep(record)           the run log
 *   saveState(state, { stepId }) durability; false when the run is not ours any more
 *   stillRunning()               false when the run was stopped meanwhile
 *   onSample(id, value)          what the editor's field picker remembers
 *   callAutomation(id, input)    a Run automation step
 *   passes                       the passes of a Loop or Parallel that waits:
 *                                create, list, release, work, stop
 *   outer                        for a pass: the results of the steps before
 *                                its container
 *   sleep(ms), now()             so a probe does not actually wait
 */
import {
  TRIGGER_ID, LIMITS, PARKING, edgeKey, ownerOf, portsOf, resolve, waitSeconds, isTriggerId, triggerById,
  waitMode, waitTarget, compare, CONTAINERS, branchesOf, branchOfStep, parkedContainers, BROWSER_ACTS,
} from './_automationSpec.js';
import { fillConfig, runStep } from './_automationSteps.js';
import { isReadOnlyQuery } from './_sqlQuery.js';

const MASK = '••••';
/* A container waiting for its passes looks again this often, in case the word
   that one ended was missed. */
export const PASS_CHECK_MS = 15 * 60 * 1000;

/** Thrown when the run stopped being this worker's; everything above lets it through. */
class RunStopped extends Error {
  constructor() { super('The run was stopped.'); this.stopped = true; }
}

const READ_ONLY_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/**
 * Does this step change something outside the run, so that running it a
 * second time could send, charge or write twice? A loop does when anything
 * inside it does.
 */
export function changesTheWorld(step, def, owner = ownerOf(def)) {
  if (!step) return false;
  const c = step.config || {};
  switch (step.type) {
    /* A Studio step spends the organization's tokens on pictures and videos: not made twice by a retry. */
    /* An MCP tool may send, create or charge on the other side, and nothing says whether it is safe to do twice. */
    case 'email': case 'whatsapp': case 'approval': case 'code': case 'call': case 'agent': case 'phone_call': case 'campaign': case 'studio': case 'mcp':
      return true;
    case 'http':
      return !READ_ONLY_METHODS.has(String(c.method || 'GET').toUpperCase());
    case 'table':
      return (c.action || 'find') !== 'find';
    case 'sql':
      return !isReadOnlyQuery(c.query || '');
    case 'browser':
      return (Array.isArray(c.actions) ? c.actions : []).some(a => a && BROWSER_ACTS.has(a.do));
    case 'loop': case 'parallel':
      return (def.steps || []).some(s => owner[s.id] === step.id && changesTheWorld(s, def, owner));
    default:
      return false;
  }
}

/** Replaces every secret value found anywhere in `value` with dots. */
export function maskSecrets(value, secrets) {
  const values = Object.values(secrets || {}).map(String).filter(v => v.length >= 4);
  if (!values.length || value === undefined || value === null) return value;
  let text = JSON.stringify(value);
  for (const v of values) {
    const inner = JSON.stringify(v).slice(1, -1);
    text = text.split(inner).join(MASK);
  }
  try { return JSON.parse(text); } catch { return value; }
}

/** A value small enough to keep; a large one becomes a note and its start. */
export function clip(value, bytes) {
  if (value === undefined) return null;
  const text = JSON.stringify(value);
  if (text === undefined || text.length <= bytes) return value;
  return { __truncated: true, bytes: text.length, preview: text.slice(0, 2000) };
}

export function freshState() {
  return { outputs: {}, nodes: {}, edges: {}, wait: null, output: null };
}

const label = (s) => s.name || s.id;

/**
 * Carries a run forward until it finishes, fails, has to wait, or runs out of
 * time. Returns `{ status, output?, error?, failedStep?, resumeAt? }` with
 * status one of 'done', 'failed', 'waiting', 'queued'.
 */
export async function advance({ definition, input, state, ctx }) {
  const def = definition;
  const now = ctx.now || (() => Date.now());
  const sleep = ctx.sleep || ((ms) => new Promise(r => setTimeout(r, ms)));
  const owner = ownerOf(def);
  const branchOf = branchOfStep(def, owner);
  const parked = parkedContainers(def);
  const secrets = ctx.secrets || {};
  const masks = ctx.masks || secrets;
  const edges = def.edges || [];
  /* Which of its triggers started the run: its connections are the ones that fire. */
  const fired = triggerById(def, state.trigger || TRIGGER_ID) || { id: TRIGGER_ID, type: (def.trigger || {}).type || 'manual' };
  const base = { trigger: input === undefined ? null : input, secrets, vars: ctx.vars || {},
                 run: { id: ctx.runId || null, mode: ctx.mode || 'live', trigger: fired.id, triggerType: fired.type } };

  if (ctx.onSample) {
    ctx.onSample(TRIGGER_ID, input === undefined ? null : input);
    if (fired.id !== TRIGGER_ID) ctx.onSample(fired.id, input === undefined ? null : input);
  }

  /* The trigger has already happened: its connections are fired, and those
     of the automation's other triggers are not taken. */
  for (const e of edges) {
    if (!isTriggerId(e.from) || state.edges[edgeKey(e)]) continue;
    state.edges[edgeKey(e)] = e.from === fired.id ? 'fired' : 'dead';
  }

  const settle = (st, step, port) => {
    for (const e of edges) {
      if (e.from !== step.id) continue;
      st.edges[edgeKey(e)] = port !== null && e.port === port ? 'fired' : 'dead';
    }
  };

  const record = async (step, rec) => {
    if (!ctx.recordStep) return;
    await ctx.recordStep({
      stepId: step.id, stepType: step.type, stepName: step.name || '',
      status: rec.status, port: rec.port ?? null, iteration: rec.iteration ?? null,
      input: clip(maskSecrets(rec.input, masks), LIMITS.storedBytes),
      output: clip(maskSecrets(rec.output, masks), LIMITS.storedBytes),
      error: rec.error ? String(maskSecrets(rec.error, masks)) : null,
      ms: rec.ms || 0,
    });
  };

  /* Picked up with a step marked as under way: its function died in the
     middle of it. It is not run again — it may already have sent. */
  if (state.inflight && state.inflight.stepId && !state.nodes[state.inflight.stepId]) {
    const cut = (def.steps || []).find(s => s.id === state.inflight.stepId) || { id: state.inflight.stepId, type: 'unknown' };
    state.inflight = null;
    const error = 'was cut off while it was running, and is not run again in case it already sent or changed something. Run the automation again if it should.';
    if (CONTAINERS.has(cut.type) && ctx.passes) await ctx.passes.stop(cut.id).catch(() => {});
    await record(cut, { status: 'failed', error });
    return { status: 'failed', error: `${label(cut)}: ${error}`, failedStep: cut.id };
  }
  if (state.inflight) state.inflight = null;

  const save = async (stepId, more = null) => {
    if (!ctx.saveState) return;
    const stepIds = more && more.length ? [stepId, ...more].filter(Boolean) : null;
    if ((await ctx.saveState(state, stepIds ? { stepId, stepIds } : { stepId })) === false) throw new RunStopped();
  };

  /**
   * Runs the steps of one region — the automation outside any loop, or one
   * pass of one loop or one branch — as far as they will go. The run's own
   * region (`st` is the run's state) can wait and is saved as it goes.
   */
  async function region({ loopId, branch = null, st, outer, extra, iteration }) {
    const main = st === state;
    for (;;) {
      let progressed = false;
      for (const step of def.steps) {
        if (owner[step.id] !== loopId || st.nodes[step.id]) continue;
        if (branch !== null && branchOf[step.id] !== branch) continue;
        const incoming = edges.filter(e => e.to === step.id);
        if (incoming.some(e => !st.edges[edgeKey(e)])) continue;
        progressed = true;

        if (!incoming.some(e => st.edges[edgeKey(e)] === 'fired')) {
          st.nodes[step.id] = 'dead';
          settle(st, step, null);
          continue;
        }

        if (main && ctx.deadline && now() > ctx.deadline) return { status: 'queued' };

        const scope = { ...base, now: new Date(now()).toISOString(), ...outer, ...st.outputs, ...extra };
        const resumingPark = state.wait && state.wait.stepId === step.id;
        if (main && !resumingPark && changesTheWorld(step, def, owner)) {
          state.inflight = { stepId: step.id, at: now() };
          await save(null);
        }
        const started = now();
        let result;

        if (step.type === 'wait') {
          const waited = await doWait({ step, st, scope, main, iteration });
          if (waited.status) return waited;
          result = waited;
        } else if (CONTAINERS.has(step.type) && parked[step.id]) {
          const passed = await doPasses({ step, st, scope, extra, main, iteration });
          if (passed.status) return passed;
          result = passed;
        } else if (step.type === 'loop') {
          result = await attempt(step, () => doLoop({ step, st, scope, outer, extra }));
        } else if (step.type === 'parallel') {
          result = await attempt(step, () => doParallel({ step, st, outer, extra, iteration }));
        } else if (PARKING.has(step.type)) {
          const parked = await doPark({ step, scope, main, iteration });
          if (parked.status) return parked;
          result = parked;
        } else {
          let filled;
          result = await attempt(step, async () => {
            filled = fillConfig(step, scope);
            return runStep(step, filled, ctx);
          });
          result.input = filled;
        }

        const ms = now() - started;
        if (main) state.inflight = null;
        if (result.failed) {
          await record(step, { status: 'failed', input: result.input, output: result.output, error: result.error, ms, iteration });
          return { status: 'failed', error: `${label(step)}: ${maskSecrets(result.error, masks)}`, failedStep: step.id };
        }

        st.outputs[step.id] = result.output === undefined ? null : result.output;
        st.nodes[step.id] = 'done';
        /* After a Parallel, its branches' steps are there to use. */
        const merged = result.merge ? Object.keys(result.merge).filter(id => id !== step.id && !st.nodes[id]) : [];
        for (const id of merged) st.outputs[id] = result.merge[id];
        settle(st, step, result.port);
        if (result.isOutput) state.output = st.outputs[step.id];
        if (ctx.onSample) ctx.onSample(step.id, st.outputs[step.id]);
        await record(step, {
          status: result.error ? 'failed' : 'done', port: result.port, input: result.input,
          output: result.printed ? { result: st.outputs[step.id], printed: result.printed } : st.outputs[step.id],
          error: result.error, ms, iteration,
        });
        if (main) await save(step.id, merged);
      }
      if (!progressed) return { status: 'done' };
    }
  }

  /** Runs `fn` with the step's retries, and its "carry on after an error". */
  async function attempt(step, fn) {
    let error;
    let output;
    /* A loop is not tried again: it would send its items over again from the
       first one. Its steps' own retries still apply, item by item. */
    const retries = CONTAINERS.has(step.type) ? 0 : Math.max(0, Number(step.retries) || 0);
    for (let tries = 0; tries <= retries; tries++) {
      try {
        const result = await fn();
        if (JSON.stringify(result.output === undefined ? null : result.output).length > LIMITS.outputBytes) {
          throw new Error('returned more than 1 MB, which is more than a step can hand on');
        }
        return result;
      } catch (err) {
        if (err && err.stopped) throw err;
        error = err.message || String(err);
        output = err.output;
        if (tries < retries) {
          const pause = Math.min(8000, 1000 * 2 ** tries);
          /* No time left for another go: give up now rather than past the deadline. */
          if (ctx.hardDeadline && now() + pause + 1000 > ctx.hardDeadline) break;
          await sleep(pause);
        }
      }
    }
    /* Carrying on needs somewhere to carry on to: a step with one way out. */
    if (step.onError === 'continue' && portsOf(step).length === 1) {
      return { output: { error, ...(output && typeof output === 'object' ? output : {}) }, port: 'out', error };
    }
    return { failed: true, error, output };
  }

  async function doWait({ step, st, scope, main, iteration }) {
    const mode = waitMode(step.config);
    if (mode === 'until') return waitUntil({ step, scope, main, iteration });
    if (mode === 'condition') return waitForRow({ step, scope, main, iteration });
    const config = resolve(step.config || {}, scope);
    const seconds = waitSeconds(config);
    const resuming = main && state.wait && state.wait.stepId === step.id;
    if (resuming) {
      const until = state.wait.until;
      if (now() < until) return { status: 'waiting', resumeAt: until };
      state.wait = null;
      return { output: { waitedSeconds: seconds, until: new Date(until).toISOString() }, port: 'out', input: config };
    }
    if (seconds <= LIMITS.waitInlineSeconds || !main) {
      await sleep(Math.min(seconds, LIMITS.waitInlineSeconds) * 1000);
      return { output: { waitedSeconds: seconds, until: new Date(now()).toISOString() }, port: 'out', input: config };
    }
    const until = now() + seconds * 1000;
    state.wait = { stepId: step.id, until };
    await record(step, { status: 'waiting', input: config, output: { until: new Date(until).toISOString() }, iteration });
    await save(null);
    return { status: 'waiting', resumeAt: until };
  }

  /* Wait until a date and time (an appointment's, less a day). */
  async function waitUntil({ step, scope, main, iteration }) {
    const config = resolve(step.config || {}, scope);
    const resuming = main && state.wait && state.wait.stepId === step.id;
    if (resuming) {
      const until = state.wait.until;
      if (now() < until) return { status: 'waiting', resumeAt: until };
      state.wait = null;
      return { output: { until: new Date(until).toISOString(), late: false }, port: 'out', input: config };
    }
    const target = waitTarget(config);
    if (target === null) {
      return { failed: true, input: config, error: `waits until "${String(config.at ?? '')}", which is not a date and time it can read (such as 2026-12-24 09:30, or 24/12/2026 09:30, Israel time)` };
    }
    if (target - now() > LIMITS.waitUntilMaxDays * 86400 * 1000) {
      return { failed: true, input: config, error: `waits until ${new Date(target).toISOString()}, more than ${LIMITS.waitUntilMaxDays} days ahead` };
    }
    /* Its time has come already: go on, and say so. */
    if (target <= now() + 1000) return { output: { until: new Date(target).toISOString(), late: target < now() - 60000 }, port: 'out', input: config };
    if (!main) {
      return { failed: true, input: config, error: 'waits until a time, which cannot happen here' };
    }
    state.wait = { stepId: step.id, kind: 'until', until: target };
    await record(step, { status: 'waiting', input: config, output: { until: new Date(target).toISOString() }, iteration });
    await save(null);
    return { status: 'waiting', resumeAt: target };
  }

  /* Wait until a table row holds its conditions, looking every few minutes. */
  async function waitForRow({ step, scope, main, iteration }) {
    const raw = step.config || {};
    const { conditions: rawConditions, ...rest } = raw;
    const config = resolve(rest, scope);
    const resuming = main && state.wait && state.wait.stepId === step.id;
    const look = async () => {
      const got = await runStep({ id: step.id, type: 'table' }, { table: config.table, action: 'get', rowId: String(config.rowId ?? '') }, ctx);
      const row = got.output.row;
      const conds = resolve(Array.isArray(rawConditions) ? rawConditions : [], { ...scope, row });
      const results = conds.map((c) => compare(c.left, c.op || 'eq', c.right));
      const holds = results.length > 0 && (config.match === 'any' ? results.some(Boolean) : results.every(Boolean));
      return { row, holds };
    };
    const everyMs = Math.max(LIMITS.waitCheckMinutes, Number(config.every) || 5) * 60000;
    try {
      const seen = await look();
      const at = new Date(now()).toISOString();
      if (seen.holds) {
        if (resuming) state.wait = null;
        return { output: { met: true, row: seen.row, at }, port: 'met', input: config };
      }
      if (resuming) {
        if (now() >= state.wait.until) {
          state.wait = null;
          return { output: { met: false, row: seen.row, at }, port: 'timeout', input: config };
        }
        state.wait = { ...state.wait, checkAt: now() + everyMs };
        await save(null);
        return { status: 'waiting', resumeAt: Math.min(state.wait.until, state.wait.checkAt) };
      }
      if (!main) return { failed: true, input: config, error: 'waits until a row changes, which cannot happen here' };
      const until = now() + Math.max(60, waitSeconds(config)) * 1000;
      state.wait = { stepId: step.id, kind: 'row', until, checkAt: now() + everyMs };
      await record(step, { status: 'waiting', input: config, output: { watching: config.rowId, until: new Date(until).toISOString(), row: seen.row }, iteration });
      await save(null);
      return { status: 'waiting', resumeAt: Math.min(until, state.wait.checkAt) };
    } catch (err) {
      if (err && err.stopped) throw err;
      return { failed: true, input: config, error: err.message || String(err) };
    }
  }

  /**
   * A step that asks something outside the run and waits for the answer.
   *
   * The first time, the step does its asking and says what it is waiting for
   * (`park`); the run is parked with that in `state.wait`. Whoever gets the
   * answer writes it into `state.wait.answer` and wakes the run; the step is
   * then called again with what was parked, and this time returns a result.
   * Woken with no answer after its time is up, it returns its timeout.
   */
  async function doPark({ step, scope, main, iteration }) {
    const resuming = main && state.wait && state.wait.stepId === step.id;
    let filled;
    try {
      if (!main) throw new Error('waits for a person, which cannot happen here');
      filled = fillConfig(step, scope);
      const result = await runStep(step, filled, { ...ctx, parked: resuming ? state.wait : null, now, stepId: step.id });
      if (!result.park) {
        if (resuming) state.wait = null;
        return { ...result, input: filled };
      }
      /* A step may also look again by itself before its time is up (`checkAt`):
         a Phone call watching its call, in case the word that it ended was missed. */
      const wakeAt = (w) => Math.min(w.until, Number(w.checkAt) || Infinity);
      if (resuming) {
        const again = Number(result.park.checkAt) || null;
        if (again && again !== state.wait.checkAt) { state.wait = { ...state.wait, checkAt: again }; await save(null); }
        return { status: 'waiting', resumeAt: wakeAt(state.wait) };
      }
      state.wait = { stepId: step.id, ...result.park };
      state.inflight = null;
      await record(step, { status: 'waiting', input: filled, output: result.waitingOutput || null, iteration });
      await save(null);
      return { status: 'waiting', resumeAt: wakeAt(state.wait) };
    } catch (err) {
      if (err && err.stopped) throw err;
      return { failed: true, error: err.message || String(err), input: filled };
    }
  }

  /* The list a Loop goes over, or why it cannot. */
  function loopItems(step, scope) {
    let items = resolve((step.config || {}).items, scope);
    if (typeof items === 'string') {
      try { items = JSON.parse(items); } catch { /* not a list written as text */ }
    }
    if (!Array.isArray(items)) throw new Error('needs a list to go over, and what it was given is not a list');
    if (items.length > LIMITS.loopItems) {
      throw new Error(`was given ${items.length} items; a loop goes over at most ${LIMITS.loopItems}`);
    }
    return items;
  }
  const atOnce = (step) => {
    const n = Math.floor(Number((step.config || {}).concurrency) || 1);
    return Math.max(1, Math.min(LIMITS.loopConcurrency, n));
  };
  /* What a pass "returns": what its last step returned. */
  const lastOf = (pass) => {
    const ran = def.steps.filter(s => pass.nodes[s.id] === 'done');
    return ran.length ? pass.outputs[ran[ran.length - 1].id] : null;
  };

  async function doLoop({ step, st, scope, outer, extra }) {
    const items = loopItems(step, scope);
    if (ctx.onSample && items.length) { ctx.onSample('item', items[0]); ctx.onSample('index', 0); }

    const results = new Array(items.length).fill(null);
    let checked = now();
    let next = 0;
    let failure = null;
    /* `concurrency` workers take the items in order; the first failure stops
       them taking more, and the items already under way finish. */
    const worker = async () => {
      while (!failure && next < items.length) {
        const index = next++;
        if (ctx.hardDeadline && now() > ctx.hardDeadline) {
          failure = failure || new Error(`ran out of time after ${index} of ${items.length} items`);
          return;
        }
        if (ctx.stillRunning && now() - checked > 5000) {
          checked = now();
          if (!(await ctx.stillRunning())) { failure = failure || new RunStopped(); return; }
        }
        const pass = { nodes: {}, edges: {}, outputs: {} };
        for (const e of edges) if (e.from === step.id && e.port === 'each') pass.edges[edgeKey(e)] = 'fired';
        const done = await region({
          loopId: step.id, st: pass,
          outer: { ...outer, ...st.outputs },
          extra: { ...extra, item: items[index], index },
          iteration: index,
        });
        if (done.status === 'failed') { failure = failure || new Error(`item ${index + 1} of ${items.length} — ${done.error}`); return; }
        results[index] = lastOf(pass);
      }
    };
    await Promise.all(Array.from({ length: Math.min(atOnce(step), items.length) }, worker));
    if (failure) throw failure;
    return { output: { count: items.length, results }, port: 'done', input: { items: clip(items, 20000), atOnce: atOnce(step) } };
  }

  /* A Parallel whose branches do not wait: all of them at the same time, here. */
  async function doParallel({ step, st, outer, extra, iteration }) {
    const branches = branchesOf(step);
    const anyOne = (step.config || {}).wait === 'any';
    const finished = [];
    const ran = await Promise.all(branches.map(async (b) => {
      const pass = { nodes: {}, edges: {}, outputs: {} };
      for (const e of edges) if (e.from === step.id && e.port === b.id) pass.edges[edgeKey(e)] = 'fired';
      const done = await region({ loopId: step.id, branch: b.id, st: pass, outer: { ...outer, ...st.outputs }, extra, iteration });
      if (done.status === 'done') finished.push(b.id);
      return { b, pass, done };
    }));
    const failed = ran.filter(r => r.done.status === 'failed');
    if (failed.length && (!anyOne || !finished.length)) {
      const f = failed[0];
      throw new Error(`branch "${f.b.name || f.b.id}" — ${f.done.error}`);
    }
    const out = { branches: {}, first: finished[0] || null, finished };
    const merge = {};
    for (const r of ran) {
      if (r.done.status !== 'done') continue;
      out.branches[r.b.id] = lastOf(r.pass);
      Object.assign(merge, r.pass.outputs);
    }
    return { output: out, port: 'done', merge, input: { branches: branches.map(b => b.name || b.id), wait: anyOne ? 'any' : 'all' } };
  }

  /**
   * A Loop or Parallel whose steps can wait: each item or branch is a pass
   * (a run of its own). The first time, the passes are made — the first
   * `concurrency` ready, the rest held — and as many as there is time for are
   * worked at once. Woken as each ends, it hands out the held ones, and once
   * all have ended (or, for a Parallel with wait "any", the first) it goes on.
   */
  async function doPasses({ step, st, scope, extra, main, iteration }) {
    const isLoop = step.type === 'loop';
    if (!main || !ctx.passes) {
      return { failed: true, error: 'has steps that wait, which cannot happen here' };
    }
    const P = ctx.passes;
    let w = state.wait && state.wait.stepId === step.id ? state.wait : null;
    let input;
    try {
      if (!w) {
        let list;
        if (isLoop) {
          const items = loopItems(step, scope);
          if (ctx.onSample && items.length) { ctx.onSample('item', items[0]); ctx.onSample('index', 0); }
          if (!items.length) return { output: { count: 0, results: [] }, port: 'done', input: { items: [] } };
          list = items.map((item, index) => ({ key: String(index), port: 'each', branch: null, index, extra: { ...extra, item, index } }));
          input = { items: clip(items, 20000), atOnce: atOnce(step) };
        } else {
          list = branchesOf(step).map((b) => ({ key: b.id, port: b.id, branch: b.id, index: iteration, extra: { ...extra } }));
          input = { branches: branchesOf(step).map(b => b.name || b.id), wait: (step.config || {}).wait === 'any' ? 'any' : 'all' };
        }
        const limit = isLoop ? atOnce(step) : list.length;
        await P.create(step.id, list, { limit, trigger: state.trigger || null });
        w = state.wait = { stepId: step.id, kind: 'passes', total: list.length, limit, any: !isLoop && (step.config || {}).wait === 'any',
                           until: now() + PASS_CHECK_MS, checkAt: now() + PASS_CHECK_MS };
        state.inflight = null;
        await record(step, { status: 'waiting', input, output: { total: list.length, atOnce: limit }, iteration });
        await save(null);
      }

      const names = Object.fromEntries(branchesOf(step).map(b => [b.id, b.name || b.id]));
      const worked = new Set();
      for (let round = 0; round < 50; round++) {
        const rows = await P.list(step.id);
        const ended = rows.filter(r => ['done', 'failed', 'stopped'].includes(r.status));
        const good = rows.filter(r => r.status === 'done');
        const bad = rows.filter(r => r.status === 'failed' || r.status === 'stopped');
        const settledAll = ended.length >= w.total;

        if (w.any && good.length) return finishPasses(step, rows, w, { stopRest: true });
        if (bad.length && (!w.any || settledAll)) {
          await P.stop(step.id);
          state.wait = null;
          const f = bad.sort((a, b) => (a.index ?? 0) - (b.index ?? 0))[0];
          const what = isLoop ? `item ${Number(f.index) + 1} of ${w.total}` : `branch "${names[f.key] || f.key}"`;
          return { failed: true, error: `${what} — ${f.status === 'stopped' ? 'was stopped' : f.error || 'failed'}`, input };
        }
        if (settledAll) return finishPasses(step, rows, w, { stopRest: false });

        /* Keep `limit` going: hand out held passes for the ones that ended. */
        const going = rows.filter(r => !r.held && !['done', 'failed', 'stopped'].includes(r.status)).length;
        const released = going < w.limit ? await P.release(step.id, w.limit - going) : [];
        const ready = [...rows.filter(r => !r.held && r.status === 'queued').map(r => r.id), ...released].filter(id => !worked.has(id));
        if (!ready.length || (ctx.deadline && now() > ctx.deadline)) break;
        ready.forEach(id => worked.add(id));
        await P.work(ready, { limit: w.limit });
      }
      state.wait = { ...w, checkAt: now() + PASS_CHECK_MS, until: now() + PASS_CHECK_MS };
      await save(null);
      return { status: 'waiting', resumeAt: state.wait.checkAt };
    } catch (err) {
      if (err && err.stopped) throw err;
      return { failed: true, error: err.message || String(err), input };
    }
  }

  async function finishPasses(step, rows, w, { stopRest }) {
    if (stopRest) await ctx.passes.stop(step.id);
    state.wait = null;
    const result = (r) => (r && r.output && typeof r.output === 'object' && 'result' in r.output ? r.output.result : null);
    if (step.type === 'loop') {
      const results = new Array(w.total).fill(null);
      for (const r of rows) if (r.status === 'done' && Number.isInteger(Number(r.index))) results[Number(r.index)] = result(r);
      return { output: { count: w.total, results }, port: 'done', input: { atOnce: w.limit } };
    }
    const good = rows.filter(r => r.status === 'done')
      .sort((a, b) => new Date(a.finishedAt || 0) - new Date(b.finishedAt || 0));
    const out = { branches: {}, first: good.length ? good[0].key : null, finished: good.map(r => r.key) };
    const merge = {};
    for (const r of good) {
      out.branches[r.key] = result(r);
      if (r.output && r.output.outputs && typeof r.output.outputs === 'object') Object.assign(merge, r.output.outputs);
    }
    return { output: out, port: 'done', merge, input: { wait: w.any ? 'any' : 'all' } };
  }

  let end;
  try {
    if (state.scope) {
      /* A pass: one item of a Loop, or one branch of a Parallel. */
      const sc = state.scope;
      for (const e of edges) {
        if (e.from === sc.containerId && e.port === sc.port && !state.edges[edgeKey(e)]) state.edges[edgeKey(e)] = 'fired';
      }
      end = await region({ loopId: sc.containerId, branch: sc.branch || null, st: state, outer: ctx.outer || {},
                           extra: sc.extra || {}, iteration: sc.index ?? null });
      if (end.status === 'done') {
        const last = lastOf(state);
        return { status: 'done', output: sc.branch ? { result: last ?? null, outputs: state.outputs } : { result: last ?? null } };
      }
      return end;
    }
    end = await region({ loopId: null, st: state, outer: {}, extra: {}, iteration: null });
  } catch (err) {
    if (err && err.stopped) return { status: 'stopped' };
    throw err;
  }
  if (end.status === 'done') return { status: 'done', output: state.output === undefined ? null : state.output };
  return end;
}

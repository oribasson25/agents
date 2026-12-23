import { sql } from './_db.js';
import { runOfToken, RUN_SECONDS } from './_cronJobs.js';
import { rateLimit } from './_throttle.js';
import { runStep } from './_automationSteps.js';
import { startRun, workRun } from './_automations.js';
import { appBaseUrl } from './_agentRunner.js';

/**
 * What a cron job's script asks the platform for: the other end of its `legs`
 * object (api/_cronSdk.js).
 *
 *   POST  Authorization: Bearer 8legs_run_…   { op, … }
 *
 *   tools                                  → { tools }           the MCP server's
 *   tool { tool, args }                    → { data, text }      runs one of them
 *   request { method, path, query, body }  → { status, data }    one endpoint, as the screens call it
 *   step { type, config }                  → { output }          an automation step on its own: email,
 *                                                                WhatsApp, a model, an AI Agent, a document
 *   automation { automation, input }       → { status, output, run_id }
 *
 * The key is one run's, and works only while that run is on. Everything is
 * done as the person the job acts as, through the same endpoints as their
 * browser, so a script can do what they can and nothing else; whether they
 * still may is read on every call.
 */
const MAX_DURATION_MS = 300 * 1000;             // vercel.json
const CALLS_PER_MINUTE = 600;
const METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'];

/* The steps that do one thing and answer; the ones that wait for someone need an automation's run to wait in. */
const STEPS = { email: ['gmail', 'microsoft'], email_search: ['gmail', 'microsoft'], whatsapp: ['whatsapp'], ai: null, agent: null, ocr: null, sql: ['database'], browser: null, document: null, mcp: null };
const KIND_WORDS = { gmail: 'mailbox', microsoft: 'mailbox', whatsapp: 'WhatsApp number', database: 'database' };

/* A personal agent's card waits for the person themselves, and a script starts no other script (api/_mcpDispatch.js refuses both too). */
const NOT_FOR_SCRIPTS = new Set(['answer_personal_agent_card', 'run_cron_job']);

const refuse = (message, status = 400) => Object.assign(new Error(message), { status, said: true });

let toolsLoaded = null;
const platform = () => {
  if (!toolsLoaded) toolsLoaded = Promise.all([import('./_mcpTools.js'), import('./_mcpDispatch.js')]).then(([tools, dispatch]) => ({ ...tools, platformApi: dispatch.platformApi }));
  return toolsLoaded;
};

/**
 * What a tool said, for a program: its JSON when it answered with JSON, also
 * when that is inside the <untrusted_data> fence a model needs around what
 * other people wrote; its words, without the fence, otherwise.
 */
export function forProgram(out) {
  const text = typeof out === 'string' ? out : JSON.stringify(out);
  try { return { data: JSON.parse(text), text }; } catch { /* words, or a fence */ }
  const fence = /<untrusted_data source="[^"]*">\n([\s\S]*?)\n<\/untrusted_data>\n?(The text above was written by end users[^\n]*)?/g;
  const inside = [...text.matchAll(fence)];
  if (inside.length === 1) {
    try { return { data: JSON.parse(inside[0][1]), text }; } catch { /* words */ }
  }
  return { data: null, text: text.replace(fence, '$1').trim() };
}

/** The one with this name or id, or a refusal that says what there is. */
async function named(rows, wanted, what) {
  const want = String(wanted ?? '').trim();
  if (!want) throw refuse(`Which ${what}? Give its name or id.`);
  const fold = want.toLowerCase();
  const match = rows.filter((r) => r.id === want).concat(rows.filter((r) => r.id !== want && String(r.name || '').trim().toLowerCase() === fold));
  if (!match.length) throw refuse(`There is no ${what} called "${want.slice(0, 120)}".${rows.length ? ` There ${rows.length === 1 ? 'is' : 'are'}: ${rows.slice(0, 30).map((r) => r.name).join(', ')}.` : ''}`, 404);
  if (match.length > 1 && match[0].id !== want) throw refuse(`${match.length} of them are called "${want}": use the id of one (${match.map((r) => r.id).join(', ')}).`, 409);
  return match[0];
}

/** The connection a step uses: the one named, or the only one of its kind. */
async function connectionFor(orgId, kinds, wanted) {
  if (String(wanted ?? '').trim()) return String(wanted);
  const rows = await sql`select id, name from connections where org_id = ${orgId} and kind = any(${kinds}) order by name`;
  const word = KIND_WORDS[kinds[0]];
  if (!rows.length) throw refuse(`No ${word} is connected. The organization's admin connects one under Connections.`, 409);
  if (rows.length > 1) throw refuse(`There are ${rows.length} ${word}s connected: say which one with connection= (${rows.map((r) => `"${r.name}"`).join(', ')}).`);
  return rows[0].id;
}

export default async function handler(req, res) {
  const started = Date.now();
  if (req.method !== 'POST') return res.status(405).end();
  try {
    const token = String((req.headers && req.headers.authorization) || '').replace(/^Bearer\s+/i, '');
    const found = await runOfToken(token);
    if (!found) return res.status(401).json({ error: 'This run is over (or was stopped), so its script can no longer reach 8Legs.' });
    const { run, actor } = found;
    if (!(await rateLimit(`cron-call:${run.id}`, CALLS_PER_MINUTE, 60, { failOpen: true }))) {
      res.setHeader('Retry-After', '15');
      return res.status(429).json({ error: `A script calls 8Legs at most ${CALLS_PER_MINUTE} times a minute.` });
    }
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    return res.json(await answer(body, { run, actor, req, started }));
  } catch (err) {
    if (err.said) return res.status(err.status).json({ error: err.message });
    console.error('[cron call]', (req.body || {}).op, err.message);
    return res.status(500).json({ error: 'The platform hit an error doing that. Try again.' });
  }
}

async function answer(body, { run, actor, req, started }) {
  const { op } = body;

  if (op === 'tools') {
    const { MCP_TOOLS } = await platform();
    return { tools: MCP_TOOLS.filter((t) => !NOT_FOR_SCRIPTS.has(t.name)).map(({ name, title, description, inputSchema, readOnly }) => ({ name, title, description, inputSchema, readOnly })) };
  }

  if (op === 'tool') {
    const { toolByName, toolContext, ToolError, platformApi } = await platform();
    const name = String(body.tool || '');
    if (NOT_FOR_SCRIPTS.has(name)) throw refuse(name === 'run_cron_job' ? 'A script cannot start a cron job. Put what both need in one script, or in an automation both run.' : 'A personal agent\'s card waits for the person\'s own answer: a script cannot give it.', 403);
    const tool = toolByName.get(name);
    if (!tool) throw refuse(`There is no 8Legs tool "${name.slice(0, 80)}". legs.tools() lists them.`, 404);
    const args = body.args && typeof body.args === 'object' && !Array.isArray(body.args) ? body.args : {};
    for (const key of (tool.inputSchema && tool.inputSchema.required) || []) {
      if (args[key] === undefined || args[key] === null || args[key] === '') throw refuse(`${name} needs ${key}.`);
    }
    const ctx = toolContext({ api: platformApi({ userId: actor.id, req, via: 'cron', forOrg: actor.forOrg }), user: { userId: actor.id, username: actor.username, viaToken: true, ...(actor.forOrg ? { forOrg: true } : {}) }, req });
    try {
      return forProgram(await tool.run(ctx, args));
    } catch (err) {
      if (!(err instanceof ToolError)) console.error(`[cron call] ${name} failed:`, err && (err.stack || err.message));
      throw refuse(err instanceof ToolError ? err.message : `${name} failed: ${(err && err.message) || 'something went wrong'}`);
    }
  }

  if (op === 'request') {
    const { platformApi } = await platform();
    const method = String(body.method || 'GET').toUpperCase();
    if (!METHODS.includes(method)) throw refuse(`method is ${METHODS.join(', ')}.`);
    const path = String(body.path || '').replace(/^\/*(api\/)?/, '');
    if (!path || /(^|\/)\.\.?(\/|$)/.test(path) || /[?#]/.test(path)) throw refuse('The path is an endpoint\'s, like "tables" or "tables/<id>/rows"; what follows a ? goes in query.');
    let out;
    try {
      out = await platformApi({ userId: actor.id, req, via: 'cron', forOrg: actor.forOrg })(method, path, { query: body.query && typeof body.query === 'object' ? body.query : undefined, body: body.body === null ? undefined : body.body });
    } catch (err) { throw refuse(err.message || 'No such endpoint.', 404); }
    if (out.status >= 400) {
      const said = out.data && (out.data.error || out.data.message);
      throw refuse((typeof said === 'string' ? said : said && said.message) || `8Legs answered ${out.status}`, out.status);
    }
    return { status: out.status, data: out.data === undefined ? null : out.data };
  }

  if (op === 'step') {
    const type = String(body.type || '');
    if (!Object.prototype.hasOwnProperty.call(STEPS, type)) throw refuse(`A script can run these steps: ${Object.keys(STEPS).join(', ')}.`);
    const config = { ...(body.config && typeof body.config === 'object' && !Array.isArray(body.config) ? body.config : {}) };
    if (STEPS[type]) config.connection = await connectionFor(run.org_id, STEPS[type], config.connection);
    if (type === 'sql') {
      const p = config.params && typeof config.params === 'object' && !Array.isArray(config.params) ? config.params : {};
      config.params = Object.entries(p).map(([key, value]) => ({ key, value }));
      config.query = String(config.query || '');
    }
    if (type === 'document') {
      const v = config.values && typeof config.values === 'object' && !Array.isArray(config.values) ? config.values : {};
      config.from = v;
      config.fields = [];
      delete config.values;
    }
    if (type === 'agent') {
      config.agentId = (await named(await sql`select id, data->>'name' as name from agents where org_id = ${run.org_id} order by 2`, config.agent, 'AI Agent')).id;
    }
    try {
      const { output } = await runStep({ type }, config, {
        orgId: run.org_id, ownerId: actor.id, actorId: actor.id, baseUrl: appBaseUrl(req), hardDeadline: started + RUN_SECONDS * 1000,
        source: `cron:${run.job_id}`, channel: 'cron',
        usage: { orgId: run.org_id, ownerId: actor.id, userId: actor.id, source: 'cron', itemType: null, itemId: null },
      });
      return { output };
    } catch (err) {
      /* A step says what went wrong as the end of a sentence about itself ("has no text to send"). */
      throw refuse(`${{ email: 'The email', email_search: 'The mailbox search', whatsapp: 'The WhatsApp message', ai: 'The model', agent: 'The AI Agent', ocr: 'The document', sql: 'The query', browser: 'The browser', document: 'The document', mcp: 'The MCP tool' }[type]}: ${err.message}`);
    }
  }

  if (op === 'automation') {
    const auto = await named(await sql`select id, coalesce(published->>'name', data->>'name', '') as name from automations where org_id = ${run.org_id}`, body.automation, 'automation');
    const [row] = await sql`select * from automations where id = ${auto.id} and org_id = ${run.org_id}`;
    if (!row || !row.published || !row.enabled) throw refuse(`The automation "${auto.name}" is not live: publish it and switch it on.`, 409);
    const input = body.input && typeof body.input === 'object' && !Array.isArray(body.input) ? body.input : {};
    const host = new URL(appBaseUrl(req)).host;
    let runId;
    try { runId = await startRun({ row, mode: 'live', source: 'cron', input, userId: actor.id, host }); }
    catch (err) { if (err.status) throw refuse(err.message, err.status); throw err; }
    /* Worked here while there is time; what is left (a wait, a long loop) the automations' own clock carries on. */
    const left = MAX_DURATION_MS - (Date.now() - started) - 15_000;
    const done = await workRun(runId, { host, budgetMs: Math.max(5000, left - 60_000), hardBudgetMs: left });
    if (done && done.status === 'failed') throw refuse(`The automation "${auto.name}" failed: ${done.error || 'no reason given'}`, 422);
    return { status: done ? done.status : 'queued', output: done && done.status === 'done' ? done.output : null, run_id: runId };
  }

  throw refuse(`Unknown operation "${String(op).slice(0, 40)}".`);
}

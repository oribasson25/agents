import { sql } from './_db.js';
import { loadAppById, mayOpen, viewerOf } from './_apps.js';
import { linkId, aiOf, apiOf, fetchOf, callsOf, callsSaidOf } from './_appFiles.js';
import { personRow } from './_access.js';
import { safeFetch } from './_netGuard.js';
import { orgVarsOf, fillVars } from './_orgVars.js';
import { getTable, listRows, addRow, updateRow, deleteRow } from './_tables.js';
import { saveSession, claimSession, publicHistory, storedTranscript, validSessionId, appBaseUrl } from './_agentRunner.js';
import { heldTurn } from './_handoffTurn.js';
import { keepHandoff, replyMessages } from './_handoff.js';
import { ensureStart } from './_startTools.js';
import { getUserSettings, resolveApiConfig, configUsable, NOT_SET_UP_MESSAGE } from './_settings.js';
import { llmFetch, replyText, isStopped, stopMessage } from './_llm.js';
import { branchForSession, loadForConversation } from './_branches.js';
import { logError } from './_errorLog.js';
import { startRun, workRun } from './_automations.js';
import { rateLimit, clientIp } from './_throttle.js';
import { getMeta, applyDetails } from './_sessionMeta.js';
import { openingFor } from './_convVars.js';

/* vercel.json gives this function 90 seconds. An automation it runs must be
   done, or handed over, with time left to answer. */
const MAX_DURATION_MS = 90 * 1000;
const ANSWER_MARGIN_MS = 8 * 1000;
const HARD_BUDGET_MS = 80 * 1000;    /* no step, retry or loop runs past this */
const HANDOVER_AT_MS = 50 * 1000;    /* steps hand the run over to the cron after this */

/* What one visitor may set off that costs the organization a model call. */
const AI_PER_IP_PER_MINUTE = 20;
const SEND_PER_IP_PER_MINUTE = 20;
const SEND_PER_SESSION_PER_MINUTE = 10;
/* Writes to a table can set off automations (onRowAdded), and running an
   automation can send mail, WhatsApp messages and call models: a visitor of
   a public app may not loop either. These two open when the count can't be
   read: what they cost is bounded further down (model holds, chain depth). */
const WRITE_PER_IP_PER_MINUTE = 60;
const RUN_PER_IP_PER_MINUTE = 10;
/* legs.api and legs.fetch: per visitor of the app, a minute. */
const API_PER_IP_PER_MINUTE = 60;
const FETCH_PER_IP_PER_MINUTE = 60;
/* Phone calls (legs.agent(name).call) cost the organization a call each. In
   an app open to anyone with the link they are few, and refused when the
   count can't be read; in a private one only members press the button. */
const CALL_LIMITS = {
  link: { perIpMinute: 3, perAppMinute: 10, perAppDay: 100 },
  private: { perIpMinute: 20, perAppMinute: 20, perAppDay: 500 },
};
const CALL_READS_PER_IP_PER_MINUTE = 120;
const FETCH_TIMEOUT_MS = 30 * 1000;
const FETCH_MAX_BYTES = 1024 * 1024;

/**
 * Who legs.api acts as, and what it may use: in a private app, the person who
 * opened it (the view token says who); in one open to anyone with the link,
 * the person who switched api on, and only with a list of tools. Null with
 * the reason when it may not run at all.
 */
async function apiActor(app, token) {
  const api = apiOf(app.api);
  if (!api) return { why: 'This app may not use the 8Legs API: add "api" to its app.json (the organization\'s admin switches it on).' };
  const viewer = app.access === 'link' ? null : viewerOf(token, app.id);
  if (viewer) return { userId: viewer, api };
  if (api.all) return { why: 'An app open to anyone with the link lists the 8Legs tools it may use ("api": ["list_tables", …]); "api": true works only in a private app.' };
  if (!app.apiBy) return { why: 'Nobody switched the 8Legs API on for this app: its admin saves app.json with "api" again.' };
  return { userId: app.apiBy, api };
}

/* The MCP server's tools, loaded the first time an app asks for one: not the personal agents' (only their person reaches them). */
let toolsLoaded = null;
async function apiTools() {
  if (!toolsLoaded) {
    toolsLoaded = Promise.all([import('./_mcpTools.js'), import('./_mcpDispatch.js')])
      .then(([tools, dispatch]) => ({ ...tools, platformApi: dispatch.platformApi, usable: tools.MCP_TOOLS.filter((t) => !tools.PERSONAL_TOOLS.has(t.name)) }));
  }
  return toolsLoaded;
}

/* What a tool said: its JSON when it answered with JSON, its words otherwise. */
function toolAnswer(out) {
  const text = typeof out === 'string' ? out : JSON.stringify(out);
  try { return { data: JSON.parse(text), text }; } catch { return { data: null, text }; }
}

async function overLimit(res, checks) {
  const ok = await Promise.all(checks);
  if (!ok.includes(false)) return false;
  res.setHeader('Retry-After', '60');
  res.status(429).json({ error: 'Too many requests. Wait a minute and try again.' });
  return true;
}

/**
 * What a running app may ask the platform for — the other end of `legs`.
 *
 * Two gates on every call. The caller must be allowed to open the app (it is
 * public, or they hold a link to it). And the thing asked for must be named in
 * the live app.json AND belong to the app's owner: a name in a file is a claim,
 * and a claim on somebody else's table opens nothing.
 *
 * There is no user here. A public app runs for whoever has the link, and acts
 * with exactly what its owner linked to it — nothing else in the account.
 */
export default async function handler(req, res) {
  const started = Date.now();
  /* App pages are sandboxed, so to the browser this is a cross-origin call. */
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  if (req.method === 'OPTIONS') return res.status(204).end();
  if (req.method !== 'POST') return res.status(405).end();

  const body = req.body || {};
  const { op, name } = body;

  const found = body.app ? await loadAppById(String(body.app)) : null;
  if (!found || !mayOpen(found.app, body.token)) return res.status(404).json({ error: 'No such app' });
  const { app, ownerId, orgId } = found;

  try {
    /* legs.ai — one call to a model, with no chatbot around it. Only for an
       app whose app.json switched it on: anyone who can open the app can make
       it call the model, at the organization's cost. */
    if (op === 'ai') {
      const ai = aiOf(app.ai);
      if (!ai) return res.status(403).json({ error: 'This app may not call a model: add "ai": true to its app.json, or switch AI on in its Links.' });
      if (await overLimit(res, [rateLimit(`app-ai:${app.id}:${clientIp(req)}`, AI_PER_IP_PER_MINUTE, 60)])) return;
      const msgs = [];
      if (typeof body.system === 'string' && body.system.trim()) msgs.push({ role: 'system', content: body.system.slice(0, 20000) });
      if (Array.isArray(body.messages)) {
        for (const m of body.messages.slice(-50)) {
          if (m && ['user', 'assistant', 'system'].includes(m.role) && typeof m.content === 'string') msgs.push({ role: m.role, content: m.content.slice(0, 40000) });
        }
      }
      if (typeof body.prompt === 'string' && body.prompt.trim()) msgs.push({ role: 'user', content: body.prompt.slice(0, 40000) });
      if (!msgs.some((m) => m.role === 'user')) return res.status(400).json({ error: 'legs.ai needs a prompt or messages.' });
      if (body.json) msgs.unshift({ role: 'system', content: 'Answer with a single JSON value and nothing else: no explanation, no code fence.' });
      const cfg = resolveApiConfig(await getUserSettings(ownerId), { model: ai.model });
      if (!configUsable(cfg)) return res.status(503).json({ error: NOT_SET_UP_MESSAGE, code: 'NOT_SET_UP' });
      const maxTokens = Math.min(Math.max(Number(body.maxTokens) || 1500, 16), 4000);
      try {
        const { ok, status, data } = await llmFetch({
          cfg, body: { messages: msgs, max_tokens: maxTokens },
          meta: { orgId, ownerId, source: 'app', itemType: 'app', itemId: app.id, public: true },
        });
        if (!ok) return res.status(status >= 400 ? status : 502).json({ error: (data.error && data.error.message) || 'The model did not answer.' });
        const text = replyText(data);
        if (!body.json) return res.json({ text });
        const clean = text.replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '').trim();
        try { return res.json({ json: JSON.parse(clean), text }); }
        catch { return res.status(502).json({ error: `Asked for JSON, the model answered: ${text.slice(0, 200)}` }); }
      } catch (err) {
        if (isStopped(err)) {
          const last = [...msgs].reverse().find((m) => m.role === 'user');
          return res.status(402).json({ error: await stopMessage(last && last.content), code: err.code });
        }
        throw err;
      }
    }

    /* legs.me — who opened a private app; null in one open to anyone with the link. */
    if (op === 'me') {
      const viewer = app.access === 'link' ? null : viewerOf(body.token, app.id);
      const row = viewer ? await personRow(viewer) : null;
      if (!row) return res.json({ me: null });
      return res.json({ me: { id: row.id, username: row.username, role: row.org_role === 'admin' ? 'admin' : 'member', organization: row.org_name || '' } });
    }

    /* legs.api.tools — the 8Legs tools this app may run. */
    if (op === 'api.tools') {
      const who = await apiActor(app, body.token);
      if (who.why) return res.status(403).json({ error: who.why });
      const { usable } = await apiTools();
      const allowed = usable.filter((t) => who.api.all || who.api.tools.includes(t.name));
      return res.json({ tools: allowed.map(({ name, title, description, inputSchema, readOnly }) => ({ name, title, description, inputSchema, readOnly })) });
    }

    /* legs.api — one 8Legs tool (or, with "api": true in a private app, one REST endpoint), as the person apiActor says. */
    if (op === 'api' || op === 'api.request') {
      const who = await apiActor(app, body.token);
      if (who.why) return res.status(403).json({ error: who.why });
      if (await overLimit(res, [rateLimit(`app-api:${app.id}:${clientIp(req)}`, API_PER_IP_PER_MINUTE, 60, { failOpen: app.access !== 'link' })])) return;
      const { usable, toolContext, ToolError, platformApi } = await apiTools();
      const row = await personRow(who.userId);
      if (!row || row.org_id !== orgId) return res.status(403).json({ error: 'The person this app acts as is no longer in its organization.' });
      const api = platformApi({ userId: who.userId, req, via: 'app' });
      if (op === 'api.request') {
        if (!who.api.all) return res.status(403).json({ error: 'legs.api.request needs "api": true in app.json (a private app).' });
        const method = String(body.method || 'GET').toUpperCase();
        if (!['GET', 'POST', 'PUT', 'PATCH', 'DELETE'].includes(method)) return res.status(400).json({ error: 'method is GET, POST, PUT, PATCH or DELETE' });
        const path = String(body.path || '').replace(/^\/*(api\/)?/, '');
        if (!path || /(^|\/)\.\.?(\/|$)/.test(path) || /^psa(\/|$)/.test(path)) return res.status(400).json({ error: 'No such endpoint.' });
        try {
          const out = await api(method, path, { query: body.query && typeof body.query === 'object' ? body.query : undefined, body: body.body });
          return res.json({ status: out.status, data: out.data });
        } catch (err) {
          return res.status(400).json({ error: err.message || 'No such endpoint.' });
        }
      }
      const name = String(body.tool || '');
      const tool = usable.find((t) => t.name === name);
      if (!tool) return res.status(404).json({ error: `There is no 8Legs tool "${name}". legs.api.tools() lists them.` });
      if (!who.api.all && !who.api.tools.includes(name)) return res.status(403).json({ error: `This app may not use "${name}": add it to "api" in its app.json.` });
      const args = body.args && typeof body.args === 'object' && !Array.isArray(body.args) ? body.args : {};
      for (const key of (tool.inputSchema && tool.inputSchema.required) || []) {
        if (args[key] === undefined || args[key] === null || args[key] === '') return res.status(400).json({ error: `${name} needs ${key}.` });
      }
      const ctx = toolContext({ api, user: { userId: row.id, username: row.username, viaToken: true }, req });
      try {
        return res.json(toolAnswer(await tool.run(ctx, args)));
      } catch (err) {
        if (err instanceof ToolError) return res.status(400).json({ error: err.message });
        throw err;
      }
    }

    /* legs.fetch — any public API, from the platform: no CORS, the organization's visible global variables as {{vars.NAME}}. */
    if (op === 'fetch') {
      if (!fetchOf(app.fetch)) return res.status(403).json({ error: 'This app may not reach outside APIs: add "fetch": true to its app.json.' });
      if (await overLimit(res, [rateLimit(`app-fetch:${app.id}:${clientIp(req)}`, FETCH_PER_IP_PER_MINUTE, 60, { failOpen: app.access !== 'link' })])) return;
      const vars = await orgVarsOf(orgId);
      const fill = (v) => (typeof v === 'string' ? fillVars(v, vars.plain) : v);
      const method = String(body.method || 'GET').toUpperCase();
      if (!['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD'].includes(method)) return res.status(400).json({ error: 'method is GET, POST, PUT, PATCH, DELETE or HEAD' });
      const headers = {};
      for (const [k, v] of Object.entries(body.headers && typeof body.headers === 'object' ? body.headers : {})) {
        if (/^[!#$%&'*+.^_`|~0-9A-Za-z-]{1,100}$/.test(k) && !/^(host|content-length|connection|transfer-encoding|cookie)$/i.test(k)) headers[k] = fill(String(v ?? '')).slice(0, 8000);
      }
      let payload;
      if (body.body !== undefined && body.body !== null && method !== 'GET' && method !== 'HEAD') {
        if (typeof body.body === 'string') payload = fill(body.body);
        else {
          payload = fill(JSON.stringify(body.body));
          if (!Object.keys(headers).some((h) => h.toLowerCase() === 'content-type')) headers['Content-Type'] = 'application/json';
        }
        if (payload.length > FETCH_MAX_BYTES) return res.status(413).json({ error: 'The body is larger than 1 MB.' });
      }
      let response;
      try {
        response = await safeFetch(fill(String(body.url || '')), { method, headers, body: payload, timeoutMs: FETCH_TIMEOUT_MS, maxBytes: FETCH_MAX_BYTES });
      } catch (err) {
        return res.status(502).json({ error: err.code === 'TOO_LARGE' ? 'The answer is larger than 1 MB.' : err.code === 'TIMEOUT' ? 'The API did not answer within 30 seconds.' : (err.message || 'The API could not be reached.') });
      }
      const raw = method === 'HEAD' ? '' : await response.text();
      let parsed = raw;
      if (raw && ((response.headers.get('content-type') || '').includes('json') || /^[[{]/.test(raw.trim()))) {
        try { parsed = JSON.parse(raw); } catch { /* left as text */ }
      }
      const shownHeaders = Object.fromEntries([...response.headers.entries()].filter(([k]) => !/^set-cookie$/i.test(k)));
      return res.json({ status: response.status, ok: response.ok, headers: shownHeaders, body: parsed });
    }

    /* legs.agent(name).call — one of the app's AI Agents calls a person
       (api/_campaigns.js placeDirectCall): a real call, at the organization's
       cost, so only with "calls": true, which only its admin switches on. */
    if (op === 'agent.call') {
      if (!callsOf(app.calls)) return res.status(403).json({ error: 'This app may not place phone calls: add "calls": true to its app.json (the organization\'s admin switches it on).' });
      const agentId = linkId((app.agents || {})[name]);
      if (!agentId) return res.status(404).json({ error: `This app has no AI Agent linked as "${name}"` });
      const open = app.access === 'link';
      const lim = CALL_LIMITS[open ? 'link' : 'private'];
      if (await overLimit(res, [
        rateLimit(`app-call-ip:${app.id}:${clientIp(req)}`, lim.perIpMinute, 60, { failOpen: !open }),
        rateLimit(`app-call:${app.id}`, lim.perAppMinute, 60, { failOpen: !open }),
        rateLimit(`app-call-day:${app.id}`, lim.perAppDay, 24 * 3600, { failOpen: !open }),
      ])) return;
      const viewer = open ? null : viewerOf(body.token, app.id);
      const options = body.options && typeof body.options === 'object' && !Array.isArray(body.options) ? body.options : {};
      const { placeDirectCall } = await import('./_campaigns.js');
      try {
        const { call } = await placeDirectCall({
          orgId, userId: viewer || null, via: { by: 'app', appId: app.id, ...(viewer ? { userId: viewer } : {}) },
          baseUrl: appBaseUrl(req), sameCountryOnly: open, full: !open || callsSaidOf(app.calls), call: { ...options, agentId, to: body.phone },
        });
        return res.json({ call });
      } catch (err) {
        if (err.status) return res.status(err.status).json({ error: err.message });
        throw err;
      }
    }

    /* legs.calls.get / legs.calls.cancel / legs.calls.list — only the calls this app placed. What was said is not shown in an app open to anyone with the link, unless its admin chose "calls": { "showWhatWasSaid": true }. */
    if (op === 'call.list') {
      if (!callsOf(app.calls)) return res.status(403).json({ error: 'This app may not place phone calls: add "calls": true to its app.json.' });
      const open = app.access === 'link';
      if (await overLimit(res, [rateLimit(`app-call-read:${app.id}:${clientIp(req)}`, CALL_READS_PER_IP_PER_MINUTE, 60, { failOpen: !open })])) return;
      const { directCallsOf } = await import('./_campaigns.js');
      const calls = await directCallsOf(orgId, { appId: app.id, phone: String(body.phone || ''), limit: body.limit, full: !open || callsSaidOf(app.calls) });
      return res.json({ calls });
    }
    if (op === 'call.get' || op === 'call.cancel') {
      if (!callsOf(app.calls)) return res.status(403).json({ error: 'This app may not place phone calls: add "calls": true to its app.json.' });
      const open = app.access === 'link';
      const shown = !open || callsSaidOf(app.calls);
      if (await overLimit(res, [rateLimit(`app-call-read:${app.id}:${clientIp(req)}`, CALL_READS_PER_IP_PER_MINUTE, 60, { failOpen: !open })])) return;
      const { directCallOf, cancelDirectCall } = await import('./_campaigns.js');
      const id = String(body.id || '');
      const call = op === 'call.get'
        ? await directCallOf(orgId, id, { appId: app.id, full: shown })
        : await cancelDirectCall(orgId, id, { appId: app.id, full: shown });
      return call ? res.json({ call }) : res.status(404).json({ error: 'This app placed no such call.' });
    }

    if (op === 'agent.info') {
      const agentId = linkId((app.agents || {})[name]);
      if (!agentId) return res.status(404).json({ error: `This app has no AI Agent linked as "${name}"` });
      const [row] = await sql`select data from agents where id = ${agentId} and org_id = ${orgId}`;
      if (!row) return res.status(404).json({ error: `The AI Agent linked as "${name}" no longer exists` });
      /* What a page needs to introduce the chatbot, and nothing else of it:
         not its prompt, its tools or anything its owner configured. */
      return res.json({ name: row.data.name || name, openingMessage: openingFor(row.data) });
    }

    if (op === 'agent.send') {
      const agentId = linkId((app.agents || {})[name]);
      if (!agentId) return res.status(404).json({ error: `This app has no AI Agent linked as "${name}"` });
      const history = publicHistory(body.messages);
      if (history.error) return res.status(400).json({ error: history.error });
      const sessionId = body.sessionId || null;
      if (sessionId && !validSessionId(sessionId)) {
        return res.status(400).json({ error: 'sessionId must be up to 120 letters, digits or _ . : + -, and may not start with wa_ or wal_' });
      }
      if (await overLimit(res, [
        rateLimit(`app-send-ip:${clientIp(req)}`, SEND_PER_IP_PER_MINUTE, 60),
        sessionId ? rateLimit(`app-send-session:${agentId}:${sessionId}`, SEND_PER_SESSION_PER_MINUTE, 60) : true,
      ])) return;
      const [row] = await sql`select data, user_id from agents where id = ${agentId} and org_id = ${orgId}`;
      if (!row) return res.status(404).json({ error: `The AI Agent linked as "${name}" no longer exists` });

      /* A conversation id is only this chatbot's to write to (see claimSession). */
      const [claim, settings] = await Promise.all([
        claimSession(sessionId, agentId, 'app'),
        row.user_id ? getUserSettings(row.user_id) : null,
      ]);
      if (!claim.ok) return res.status(409).json({ error: 'This conversation cannot be continued here. Start a new one.' });
      const branchId = claim.exists ? claim.branchId : await branchForSession(agentId, null);
      const chosen = branchId ? await loadForConversation(agentId, branchId) : { agent: row.data, branchId: null };
      const agent = { ...chosen.agent, apiConfig: resolveApiConfig(settings, { model: chosen.agent && chosen.agent.model }) };
      try {
        /* With a conversation id, the start tools run before its first answer and every later one reads them. */
        const start = await ensureStart({ sessionId, agentId, source: 'app', agent, branchId: chosen.branchId, baseUrl: appBaseUrl(req) });
        /* With a conversation id, the chatbot sees and keeps the conversation's details (api/_sessionMeta.js). */
        const known = sessionId ? await getMeta(sessionId) : null;
        /* Answered by the chatbot that holds the conversation: this one, or one it was passed to (api/_handoffTurn.js). */
        const turn = await heldTurn({ entry: { agentId, agent }, start, sessionId, messages: history.messages, baseUrl: appBaseUrl(req), details: known, facts: { channel: 'app' } });
        if (sessionId) {
          const kept = await saveSession(sessionId, agentId, storedTranscript(history, turn.safeMessages, replyMessages(turn.replies, agentId), turn.dlp), 'app', chosen.branchId);
          if (kept) {
            await applyDetails(sessionId, turn.details);
            if (turn.handoff) await keepHandoff(sessionId, turn.handoff);
          }
        }
        /* `replies` and `agent` say which chatbot wrote what, once another one took the conversation over. */
        const replies = turn.replies.filter((r) => r.text && r.text.trim()).map((r) => ({ content: r.text, name: r.name, ...(r.agentId !== agentId ? { agent: r.agentId } : {}) }));
        return res.json({ content: turn.text, replies, agent: { name: turn.holder.agent.name || name } });
      } catch (err) {
        // Out of money or over its limit: the visitor reads the stop message, as on the widget.
        if (isStopped(err)) {
          const last = history.messages[history.messages.length - 1];
          return res.json({ content: await stopMessage(last && last.content), stopped: true });
        }
        /* What went wrong is the owner's to read in the error log, not the visitor's. */
        await logError({ agentId, source: 'app', message: err.message, context: { appId: app.id, code: err.code || null } });
        return res.status(err.code === 'NO_API_KEY' || err.status === 503 ? 503 : 500)
          .json({ error: 'The AI Agent could not answer. Please try again.', ...(err.code === 'NO_API_KEY' ? { code: err.code } : {}) });
      }
    }

    if (typeof op === 'string' && op.startsWith('table.')) {
      const link = (app.tables || {})[name];
      const tableId = linkId(link);
      if (!tableId) return res.status(404).json({ error: `This app has no Table linked as "${name}"` });
      const table = await getTable(tableId, ownerId);
      if (!table) return res.status(404).json({ error: `The Table linked as "${name}" no longer exists` });
      const readonly = !!(link && typeof link === 'object' && link.readonly);
      const by = `app:${app.id}`;

      if (op === 'table.info') {
        return res.json({ name: table.name, description: table.description, columns: table.columns, readonly });
      }
      if (op === 'table.rows') {
        if (body.q !== undefined && body.q !== null && typeof body.q !== 'string') return res.status(400).json({ error: 'q must be text' });
        const { rows, total } = await listRows(tableId, { q: (body.q || '').slice(0, 500), limit: body.limit, offset: body.offset });
        return res.json({ rows, total, columns: table.columns });
      }
      if (readonly) return res.status(403).json({ error: `"${name}" is linked read-only` });
      if (op === 'table.add' || op === 'table.update' || op === 'table.remove') {
        if (await overLimit(res, [rateLimit(`app-write:${app.id}:${clientIp(req)}`, WRITE_PER_IP_PER_MINUTE, 60, { failOpen: true })])) return;
      }
      if (op === 'table.add') return res.json(await addRow(table, body.row || {}, by));
      if (op === 'table.update') {
        if (!body.rowId) return res.status(400).json({ error: 'rowId is required' });
        const saved = await updateRow(table, body.rowId, body.row || {}, by);
        return saved.error ? res.status(404).json(saved) : res.json(saved);
      }
      if (op === 'table.remove') {
        if (!body.rowId) return res.status(400).json({ error: 'rowId is required' });
        return res.json(await deleteRow(tableId, body.rowId));
      }
    }

    if (op === 'automation.run') {
      const id = linkId((app.automations || {})[name]);
      if (!id) return res.status(404).json({ error: `This app has no automation linked as "${name}"` });
      if (await overLimit(res, [rateLimit(`app-run:${app.id}:${clientIp(req)}`, RUN_PER_IP_PER_MINUTE, 60, { failOpen: true })])) return;
      const [auto] = await sql`select * from automations where id = ${id} and org_id = ${orgId}`;
      if (!auto) return res.status(404).json({ error: `The automation linked as "${name}" no longer exists` });
      if (!auto.published || !auto.enabled) {
        return res.status(409).json({ error: `The automation linked as "${name}" is not live — publish it and switch it on` });
      }
      const input = body.input && typeof body.input === 'object' && !Array.isArray(body.input) ? body.input : {};
      const host = new URL(appBaseUrl(req)).host;
      const runId = await startRun({ row: auto, mode: 'live', source: 'app', input, host });
      /* Nothing may run past 80 seconds, nor past what is left of this
         function's 90 less the time to answer; steps hand over at 50. */
      const left = MAX_DURATION_MS - (Date.now() - started) - ANSWER_MARGIN_MS;
      const hardBudgetMs = Math.max(10_000, Math.min(HARD_BUDGET_MS, left));
      const run = await workRun(runId, { host, budgetMs: Math.max(5000, Math.min(HANDOVER_AT_MS, hardBudgetMs - 30_000)), hardBudgetMs });
      if (run && run.status === 'failed') {
        await logError({ agentId: null, source: 'app', message: run.error, context: { appId: app.id, automationId: id } });
        /* What went wrong inside is the owner's to read in the run log, not the visitor's. */
        return res.status(500).json({ error: 'The automation failed' });
      }
      return res.json({ status: run ? run.status : 'queued', output: run && run.status === 'done' ? run.output : null });
    }

    return res.status(400).json({ error: `Unknown operation "${op}"` });
  } catch (err) {
    /* The visitor of a public app reads nothing of the platform's insides. */
    console.error(`[app-run] app=${app.id} op=${op} error:`, err.message);
    await logError({ agentId: null, source: 'app', message: `${op}: ${err.message}`, context: { appId: app.id } });
    return res.status(500).json({ error: 'Something went wrong. Please try again.' });
  }
}

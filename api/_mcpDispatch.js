/**
 * The MCP server's way into the platform: the same endpoints the browser
 * calls, run in this process as the person who connected.
 *
 * Every rule about who may see or change what already lives in those
 * handlers — organization roles and grants, read-only redaction, the one
 * WhatsApp number per chatbot, drafts, validation. Calling them, rather than
 * the modules underneath, means an MCP client can do exactly what that person
 * can do in the browser and nothing more, and a rule added to an endpoint
 * later binds the MCP server the day it ships.
 *
 * Each handler is given a session token minted here for the person, valid for
 * five minutes and never sent anywhere: it exists only so the handler's own
 * requireSession() reaches the same answer it would for their browser,
 * token_version included. The tool list in api/_mcpTools.js decides which
 * endpoints are reachable at all — the ones that mint tokens, change a
 * password or manage the platform are not in the table below.
 */
import { signJWT } from './_auth.js';
import { personRow } from './_access.js';
import { noteWrite } from './_changes.js';

import agents from './agents.js';
import agentOne from './agents/[id]/index.js';
import agentBranches from './agents/[id]/branches.js';
import agentDocuments from './agents/[id]/documents.js';
import agentCrawl from './agents/[id]/crawl.js';
import agentRetrieve from './agents/[id]/retrieve.js';
import documentOne from './documents/[docId].js';
import toolRun from './tool-run.js';
import chatSessions from './chat-sessions.js';
import errors from './errors.js';
import models from './models.js';
import me from './me.js';
import settings from './settings.js';
import connections from './connections.js';
import orgMembers from './org/members.js';
import orgBilling from './org/billing.js';
import orgTools from './org/tools.js';
import orgVariables from './org/variables.js';
import orgMcpServers from './org/mcp-servers.js';
import tables from './tables.js';
import tableOne from './tables/[id].js';
import tableRows from './tables/[id]/rows.js';
import automations from './automations.js';
import automationOne from './automations/[id]/index.js';
import automationAction from './automations/[id]/[action].js';
import automationRun from './automation-runs/[id].js';
import apps from './apps.js';
import appOne from './apps/[id]/index.js';
import appFiles from './apps/[id]/files.js';
import appVersions from './apps/[id]/versions.js';
import tags from './tags.js';
import tagOne from './tags/[id].js';
import issues from './issues.js';
import issueOne from './issues/[id].js';
import dashboards from './dashboards.js';
import dashboardOne from './dashboards/[id].js';
import agentWhatsapp from './agents/[id]/whatsapp.js';
import voice from './voice.js';
import phoneNumbers from './phone/numbers.js';
import phoneCalls from './phone/calls.js';
import campaigns from './campaigns.js';
import connectionOne from './connections/[id].js';
import psa from './psa/index.js';
import psaTasks from './psa/tasks.js';
import psaMemory from './psa/memory.js';
import psaOne from './psa/[id]/index.js';
import psaAction from './psa/[id]/[action].js';
import gmailStatus from './gmail/status.js';
import gmailDisconnect from './gmail/disconnect.js';
import assistantSessions from './assistant-sessions.js';
import studio from './studio.js';
import analysis from './analysis.js';
import analyzer from './analyzer.js';
import cronJobs from './cron-jobs.js';
import docTemplates from './doc-templates.js';
import meetings from './meetings.js';

/** Path pattern → handler. `:name` is a path parameter, as Vercel fills req.query. */
const ROUTES = [
  ['agents', agents],
  ['agents/:id', agentOne],
  ['agents/:id/branches', agentBranches],
  ['agents/:id/documents', agentDocuments],
  ['agents/:id/crawl', agentCrawl],
  ['agents/:id/retrieve', agentRetrieve],
  ['agents/:id/whatsapp', agentWhatsapp],
  ['documents/:docId', documentOne],
  ['tool-run', toolRun],
  ['chat-sessions', chatSessions],
  ['analysis', analysis],
  ['analyzer', analyzer],
  ['cron-jobs', cronJobs],
  ['doc-templates', docTemplates],
  ['meetings', meetings],
  ['errors', errors],
  ['models', models],
  ['me', me],
  ['settings', settings],
  ['connections', connections],
  ['connections/:id', connectionOne],
  ['voice', voice],
  ['gmail/status', gmailStatus],
  ['gmail/disconnect', gmailDisconnect],
  ['assistant-sessions', assistantSessions],
  ['phone/numbers', phoneNumbers],
  ['phone/calls', phoneCalls],
  ['campaigns', campaigns],
  ['studio', studio],
  ['org/members', orgMembers],
  ['org/billing', orgBilling],
  ['org/tools', orgTools],
  ['org/variables', orgVariables],
  ['org/mcp-servers', orgMcpServers],
  ['tables', tables],
  ['tables/:id', tableOne],
  ['tables/:id/rows', tableRows],
  ['automations', automations],
  ['automations/:id', automationOne],
  ['automations/:id/:action', automationAction],
  ['automation-runs/:id', automationRun],
  ['apps', apps],
  ['apps/:id', appOne],
  ['apps/:id/files', appFiles],
  ['apps/:id/versions', appVersions],
  ['tags', tags],
  ['tags/:id', tagOne],
  ['issues', issues],
  ['issues/:id', issueOne],
  ['dashboards', dashboards],
  ['dashboards/:id', dashboardOne],
  /* The person's own personal agents. Before psa/:id, which would take "tasks" for an id. */
  ['psa', psa],
  ['psa/tasks', psaTasks],
  ['psa/memory', psaMemory],
  ['psa/:id', psaOne],
  ['psa/:id/:action', psaAction],
].map(([pattern, handler]) => ({ parts: pattern.split('/'), handler }));

/** The handler for a path, and its parameters. Ids are matched as one segment each. */
export function route(path) {
  const segs = String(path).replace(/^\/+|\/+$/g, '').split('/');
  for (const r of ROUTES) {
    if (r.parts.length !== segs.length) continue;
    const params = {};
    let ok = true;
    for (let i = 0; i < segs.length; i++) {
      const p = r.parts[i];
      if (p.startsWith(':')) {
        if (!segs[i]) { ok = false; break; }
        params[p.slice(1)] = decodeURIComponent(segs[i]);
      } else if (p !== segs[i]) { ok = false; break; }
    }
    if (ok) return { handler: r.handler, params };
  }
  return null;
}

/** What a handler wrote, caught instead of sent. */
function capture() {
  const res = { statusCode: 200, headers: {}, body: undefined, finished: false };
  const parse = (v) => {
    if (typeof v !== 'string') return v;
    try { return JSON.parse(v); } catch { return v; }
  };
  res.status = (code) => { res.statusCode = code; return res; };
  res.setHeader = (k, v) => { res.headers[String(k).toLowerCase()] = v; return res; };
  res.getHeader = (k) => res.headers[String(k).toLowerCase()];
  res.removeHeader = (k) => { delete res.headers[String(k).toLowerCase()]; };
  res.writeHead = (code, h) => { res.statusCode = code; Object.entries(h || {}).forEach(([k, v]) => res.setHeader(k, v)); return res; };
  res.write = (chunk) => { res._text = (res._text || '') + String(chunk); return true; };
  res.json = (b) => { res.body = b; res.finished = true; return res; };
  res.send = (b) => { res.body = Buffer.isBuffer(b) ? parse(b.toString('utf8')) : parse(b); res.finished = true; return res; };
  res.end = (b) => {
    if (b !== undefined && b !== null) res.body = parse(Buffer.isBuffer(b) ? b.toString('utf8') : String(b));
    else if (res._text !== undefined) res.body = parse(res._text);
    res.finished = true;
    return res;
  };
  res.redirect = (a, b) => { res.statusCode = typeof a === 'number' ? a : 302; res.setHeader('location', b || a); res.finished = true; return res; };
  return res;
}

const stringly = (query = {}) => Object.fromEntries(Object.entries(query)
  .filter(([, v]) => v !== undefined && v !== null && v !== '')
  .map(([k, v]) => [k, Array.isArray(v) ? v.map(String) : String(v)]));

/**
 * A function that calls the platform's endpoints as `userId`, from inside the
 * MCP request `req` (whose host and client address the handlers see, so rate
 * limits and the addresses the platform gives out stay the caller's own).
 *
 *   const api = platformApi({ userId, req });
 *   const { status, data } = await api('GET', 'tables');
 *
 * `via` says who is calling for the person — 'mcp' (an outside assistant),
 * 'psa' (one of their personal agents), 'app' (an app's legs.api) — for the
 * sidebar's dots — or 'cron' (a cron job's script, whose changes are its daily
 * work and leave no dot).
 *
 * `forOrg`: the person only stands in for their organization (a cron job whose
 * author left it, api/_cronJobs.js). What is their own stays theirs: their
 * personal agents, their conversations with the assistant, their settings, and
 * the platform admin's reach into other organizations.
 */
export function platformApi({ userId, req, via = 'mcp', forOrg = false }) {
  let minted = null;
  async function token() {
    if (minted) return minted;
    const row = await personRow(userId);
    if (!row) throw Object.assign(new Error('This account no longer exists.'), { status: 401 });
    minted = signJWT({
      userId: row.id,
      username: row.username,
      isAdmin: !!row.is_admin,
      tv: Number(row.token_version) || 0,
      exp: Math.floor(Date.now() / 1000) + 300,
      via: 'mcp',
      ...(forOrg ? { forOrg: true } : {}),
    });
    return minted;
  }

  const h = (req && req.headers) || {};
  return async function api(method, path, { query, body } = {}) {
    const found = route(path);
    if (!found) throw new Error(`No endpoint at ${path}`);
    /* A personal agent never manages the group it belongs to: it could
       answer its own cards or widen what it may do (api/_psaReach.js). */
    if (via === 'psa' && /^\/*psa(\/|$)/.test(String(path))) {
      return { status: 403, data: { error: 'A personal agent cannot change the personal agents.' } };
    }
    /* Nor does an app (legs.api): the personal agents are their person's alone. */
    if (via === 'app' && /^\/*psa(\/|$)/.test(String(path))) {
      return { status: 403, data: { error: 'An app cannot reach the personal agents.' } };
    }
    /* A script reaches its person's own agents, but a card waits for the person
       themselves; and it starts no cron job, or two could start each other forever. */
    if (via === 'cron' && /^\/*psa\/[^/]+\/approve(\/|$)/.test(String(path))) {
      return { status: 403, data: { error: 'A personal agent\'s card waits for the person\'s own answer: a script cannot give it.' } };
    }
    if (via === 'cron' && method === 'POST' && /^\/*cron-jobs(\/|$)/.test(String(path)) && !(body && body.op === 'stop')) {
      return { status: 403, data: { error: 'A script cannot start a cron job. Put what both need in one script, or in an automation both run.' } };
    }
    if (forOrg && (/^\/*(psa|assistant-sessions)(\/|$)/.test(String(path)) || (method !== 'GET' && /^\/*(me|settings)(\/|$)/.test(String(path))))) {
      return { status: 403, data: { error: 'Whoever wrote this script is no longer an admin of the organization, so it runs for the organization: it cannot reach what belongs to one person (personal agents, their conversations with the assistant, their settings).' } };
    }
    const fake = {
      method,
      url: `/api/${path}`,
      query: { ...stringly(query), ...found.params },
      body: body === undefined ? undefined : JSON.parse(JSON.stringify(body)),
      headers: {
        authorization: `Bearer ${await token()}`,
        'content-type': 'application/json',
        host: h.host || '',
        'x-forwarded-proto': h['x-forwarded-proto'] || 'https',
        ...(h['x-forwarded-host'] ? { 'x-forwarded-host': h['x-forwarded-host'] } : {}),
        ...(h['x-real-ip'] ? { 'x-real-ip': h['x-real-ip'] } : {}),
        ...(h['x-forwarded-for'] ? { 'x-forwarded-for': h['x-forwarded-for'] } : {}),
        'user-agent': '8legs-mcp',
      },
    };
    const res = capture();
    try {
      await found.handler(fake, res);
    } catch (err) {
      /* What Vercel would have turned into a bare 500. */
      console.error(`[mcp] ${method} /api/${path} threw:`, err.message);
      return { status: 500, data: { error: 'The platform hit an error doing that. Try again, or check get_recent_errors.' } };
    }
    /* A change made here is one the person has not seen on screen: the sidebar marks it (api/_changes.js). */
    if (method !== 'GET' && res.statusCode < 400 && via !== 'cron') {
      await noteWrite({ userId, via, method, path, reqBody: fake.body, resBody: res.body });
    }
    return { status: res.statusCode, data: res.body };
  };
}

import crypto from 'node:crypto';
import { sql } from './_db.js';
import { encryptSecret, decryptSecret } from './_connections.js';
import { orgVarsOf, maskVarSecrets } from './_orgVars.js';
import { safeFetch, netGuardTesting } from './_netGuard.js';
import { connect, listTools, callTool, resultText, McpError } from './_mcpClient.js';

/*
 * The MCP servers an organization connects: someone else's MCP server
 * (Linear, Notion, a CRM's, the organization's own), whose tools its AI
 * Agents, automations, cron jobs, apps and personal agents can then use.
 * One row each in org_mcp_servers (migrations/072-mcp-servers.sql); the MCP
 * screen shows them (api/org/mcp-servers.js).
 *
 * Who may do what, as with global variables: every member sees the servers
 * and their tools; only the organization's admin adds, changes, signs in to
 * and removes them. What is secret about a server (its headers' values, its
 * OAuth tokens and client secret) is sealed and never shown again.
 *
 * Signing in: a server reached with a key takes it in headers ("Authorization:
 * Bearer …", or {{vars.NAME}} for one of the organization's global variables);
 * one that asks people to sign in (OAuth 2.1, as the MCP specification has it)
 * is signed in to once by the admin, in the browser: the platform finds the
 * server's sign-in endpoints, registers itself as a client when the server
 * allows that, and keeps the tokens, refreshing them as they expire.
 *
 * Where the tools reach:
 *   - AI Agents: agent.mcp = [{ server, off: [tool names] }] picks servers;
 *     each tool is given to the model as <slug>__<tool> (withMcpTools,
 *     runAgentMcpTool in api/_agentRunner.js); the browser's test chat asks
 *     api/agents/[id]/mcp.js.
 *   - Automations: the "MCP tool" step (api/_automationConnected.js).
 *   - Cron jobs, apps, personal agents and Claude: call_mcp_tool and the other
 *     MCP tools of the platform (api/_mcpTools.js).
 */

export const MAX_MCP_SERVERS = 30;
/* The most tools one AI Agent is given from MCP servers: past this, models choose badly. */
export const MAX_AGENT_MCP_TOOLS = 80;
const MAX_SERVER_TOOLS = 300;
const MAX_HEADERS = 20;
const ID = /^[\w-]{1,64}$/;
export const MCP_TRANSPORTS = ['auto', 'http', 'sse'];
export const MCP_AUTH = ['none', 'headers', 'oauth'];
const HEADER_NAME = /^[A-Za-z0-9!#$%&'*+.^_`|~-]{1,100}$/;
/* Headers the platform sets itself, for the protocol and the connection. */
const OWN_HEADERS = /^(host|content-length|content-type|accept|accept-encoding|connection|transfer-encoding|te|upgrade|keep-alive|mcp-session-id|mcp-protocol-version|last-event-id)$/i;
/* How long a turn waits for a server's tool. */
const AGENT_TOOL_MS = 45_000;

const fail = (message, status = 400, extra = {}) => Object.assign(new Error(message), { status, ...extra });
const str = (v) => (typeof v === 'string' ? v : v === undefined || v === null ? '' : String(v));
const clip = (v, n) => { const t = str(v); return t.length > n ? `${t.slice(0, n)}…` : t; };

/* ─────────────────── names ─────────────────── */

/** The short word a server's tools carry for a model: "Linear" → linear, "מערכת CRM" → crm. */
export function slugOf(name) {
  const s = str(name).toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 24).replace(/_+$/, '');
  return /^[a-z]/.test(s) ? s : `mcp${s ? `_${s}` : ''}`.slice(0, 24);
}

/**
 * The name a model calls a server's tool by: <slug>__<tool>, in the letters
 * models take, at most 64 long (a longer one keeps its start and a short
 * hash, so two long names stay apart).
 */
export function mcpToolName(slug, tool) {
  const name = `${slug}__${str(tool).replace(/[^A-Za-z0-9_-]/g, '_')}`;
  if (name.length <= 64) return name;
  const h = crypto.createHash('sha256').update(str(tool)).digest('hex').slice(0, 6);
  return `${name.slice(0, 57)}_${h}`;
}

/* ─────────────────── tool shapes ─────────────────── */

const SCHEMA_NOISE = new Set(['$schema', '$id', '$comment', 'examples', 'deprecated', 'readOnly', 'writeOnly']);

function tidySchema(v, depth) {
  if (Array.isArray(v)) return v.slice(0, 200).map((x) => tidySchema(x, depth + 1));
  if (!v || typeof v !== 'object') return v;
  if (depth > 12) return {};
  const out = {};
  for (const [k, x] of Object.entries(v)) {
    if (SCHEMA_NOISE.has(k)) continue;
    out[k] = typeof x === 'string' ? x.slice(0, 2000) : tidySchema(x, depth + 1);
  }
  return out;
}

/**
 * A tool's inputSchema as a model is given it: an object schema, without the
 * keywords models trip on. One too large to send whole keeps each parameter's
 * type and description.
 */
export function schemaFor(schema) {
  const s = schema && typeof schema === 'object' && !Array.isArray(schema) ? tidySchema(schema, 0) : {};
  const out = { ...s, type: 'object', properties: s.properties && typeof s.properties === 'object' && !Array.isArray(s.properties) ? s.properties : {} };
  if (!Array.isArray(out.required)) delete out.required;
  if (JSON.stringify(out).length <= 16000) return out;
  const small = {};
  for (const [k, p] of Object.entries(out.properties).slice(0, 60)) {
    const type = p && typeof p === 'object' && typeof p.type === 'string' ? p.type : 'string';
    small[k] = { type, ...(p && p.description ? { description: clip(p.description, 300) } : {}) };
  }
  return { type: 'object', properties: small, ...(Array.isArray(out.required) ? { required: out.required.filter((r) => r in small) } : {}) };
}

/** A tool as kept, from what tools/list said. */
function keptTool(t) {
  const a = t.annotations && typeof t.annotations === 'object' ? t.annotations : {};
  const flags = {};
  for (const k of ['readOnlyHint', 'destructiveHint', 'idempotentHint', 'openWorldHint']) if (typeof a[k] === 'boolean') flags[k] = a[k];
  return {
    name: str(t.name).slice(0, 128),
    ...(t.title || a.title ? { title: clip(t.title || a.title, 120) } : {}),
    description: clip(t.description, 2000),
    inputSchema: schemaFor(t.inputSchema),
    ...(Object.keys(flags).length ? { annotations: flags } : {}),
  };
}

/* ─────────────────── secrets ─────────────────── */

function openSecret(sealed) {
  if (!sealed) return {};
  try {
    const v = decryptSecret(sealed);
    return v && typeof v === 'object' ? v : {};
  } catch {
    return { unreadable: true };
  }
}
const sealSecret = (v) => {
  const kept = Object.fromEntries(Object.entries(v || {}).filter(([k, x]) => k !== 'unreadable' && x !== undefined && x !== null && x !== ''));
  return Object.keys(kept).length ? encryptSecret(kept) : '';
};

/** `{{vars.NAME}}` in a header filled with the organization's variable, secret or not. */
export function fillHeaderVars(text, values) {
  return str(text).replace(/\{\{\s*vars\.([A-Za-z_][A-Za-z0-9_]{0,63})\s*\}\}/g, (whole, name) => (values && Object.prototype.hasOwnProperty.call(values, name) ? str(values[name]) : whole));
}

/* ─────────────────── the list ─────────────────── */

/** A server as the screens and MCP see it: nothing secret in it. */
function shown(row) {
  const auth = row.auth && typeof row.auth === 'object' ? row.auth : {};
  const o = auth.oauth && typeof auth.oauth === 'object' ? auth.oauth : {};
  const kind = MCP_AUTH.includes(auth.kind) ? auth.kind : 'none';
  return {
    id: row.id,
    name: row.name,
    slug: row.slug,
    url: row.url,
    transport: MCP_TRANSPORTS.includes(row.transport) ? row.transport : 'auto',
    enabled: row.enabled !== false,
    auth: kind,
    headers: kind === 'headers' ? (Array.isArray(auth.headerNames) ? auth.headerNames : []).map((key) => ({ key, set: true })) : [],
    oauth: kind === 'oauth' ? {
      signedIn: !!o.signedInAt && !o.lost,
      signedInAt: o.signedInAt || null,
      signedInBy: o.signedInByName || null,
      expiresAt: o.expiresAt || null,
      scope: o.grantedScope || '',
      askScope: o.askScope || '',
      clientId: o.manualClient ? (o.clientId || '') : '',
      ownClient: !!o.manualClient,
    } : null,
    tools: (Array.isArray(row.tools) ? row.tools : []).map((t) => ({ ...t, modelName: mcpToolName(row.slug, t.name) })),
    status: row.enabled === false ? 'off' : (row.status || 'new'),
    problem: row.problem || null,
    checkedAt: row.checked_at || null,
    info: row.info && typeof row.info === 'object' ? row.info : {},
    updatedAt: row.updated_at || null,
    updatedBy: row.updated_by_name || null,
  };
}

async function rowsOf(orgId) {
  if (!orgId) return [];
  return sql`
    select s.*, u.username as updated_by_name
    from org_mcp_servers s left join users u on u.id = s.updated_by
    where s.org_id = ${orgId}
    order by lower(s.name), s.id
  `;
}

async function rowById(orgId, id) {
  if (typeof id !== 'string' || !ID.test(id)) return null;
  const [row] = await sql`
    select s.*, u.username as updated_by_name
    from org_mcp_servers s left join users u on u.id = s.updated_by
    where s.id = ${id} and s.org_id = ${orgId}
  `;
  return row || null;
}

/** The organization's servers, by name, as people may see them. */
export async function listMcpServers(orgId) {
  return (await rowsOf(orgId)).map(shown);
}

/** One server by its id, its name or its slug (as tools take it), or a 404 that says what there is. */
export async function findMcpServer(orgId, ref) {
  const want = str(ref).trim();
  if (!want) throw fail('Which MCP server? Give its name or id.');
  const rows = await rowsOf(orgId);
  const fold = want.toLowerCase();
  const row = rows.find((r) => r.id === want) || rows.find((r) => r.name.toLowerCase() === fold) || rows.find((r) => r.slug === fold);
  if (!row) {
    throw fail(`There is no MCP server called "${clip(want, 80)}".${rows.length ? ` The organization's: ${rows.map((r) => r.name).join(', ')}.` : ' The organization has none yet: its admin adds them under MCP.'}`, 404);
  }
  return row;
}

export async function getMcpServer(orgId, id) {
  const row = await rowById(orgId, id);
  if (!row) throw fail('Not found', 404);
  return shown(row);
}

/* ─────────────────── saving ─────────────────── */

/** A server's address as kept: http(s), nothing secret in it, no fragment. */
export function cleanServerUrl(value) {
  const typed = str(value).trim();
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(typed) && !/^https?:\/\//i.test(typed)) throw fail('An MCP server is reached over http or https.');
  let url;
  try { url = new URL(/^https?:\/\//i.test(typed) ? typed : `https://${typed}`); } catch { throw fail(`"${clip(typed, 80)}" is not an address.`); }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') throw fail('An MCP server is reached over http or https.');
  if (url.username || url.password) throw fail('Put the user name and password in a header, not in the address.');
  url.hash = '';
  const out = url.toString();
  if (out.length > 2000) throw fail('That address is too long.');
  return out;
}

function sameSite(a, b) {
  try { return new URL(a).origin === new URL(b).origin; } catch { return false; }
}

async function freeSlug(orgId, name, exceptId) {
  const base = slugOf(name);
  const rows = await sql`select slug from org_mcp_servers where org_id = ${orgId} and id <> ${exceptId || ''}`;
  const taken = new Set(rows.map((r) => r.slug));
  if (!taken.has(base)) return base;
  for (let i = 2; i < 100; i++) { const s = `${base.slice(0, 21)}_${i}`; if (!taken.has(s)) return s; }
  return `${base.slice(0, 15)}_${crypto.randomBytes(4).toString('hex')}`;
}

/**
 * Creates or changes one server:
 *   { id?, name, url, transport, auth: 'none'|'headers'|'oauth',
 *     headers: [{ key, value }]   the whole list; a known key without a value keeps its value
 *     clientId, clientSecret, scope   OAuth: a client the server's maker gave (when the
 *                                     server lets no app register itself), and scopes to ask for
 *     enabled }
 * Returns it as listMcpServers shows it. Changing the address or how it signs
 * in forgets the sign-in and the tools: they were the other server's.
 */
export async function saveMcpServer(orgId, input, userId) {
  if (!orgId) throw fail('Not found', 404);
  const src = input && typeof input === 'object' ? input : {};
  const id = src.id === undefined || src.id === null || src.id === '' ? null : str(src.id);
  let was = null;
  if (id !== null) {
    was = await rowById(orgId, id);
    if (!was) throw fail('Not found', 404);
  }
  const name = (src.name === undefined ? str(was && was.name) : str(src.name)).trim().replace(/\s+/g, ' ').slice(0, 60);
  if (!name) throw fail('An MCP server needs a name.');
  const url = src.url === undefined && was ? was.url : cleanServerUrl(src.url);
  const transport = MCP_TRANSPORTS.includes(src.transport) ? src.transport : (was ? was.transport : 'auto');
  const wasAuth = (was && was.auth) || {};
  const kind = MCP_AUTH.includes(src.auth) ? src.auth : (MCP_AUTH.includes(wasAuth.kind) ? wasAuth.kind : 'none');
  const enabled = src.enabled === undefined || src.enabled === null ? (was ? was.enabled !== false : true) : src.enabled !== false;

  const [clash] = await sql`select id from org_mcp_servers where org_id = ${orgId} and lower(name) = lower(${name}) and id <> ${id || ''}`;
  if (clash) throw fail(`There is already an MCP server called ${name}.`, 409);

  const secret = was ? openSecret(was.sealed) : {};
  if (secret.unreadable) { for (const k of Object.keys(secret)) delete secret[k]; }
  const auth = { kind };
  const moved = !!was && (was.url !== url || (wasAuth.kind || 'none') !== kind);

  /* Headers: the complete list. A value left empty keeps the one that header has. */
  if (kind === 'headers') {
    const given = Array.isArray(src.headers) ? src.headers : (was ? (wasAuth.headerNames || []).map((key) => ({ key })) : []);
    /* The values stay with the site they were given for: an address on another site needs them typed again. */
    const before = was && sameSite(was.url, url) ? (secret.headers || {}) : {};
    const headers = {};
    for (const h of given.slice(0, MAX_HEADERS + 1)) {
      if (!h || typeof h !== 'object') continue;
      const key = str(h.key).trim();
      if (!key) continue;
      if (!HEADER_NAME.test(key)) throw fail(`"${clip(key, 40)}" is not a header's name.`);
      if (OWN_HEADERS.test(key)) throw fail(`The platform sets ${key} itself.`);
      const value = h.value === undefined || h.value === null ? '' : str(h.value);
      if (/[\r\n\0]/.test(value)) throw fail(`${key}'s value is one line.`);
      if (value.length > 4000) throw fail(`${key}'s value is at most 4000 characters.`);
      const known = Object.keys(before).find((k) => k.toLowerCase() === key.toLowerCase());
      if (value) headers[key] = value;
      else if (known) headers[key] = before[known];
      else throw fail(`${key} needs a value.`);
    }
    if (Object.keys(headers).length > MAX_HEADERS) throw fail(`A server takes up to ${MAX_HEADERS} headers.`);
    if (!Object.keys(headers).length) throw fail('Add the header the server takes its key in (for example Authorization: Bearer …), or choose no sign-in.');
    secret.headers = headers;
    auth.headerNames = Object.keys(headers);
  } else {
    delete secret.headers;
  }

  /* OAuth: what is known about its sign-in, unless it is another server now. */
  if (kind === 'oauth') {
    const o = !moved && wasAuth.oauth && typeof wasAuth.oauth === 'object' ? { ...wasAuth.oauth } : {};
    if (moved) { delete secret.accessToken; delete secret.refreshToken; delete secret.clientSecret; }
    if (src.clientId !== undefined) {
      const clientId = str(src.clientId).trim().slice(0, 300);
      if (clientId && clientId !== o.clientId) {
        for (const k of Object.keys(o)) delete o[k];
        delete secret.accessToken; delete secret.refreshToken; delete secret.clientSecret;
        o.clientId = clientId;
        o.manualClient = true;
      } else if (!clientId && o.manualClient) {
        for (const k of Object.keys(o)) delete o[k];
        delete secret.accessToken; delete secret.refreshToken; delete secret.clientSecret;
      }
    }
    if (src.clientSecret !== undefined && str(src.clientSecret)) {
      if (!o.manualClient) throw fail('A client secret goes with the client ID the server\'s maker gave.');
      secret.clientSecret = str(src.clientSecret).slice(0, 2000);
    }
    if (src.scope !== undefined) o.askScope = str(src.scope).trim().replace(/\s+/g, ' ').slice(0, 500);
    auth.oauth = o;
  } else {
    delete secret.accessToken; delete secret.refreshToken; delete secret.clientSecret;
  }
  delete secret.pending;

  const sealed = sealSecret(secret);
  const fresh = !was || moved;
  if (was) {
    const slug = was.name === name ? was.slug : await freeSlug(orgId, name, was.id);
    await sql`
      update org_mcp_servers
      set name = ${name}, slug = ${slug}, url = ${url}, transport = ${transport}, auth = ${JSON.stringify(auth)}::jsonb,
          sealed = ${sealed}, enabled = ${enabled}, updated_by = ${userId || null}, updated_at = now()
      where id = ${was.id} and org_id = ${orgId}
    `;
    if (fresh) {
      await sql`update org_mcp_servers set tools = '[]'::jsonb, info = '{}'::jsonb, status = 'new', problem = null where id = ${was.id} and org_id = ${orgId}`;
    }
  } else {
    const [{ n }] = await sql`select count(*)::int as n from org_mcp_servers where org_id = ${orgId}`;
    if (n >= MAX_MCP_SERVERS) throw fail(`An organization can connect up to ${MAX_MCP_SERVERS} MCP servers.`);
    const newId = `mcp-${crypto.randomUUID()}`;
    const slug = await freeSlug(orgId, name, null);
    await sql`
      insert into org_mcp_servers (id, org_id, name, slug, url, transport, auth, sealed, enabled, created_by, updated_by)
      values (${newId}, ${orgId}, ${name}, ${slug}, ${url}, ${transport}, ${JSON.stringify(auth)}::jsonb, ${sealed}, ${enabled}, ${userId || null}, ${userId || null})
    `;
    was = { id: newId };
  }
  forget();
  return shown(await rowById(orgId, was.id));
}

export async function deleteMcpServer(orgId, id) {
  if (typeof id !== 'string' || !ID.test(id)) throw fail('Not found', 404);
  const rows = await sql`delete from org_mcp_servers where id = ${id} and org_id = ${orgId} returning id`;
  forget();
  if (!rows.length) throw fail('Not found', 404);
}

/* ─────────────────── reaching a server ─────────────────── */

/* Streamable HTTP sessions this process started, reused for a few minutes so a tool call is one request, not three. */
const SESSION_MS = 4 * 60 * 1000;
const sessions = new Map();
const keyOf = (row, headers) => `${row.id}:${crypto.createHash('sha256').update(`${row.url}\n${JSON.stringify(headers)}`).digest('base64url')}`;

/** A sign-in that is over: the server is marked, so the screen asks the admin to sign in again. */
async function signInLost(row, why) {
  const auth = { ...(row.auth || {}), oauth: { ...((row.auth || {}).oauth || {}), lost: true } };
  await sql`
    update org_mcp_servers set auth = ${JSON.stringify(auth)}::jsonb, status = 'needs_sign_in', problem = ${clip(why, 500)}, checked_at = now()
    where id = ${row.id}
  `.catch(() => {});
  forget();
}

/** The headers a request to `row` carries: its own, with variables filled, and its OAuth token. */
async function headersFor(row, secret, vars, opts) {
  const out = {};
  for (const [k, v] of Object.entries(secret.headers || {})) out[k] = fillHeaderVars(v, vars.values);
  const kind = (row.auth || {}).kind;
  if (kind === 'oauth') {
    const token = await accessToken(row, secret, opts);
    out.Authorization = `Bearer ${token}`;
  }
  return out;
}

/**
 * Runs `work(session, info)` against a server, and hands back what it returned.
 * Starts (or reuses) a session; when the server forgot the session, starts a
 * new one; when the server refuses an OAuth token, refreshes it once.
 * `opts`: { timeoutMs, fetch, allowPrivate } (the last two for probes).
 */
async function withServer(row, work, opts = {}) {
  const signal = AbortSignal.timeout(Math.max(1000, opts.timeoutMs || 60_000));
  let secret = openSecret(row.sealed);
  if (secret.unreadable) throw new McpError('Its key cannot be read any more: an admin enters it again on the MCP screen.');
  const vars = await orgVarsOf(row.org_id);
  const io = { signal, fetch: opts.fetch, allowPrivate: !!opts.allowPrivate };
  let refreshed = false;
  for (let attempt = 0; attempt < 3; attempt++) {
    const headers = await headersFor(row, secret, vars, io);
    const key = keyOf(row, headers);
    const hit = row.transport !== 'sse' ? sessions.get(key) : null;
    const resume = hit && Date.now() - hit.at < SESSION_MS ? hit : null;
    const transport = row.transport === 'auto' && row.info && ['http', 'sse'].includes(row.info.transport) ? row.info.transport : row.transport;
    let conn = null;
    try {
      conn = await connect(row.url, { headers, transport: transport === 'http' || transport === 'sse' ? transport : 'auto', resume, ...io });
      const out = await work(conn.session, conn.info);
      if (conn.session.transport === 'http' && conn.session.sessionId) {
        if (sessions.size > 200) sessions.clear();
        sessions.set(key, { sessionId: conn.session.sessionId, protocolVersion: conn.session.protocolVersion, info: conn.info, at: Date.now() });
      } else if (conn.session.transport === 'sse') await conn.session.close();
      return { out, info: conn.info, secrets: secretValues(secret, vars) };
    } catch (err) {
      if (conn && conn.session.transport === 'sse') await conn.session.close();
      sessions.delete(key);
      if (err.sessionGone && resume) continue;
      if (err.auth && err.status === 401 && (row.auth || {}).kind === 'oauth' && !refreshed && secret.refreshToken) {
        refreshed = true;
        secret = await refreshTokens(row, secret, io);
        continue;
      }
      throw err;
    }
  }
  throw new McpError('The server kept forgetting the session');
}

/* Everything secret a server's answer must not show: the organization's secret variables, the server's headers and tokens. */
function secretValues(secret, vars) {
  return [...(vars.secrets || []), ...Object.values(secret.headers || {}), secret.accessToken, secret.refreshToken, secret.clientSecret].filter((v) => typeof v === 'string' && v.length >= 6);
}

/** What went wrong, in words an admin can act on. */
function problemOf(err, row) {
  const kind = (row.auth || {}).kind || 'none';
  if (err && err.auth) {
    if (kind === 'oauth') return err.status === 403 ? 'The server refused this account: it may not have access to these tools.' : 'Signing in is needed again: choose Sign in.';
    if (kind === 'headers') return err.status === 403 ? 'The server refused the key in the headers (403).' : 'The server did not take the key in the headers (401). Check the header\'s name and value.';
    return 'The server asks to sign in. Choose "Sign in (OAuth)", or "Key in headers" if it takes an API key.';
  }
  const m = str(err && err.message) || 'It could not be reached.';
  if (/No answer from|within \d+ seconds|TimeoutError|aborted/i.test(m)) return 'The server did not answer in time.';
  return clip(m, 500);
}

/**
 * Connects to a server and reads its tools: kept on the row with what the
 * server said about itself, or the problem. Returns the server as shown.
 */
export async function refreshMcpServer(orgId, id, opts = {}) {
  const row = await rowById(orgId, id);
  if (!row) throw fail('Not found', 404);
  const kind = (row.auth || {}).kind;
  if (kind === 'oauth' && !openSecret(row.sealed).accessToken) {
    await sql`update org_mcp_servers set status = 'needs_sign_in', problem = ${'Not signed in yet: choose Sign in.'}, checked_at = now() where id = ${row.id}`;
    forget();
    return shown(await rowById(orgId, id));
  }
  try {
    const { out, info } = await withServer(row, async (session) => listTools(session), { timeoutMs: 30_000, ...opts });
    const tools = out.slice(0, MAX_SERVER_TOOLS).map(keptTool).filter((t) => t.name);
    await sql`
      update org_mcp_servers
      set tools = ${JSON.stringify(tools)}::jsonb, info = ${JSON.stringify(info)}::jsonb,
          status = 'ok', problem = null, checked_at = now()
      where id = ${row.id}
    `;
  } catch (err) {
    const lost = err && err.auth && kind === 'oauth' && err.status === 401;
    if (lost) await signInLost(row, problemOf(err, row));
    else {
      await sql`
        update org_mcp_servers set status = ${err && err.auth ? 'needs_sign_in' : 'error'}, problem = ${problemOf(err, row)}, checked_at = now()
        where id = ${row.id}
      `;
    }
  }
  forget();
  return shown(await rowById(orgId, id));
}

/**
 * Runs one of a server's tools: `{ result, server }`, where `result` is the
 * server's CallToolResult with every secret masked. `server` is its id, name
 * or slug. Throws with a message a person (or a model) can act on.
 */
export async function callMcpTool(orgId, server, tool, args, opts = {}) {
  const row = typeof server === 'object' && server && server.org_id ? server : await findMcpServer(orgId, server);
  if (row.enabled === false) throw fail(`${row.name} is switched off on the MCP screen.`, 409);
  const name = str(tool).trim();
  if (!name) throw fail('Which tool? Give its name.');
  const known = Array.isArray(row.tools) ? row.tools : [];
  /* By the server's own name, or the one a model knows it by. */
  const picked = known.find((t) => t.name === name) || known.find((t) => mcpToolName(row.slug, t.name) === name);
  const toolName = picked ? picked.name : name;
  const given = args === undefined || args === null ? {} : args;
  if (typeof given !== 'object' || Array.isArray(given)) throw fail('A tool\'s arguments are an object: { "name": value }.');
  try {
    const { out, secrets } = await withServer(row, (session) => callTool(session, toolName, given), opts);
    return { result: maskVarSecrets(out, secrets), server: shown(row), tool: toolName };
  } catch (err) {
    if (err && err.auth && err.status === 401 && (row.auth || {}).kind === 'oauth') await signInLost(row, problemOf(err, row));
    const why = err instanceof McpError || err.auth ? problemOf(err, row) : clip(err.message, 500);
    /* The server saying the call itself was wrong (no such tool, bad arguments) is the caller's to fix. */
    const callers = (err.status >= 400 && err.status < 500 && !err.auth) || err.rpcCode === -32602 || err.rpcCode === -32601;
    throw fail(`${row.name}: ${why}`, callers ? 400 : 502, { mcp: true });
  }
}

/* ─────────────────── OAuth ─────────────────── */

const SIGN_IN_MINUTES = 10;
const pkce = () => {
  const verifier = crypto.randomBytes(32).toString('base64url');
  return { verifier, challenge: crypto.createHash('sha256').update(verifier).digest('base64url') };
};

async function getJson(url, io) {
  const res = await safeFetch(url, { headers: { accept: 'application/json' }, timeoutMs: 10_000, maxBytes: 1048576, fetch: io.fetch, allowPrivate: io.allowPrivate });
  if (!res.ok) return null;
  try { return JSON.parse(await res.text()); } catch { return null; }
}

/** `resource_metadata="…"` (and `scope="…"`) from a WWW-Authenticate header. */
export function challengeParts(header) {
  const h = str(header);
  const pick = (k) => { const m = h.match(new RegExp(`${k}\\s*=\\s*"([^"]*)"`, 'i')) || h.match(new RegExp(`${k}\\s*=\\s*([^,\\s]+)`, 'i')); return m ? m[1] : ''; };
  return { resourceMetadata: pick('resource_metadata'), scope: pick('scope') };
}

/**
 * Where a server's sign-in happens (MCP authorization, 2025-06-18, with the
 * 2025-03-26 fallbacks): its protected-resource metadata names the
 * authorization server, whose metadata names the endpoints.
 */
export async function discoverOAuth(serverUrl, challenge, io = {}) {
  const u = new URL(serverUrl);
  const { resourceMetadata, scope } = challengeParts(challenge);
  const path = u.pathname.replace(/\/+$/, '');
  const prmUrls = [resourceMetadata, `${u.origin}/.well-known/oauth-protected-resource${path}`, `${u.origin}/.well-known/oauth-protected-resource`].filter(Boolean);
  let prm = null;
  for (const at of [...new Set(prmUrls)]) {
    try {
      const got = await getJson(at, io);
      if (got && Array.isArray(got.authorization_servers) && got.authorization_servers.length) { prm = got; break; }
    } catch { /* the next place */ }
  }
  const issuer = prm ? str(prm.authorization_servers[0]) : u.origin;
  let iu;
  try { iu = new URL(issuer); } catch { throw fail('The server named a sign-in server that is not an address.'); }
  const ipath = iu.pathname.replace(/\/+$/, '');
  const asUrls = ipath
    ? [`${iu.origin}/.well-known/oauth-authorization-server${ipath}`, `${iu.origin}/.well-known/openid-configuration${ipath}`, `${iu.origin}${ipath}/.well-known/openid-configuration`]
    : [`${iu.origin}/.well-known/oauth-authorization-server`, `${iu.origin}/.well-known/openid-configuration`];
  let meta = null;
  for (const at of asUrls) {
    try {
      const got = await getJson(at, io);
      if (got && got.authorization_endpoint && got.token_endpoint) { meta = got; break; }
    } catch { /* the next place */ }
  }
  if (!meta) {
    if (prm) throw fail('The server\'s sign-in server says nothing about where to sign in.');
    meta = { authorization_endpoint: `${iu.origin}/authorize`, token_endpoint: `${iu.origin}/token`, registration_endpoint: `${iu.origin}/register` };
  }
  const scopes = scope || (prm && Array.isArray(prm.scopes_supported) ? prm.scopes_supported.join(' ') : '');
  return {
    issuer: str(meta.issuer || issuer),
    authorizationEndpoint: str(meta.authorization_endpoint),
    tokenEndpoint: str(meta.token_endpoint),
    registrationEndpoint: str(meta.registration_endpoint || ''),
    resource: str((prm && prm.resource) || serverUrl),
    scope: scopes.slice(0, 500),
    tokenAuthMethods: Array.isArray(meta.token_endpoint_auth_methods_supported) ? meta.token_endpoint_auth_methods_supported.map(str) : [],
  };
}

/* The platform as a client of that sign-in server: registered by itself (RFC 7591) when the server lets it. */
async function register(found, redirectUri, io) {
  if (!found.registrationEndpoint) {
    throw fail('This server does not let apps register themselves. Ask its maker for a client ID (and secret) and put them under "Own OAuth client".');
  }
  const res = await safeFetch(found.registrationEndpoint, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify({
      client_name: '8Legs',
      redirect_uris: [redirectUri],
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: 'none',
      ...(found.scope ? { scope: found.scope } : {}),
    }),
    timeoutMs: 15_000, maxBytes: 1048576, fetch: io.fetch, allowPrivate: io.allowPrivate,
  });
  let got = null;
  try { got = JSON.parse(await res.text()); } catch { /* below */ }
  if (!res.ok || !got || !got.client_id) {
    throw fail(`The server would not register 8Legs as an app${got && (got.error_description || got.error) ? `: ${clip(got.error_description || got.error, 200)}` : ` (${res.status})`}.`);
  }
  return { clientId: str(got.client_id), clientSecret: got.client_secret ? str(got.client_secret) : '', tokenAuth: str(got.token_endpoint_auth_method || (got.client_secret ? 'client_secret_basic' : 'none')) };
}

/**
 * Starts the admin's sign-in to a server: `{ url }`, the server's sign-in
 * page. The browser holds a nonce cookie the callback must see again
 * (`cookie`), and the PKCE verifier waits sealed on the row.
 */
export async function startMcpSignIn({ orgId, id, userId, appUrl, signState, startNonce }, opts = {}) {
  const row = await rowById(orgId, id);
  if (!row) throw fail('Not found', 404);
  if ((row.auth || {}).kind !== 'oauth') throw fail('This server is not set to sign in with OAuth.');
  const io = { fetch: opts.fetch, allowPrivate: !!opts.allowPrivate };
  const redirectUri = `${appUrl}/api/org/mcp-oauth`;

  /* What the server says when asked without a token: where its sign-in is. */
  let challenge = '';
  try {
    const { session } = await connect(row.url, { transport: row.transport, signal: AbortSignal.timeout(15_000), ...io });
    await session.close();
  } catch (err) {
    if (err && err.auth) challenge = err.challenge || '';
  }
  const found = await discoverOAuth(row.url, challenge, io);
  const o = { ...((row.auth || {}).oauth || {}) };
  const secret = openSecret(row.sealed);
  if (secret.unreadable) for (const k of Object.keys(secret)) delete secret[k];
  if (!o.manualClient && (!o.clientId || o.redirectUri !== redirectUri || o.issuer !== found.issuer)) {
    const reg = await register(found, redirectUri, io);
    o.clientId = reg.clientId;
    o.tokenAuth = reg.tokenAuth;
    if (reg.clientSecret) secret.clientSecret = reg.clientSecret; else delete secret.clientSecret;
  }
  if (o.manualClient && !o.tokenAuth) o.tokenAuth = secret.clientSecret ? 'client_secret_post' : 'none';
  Object.assign(o, {
    issuer: found.issuer, authorizationEndpoint: found.authorizationEndpoint, tokenEndpoint: found.tokenEndpoint,
    resource: found.resource, redirectUri, offeredScope: found.scope,
  });
  const scope = o.askScope || found.scope;
  const { verifier, challenge: codeChallenge } = pkce();
  const nonce = startNonce();
  secret.pending = { verifier, nid: nonce.state.nid, exp: Date.now() + SIGN_IN_MINUTES * 60_000, by: userId || null };
  const auth = { ...(row.auth || {}), oauth: o };
  await sql`update org_mcp_servers set auth = ${JSON.stringify(auth)}::jsonb, sealed = ${encryptSecret(secret)} where id = ${row.id}`;
  const state = signState({ orgId, userId, serverId: row.id, ...nonce.state }, 'mcp-oauth');
  const target = new URL(found.authorizationEndpoint);
  target.searchParams.set('response_type', 'code');
  target.searchParams.set('client_id', o.clientId);
  target.searchParams.set('redirect_uri', redirectUri);
  target.searchParams.set('code_challenge', codeChallenge);
  target.searchParams.set('code_challenge_method', 'S256');
  target.searchParams.set('state', state);
  if (found.resource) target.searchParams.set('resource', found.resource);
  if (scope) target.searchParams.set('scope', scope);
  if (target.protocol !== 'https:' && !io.allowPrivate && !netGuardTesting.allowPrivate) throw fail('The server\'s sign-in page is not https, so 8Legs will not send anyone there.');
  return { url: target.toString(), cookie: nonce.cookie };
}

/* A token endpoint's answer, read whether it is JSON or a form. */
async function tokenAnswer(res) {
  const text = await res.text();
  try { return JSON.parse(text); } catch { return Object.fromEntries(new URLSearchParams(text)); }
}

async function askToken(o, secret, params, io) {
  const body = new URLSearchParams(params);
  const headers = { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' };
  if (o.tokenAuth === 'client_secret_basic' && secret.clientSecret) {
    headers.authorization = `Basic ${Buffer.from(`${encodeURIComponent(o.clientId)}:${encodeURIComponent(secret.clientSecret)}`).toString('base64')}`;
  } else {
    body.set('client_id', o.clientId);
    if (secret.clientSecret) body.set('client_secret', secret.clientSecret);
  }
  if (o.resource) body.set('resource', o.resource);
  const res = await safeFetch(o.tokenEndpoint, { method: 'POST', headers, body: body.toString(), timeoutMs: 15_000, maxBytes: 1048576, fetch: io.fetch, allowPrivate: io.allowPrivate });
  const got = await tokenAnswer(res);
  if (!res.ok || !got || !got.access_token) {
    throw Object.assign(fail(`The sign-in server refused${got && (got.error_description || got.error) ? `: ${clip(got.error_description || got.error, 200)}` : ` (${res.status})`}`), { oauthError: got && got.error });
  }
  return got;
}

function withTokens(o, secret, got) {
  const expiresIn = Number(got.expires_in);
  const next = { ...o, expiresAt: Number.isFinite(expiresIn) && expiresIn > 0 ? new Date(Date.now() + expiresIn * 1000).toISOString() : null };
  if (got.scope) next.grantedScope = clip(got.scope, 500);
  delete next.lost;
  const s = { ...secret, accessToken: str(got.access_token) };
  if (got.refresh_token) s.refreshToken = str(got.refresh_token);
  return { o: next, secret: s };
}

/**
 * The end of a sign-in (api/org/mcp-oauth.js): exchanges the code, keeps the
 * tokens sealed, and reads the server's tools. Returns the server's id.
 */
export async function finishMcpSignIn({ data, code, userName }, opts = {}) {
  const row = await rowById(data.orgId, String(data.serverId || ''));
  if (!row) throw fail('That MCP server is not there any more.');
  const secret = openSecret(row.sealed);
  const p = secret.pending;
  if (!p || p.nid !== data.nid || !p.exp || p.exp < Date.now()) throw fail('That sign-in is not the latest one for this server. Start it again on the MCP screen.');
  const o = { ...((row.auth || {}).oauth || {}) };
  const io = { fetch: opts.fetch, allowPrivate: !!opts.allowPrivate };
  const got = await askToken(o, secret, { grant_type: 'authorization_code', code: str(code), redirect_uri: o.redirectUri, code_verifier: p.verifier }, io);
  delete secret.pending;
  const next = withTokens(o, secret, got);
  next.o.signedInAt = new Date().toISOString();
  next.o.signedInByName = userName || null;
  const auth = { ...(row.auth || {}), oauth: next.o };
  await sql`
    update org_mcp_servers set auth = ${JSON.stringify(auth)}::jsonb, sealed = ${encryptSecret(next.secret)},
      status = 'new', problem = null, updated_at = now()
    where id = ${row.id}
  `;
  forget();
  await refreshMcpServer(data.orgId, row.id, opts);
  return row.id;
}

/** The token to send, refreshed first when it is about to expire. */
async function accessToken(row, secret, io) {
  if (!secret.accessToken) throw new McpError('Not signed in yet: an admin signs in to it on the MCP screen.', { auth: true, status: 401 });
  const o = (row.auth || {}).oauth || {};
  const soon = o.expiresAt && Date.parse(o.expiresAt) - Date.now() < 60_000;
  if (!soon || !secret.refreshToken) return secret.accessToken;
  const next = await refreshTokens(row, secret, io);
  return next.accessToken;
}

/** New tokens from the refresh token, kept on the row. Returns the new secret. */
async function refreshTokens(row, secret, io) {
  const o = (row.auth || {}).oauth || {};
  if (!secret.refreshToken || !o.tokenEndpoint) throw new McpError('Signing in is needed again.', { auth: true, status: 401 });
  let got;
  try {
    got = await askToken(o, secret, { grant_type: 'refresh_token', refresh_token: secret.refreshToken }, io);
  } catch (err) {
    if (err.oauthError === 'invalid_grant' || err.oauthError === 'invalid_client' || err.oauthError === 'unauthorized_client') {
      await signInLost(row, 'The sign-in has ended: choose Sign in again.');
      throw new McpError('The sign-in has ended: an admin signs in again on the MCP screen.', { auth: true, status: 401, lost: true });
    }
    throw err;
  }
  const next = withTokens(o, secret, got);
  const auth = { ...(row.auth || {}), oauth: next.o };
  await sql`update org_mcp_servers set auth = ${JSON.stringify(auth)}::jsonb, sealed = ${encryptSecret(next.secret)} where id = ${row.id}`;
  row.auth = auth;
  row.sealed = encryptSecret(next.secret);
  forget();
  return next.secret;
}

/** Signs out: the tokens are dropped (the server is asked for nothing). */
export async function signOutMcpServer(orgId, id) {
  const row = await rowById(orgId, id);
  if (!row) throw fail('Not found', 404);
  const secret = openSecret(row.sealed);
  delete secret.accessToken; delete secret.refreshToken; delete secret.pending;
  const o = { ...((row.auth || {}).oauth || {}) };
  delete o.signedInAt; delete o.signedInByName; delete o.expiresAt; delete o.grantedScope; delete o.lost;
  await sql`
    update org_mcp_servers set auth = ${JSON.stringify({ ...(row.auth || {}), oauth: o })}::jsonb, sealed = ${sealSecret(secret)},
      status = 'needs_sign_in', problem = ${'Signed out.'}, updated_at = now()
    where id = ${row.id}
  `;
  forget();
  return shown(await rowById(orgId, id));
}

/* ─────────────────── AI Agents ─────────────────── */

/**
 * agent.mcp as kept: `[{ server, off: [tool names] }]`, one entry a server.
 * A server picked gives the agent every tool it has but the ones in `off`,
 * so a tool the server adds later reaches it too.
 */
export function cleanAgentMcp(list) {
  const out = [];
  const seen = new Set();
  for (const p of Array.isArray(list) ? list : []) {
    const server = str(p && typeof p === 'object' ? p.server : p).trim();
    if (!ID.test(server) || seen.has(server)) continue;
    seen.add(server);
    const off = Array.isArray(p && p.off) ? [...new Set(p.off.map(str).filter((x) => x && x.length <= 128))].slice(0, MAX_SERVER_TOOLS) : [];
    out.push({ server, off });
    if (out.length >= MAX_MCP_SERVERS) break;
  }
  return out;
}

/**
 * The tools `agent` is given from its organization's servers (`servers`, as
 * listMcpServers shows them): `[{ name, description, schema, server,
 * serverName, tool }]`, in the order its servers were picked, none whose name
 * one of its own tools already has.
 */
export function mcpToolsFor(agent, servers) {
  const picks = cleanAgentMcp(agent && agent.mcp);
  if (!picks.length) return [];
  const taken = new Set((Array.isArray(agent.tools) ? agent.tools : []).map((t) => t && t.name).filter(Boolean));
  const out = [];
  for (const p of picks) {
    const s = (servers || []).find((x) => x.id === p.server);
    if (!s || s.enabled === false) continue;
    const off = new Set(p.off);
    for (const t of s.tools || []) {
      if (!t || off.has(t.name)) continue;
      const name = t.modelName || mcpToolName(s.slug, t.name);
      if (taken.has(name)) continue;
      taken.add(name);
      out.push({
        name,
        description: clip(`${t.description || t.title || t.name} (a tool of the ${s.name} MCP server)`, 1024),
        schema: t.inputSchema || { type: 'object', properties: {} },
        server: s.id,
        serverName: s.name,
        tool: t.name,
      });
      if (out.length >= MAX_AGENT_MCP_TOOLS) return out;
    }
  }
  return out;
}

/* Every turn asks; a server changed on its screen reaches the channels within this long. */
const CACHE_MS = 10_000;
const cache = new Map();
function forget() { cache.clear(); }

/** The servers of the organization `agentId` belongs to, as shown. */
async function serversForAgent(agentId) {
  const hit = cache.get(agentId);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit;
  const rows = await sql`
    select s.*, null as updated_by_name from org_mcp_servers s
    join agents a on a.org_id = s.org_id
    where a.id = ${agentId}
  `;
  const [org] = rows.length ? [{ org_id: rows[0].org_id }] : await sql`select org_id from agents where id = ${agentId}`;
  const got = { at: Date.now(), orgId: org ? org.org_id : null, servers: rows.map(shown) };
  if (cache.size > 500) cache.clear();
  cache.set(agentId, got);
  return got;
}

/**
 * The agent as a turn runs it: with `mcpTools`, the tools of the MCP servers
 * it picked. When they cannot be read, its other tools still work.
 */
export async function withMcpTools(agent, agentId) {
  if (!agent || !agentId || !Array.isArray(agent.mcp) || !agent.mcp.length) return agent;
  try {
    const { servers } = await serversForAgent(agentId);
    const list = mcpToolsFor(agent, servers);
    return list.length ? { ...agent, mcpTools: list } : agent;
  } catch (err) {
    console.warn('[mcp servers] could not read them:', err.message);
    return agent;
  }
}

/**
 * Runs one of the MCP tools an agent was given (an entry of agent.mcpTools)
 * with what the model asked: `{ text, failed }`. Never throws.
 */
export async function runAgentMcpTool(entry, inputs, { agentId, orgId = null, timeoutMs = AGENT_TOOL_MS } = {}, opts = {}) {
  try {
    const org = orgId || (await serversForAgent(agentId)).orgId;
    if (!org) return { text: 'This AI Agent belongs to no organization, so it has no MCP servers.', failed: true };
    const { result } = await callMcpTool(org, entry.server, entry.tool, inputs && typeof inputs === 'object' ? inputs : {}, { timeoutMs, ...opts });
    return { text: resultText(result), failed: !!result.isError };
  } catch (err) {
    return { text: `The ${entry.serverName || 'MCP'} tool ${entry.tool} could not run: ${err.message}`, failed: true, error: err.message };
  }
}

/** For probes: start every test with nothing remembered. */
export function forgetMcpSessions() {
  sessions.clear();
  forget();
}

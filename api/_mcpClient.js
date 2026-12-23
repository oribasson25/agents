/**
 * The platform as a client of someone else's MCP server: the other side of
 * what api/mcp.js is for Claude. An organization connects a server on the MCP
 * screen (api/_mcpServers.js); its AI Agents, automations, cron jobs and apps
 * then call that server's tools through here.
 *
 * Both ways a server is reached over HTTP:
 *   - Streamable HTTP (2025-03-26 on): every message is a POST to the one
 *     address; the answer is JSON, or a stream of Server-Sent Events that
 *     carries it. The server may give a session (Mcp-Session-Id), which is
 *     sent back with every later message.
 *   - HTTP+SSE (2024-11-05): a GET opens a stream whose first event names the
 *     address to POST messages to; the answers come back on the stream.
 * 'auto' tries Streamable HTTP first and falls back to HTTP+SSE when the POST
 * is refused with a 4xx that is not about signing in, as the specification
 * asks of clients.
 *
 * Every request goes through api/_netGuard.js (safeStream): the address must
 * be public, at every hop. A server on the person's own computer (stdio) is
 * not reachable from here.
 *
 * Nothing in this file knows about organizations or secrets: the headers to
 * send are given to it (api/_mcpServers.js builds them).
 */
import { safeStream } from './_netGuard.js';

export const PROTOCOL_VERSION = '2025-06-18';
const KNOWN_VERSIONS = new Set(['2025-06-18', '2025-03-26', '2024-11-05']);
const CLIENT = { name: '8Legs', version: '1.0.0' };
/* The most one answer may hold: a tool that returns a whole database is cut off. */
const MAX_ANSWER = 8 * 1048576;

/* Request ids, unique in this process: a session this process keeps (api/_mcpServers.js) may carry two calls at once. */
let rpcSeq = Math.floor(Math.random() * 1e6);
const nextRpcId = () => { rpcSeq = (rpcSeq + 1) % 2147483647; return rpcSeq; };

export class McpError extends Error {
  constructor(message, extra = {}) {
    super(message);
    this.name = 'McpError';
    Object.assign(this, extra);
  }
}

/** Text that fits in a sentence: one line, at most `n` characters. */
const snippet = (t, n = 240) => {
  const s = String(t || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
  return s.length > n ? `${s.slice(0, n)}…` : s;
};

/* ─────────────────── Server-Sent Events ─────────────────── */

/**
 * The events in a stream of bytes: `{ event, data, id }` each, with the
 * `data:` lines joined. Comments and retry lines are skipped.
 */
export async function* sseEvents(chunks) {
  const decoder = new TextDecoder();
  let buffer = '';
  let event = '';
  let data = [];
  let id = '';
  const flush = function* flushOne() {
    if (data.length || event) yield { event: event || 'message', data: data.join('\n'), id };
    event = '';
    data = [];
  };
  for await (const chunk of chunks) {
    buffer += decoder.decode(chunk, { stream: true });
    let at;
    while ((at = buffer.search(/\r\n|\r|\n/)) >= 0) {
      const line = buffer.slice(0, at);
      buffer = buffer.slice(at + (buffer[at] === '\r' && buffer[at + 1] === '\n' ? 2 : 1));
      if (line === '') { yield* flush(); continue; }
      if (line.startsWith(':')) continue;
      const colon = line.indexOf(':');
      const field = colon < 0 ? line : line.slice(0, colon);
      let value = colon < 0 ? '' : line.slice(colon + 1);
      if (value.startsWith(' ')) value = value.slice(1);
      if (field === 'event') event = value;
      else if (field === 'data') data.push(value);
      else if (field === 'id') id = value;
    }
  }
  buffer += decoder.decode();
  if (buffer.trim()) {
    for (const line of buffer.split(/\r\n|\r|\n/)) {
      if (line.startsWith('data:')) data.push(line.slice(5).replace(/^ /, ''));
      else if (line.startsWith('event:')) event = line.slice(6).trim();
    }
  }
  yield* flush();
}

/* What a refusal says about signing in: the WWW-Authenticate header, kept for discovery. */
function authError(status, headers, what) {
  const challenge = String((headers && headers['www-authenticate']) || '');
  return new McpError(status === 403
    ? `The server refused ${what} (403): the key or sign-in does not allow it.`
    : 'The server asks to sign in (401).', { status, auth: true, challenge });
}

async function refusal(res, what) {
  let body = '';
  try { body = await res.text(); } catch { /* nothing to say */ }
  let said = body;
  try { const j = JSON.parse(body); said = (j.error && (j.error.message || j.error)) || j.message || j.error_description || body; } catch { /* words */ }
  return new McpError(`The server answered ${res.status}${said ? `: ${snippet(typeof said === 'string' ? said : JSON.stringify(said))}` : ''}`, { status: res.status });
}

function rpcFailure(error) {
  const e = error && typeof error === 'object' ? error : {};
  return new McpError(snippet(e.message || 'The server could not do it', 600), { rpcCode: e.code, data: e.data });
}

/* ─────────────────── Streamable HTTP ─────────────────── */

class HttpSession {
  constructor(url, { headers, signal, fetch, allowPrivate, sessionId = '', protocolVersion = '' }) {
    this.url = url;
    this.headers = headers || {};
    this.signal = signal;
    this.fetch = fetch;
    this.allowPrivate = allowPrivate;
    this.sessionId = sessionId;
    this.protocolVersion = protocolVersion;
    this.transport = 'http';
  }

  head() {
    return {
      ...this.headers,
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      ...(this.protocolVersion ? { 'mcp-protocol-version': this.protocolVersion } : {}),
      ...(this.sessionId ? { 'mcp-session-id': this.sessionId } : {}),
    };
  }

  async post(message) {
    return safeStream(this.url, {
      method: 'POST', headers: this.head(), body: JSON.stringify(message), signal: this.signal,
      maxBytes: MAX_ANSWER, fetch: this.fetch, allowPrivate: this.allowPrivate,
    });
  }

  async request(method, params) {
    const id = nextRpcId();
    const res = await this.post({ jsonrpc: '2.0', id, method, ...(params ? { params } : {}) });
    if (res.status === 401 || res.status === 403) { res.close(); throw authError(res.status, res.headers, method); }
    if (res.status === 404 && this.sessionId) { res.close(); throw new McpError('The server forgot the session', { sessionGone: true, status: 404 }); }
    if (res.status < 200 || res.status >= 300) {
      const err = await refusal(res, method);
      /* An older server (HTTP+SSE) answers a POST to its address with one of these. */
      if (method === 'initialize' && [400, 404, 405].includes(res.status)) err.fallback = true;
      throw err;
    }
    const sid = res.headers['mcp-session-id'];
    if (sid && /^[\x21-\x7e]{1,512}$/.test(String(sid))) this.sessionId = String(sid);
    const type = String(res.headers['content-type'] || '').toLowerCase();
    if (type.includes('text/event-stream')) {
      try {
        for await (const ev of sseEvents(res.chunks())) {
          if (ev.event !== 'message' || !ev.data) continue;
          let msg;
          try { msg = JSON.parse(ev.data); } catch { continue; }
          for (const m of Array.isArray(msg) ? msg : [msg]) {
            if (m && m.id === id && ('result' in m || 'error' in m)) {
              if (m.error) throw rpcFailure(m.error);
              return m.result;
            }
          }
        }
      } finally { res.close(); }
      throw new McpError('The server closed the stream without answering');
    }
    const text = await res.text();
    let msg;
    try { msg = JSON.parse(text); } catch {
      const err = new McpError(`The server's answer is not MCP${text.trim() ? `: ${snippet(text, 160)}` : ''}`);
      if (method === 'initialize') err.fallback = true;
      throw err;
    }
    const m = Array.isArray(msg) ? msg.find((x) => x && x.id === id) : msg;
    if (!m || typeof m !== 'object') throw new McpError('The server answered something else');
    if (m.error) throw rpcFailure(m.error);
    if (!('result' in m)) throw new McpError('The server answered something else');
    return m.result;
  }

  async notify(method, params) {
    try {
      const res = await this.post({ jsonrpc: '2.0', method, ...(params ? { params } : {}) });
      res.close();
    } catch { /* a notification the server did not take is not the call's failure */ }
  }

  /** Ends the session on the server, without waiting long for it. */
  async close() {
    if (!this.sessionId) return;
    try {
      const res = await safeStream(this.url, {
        method: 'DELETE', headers: this.head(), signal: AbortSignal.timeout(3000),
        fetch: this.fetch, allowPrivate: this.allowPrivate,
      });
      res.close();
    } catch { /* it ends by itself */ }
  }
}

/* ─────────────────── HTTP+SSE (2024-11-05) ─────────────────── */

class SseSession {
  constructor(url, { headers, signal, fetch, allowPrivate }) {
    this.url = url;
    this.headers = headers || {};
    this.signal = signal;
    this.fetch = fetch;
    this.allowPrivate = allowPrivate;
    this.transport = 'sse';
    this.waiting = new Map();
  }

  async open() {
    const res = await safeStream(this.url, {
      method: 'GET', headers: { ...this.headers, accept: 'text/event-stream' }, signal: this.signal,
      maxBytes: MAX_ANSWER * 2, fetch: this.fetch, allowPrivate: this.allowPrivate,
    });
    if (res.status === 401 || res.status === 403) { res.close(); throw authError(res.status, res.headers, 'the connection'); }
    if (res.status < 200 || res.status >= 300) throw await refusal(res, 'the connection');
    if (!String(res.headers['content-type'] || '').toLowerCase().includes('text/event-stream')) {
      res.close();
      throw new McpError('The address does not answer as an MCP server: neither Streamable HTTP nor HTTP+SSE');
    }
    this.res = res;
    this.events = sseEvents(res.chunks())[Symbol.asyncIterator]();
    for (;;) {
      const { value, done } = await this.events.next();
      if (done) throw new McpError('The server closed the stream before saying where to send messages');
      if (value.event !== 'endpoint') continue;
      let endpoint;
      try { endpoint = new URL(value.data.trim(), res.url || this.url); } catch { throw new McpError('The server named an address that is not one'); }
      /* The headers carry the organization's key: they go only where the person pointed. */
      if (endpoint.origin !== new URL(this.url).origin) throw new McpError('The server sent messages to another site, so it was not used');
      this.endpoint = endpoint.toString();
      return;
    }
  }

  async next(id) {
    if (this.waiting.has(id)) { const m = this.waiting.get(id); this.waiting.delete(id); return m; }
    for (;;) {
      const { value, done } = await this.events.next();
      if (done) throw new McpError('The server closed the stream without answering');
      if (value.event !== 'message' || !value.data) continue;
      let msg;
      try { msg = JSON.parse(value.data); } catch { continue; }
      for (const m of Array.isArray(msg) ? msg : [msg]) {
        if (!m || m.id === undefined || !('result' in m || 'error' in m)) continue;
        if (m.id === id) return m;
        if (this.waiting.size < 50) this.waiting.set(m.id, m);
      }
    }
  }

  async send(message) {
    const res = await safeStream(this.endpoint, {
      method: 'POST', headers: { ...this.headers, 'content-type': 'application/json' }, body: JSON.stringify(message),
      signal: this.signal, maxBytes: 1048576, fetch: this.fetch, allowPrivate: this.allowPrivate,
    });
    if (res.status === 401 || res.status === 403) { res.close(); throw authError(res.status, res.headers, message.method); }
    if (res.status < 200 || res.status >= 300) throw await refusal(res, message.method);
    res.close();
  }

  async request(method, params) {
    const id = nextRpcId();
    await this.send({ jsonrpc: '2.0', id, method, ...(params ? { params } : {}) });
    const m = await this.next(id);
    if (m.error) throw rpcFailure(m.error);
    return m.result;
  }

  async notify(method, params) {
    try { await this.send({ jsonrpc: '2.0', method, ...(params ? { params } : {}) }); } catch { /* not the call's failure */ }
  }

  async close() {
    if (this.res) this.res.close();
  }
}

/* ─────────────────── connecting ─────────────────── */

const INIT = {
  protocolVersion: PROTOCOL_VERSION,
  capabilities: {},
  clientInfo: CLIENT,
};

/** What the server said about itself as the session started. */
function infoOf(init, transport) {
  const r = init && typeof init === 'object' ? init : {};
  const server = r.serverInfo && typeof r.serverInfo === 'object' ? r.serverInfo : {};
  return {
    transport,
    protocolVersion: KNOWN_VERSIONS.has(r.protocolVersion) ? r.protocolVersion : String(r.protocolVersion || PROTOCOL_VERSION).slice(0, 20),
    serverName: snippet(server.title || server.name || '', 120),
    serverVersion: snippet(server.version || '', 40),
    instructions: typeof r.instructions === 'string' ? r.instructions.slice(0, 4000) : '',
    tools: !!(r.capabilities && r.capabilities.tools),
  };
}

/**
 * A session with the server at `url`: `{ session, info }`, where `session`
 * has `request(method, params)`, `notify(method, params)` and `close()`.
 *
 *   headers     sent with every request (a key, or "Authorization: Bearer …")
 *   transport   'auto' (default), 'http' or 'sse'
 *   resume      { sessionId, protocolVersion } of a Streamable HTTP session
 *               this process started earlier, to skip initialize
 *   signal      bounds everything, the session's later requests too
 *   fetch, allowPrivate   for probes (api/_netGuard.js)
 *
 * Throws McpError: `.auth` when the server wants a sign-in (with
 * `.challenge`, its WWW-Authenticate header), `.status` for an HTTP refusal.
 */
export async function connect(url, { headers = {}, transport = 'auto', resume = null, signal, fetch, allowPrivate = false } = {}) {
  const opts = { headers, signal, fetch, allowPrivate };
  if (transport !== 'sse') {
    if (resume && resume.sessionId) {
      const session = new HttpSession(url, { ...opts, sessionId: resume.sessionId, protocolVersion: resume.protocolVersion });
      return { session, info: resume.info || infoOf({ protocolVersion: resume.protocolVersion }, 'http'), resumed: true };
    }
    const session = new HttpSession(url, opts);
    try {
      const init = await session.request('initialize', INIT);
      const info = infoOf(init, 'http');
      session.protocolVersion = info.protocolVersion;
      await session.notify('notifications/initialized');
      return { session, info };
    } catch (err) {
      if (transport === 'http' || !err.fallback) throw err;
    }
  }
  const session = new SseSession(url, opts);
  try {
    await session.open();
    const init = await session.request('initialize', INIT);
    const info = infoOf(init, 'sse');
    await session.notify('notifications/initialized');
    return { session, info };
  } catch (err) {
    await session.close();
    throw err;
  }
}

/** Every tool the server has (tools/list, page after page). */
export async function listTools(session, { pages = 20 } = {}) {
  const out = [];
  let cursor;
  for (let i = 0; i < pages; i++) {
    const r = await session.request('tools/list', cursor ? { cursor } : {});
    for (const t of (r && Array.isArray(r.tools) ? r.tools : [])) if (t && typeof t.name === 'string' && t.name) out.push(t);
    cursor = r && typeof r.nextCursor === 'string' && r.nextCursor ? r.nextCursor : null;
    if (!cursor) break;
  }
  return out;
}

/** One tool's answer (a CallToolResult): `{ content, structuredContent, isError }`. */
export async function callTool(session, name, args) {
  const r = await session.request('tools/call', { name, arguments: args && typeof args === 'object' && !Array.isArray(args) ? args : {} });
  return r && typeof r === 'object' ? r : { content: [] };
}

/* ─────────────────── answers ─────────────────── */

const kb = (n) => `${Math.max(1, Math.round(n / 1024))} KB`;

/**
 * A tool's answer as words a model reads: its text parts, the text of the
 * resources it embedded, a line for each picture, sound or link, and its
 * structured result when it gave nothing else. Cut at `max` characters.
 */
export function resultText(result, max = 20000) {
  const r = result && typeof result === 'object' ? result : {};
  const parts = [];
  for (const c of Array.isArray(r.content) ? r.content : []) {
    if (!c || typeof c !== 'object') continue;
    if (c.type === 'text') parts.push(String(c.text ?? ''));
    else if (c.type === 'image' || c.type === 'audio') parts.push(`[${c.type}: ${c.mimeType || 'unknown type'}, ${kb(String(c.data || '').length * 0.75)}]`);
    else if (c.type === 'resource' && c.resource) {
      const res = c.resource;
      if (typeof res.text === 'string') parts.push(`${res.uri ? `[${res.uri}]\n` : ''}${res.text}`);
      else parts.push(`[file: ${res.uri || ''} ${res.mimeType || ''}, ${kb(String(res.blob || '').length * 0.75)}]`.replace(/\s+,/, ','));
    } else if (c.type === 'resource_link') parts.push(`[link: ${c.name || c.title || ''} ${c.uri || ''}]`.replace(/\s+\]/, ']'));
  }
  if (!parts.some((p) => p.trim()) && r.structuredContent !== undefined) parts.push(JSON.stringify(r.structuredContent));
  const text = parts.join('\n').trim() || (r.isError ? 'The tool failed and said nothing.' : 'Done. The tool said nothing back.');
  return text.length > max ? `${text.slice(0, max)}\n… (cut: the answer was ${text.length} characters)` : text;
}

/**
 * The same answer for a program (an automation step, a cron job's script):
 * `{ text, data, isError, content }`. `data` is the structured result, or the
 * text read as JSON when it is JSON, else null. Pictures and files keep their
 * base64 only up to `maxBlob` characters each.
 */
export function resultData(result, { maxBlob = 200000 } = {}) {
  const r = result && typeof result === 'object' ? result : {};
  const text = resultText(r, 200000);
  let data = r.structuredContent !== undefined ? r.structuredContent : null;
  if (data === null) {
    const words = (Array.isArray(r.content) ? r.content : []).filter((c) => c && c.type === 'text').map((c) => String(c.text ?? '')).join('\n').trim();
    if (/^[[{]/.test(words)) { try { data = JSON.parse(words); } catch { /* words */ } }
  }
  const content = (Array.isArray(r.content) ? r.content : []).slice(0, 50).map((c) => {
    if (!c || typeof c !== 'object') return c;
    if ((c.type === 'image' || c.type === 'audio') && typeof c.data === 'string' && c.data.length > maxBlob) return { ...c, data: null, cut: true };
    if (c.type === 'resource' && c.resource && typeof c.resource.blob === 'string' && c.resource.blob.length > maxBlob) return { ...c, resource: { ...c.resource, blob: null, cut: true } };
    return c;
  });
  return { text, data, isError: !!r.isError, content };
}

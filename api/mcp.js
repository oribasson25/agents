import { mcpCaller, originOf } from './_mcpAuth.js';
import { rateLimit } from './_throttle.js';
import { platformApi } from './_mcpDispatch.js';
import { toolContext, toolByName, listedTools, ToolError } from './_mcpTools.js';
import { SERVER_INSTRUCTIONS, GUIDES } from './_mcpGuide.js';
import { SECTIONS as MANUAL } from '../manual/index.js';

/**
 * The MCP server: https://<host>/mcp (rewritten here by vercel.json).
 *
 * Streamable HTTP, stateless. A client POSTs JSON-RPC and gets JSON back;
 * there is no session and no event stream, so every request stands alone and
 * any function instance can answer it — which is what a serverless function
 * needs. GET answers 405, which the protocol reads as "this server offers no
 * stream". Nothing here pushes to the client, so nothing is lost.
 *
 * Every request carries a bearer token (api/_mcpAuth.js): a personal access
 * token from Settings, or an OAuth token a client got by sending its person
 * through /oauth/authorize. Without one the answer is 401 with the address of
 * the protected-resource document, which is how a client finds out where to
 * sign in.
 */

export const SUPPORTED_VERSIONS = ['2025-06-18', '2025-03-26', '2024-11-05'];
const SERVER_INFO = { name: '8legs', title: '8Legs', version: '1.0.0' };
const MAX_BATCH = 20;

const RESOURCES = Object.entries(GUIDES).map(([topic, g]) => ({
  uri: `8legs://guide/${topic}`,
  name: `guide-${topic}`,
  title: g.title,
  description: `How to build on 8Legs: ${g.title.toLowerCase()}`,
  mimeType: 'text/markdown',
})).concat(MANUAL.map((s) => ({
  /* The Documentation screen's manual, a screen at a time: read through
     how_to_in_the_app, so the buttons are in the person's own language. */
  uri: `8legs://manual/${s.id}`,
  name: `manual-${s.id}`,
  title: `Manual: ${s.title}`,
  description: `How to do it by hand in 8Legs: ${s.title}`,
  mimeType: 'text/markdown',
})));

function cors(res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, GET, DELETE, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type, Accept, Mcp-Protocol-Version, Mcp-Session-Id, Last-Event-ID');
  res.setHeader('Access-Control-Expose-Headers', 'WWW-Authenticate, Mcp-Session-Id');
}

const rpcError = (id, code, message, data) => ({ jsonrpc: '2.0', id: id ?? null, error: { code, message, ...(data ? { data } : {}) } });
const rpcResult = (id, result) => ({ jsonrpc: '2.0', id, result });

export default async function handler(req, res) {
  cors(res);
  if (req.method === 'OPTIONS') return res.status(204).end();
  if (req.method === 'GET') {
    /* A client opening a stream is told there is none; a person who pasted
       the address into a browser is told what it is. */
    if (/text\/event-stream/i.test(String(req.headers.accept || ''))) {
      res.setHeader('Allow', 'POST');
      return res.status(405).end();
    }
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    return res.status(200).send(`This is the 8Legs MCP server.\n\nAdd ${originOf(req)}/mcp to Claude (Settings → Connectors → Add custom connector), ChatGPT, Cursor or any MCP client.\nIn 8Legs: Settings → Connect an AI.\n`);
  }
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).end();
  }

  const caller = await mcpCaller(req).catch((err) => {
    console.error('[mcp] could not check the token:', err.message);
    return { status: 503, error: 'temporarily_unavailable', message: 'Could not check the token. Try again.' };
  });
  if (!caller || caller.error) {
    const metadata = `${originOf(req)}/.well-known/oauth-protected-resource/mcp`;
    const status = caller ? caller.status : 401;
    if (status === 401 || status === 403) {
      res.setHeader('WWW-Authenticate', `Bearer resource_metadata="${metadata}"${caller ? `, error="${caller.error}"` : ''}`);
    }
    return res.status(status).json(rpcError(null, -32001, caller ? caller.message : 'Sign in: send an 8Legs token as "Authorization: Bearer …", or connect through OAuth.'));
  }

  /* A brake per connection: a model in a loop, or a leaked token, cannot
     hammer the platform (each call may run tools and spend model credit). */
  if (!(await rateLimit(`mcp:${caller.tokenId}`, 240, 60, { failOpen: true }))) {
    res.setHeader('Retry-After', '60');
    return res.status(429).json(rpcError(null, -32000, 'Too many requests on this connection. Wait a minute.'));
  }

  let body = req.body;
  if (typeof body === 'string' || Buffer.isBuffer(body)) {
    try { body = JSON.parse(String(body)); } catch { return res.status(400).json(rpcError(null, -32700, 'Parse error')); }
  }
  const batch = Array.isArray(body);
  const messages = batch ? body : [body];
  if (!messages.length || messages.some(m => !m || typeof m !== 'object')) {
    return res.status(400).json(rpcError(null, -32600, 'Invalid Request'));
  }
  /* One function run answers the whole batch, inside its time limit. */
  if (messages.length > MAX_BATCH) return res.status(400).json(rpcError(null, -32600, `At most ${MAX_BATCH} messages in one batch.`));

  const ctx = toolContext({ api: platformApi({ userId: caller.userId, req }), user: { userId: caller.userId, username: caller.username, viaToken: true }, req });
  const answers = [];
  for (const m of messages) {
    /* Notifications and the client's own responses are taken and not answered. */
    if (m.id === undefined || m.id === null || typeof m.method !== 'string') continue;
    answers.push(await answer(m, ctx, caller));
  }
  if (!answers.length) return res.status(202).end();
  res.setHeader('Content-Type', 'application/json');
  return res.status(200).json(batch ? answers : answers[0]);
}

/** One request, one response. */
export async function answer(m, ctx, caller) {
  const { id, method } = m;
  const params = m.params && typeof m.params === 'object' ? m.params : {};
  try {
    switch (method) {
      case 'initialize': {
        const asked = String(params.protocolVersion || '');
        return rpcResult(id, {
          protocolVersion: SUPPORTED_VERSIONS.includes(asked) ? asked : SUPPORTED_VERSIONS[0],
          capabilities: { tools: { listChanged: false }, resources: { listChanged: false } },
          serverInfo: SERVER_INFO,
          instructions: SERVER_INSTRUCTIONS + (caller.canWrite ? '' : '\n\nThis connection was approved as READ ONLY: you can look at everything, but change and run nothing.'),
        });
      }
      case 'ping':
        return rpcResult(id, {});
      case 'tools/list':
        return rpcResult(id, { tools: listedTools({ canWrite: caller.canWrite }) });
      case 'tools/call':
        return rpcResult(id, await callTool(params, ctx, caller));
      case 'resources/list':
        return rpcResult(id, { resources: RESOURCES });
      case 'resources/templates/list':
        return rpcResult(id, { resourceTemplates: [] });
      case 'resources/read': {
        const r = RESOURCES.find(x => x.uri === params.uri);
        if (!r) return rpcError(id, -32002, 'Resource not found', { uri: params.uri });
        const key = r.uri.split('/').pop();
        const text = r.uri.startsWith('8legs://manual/')
          ? await toolByName.get('how_to_in_the_app').run(ctx, { section: key })
          : GUIDES[key].text;
        return rpcResult(id, { contents: [{ uri: r.uri, mimeType: r.mimeType, text }] });
      }
      case 'prompts/list':
        return rpcResult(id, { prompts: [] });
      case 'logging/setLevel':
        return rpcResult(id, {});
      default:
        return rpcError(id, -32601, `Method not found: ${method}`);
    }
  } catch (err) {
    console.error(`[mcp] ${method} failed:`, err.message);
    return rpcError(id, -32603, 'Internal error');
  }
}

/**
 * A tool call. A tool that fails answers with isError and its reason, so the
 * model reads what went wrong and can fix its call; only an unknown tool or
 * malformed arguments are protocol errors.
 */
async function callTool(params, ctx, caller) {
  const tool = toolByName.get(params.name);
  if (!tool) return { content: [{ type: 'text', text: `Unknown tool: ${params.name}` }], isError: true };
  if (!tool.readOnly && !caller.canWrite) {
    return { content: [{ type: 'text', text: 'This connection was approved as read only, so it cannot change or run anything. Reconnect and choose "Read and change" to allow it.' }], isError: true };
  }
  const args = params.arguments && typeof params.arguments === 'object' && !Array.isArray(params.arguments) ? params.arguments : {};
  for (const key of tool.inputSchema.required || []) {
    if (args[key] === undefined || args[key] === null || args[key] === '') {
      return { content: [{ type: 'text', text: `${tool.name} needs ${key}.` }], isError: true };
    }
  }
  try {
    const out = await tool.run(ctx, args);
    return { content: [{ type: 'text', text: typeof out === 'string' ? out : JSON.stringify(out, null, 1) }] };
  } catch (err) {
    if (!(err instanceof ToolError)) console.error(`[mcp] ${tool.name} failed:`, err && err.stack || err);
    const text = err instanceof ToolError ? err.message : `${tool.name} failed: ${err && err.message ? err.message : 'something went wrong'}. Check get_recent_errors, or try again.`;
    return { content: [{ type: 'text', text }], isError: true };
  }
}

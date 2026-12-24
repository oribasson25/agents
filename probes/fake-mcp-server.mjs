/**
 * An MCP server for the probes, on localhost: Streamable HTTP at /mcp (JSON
 * answers), /mcp-sse (answers as an event stream that stays open), the older
 * HTTP+SSE at /sse, and an OAuth-protected /secure with its metadata, sign-in
 * and token endpoints. `log` keeps every request it saw.
 */
import http from 'node:http';

const TOOLS = [
  { name: 'echo', description: 'Says back what it is given', inputSchema: { $schema: 'http://json-schema.org/draft-07/schema#', type: 'object', properties: { text: { type: 'string', description: 'What to say' } }, required: ['text'] } },
  { name: 'add', description: 'Adds two numbers', inputSchema: { type: 'object', properties: { a: { type: 'number' }, b: { type: 'number' } }, required: ['a', 'b'] }, annotations: { readOnlyHint: true } },
  { name: 'fail', description: 'Always fails', inputSchema: { type: 'object', properties: {} } },
  { name: 'whoami', description: 'Says which key it was given', inputSchema: { type: 'object', properties: {} } },
];

export function startFakeMcp({ key = 'sekret-key-123', token = 'access-token-abc' } = {}) {
  const log = [];
  const sessions = new Set();
  const sseClients = new Map();
  const refreshes = { n: 0 };
  let base = '';

  function answer(msg, auth) {
    const { id, method, params } = msg;
    if (method === 'initialize') return { jsonrpc: '2.0', id, result: { protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'fake', version: '1.2.3' }, instructions: 'Use echo to test.' } };
    if (method === 'tools/list') {
      if (!params || !params.cursor) return { jsonrpc: '2.0', id, result: { tools: TOOLS.slice(0, 2), nextCursor: 'page2' } };
      return { jsonrpc: '2.0', id, result: { tools: TOOLS.slice(2) } };
    }
    if (method === 'tools/call') {
      const a = params.arguments || {};
      if (params.name === 'echo') return { jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: `echo: ${a.text}` }] } };
      if (params.name === 'add') return { jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: JSON.stringify({ sum: a.a + a.b }) }], structuredContent: { sum: a.a + a.b } } };
      if (params.name === 'fail') return { jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: 'it broke' }], isError: true } };
      if (params.name === 'whoami') return { jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: `you sent ${auth}` }] } };
      return { jsonrpc: '2.0', id, error: { code: -32602, message: `Unknown tool: ${params.name}` } };
    }
    return { jsonrpc: '2.0', id, error: { code: -32601, message: 'Method not found' } };
  }

  const read = (req) => new Promise((resolve) => { let b = ''; req.on('data', (c) => { b += c; }); req.on('end', () => resolve(b)); });

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, base);
    const body = await read(req);
    log.push({ method: req.method, path: url.pathname, headers: req.headers, body });
    const json = (status, v, h = {}) => { res.writeHead(status, { 'content-type': 'application/json', ...h }); res.end(JSON.stringify(v)); };

    /* OAuth */
    if (url.pathname === '/.well-known/oauth-protected-resource/secure') return json(200, { resource: `${base}/secure`, authorization_servers: [`${base}/auth`], scopes_supported: ['read', 'write'] });
    if (url.pathname === '/.well-known/oauth-authorization-server/auth') return json(200, { issuer: `${base}/auth`, authorization_endpoint: `${base}/auth/authorize`, token_endpoint: `${base}/auth/token`, registration_endpoint: `${base}/auth/register`, code_challenge_methods_supported: ['S256'] });
    if (url.pathname === '/auth/register') { const r = JSON.parse(body || '{}'); return json(201, { client_id: 'client-xyz', redirect_uris: r.redirect_uris, token_endpoint_auth_method: 'none' }); }
    if (url.pathname === '/auth/token') {
      const p = new URLSearchParams(body);
      if (p.get('grant_type') === 'authorization_code' && p.get('code') === 'good-code' && p.get('code_verifier')) return json(200, { access_token: token, refresh_token: 'refresh-1', expires_in: 3600, token_type: 'Bearer', scope: 'read write' });
      if (p.get('grant_type') === 'refresh_token' && p.get('refresh_token') === 'refresh-1') { refreshes.n++; return json(200, { access_token: `${token}-2`, refresh_token: 'refresh-1', expires_in: 3600 }); }
      return json(400, { error: 'invalid_grant' });
    }

    /* Streamable HTTP */
    if (url.pathname === '/mcp' || url.pathname === '/mcp-sse' || url.pathname === '/secure' || url.pathname === '/keyed') {
      if (url.pathname === '/secure') {
        const auth = req.headers.authorization || '';
        if (auth !== `Bearer ${token}` && auth !== `Bearer ${token}-2`) {
          res.writeHead(401, { 'www-authenticate': `Bearer resource_metadata="${base}/.well-known/oauth-protected-resource/secure"` });
          return res.end();
        }
      }
      if (url.pathname === '/keyed' && req.headers['x-api-key'] !== key) { res.writeHead(401); return res.end('bad key'); }
      if (req.method === 'DELETE') { sessions.delete(req.headers['mcp-session-id']); res.writeHead(200); return res.end(); }
      if (req.method !== 'POST') { res.writeHead(405); return res.end(); }
      const msg = JSON.parse(body);
      if (!msg.id && msg.method) { res.writeHead(202); return res.end(); }
      const sid = req.headers['mcp-session-id'];
      if (msg.method !== 'initialize' && sid && !sessions.has(sid)) { res.writeHead(404); return res.end(); }
      const out = answer(msg, req.headers['x-api-key'] || req.headers.authorization || '');
      const head = {};
      if (msg.method === 'initialize') { const s = `s-${Math.random().toString(36).slice(2)}`; sessions.add(s); head['mcp-session-id'] = s; }
      if (url.pathname === '/mcp-sse') {
        res.writeHead(200, { 'content-type': 'text/event-stream', ...head });
        res.write(': hello\n\n');
        res.write(`event: message\ndata: ${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/progress', params: {} })}\n\n`);
        res.write(`event: message\ndata: ${JSON.stringify(out)}\n\n`);
        return;   /* the stream stays open: the client must not wait for its end */
      }
      return json(200, out, head);
    }

    /* HTTP+SSE (2024-11-05) */
    if (url.pathname === '/sse' && req.method === 'GET') {
      const id = Math.random().toString(36).slice(2);
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write(`event: endpoint\ndata: /messages?sessionId=${id}\n\n`);
      sseClients.set(id, res);
      return;
    }
    if (url.pathname === '/sse' && req.method === 'POST') { res.writeHead(405); return res.end(); }
    if (url.pathname === '/messages') {
      const stream = sseClients.get(url.searchParams.get('sessionId'));
      if (!stream) { res.writeHead(404); return res.end(); }
      const msg = JSON.parse(body);
      res.writeHead(202); res.end('Accepted');
      if (msg.id !== undefined) stream.write(`event: message\ndata: ${JSON.stringify(answer(msg, ''))}\n\n`);
      return;
    }
    res.writeHead(404); res.end('not here');
  });

  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      base = `http://127.0.0.1:${server.address().port}`;
      resolve({
        base, log, sessions, refreshes,
        close: () => new Promise((r) => { for (const s of sseClients.values()) s.end(); server.closeAllConnections(); server.close(() => r()); }),
      });
    });
  });
}

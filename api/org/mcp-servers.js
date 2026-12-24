import { requireSession } from '../_auth.js';
import { member, isOrgAdmin, canCreate } from '../_access.js';
import { appBaseUrl } from '../_gmail.js';
import { signState, startNonce } from '../_connections.js';
import { resultData } from '../_mcpClient.js';
import {
  listMcpServers, saveMcpServer, deleteMcpServer, refreshMcpServer, callMcpTool,
  startMcpSignIn, signOutMcpServer,
} from '../_mcpServers.js';

/**
 * The organization's MCP servers (api/_mcpServers.js), on the MCP screen.
 *
 * Every member reads them, so they know what their AI Agents and automations
 * can use: names, addresses, tools, and how each signs in, never its secrets.
 * The organization's admin adds, changes, signs in to and removes them. Its
 * admin and org-wide editors (who can give a server to any AI Agent anyway)
 * may try a tool from the screen.
 *
 *   GET                                   → { servers, canEdit, canTry }
 *   PUT { server }                        → { server }   creates (no id) or changes it, then reads its tools
 *   DELETE ?id=<id>                       → { ok: true }
 *   POST { op: 'refresh', id }            → { server }   connects again and reads its tools
 *   POST { op: 'call', id, tool, arguments } → { result: { text, data, isError, content } }
 *   POST { op: 'sign_in', id }            → { url }      the server's sign-in page (OAuth); sets a nonce cookie
 *   POST { op: 'sign_out', id }           → { server }
 */
export default async function handler(req, res) {
  const user = await requireSession(req, res);
  if (!user) return;
  const me = await member(user);
  if (!me || !me.orgId) return res.status(401).json({ error: 'unauthorized' });
  const canEdit = isOrgAdmin(me) || me.isPlatformAdmin;
  const canTry = canEdit || canCreate(me);
  const body = req.body || {};

  try {
    if (req.method === 'GET') {
      return res.json({ servers: await listMcpServers(me.orgId), canEdit, canTry });
    }
    if (req.method === 'POST' && body.op === 'call') {
      if (!canTry) return res.status(403).json({ error: 'Only the organization\'s admin and its editors can try its MCP tools here.' });
      const { result, tool } = await callMcpTool(me.orgId, String(body.id || body.server || ''), body.tool, body.arguments ?? {}, { timeoutMs: 55_000 });
      return res.json({ tool, result: resultData(result) });
    }
    if (!canEdit) return res.status(403).json({ error: 'Only the organization\'s admin can change its MCP servers.' });
    if (req.method === 'PUT') {
      const saved = await saveMcpServer(me.orgId, body.server, me.userId);
      const server = saved.enabled && saved.auth !== 'oauth' ? await refreshMcpServer(me.orgId, saved.id) : saved;
      return res.json({ server });
    }
    if (req.method === 'DELETE') {
      await deleteMcpServer(me.orgId, String((req.query && req.query.id) || ''));
      return res.json({ ok: true });
    }
    if (req.method === 'POST' && body.op === 'refresh') {
      return res.json({ server: await refreshMcpServer(me.orgId, String(body.id || '')) });
    }
    if (req.method === 'POST' && body.op === 'sign_in') {
      const { url, cookie } = await startMcpSignIn({
        orgId: me.orgId, id: String(body.id || ''), userId: me.userId, appUrl: appBaseUrl(req), signState, startNonce,
      });
      res.setHeader('Set-Cookie', cookie);
      res.setHeader('Cache-Control', 'no-store');
      return res.json({ url });
    }
    if (req.method === 'POST' && body.op === 'sign_out') {
      return res.json({ server: await signOutMcpServer(me.orgId, String(body.id || '')) });
    }
    return res.status(405).end();
  } catch (err) {
    if (err.status) return res.status(err.status).json({ error: err.message });
    console.error('[org mcp servers] error:', err.message);
    return res.status(500).json({ error: 'Something went wrong. Please try again.' });
  }
}

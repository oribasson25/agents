import { appBaseUrl } from '../_gmail.js';
import { logError } from '../_errorLog.js';
import { member, isOrgAdmin } from '../_access.js';
import { readState, nonceMatches, clearNonce } from '../_connections.js';
import { finishMcpSignIn } from '../_mcpServers.js';

/**
 * Where an MCP server's sign-in page sends the browser back (api/_mcpServers.js
 * startMcpSignIn). Whatever happens, the admin lands back on the MCP screen,
 * signed in or told why not.
 *
 * The state must be one this platform signed in the last ten minutes, the
 * browser must hold the nonce cookie the start left (so a sign-in link someone
 * else started cannot put their account behind this organization's tools),
 * the server must still be waiting for this very sign-in, and whoever started
 * it must still be the organization's admin.
 */
export default async function handler(req, res) {
  const appUrl = appBaseUrl(req);
  const back = (params) => res.redirect(302, `${appUrl}/app?${new URLSearchParams(params).toString()}`);
  try {
    const { code, state, error, error_description: detail } = req.query || {};
    const data = readState(state, 'mcp-oauth');
    if (data) res.setHeader('Set-Cookie', clearNonce(data));
    if (error) return back({ mcp_error: String(detail || error).slice(0, 300) });
    if (!data) return back({ mcp_error: 'The sign-in took too long or did not start here. Try again.' });
    if (!nonceMatches(req, data)) return back({ mcp_error: 'The sign-in did not start in this browser. Start it again on the MCP screen.' });
    if (!code) return back({ mcp_error: 'The sign-in page sent no code back.' });
    const me = await member({ userId: data.userId });
    if (!me || (!me.isPlatformAdmin && (me.orgId !== data.orgId || !isOrgAdmin(me)))) {
      return back({ mcp_error: 'Only the organization\'s admin signs in to its MCP servers.' });
    }
    const id = await finishMcpSignIn({ data, code: String(code), userName: me.username });
    return back({ mcp: 'ok', server: id });
  } catch (err) {
    await logError({ source: 'mcp', message: err.message, context: { step: 'mcp_oauth_callback' } }).catch(() => {});
    return back({ mcp_error: String(err.message || 'The sign-in did not work.').slice(0, 300) });
  }
}

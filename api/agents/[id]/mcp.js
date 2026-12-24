import { requireSession } from '../../_auth.js';
import { accessTo, allows } from '../../_access.js';
import { logError } from '../../_errorLog.js';
import { listMcpServers, mcpToolsFor, runAgentMcpTool } from '../../_mcpServers.js';

/**
 * The test chat's way into an AI Agent's MCP tools (api/_mcpServers.js).
 *
 * The browser runs its own tool loop on the draft it is testing, whose picked
 * servers (`mcp`, as agent.mcp keeps them) may differ from the stored ones.
 * Both answers come from the same functions the widget, WhatsApp and calls
 * use, so the test chat cannot drift from them: the servers are only ever the
 * agent's organization's.
 *
 *   POST { op: 'tools', mcp }          → { tools }   as the model is given them
 *   POST { tool, inputs, mcp }         → { result, failed }
 *
 * Seeing the tools takes view access to the agent; running one takes edit
 * access (it acts on the organization's accounts, as a real conversation would).
 */
export default async function handler(req, res) {
  const user = await requireSession(req, res);
  if (!user) return;
  if (req.method !== 'POST') return res.status(405).end();

  const { id } = req.query;
  const { op, tool, inputs, mcp } = req.body || {};
  const { level, item } = await accessTo(user, 'agent', id);
  if (!allows(level, 'view') || !item) return res.status(404).json({ error: 'Agent not found' });

  try {
    const servers = await listMcpServers(item.org_id);
    const list = mcpToolsFor({ mcp: Array.isArray(mcp) ? mcp : [], tools: [] }, servers);
    if (op === 'tools') {
      return res.json({ tools: list.map((t) => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.schema } })) });
    }
    if (!tool) return res.status(400).json({ error: 'tool is required' });
    const entry = list.find((t) => t.name === tool);
    if (!entry) return res.json({ result: `Unknown tool: ${String(tool).slice(0, 80)}`, failed: true });
    if (!allows(level, 'edit')) {
      return res.json({ result: 'You can only view this AI Agent, so its test chat cannot run its MCP tools.', failed: true, code: 'READ_ONLY' });
    }
    const out = await runAgentMcpTool(entry, inputs, { orgId: item.org_id });
    if (out.error) await logError({ agentId: id, source: 'tool', message: out.text, context: { tool: entry.name, test: true } }).catch(() => {});
    return res.json({ result: out.text, failed: !!out.failed });
  } catch (err) {
    console.error('[agents/mcp]', err.message);
    return res.status(500).json({ error: 'The MCP tool failed.' });
  }
}

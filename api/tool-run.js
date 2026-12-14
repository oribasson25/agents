import { sql } from './_db.js';
import { requireSession } from './_auth.js';
import { accessTo, allows, member, canCreate } from './_access.js';
import { runToolCode } from './_toolRunner.js';
import { appBaseUrl } from './_agentRunner.js';
import { orgToolByName } from './_orgTools.js';
import { orgVarsForAgent, toolEnv, maskVarSecrets } from './_orgVars.js';
import { usesKv, withKv, kvResult } from './_toolKv.js';
import { cleanDetails } from './_sessionMeta.js';

/**
 * A person running one of a chatbot's tools from the platform: the tool panel
 * in the editor, the editor's test chat, the assistant's run_tool.
 *
 *   POST { agentId, toolName, code?, inputs, packages?, env_vars?, kv? } → { result, kv_change? } | { error }
 *
 * `kv` is the conversation's details as the test chat holds them: code that
 * uses kv reads them, and `kv_change` ({ set, remove }) is what it wrote to
 * them (api/_toolKv.js). Without `kv`, such code starts from an empty one.
 *
 * The browser used to send code straight to the Python runner, and any signed
 * in account could. Now the runner takes only the platform, and this decides
 * what a person may run:
 *   - someone who may EDIT the chatbot runs what they sent — the editor tests
 *     drafts that are not saved yet, and they could save that code anyway.
 *     A variable sent empty (or not sent) takes the saved tool's value, so a
 *     secret never has to travel to the browser and back to be used;
 *   - someone who may only VIEW it runs the saved tool by name, exactly as a
 *     visitor's conversation would. Whatever code they sent is ignored.
 *
 * A name the chatbot has no tool of is looked for among its organization's
 * own tools (api/_orgTools.js). One of those runs as it is kept, with its
 * variables, unless the person may edit the organization's tools: then, as
 * above, what they sent runs, with the kept values for variables sent empty.
 * Nobody else's code ever runs beside those values.
 *
 * Every run also has the organization's global variables in its environment
 * (api/_orgVars.js), under the tool's own, as a channel's run does. What it
 * returns comes back with the values of secret ones masked.
 */
export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).end();
  const user = await requireSession(req, res);
  if (!user) return;

  const body = req.body || {};
  const agentId = String(body.agentId || '');
  const toolName = String(body.toolName || '');
  if (!agentId) return res.status(400).json({ error: 'agentId is required' });

  const { level } = await accessTo(user, 'agent', agentId);
  if (!allows(level, 'view')) return res.status(404).json({ error: 'Not found' });

  const [row] = await sql`select data, org_id from agents where id = ${agentId}`;
  const own = ((row && row.data && row.data.tools) || []).find(t => t && t.name === toolName) || null;
  const shared = !own && toolName && row ? await orgToolByName(row.org_id, toolName) : null;
  const saved = own || shared;
  const savedEnv = Object.fromEntries(((saved && saved.envVars) || []).filter(e => e && e.key).map(e => [e.key, e.value ?? '']));
  const inputs = body.inputs && typeof body.inputs === 'object' && !Array.isArray(body.inputs) ? body.inputs : {};
  let mayChange = allows(level, 'edit');
  if (shared) {
    const me = await member(user);
    mayChange = !!me && (me.isPlatformAdmin || (me.orgId === row.org_id && canCreate(me)));
  }

  let code, packages, envVars;
  if (mayChange && typeof body.code === 'string') {
    code = body.code;
    packages = listOf(body.packages);
    const sent = body.env_vars && typeof body.env_vars === 'object' ? body.env_vars : {};
    envVars = { ...savedEnv };
    for (const [k, v] of Object.entries(sent)) {
      if (v !== undefined && v !== null && String(v) !== '') envVars[k] = String(v);
    }
  } else {
    if (!saved) return res.json({ error: toolName ? `Unknown tool: ${toolName}` : 'toolName is required' });
    code = saved.code || '';
    packages = listOf(saved.packages);
    envVars = savedEnv;
  }

  const baseUrl = appBaseUrl(req);
  const vars = await orgVarsForAgent(agentId);
  const hide = (v) => maskVarSecrets(v, vars.secrets);
  try {
    const wrapped = usesKv(code);
    const data = await runToolCode({ code: wrapped ? withKv(code, cleanDetails(body.kv)) : code, inputs, packages, envVars: toolEnv(envVars, vars), baseUrl });
    if (data.error !== undefined) return res.json({ error: hide(String(data.error)) });
    if (!wrapped) return res.json({ result: hide(data.result ?? null) });
    const { result, change } = kvResult(data.result);
    return res.json({ result: hide(result), ...(change ? { kv_change: hide(change) } : {}) });
  } catch (err) {
    console.error('[tool-run]', err);
    return res.status(502).json({ error: 'The code runner could not be reached. Try again.' });
  }
}

/* A tool's packages are saved as "a, b"; the editor sends an array. */
function listOf(value) {
  const parts = Array.isArray(value) ? value : String(value || '').split(',');
  return parts.map(x => String(x).trim()).filter(Boolean).slice(0, 30);
}

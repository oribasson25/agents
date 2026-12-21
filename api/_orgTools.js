import { sql } from './_db.js';

/*
 * The organization's own tools ("global tools"): Python tools written once and
 * had by every AI Agent of the organization, unless one switches a tool off
 * (agent.orgToolsOff: [id]). An agent's own tool of the same name wins, so a
 * shared tool never takes the place of one an agent already has.
 *
 * One row a tool in org_tools (migrations/053-org-tools.sql). A tool's shape
 * is an agent tool's: { id, name, description, parameters, packages, envVars,
 * code, announce }. Its variables' values stay on the server for anyone who
 * cannot edit the organization's tools (maskSecrets).
 */

export const MAX_ORG_TOOLS = 50;
const ID = /^[\w-]{1,64}$/;
/* What a model accepts as a tool's name. */
const TOOL_NAME = /^[A-Za-z0-9_-]{1,64}$/;
/* Names the platform's own tools have: a shared tool may not take them. */
const RESERVED = new Set(['switch_skill', 'send_email', 'end_call', 'transfer_call', 'transfer_to_agent', 'ask_agent', 'end_conversation', 'save_conversation_detail']);
const reserved = (name) => RESERVED.has(name) || /^(table|automation)_/.test(name);

const str = (v, n) => (typeof v === 'string' ? v : '').slice(0, n);

/** A tool as it is kept: the known fields, each within bounds. */
export function cleanOrgTool(t, id) {
  const src = t && typeof t === 'object' ? t : {};
  const params = Array.isArray(src.parameters) ? src.parameters : [];
  const env = Array.isArray(src.envVars) ? src.envVars : [];
  const a = src.announce && typeof src.announce === 'object' ? src.announce : null;
  return {
    id,
    name: str(src.name, 64).trim(),
    description: str(src.description, 2000),
    parameters: params.slice(0, 30).filter((p) => p && typeof p === 'object').map((p) => ({
      name: str(p.name, 64).trim(),
      type: ['string', 'number', 'integer', 'boolean', 'array', 'object'].includes(p.type) ? p.type : 'string',
      description: str(p.description, 1000),
    })),
    packages: str(src.packages, 500),
    envVars: env.slice(0, 30).filter((e) => e && typeof e === 'object').map((e) => ({ key: str(e.key, 128).trim(), value: str(e.value, 4000) })),
    code: str(src.code, 100_000),
    ...(a ? { announce: { mode: ['off', 'fixed', 'ai'].includes(a.mode) ? a.mode : 'off', after: a.after, text: str(a.text, 300) } } : {}),
  };
}

/** The same tool, its variables' values left out (their names stay). */
export function maskSecrets(tool) {
  return { ...tool, envVars: (tool.envVars || []).map((e) => ({ key: e.key, value: '' })) };
}

/** An organization's tools, oldest first. */
export async function orgToolsOf(orgId) {
  if (!orgId) return [];
  const rows = await sql`select id, data from org_tools where org_id = ${orgId} order by created_at, id`;
  return rows.map((r) => ({ ...(r.data || {}), id: r.id }));
}

/** One of an organization's tools by its name, or null. */
export async function orgToolByName(orgId, name) {
  if (!orgId || !name) return null;
  const list = await orgToolsOf(orgId);
  return list.find((t) => t.name === name) || null;
}

/**
 * `agent` with the organization's tools added to its own: the ones it has not
 * switched off, whose names are fit for a model and not already taken. Each
 * added tool carries `org: true`.
 */
export function mergeOrgTools(agent, orgTools) {
  if (!agent || !Array.isArray(orgTools) || !orgTools.length) return agent;
  const own = Array.isArray(agent.tools) ? agent.tools : [];
  const taken = new Set(own.map((t) => t && t.name).filter(Boolean));
  const off = new Set(Array.isArray(agent.orgToolsOff) ? agent.orgToolsOff : []);
  const added = [];
  for (const t of orgTools) {
    if (!t || off.has(t.id) || !TOOL_NAME.test(t.name || '') || reserved(t.name) || taken.has(t.name)) continue;
    taken.add(t.name);
    added.push({ ...t, org: true });
  }
  return added.length ? { ...agent, tools: [...own, ...added] } : agent;
}

/* Every turn asks; a tool changed in the editor reaches the channels within this long. */
const CACHE_MS = 10_000;
const cache = new Map();

/** The tools of the organization `agentId` belongs to. */
async function toolsForAgent(agentId) {
  const hit = cache.get(agentId);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.list;
  const rows = await sql`
    select t.id, t.data from org_tools t
    join agents a on a.org_id = t.org_id
    where a.id = ${agentId}
    order by t.created_at, t.id
  `;
  const list = rows.map((r) => ({ ...(r.data || {}), id: r.id }));
  if (cache.size > 500) cache.clear();
  cache.set(agentId, { at: Date.now(), list });
  return list;
}

/**
 * The agent as a turn runs it: with its organization's tools. When they
 * cannot be read, the agent's own tools still work.
 */
export async function withOrgTools(agent, agentId) {
  if (!agent || !agentId) return agent;
  try {
    return mergeOrgTools(agent, await toolsForAgent(agentId));
  } catch (err) {
    console.warn('[org tools] could not read them:', err.message);
    return agent;
  }
}

const fail = (message, status = 400) => Object.assign(new Error(message), { status });

/** Creates or replaces one of the organization's tools (by those who may edit them, who see its values). */
export async function saveOrgTool(orgId, tool, userId) {
  const id = tool && typeof tool.id === 'string' && ID.test(tool.id) ? tool.id : null;
  if (!id) throw fail('A tool needs an id.');
  const [row] = await sql`select org_id from org_tools where id = ${id}`;
  if (row && row.org_id !== orgId) throw fail('Not found', 404);
  if (!row) {
    const [{ n }] = await sql`select count(*)::int as n from org_tools where org_id = ${orgId}`;
    if (n >= MAX_ORG_TOOLS) throw fail(`An organization can have up to ${MAX_ORG_TOOLS} shared tools.`);
  }
  const clean = cleanOrgTool(tool, id);
  await sql`
    insert into org_tools (id, org_id, data, created_by, updated_by)
    values (${id}, ${orgId}, ${JSON.stringify(clean)}::jsonb, ${userId || null}, ${userId || null})
    on conflict (id) do update
      set data = excluded.data, updated_by = excluded.updated_by, updated_at = now()
      where org_tools.org_id = excluded.org_id
  `;
  cache.clear();
  return clean;
}

export async function deleteOrgTool(orgId, id) {
  if (typeof id !== 'string' || !ID.test(id)) throw fail('A tool needs an id.');
  const rows = await sql`delete from org_tools where id = ${id} and org_id = ${orgId} returning id`;
  cache.clear();
  if (!rows.length) throw fail('Not found', 404);
}

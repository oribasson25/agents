import { randomUUID } from 'node:crypto';
import { sql } from './_db.js';
import { encryptSecret, decryptSecret } from './_connections.js';
import { withConversationVars } from './_convVars.js';

/*
 * The organization's global variables: values set once (by the
 * organization's admin) that every AI Agent and every automation of the
 * organization can use. One row each in org_variables
 * (migrations/056-org-variables.sql).
 *
 * Where they reach:
 *   - Python tools (an agent's own, the shared ones, an automation's code
 *     step): every variable is in the environment, os.environ["NAME"]. A
 *     tool's own variable of the same name, when it has a value, wins.
 *   - Prompts (base prompt and skills): {{vars.NAME}} is replaced with the
 *     value of a variable that is NOT secret. A secret one is never put in a
 *     prompt: the reference stays as written.
 *   - Automations: {{vars.NAME}} in any step's fields, secret or not (an HTTP
 *     header with an API key), and the environment of code steps.
 *
 * A secret's value is sealed (encryptSecret) and never leaves the server
 * again: not to the admin who set it, not to the browser, not through MCP.
 * It can only be replaced. Where a tool or a step hands back text that has
 * it, the value is masked (maskVarSecrets), so a tool that returns its key
 * does not put it in front of the model, a visitor, or a run log.
 */

export const MAX_ORG_VARS = 100;
export const MAX_VAR_VALUE = 8000;
export const MAX_VAR_DESCRIPTION = 500;
export const VAR_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;
const ID = /^[\w-]{1,64}$/;
const MASK = '••••••';

const fail = (message, status = 400) => Object.assign(new Error(message), { status });
const str = (v) => (typeof v === 'string' ? v : v === undefined || v === null ? '' : String(v));

/** A row as the screens and MCP see it: a secret's value is never in it. */
function shown(row) {
  return {
    id: row.id,
    name: row.name,
    secret: !!row.secret,
    value: row.secret ? '' : (row.value || ''),
    hasValue: !!row.value,
    description: row.description || '',
    updatedAt: row.updated_at || null,
    updatedBy: row.updated_by_name || null,
  };
}

/** The organization's variables, by name, as people may see them. */
export async function listOrgVars(orgId) {
  if (!orgId) return [];
  const rows = await sql`
    select v.id, v.name, v.secret, v.value, v.description, v.updated_at, u.username as updated_by_name
    from org_variables v left join users u on u.id = v.updated_by
    where v.org_id = ${orgId}
    order by lower(v.name), v.name
  `;
  return rows.map(shown);
}

/**
 * Creates or changes one variable: `{ id?, name, secret, value?, description }`.
 * Returns it as listOrgVars shows it.
 *
 * The value of a secret is only ever replaced: changing a secret without a
 * value keeps the one it has, and one that is secret can stop being secret
 * only with a new value, or the old one would be shown.
 */
export async function saveOrgVar(orgId, input, userId) {
  if (!orgId) throw fail('Not found', 404);
  const src = input && typeof input === 'object' ? input : {};
  const name = str(src.name).trim();
  if (!VAR_NAME.test(name)) {
    throw fail('A variable\'s name is letters, digits and _, starts with a letter or _, and is at most 64 long (API_KEY, SUPPORT_PHONE).');
  }
  const given = src.value === undefined || src.value === null ? undefined : str(src.value);
  if (given !== undefined && given.length > MAX_VAR_VALUE) throw fail(`A value is at most ${MAX_VAR_VALUE} characters.`);

  const id = src.id === undefined || src.id === null || src.id === '' ? null : str(src.id);
  if (id !== null && !ID.test(id)) throw fail('Not found', 404);
  let was = null;
  if (id) {
    [was] = await sql`select id, org_id, secret, value, description from org_variables where id = ${id}`;
    if (!was || was.org_id !== orgId) throw fail('Not found', 404);
  }
  /* Left out, a change keeps what the variable has: a secret stays secret. */
  const secret = src.secret === undefined || src.secret === null ? !!(was && was.secret) : src.secret === true;
  const description = (src.description === undefined || src.description === null ? str(was && was.description) : str(src.description)).slice(0, MAX_VAR_DESCRIPTION);
  const [clash] = await sql`select id from org_variables where org_id = ${orgId} and name = ${name} and id <> ${id || ''}`;
  if (clash) throw fail(`There is already a variable called ${name}.`, 409);

  let stored;
  if (secret) {
    if (given !== undefined && given !== '') stored = encryptSecret(given);
    else if (was && was.secret) stored = was.value;
    else if (was && was.value) stored = encryptSecret(was.value);
    else throw fail('A secret needs a value.');
  } else {
    if (was && was.secret && (given === undefined || given === '')) {
      throw fail('A secret\'s value cannot be shown, so it stops being secret only with a new value.');
    }
    stored = given !== undefined ? given : (was ? was.value : '');
  }

  if (was) {
    await sql`
      update org_variables
      set name = ${name}, secret = ${secret}, value = ${stored}, description = ${description},
          updated_by = ${userId || null}, updated_at = now()
      where id = ${was.id} and org_id = ${orgId}
    `;
  } else {
    const [{ n }] = await sql`select count(*)::int as n from org_variables where org_id = ${orgId}`;
    if (n >= MAX_ORG_VARS) throw fail(`An organization can have up to ${MAX_ORG_VARS} global variables.`);
    const newId = `var-${randomUUID()}`;
    await sql`
      insert into org_variables (id, org_id, name, secret, value, description, created_by, updated_by)
      values (${newId}, ${orgId}, ${name}, ${secret}, ${stored}, ${description}, ${userId || null}, ${userId || null})
    `;
    was = { id: newId };
  }
  cache.clear();
  const [row] = await sql`
    select v.id, v.name, v.secret, v.value, v.description, v.updated_at, u.username as updated_by_name
    from org_variables v left join users u on u.id = v.updated_by
    where v.id = ${was.id}
  `;
  return shown(row || { id: was.id, name, secret, value: stored, description });
}

export async function deleteOrgVar(orgId, id) {
  if (typeof id !== 'string' || !ID.test(id)) throw fail('Not found', 404);
  const rows = await sql`delete from org_variables where id = ${id} and org_id = ${orgId} returning id`;
  cache.clear();
  if (!rows.length) throw fail('Not found', 404);
}

/* ─────────────────── using them ─────────────────── */

const NONE = Object.freeze({ values: Object.freeze({}), plain: Object.freeze({}), secrets: Object.freeze([]) });

/*
 * { values, plain, secrets } from rows: every variable's value by name, the
 * ones that are not secret by name, and the secret values (for masking).
 * A secret no key opens any more is left out rather than stopping the turn.
 */
function usable(rows) {
  const values = {};
  const plain = {};
  const secrets = [];
  for (const r of rows) {
    if (!r || !VAR_NAME.test(r.name || '')) continue;
    if (r.secret) {
      let v;
      try { v = String(decryptSecret(r.value)); } catch { console.warn(`[org vars] ${r.name} cannot be read; set it again.`); continue; }
      values[r.name] = v;
      secrets.push(v);
    } else {
      values[r.name] = r.value || '';
      plain[r.name] = r.value || '';
    }
  }
  return { values, plain, secrets };
}

/** An organization's variables with their values, for automations. Never throws. */
export async function orgVarsOf(orgId) {
  if (!orgId) return NONE;
  try {
    return usable(await sql`select name, secret, value from org_variables where org_id = ${orgId}`);
  } catch (err) {
    console.warn('[org vars] could not read them:', err.message);
    return NONE;
  }
}

/* Every turn asks; a variable changed on its screen reaches the channels within this long. */
const CACHE_MS = 10_000;
const cache = new Map();

/** The variables of the organization `agentId` belongs to. Never throws. */
export async function orgVarsForAgent(agentId) {
  if (!agentId) return NONE;
  const hit = cache.get(agentId);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.vars;
  try {
    const rows = await sql`
      select v.name, v.secret, v.value from org_variables v
      join agents a on a.org_id = v.org_id
      where a.id = ${agentId}
    `;
    const vars = usable(rows);
    if (cache.size > 500) cache.clear();
    cache.set(agentId, { at: Date.now(), vars });
    return vars;
  } catch (err) {
    console.warn('[org vars] could not read them:', err.message);
    return NONE;
  }
}

const REF = /\{\{\s*vars\.([A-Za-z_][A-Za-z0-9_]{0,63})\s*\}\}/g;

/** `text` with {{vars.NAME}} replaced by the values of variables that are not secret. */
export function fillVars(text, plain) {
  if (typeof text !== 'string' || !text.includes('{{')) return text;
  return text.replace(REF, (whole, name) => (plain && Object.prototype.hasOwnProperty.call(plain, name) ? plain[name] : whole));
}

/**
 * The agent as a model is given it: its base prompt and skills with the
 * organization's variables ({{vars.NAME}}) filled in, then the
 * conversation's own ({{name}}, api/_convVars.js): the chatbot's defaults,
 * and what this conversation brings (`given`, { name: value }).
 */
export function withPromptVars(agent, vars, given = null) {
  const plain = vars && vars.plain;
  const filled = !agent || !plain || !Object.keys(plain).length ? agent : {
    ...agent,
    basePrompt: fillVars(agent.basePrompt, plain),
    ...(Array.isArray(agent.skills) ? { skills: agent.skills.map((s) => (s && typeof s === 'object' ? { ...s, prompt: fillVars(s.prompt, plain) } : s)) } : {}),
  };
  return withConversationVars(filled, given);
}

/**
 * The environment a Python tool runs with: every global variable, then the
 * tool's own (`own`, { KEY: value }). A tool's own variable left empty does
 * not hide a global one of the same name.
 */
export function toolEnv(own, vars) {
  const out = { ...((vars && vars.values) || {}) };
  for (const [k, v] of Object.entries(own || {})) {
    if (!k) continue;
    if (v !== undefined && v !== null && String(v) !== '') out[k] = String(v);
    else if (!(k in out)) out[k] = v ?? '';
  }
  return out;
}

/** `value` (text, or anything JSON) with every secret value in it masked. */
export function maskVarSecrets(value, secrets) {
  const list = [...new Set((secrets || []).map(String).filter((s) => s.length >= 4))].sort((a, b) => b.length - a.length);
  if (!list.length || value === undefined || value === null) return value;
  const scrub = (t) => list.reduce((acc, s) => acc.split(s).join(MASK), t);
  const walk = (v, depth) => {
    if (typeof v === 'string') return scrub(v);
    if (!v || typeof v !== 'object' || depth > 40) return v;
    if (Array.isArray(v)) return v.map((x) => walk(x, depth + 1));
    const out = {};
    for (const [k, x] of Object.entries(v)) out[scrub(k)] = walk(x, depth + 1);
    return out;
  };
  return walk(value, 0);
}

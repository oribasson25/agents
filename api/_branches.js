/**
 * Branches of an agent.
 *
 * `main` is `agents.data` — the live agent, unchanged from before any of this
 * existed. Everything else is a row in `agent_branches` carrying its own copy
 * of the same blob. So every read goes through one function, loadAgent, and an
 * agent with no branches takes exactly the path it always took.
 *
 * The draft deserves a word. Editing in the browser writes to a branch of kind
 * 'draft', not to main, so the live agent never changes half-way through
 * someone typing. There is at most one draft per agent — the alternative,
 * a branch per save, buries the merge screen in forty branches by Friday.
 */
import crypto from 'crypto';
import { sql } from './_db.js';
import { agentVersion } from './_agentFiles.js';
import { accessTo, allows, ReadOnlyError } from './_access.js';
import { findPhoneNumberConflict, PHONE_CONFLICT_MESSAGE } from './_whatsappClaim.js';

export const MAIN = 'main';

const isMain = (ref) => !ref || ref === MAIN;

/**
 * The agent, if the caller may see it; null when they may not (a 404, never
 * "it exists but is not yours"). Asked for `edit` by someone who may only
 * look, it throws ReadOnlyError, which handlers answer with 403.
 */
async function ownedAgent(agentId, user, need = 'view') {
  const { level } = await accessTo(user, 'agent', agentId);
  if (!allows(level, 'view')) return null;
  if (need === 'edit' && !allows(level, 'edit')) throw new ReadOnlyError('this AI Agent');
  const [row] = await sql`select data, user_id from agents where id = ${agentId}`;
  return row ? { ...row, level } : null;
}

/** The caller's level on an agent: 'none', 'view' or 'edit'. */
export async function agentLevel(agentId, user) {
  return (await accessTo(user, 'agent', agentId)).level;
}

/** A branch by name or id, still open. */
async function findBranch(agentId, ref) {
  const [row] = await sql`
    select id, name, kind, data, base_version, traffic_weight, created_at, updated_at
    from agent_branches
    where agent_id = ${agentId} and merged_at is null
      and (id = ${ref} or lower(name) = lower(${ref}))
  `;
  return row || null;
}

/**
 * The agent as a given branch sees it.
 *
 * Returns null when the agent is not the caller's, and throws a tagged error
 * when the agent exists but the branch does not — the two are different
 * answers and a caller needs to tell them apart.
 */
export async function loadAgent({ agentId, user, branch = MAIN }) {
  const owned = await ownedAgent(agentId, user);
  if (!owned) return null;
  const access = owned.level;
  if (isMain(branch)) {
    return { agent: owned.data, branch: MAIN, branchId: null, version: agentVersion(owned.data), access };
  }
  const row = await findBranch(agentId, branch);
  if (!row) throw Object.assign(new Error(`No branch called "${branch}"`), { code: 'NO_BRANCH' });
  return { agent: row.data, branch: row.name, branchId: row.id, kind: row.kind, version: agentVersion(row.data), access };
}

/**
 * Writes the agent back to whichever branch it came from.
 *
 * The WhatsApp number is the published agent's own and is changed through
 * /api/agents/:id/whatsapp, so a save to main keeps the one stored whatever
 * the body says: an editor's copy loaded before the number was connected must
 * not disconnect it. `whatsapp: 'given'` is for the files a CLI or git push
 * parsed from the stored agent, where the only thing a file can do is switch
 * the number off. On a branch the field is kept as sent and means nothing:
 * publishing never takes it from there.
 */
export async function saveAgent({ agentId, user, branch = MAIN, data: given, whatsapp = 'keep' }) {
  const owned = await ownedAgent(agentId, user, 'edit');
  if (!owned) return null;
  /* The stored id is always the row's own. The browser builds request paths
     from `data.id`, so an id like "../org/members/<me>#" planted by one editor
     would send the next editor's autosave to another endpoint with their
     token. Whatever arrives, the agent's id is the one it is stored under. */
  const data = { ...(given || {}), id: agentId };
  if (isMain(branch) && whatsapp !== 'given') {
    if (owned.data && owned.data.whatsapp !== undefined) data.whatsapp = owned.data.whatsapp;
    else delete data.whatsapp;
  }
  /* One number, one agent, platform-wide — checked here so that every way in
     (the editor, a CLI push, a git push) is held to it, not only the editor. */
  const phoneNumberId = isMain(branch) && data.whatsapp && data.whatsapp.phoneNumberId;
  if (phoneNumberId && await findPhoneNumberConflict(phoneNumberId, agentId)) {
    throw Object.assign(new Error(PHONE_CONFLICT_MESSAGE), { code: 'PHONE_CONFLICT' });
  }
  if (isMain(branch)) {
    await sql`
      update agents set data = ${JSON.stringify(data)}::jsonb, updated_at = now()
      where id = ${agentId}
    `;
    return { branch: MAIN, branchId: null, version: agentVersion(data) };
  }
  const row = await findBranch(agentId, branch);
  if (!row) throw Object.assign(new Error(`No branch called "${branch}"`), { code: 'NO_BRANCH' });
  await sql`
    update agent_branches set data = ${JSON.stringify(data)}::jsonb, updated_at = now()
    where id = ${row.id}
  `;
  return { branch: row.name, branchId: row.id, version: agentVersion(data) };
}

export async function listBranches(agentId, user) {
  const owned = await ownedAgent(agentId, user);
  if (!owned) return null;
  const rows = await sql`
    select id, name, kind, base_version, traffic_weight, created_at, updated_at
    from agent_branches
    where agent_id = ${agentId} and merged_at is null
    order by kind = 'draft' desc, created_at
  `;
  /* Live means "real conversations reach this version" — nothing else. Main
     is not live when experiments are taking all of the traffic, and a branch
     is live as soon as any share is routed to it. */
  const mainWeight = 100 - rows.reduce((n, r) => n + r.traffic_weight, 0);
  return [
    { id: null, name: MAIN, kind: 'main', live: mainWeight > 0,
      traffic_weight: mainWeight,
      version: agentVersion(owned.data) },
    ...rows.map(r => ({ ...r, live: r.traffic_weight > 0 })),
  ];
}

/**
 * Opens a branch from another branch's current content.
 *
 * `main` and `draft` are reserved: main is the live agent and draft is the
 * interface's, and a branch shadowing either would make "which one is this"
 * unanswerable in every screen that shows a name.
 */
export async function createBranch({ agentId, user, name, from = MAIN, kind = 'branch' }) {
  if (!(await ownedAgent(agentId, user, 'edit'))) return null;
  const clean = String(name || '').trim();
  if (!clean) throw Object.assign(new Error('A branch needs a name'), { code: 'BAD_NAME' });
  if (kind === 'branch' && /^(main|draft)$/i.test(clean)) {
    throw Object.assign(new Error(`"${clean}" is reserved`), { code: 'BAD_NAME' });
  }
  const source = await loadAgent({ agentId, user, branch: from });
  if (!source) return null;
  if (await findBranch(agentId, clean)) {
    throw Object.assign(new Error(`A branch called "${clean}" is already open`), { code: 'EXISTS' });
  }
  const id = crypto.randomUUID();
  await sql`
    insert into agent_branches (id, agent_id, name, kind, data, base_version, created_by)
    values (${id}, ${agentId}, ${clean}, ${kind}, ${JSON.stringify(source.agent)}::jsonb,
            ${source.version}, ${user.userId})
  `;
  return { id, name: clean, kind, version: source.version, from: source.branch };
}

/**
 * Every id ticked under `key` ('tables', 'automations') on the agent, live or
 * on any open branch. The test chat may be testing a draft whose list differs
 * from main's, so it may name any of these — and nothing else: a list sent by
 * the browser is cut down to this before anything runs.
 */
export async function listedOnAgent(agentId, key) {
  const [row] = await sql`
    select a.data as main,
           coalesce((select jsonb_agg(b.data) from agent_branches b
                      where b.agent_id = a.id and b.merged_at is null), '[]'::jsonb) as branches
    from agents a where a.id = ${agentId}
  `;
  const out = new Set();
  if (!row) return out;
  for (const data of [row.main, ...(Array.isArray(row.branches) ? row.branches : [])]) {
    const list = data && data[key];
    if (Array.isArray(list)) list.forEach(x => out.add(String(x)));
  }
  return out;
}

/** The interface's working copy, made on first edit rather than up front. */
export async function getOrCreateDraft(agentId, user) {
  if (!(await ownedAgent(agentId, user, 'edit'))) return null;
  const [existing] = await sql`
    select id, name, data from agent_branches
    where agent_id = ${agentId} and kind = 'draft' and merged_at is null
  `;
  if (existing) return { id: existing.id, name: existing.name, data: existing.data, created: false };
  const made = await createBranch({ agentId, user, name: 'draft', from: MAIN, kind: 'draft' });
  if (!made) return null;
  const loaded = await loadAgent({ agentId, user, branch: made.id });
  return { id: made.id, name: made.name, data: loaded.agent, created: true };
}

/**
 * Fields a branch may never carry into main.
 *
 * A WhatsApp number belongs to one agent at a time, platform-wide. If merging
 * could move one, a merge would be a way to take someone else's number, so the
 * WhatsApp channel (the number, its credentials, whether it answers) and the
 * account's API key always stay as main has them regardless of what the
 * branch says. A draft opened before the number was connected says "off".
 */
export function mergeInto(main, branch) {
  return {
    ...branch,
    id: main.id,
    createdAt: main.createdAt,
    apiConfig: main.apiConfig,
    whatsapp: { ...(main.whatsapp || {}) },
    crawlConfig: branch.crawlConfig && main.crawlConfig
      ? { ...branch.crawlConfig, status: main.crawlConfig.status,
          lastCrawledAt: main.crawlConfig.lastCrawledAt, pagesCrawled: main.crawlConfig.pagesCrawled }
      : (branch.crawlConfig || main.crawlConfig),
  };
}

/** Applies a branch to main and closes it. */
export async function mergeBranch({ agentId, user, branch }) {
  const owned = await ownedAgent(agentId, user, 'edit');
  if (!owned) return null;
  const row = await findBranch(agentId, branch);
  if (!row) throw Object.assign(new Error(`No branch called "${branch}"`), { code: 'NO_BRANCH' });

  const merged = { ...mergeInto(owned.data, row.data), id: agentId };
  await sql`
    update agents set data = ${JSON.stringify(merged)}::jsonb, updated_at = now()
    where id = ${agentId}
  `;
  /* Traffic goes with it: a merged branch must stop taking conversations. */
  await sql`
    update agent_branches set merged_at = now(), traffic_weight = 0 where id = ${row.id}
  `;
  return { branch: row.name, version: agentVersion(merged) };
}

export async function deleteBranch({ agentId, user, branch }) {
  const owned = await ownedAgent(agentId, user, 'edit');
  if (!owned) return null;
  const row = await findBranch(agentId, branch);
  if (!row) throw Object.assign(new Error(`No branch called "${branch}"`), { code: 'NO_BRANCH' });
  await sql`delete from agent_branches where id = ${row.id}`;
  return { branch: row.name };
}

/**
 * Which branch answers this conversation.
 *
 * Drawn once, when a conversation starts, and then stored on the session — so
 * a person never sees the agent change personality between two messages, which
 * is the one thing a traffic split must never do. Drafts never take traffic.
 */
export async function drawBranch(agentId) {
  const rows = await sql`
    select id, traffic_weight from agent_branches
    where agent_id = ${agentId} and merged_at is null and kind = 'branch' and traffic_weight > 0
  `;
  const total = rows.reduce((n, r) => n + r.traffic_weight, 0);
  if (!total) return null;
  let roll = Math.random() * 100;
  for (const row of rows) {
    roll -= row.traffic_weight;
    if (roll < 0) return row.id;
  }
  return null;  /* the remainder is main */
}

/**
 * The branch that answers this conversation.
 *
 * Drawn once, on the first message, and then read back from the session for
 * every message after it. A conversation that changed branch mid-way would
 * change personality mid-sentence, which is the one failure a traffic split
 * must never produce.
 */
export async function branchForSession(agentId, sessionId) {
  if (sessionId) {
    const [row] = await sql`select branch_id from chat_sessions where id = ${sessionId}`;
    /* An existing session has already decided, and null means main. */
    if (row) return row.branch_id;
  }
  return drawBranch(agentId);
}

/** The agent that should answer a conversation already assigned to a branch. */
export async function loadForConversation(agentId, branchId) {
  if (!branchId) {
    const [row] = await sql`select data from agents where id = ${agentId}`;
    return row ? { agent: row.data, branchId: null } : null;
  }
  const [row] = await sql`
    select id, data from agent_branches
    where id = ${branchId} and agent_id = ${agentId} and merged_at is null
  `;
  /* A branch merged or deleted mid-conversation falls back to main rather
     than failing: the conversation has to keep working. */
  if (!row) return loadForConversation(agentId, null);
  return { agent: row.data, branchId: row.id };
}

export async function setTraffic({ agentId, user, branch, weight }) {
  const owned = await ownedAgent(agentId, user, 'edit');
  if (!owned) return null;
  const pct = Math.max(0, Math.min(100, Math.round(Number(weight) || 0)));
  const row = await findBranch(agentId, branch);
  if (!row) throw Object.assign(new Error(`No branch called "${branch}"`), { code: 'NO_BRANCH' });
  if (row.kind === 'draft') {
    throw Object.assign(new Error('A draft cannot take live traffic'), { code: 'BAD_TARGET' });
  }
  const [{ other }] = await sql`
    select coalesce(sum(traffic_weight), 0)::int as other from agent_branches
    where agent_id = ${agentId} and merged_at is null and id <> ${row.id}
  `;
  if (other + pct > 100) {
    throw Object.assign(new Error(`Branches would take ${other + pct}% of conversations`), { code: 'OVER_100' });
  }
  await sql`update agent_branches set traffic_weight = ${pct}, updated_at = now() where id = ${row.id}`;
  return { branch: row.name, traffic_weight: pct, main: 100 - other - pct };
}

/**
 * All traffic back to main, without closing anything.
 *
 * Setting the weights to zero only stops new draws. A WhatsApp conversation is
 * one session per sender forever, so without the second statement a person
 * assigned to a branch would stay on it for good. Sessions that have been
 * quiet for half an hour are released back to main — long enough that nobody
 * sees the agent change between two messages, short enough that "stop" means
 * something.
 */
export async function stopExperiments({ agentId, user }) {
  const owned = await ownedAgent(agentId, user, 'edit');
  if (!owned) return null;
  const rows = await sql`
    update agent_branches set traffic_weight = 0, updated_at = now()
    where agent_id = ${agentId} and merged_at is null and traffic_weight > 0
    returning name
  `;
  const released = await sql`
    update chat_sessions set branch_id = null
    where agent_id = ${agentId} and branch_id is not null
      and updated_at < now() - interval '30 minutes'
    returning id
  `;
  return { stopped: rows.map(r => r.name), released: released.length };
}

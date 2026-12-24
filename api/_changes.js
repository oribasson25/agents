/**
 * Changes a person made from outside the platform's screens and has not
 * looked at here yet: through the MCP server (Claude or another assistant
 * acting as them), the CLI, or their personal agents ('psa', which use the
 * MCP server's tools). The sidebar puts a dot on each section that has
 * one; opening the section clears it. (The other dot, the Personal Service
 * Agents Group's unread answers, is added by api/changes.js.)
 *
 * Both ways in already funnel through one place each: the MCP server calls
 * the platform's endpoints through platformApi (api/_mcpDispatch.js), and the
 * CLI's personal access tokens are accepted only by checkAuthOrToken
 * (api/_auth.js). That is where a successful write is noted; the browser's own
 * writes go through neither, so what someone does on screen never marks it.
 */
import { sql } from './_db.js';

/** The first segment of an endpoint's path → the sidebar section it belongs to. */
const AREA_OF = {
  agents: 'agents',
  documents: 'agents',
  apps: 'apps',
  automations: 'automations',
  tables: 'tables',
  connections: 'connections',
  settings: 'settings',
  tags: 'tags',
  issues: 'issues',
  dashboards: 'dashboards',
  'cron-jobs': 'cron',
};
export const CHANGE_AREAS = ['agents', 'apps', 'automations', 'tables', 'connections', 'settings', 'team', 'tags', 'issues', 'dashboards', 'cron'];

const WRITES = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
const ACTIONS = { POST: 'create', DELETE: 'delete' };

function decode(s) {
  try { return decodeURIComponent(s); } catch { return s; }
}

/** An endpoint path ('/api/agents/a1/files?x=1', 'agents/a1') as its segments. */
function segmentsOf(path) {
  return String(path || '').split('?')[0].replace(/^\/+|\/+$/g, '').replace(/^api(\/|$)/, '')
    .split('/').filter(Boolean).map(decode);
}

/** Writes that change nothing anyone would look for: a search, a test run, a dashboard's preview, a price asked for. */
function changesNothing([head, second, action], req) {
  return (head === 'agents' && action === 'retrieve')
      || (head === 'automations' && (action === 'run' || action === 'test-step'))
      || (head === 'dashboards' && second === 'preview')
      || (head === 'cron-jobs' && req && !!req.op)
      || (head === 'tags' && req && req.action === 'backfill' && req.dryRun !== false);
}

/**
 * What a successful write changed, as { area, itemId, itemName, action }, or
 * null for a read, a write that changes nothing, or an endpoint outside the
 * sections (running a tool, logging a test chat, billing).
 */
export function changeOf(method, path, reqBody, resBody) {
  const m = String(method || '').toUpperCase();
  if (!WRITES.has(m)) return null;
  const segs = segmentsOf(path);
  if (!segs.length || changesNothing(segs, reqBody && typeof reqBody === 'object' ? reqBody : null)) return null;
  const area = segs[0] === 'org' ? (segs[1] === 'members' ? 'team' : null) : AREA_OF[segs[0]];
  if (!area) return null;
  const req = reqBody && typeof reqBody === 'object' ? reqBody : {};
  const res = resBody && typeof resBody === 'object' ? resBody : {};
  const text = (v) => (typeof v === 'string' || typeof v === 'number' ? String(v) : '');

  let itemId = '';
  if (segs[0] === 'documents') itemId = text(res.agent_id) || text(res.agentId);
  else if (area !== 'team' && segs.length > 1) itemId = segs[1];
  else if (area !== 'team' && m === 'POST') itemId = text(res.id) || text(req.id);

  /* A write to the thing itself (not to its rows, files or knowledge) makes or removes it. */
  const whole = segs.length <= 2 && segs[0] !== 'documents';
  /* A POST to one thing (tags/<id>: put it on, take it off) acts on it; only a POST to the list makes one. */
  const action = whole ? (m === 'POST' && segs.length > 1 ? 'update' : (ACTIONS[m] || 'update')) : 'update';
  if (!itemId && area === 'issues' && m === 'POST') itemId = text(res.key);
  if (!itemId && area === 'cron') itemId = text(res.job && res.job.id) || text(res.deleted);
  const itemName = text(res.name) || text(res.data && res.data.name) || text(res.job && res.job.name) || text(req.name)
    || (area === 'issues' ? [text(res.key), text(res.title)].filter(Boolean).join(' ') : '');
  return { area, itemId: itemId.slice(0, 200), itemName: itemName.slice(0, 120), action };
}

/** Notes a change. A thing changed again is one row, moved to the latest time. */
export async function recordChange({ userId, via, area, itemId = '', itemName = '', action }) {
  if (!userId || !CHANGE_AREAS.includes(area)) return;
  await sql`
    insert into unseen_changes (user_id, area, item_id, item_name, action, via)
    values (${userId}, ${area}, ${itemId}, ${itemName}, ${action}, ${via})
    on conflict (user_id, area, item_id) do update set
      item_name = case when excluded.item_name <> '' then excluded.item_name else unseen_changes.item_name end,
      action = excluded.action, via = excluded.via,
      times = unseen_changes.times + 1, changed_at = now()
  `;
}

/** changeOf, and noted if it changed something. Never throws: the write it follows has already happened. */
export async function noteWrite({ userId, via, method, path, reqBody, resBody }) {
  try {
    const change = changeOf(method, path, reqBody, resBody);
    if (change) await recordChange({ userId, via, ...change });
  } catch (err) {
    console.error('[changes] could not note a change:', err.message);
  }
}

/**
 * For a request the CLI made: notes its write when the handler answers, and
 * only if it succeeded. The answer goes out at once; the note is held open
 * with waitUntil so the function is not frozen before it is written.
 */
export function watchWrite(req, res, userId, via = 'cli') {
  if (!WRITES.has(String(req.method || '').toUpperCase())) return;
  let answered = false;
  for (const name of ['json', 'send', 'end']) {
    if (typeof res[name] !== 'function') continue;
    const original = res[name].bind(res);
    res[name] = (...args) => {
      /* res.json and res.send call res.end themselves: only the first counts. */
      if (!answered) {
        answered = true;
        if ((Number(res.statusCode) || 200) < 400) {
          let body = args[0];
          if (typeof body === 'string' || Buffer.isBuffer(body)) {
            try { body = JSON.parse(String(body)); } catch { body = null; }
          }
          holdOpen(noteWrite({ userId, via, method: req.method, path: req.url, reqBody: req.body, resBody: body }));
        }
      }
      return original(...args);
    };
  }
}

async function holdOpen(work) {
  try {
    const { waitUntil } = await import('@vercel/functions');
    waitUntil(work);
  } catch { /* not inside a Vercel request: the promise runs on its own */ }
}

/**
 * What changed in each section, for the sidebar:
 *   { agents: { changes: 2, names: ['bobi', 'Support bot'], via: 'mcp', at }, … }
 * Names are read from the things themselves where they still exist, so a
 * rename shows its new name.
 */
export async function sectionMarks(userId) {
  const rows = await sql`
      select c.area, c.item_id, c.action, c.via, c.changed_at,
             coalesce(case c.area
               when 'agents' then (select a.data->>'name' from agents a where a.id = c.item_id)
               when 'apps' then (select p.data->>'name' from apps p where p.id = c.item_id)
               when 'automations' then (select m.data->>'name' from automations m where m.id = c.item_id)
               when 'tables' then (select t.name from data_tables t where t.id = c.item_id)
             end, nullif(c.item_name, '')) as name
      from unseen_changes c
      where c.user_id = ${userId}
      order by c.changed_at desc
    `;
  const marks = {};
  for (const r of rows) {
    const m = marks[r.area] || (marks[r.area] = { changes: 0, names: [], via: r.via, at: r.changed_at });
    m.changes += 1;
    if (r.name && m.names.length < 3 && !m.names.includes(r.name)) m.names.push(r.name);
  }
  return marks;
}

/** The person opened a section: what changed in it until now is seen. */
export async function markSeen(userId, area) {
  if (!CHANGE_AREAS.includes(area)) return;
  await sql`delete from unseen_changes where user_id = ${userId} and area = ${area} and changed_at <= now()`;
}

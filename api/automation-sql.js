import { isInternalCall } from './_auth.js';
import { sql } from './_db.js';
import { unseal } from './_connections.js';
import { runQuery } from './_sqlRun.js';

/*
 * Runs a SQL step's query on one of the organization's database connections.
 * Internal only (X-Internal-Secret): the step has already checked the person
 * the run acts for may use the connection. Kept apart so the database drivers
 * are bundled with this function alone.
 *
 *   POST { orgId, connectionId, query, params, limit, timeoutSeconds, rollback }
 *   POST { orgId, connectionId, check: true }     can it be reached and signed in to?
 *
 * Answers the result, or { error } (200) when the database said no.
 */
export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).end();
  if (!isInternalCall(req)) return res.status(401).json({ error: 'unauthorized' });
  const b = req.body || {};
  const [row] = await sql`select id, kind, data from connections where id = ${String(b.connectionId || '')} and org_id = ${String(b.orgId || '')}`;
  if (!row || row.kind !== 'database') return res.status(404).json({ error: 'There is no such database connection.' });
  let settings;
  try { settings = unseal((row.data || {}).sealed); } catch { return res.json({ error: 'The connection\'s settings cannot be read. Enter them again under Connections.' }); }
  try {
    const out = await runQuery({
      settings, query: b.check ? 'select 1 as ok' : b.query, params: b.check ? {} : (b.params && typeof b.params === 'object' ? b.params : {}),
      limit: b.limit, timeoutSeconds: b.check ? 15 : b.timeoutSeconds, rollback: !!b.rollback,
    });
    if (row && b.check) await sql`update connections set problem = null where id = ${row.id}`.catch(() => {});
    return res.json(out);
  } catch (err) {
    return res.json({ error: err.message || String(err) });
  }
}

import { requireAdmin } from '../_auth.js';
import { sql } from '../_db.js';
import { listOrgs, createOrg, errorReply } from '../_orgs.js';

/**
 * Organizations, for the platform admin.
 *
 *   GET   → every organization, with how many people and items it holds
 *   POST  → { name, adminUsername, monthlyCapUsd?, markupPct? } — a new organization and
 *           its first admin, on the platform's tokens (made by the platform admin, it
 *           is turned on). No cap: no limit of its own. The admin's temporary
 *           password comes back once.
 */
export default async function handler(req, res) {
  const admin = await requireAdmin(req, res);
  if (!admin) return;
  try {
    if (req.method === 'GET') return res.json({ orgs: await listOrgs() });
    if (req.method === 'POST') {
      const { name, adminUsername, monthlyCapUsd, markupPct } = req.body || {};
      /* Checked before anything is created, so a typo in the money leaves no half-made organization. */
      const cap = monthlyCapUsd === undefined || monthlyCapUsd === null || monthlyCapUsd === '' ? null : Math.round(Number(monthlyCapUsd) * 100) / 100;
      if (cap !== null && (!Number.isFinite(cap) || cap < 0 || cap > 100000)) {
        return res.status(400).json({ error: 'The monthly cap is an amount in dollars, like 50, or empty for none.' });
      }
      const markup = markupPct === undefined || markupPct === null || markupPct === '' ? 0 : Number(markupPct);
      if (!Number.isFinite(markup) || markup < 0 || markup > 1000) {
        return res.status(400).json({ error: 'The markup is a percentage from 0 to 1000, like 30.' });
      }
      const made = await createOrg({ name, adminUsername, createdBy: admin.userId });
      await sql`
        insert into org_billing (org_id, model_source, platform_enabled, monthly_cap_usd, markup_pct)
        values (${made.id}, 'platform', true, ${cap}, ${markup})
        on conflict (org_id) do update
          set model_source = 'platform', platform_enabled = true, monthly_cap_usd = excluded.monthly_cap_usd,
              markup_pct = excluded.markup_pct, updated_at = now()
      `;
      return res.status(201).json(made);
    }
  } catch (err) {
    return errorReply(res, err);
  }
  return res.status(405).end();
}

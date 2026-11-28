import { sql } from '../_db.js';
import { requireAdmin } from '../_auth.js';
import { listOrgs } from '../_orgs.js';
import {
  platformKey, savePlatformKey, savePlatformSettings, describeOpenRouterKey, openRouterModels, monthSpendUsd, STOP_MESSAGE_DEFAULT, forgetOrgRoute,
} from '../_llm.js';

/**
 * The platform's models: the OpenRouter key, the default model, the monthly
 * ceiling, where each organization's models come from, which organizations
 * may use the platform's tokens and up to what each month, their markup, what
 * each used and was charged this month, and the requests to buy tokens.
 * Platform admin only.
 *
 *   GET                         → { key, defaultModel, ceilingUsd, stopMessage, month, orgs, requests }
 *   GET ?catalog=1              → { models } — OpenRouter's catalog, with prices
 *   PUT { key }                 → stores the key once OpenRouter has accepted it ('' removes it)
 *   PUT { defaultModel?, ceilingUsd?, stopMessage?: { he?, en? }, publicCapPct? }
 *                               ceilingUsd: more than 0 (there is no "no ceiling": 0 would stop everything).
 *                               publicCapPct: the share of the ceiling, 1–100, that strangers on one
 *                               organization's widget, apps and WhatsApp may use up (100: no share of its own)
 *   PUT { orgId, model }        → the organization's model on the platform's tokens ('' = the platform's default)
 *   PUT { orgId, platformEnabled } → lets it use the platform's tokens (once it has paid), or stops it.
 *                                 Turning them on moves an organization that has chosen nothing onto
 *                                 them; turning them off moves one on them to its own key, or to nothing.
 *   PUT { orgId, monthlyCapUsd } → what it may be charged on the platform's tokens a month (USD, as
 *                                 charged: cost plus markup); null: no cap of its own
 *   PUT { orgId, markupPct }    → percent added to OpenRouter's cost for that organization
 *   PUT { orgId, publicCapUsd } → what strangers on its chatbots may spend this month (OpenRouter's
 *                                 cost, USD); null goes back to the platform's share
 *   PUT { requestId, status }   → a request to buy tokens is 'done', 'dismissed' or 'open' again
 */
export default async function handler(req, res) {
  const admin = await requireAdmin(req, res);
  if (!admin) return;

  try {
    if (req.method === 'GET') {
      if (req.query && req.query.catalog) return res.json({ models: await openRouterModels() });
      return res.json(await view());
    }

    if (req.method === 'PUT') {
      const b = req.body || {};
      const has = (k) => Object.prototype.hasOwnProperty.call(b, k);

      if (has('key')) {
        const key = String(b.key || '').trim();
        if (key) {
          const info = await describeOpenRouterKey(key);
          if (!info.ok) return res.status(400).json({ error: `OpenRouter refused that key: ${info.why}` });
        }
        await savePlatformKey(key, admin.userId);
        return res.json(await view());
      }

      if (b.requestId !== undefined) {
        const status = String(b.status || '');
        if (!['open', 'done', 'dismissed'].includes(status)) return res.status(400).json({ error: 'The status is open, done or dismissed.' });
        const [row] = await sql`
          update token_requests
             set status = ${status},
                 handled_by = ${status === 'open' ? null : admin.userId},
                 handled_at = ${status === 'open' ? null : new Date().toISOString()}
           where id = ${Number(b.requestId) || 0}
          returning id
        `;
        if (!row) return res.status(404).json({ error: 'No such request.' });
        return res.json(await view());
      }

      if (b.orgId) {
        const orgId = String(b.orgId);
        const [org] = await sql`select id from organizations where id = ${orgId}`;
        if (!org) return res.status(404).json({ error: 'No such organization.' });

        if (has('platformEnabled')) {
          const on = b.platformEnabled === true;
          await sql`
            insert into org_billing (org_id, platform_enabled, model_source, updated_at)
            values (${orgId}, ${on}, ${on ? 'platform' : null}, now())
            on conflict (org_id) do update
              set platform_enabled = excluded.platform_enabled,
                  model_source = case
                    when ${on}::boolean and org_billing.model_source is null then 'platform'
                    when not ${on}::boolean and org_billing.model_source = 'platform'
                      then (select k.provider from org_model_keys k where k.org_id = ${orgId})
                    else org_billing.model_source end,
                  updated_at = now()
          `;
          forgetOrgRoute(orgId);
          return res.json(await view());
        }
        if (has('monthlyCapUsd')) {
          let usd = null;
          if (b.monthlyCapUsd !== null && b.monthlyCapUsd !== '') {
            usd = Math.round(Number(b.monthlyCapUsd) * 100) / 100;
            if (!Number.isFinite(usd) || usd < 0 || usd > 100000) {
              return res.status(400).json({ error: 'The monthly cap is an amount in dollars, like 50 (0 stops it), or empty for none.' });
            }
          }
          await sql`
            insert into org_billing (org_id, monthly_cap_usd, updated_at) values (${orgId}, ${usd}, now())
            on conflict (org_id) do update set monthly_cap_usd = excluded.monthly_cap_usd, updated_at = now()
          `;
          return res.json(await view());
        }

        if (has('markupPct')) {
          const pct = Number(b.markupPct);
          if (!Number.isFinite(pct) || pct < 0 || pct > 1000) {
            return res.status(400).json({ error: 'The markup is a percentage from 0 to 1000, like 30.' });
          }
          await sql`
            insert into org_billing (org_id, markup_pct, updated_at) values (${orgId}, ${pct}, now())
            on conflict (org_id) do update set markup_pct = excluded.markup_pct, updated_at = now()
          `;
          return res.json(await view());
        }
        if (has('publicCapUsd')) {
          let usd = null;
          if (b.publicCapUsd !== null && b.publicCapUsd !== '') {
            usd = Math.round(Number(b.publicCapUsd) * 100) / 100;
            if (!Number.isFinite(usd) || usd < 0 || usd > 100000) {
              return res.status(400).json({ error: 'The public cap is an amount in dollars, like 20 (0 stops its public chatbots), or empty for the platform\'s share.' });
            }
          }
          await sql`
            insert into org_billing (org_id, public_monthly_cap_usd, updated_at) values (${orgId}, ${usd}, now())
            on conflict (org_id) do update set public_monthly_cap_usd = excluded.public_monthly_cap_usd, updated_at = now()
          `;
          return res.json(await view());
        }
        const model = String(b.model || '').trim();
        if (model) {
          const bad = await unknownModel(model);
          if (bad) return res.status(400).json({ error: bad });
        }
        await sql`
          insert into org_billing (org_id, default_model, updated_at) values (${orgId}, ${model}, now())
          on conflict (org_id) do update set default_model = excluded.default_model, updated_at = now()
        `;
        return res.json(await view());
      }

      if (has('defaultModel') || has('ceilingUsd') || has('stopMessage') || has('publicCapPct')) {
        const patch = {};
        if (has('stopMessage')) {
          const m = b.stopMessage || {};
          if (m.he !== undefined) patch.stopMessageHe = String(m.he || '');
          if (m.en !== undefined) patch.stopMessageEn = String(m.en || '');
        }
        if (has('defaultModel')) {
          const model = String(b.defaultModel || '').trim();
          if (model) {
            const bad = await unknownModel(model);
            if (bad) return res.status(400).json({ error: bad });
          }
          patch.defaultModel = model;
        }
        if (has('ceilingUsd')) {
          /* 0 and empty are refused: a limit of 0 stops everything (as an
             item's or a member's does), and there is no "no ceiling". */
          const usd = b.ceilingUsd === null || b.ceilingUsd === '' ? NaN : Number(b.ceilingUsd);
          if (!Number.isFinite(usd) || usd <= 0 || usd > 100000) {
            return res.status(400).json({ error: 'The monthly ceiling must be an amount in dollars more than 0, like 50.' });
          }
          patch.monthlyCeilingUsd = usd;
        }
        if (has('publicCapPct')) {
          const pct = Number(b.publicCapPct);
          if (b.publicCapPct === null || b.publicCapPct === '' || !Number.isFinite(pct) || pct < 1 || pct > 100) {
            return res.status(400).json({ error: 'The public share is a percentage of the ceiling from 1 to 100, like 50.' });
          }
          patch.orgPublicCapPct = pct;
        }
        await savePlatformSettings(patch, admin.userId);
        return res.json(await view());
      }

      return res.status(400).json({ error: 'Nothing to change.' });
    }
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
  return res.status(405).end();
}

/* A typo would leave every chatbot it reaches answering with an error, so a
   model must be one OpenRouter lists. If the list cannot be read right now,
   the id is taken as given. */
async function unknownModel(model) {
  const models = await openRouterModels().catch(() => null);
  if (models && !models.some((m) => m.id === model)) return `OpenRouter has no model "${model}".`;
  return '';
}

async function view() {
  /* select *: org_public_cap_pct arrives with migration 037. */
  const [p] = await sql`select * from platform_billing where id = true`;
  const key = await platformKey();
  const info = key ? await describeOpenRouterKey(key) : null;

  const now = new Date();
  const monthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)).toISOString();
  const [orgs, billing, usage, requests] = await Promise.all([
    listOrgs(),
    sql`
      select b.*, k.provider as key_provider, o.signed_up
      from org_billing b
      left join org_model_keys k on k.org_id = b.org_id
      left join organizations o  on o.id = b.org_id
    `,
    sql`
      select org_id, count(*)::int as calls,
             coalesce(sum(input_tokens), 0)::bigint  as input,
             coalesce(sum(output_tokens), 0)::bigint as output,
             -- What the platform paid OpenRouter: own-key calls cost it nothing.
             coalesce(sum(cost_usd) filter (where via = 'openrouter'), 0) as usd,
             coalesce(sum(charged_usd), 0)            as charged,
             coalesce(sum(cost_usd) filter (where charged_usd is not null), 0) as charged_cost,
             count(*) filter (where via <> 'openrouter')::int as own_calls
      from llm_usage where at >= ${monthStart}
      group by org_id
    `,
    sql`
      select r.id, r.org_id, o.name as org_name, r.amount_usd, r.note, r.status, r.created_at, r.handled_at,
             u.username, u.phone, h.username as handled_by
      from token_requests r
      left join organizations o on o.id = r.org_id
      left join users u on u.id = r.requested_by
      left join users h on h.id = r.handled_by
      order by (r.status = 'open') desc, r.created_at desc
      limit 100
    `.catch(() => []),
  ]);
  const own = new Map(billing.map((r) => [r.org_id, r.default_model || '']));
  const money = new Map(billing.map((r) => [r.org_id, r]));
  const used = new Map(usage.map((u) => [u.org_id, u]));
  const round = (v) => Math.round(Number(v || 0) * 10000) / 10000;
  const ceiling = p && p.monthly_ceiling_usd != null ? Number(p.monthly_ceiling_usd) : 50;
  const defaultModel = (p && p.default_model) || '';
  const spent = round(await monthSpendUsd({ fresh: true }).catch(() => 0));
  const publicPct = p && p.org_public_cap_pct != null ? Number(p.org_public_cap_pct) : 50;
  const num = (v) => (v === null || v === undefined ? null : Number(v));

  const charged = round(usage.reduce((a, u) => a + Number(u.charged || 0), 0));
  const rows = orgs.map((o) => {
      const u = used.get(o.id);
      const usd = round(u && u.usd);
      const m = money.get(o.id);
      const markupPct = m ? Number(m.markup_pct || 0) : 0;
      const cap = num(m && m.monthly_cap_usd);
      return {
        id: o.id,
        name: o.name,
        members: o.members,
        agents: o.agents,
        signedUp: !!(m && m.signed_up),
        // Where its models come from: 'platform' | 'anthropic' | 'openai' | null (not chosen yet).
        source: (m && m.model_source) || null,
        // The provider of its own key, when it saved one (it may be on the platform's tokens anyway).
        keyProvider: (m && m.key_provider) || null,
        platformEnabled: !!(m && m.platform_enabled),
        model: own.get(o.id) || '',
        runsOn: own.get(o.id) || defaultModel,
        markupPct,
        // What it may be charged on the platform's tokens this month; null: no cap of its own.
        monthlyCapUsd: cap,
        capReached: cap !== null && Number((u && u.charged) || 0) >= cap,
        // What strangers on its chatbots may spend this month: its own cap, or the platform's share.
        publicCapUsd: num(m && m.public_monthly_cap_usd),
        publicCapEffectiveUsd: num(m && m.public_monthly_cap_usd) !== null
          ? num(m.public_monthly_cap_usd) : (publicPct < 100 && ceiling > 0 ? round(ceiling * publicPct / 100) : null),
        month: {
          calls: u ? u.calls : 0,
          ownKeyCalls: u ? u.own_calls : 0,
          input: u ? Number(u.input) : 0,
          output: u ? Number(u.output) : 0,
          usd,
          charged: round(u && u.charged),
          profit: round(Number((u && u.charged) || 0) - Number((u && u.charged_cost) || 0)),
          share: ceiling > 0 ? usd / ceiling : null,
        },
      };
    }).sort((a, b) => b.month.usd - a.month.usd || a.name.localeCompare(b.name));

  /* The caps given out, against the ceiling: past it, the ceiling stops everyone before their caps do. */
  const capsTotal = round(rows.filter((o) => o.platformEnabled && o.monthlyCapUsd !== null).reduce((a, o) => a + o.monthlyCapUsd, 0));
  const uncapped = rows.filter((o) => o.platformEnabled && o.source === 'platform' && o.monthlyCapUsd === null).length;

  return {
    key: { set: !!key, hint: (p && p.key_hint) || '', updatedAt: (p && p.updated_at) || null, info },
    defaultModel,
    ceilingUsd: ceiling,
    publicCapPct: publicPct,
    stopMessage: {
      he: (p && p.stop_message_he) || '',
      en: (p && p.stop_message_en) || '',
      defaults: STOP_MESSAGE_DEFAULT,
    },
    month: {
      from: monthStart,
      usd: spent,
      charged,
      profit: round(charged - usage.reduce((a, u) => a + Number(u.charged_cost || 0), 0)),
      calls: usage.reduce((a, u) => a + u.calls, 0),
      input: usage.reduce((a, u) => a + Number(u.input), 0),
      output: usage.reduce((a, u) => a + Number(u.output), 0),
      share: ceiling > 0 ? Math.min(spent / ceiling, 1) : null,
    },
    caps: { totalUsd: capsTotal, uncapped },
    orgs: rows,
    requests: requests.map((r) => ({
      id: Number(r.id), orgId: r.org_id, orgName: r.org_name || '', username: r.username || '', phone: r.phone || '',
      amountUsd: r.amount_usd === null ? null : Number(r.amount_usd), note: r.note || '', status: r.status,
      at: r.created_at, handledAt: r.handled_at || null, handledBy: r.handled_by || null,
    })),
  };
}

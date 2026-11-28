import { sql } from '../_db.js';
import { requireSession } from '../_auth.js';
import { member, isOrgAdmin } from '../_access.js';
import { errorReply } from '../_orgs.js';
import { checkKey, providerModels, PROVIDERS } from '../_providers.js';
import { orgRoute, saveOrgKey, forgetOrgRoute } from '../_llm.js';
import { rateLimit, clientIp } from '../_throttle.js';

/**
 * Where an organization's models come from, for Settings › Models.
 *
 * Its admin chooses between its own key (Claude or OpenAI: under its own
 * control, paid to the provider, free on 8legs) and tokens bought from the
 * platform admin (any OpenRouter model, once the platform admin turns them
 * on). Every member can read where things stand; only the admin changes it.
 * The key itself never comes back: only its last four characters.
 *
 *   GET                                     → the state (see view())
 *   GET ?models=1                           → { models } the stored key reaches
 *   POST { action: 'check', provider, apiKey } → { ok, models } or { ok: false, why } — nothing saved
 *   PUT  { provider, apiKey?, defaultModel? } → runs on that key; with no apiKey the stored one,
 *                                              which must be that provider's
 *   PUT  { source: 'platform' }             → back on the platform's tokens, when they are on
 *   DELETE                                  → removes the key
 *   POST { action: 'request-tokens', amountUsd?, note?, lang? }
 *                                           → { request, mailto } — a request the platform admin
 *                                              sees, and the email to send them
 */
export const TOKENS_EMAIL = 'oribasson25@gmail.com';

export default async function handler(req, res) {
  const user = await requireSession(req, res);
  if (!user) return;
  const me = await member(user);
  if (!me || !me.orgId) return res.status(401).json({ error: 'unauthorized' });
  const orgId = me.orgId;
  const canManage = isOrgAdmin(me) || me.isPlatformAdmin;

  try {
    if (req.method === 'GET') {
      if (req.query && req.query.models) {
        const route = await orgRoute(orgId);
        if (!route.key || !route.provider) return res.json({ models: [] });
        return res.json({ models: await providerModels({ provider: route.provider, key: route.key }) });
      }
      return res.json(await view(orgId, canManage));
    }

    if (!canManage) return res.status(403).json({ error: 'Only the organization\'s admin can change where its models come from.' });
    const b = req.body || {};

    if (req.method === 'POST' && b.action === 'check') {
      if (!(await keyChecksLeft(req, orgId))) return res.status(429).json({ error: 'Too many checks. Wait a while and try again.' });
      const provider = String(b.provider || '');
      const result = await checkKey({ provider, key: String(b.apiKey || '').trim() });
      return res.json(result.ok ? { ok: true, models: result.models, suggested: suggestedModel(provider, result.models) } : result);
    }

    if (req.method === 'POST' && b.action === 'request-tokens') {
      if (!(await rateLimit(`token-request:${orgId}`, 5, 3600, { failOpen: true }))) {
        return res.status(429).json({ error: 'You already sent a few requests. Wait a little before sending another.' });
      }
      const amount = b.amountUsd === undefined || b.amountUsd === null || b.amountUsd === '' ? null : Math.round(Number(b.amountUsd) * 100) / 100;
      if (amount !== null && (!Number.isFinite(amount) || amount <= 0 || amount > 100000)) {
        return res.status(400).json({ error: 'The amount is in dollars, like 50, or leave it empty.' });
      }
      const note = String(b.note || '').trim().slice(0, 1000);
      const [row] = await sql`
        insert into token_requests (org_id, requested_by, amount_usd, note)
        values (${orgId}, ${me.userId}, ${amount}, ${note})
        returning id, amount_usd, note, created_at
      `;
      const [who] = await sql`
        select u.username, u.phone, o.name as org_name
        from users u join organizations o on o.id = u.org_id where u.id = ${me.userId}
      `;
      return res.status(201).json({
        request: { id: Number(row.id), amountUsd: row.amount_usd === null ? null : Number(row.amount_usd), note: row.note, at: row.created_at },
        mailto: tokenEmail({ lang: b.lang, orgId, orgName: (who && who.org_name) || '', username: (who && who.username) || me.username, phone: (who && who.phone) || '', amount, note }),
      });
    }

    if (req.method === 'PUT' && b.source === 'platform') {
      const [row] = await sql`select platform_enabled from org_billing where org_id = ${orgId}`;
      if (!row || !row.platform_enabled) {
        return res.status(409).json({ error: '8Legs tokens are not active for your organization yet. Send a request to buy them first.', code: 'PLATFORM_OFF' });
      }
      await sql`update org_billing set model_source = 'platform', updated_at = now() where org_id = ${orgId}`;
      forgetOrgRoute(orgId);
      return res.json(await view(orgId, canManage));
    }

    if (req.method === 'PUT') {
      const provider = String(b.provider || '');
      if (!PROVIDERS.includes(provider)) return res.status(400).json({ error: 'Choose Claude or OpenAI.' });
      const apiKey = String(b.apiKey || '').trim();
      let models;
      if (apiKey) {
        if (!(await keyChecksLeft(req, orgId))) return res.status(429).json({ error: 'Too many checks. Wait a while and try again.' });
        const checked = await checkKey({ provider, key: apiKey });
        if (!checked.ok) return res.status(400).json({ error: checked.why });
        models = checked.models;
      } else {
        const route = await orgRoute(orgId);
        if (!route.key || route.provider !== provider) return res.status(400).json({ error: 'Paste the key.' });
        try { models = await providerModels({ provider, key: route.key }); } catch (err) {
          return res.status(400).json({ error: `${provider === 'anthropic' ? 'Anthropic' : 'OpenAI'} answered: ${err.message}` });
        }
      }
      const wanted = String(b.defaultModel || '').trim();
      if (wanted && !models.some((m) => m.id === wanted)) return res.status(400).json({ error: `This key does not reach the model "${wanted.slice(0, 100)}".` });
      const defaultModel = wanted || suggestedModel(provider, models);
      await saveOrgKey(orgId, { provider, key: apiKey, defaultModel }, me.userId);
      await sql`
        insert into org_billing (org_id, model_source, updated_at) values (${orgId}, ${provider}, now())
        on conflict (org_id) do update set model_source = excluded.model_source, updated_at = now()
      `;
      forgetOrgRoute(orgId);
      return res.json(await view(orgId, canManage));
    }

    if (req.method === 'DELETE') {
      await sql`delete from org_model_keys where org_id = ${orgId}`;
      /* What it ran on goes too: back to the platform's tokens when they are on, otherwise to nothing. */
      await sql`
        update org_billing
           set model_source = case when platform_enabled then 'platform' else null end, updated_at = now()
         where org_id = ${orgId} and model_source in ('anthropic', 'openai')
      `;
      forgetOrgRoute(orgId);
      return res.json(await view(orgId, canManage));
    }
  } catch (err) {
    return errorReply(res, err);
  }
  return res.status(405).end();
}

/*
 * Each check calls the provider with a key somebody pasted. Sign-up is open,
 * so without a brake this would test stolen keys in bulk from 8legs' servers:
 * a few per organization, and a few per address across every organization,
 * refused when the count cannot be read.
 */
async function keyChecksLeft(req, orgId) {
  const [perOrg, perIp] = await Promise.all([
    rateLimit(`key-check:${orgId}`, 10, 3600),
    rateLimit(`key-check-ip:${clientIp(req)}`, 15, 3600),
  ]);
  return perOrg && perIp;
}

/* The model a new key runs on unless its admin picks another: a capable, fairly priced one it reaches. */
const PREFERRED = {
  anthropic: ['claude-sonnet-5-5', 'claude-sonnet-5', 'claude-opus-5-5', 'claude-sonnet-4-6', 'claude-haiku-5-5'],
  openai: ['gpt-5.1', 'gpt-5', 'gpt-4.1', 'gpt-4o'],
};
export function suggestedModel(provider, models) {
  const ids = new Set((models || []).map((m) => m.id));
  return (PREFERRED[provider] || []).find((id) => ids.has(id)) || ((models || [])[0] && models[0].id) || '';
}

async function view(orgId, canManage) {
  const now = new Date();
  const monthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)).toISOString();
  const [[row], [request], [used]] = await Promise.all([
    sql`
      select o.id, o.name, b.model_source, coalesce(b.platform_enabled, false) as platform_enabled, b.monthly_cap_usd,
             coalesce(nullif(b.default_model, ''), p.default_model, '') as platform_model,
             k.provider, k.key_hint, k.default_model as key_model, k.checked_at
      from organizations o
      left join org_billing b       on b.org_id = o.id
      left join org_model_keys k    on k.org_id = o.id
      left join platform_billing p  on p.id = true
      where o.id = ${orgId}
    `,
    sql`
      select id, amount_usd, note, created_at from token_requests
      where org_id = ${orgId} and status = 'open' order by created_at desc limit 1
    `,
    sql`
      select coalesce(sum(charged_usd), 0) as usd from llm_usage
      where org_id = ${orgId} and via = 'openrouter' and at >= ${monthStart}
    `,
  ]);
  if (!row) return { source: null };
  const cap = row.monthly_cap_usd === null || row.monthly_cap_usd === undefined ? null : Number(row.monthly_cap_usd);
  return {
    org: { id: row.id, name: row.name },
    source: row.model_source || null,
    canManage: !!canManage,
    platform: {
      enabled: !!row.platform_enabled,
      model: row.platform_model || '',
      monthlyCapUsd: cap,
      usedThisMonthUsd: Math.round(Number((used && used.usd) || 0) * 100) / 100,
    },
    key: row.provider ? {
      provider: row.provider,
      hint: row.key_hint || '',
      defaultModel: row.key_model || '',
      checkedAt: row.checked_at || null,
    } : null,
    request: request ? {
      id: Number(request.id),
      amountUsd: request.amount_usd === null ? null : Number(request.amount_usd),
      note: request.note,
      at: request.created_at,
    } : null,
    email: TOKENS_EMAIL,
  };
}

/** The email that asks the platform admin for tokens, as a mailto: link. */
export function tokenEmail({ lang, orgId, orgName, username, phone, amount, note }) {
  const he = lang === 'he';
  const amountText = amount === null || amount === undefined ? (he ? '___' : '___') : `$${amount}`;
  const subject = he ? `בקשה לרכישת טוקנים: ${orgName}` : `Token purchase request: ${orgName}`;
  const body = he
    ? [
      'היי אורי,',
      '',
      'אני רוצה לרכוש טוקנים ל-8Legs.',
      '',
      `ארגון: ${orgName} (${orgId})`,
      `משתמש אדמין: ${username}`,
      `טלפון: ${phone}`,
      `סכום מבוקש: ${amountText}`,
      `הערות: ${note || '___'}`,
      '',
      'תודה',
    ]
    : [
      'Hi Ori,',
      '',
      'I would like to buy tokens for 8Legs.',
      '',
      `Organization: ${orgName} (${orgId})`,
      `Admin user: ${username}`,
      `Phone: ${phone}`,
      `Requested amount: ${amountText}`,
      `Notes: ${note || '___'}`,
      '',
      'Thanks',
    ];
  return `mailto:${TOKENS_EMAIL}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body.join('\n'))}`;
}

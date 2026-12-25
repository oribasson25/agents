/**
 * The model gateway: every call to a model goes through here.
 *
 * Where it goes depends on the organization's model source (api/_settings.js):
 *
 *   'platform'   the platform's one OpenRouter key, which never leaves the
 *                server, on any OpenRouter model, once the platform admin has
 *                turned the platform's tokens on for the organization
 *   'anthropic'  the organization's own key (org_model_keys, sealed), through
 *   'openai'     api/_providers.js; free on 8legs
 *   null         nowhere: the call is refused (NOT_SET_UP)
 *
 * Callers send the chat-completions shape (OpenRouter's, which is OpenAI's)
 * and get that shape back, whichever provider answered.
 *
 * Money, before each call on the platform's tokens: what the call can cost at
 * most is HELD, in one statement, against everything that may refuse it — the
 * platform's monthly ceiling, the share of it one organization's strangers may
 * use, the monthly cap the platform admin gave the organization, and the
 * monthly limits its admin set on the item and on the member. Any one refuses
 * the call, with a message, and nothing is sent. Holding (rather than only
 * checking) is what stops fifty calls sent at once from all going through.
 * On an organization's own key only its admin's limits apply: the money is
 * its own.
 *
 * After the call, the hold is settled to what the call really cost: the
 * llm_usage row is written and the monthly counters (llm_month_spend) moved
 * on, in one statement. On the platform's tokens the organization is charged
 * OpenRouter's cost plus its markup, and the platform admin bills it from the
 * report; on an own key the cost is the provider's list price, an estimate
 * for the organization's own limits, and nobody is charged. A call that failed
 * gives its hold back, and is still counted when it cost something.
 *
 * Where it cannot tell, it refuses: a database that cannot be read means no
 * call is made (money fails closed), except while migration 037 has not run
 * yet, when the older sum-based checks are used.
 */
import { sql } from './_db.js';
import { seal, unseal } from './_connections.js';
import { logError } from './_errorLog.js';
import { providerChat, providerModels, catalogIdOf, OPENAI_BASE } from './_providers.js';

/* Overridable for local testing against a stand-in server; never set in production. */
export const OPENROUTER_BASE = (process.env.OPENROUTER_BASE_URL || 'https://openrouter.ai/api/v1').replace(/\/$/, '');

/*
 * Zero data retention on the platform's tokens: every chat request asks
 * OpenRouter to route only to endpoints that keep nothing (provider.zdr), so
 * the promise to customers does not rest on the account's settings alone.
 * OPENROUTER_ZDR=off turns it off (say, to reach a model no ZDR endpoint
 * serves); anything else, or nothing, keeps it on.
 */
export const OPENROUTER_ZDR = String(process.env.OPENROUTER_ZDR || '').trim().toLowerCase() !== 'off';
export function withZdr(request) {
  if (!OPENROUTER_ZDR) return request;
  return { ...request, provider: { ...(request.provider || {}), zdr: true } };
}

const fail = (message, code, status) => Object.assign(new Error(message), { code, status });

/* ─────────────────── the platform's settings ─────────────────── */

let platformCache = null;   // { at, key, defaultModel, ceiling, publicPct, stopHe, stopEn }
const PLATFORM_TTL_MS = 30_000;

async function platform() {
  if (platformCache && Date.now() - platformCache.at < PLATFORM_TTL_MS) return platformCache;
  let row = null;
  try {
    [row] = await sql`select * from platform_billing where id = true`;
  } catch (err) {
    console.warn('[llm] could not read the platform settings:', err.message);
  }
  let key = '';
  try { key = row && row.openrouter_key ? String(unseal(row.openrouter_key) || '') : ''; } catch (err) {
    console.warn('[llm] the stored OpenRouter key cannot be read:', err.message);
  }
  let cartesiaKey = '';
  try { cartesiaKey = row && row.cartesia_key ? String(unseal(row.cartesia_key) || '') : ''; } catch (err) {
    console.warn('[llm] the stored Cartesia key cannot be read:', err.message);
  }
  let livekitSecret = '';
  try { livekitSecret = row && row.livekit_secret ? String(unseal(row.livekit_secret) || '') : ''; } catch (err) {
    console.warn('[llm] the stored LiveKit secret cannot be read:', err.message);
  }
  const pct = row && row.org_public_cap_pct != null && Number.isFinite(Number(row.org_public_cap_pct)) ? Number(row.org_public_cap_pct) : 50;
  platformCache = {
    at: Date.now(),
    key,
    cartesiaKey,
    cartesiaHint: (row && row.cartesia_key_hint) || '',
    livekit: {
      url: (row && row.livekit_url) || '',
      key: (row && row.livekit_key) || '',
      secret: livekitSecret,
      hint: (row && row.livekit_secret_hint) || '',
      minutesCap: row && row.meeting_minutes_cap != null && Number.isFinite(Number(row.meeting_minutes_cap)) ? Number(row.meeting_minutes_cap) : 5000,
    },
    defaultModel: (row && row.default_model) || '',
    ceiling: row && row.monthly_ceiling_usd != null ? Number(row.monthly_ceiling_usd) : 50,
    publicPct: pct,
    stopHe: (row && row.stop_message_he) || '',
    stopEn: (row && row.stop_message_en) || '',
  };
  return platformCache;
}

/** The platform's OpenRouter key, or '' when none is set. */
export async function platformKey() {
  return (await platform()).key;
}

/** Stores the platform's OpenRouter key (sealed). An empty key removes it. */
export async function savePlatformKey(key, userId) {
  const k = String(key || '').trim();
  await sql`
    update platform_billing
    set openrouter_key = ${k ? seal(k) : ''}, key_hint = ${k ? k.slice(-4) : ''},
        updated_by = ${userId || null}, updated_at = now()
    where id = true
  `;
  platformCache = null;
}

/** The platform's Cartesia key (text to speech, api/_cartesia.js), or '' when none is set. */
export async function platformCartesiaKey() {
  return (await platform()).cartesiaKey;
}

/** The last four characters of the stored Cartesia key, or ''. */
export async function platformCartesiaHint() {
  return (await platform()).cartesiaHint;
}

/** Stores the platform's Cartesia key (sealed; migration 063). An empty key removes it. */
export async function savePlatformCartesiaKey(key, userId) {
  const k = String(key || '').trim();
  await sql`
    update platform_billing
    set cartesia_key = ${k ? seal(k) : ''}, cartesia_key_hint = ${k ? k.slice(-4) : ''},
        updated_by = ${userId || null}, updated_at = now()
    where id = true
  `;
  platformCache = null;
}

/**
 * The platform's LiveKit project, where meetings run (api/_meetings.js):
 * `{ url, key, secret, hint, minutesCap }`, each '' when not set.
 */
export async function platformLivekit() {
  return (await platform()).livekit;
}

/**
 * Stores the platform's LiveKit project (the secret sealed; migration 074).
 * Empty values remove it. `minutesCap`, when given, is the month's minutes
 * new meetings stop short of.
 */
export async function savePlatformLivekit({ url, key, secret, minutesCap }, userId) {
  if (minutesCap !== undefined) {
    await sql`update platform_billing set meeting_minutes_cap = ${Math.round(Number(minutesCap))}, updated_by = ${userId || null}, updated_at = now() where id = true`;
  }
  if (url !== undefined) {
    const u = String(url || '').trim();
    const k = String(key || '').trim();
    const s = String(secret || '').trim();
    const on = !!(u && k && s);
    await sql`
      update platform_billing
      set livekit_url = ${on ? u : ''}, livekit_key = ${on ? k : ''}, livekit_secret = ${on ? seal(s) : ''},
          livekit_secret_hint = ${on ? s.slice(-4) : ''}, updated_by = ${userId || null}, updated_at = now()
      where id = true
    `;
  }
  platformCache = null;
}

/**
 * The platform's default model, monthly ceiling (USD, more than 0), stop
 * message, and the share of the ceiling (percent) one organization's
 * strangers may use up.
 */
export async function savePlatformSettings({ defaultModel, monthlyCeilingUsd, stopMessageHe, stopMessageEn, orgPublicCapPct }, userId) {
  if (stopMessageHe !== undefined || stopMessageEn !== undefined) {
    await sql`
      update platform_billing
      set stop_message_he = coalesce(${stopMessageHe === undefined ? null : String(stopMessageHe).trim().slice(0, 500)}, stop_message_he),
          stop_message_en = coalesce(${stopMessageEn === undefined ? null : String(stopMessageEn).trim().slice(0, 500)}, stop_message_en),
          updated_by = ${userId || null}, updated_at = now()
      where id = true
    `;
  }
  if (defaultModel !== undefined) {
    await sql`update platform_billing set default_model = ${String(defaultModel || '').trim()}, updated_by = ${userId || null}, updated_at = now() where id = true`;
  }
  if (monthlyCeilingUsd !== undefined) {
    await sql`update platform_billing set monthly_ceiling_usd = ${Number(monthlyCeilingUsd)}, updated_by = ${userId || null}, updated_at = now() where id = true`;
  }
  if (orgPublicCapPct !== undefined) {
    await sql`update platform_billing set org_public_cap_pct = ${Number(orgPublicCapPct)}, updated_by = ${userId || null}, updated_at = now() where id = true`;
  }
  platformCache = null;
}

export const orHeaders = (key) => ({
  'Content-Type': 'application/json',
  Authorization: `Bearer ${key}`,
  // How the calls are labelled on OpenRouter's own activity page.
  'HTTP-Referer': 'https://www.8legs.world',
  'X-Title': '8Legs.ai',
});

/**
 * What OpenRouter says about a key: whether it works, its limit and what is
 * left of it, and the workspace budget (guardrail) that applies to it.
 */
export async function describeOpenRouterKey(key, { fetchImpl = fetch } = {}) {
  if (!key) return { ok: false, why: 'No key.' };
  try {
    const r = await fetchImpl(`${OPENROUTER_BASE}/key`, { headers: orHeaders(key) });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) return { ok: false, why: (d.error && d.error.message) || `OpenRouter answered ${r.status}.` };
    const k = d.data || {};
    const num = (v) => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));
    const budget = k.effective_budget && typeof k.effective_budget === 'object' ? k.effective_budget : null;
    return {
      ok: true,
      label: k.label || '',
      limit: num(k.limit),
      limitRemaining: num(k.limit_remaining),
      limitReset: k.limit_reset || null,
      usage: num(k.usage),
      usageMonthly: num(k.usage_monthly),
      budget,
      isManagementKey: !!k.is_management_key,
    };
  } catch (err) {
    return { ok: false, why: err.message };
  }
}

/* ─────────────────── the catalog ─────────────────── */

let catalogCache = null;   // { at, models }
const CATALOG_TTL_MS = 10 * 60_000;

/**
 * OpenRouter's models, with what each costs (USD per million tokens) and what
 * it can do. Public: needs no key.
 */
export async function openRouterModels({ fetchImpl = fetch } = {}) {
  if (catalogCache && Date.now() - catalogCache.at < CATALOG_TTL_MS) return catalogCache.models;
  const r = await fetchImpl(`${OPENROUTER_BASE}/models`);
  const d = await r.json().catch(() => ({}));
  if (!r.ok || !Array.isArray(d.data)) throw new Error((d.error && d.error.message) || `OpenRouter's model list answered ${r.status}`);
  const perM = (v) => {
    const n = Number(v);
    return Number.isFinite(n) && n >= 0 ? Math.round(n * 1e6 * 10000) / 10000 : null;
  };
  const models = d.data.map((m) => {
    const params = Array.isArray(m.supported_parameters) ? m.supported_parameters : [];
    const inputs = (m.architecture && Array.isArray(m.architecture.input_modalities)) ? m.architecture.input_modalities : [];
    return {
      id: m.id,
      name: m.name || m.id,
      contextLength: m.context_length || null,
      inputPerM: perM(m.pricing && m.pricing.prompt),
      outputPerM: perM(m.pricing && m.pricing.completion),
      tools: params.includes('tools'),
      structured: params.includes('structured_outputs'),
      images: inputs.includes('image'),
      files: inputs.includes('file'),
      maxOutput: (m.top_provider && Number(m.top_provider.max_completion_tokens)) || null,
      // For the admin's model picker: when OpenRouter added it, the start of
      // its description, and the day OpenRouter stops serving it, if set.
      created: Number(m.created) || null,
      about: String(m.description || '')
        .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')   // markdown links → their words
        .replace(/[*_`#]+/g, '')
        .replace(/\s+/g, ' ').trim().slice(0, 220),
      expires: m.expiration_date || null,
    };
  }).sort((a, b) => a.id.localeCompare(b.id));
  catalogCache = { at: Date.now(), models };
  return models;
}

/** One model from the catalog, or null (also null when the catalog cannot be read). */
export async function modelInfo(id, { fetchImpl = fetch } = {}) {
  try { return (await openRouterModels({ fetchImpl })).find((m) => m.id === id) || null; } catch { return null; }
}

/* ─────────────────── what a call can cost ─────────────────── */

/* USD per million tokens, for a model the catalog has no price for (or before
   this instance has read the catalog). On the high side on purpose: it only
   decides how much is held while the call runs, never what is charged. */
const FALLBACK_PRICE = { input: 10, output: 40 };
const DEFAULT_MAX_OUT = 4096;
const round6 = (v) => Math.round(Number(v) * 1e6) / 1e6;

/* Characters of text a request sends; a picture or a file counts as ~1,500 tokens. */
function requestChars(body) {
  let chars = 0;
  const add = (c) => {
    if (typeof c === 'string') chars += c.length;
    else if (Array.isArray(c)) for (const part of c) add(part && typeof part === 'object' ? (part.type === 'text' ? part.text : 4500) : part);
    else if (typeof c === 'number') chars += c;
  };
  for (const m of (body && Array.isArray(body.messages) ? body.messages : [])) {
    if (!m) continue;
    add(m.content);
    if (m.tool_calls) { try { chars += JSON.stringify(m.tool_calls).length; } catch { /* left out */ } }
  }
  if (body && body.tools) { try { chars += JSON.stringify(body.tools).length; } catch { /* left out */ } }
  return chars;
}

/**
 * The most a request can cost at OpenRouter, in USD, as well as it can be
 * told before it is sent: its text at ~3 characters a token, and every token
 * it allows the answer.
 */
export function estimateCostUsd(model, body) {
  const m = catalogCache && catalogCache.models.find((x) => x.id === model);
  const price = m && m.inputPerM != null && m.outputPerM != null ? { input: m.inputPerM, output: m.outputPerM } : FALLBACK_PRICE;
  const inTokens = Math.ceil(requestChars(body) / 3) + 50;
  const asked = Number(body && (body.max_tokens || body.max_completion_tokens));
  const outTokens = Number.isFinite(asked) && asked > 0 ? Math.min(asked, 128000) : DEFAULT_MAX_OUT;
  return round6((inTokens * price.input + outTokens * price.output) / 1e6);
}

/* ─────────────────── the monthly ceiling ─────────────────── */

const monthStart = (now = new Date()) => new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)).toISOString();
const monthKey = (now = new Date()) => monthStart(now).slice(0, 10);

/* Migration 037 adds the counters. Until it has run, this instance uses the
   older sums; it looks again after a few minutes. */
let countersMissingAt = 0;
const COUNTERS_RETRY_MS = 5 * 60_000;
const countersReady = () => !countersMissingAt || Date.now() - countersMissingAt > COUNTERS_RETRY_MS;
const isMissingSchema = (err) => !!err && (err.code === '42P01' || err.code === '42703');

let spendCache = null;   // { at, month, usd }
const SPEND_TTL_MS = 15_000;

/** What the platform has spent through OpenRouter this calendar month (UTC), in USD. */
export async function monthSpendUsd({ fresh = false } = {}) {
  const month = monthStart();
  if (!fresh && spendCache && spendCache.month === month && Date.now() - spendCache.at < SPEND_TTL_MS) return spendCache.usd;
  let usd = 0;
  try {
    let row = null;
    if (countersReady()) {
      try {
        [row] = await sql`select spent_usd as usd from llm_month_spend where scope = 'platform' and key = '' and month = ${monthKey()}::date`;
        if (!row) row = { usd: 0 };
      } catch (err) {
        if (!isMissingSchema(err)) throw err;
        countersMissingAt = Date.now();
      }
    }
    if (!row) [row] = await sql`select coalesce(sum(cost_usd), 0) as usd from llm_usage where at >= ${month}`;
    usd = Number(row && row.usd) || 0;
  } catch (err) {
    console.warn('[llm] could not read this month\'s spend:', err.message);
    throw fail(BILLING_UNAVAILABLE_MESSAGE, 'BILLING_UNAVAILABLE', 503);
  }
  spendCache = { at: Date.now(), month, usd };
  return usd;
}

/** Drops this instance's copy of the month's spend, after the counters were set back. */
export function forgetSpend() {
  spendCache = null;
}

export const BUDGET_MESSAGE = 'The platform\'s model budget for this month is used up. It starts again on the 1st.';
export const ORG_PUBLIC_CAP_MESSAGE = 'This organization\'s agents reached their share of the platform\'s model budget for this month.';
export const ORG_CAP_MESSAGE = 'Your organization reached its monthly limit on 8Legs tokens. It starts again on the 1st, or ask 8Legs to raise it.';
export const NOT_SET_UP_MESSAGE = 'Your organization has not set up AI models yet. Its admin can do it in Settings › Models.';
export const PLATFORM_OFF_MESSAGE = 'Your organization\'s 8Legs tokens are not active. Its admin can buy tokens, or connect its own Claude or OpenAI key, in Settings › Models.';
export const ITEM_LIMIT_MESSAGE = 'This reached its monthly model limit. It starts again on the 1st, or when the organization\'s admin raises it.';
export const MEMBER_LIMIT_MESSAGE = 'You reached your monthly model limit. Ask your organization\'s admin to raise it.';
export const BILLING_UNAVAILABLE_MESSAGE = 'The model budget cannot be checked right now. Try again in a moment.';

/* ─────────────────── where an organization's calls go ─────────────────── */

/*
 * The organization a call is charged to: the one named, or the person's. A
 * database that cannot say whose it is refuses the call: a call that belongs
 * to no organization runs on the platform's tokens, so guessing "none" would
 * let anyone's call through on them.
 */
async function orgFor(cfg, meta = {}) {
  const named = meta.orgId || (cfg && cfg.orgId);
  if (named) return named;
  try {
    return (await orgOf(meta.userId || meta.ownerId)) || null;
  } catch (err) {
    console.error('[llm] could not read whose organization a call is:', err.message);
    throw fail(BILLING_UNAVAILABLE_MESSAGE, 'BILLING_UNAVAILABLE', 503);
  }
}

const routeCache = new Map();   // org id -> { at, route }
const ROUTE_TTL_MS = 30_000;

/**
 * Where one organization's calls go: `{ source, platformEnabled, provider,
 * key, defaultModel }`. A call that belongs to no organization runs on the
 * platform's tokens (only the platform's own ceiling applies).
 */
export async function orgRoute(orgId) {
  /* A call that belongs to no organization reaches nothing: with sign-up open,
     "no organization" must never mean "the platform's tokens". */
  if (!orgId) return { source: null, platformEnabled: false, provider: null, key: '', defaultModel: '' };
  const hit = routeCache.get(orgId);
  if (hit && Date.now() - hit.at < ROUTE_TTL_MS) return hit.route;
  let row;
  try {
    [row] = await sql`
      select b.model_source, coalesce(b.platform_enabled, false) as platform_enabled,
             k.provider, k.api_key, k.default_model
      from organizations o
      left join org_billing b    on b.org_id = o.id
      left join org_model_keys k on k.org_id = o.id
      where o.id = ${orgId}
    `;
  } catch (err) {
    console.error('[llm] could not read where an organization\'s calls go:', err.message);
    throw fail(BILLING_UNAVAILABLE_MESSAGE, 'BILLING_UNAVAILABLE', 503);
  }
  let key = '';
  if (row && row.api_key) {
    try { key = String(unseal(row.api_key) || ''); } catch (err) {
      console.warn('[llm] an organization\'s model key cannot be read:', err.message);
    }
  }
  const route = {
    source: (row && row.model_source) || null,
    platformEnabled: !!(row && row.platform_enabled),
    provider: (row && row.provider) || null,
    key,
    defaultModel: (row && row.default_model) || '',
  };
  routeCache.set(orgId, { at: Date.now(), route });
  return route;
}

/** Forgets what this instance read about an organization's route, after its admin changes it. */
export function forgetOrgRoute(orgId) {
  if (orgId) routeCache.delete(orgId); else routeCache.clear();
  if (orgId) modelListCache.delete(orgId); else modelListCache.clear();
}

/**
 * Stores an organization's own key (sealed) and the model it runs on by
 * default. `key` empty keeps the stored one (to change only the model).
 */
export async function saveOrgKey(orgId, { provider, key, defaultModel }, userId) {
  const k = String(key || '').trim();
  if (k) {
    await sql`
      insert into org_model_keys (org_id, provider, api_key, key_hint, default_model, checked_at, updated_by, updated_at)
      values (${orgId}, ${provider}, ${seal(k)}, ${k.slice(-4)}, ${String(defaultModel || '')}, now(), ${userId || null}, now())
      on conflict (org_id) do update
        set provider = excluded.provider, api_key = excluded.api_key, key_hint = excluded.key_hint,
            default_model = excluded.default_model, checked_at = now(), updated_by = excluded.updated_by, updated_at = now()
    `;
  } else {
    await sql`
      update org_model_keys set default_model = ${String(defaultModel || '')}, updated_by = ${userId || null}, updated_at = now()
      where org_id = ${orgId}
    `;
  }
  forgetOrgRoute(orgId);
}

const modelListCache = new Map();   // org id -> { at, ids: Set }
const MODEL_LIST_TTL_MS = 10 * 60_000;

/* The model ids an organization's own key reaches, or null when they cannot be read right now. */
async function ownModelIds(orgId, route, fetchImpl) {
  const hit = modelListCache.get(orgId);
  if (hit && Date.now() - hit.at < MODEL_LIST_TTL_MS) return hit.ids;
  try {
    const ids = new Set((await providerModels({ provider: route.provider, key: route.key, fetchImpl })).map((m) => m.id));
    modelListCache.set(orgId, { at: Date.now(), ids });
    return ids;
  } catch {
    return null;
  }
}

/* ─────────────────── holding ─────────────────── */

const SCOPE_REFUSALS = {
  platform: () => fail(BUDGET_MESSAGE, 'BUDGET', 402),
  'org-public': () => fail(ORG_PUBLIC_CAP_MESSAGE, 'ORG_PUBLIC_CAP', 402),
  org: () => fail(ORG_CAP_MESSAGE, 'ORG_CAP', 402),
  item: () => fail(ITEM_LIMIT_MESSAGE, 'ITEM_LIMIT', 402),
  member: () => fail(MEMBER_LIMIT_MESSAGE, 'MEMBER_LIMIT', 402),
};
const SCOPE_ORDER = ['platform', 'org-public', 'org', 'item', 'member'];

/*
 * The counters a call moves, and whether each counts what the organization is
 * charged (or OpenRouter's cost). A call on an organization's own key moves
 * only its own limits, by what the provider charges.
 */
function scopesFor(orgId, meta, own = false) {
  const out = [];
  if (!own) {
    out.push({ scope: 'platform', key: '', charged: false });
    if (orgId && meta.public) out.push({ scope: 'org-public', key: String(orgId), charged: false });
    if (orgId) out.push({ scope: 'org', key: String(orgId), charged: true });
  }
  if (orgId && meta.itemType && meta.itemId) out.push({ scope: 'item', key: `${orgId}:${meta.itemType}:${meta.itemId}`, charged: true });
  if (orgId && meta.userId) out.push({ scope: 'member', key: `${orgId}:${meta.userId}`, charged: true });
  return out;
}

const asList = (v) => {
  if (Array.isArray(v)) return v;
  if (typeof v === 'string') { try { const x = JSON.parse(v); return Array.isArray(x) ? x : []; } catch { return []; } }
  return [];
};

/**
 * Holds what a call can cost against everything that may refuse it, in one
 * statement, and returns the hold (for settle / release). Throws the refusal.
 */
async function reserve({ p, orgId, meta, est, own = false }) {
  if (!own && !(p.ceiling > 0)) throw SCOPE_REFUSALS.platform();
  const month = monthKey();
  if (!countersReady()) return legacyGate({ p, orgId, meta, month, own });

  const itemType = meta.itemType ? String(meta.itemType) : null;
  const itemId = meta.itemId ? String(meta.itemId) : null;
  const userId = meta.userId ? String(meta.userId) : null;
  const itemKey = orgId && itemType && itemId ? `${orgId}:${itemType}:${itemId}` : null;
  const memberKey = orgId && userId ? `${orgId}:${userId}` : null;
  const publicKey = !own && orgId && meta.public ? String(orgId) : null;
  const orgKey = !own && orgId ? String(orgId) : null;
  const platformKeyOf = own ? null : '';
  const publicDefault = p.publicPct > 0 && p.publicPct < 100 ? round6(p.ceiling * p.publicPct / 100) : null;

  let row;
  try {
    [row] = await sql`
      with want as (
        select * from (values
          ('platform'::text, ${platformKeyOf}::text, ${p.ceiling}::numeric, false),
          ('org-public', ${publicKey}::text,
             coalesce((select public_monthly_cap_usd from org_billing where org_id = ${orgId}), ${publicDefault}::numeric), false),
          ('org', ${orgKey}::text,
             (select monthly_cap_usd from org_billing where org_id = ${orgId}), true),
          ('item', ${itemKey}::text,
             (select monthly_usd from usage_limits where org_id = ${orgId} and kind = ${itemType} and target_id = ${itemId}), true),
          ('member', ${memberKey}::text,
             (select monthly_usd from usage_limits where org_id = ${orgId} and kind = 'member' and target_id = ${userId}), true)
        ) as v(scope, key, cap, charged)
        where v.key is not null and v.cap is not null
      ), priced as (
        select scope, key, cap,
               round(${est}::numeric * (case when charged and not ${own}::boolean
                 then 1 + coalesce((select markup_pct from org_billing where org_id = ${orgId}), 0) / 100 else 1 end), 6) as amt
        from want
      ), held as (
        insert into llm_month_spend as s (scope, key, month, cap_usd, held_usd, held_at)
        select scope, key, ${month}::date, cap, amt, now() from priced where cap > 0
        on conflict (scope, key, month) do update
          set held_usd = (case when s.held_at < now() - interval '10 minutes' then 0 else s.held_usd end) + excluded.held_usd,
              held_at  = now(),
              cap_usd  = excluded.cap_usd
          where s.spent_usd + (case when s.held_at < now() - interval '10 minutes' then 0 else s.held_usd end) < excluded.cap_usd
        returning s.scope
      )
      select coalesce((select json_agg(json_build_object('scope', scope, 'key', key, 'amt', amt)) from priced), '[]'::json) as wanted,
             coalesce((select json_agg(scope) from held), '[]'::json) as held
    `;
  } catch (err) {
    if (isMissingSchema(err)) {
      countersMissingAt = Date.now();
      console.warn('[llm] the spend counters are not there yet (migration 037); using the older checks');
      return legacyGate({ p, orgId, meta, month, own });
    }
    console.error('[llm] could not hold the cost of a call:', err.message);
    throw fail(BILLING_UNAVAILABLE_MESSAGE, 'BILLING_UNAVAILABLE', 503);
  }

  const wanted = asList(row && row.wanted).map((w) => ({ scope: w.scope, key: w.key, amt: Number(w.amt) || 0 }));
  const heldScopes = new Set(asList(row && row.held));
  const hold = {
    month, orgId, own,
    scopes: wanted.filter((w) => heldScopes.has(w.scope)),
  };
  const refusedScope = SCOPE_ORDER.find((sc) => wanted.some((w) => w.scope === sc) && !heldScopes.has(sc));
  const refusal = refusedScope ? SCOPE_REFUSALS[refusedScope]() : null;
  if (refusal) {
    await release(hold);
    if (refusal.code === 'ORG_PUBLIC_CAP') {
      await logError({ source: 'billing', message: `An organization's public agents reached their share of the platform's monthly budget`, context: { org: orgId, from: meta.source || null } });
    }
    if (refusal.code === 'ORG_CAP') {
      await logError({ source: 'billing', message: 'An organization reached its monthly cap on the platform\'s tokens', context: { org: orgId, from: meta.source || null } });
    }
    throw refusal;
  }
  return hold;
}

/** Gives a hold back, whole. Never throws. */
async function release(hold) {
  if (!hold || hold.legacy) return;
  const scopes = hold.scopes || [];
  if (!scopes.length) return;
  try {
    await sql`
      update llm_month_spend s set held_usd = greatest(s.held_usd - r.amt, 0)
      from unnest(${scopes.map((x) => x.scope)}::text[], ${scopes.map((x) => x.key)}::text[], ${scopes.map((x) => x.amt)}::numeric[]) as r(scope, key, amt)
      where s.scope = r.scope and s.key = r.key and s.month = ${hold.month}::date
    `;
  } catch (err) {
    console.warn('[llm] could not give a hold back:', err.message);
  }
}

/*
 * Before migration 037: the platform's spend against the ceiling, then the
 * organization's cap and the limits as sums. Nothing is held.
 */
async function legacyGate({ p, orgId, meta, month, own = false }) {
  if (!own && (await monthSpendUsd()) >= p.ceiling) throw fail(BUDGET_MESSAGE, 'BUDGET', 402);
  if (orgId) {
    const itemType = meta.itemType ? String(meta.itemType) : null;
    const itemId = meta.itemId ? String(meta.itemId) : null;
    const userId = meta.userId ? String(meta.userId) : null;
    let row;
    try {
      [row] = await sql`
        select (select monthly_cap_usd from org_billing where org_id = ${orgId}) as org_cap,
               (select monthly_usd from usage_limits where org_id = ${orgId} and kind = ${itemType} and target_id = ${itemId}) as item_limit,
               (select monthly_usd from usage_limits where org_id = ${orgId} and kind = 'member' and target_id = ${userId}) as member_limit
      `;
    } catch (err) {
      console.error('[llm] could not read the organization\'s limits:', err.message);
      throw fail(BILLING_UNAVAILABLE_MESSAGE, 'BILLING_UNAVAILABLE', 503);
    }
    if (row) {
      const num = (v) => (v === null || v === undefined ? null : Number(v));
      const orgCap = own ? null : num(row.org_cap);
      const itemLimit = num(row.item_limit);
      const memberLimit = num(row.member_limit);
      if (orgCap !== null || itemLimit !== null || memberLimit !== null) {
        const [used] = await sql`
          select coalesce(sum(charged_usd), 0) as org,
                 coalesce(sum(coalesce(charged_usd, cost_usd)) filter (where item_type = ${itemType} and item_id = ${itemId}), 0) as item,
                 coalesce(sum(coalesce(charged_usd, cost_usd)) filter (where user_id = ${userId}), 0) as member
          from llm_usage where org_id = ${orgId} and at >= ${monthStart()}
        `;
        if (orgCap !== null && Number(used.org) >= orgCap) throw fail(ORG_CAP_MESSAGE, 'ORG_CAP', 402);
        if (itemLimit !== null && Number(used.item) >= itemLimit) throw fail(ITEM_LIMIT_MESSAGE, 'ITEM_LIMIT', 402);
        if (memberLimit !== null && Number(used.member) >= memberLimit) throw fail(MEMBER_LIMIT_MESSAGE, 'MEMBER_LIMIT', 402);
      }
    }
  }
  return { legacy: true, month, orgId, own, scopes: [] };
}

/**
 * Whether an error means a stranger should get the stop message: the platform
 * reached its ceiling, the organization reached its cap or its public share,
 * the item reached its monthly limit, or the organization has no model to run
 * on. (A member's own limit only ever stops calls that member set off.)
 */
export const STOP_CODES = ['BUDGET', 'ORG_CAP', 'ITEM_LIMIT', 'ORG_PUBLIC_CAP', 'NOT_SET_UP', 'PLATFORM_OFF'];
export const isStopped = (err) => !!err && STOP_CODES.includes(err.code);

export const STOP_MESSAGE_DEFAULT = {
  he: 'השירות לא זמין כרגע. נסו שוב מאוחר יותר.',
  en: 'This service is not available right now. Please try again later.',
};

/**
 * What a stranger on a widget or WhatsApp reads when the organization has run
 * out or the platform reached its ceiling: the platform admin's message, in
 * Hebrew when they wrote in Hebrew.
 */
export async function stopMessage(theirText) {
  const p = await platform();
  return /[֐-׿]/.test(String(theirText || ''))
    ? (p.stopHe || STOP_MESSAGE_DEFAULT.he)
    : (p.stopEn || STOP_MESSAGE_DEFAULT.en);
}

/* ─────────────────── sending ─────────────────── */

/**
 * Sends one chat-completions request where the organization's calls go and
 * returns `{ ok, status, data }` — `data` is a chat-completions body (an error
 * body when not ok). Throws only when the call cannot be made at all;
 * `err.code` is NOT_SET_UP (the organization has not chosen where its models
 * come from), PLATFORM_OFF (it chose the platform's tokens and they are not
 * turned on), NO_MODEL, NO_PLATFORM_KEY, BUDGET (the platform's ceiling),
 * ORG_PUBLIC_CAP (the organization's strangers used their share of it),
 * ORG_CAP (the organization's monthly cap on the platform's tokens),
 * ITEM_LIMIT or MEMBER_LIMIT (a monthly limit its admin set) or
 * BILLING_UNAVAILABLE, and `err.status` says how to answer it.
 *
 * @param {object} p
 * @param {object} p.cfg      what resolveApiConfig returns: { model, ready, orgId }
 * @param {object} p.body     the request; its `model` is replaced by the organization's
 * @param {object} [p.meta]   { orgId, userId, ownerId, source, itemType, itemId, public } — for
 *                            llm_usage; `public` marks a call a stranger set off (widget, app, WhatsApp)
 */
export async function llmFetch({ cfg, body, meta = {}, fetchImpl = fetch }) {
  const orgId = await orgFor(cfg, meta);
  const route = await orgRoute(orgId);
  if (!route.source) throw fail(NOT_SET_UP_MESSAGE, 'NOT_SET_UP', 402);
  if (route.source === 'anthropic' || route.source === 'openai') return ownKeyFetch({ route, orgId, cfg, body, meta, fetchImpl });
  if (!route.platformEnabled) throw fail(PLATFORM_OFF_MESSAGE, 'PLATFORM_OFF', 402);

  const p = await platform();
  if (!p.key) throw fail('The platform has no OpenRouter key yet.', 'NO_PLATFORM_KEY', 503);
  /* A config read before the organization moved to the platform names another provider's model. */
  const model = cfg && cfg.model && cfg.provider === 'openrouter' ? cfg.model : '';
  if (!model) throw fail('The platform has not chosen a model for this organization yet.', 'NO_MODEL', 400);

  /* The catalog prices the hold: without it a pricey model is held at the
     fallback price, and calls sent together could run past a cap. Cached. */
  await openRouterModels({ fetchImpl }).catch(() => null);
  /* Never streamed: an answer that is not one JSON body cannot be counted. */
  const request = withZdr({ ...body, model, stream: false, usage: { include: true } });
  delete request.stream_options;
  /* Any OpenRouter model may be named; one OpenRouter does not list runs on the default. */
  if (catalogCache && !catalogCache.models.some((m) => m.id === model) && cfg.defaultModel && cfg.defaultModel !== model) request.model = cfg.defaultModel;
  const hold = await reserve({ p, orgId, meta, est: estimateCostUsd(request.model, request) });

  let r;
  let text;
  try {
    r = await fetchImpl(`${OPENROUTER_BASE}/chat/completions`, { method: 'POST', headers: orHeaders(p.key), body: JSON.stringify(request) });
    text = await r.text();
  } catch (err) {
    await release(hold);
    throw err;
  }
  let data;
  try { data = text ? JSON.parse(text) : {}; } catch { data = { error: { message: text.slice(0, 500) || `HTTP ${r.status}` } }; }

  // OpenRouter can answer 200 with an error inside, when the upstream provider failed mid-way.
  const ok = r.ok && !!data && Array.isArray(data.choices) && !data.error;
  if (ok) {
    await recordCall({ orgId, meta, model: data.model || request.model, usage: data.usage || {}, hold, fetchImpl });
    return { ok, status: r.status, data };
  }
  /* A failed call that still cost something (OpenRouter says so in `usage`)
     is counted like any other; one that cost nothing just gives its hold back. */
  if (data && data.usage && chatUsage(data.usage).cost) {
    await recordCall({ orgId, meta, model: data.model || request.model, usage: data.usage, hold, fetchImpl });
  } else {
    await release(hold);
  }
  const status = r.ok ? 502 : r.status;
  const said = (data && data.error && (data.error.message || data.error.code)) || `HTTP ${status}`;
  /* OpenRouter's own words go to the error log, where the platform admin and
     the assistants can read why, whatever the person on screen was told. */
  await logError({
    source: 'openrouter',
    message: `OpenRouter answered ${status}: ${String(said).slice(0, 500)}`,
    context: { model: request.model, from: meta.source || null, org: orgId, metadata: (data && data.error && data.error.metadata) || null },
  });
  /* 402 (credit) and 403 (a guardrail) are OpenRouter refusing the
     platform's account, not this request being wrong. Say so, in OpenRouter's
     words: "Insufficient credits" and "budget exceeded" need different fixes. */
  if (status === 402 || status === 403) {
    data = { error: { message: `The platform's model account was refused: ${said}`, code: 'PROVIDER_REFUSED', upstream: data && data.error } };
  }
  return { ok: false, status, data };
}

/*
 * One call on the organization's own key. Only its admin's limits on the item
 * and the member apply, counted at the provider's list price.
 */
async function ownKeyFetch({ route, orgId, cfg, body, meta, fetchImpl }) {
  if (route.provider !== route.source || !route.key) throw fail(NOT_SET_UP_MESSAGE, 'NOT_SET_UP', 402);
  let model = cfg && cfg.model && cfg.provider === route.source ? cfg.model : route.defaultModel;
  if (!model) throw fail(NOT_SET_UP_MESSAGE, 'NOT_SET_UP', 402);
  if (model !== route.defaultModel && route.defaultModel) {
    const ids = await ownModelIds(orgId, route, fetchImpl);
    if (ids && !ids.has(model)) model = route.defaultModel;
  }
  const request = { ...body, model, stream: false };
  const priceId = catalogIdOf(route.provider, model);
  await openRouterModels({ fetchImpl }).catch(() => null);
  const hold = await reserve({ p: { ceiling: 0, publicPct: 0 }, orgId, meta, est: estimateCostUsd(priceId, request), own: true });

  let result;
  try {
    result = await providerChat({ provider: route.provider, key: route.key, body: request, fetchImpl });
  } catch (err) {
    await release(hold);
    throw err;
  }
  const usage = result.data && result.data.usage;
  if (result.ok || (usage && (usage.prompt_tokens || usage.completion_tokens))) {
    await recordCall({ orgId, meta, model: (result.data && result.data.model) || model, priceId, usage: usage || {}, hold, via: route.provider, fetchImpl });
  } else {
    await release(hold);
  }
  if (!result.ok) {
    const said = (result.data && result.data.error && result.data.error.message) || `HTTP ${result.status}`;
    await logError({
      source: route.provider,
      message: String(said).slice(0, 600),
      context: { model, from: meta.source || null, org: orgId, status: result.status },
    });
  }
  return result;
}

/* ─────────────────── embeddings (knowledge search) ─────────────────── */

/*
 * What turns text into vectors for knowledge search (api/_knowledge.js). On
 * the platform's tokens BGE-M3, an open multilingual model that OpenRouter
 * serves at $0.01 per million tokens; on an organization's own OpenAI key,
 * OpenAI's small model, asked for the same number of dimensions. Anthropic
 * has none, so an organization on its own Claude key searches by words.
 * Vectors of two models do not compare: each is stored with its model's name.
 */
export const EMBED_DIMENSIONS = 1024;
const EMBED_PLATFORM = String(process.env.KNOWLEDGE_EMBED_MODEL || 'baai/bge-m3').trim();
const EMBED_OPENAI = 'text-embedding-3-small';
const EMBED_USD_PER_M = { [EMBED_PLATFORM]: 0.02, [EMBED_OPENAI]: 0.02 };

/** The embedding model an organization's calls reach, or null when they reach none. */
export async function embedModelOf(orgId) {
  const route = await orgRoute(orgId);
  if (route.source === 'openai' && route.key) return EMBED_OPENAI;
  if (route.source === 'platform' && route.platformEnabled && (await platform()).key) return EMBED_PLATFORM;
  return null;
}

/**
 * The first of several tries to succeed. Most requests for a vector answer in
 * a quarter of a second to a second; now and then one hangs for many seconds,
 * while another sent beside it answers at once. So a try that is slow gets
 * another next to it after each of `backups` (ms from the start), and the
 * rest are dropped once one has answered. A try that fails brings the next one
 * forward. `attempt(i, signal)`; resolves to `{ value, sent }`.
 */
export function firstOf(attempt, { backups = [], signal } = {}) {
  return new Promise((resolve, reject) => {
    const total = backups.length + 1;
    const stops = [];
    const timers = [];
    let failed = 0;
    let over = false;
    const end = (settle) => {
      if (over) return;
      over = true;
      timers.forEach(clearTimeout);
      if (signal) signal.removeEventListener('abort', aborted);
      settle();
      stops.forEach((c) => c.abort());
    };
    const aborted = () => end(() => reject(signal.reason));
    const send = () => {
      if (over || stops.length >= total) return;
      const i = stops.length;
      const stop = new AbortController();
      stops.push(stop);
      Promise.resolve().then(() => attempt(i, stop.signal)).then(
        (value) => end(() => resolve({ value, sent: stops.length })),
        (err) => {
          if (over) return;
          failed += 1;
          if (failed >= total) end(() => reject(err)); else if (failed === stops.length) send();
        },
      );
    };
    if (signal && signal.aborted) return aborted();
    if (signal) signal.addEventListener('abort', aborted, { once: true });
    send();
    backups.forEach((ms, i) => timers.push(setTimeout(() => { if (stops.length === i + 1) send(); }, ms)));
  });
}

/**
 * Turns texts into vectors, held, settled and counted like any other call.
 * Returns `{ model, vectors, sent }`, in the order of `texts`, or null when the
 * organization's calls reach no embedding model. Throws when the call is
 * refused or fails: the caller searches by words instead.
 *
 * For a question someone waits on: `backups` sends it again beside a slow try
 * (firstOf), and `later` is given the settling of the call to finish, so that
 * the vectors do not wait for it. Every try sent is counted, at the price of
 * the one that answered: a dropped one may be charged all the same.
 */
export async function embedTexts({ cfg, texts, meta = {}, signal, fetchImpl = fetch, backups = [], later = null }) {
  const input = (texts || []).map((t) => String(t || '').slice(0, 24000) || ' ');
  if (!input.length) return { model: null, vectors: [] };
  const orgId = await orgFor(cfg, meta);
  const model = await embedModelOf(orgId);
  if (!model) return null;
  const route = await orgRoute(orgId);
  const own = route.source === 'openai';
  const p = own ? { ceiling: 0, publicPct: 0, key: '' } : await platform();
  /* Hebrew runs to about two characters a token. */
  const guess = input.reduce((n0, t) => n0 + t.length, 0) / 2;
  const est = round6(Math.max(guess * (backups.length + 1) * EMBED_USD_PER_M[model] / 1e6, 0.000001));
  const hold = await reserve({ p, orgId, meta, est, own });

  const attempt = async (i, stop) => {
    const request = own
      ? { model, input, dimensions: EMBED_DIMENSIONS, encoding_format: 'float' }
      /* Another try beside a slow one asks for the provider that answers soonest, not for the same one again. */
      : withZdr({ model, input, encoding_format: 'float', ...(i ? { provider: { sort: 'latency' } } : {}) });
    const r = await fetchImpl(own ? `${OPENAI_BASE}/embeddings` : `${OPENROUTER_BASE}/embeddings`, {
      method: 'POST',
      headers: own ? { 'Content-Type': 'application/json', Authorization: `Bearer ${route.key}` } : orHeaders(p.key),
      body: JSON.stringify(request),
      signal: stop,
    });
    const data = await r.json().catch(() => ({}));
    const rows = r.ok && data && !data.error && Array.isArray(data.data) ? data.data : null;
    const vectors = rows ? input.map((_, at) => (rows.find((x) => x.index === at) || rows[at] || {}).embedding) : null;
    if (!vectors || vectors.some((v) => !Array.isArray(v) || v.length !== EMBED_DIMENSIONS)) {
      const said = (data && data.error && (data.error.message || data.error.code)) || (rows ? 'the vectors are not the size asked for' : `HTTP ${r.status}`);
      throw Object.assign(new Error(`The embedding model answered: ${String(said).slice(0, 300)}`), { code: 'EMBED_FAILED', status: r.status });
    }
    return { vectors, usage: data.usage || {} };
  };

  let out;
  try {
    out = await firstOf(attempt, { backups, signal: signal || AbortSignal.timeout(30_000) });
  } catch (err) {
    await release(hold);
    throw err;
  }
  const { value: { vectors, usage }, sent } = out;
  const tokens = (Number(usage.prompt_tokens || usage.total_tokens) || Math.ceil(guess)) * sent;
  const cost = !own && money(usage.cost) !== null ? Number((money(usage.cost) * sent).toFixed(12)) : round6(tokens * EMBED_USD_PER_M[model] / 1e6);
  const settled = recordCall({ orgId, meta, model, usage: { prompt_tokens: tokens }, hold, via: own ? 'openai' : 'openrouter', known: cost, fetchImpl });
  if (later) later(settled); else await settled;
  return { model, vectors, sent };
}

/* ─────────────────── streamed calls (voice) ─────────────────── */

/**
 * The `data:` payloads of a server-sent-events body, parsed. OpenRouter's
 * comment lines (": OPENROUTER PROCESSING") and the closing [DONE] are skipped.
 */
export async function* sseEvents(body) {
  const dec = new TextDecoder();
  let buf = '';
  for await (const chunk of body) {
    buf += typeof chunk === 'string' ? chunk : dec.decode(chunk, { stream: true });
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).replace(/\r$/, '');
      buf = buf.slice(i + 1);
      if (!line.startsWith('data:')) continue;
      const data = line.slice(5).trim();
      if (!data || data === '[DONE]') continue;
      try { yield JSON.parse(data); } catch { /* a line that is not JSON is not ours */ }
    }
  }
}

/*
 * What a streamed answer used, when the stream ended before OpenRouter said
 * (the caller stopped it: someone talked over the chatbot): the request's text
 * and what came back so far, at ~3 characters a token. Counted at the model's
 * price by recordCall, like any call whose cost was left out.
 */
function streamedUsage(request, acc) {
  let out = acc.content.length;
  for (const t of acc.toolCalls) out += (t.function.name || '').length + (t.function.arguments || '').length;
  return { prompt_tokens: Math.ceil(requestChars(request) / 3) + 50, completion_tokens: Math.ceil(out / 3) };
}

/* Models that refuse `reasoning: { effort: 'none' }` ("Reasoning is mandatory"): asked for 'minimal' instead. */
const MUST_REASON = new Set();

/**
 * One call whose answer arrives as it is written, for voice calls: the
 * chatbot can start speaking its first words while the rest is still coming.
 * `onDelta(text)` is called with each piece of the answer's text.
 *
 * It is held and settled like llmFetch. Aborting `signal` stops the call:
 * OpenRouter stops the model (on providers that support it) and what was used
 * so far is counted. On an organization's own key nothing is streamed; the
 * whole answer arrives as one piece.
 *
 * Returns `{ ok, status, data, aborted }`, `data` in the chat-completions
 * shape (tool calls included), as llmFetch does.
 */
export async function llmStream({ cfg, body, meta = {}, signal, onDelta = () => {}, fetchImpl = fetch }) {
  const orgId = await orgFor(cfg, meta);
  const route = await orgRoute(orgId);
  if (!route.source) throw fail(NOT_SET_UP_MESSAGE, 'NOT_SET_UP', 402);
  if (route.source === 'anthropic' || route.source === 'openai') {
    const out = await ownKeyFetch({ route, orgId, cfg, body, meta, fetchImpl });
    if (out.ok) { const t = replyText(out.data); if (t) onDelta(t); }
    return { ...out, aborted: false };
  }
  if (!route.platformEnabled) throw fail(PLATFORM_OFF_MESSAGE, 'PLATFORM_OFF', 402);

  const p = await platform();
  if (!p.key) throw fail('The platform has no OpenRouter key yet.', 'NO_PLATFORM_KEY', 503);
  const model = cfg && cfg.model && cfg.provider === 'openrouter' ? cfg.model : '';
  if (!model) throw fail('The platform has not chosen a model for this organization yet.', 'NO_MODEL', 400);

  await openRouterModels({ fetchImpl }).catch(() => null);
  const request = withZdr({ ...body, model, stream: true, usage: { include: true } });
  delete request.stream_options;
  if (catalogCache && !catalogCache.models.some((m) => m.id === model) && cfg.defaultModel && cfg.defaultModel !== model) request.model = cfg.defaultModel;
  if (request.reasoning && request.reasoning.effort === 'none' && MUST_REASON.has(request.model)) request.reasoning = { ...request.reasoning, effort: 'minimal' };
  const hold = await reserve({ p, orgId, meta, est: estimateCostUsd(request.model, request) });

  let r;
  let text = null;
  try {
    r = await fetchImpl(`${OPENROUTER_BASE}/chat/completions`, { method: 'POST', headers: orHeaders(p.key), body: JSON.stringify(request), signal });
    /* A model that cannot be told not to reason is asked to reason as little as it can, and remembered. */
    if (r.status === 400 && request.reasoning && request.reasoning.effort === 'none') {
      text = await r.text().catch(() => '');
      if (/reasoning is mandatory/i.test(text)) {
        MUST_REASON.add(request.model);
        request.reasoning = { ...request.reasoning, effort: 'minimal' };
        text = null;
        r = await fetchImpl(`${OPENROUTER_BASE}/chat/completions`, { method: 'POST', headers: orHeaders(p.key), body: JSON.stringify(request), signal });
      }
    }
  } catch (err) {
    await release(hold);
    throw err;
  }

  /* Refused before anything streamed: a plain JSON error with the real status. */
  if (!r.ok || !r.body) {
    if (text === null) text = await r.text().catch(() => '');
    let data;
    try { data = text ? JSON.parse(text) : {}; } catch { data = { error: { message: text.slice(0, 500) || `HTTP ${r.status}` } }; }
    await release(hold);
    const said = (data && data.error && (data.error.message || data.error.code)) || `HTTP ${r.status}`;
    await logError({ source: 'openrouter', message: `OpenRouter answered ${r.status}: ${String(said).slice(0, 500)}`, context: { model: request.model, from: meta.source || null, org: orgId, streamed: true } });
    if (r.status === 402 || r.status === 403) {
      data = { error: { message: `The platform's model account was refused: ${said}`, code: 'PROVIDER_REFUSED', upstream: data && data.error } };
    }
    return { ok: false, status: r.status || 502, data, aborted: false };
  }

  const acc = { id: null, model: null, content: '', toolCalls: [], finish: null, usage: null, error: null };
  let aborted = false;
  let broke = null;
  try {
    for await (const ev of sseEvents(r.body)) {
      acc.id = acc.id || ev.id || null;
      acc.model = acc.model || ev.model || null;
      if (ev.usage) acc.usage = ev.usage;
      if (ev.error) acc.error = ev.error;
      const choice = Array.isArray(ev.choices) ? ev.choices[0] : null;
      if (!choice) continue;
      if (choice.finish_reason) acc.finish = choice.finish_reason;
      const d = choice.delta || {};
      if (typeof d.content === 'string' && d.content) {
        acc.content += d.content;
        try { onDelta(d.content); } catch { /* the listener's trouble is its own */ }
      }
      for (const t of Array.isArray(d.tool_calls) ? d.tool_calls : []) {
        const at = Number.isInteger(t.index) ? t.index : acc.toolCalls.length;
        const slot = acc.toolCalls[at] || (acc.toolCalls[at] = { id: '', type: 'function', function: { name: '', arguments: '' } });
        if (t.id) slot.id = t.id;
        if (t.function && t.function.name) slot.function.name += t.function.name;
        if (t.function && typeof t.function.arguments === 'string') slot.function.arguments += t.function.arguments;
      }
    }
  } catch (err) {
    if (signal && signal.aborted) aborted = true; else broke = err;
  }
  if (signal && signal.aborted) aborted = true;

  const toolCalls = acc.toolCalls.filter(Boolean).map((t, i) => ({ ...t, id: t.id || `call_${i}` }));
  const usedModel = acc.model || request.model;
  if (acc.usage && chatUsage(acc.usage).cost !== null) {
    await recordCall({ orgId, meta, model: usedModel, usage: acc.usage, hold, fetchImpl });
  } else if (acc.content || toolCalls.length || aborted) {
    await recordCall({ orgId, meta, model: usedModel, usage: streamedUsage(request, { content: acc.content, toolCalls }), hold, fetchImpl });
  } else {
    await release(hold);
  }

  const message = { role: 'assistant', content: acc.content };
  if (toolCalls.length) message.tool_calls = toolCalls;
  const data = { id: acc.id, model: usedModel, choices: [{ finish_reason: acc.finish || (aborted ? 'aborted' : null), message }], usage: acc.usage };
  if (aborted) return { ok: false, status: 499, data, aborted: true };
  if (broke || acc.error || acc.finish === 'error') {
    const said = (acc.error && (acc.error.message || acc.error.code)) || (broke && broke.message) || 'the stream broke off';
    await logError({ source: 'openrouter', message: `OpenRouter's stream failed: ${String(said).slice(0, 500)}`, context: { model: request.model, from: meta.source || null, org: orgId } });
    return { ok: false, status: 502, data: { ...data, error: { message: String(said) } }, aborted: false };
  }
  return { ok: true, status: 200, data, aborted: false };
}

/* ─────────────────── audio calls (voice) ─────────────────── */

export const VOICE_NEEDS_TOKENS_MESSAGE = 'Voice calls run on 8Legs tokens. Your organization runs on its own model key, which has no speech models. Its admin can switch to 8Legs tokens in Settings › Models.';

/**
 * Where a speech or transcription call (api/_voice.js) goes, and a hold on
 * what it can cost. Voice runs only on the platform's tokens: speech and
 * transcription models are OpenRouter's, and an organization's own Claude or
 * OpenAI key reaches none of them. Returns `{ key, hold, orgId }` or throws
 * the refusal, as llmFetch does.
 */
export async function holdAudio({ cfg, meta = {}, est, needs = [VOICE_NEEDS_TOKENS_MESSAGE, 'VOICE_NEEDS_TOKENS'] }) {
  const orgId = await orgFor(cfg, meta);
  const route = await orgRoute(orgId);
  if (!route.source) throw fail(NOT_SET_UP_MESSAGE, 'NOT_SET_UP', 402);
  if (route.source !== 'platform') throw fail(needs[0], needs[1], 402);
  if (!route.platformEnabled) throw fail(PLATFORM_OFF_MESSAGE, 'PLATFORM_OFF', 402);
  const p = await platform();
  if (!p.key) throw fail('The platform has no OpenRouter key yet.', 'NO_PLATFORM_KEY', 503);
  const hold = await reserve({ p, orgId, meta, est: round6(Math.max(Number(est) || 0, 0.000001)) });
  return { key: p.key, hold, orgId };
}

/** Settles an audio call to what it cost (USD, OpenRouter's), like any other call. */
export async function settleAudio({ orgId, meta = {}, model, cost, hold, fetchImpl = fetch }) {
  await recordCall({ orgId, meta, model, usage: { cost: round6(Math.max(Number(cost) || 0, 0)) }, hold, fetchImpl });
}

/** Gives an audio call's hold back: it failed, and cost nothing. */
export async function releaseAudio(hold) {
  await release(hold);
}

/* ─────────────────── media (8Legs Studio) ─────────────────── */

export const STUDIO_NEEDS_TOKENS_MESSAGE = 'Pictures, video clips, voiceovers and music are made on 8Legs tokens: those models are OpenRouter\'s, and your organization runs on its own model key, which reaches none of them. Its admin can switch to 8Legs tokens in Settings › Models. Presentations without pictures still work on your own key.';

/**
 * A hold for one picture, clip or track the Studio makes (api/_studioGen.js),
 * like an audio call's: only on the platform's tokens. Returns
 * `{ key, hold, orgId }` or throws the refusal (STUDIO_NEEDS_TOKENS when the
 * organization runs on its own key).
 */
export function holdMedia({ cfg, meta = {}, est }) {
  return holdAudio({ cfg, meta, est, needs: [STUDIO_NEEDS_TOKENS_MESSAGE, 'STUDIO_NEEDS_TOKENS'] });
}
export const settleMedia = (args) => settleAudio(args);
export const releaseMedia = (hold) => releaseAudio(hold);

/** Whether an organization can make pictures and clips right now: `{ ok, why, code }`. */
export async function mediaReady(cfg, meta = {}) {
  return voiceReady(cfg, meta, [STUDIO_NEEDS_TOKENS_MESSAGE, 'STUDIO_NEEDS_TOKENS']);
}

/** Whether an organization can make voice calls right now: `{ ok, why, code }`. */
export async function voiceReady(cfg, meta = {}, needs = [VOICE_NEEDS_TOKENS_MESSAGE, 'VOICE_NEEDS_TOKENS']) {
  let route;
  try { route = await orgRoute(await orgFor(cfg, meta)); } catch { return { ok: false, why: BILLING_UNAVAILABLE_MESSAGE, code: 'BILLING_UNAVAILABLE' }; }
  if (!route.source) return { ok: false, why: NOT_SET_UP_MESSAGE, code: 'NOT_SET_UP' };
  if (route.source !== 'platform') return { ok: false, why: needs[0], code: needs[1] };
  if (!route.platformEnabled) return { ok: false, why: PLATFORM_OFF_MESSAGE, code: 'PLATFORM_OFF' };
  const p = await platform();
  if (!p.key) return { ok: false, why: 'The platform has no OpenRouter key yet.', code: 'NO_PLATFORM_KEY' };
  return { ok: true };
}

/** The text of a chat-completions answer. */
export function replyText(data) {
  const m = data && data.choices && data.choices[0] && data.choices[0].message;
  if (!m) return '';
  if (typeof m.content === 'string') return m.content.trim();
  if (Array.isArray(m.content)) return m.content.map((c) => (typeof c === 'string' ? c : c.text || '')).join('').trim();
  return '';
}

/**
 * Searches the web for one question, with whichever model the organization
 * runs on: OpenRouter's web plugin fetches the results and the model answers
 * from them. Returns the answer and the sources it came from.
 */
export async function webSearch({ cfg, query, meta = {}, fetchImpl = fetch }) {
  const { ok, data } = await llmFetch({
    cfg, meta, fetchImpl,
    body: {
      messages: [
        { role: 'system', content: 'Answer the question from the web results you are given. Be factual and brief; keep the numbers, names and dates. Say when the results do not answer it.' },
        { role: 'user', content: String(query || '').slice(0, 1000) },
      ],
      plugins: [{ id: 'web', max_results: 5 }],
      max_tokens: 1200,
    },
  });
  if (!ok) return { error: (data.error && data.error.message) || 'The search failed.' };
  const annotations = (data.choices[0].message && data.choices[0].message.annotations) || [];
  const sources = annotations.filter((a) => a && a.type === 'url_citation' && a.url_citation)
    .map((a) => ({ url: a.url_citation.url, title: a.url_citation.title || '' }));
  return { answer: replyText(data), sources };
}

/* ─────────────────── counting ─────────────────── */

const n = (v) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Math.floor(Number(v)) : 0);
const money = (v) => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));

/** Token counts and cost of a chat-completions `usage`, as OpenRouter reports them. */
export function chatUsage(usage = {}) {
  const details = usage.prompt_tokens_details || {};
  return {
    input: n(usage.prompt_tokens),
    output: n(usage.completion_tokens),
    read: n(details.cached_tokens),
    write: n(details.cache_write_tokens),
    // OpenRouter reports what the call cost in USD on every response.
    cost: money(usage.cost),
  };
}

const orgOfUser = new Map();   // userId -> org id, for the life of this instance
async function orgOf(userId) {
  if (!userId) return null;
  if (!orgOfUser.has(userId)) {
    const [row] = await sql`select org_id from users where id = ${userId}`;
    orgOfUser.set(userId, (row && row.org_id) || null);
  }
  return orgOfUser.get(userId);
}

/*
 * When OpenRouter leaves the cost out, it is the tokens at the catalog's
 * price, rather than nothing: a call written down as free is a call nobody
 * pays for.
 */
async function costOf(u, model, fetchImpl) {
  if (u.cost !== null) return u.cost;
  if (!u.input && !u.output) return null;
  const info = await modelInfo(model, { fetchImpl });
  const price = info && info.inputPerM != null && info.outputPerM != null ? { input: info.inputPerM, output: info.outputPerM } : FALLBACK_PRICE;
  return round6((u.input * price.input + u.output * price.output) / 1e6);
}

/*
 * One statement settles a call: it writes the llm_usage row and moves the
 * month's counters on (releasing their holds).
 *
 * On the platform's tokens the organization is charged OpenRouter's cost ×
 * (1 + markup / 100). On its own key nothing is charged (charged_usd null),
 * `via` names the provider, and the cost is the provider's list price
 * (`priceId`, the model's id in OpenRouter's catalog), which the item's and
 * the member's limits count.
 */
async function recordCall({ orgId, meta, model, usage, hold, via = 'openrouter', priceId = null, known = null, fetchImpl = fetch }) {
  try {
    const own = via !== 'openrouter';
    const u = chatUsage(usage);
    if (own) u.cost = null;   // a provider's own figure, if any, is not OpenRouter's
    /* `known`: what an embedding call cost, whose model the catalog of chat models does not price. */
    const cost = known !== null ? known : await costOf(u, priceId || model, fetchImpl);
    const source = String(meta.source || 'other').slice(0, 40);
    const itemType = meta.itemType ? String(meta.itemType).slice(0, 20) : null;
    const itemId = meta.itemId ? String(meta.itemId).slice(0, 80) : null;
    const modelName = String(model || 'unknown').slice(0, 120);

    if (!hold || hold.legacy) {
      await sql`
        with pct as (
          select coalesce((select markup_pct from org_billing where org_id = ${orgId}), 0) as markup
        ), charge as (
          select (case when ${own}::boolean then null else ${cost}::numeric * (1 + markup / 100) end) as usd from pct
        )
        insert into llm_usage (org_id, user_id, via, source, item_type, item_id, model,
                               input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, cost_usd, charged_usd)
        values (${orgId || null}, ${meta.userId || null}, ${via}, ${source}, ${itemType}, ${itemId},
                ${modelName}, ${u.input}, ${u.output}, ${u.read}, ${u.write}, ${cost},
                (select usd from charge))
      `;
    } else {
      const heldOf = new Map((hold.scopes || []).map((x) => [x.scope, x.amt]));
      const scopes = scopesFor(orgId, { ...meta, itemType, itemId }, own);
      await sql`
        with pct as (
          select coalesce((select markup_pct from org_billing where org_id = ${orgId}), 0) as markup
        ), charge as (
          select (case when ${own}::boolean then null else ${cost}::numeric * (1 + markup / 100) end) as usd from pct
        ), r as (
          select * from unnest(${scopes.map((x) => x.scope)}::text[], ${scopes.map((x) => x.key)}::text[],
                               ${scopes.map((x) => x.charged)}::boolean[], ${scopes.map((x) => heldOf.get(x.scope) || 0)}::numeric[])
                   as r(scope, key, charged, hold)
        ), settled as (
          update llm_month_spend s
             set spent_usd = s.spent_usd + coalesce(case when r.charged then (select usd from charge) end, ${cost}::numeric, 0),
                 held_usd  = greatest(s.held_usd - r.hold, 0)
            from r
           where r.hold > 0 and s.scope = r.scope and s.key = r.key and s.month = ${hold.month}::date
        ), counted as (
          insert into llm_month_spend as s (scope, key, month, spent_usd)
          select r.scope, r.key, ${hold.month}::date,
                 coalesce(case when r.charged then (select usd from charge) end, ${cost}::numeric, 0)
            from r where r.hold <= 0
          on conflict (scope, key, month) do update set spent_usd = s.spent_usd + excluded.spent_usd
        )
        insert into llm_usage (org_id, user_id, via, source, item_type, item_id, model,
                               input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, cost_usd, charged_usd)
        values (${orgId || null}, ${meta.userId || null}, ${via}, ${source}, ${itemType}, ${itemId},
                ${modelName}, ${u.input}, ${u.output}, ${u.read}, ${u.write}, ${cost},
                (select usd from charge))
      `;
    }
    if (!own && spendCache && cost) spendCache.usd += cost;
  } catch (err) {
    /* A call that cost money and is not written down is money nobody is
       charged for, and a gap between this platform's figures and OpenRouter's
       that nothing explains. So it goes to the error log, with what it cost. */
    console.warn('[llm] could not record a call:', err.message);
    await logError({
      source: 'billing',
      message: `A call to a model could not be recorded: ${String(err.message || err).slice(0, 300)}`,
      context: {
        org: orgId || null, model: String(model || ''), via,
        from: (meta && meta.source) || null,
        cost: usage && usage.cost !== undefined ? usage.cost : null,
        input: usage ? usage.prompt_tokens || null : null,
        output: usage ? usage.completion_tokens || null : null,
      },
    });
    await release(hold);
  }
}

/* ─────────────────── checking ─────────────────── */

/** Whether a config can reach a model right now. For the browser, which holds no key. */
export async function pingConfig(cfg, { fetchImpl = fetch } = {}) {
  let route;
  try { route = await orgRoute(cfg && cfg.orgId); } catch { return { ok: false, why: BILLING_UNAVAILABLE_MESSAGE }; }
  if (!route.source) return { ok: false, why: NOT_SET_UP_MESSAGE };
  if (route.source === 'anthropic' || route.source === 'openai') {
    if (route.provider !== route.source || !route.key) return { ok: false, why: NOT_SET_UP_MESSAGE };
    try {
      await providerModels({ provider: route.provider, key: route.key, fetchImpl });
      return { ok: true };
    } catch (err) {
      return { ok: false, why: `${route.provider === 'anthropic' ? 'Anthropic' : 'OpenAI'} answered: ${err.message}` };
    }
  }
  if (!route.platformEnabled) return { ok: false, why: PLATFORM_OFF_MESSAGE };
  if (!cfg || !cfg.model) return { ok: false, why: 'The platform has not chosen a model for this organization yet.' };
  const p = await platform();
  if (!(p.ceiling > 0)) return { ok: false, why: BUDGET_MESSAGE };
  let spent;
  try { spent = await monthSpendUsd(); } catch { return { ok: false, why: BILLING_UNAVAILABLE_MESSAGE }; }
  if (spent >= p.ceiling) return { ok: false, why: BUDGET_MESSAGE };
  const info = await describeOpenRouterKey(p.key, { fetchImpl });
  return info.ok ? { ok: true } : { ok: false, why: info.why };
}

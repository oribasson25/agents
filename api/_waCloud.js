import crypto from 'crypto';

/**
 * WhatsApp through Meta's Cloud API: the Graph calls, and the two ways a
 * chatbot gets a number.
 *
 *  - via 'meta'   — "Continue with Facebook" (Meta's Embedded Signup). The
 *    business signs in to its own Meta account in a popup and picks or creates
 *    its WhatsApp Business account and number. The platform's own Meta app
 *    gets a token for that account; its webhooks are signed with the
 *    platform's app secret and arrive at /api/whatsapp/webhook.
 *  - via 'manual' — the four details from a Meta app of the business's own
 *    (phone number ID, access token, app secret, verify token), pasted in.
 *
 * Either way the number belongs to one chatbot, platform-wide, and lives on
 * the published version only (see mergeInto in _branches.js): a draft can
 * neither move a number nor switch it off.
 */

export const GRAPH_VERSION = 'v24.0';
export const GRAPH = `https://graph.facebook.com/${GRAPH_VERSION}`;

/**
 * The platform's own Meta app, for "Continue with Facebook". Null until all
 * three are set in the environment: META_APP_ID and META_WA_CONFIG_ID are
 * public (the browser needs them), META_APP_SECRET never leaves the server.
 */
export function metaApp() {
  const appId = String(process.env.META_APP_ID || '').trim();
  const appSecret = String(process.env.META_APP_SECRET || '').trim();
  const configId = String(process.env.META_WA_CONFIG_ID || '').trim();
  if (!appId || !appSecret || !configId) return null;
  return { appId, appSecret, configId };
}

/** The token Meta's "Verify and save" sends for the platform app's webhook. */
export function platformVerifyToken() {
  return String(process.env.META_WA_VERIFY_TOKEN || '').trim();
}

/**
 * The secret Meta signs a number's webhooks with: the platform's app secret
 * for a number connected through the Meta account, the business's own for one
 * entered by hand. '' when there is none, and then nothing is routed to it.
 */
export function signingSecret(wa) {
  if (!wa || typeof wa !== 'object') return '';
  if (wa.via === 'meta') return String(process.env.META_APP_SECRET || '').trim();
  return String(wa.appSecret || '');
}

/** The fields of a chatbot's `whatsapp` that are secrets. */
export const WA_SECRET_KEYS = ['accessToken', 'appSecret', 'verifyToken', 'pin'];

/** Graph ids are digits; anything else never reaches a URL. */
export const isGraphId = (v) => typeof v === 'string' && /^\d{4,30}$/.test(v);

/**
 * One Graph request. Never throws: answers { ok, status, data, error, code }
 * with Meta's own words in `error` when it refuses.
 */
export async function graph(path, { token, method = 'GET', body, query } = {}) {
  const url = new URL(`${GRAPH}/${path}`);
  for (const [k, v] of Object.entries(query || {})) url.searchParams.set(k, v);
  try {
    const resp = await fetch(url, {
      method,
      headers: {
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(15000),
    });
    const data = await resp.json().catch(() => ({}));
    if (!resp.ok || data?.error) {
      return { ok: false, status: resp.status, data, error: data?.error?.message || `Meta answered ${resp.status}`, code: data?.error?.code ?? null };
    }
    return { ok: true, status: resp.status, data };
  } catch (err) {
    return { ok: false, status: 0, data: null, error: `Could not reach Meta: ${err.message}`, code: null };
  }
}

/** The number as Meta shows it, read with this token. Proves the token reaches it. */
export async function readNumber(phoneNumberId, token) {
  const r = await graph(encodeURIComponent(phoneNumberId), { token, query: { fields: 'display_phone_number,verified_name' } });
  if (!r.ok) return { ok: false, error: r.error, code: r.code };
  return { ok: true, displayPhoneNumber: r.data.display_phone_number || '', verifiedName: r.data.verified_name || '' };
}

/** Embedded Signup's one-time code, exchanged for the business's token. */
export async function exchangeCode(code, app) {
  const r = await graph('oauth/access_token', { query: { client_id: app.appId, client_secret: app.appSecret, code } });
  if (!r.ok || !r.data?.access_token) return { ok: false, error: r.error || 'Meta did not hand over a token.' };
  return { ok: true, token: r.data.access_token };
}

/** The numbers of one WhatsApp Business account, as this token sees them. */
export async function wabaNumbers(wabaId, token) {
  const r = await graph(`${encodeURIComponent(wabaId)}/phone_numbers`, { token, query: { fields: 'id,display_phone_number,verified_name', limit: '100' } });
  if (!r.ok) return { ok: false, error: r.error };
  return { ok: true, numbers: Array.isArray(r.data?.data) ? r.data.data : [] };
}

/** Puts the platform's app on the account's webhooks, so its messages reach us. */
export async function subscribeApp(wabaId, token) {
  const r = await graph(`${encodeURIComponent(wabaId)}/subscribed_apps`, { token, method: 'POST' });
  return r.ok ? { ok: true } : { ok: false, error: r.error };
}

/**
 * Registers the number for the Cloud API with a two-step verification PIN.
 * A number fresh from Embedded Signup needs this before it can send; one
 * already registered answers with an error that does not stop it working,
 * so a failure here is reported, not fatal.
 */
export async function registerNumber(phoneNumberId, token, pin) {
  const r = await graph(`${encodeURIComponent(phoneNumberId)}/register`, { token, method: 'POST', body: { messaging_product: 'whatsapp', pin } });
  return r.ok ? { ok: true } : { ok: false, error: r.error };
}

/** A six-digit PIN from the CSPRNG. */
export const newPin = () => String(crypto.randomInt(0, 1000000)).padStart(6, '0');

/**
 * What the browser may see of a chatbot's WhatsApp channel: never the access
 * token, the app secret or the PIN. The verify token is shown to editors of a
 * number entered by hand, who have to paste it into Meta.
 */
export function publicWhatsapp(wa, { canEdit = false } = {}) {
  const w = wa && typeof wa === 'object' ? wa : {};
  const connected = !!(w.phoneNumberId && w.accessToken);
  return {
    connected,
    enabled: connected && !!w.enabled,
    via: connected ? (w.via === 'meta' ? 'meta' : 'manual') : null,
    phoneNumberId: w.phoneNumberId || '',
    displayPhoneNumber: w.displayPhoneNumber || '',
    verifiedName: w.verifiedName || '',
    wabaId: w.wabaId || '',
    connectedAt: w.connectedAt || null,
    hasAppSecret: !!w.appSecret,
    verifyToken: canEdit && w.via !== 'meta' ? (w.verifyToken || '') : '',
  };
}

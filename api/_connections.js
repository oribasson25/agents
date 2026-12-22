/**
 * Connections: the accounts an organization links for its automations.
 *
 * Tokens are encrypted before they are stored (AES-256-GCM). The key comes
 * from CONNECTIONS_KEY when it is set, and otherwise is derived from
 * JWT_SECRET — so there is nothing extra to configure, and a database dump on
 * its own does not hand anyone a mailbox.
 *
 * Nothing here ever returns a token to a screen: `listConnections` gives the
 * name, the kind and the account, and `useConnection` — for the server's own
 * use when a step runs — is the only way to the rest.
 *
 * Who may use one: whoever added it, the organization's admins, and — once
 * the admin shares it (`shared`) — everyone who builds automations in the
 * organization. A connection is somebody's mailbox or number, so a new one
 * starts unshared; the ones that existed before sharing did start shared, so
 * nothing that ran kept working stopped.
 */
import crypto from 'crypto';
import { sql } from './_db.js';
import { jwtSecret } from './_auth.js';
import { databaseSettings, accountOf, askDatabase, ENGINES } from './_sqlQuery.js';

export const KINDS = {
  gmail:     { label: 'Gmail' },
  microsoft: { label: 'Microsoft 365' },
  whatsapp:  { label: 'WhatsApp number' },
  /* PostgreSQL, MySQL or SQL Server, for SQL steps (api/_sqlQuery.js). */
  database:  { label: 'Database' },
};

const fail = (message, code, status = 400) => Object.assign(new Error(message), { code, status });

/* ─────────────────── keeping tokens ─────────────────── */

const digest = (material) => crypto.createHash('sha256').update(material).digest();

/*
 * The key everything is sealed with now, then the keys it may have been
 * sealed with before, so a rotation never strands what is stored:
 *   • CONNECTIONS_KEY when it is set, otherwise one derived from JWT_SECRET;
 *   • once CONNECTIONS_KEY is set, the old JWT_SECRET-derived key still reads;
 *   • CONNECTIONS_KEY_PREVIOUS and JWT_SECRET_PREVIOUS cover the next rotation.
 * POST /api/admin/reseal seals everything again under the current key; after
 * that the old ones can be removed.
 */
function keyMaterials() {
  const current = process.env.CONNECTIONS_KEY || `${jwtSecret()}:connections`;
  const older = [];
  if (process.env.CONNECTIONS_KEY) older.push(`${jwtSecret()}:connections`);
  if (process.env.CONNECTIONS_KEY_PREVIOUS) older.push(process.env.CONNECTIONS_KEY_PREVIOUS);
  if (process.env.JWT_SECRET_PREVIOUS) older.push(`${process.env.JWT_SECRET_PREVIOUS}:connections`);
  return [current, ...older.filter((m) => m && m !== current)];
}
const key = () => digest(keyMaterials()[0]);

export function seal(value) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key(), iv);
  const body = Buffer.concat([cipher.update(JSON.stringify(value), 'utf8'), cipher.final()]);
  return `v1.${iv.toString('base64url')}.${cipher.getAuthTag().toString('base64url')}.${body.toString('base64url')}`;
}

/* { value, current } — current is false when an older key opened it. */
function openWithAny(sealed, message) {
  const [v, iv, tag, body] = String(sealed || '').split('.');
  if (v !== 'v1' || !iv || !tag || !body) throw fail(message, 'UNREADABLE');
  const tagBytes = Buffer.from(tag, 'base64url');
  if (tagBytes.length !== 16) throw fail(message, 'UNREADABLE');
  const materials = keyMaterials();
  for (let i = 0; i < materials.length; i++) {
    try {
      const decipher = crypto.createDecipheriv('aes-256-gcm', digest(materials[i]), Buffer.from(iv, 'base64url'), { authTagLength: 16 });
      decipher.setAuthTag(tagBytes);
      const value = JSON.parse(Buffer.concat([decipher.update(Buffer.from(body, 'base64url')), decipher.final()]).toString('utf8'));
      return { value, current: i === 0 };
    } catch { /* the next key */ }
  }
  throw fail(message, 'UNREADABLE');
}

function open(sealed, message) {
  return openWithAny(sealed, message).value;
}

/**
 * Seals `sealed` again under the current key when an older key opened it.
 * Returns the new text, or null when it is already current. Throws
 * (UNREADABLE) when no key opens it.
 */
export function resealed(sealed) {
  const { value, current } = openWithAny(sealed, 'A stored secret cannot be read.');
  return current ? null : seal(value);
}

export function unseal(sealed) {
  return open(sealed, 'This connection\'s stored permission cannot be read. Connect it again.');
}

/**
 * The same encryption for anything else the platform keeps that would hand
 * over an account if the database leaked (WhatsApp session keys, say).
 * `encryptSecret(value)` takes any JSON value and gives a string;
 * `decryptSecret(text)` gives the value back, or throws (code UNREADABLE)
 * when the text was not sealed here or was changed. `isSealed` tells one
 * from plain text written before encryption.
 */
export const encryptSecret = (value) => seal(value);
export const decryptSecret = (sealed) => open(sealed, 'A stored secret cannot be read.');
export const isSealed = (value) => typeof value === 'string' && /^v1\.[\w-]+\.[\w-]+\.[\w-]+$/.test(value);

/* ─────────────────── OAuth round trips ─────────────────── */

/*
 * A state value for an OAuth round trip: signed, good for ten minutes, and
 * for one purpose ('connection' for an organization's connection,
 * 'gmail-agent' for one chatbot's Gmail) — so a state made for one flow is
 * never taken by the other.
 *
 * It is also bound to the browser that started it: starting puts a random
 * nonce in an HttpOnly cookie and its hash in the state, and the callback
 * takes the state only together with that cookie. A consent link someone
 * else started (to land your mailbox in their organization) fails in your
 * browser.
 */
const stateKey = () => crypto.createHash('sha256').update(`${jwtSecret()}:connection-state`).digest();
const STATE_MINUTES = 10;

export function signState(data, purpose = 'connection') {
  const payload = Buffer.from(JSON.stringify({ ...data, purpose, connection: purpose === 'connection',
                                               exp: Date.now() + STATE_MINUTES * 60 * 1000 })).toString('base64url');
  return `${payload}.${crypto.createHmac('sha256', stateKey()).update(payload).digest('base64url')}`;
}
export function readState(state, purpose = 'connection') {
  try {
    const [payload, sig] = String(state || '').split('.');
    if (!payload || !sig) return null;
    const want = crypto.createHmac('sha256', stateKey()).update(payload).digest('base64url');
    if (sig.length !== want.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(want))) return null;
    const data = JSON.parse(Buffer.from(payload, 'base64url').toString());
    return data && data.purpose === purpose && typeof data.exp === 'number' && data.exp > Date.now() ? data : null;
  } catch { return null; }
}

const sha = (text) => crypto.createHash('sha256').update(String(text)).digest('base64url');
const cookieName = (id) => `oauth_${id}`;
const cookieAttrs = (maxAge) => `HttpOnly; Secure; SameSite=Lax; Path=/api; Max-Age=${maxAge}`;

/** A fresh nonce for one sign-in: `state` fields to sign, and the Set-Cookie value. */
export function startNonce() {
  const nid = crypto.randomBytes(6).toString('hex');
  const nonce = crypto.randomBytes(24).toString('base64url');
  return { state: { nid, nh: sha(nonce) }, cookie: `${cookieName(nid)}=${nonce}; ${cookieAttrs(STATE_MINUTES * 60)}` };
}

function readCookie(req, name) {
  for (const part of String((req && req.headers && req.headers.cookie) || '').split(';')) {
    const at = part.indexOf('=');
    if (at > 0 && part.slice(0, at).trim() === name) return part.slice(at + 1).trim();
  }
  return '';
}

/** Did this browser start the sign-in this state belongs to? */
export function nonceMatches(req, data) {
  if (!data || !/^[0-9a-f]{12}$/.test(String(data.nid || '')) || !data.nh) return false;
  const nonce = readCookie(req, cookieName(data.nid));
  if (!nonce) return false;
  const got = Buffer.from(sha(nonce)), want = Buffer.from(String(data.nh));
  return got.length === want.length && crypto.timingSafeEqual(got, want);
}

/** The Set-Cookie value that removes a sign-in's nonce. */
export function clearNonce(data) {
  const nid = data && /^[0-9a-f]{12}$/.test(String(data.nid || '')) ? data.nid : '0';
  return `${cookieName(nid)}=; ${cookieAttrs(0)}`;
}

/* ─────────────────── the list ─────────────────── */

const cleanName = (name) => String(name || '').trim().replace(/\s+/g, ' ').slice(0, 60);

const shape = (r) => ({ id: r.id, kind: r.kind, name: r.name, account: r.account, problem: r.problem || null,
                        shared: r.shared !== false, createdBy: r.created_by || null,
                        createdAt: r.created_at, ...(r.kind === 'whatsapp' ? { numberId: (r.data || {}).numberId } : {}),
                        ...(r.kind === 'database' ? { engine: (r.data || {}).engine || null, ssl: (r.data || {}).ssl || null } : {}) });

/**
 * The organization's connections. Given `me`, only the ones that person may
 * use (an admin may use them all).
 */
export async function listConnections(orgId, { me = null } = {}) {
  if (!orgId) return [];
  const rows = await sql`select * from connections where org_id = ${orgId} order by kind, lower(name)`;
  const mine = me && !me.isPlatformAdmin && me.orgRole !== 'admin'
    ? rows.filter(r => r.shared !== false || (r.created_by && r.created_by === me.userId))
    : rows;
  return mine.map(shape);
}

/** Shares a connection with everyone who builds automations in the organization, or stops sharing it. */
export async function setConnectionShared({ orgId, id, shared }) {
  const [row] = await sql`update connections set shared = ${!!shared}, updated_at = now() where id = ${id} and org_id = ${orgId} returning id, shared`;
  if (!row) throw fail('No such connection.', 'NOT_FOUND', 404);
  return { id: row.id, shared: !!row.shared };
}

async function nameFree(orgId, name, exceptId = null) {
  const [taken] = await sql`select id from connections where org_id = ${orgId} and lower(name) = lower(${name}) and id <> ${exceptId || ''}`;
  if (taken) throw fail(`There is already a connection called "${name}". Give this one another name.`, 'NAME_TAKEN', 409);
}

/** Stores an account connected through OAuth; connecting the same name again replaces it. */
export async function saveOAuthConnection({ orgId, userId, kind, name, account, tokens }) {
  const clean = cleanName(name) || account;
  const data = { sealed: seal(tokens) };
  const [existing] = await sql`select id, kind from connections where org_id = ${orgId} and lower(name) = lower(${clean})`;
  if (existing && existing.kind !== kind) throw fail(`"${clean}" is already the name of another kind of connection.`, 'NAME_TAKEN', 409);
  if (existing) {
    await sql`update connections set account = ${account}, data = ${JSON.stringify(data)}::jsonb, problem = null, updated_at = now() where id = ${existing.id}`;
    return existing.id;
  }
  const id = crypto.randomUUID();
  await sql`
    insert into connections (id, org_id, kind, name, account, data, created_by, shared)
    values (${id}, ${orgId}, ${kind}, ${clean}, ${account}, ${JSON.stringify(data)}::jsonb, ${userId || null}, false)
  `;
  return id;
}

/** Lets automations send from a linked number. The number must be the organization's. */
export async function createWhatsAppConnection({ orgId, userId, name, numberId }) {
  const [number] = await sql`
    select n.id, n.label, n.phone from wa_numbers n join users u on u.id = n.owner_user_id
    where n.id = ${String(numberId || '')} and u.org_id = ${orgId}
  `;
  if (!number) throw fail('That WhatsApp number is not one of this organization\'s.', 'NO_NUMBER', 404);
  const clean = cleanName(name) || number.label || number.phone || 'WhatsApp';
  await nameFree(orgId, clean);
  const [dup] = await sql`select id from connections where org_id = ${orgId} and kind = 'whatsapp' and data->>'numberId' = ${number.id}`;
  if (dup) throw fail('That number is already connected for automations.', 'ALREADY', 409);
  const id = crypto.randomUUID();
  await sql`
    insert into connections (id, org_id, kind, name, account, data, created_by, shared)
    values (${id}, ${orgId}, 'whatsapp', ${clean}, ${number.phone ? `+${number.phone}` : (number.label || '')},
            ${JSON.stringify({ numberId: number.id })}::jsonb, ${userId || null}, false)
  `;
  return id;
}

/**
 * A database SQL steps can query. Its settings (the password with them) are
 * sealed; screens see only `account`, engine://user@host:port/database.
 */
export async function createDatabaseConnection({ orgId, userId, name, settings }) {
  const s = databaseSettings(settings || {});
  const clean = cleanName(name) || `${ENGINES[s.engine].label} ${s.host}`.slice(0, 60);
  await nameFree(orgId, clean);
  const id = crypto.randomUUID();
  await sql`
    insert into connections (id, org_id, kind, name, account, data, created_by, shared)
    values (${id}, ${orgId}, 'database', ${clean}, ${accountOf(s)},
            ${JSON.stringify({ engine: s.engine, ssl: s.ssl, sealed: seal(s) })}::jsonb, ${userId || null}, false)
  `;
  return id;
}

/** New settings for a database connection; the password stays as it was unless a new one is given. */
export async function updateDatabaseConnection({ orgId, id, settings }) {
  const [row] = await sql`select id, kind, data from connections where id = ${id} and org_id = ${orgId}`;
  if (!row) throw fail('No such connection.', 'NOT_FOUND', 404);
  if (row.kind !== 'database') throw fail('Only a database connection has these settings.', 'WRONG_KIND');
  let old = {};
  try { old = unseal((row.data || {}).sealed); } catch { /* unreadable: the new settings must be whole */ }
  /* What was given replaces what was there; an empty password means "keep it". */
  const given = Object.fromEntries(Object.entries(settings || {}).filter(([k, v]) => v !== undefined && v !== null && !(k === 'password' && v === '')));
  const s = databaseSettings(given.url ? given : { ...old, ...given });
  await sql`
    update connections set account = ${accountOf(s)}, data = ${JSON.stringify({ engine: s.engine, ssl: s.ssl, sealed: seal(s) })}::jsonb,
           problem = null, updated_at = now()
    where id = ${id} and org_id = ${orgId}
  `;
  return { id, account: accountOf(s) };
}

/** This deployment's address as the request reached it (a browser's request reaches the public one). */
export function ownBase(req) {
  const host = String((req.headers && req.headers.host) || '');
  if (!host) return null;
  return `${/^(localhost|127\.0\.0\.1)(:|$)/.test(host) ? 'http' : 'https'}://${host}`;
}

/**
 * Signs in to a database connection and runs `select 1`. Answers { ok } or
 * { ok: false, error }, and keeps the error on the connection as its problem.
 */
export async function checkDatabaseConnection({ orgId, id, baseUrl, fetchImpl }) {
  try {
    await askDatabase(baseUrl, { orgId, connectionId: id, check: true }, { fetchImpl, ms: 30_000 });
    await sql`update connections set problem = null where id = ${id} and org_id = ${orgId}`;
    return { ok: true };
  } catch (err) {
    const error = String(err.message || err).slice(0, 500);
    await sql`update connections set problem = ${error} where id = ${id} and org_id = ${orgId}`.catch(() => {});
    return { ok: false, error };
  }
}

export async function renameConnection({ orgId, id, name }) {
  const clean = cleanName(name);
  if (!clean) throw fail('A connection needs a name.', 'BAD_NAME');
  await nameFree(orgId, clean, id);
  const [row] = await sql`update connections set name = ${clean}, updated_at = now() where id = ${id} and org_id = ${orgId} returning id`;
  if (!row) throw fail('No such connection.', 'NOT_FOUND', 404);
  return { id, name: clean };
}

export async function deleteConnection({ orgId, id }) {
  const [row] = await sql`delete from connections where id = ${id} and org_id = ${orgId} returning id`;
  if (!row) throw fail('No such connection.', 'NOT_FOUND', 404);
  return { ok: true };
}

/* ─────────────────── using one ─────────────────── */

/**
 * May `userId` act with this connection? Whoever added it, the organization's
 * admins (and the platform admin), or anyone once it is shared.
 */
export async function canUseConnection(row, userId) {
  if (!row) return false;
  if (row.shared !== false) return true;
  if (!userId) return false;
  if (row.created_by && row.created_by === userId) return true;
  const [u] = await sql`select is_admin, org_id, org_role from users where id = ${userId}`;
  return !!u && (!!u.is_admin || (u.org_id === row.org_id && u.org_role === 'admin'));
}

/**
 * The connection an automation's step named, for the server to act with.
 *
 * `kinds` is what the step can work with; a name that is some other kind of
 * connection is refused with words that say so. `userId` is who the step
 * acts for (whoever published the automation, or whoever is testing it):
 * a connection they may not use is refused. Every step passes one; leaving
 * it out (undefined) is only for callers that have already checked.
 */
export async function useConnection({ orgId, name, kinds, userId }) {
  const wanted = String(name || '').trim();
  if (!wanted) throw fail('pick a connection', 'NO_CONNECTION');
  const [row] = await sql`select * from connections where org_id = ${orgId} and (lower(name) = lower(${wanted}) or id = ${wanted})`;
  if (!row) throw fail(`there is no connection called "${wanted}" — add it under Connections`, 'NO_CONNECTION');
  if (kinds && !kinds.includes(row.kind)) {
    throw fail(`"${row.name}" is a ${KINDS[row.kind] ? KINDS[row.kind].label : row.kind} connection, which this step cannot use`, 'WRONG_KIND');
  }
  if (userId !== undefined && !(await canUseConnection(row, userId))) {
    throw fail(`the connection "${row.name}" has not been shared with whoever runs this automation — the organization's admin can share it under Connections`, 'NOT_SHARED');
  }
  return row;
}

async function markProblem(id, problem) {
  await sql`update connections set problem = ${problem}, updated_at = now() where id = ${id}`.catch(() => {});
}

const PROVIDERS = {
  gmail: {
    tokenUrl: 'https://oauth2.googleapis.com/token',
    client: () => ({ id: process.env.GOOGLE_CLIENT_ID, secret: process.env.GOOGLE_CLIENT_SECRET }),
  },
  microsoft: {
    tokenUrl: 'https://login.microsoftonline.com/common/oauth2/v2.0/token',
    client: () => ({ id: process.env.MICROSOFT_CLIENT_ID, secret: process.env.MICROSOFT_CLIENT_SECRET }),
  },
};

/**
 * A token that works right now for a Gmail or Microsoft connection, renewed
 * if the stored one has run out. A permission the provider has withdrawn is
 * written on the connection, so the Connections screen says which one to
 * connect again instead of every step failing without a reason.
 */
export async function accessToken(row, { fetchImpl = fetch } = {}) {
  const provider = PROVIDERS[row.kind];
  if (!provider) throw fail('this connection has no mailbox behind it', 'WRONG_KIND');
  const tokens = unseal((row.data || {}).sealed);
  if (tokens.access_token && tokens.expires_at > Date.now() + 60 * 1000) return tokens.access_token;
  if (!tokens.refresh_token) {
    await markProblem(row.id, 'Its permission has run out. Connect it again.');
    throw fail(`the connection "${row.name}" has run out of permission — connect it again under Connections`, 'TOKEN_EXPIRED');
  }
  const client = provider.client();
  const res = await fetchImpl(provider.tokenUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: client.id || '', client_secret: client.secret || '',
                                refresh_token: tokens.refresh_token, grant_type: 'refresh_token' }),
    signal: AbortSignal.timeout(20000),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const gone = data.error === 'invalid_grant';
    const why = gone
      ? (row.kind === 'gmail'
          ? 'Google has withdrawn its permission. Connect it again. If this happens every week, the Google Cloud project\'s consent screen is still in "Testing", where permission lasts 7 days.'
          : 'Microsoft has withdrawn its permission. Connect it again.')
      : (data.error_description || data.error || 'The permission could not be renewed.');
    if (gone) await markProblem(row.id, why);
    throw fail(`the connection "${row.name}" could not be used — ${why}`, gone ? 'TOKEN_EXPIRED' : 'REFRESH_FAILED');
  }
  const next = { ...tokens, access_token: data.access_token,
                 refresh_token: data.refresh_token || tokens.refresh_token,
                 expires_at: Date.now() + (data.expires_in || 3600) * 1000 };
  await sql`update connections set data = ${JSON.stringify({ sealed: seal(next) })}::jsonb, problem = null, updated_at = now() where id = ${row.id}`;
  return next.access_token;
}

/* ─────────────────── connecting: the OAuth round trip ─────────────────── */

export const GOOGLE_SCOPES = 'https://www.googleapis.com/auth/gmail.send https://www.googleapis.com/auth/gmail.readonly email';
export const MICROSOFT_SCOPES = 'offline_access User.Read Mail.Send Mail.Read';

/** Where to send the browser to connect an account; throws if the provider is not set up. */
export function authorizeUrl({ provider, appUrl, state }) {
  if (provider === 'gmail') {
    if (!process.env.GOOGLE_CLIENT_ID) throw fail('Google sign-in is not configured on this installation (GOOGLE_CLIENT_ID).', 'NOT_CONFIGURED', 500);
    const url = new URL('https://accounts.google.com/o/oauth2/v2/auth');
    url.searchParams.set('client_id', process.env.GOOGLE_CLIENT_ID);
    /* The address Google already knows for this project: the Gmail callback
       sees the state is a connection's and hands it over. */
    url.searchParams.set('redirect_uri', `${appUrl}/api/gmail/callback`);
    url.searchParams.set('response_type', 'code');
    url.searchParams.set('scope', GOOGLE_SCOPES);
    url.searchParams.set('access_type', 'offline');
    url.searchParams.set('prompt', 'consent');
    url.searchParams.set('state', state);
    return url.toString();
  }
  if (provider === 'microsoft') {
    if (!process.env.MICROSOFT_CLIENT_ID) {
      throw fail('Microsoft 365 is not configured on this installation yet. It needs MICROSOFT_CLIENT_ID and MICROSOFT_CLIENT_SECRET from an app registered in Microsoft Entra.', 'NOT_CONFIGURED', 500);
    }
    const url = new URL('https://login.microsoftonline.com/common/oauth2/v2.0/authorize');
    url.searchParams.set('client_id', process.env.MICROSOFT_CLIENT_ID);
    url.searchParams.set('redirect_uri', `${appUrl}/api/connections/callback`);
    url.searchParams.set('response_type', 'code');
    url.searchParams.set('response_mode', 'query');
    url.searchParams.set('scope', MICROSOFT_SCOPES);
    url.searchParams.set('prompt', 'select_account');
    url.searchParams.set('state', state);
    return url.toString();
  }
  throw fail('Unknown kind of account.', 'BAD_KIND');
}

/** Trades the code a provider sent back for tokens, and stores the connection. */
export async function finishOAuth({ provider, code, appUrl, state, fetchImpl = fetch }) {
  const isGoogle = provider === 'gmail';
  const client = PROVIDERS[provider].client();
  const res = await fetchImpl(PROVIDERS[provider].tokenUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      code, client_id: client.id || '', client_secret: client.secret || '', grant_type: 'authorization_code',
      redirect_uri: isGoogle ? `${appUrl}/api/gmail/callback` : `${appUrl}/api/connections/callback`,
      ...(isGoogle ? {} : { scope: MICROSOFT_SCOPES }),
    }),
    signal: AbortSignal.timeout(20000),
  });
  const tokens = await res.json().catch(() => ({}));
  if (!res.ok) throw fail(tokens.error_description || tokens.error || 'The provider did not accept the sign-in.', 'EXCHANGE_FAILED');

  const who = await fetchImpl(isGoogle ? 'https://www.googleapis.com/oauth2/v2/userinfo' : 'https://graph.microsoft.com/v1.0/me?$select=mail,userPrincipalName',
                              { headers: { Authorization: `Bearer ${tokens.access_token}` }, signal: AbortSignal.timeout(20000) });
  const profile = await who.json().catch(() => ({}));
  const account = (isGoogle ? profile.email : (profile.mail || profile.userPrincipalName)) || '';

  return saveOAuthConnection({
    orgId: state.orgId, userId: state.userId, kind: provider, name: state.name, account,
    tokens: { access_token: tokens.access_token, refresh_token: tokens.refresh_token || '',
              expires_at: Date.now() + (tokens.expires_in || 3600) * 1000 },
  });
}

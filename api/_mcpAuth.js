/**
 * Who is calling /mcp, and the OAuth 2.1 that lets claude.ai, Claude Desktop
 * or ChatGPT get a token without anyone pasting one.
 *
 * Two kinds of credential reach /mcp, both rows in api_tokens:
 *
 *   8legs_pat_…   a personal access token made in Settings — what Claude
 *                 Code, Cursor and anything else that takes a header use.
 *                 Full access, like the CLI.
 *   8legs_mcp_…   an OAuth access token. Its row is the grant: the person who
 *                 approved it, the client, the scope they chose (read only,
 *                 or read and change), and a refresh token. Both tokens
 *                 rotate in place on every refresh, so the grant stays one
 *                 row in Settings that can be revoked.
 *
 * The prefix is what keeps an OAuth token out of the CLI endpoints:
 * checkAuthOrToken only takes 8legs_pat_, and nothing else takes either.
 */
import crypto from 'crypto';
import { sql } from './_db.js';
import { hashToken } from './_auth.js';

export const PAT_PREFIX = '8legs_pat_';
/** The scope a personal token carries when it was made for MCP (api/tokens.js). */
export const PAT_MCP_SCOPE = 'mcp';
export const ACCESS_PREFIX = '8legs_mcp_';
export const REFRESH_PREFIX = '8legs_mcpr_';
const CODE_PREFIX = '8legs_code_';

/** An access token lives a day; the refresh token behind it 90 days from its last use. */
export const ACCESS_SECONDS = 24 * 60 * 60;
export const REFRESH_DAYS = 90;
/** An authorization code is spent within five minutes, once. */
export const CODE_SECONDS = 5 * 60;

export const SCOPE_READ = 'mcp:read';
export const SCOPE_WRITE = 'mcp:write';
export const SCOPES = [SCOPE_READ, SCOPE_WRITE];

const random = (prefix, bytes = 32) => prefix + crypto.randomBytes(bytes).toString('base64url');
const b64sha = (value) => crypto.createHash('sha256').update(String(value)).digest('base64url');

function sameText(a, b) {
  const x = Buffer.from(String(a)), y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

/**
 * Where this server answers, as the caller reached it. The protected-resource
 * document has to name the very URL the client connected to, and a client
 * that reached us on another host than APP_URL would refuse a mismatch.
 * Tokens are not bound to a host, so nothing is lost by following the request.
 */
export function originOf(req) {
  const h = (req && req.headers) || {};
  /* Host alone: on Vercel it is the domain that routed the request. */
  const host = String(h.host || '').split(',')[0].trim();
  const proto = String(h['x-forwarded-proto'] || 'https').split(',')[0].trim() === 'http' ? 'http' : 'https';
  return `${proto}://${host}`;
}

/* ─────────────────── who is calling /mcp ─────────────────── */

/**
 * The person behind an MCP request, or why there is none.
 *
 * Answers `{ userId, username, tokenId, canWrite }`, or `{ error, status }`
 * when a credential was sent and refused, or `null` when none was sent.
 */
export async function mcpCaller(req) {
  const header = String((req.headers && req.headers.authorization) || '');
  if (!header.startsWith('Bearer ')) return null;
  const credential = header.slice(7).trim();
  const kind = credential.startsWith(PAT_PREFIX) ? 'pat' : credential.startsWith(ACCESS_PREFIX) ? 'oauth' : null;
  if (!kind) return { status: 401, error: 'invalid_token', message: 'This is not an 8Legs token.' };

  const [row] = await sql`
    select t.id, t.user_id, t.kind, t.scope, u.username, u.must_change_password
    from api_tokens t join users u on u.id = t.user_id
    where t.token_hash = ${hashToken(credential)} and t.revoked_at is null
      and (t.expires_at is null or t.expires_at > now())
  `;
  /* A personal token must be one; an OAuth token must be one. A row of the
     other kind under this hash cannot happen, and is refused if it ever does. */
  if (!row || (row.kind || 'pat') !== kind) {
    return { status: 401, error: 'invalid_token', message: 'The token is unknown, expired or revoked.' };
  }
  /* A personal token made for the CLI reaches the CLI's endpoints only. One
     leaked from an old checkout must not wake up one day able to read every
     conversation; /mcp takes the tokens made for it in Settings. */
  const scopes = String(row.scope || '').split(/\s+/).filter(Boolean);
  if (kind === 'pat' && !scopes.includes(PAT_MCP_SCOPE)) {
    return { status: 401, error: 'invalid_token', message: 'This token was made for the CLI. Make one under Settings → Connect an AI, or connect through OAuth.' };
  }
  if (row.must_change_password) {
    return { status: 403, error: 'insufficient_scope', message: 'Sign in to 8Legs and replace your temporary password first.' };
  }
  /* Best-effort, and at most once a minute: a busy conversation makes many calls. */
  sql`update api_tokens set last_used_at = now()
      where id = ${row.id} and (last_used_at is null or last_used_at < now() - interval '1 minute')`.catch(() => {});
  return {
    userId: row.user_id,
    username: row.username,
    tokenId: row.id,
    kind,
    canWrite: kind === 'pat' || scopes.includes(SCOPE_WRITE),
  };
}

/* ─────────────────── clients (RFC 7591) ─────────────────── */

const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]']);
/* Apps known to receive MCP sign-ins on a scheme of their own. Any other app
   scheme must be in reverse-DNS form (com.example.app, RFC 8252 §7.1): a ban
   list cannot keep up with the operating system's own handlers (ms-msdt:,
   search-ms:, intent:), and those are exactly what a hostile client would name. */
const APP_SCHEMES = new Set(['cursor', 'vscode', 'vscode-insiders', 'windsurf', 'claude', 'zed']);

/**
 * Whether a client may be sent back here. https anywhere; http only to the
 * person's own machine (a desktop app or CLI listening on a loopback port);
 * and an app's own scheme (cursor://, vscode://), which RFC 8252 allows for
 * native apps. Never a fragment, never a scheme that runs or reads anything.
 */
export function redirectProblem(uri) {
  if (typeof uri !== 'string' || !uri || uri.length > 500) return 'must be a URL of at most 500 characters';
  let u;
  try { u = new URL(uri); } catch { return 'is not a URL'; }
  if (u.hash) return 'may not carry a fragment';
  const scheme = u.protocol.replace(/:$/, '').toLowerCase();
  if (scheme === 'https') return u.hostname ? null : 'needs a host';
  if (scheme === 'http') return LOOPBACK.has(u.hostname) ? null : 'must be https, or http to localhost';
  if (APP_SCHEMES.has(scheme) || /^[a-z][a-z0-9-]*(\.[a-z0-9-]+)+$/.test(scheme)) return null;
  return 'uses a scheme that is not allowed (https, http to localhost, or an app\'s reverse-DNS scheme)';
}

/**
 * The redirect a request names, against the ones the client registered: the
 * same string, or — for http on a loopback address — the same apart from the
 * port, which a native app picks when it starts listening (RFC 8252 §7.3).
 */
export function redirectAllowed(registered, given) {
  if (typeof given !== 'string' || redirectProblem(given)) return false;
  const list = Array.isArray(registered) ? registered : [];
  if (list.includes(given)) return true;
  let g;
  try { g = new URL(given); } catch { return false; }
  if (g.protocol !== 'http:' || !LOOPBACK.has(g.hostname)) return false;
  return list.some(r => {
    try {
      const u = new URL(r);
      return u.protocol === 'http:' && u.hostname === g.hostname && u.pathname === g.pathname && u.search === g.search;
    } catch { return false; }
  });
}

/**
 * A client registering itself. Anyone may: that is how MCP clients arrive,
 * and a client on its own can do nothing — a person still has to sign in and
 * approve it, on a page that names it and where it sends them back to.
 */
export async function registerClient(body = {}) {
  const uris = Array.isArray(body.redirect_uris) ? body.redirect_uris : [];
  if (!uris.length || uris.length > 10) return { error: 'invalid_redirect_uri', error_description: 'Send one to ten redirect_uris.' };
  for (const uri of uris) {
    const why = redirectProblem(uri);
    if (why) return { error: 'invalid_redirect_uri', error_description: `${String(uri).slice(0, 120)} ${why}.` };
  }
  const grants = Array.isArray(body.grant_types) ? body.grant_types : ['authorization_code', 'refresh_token'];
  if (grants.some(g => !['authorization_code', 'refresh_token'].includes(g))) {
    return { error: 'invalid_client_metadata', error_description: 'Only authorization_code and refresh_token are supported.' };
  }
  const name = cleanName(body.client_name) || 'An MCP client';
  const method = ['client_secret_post', 'client_secret_basic'].includes(body.token_endpoint_auth_method)
    ? body.token_endpoint_auth_method : 'none';
  /* A registration nobody finished within a week is swept, now and then, as
     new ones arrive — anyone may register, so nothing else would clear them. */
  if (Math.random() < 0.05) {
    sql`delete from oauth_clients c where c.last_used_at is null and c.created_at < now() - interval '7 days'
        and not exists (select 1 from api_tokens t where t.client_id = c.id)`.catch(() => {});
  }
  const id = random('mcp_', 18);
  const secret = method === 'none' ? null : random('8legs_cs_', 32);
  await sql`
    insert into oauth_clients (id, name, redirect_uris, secret_hash)
    values (${id}, ${name}, ${JSON.stringify(uris)}::jsonb, ${secret ? hashToken(secret) : null})
  `;
  return {
    client_id: id,
    ...(secret ? { client_secret: secret, client_secret_expires_at: 0 } : {}),
    client_id_issued_at: Math.floor(Date.now() / 1000),
    client_name: name,
    redirect_uris: uris,
    grant_types: ['authorization_code', 'refresh_token'],
    response_types: ['code'],
    token_endpoint_auth_method: method,
    scope: SCOPES.join(' '),
  };
}

/**
 * A client's name as a person will read it: no control characters, and none
 * of the invisible ones that reorder or hide text (a name that renders as
 * "Claude" but is not).
 */
export function cleanName(value) {
  return String(value || '')
    .replace(/[\u0000-\u001f\u007f-\u009f\u00ad\u061c\u180e\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g, '')
    .replace(/\s+/g, ' ').trim().slice(0, 60);
}

/**
 * Where a client sends people back, and whether that is a place 8Legs knows:
 * Claude, ChatGPT, an app on this machine. Anything else is shown on the
 * approval page as unrecognised, because a client may call itself anything.
 */
const KNOWN_HOSTS = ['claude.ai', 'claude.com', 'chatgpt.com', 'chat.openai.com', 'vscode.dev', 'insiders.vscode.dev'];
export function destination(uri) {
  let u;
  try { u = new URL(uri); } catch { return { label: String(uri), known: false }; }
  if (u.protocol === 'http:' && LOOPBACK.has(u.hostname)) return { label: 'an app on this computer', known: true };
  if (u.protocol !== 'https:') {
    const scheme = u.protocol.replace(/:$/, '');
    return { label: `the ${scheme} app`, known: APP_SCHEMES.has(scheme) };
  }
  const host = u.hostname.toLowerCase();
  return { label: host, known: KNOWN_HOSTS.some(k => host === k || host.endsWith(`.${k}`)) };
}

export async function getClient(id) {
  if (typeof id !== 'string' || !id || id.length > 100) return null;
  const [row] = await sql`select id, name, redirect_uris, secret_hash from oauth_clients where id = ${id}`;
  return row || null;
}

/**
 * The client a token request comes from, having proved it is that client:
 * a public client by its id alone (PKCE is what binds the code to it), a
 * confidential one by its secret, in the body or in Basic auth.
 */
export async function authenticateClient(req, body) {
  let id = body.client_id;
  let secret = body.client_secret;
  const header = String((req.headers && req.headers.authorization) || '');
  if (header.startsWith('Basic ')) {
    try {
      const [u, p] = Buffer.from(header.slice(6), 'base64').toString('utf8').split(':');
      id = decodeURIComponent(u || '');
      secret = decodeURIComponent(p || '');
    } catch { return null; }
  }
  const client = await getClient(id);
  if (!client) return null;
  if (client.secret_hash) {
    if (!secret || !sameText(hashToken(String(secret)), client.secret_hash)) return null;
  }
  sql`update oauth_clients set last_used_at = now() where id = ${client.id}`.catch(() => {});
  return client;
}

/* ─────────────────── codes ─────────────────── */

/** The scopes a person granted, as the space-separated list a token carries. */
export const scopeFor = (access) => (access === 'read' ? SCOPE_READ : `${SCOPE_READ} ${SCOPE_WRITE}`);

export async function issueCode({ clientId, userId, redirectUri, codeChallenge, scope, resource }) {
  const code = random(CODE_PREFIX);
  await sql`
    insert into oauth_codes (code_hash, client_id, user_id, redirect_uri, code_challenge, scope, resource, expires_at)
    values (${hashToken(code)}, ${clientId}, ${userId}, ${redirectUri}, ${codeChallenge},
            ${scope}, ${resource || ''}, now() + ${CODE_SECONDS}::int * interval '1 second')
  `;
  /* Spent and expired codes are swept now and then as new ones are written. */
  if (Math.random() < 0.05) sql`delete from oauth_codes where expires_at < now() - interval '1 day'`.catch(() => {});
  return code;
}

/** RFC 7636: the verifier is 43–128 unreserved characters. */
export function verifierMatches(verifier, challenge) {
  if (typeof verifier !== 'string' || !/^[A-Za-z0-9._~-]{43,128}$/.test(verifier)) return false;
  return sameText(b64sha(verifier), String(challenge || ''));
}

/**
 * A code exchanged for the grant it stands for. Marked spent in the same
 * statement that reads it, so two requests racing one code cannot both win;
 * every check after that refuses a code that has already been burned.
 */
export async function redeemCode({ code, clientId, redirectUri, verifier }) {
  if (typeof code !== 'string' || !code.startsWith(CODE_PREFIX)) return null;
  const h = hashToken(code);
  const [row] = await sql`
    update oauth_codes set used_at = now()
    where code_hash = ${h} and used_at is null and expires_at > now()
    returning code_hash, client_id, user_id, redirect_uri, code_challenge, scope, resource
  `;
  if (!row) {
    /* A code seen twice was copied; whoever holds the grant made from it may
       not be who was meant to (RFC 6749 §4.1.2). End that grant. */
    await sql`
      update api_tokens set revoked_at = now()
      where revoked_at is null and id = (select grant_id from oauth_codes where code_hash = ${h} and used_at is not null)
    `;
    return null;
  }
  if (row.client_id !== clientId) return null;
  if (row.redirect_uri !== redirectUri) return null;
  if (!verifierMatches(verifier, row.code_challenge)) return null;
  return row;
}

/* ─────────────────── grants ─────────────────── */

function tokenPair() {
  const access = random(ACCESS_PREFIX);
  const refresh = random(REFRESH_PREFIX);
  return { access, refresh, prefix: access.slice(0, ACCESS_PREFIX.length + 4) };
}

const answer = (pair, scope) => ({
  access_token: pair.access,
  token_type: 'Bearer',
  expires_in: ACCESS_SECONDS,
  refresh_token: pair.refresh,
  scope,
});

/** A new grant: one row, listed in Settings under the client's name. */
export async function issueGrant({ userId, client, scope, codeHash }) {
  const pair = tokenPair();
  const grantId = crypto.randomUUID();
  /* Settings marks the row as a connected AI; the name is the client's own. */
  const name = String(client.name || 'MCP client').slice(0, 80);
  await sql`
    insert into api_tokens (id, user_id, name, token_hash, token_prefix, expires_at,
                            kind, scope, client_id, refresh_hash, refresh_expires_at)
    values (${grantId}, ${userId}, ${name}, ${hashToken(pair.access)}, ${pair.prefix},
            now() + ${ACCESS_SECONDS}::int * interval '1 second',
            'oauth', ${scope}, ${client.id}, ${hashToken(pair.refresh)},
            now() + ${REFRESH_DAYS}::int * interval '1 day')
  `;
  if (codeHash) await sql`update oauth_codes set grant_id = ${grantId} where code_hash = ${codeHash}`;
  return answer(pair, scope);
}

/**
 * A refresh token traded for a new pair. The old pair stops working in the
 * same statement, and the refresh token must have been issued to the client
 * presenting it.
 */
export async function refreshGrant({ refreshToken, client }) {
  if (typeof refreshToken !== 'string' || !refreshToken.startsWith(REFRESH_PREFIX)) return null;
  const pair = tokenPair();
  const [row] = await sql`
    update api_tokens
       set token_hash = ${hashToken(pair.access)}, token_prefix = ${pair.prefix},
           expires_at = now() + ${ACCESS_SECONDS}::int * interval '1 second',
           prev_refresh_hash = refresh_hash,
           refresh_hash = ${hashToken(pair.refresh)},
           refresh_expires_at = now() + ${REFRESH_DAYS}::int * interval '1 day'
     where refresh_hash = ${hashToken(refreshToken)} and client_id = ${client.id} and kind = 'oauth'
       and revoked_at is null and refresh_expires_at > now()
       and user_id in (select id from users where not coalesce(must_change_password, false))
    returning scope
  `;
  if (row) return answer(pair, row.scope);
  /* The refresh token this one replaced, presented again: either the client
     or a thief has a copy, and there is no telling which. End the grant; the
     person connects again (RFC 9700 §4.14.2). */
  await sql`
    update api_tokens set revoked_at = now()
    where kind = 'oauth' and revoked_at is null and prev_refresh_hash = ${hashToken(refreshToken)}
  `;
  return null;
}

/** RFC 7009: either token of a grant ends the whole grant. Personal tokens are revoked in Settings. */
export async function revokeGrant(token) {
  if (typeof token !== 'string' || !(token.startsWith(ACCESS_PREFIX) || token.startsWith(REFRESH_PREFIX))) return;
  const h = hashToken(token);
  await sql`
    update api_tokens set revoked_at = now()
    where kind = 'oauth' and revoked_at is null and (token_hash = ${h} or refresh_hash = ${h})
  `;
}

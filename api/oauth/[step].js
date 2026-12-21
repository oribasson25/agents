import crypto from 'crypto';
import { checkCredentials } from '../_login.js';
import { clientIp, rateLimit } from '../_throttle.js';
import { avatarSvg } from '../_mark.js';
import {
  originOf, registerClient, getClient, authenticateClient, redirectAllowed,
  issueCode, redeemCode, issueGrant, refreshGrant, revokeGrant, scopeFor, SCOPES, cleanName, destination,
} from '../_mcpAuth.js';

/** An address's network: an IPv6 address by its /64, so rotating within one network does not reset a limit. */
function networkOf(ip) {
  const a = String(ip || '');
  return a.includes(':') ? a.split(':').slice(0, 4).join(':') : a;
}

/**
 * OAuth 2.1 for the MCP server, so claude.ai, Claude Desktop and ChatGPT can
 * connect with a URL and a sign-in instead of a pasted token.
 *
 *   GET  /.well-known/oauth-protected-resource[/mcp]   → step=metadata&doc=resource  (RFC 9728)
 *   GET  /.well-known/oauth-authorization-server       → step=metadata&doc=as        (RFC 8414)
 *   POST /oauth/register                               → step=register               (RFC 7591)
 *   GET  /oauth/authorize                              → the page: sign in, choose, allow
 *   POST /oauth/authorize                              → what that page sends
 *   POST /oauth/token                                  → step=token (code + PKCE, refresh)
 *   POST /oauth/revoke                                 → step=revoke                 (RFC 7009)
 *
 * The rewrites in vercel.json map the public paths here. The logic lives in
 * api/_mcpAuth.js; this file is the HTTP around it.
 */
export default async function handler(req, res) {
  const step = String((req.query && req.query.step) || '');
  try {
    if (step === 'metadata') return metadata(req, res);
    if (step === 'authorize') return req.method === 'POST' ? authorizePost(req, res) : authorizePage(req, res);
    /* The machine-to-machine steps answer browsers too: a web client (the
       MCP Inspector, a single-page app) calls them from its own origin. */
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type');
    res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
    if (req.method === 'OPTIONS') return res.status(204).end();
    if (step === 'register') return register(req, res);
    if (step === 'token') return token(req, res);
    if (step === 'revoke') return revoke(req, res);
    return res.status(404).json({ error: 'not_found' });
  } catch (err) {
    console.error(`[oauth] ${step} failed:`, err.message);
    return res.status(500).json({ error: 'server_error', error_description: 'Something went wrong. Try again.' });
  }
}

/* ─────────────────── discovery ─────────────────── */

function metadata(req, res) {
  const base = originOf(req);
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Cache-Control', 'public, max-age=300');
  if (req.method === 'OPTIONS') return res.status(204).end();
  if (req.query.doc === 'resource') {
    return res.json({
      resource: `${base}/mcp`,
      authorization_servers: [base],
      bearer_methods_supported: ['header'],
      scopes_supported: SCOPES,
      resource_name: '8Legs',
      resource_documentation: `${base}/`,
    });
  }
  return res.json({
    issuer: base,
    authorization_endpoint: `${base}/oauth/authorize`,
    token_endpoint: `${base}/oauth/token`,
    registration_endpoint: `${base}/oauth/register`,
    revocation_endpoint: `${base}/oauth/revoke`,
    response_types_supported: ['code'],
    response_modes_supported: ['query'],
    grant_types_supported: ['authorization_code', 'refresh_token'],
    code_challenge_methods_supported: ['S256'],
    token_endpoint_auth_methods_supported: ['none', 'client_secret_post', 'client_secret_basic'],
    revocation_endpoint_auth_methods_supported: ['none', 'client_secret_post', 'client_secret_basic'],
    scopes_supported: SCOPES,
  });
}

/* ─────────────────── registration ─────────────────── */

async function register(req, res) {
  if (req.method !== 'POST') return res.status(405).end();
  if (!(await rateLimit(`oauth-register:${networkOf(clientIp(req))}`, 30, 3600))) {
    return res.status(429).json({ error: 'slow_down', error_description: 'Too many registrations from here. Try again later.' });
  }
  const body = bodyOf(req);
  const made = await registerClient(body);
  if (made.error) return res.status(400).json(made);
  res.setHeader('Cache-Control', 'no-store');
  return res.status(201).json(made);
}

/* ─────────────────── the page a person approves on ─────────────────── */

/** The request as the client sent it, read the same way by the page and by its POST. */
function authRequest(source) {
  const s = source || {};
  const pick = (k) => (typeof s[k] === 'string' ? s[k] : '');
  return {
    response_type: pick('response_type'),
    client_id: pick('client_id'),
    redirect_uri: pick('redirect_uri'),
    state: pick('state').slice(0, 1000),
    code_challenge: pick('code_challenge'),
    code_challenge_method: pick('code_challenge_method') || 'plain',
    scope: pick('scope').slice(0, 300),
    resource: pick('resource').slice(0, 500),
  };
}

/**
 * Whether the request can be answered at all. Every problem is shown on the
 * page and nobody is sent anywhere: anyone may register a client, so a
 * redirect made before the person has done anything would let any link on
 * this domain bounce a browser to any address the registrant named (RFC 9700
 * §4.11.2). The only redirects are the ones a person causes, by allowing or
 * cancelling.
 */
async function checkRequest(ar) {
  const client = await getClient(ar.client_id);
  if (!client) return { fatal: 'This app is not registered with 8Legs. Start connecting again from the app.' };
  if (!redirectAllowed(client.redirect_uris, ar.redirect_uri)) {
    return { fatal: 'This app asked to be sent back to an address it did not register. Start connecting again from the app.' };
  }
  if (ar.response_type !== 'code') return { fatal: 'This app asked for a kind of sign-in 8Legs does not offer. Start connecting again from the app.' };
  if (!ar.code_challenge || ar.code_challenge_method !== 'S256' || !/^[A-Za-z0-9_-]{43}$/.test(ar.code_challenge)) {
    return { fatal: 'This app did not secure its sign-in request (PKCE with S256 is required). Start connecting again from the app.' };
  }
  return { client };
}

function backTo(ar, params) {
  const u = new URL(ar.redirect_uri);
  for (const [k, v] of Object.entries(params)) if (v) u.searchParams.set(k, v);
  if (ar.state) u.searchParams.set('state', ar.state);
  return u.toString();
}

const esc = (v) => String(v == null ? '' : v).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

function where(uri) {
  try {
    const u = new URL(uri);
    return u.protocol === 'http:' || u.protocol === 'https:' ? u.host : `${u.protocol}//${u.host}`;
  } catch { return uri; }
}

function securePage(res, nonce) {
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Content-Security-Policy',
    `default-src 'none'; style-src 'unsafe-inline'; img-src data:; script-src 'nonce-${nonce}'; connect-src 'self'; form-action 'none'; frame-ancestors 'none'; base-uri 'none'`);
}

async function authorizePage(req, res) {
  if (req.method !== 'GET') return res.status(405).end();
  const ar = authRequest(req.query);
  const checked = await checkRequest(ar);
  const nonce = crypto.randomBytes(16).toString('base64');
  securePage(res, nonce);
  if (checked.fatal) return res.status(400).send(page({ nonce, problem: checked.fatal }));
  const readOnlyAsked = ar.scope && !ar.scope.split(/\s+/).includes('mcp:write') && ar.scope.split(/\s+/).includes('mcp:read');
  return res.status(200).send(page({ nonce, ar, client: checked.client, readOnlyAsked }));
}

async function authorizePost(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  /* From this page only. A cross-site request can be JSON only after a
     preflight this endpoint never answers, so the media type is compared
     exactly (a "text/plain; x=application/json" is a simple request and gets
     no preflight); and a browser that names its origin must name ours. A
     password is required either way. */
  const type = String(req.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
  if (type !== 'application/json') return res.status(415).json({ error: 'Send JSON.' });
  const from = req.headers.origin;
  if (from && from !== originOf(req)) return res.status(403).json({ error: 'Approve on the 8Legs page itself.' });
  const body = bodyOf(req);
  const ar = authRequest(body);
  const checked = await checkRequest(ar);
  if (checked.fatal) return res.status(400).json({ error: checked.fatal });

  if (body.decision !== 'allow') return res.json({ redirect: backTo(ar, { error: 'access_denied' }) });

  const username = String(body.username || '').trim();
  const password = String(body.password || '');
  if (!username || !password) return res.status(400).json({ error: 'Enter your username and password.' });
  const signed = await checkCredentials(req, username, password);
  if (!signed.user) {
    return res.status(signed.status).json({ error: signed.status === 401 ? 'That username and password do not match.' : signed.error });
  }
  if (signed.user.must_change_password) {
    return res.status(403).json({ error: 'Sign in to 8Legs first and replace your temporary password, then connect again.' });
  }

  const code = await issueCode({
    clientId: checked.client.id,
    userId: signed.user.id,
    redirectUri: ar.redirect_uri,
    codeChallenge: ar.code_challenge,
    scope: scopeFor(body.access === 'read' ? 'read' : 'write'),
    resource: ar.resource,
  });
  return res.json({ redirect: backTo(ar, { code }) });
}

/* ─────────────────── tokens ─────────────────── */

function oauthError(res, status, error, description) {
  res.setHeader('Cache-Control', 'no-store');
  return res.status(status).json({ error, ...(description ? { error_description: description } : {}) });
}

async function token(req, res) {
  if (req.method !== 'POST') return res.status(405).end();
  if (!(await rateLimit(`oauth-token:${clientIp(req)}`, 120, 60))) return oauthError(res, 429, 'slow_down');
  const body = bodyOf(req);
  const client = await authenticateClient(req, body);
  if (!client) return oauthError(res, 401, 'invalid_client', 'Unknown client, or wrong client secret.');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Pragma', 'no-cache');

  if (body.grant_type === 'authorization_code') {
    const grant = await redeemCode({
      code: body.code, clientId: client.id, redirectUri: String(body.redirect_uri || ''), verifier: body.code_verifier,
    });
    if (!grant) return oauthError(res, 400, 'invalid_grant', 'The code is wrong, used, expired, or was not issued to this client and redirect.');
    return res.json(await issueGrant({ userId: grant.user_id, client, scope: grant.scope, codeHash: grant.code_hash }));
  }

  if (body.grant_type === 'refresh_token') {
    const next = await refreshGrant({ refreshToken: body.refresh_token, client });
    if (!next) return oauthError(res, 400, 'invalid_grant', 'The refresh token is wrong, expired or revoked. Connect again.');
    return res.json(next);
  }

  return oauthError(res, 400, 'unsupported_grant_type');
}

async function revoke(req, res) {
  if (req.method !== 'POST') return res.status(405).end();
  const body = bodyOf(req);
  /* RFC 7009: answer 200 whether or not the token was known. */
  await revokeGrant(body.token);
  return res.status(200).json({});
}

/** Vercel parses JSON and form bodies; a raw string (an unusual content type) is read as either. */
function bodyOf(req) {
  const b = req.body;
  if (b && typeof b === 'object' && !Buffer.isBuffer(b)) return b;
  const text = Buffer.isBuffer(b) ? b.toString('utf8') : typeof b === 'string' ? b : '';
  if (!text) return {};
  try { return JSON.parse(text); } catch { /* not JSON */ }
  return Object.fromEntries(new URLSearchParams(text));
}

/* ─────────────────── the page ─────────────────── */

function page({ nonce, problem, ar, client, readOnlyAsked }) {
  const mark = avatarSvg('#EF9F27', 44, 'currentColor');
  const name = client ? esc(cleanName(client.name) || 'An MCP client') : '';
  const dest = ar ? destination(ar.redirect_uri) : { label: '', known: true };
  const body = problem
    ? `<h1>Can't connect</h1><p class="lead">${esc(problem)}</p>`
    : `
      <h1>Connect <span class="who">${name}</span> to 8Legs</h1>
      <p class="dest">Access goes to <b>${esc(dest.label)}</b></p>
      ${dest.known ? '' : `<p class="warn"><b>8Legs does not recognise this app.</b> Any app can call itself anything. Allow it only if you started connecting from <b>${esc(dest.label)}</b> yourself, just now.</p>`}
      <p class="lead">It will work in your 8Legs account as you — with exactly the access you have in your organization.</p>
      <ul class="can">
        <li>Build and change AI Agents, Tables, Automations and Apps</li>
        <li>Read your conversations, test runs, errors and usage</li>
        <li>Test what it builds — which can send messages and spend model credit</li>
      </ul>
      <form id="f" autocomplete="on" novalidate>
        <fieldset class="access">
          <legend>What it may do</legend>
          <label class="opt"><input type="radio" name="access" value="write" ${readOnlyAsked ? '' : 'checked'}>
            <span><b>Read and change</b><small>Everything you can do yourself</small></span></label>
          <label class="opt"><input type="radio" name="access" value="read" ${readOnlyAsked ? 'checked' : ''}>
            <span><b>Read only</b><small>Look, never change or run anything</small></span></label>
        </fieldset>
        <label class="field"><span>Username</span><input name="username" autocomplete="username" autocapitalize="none" spellcheck="false" required></label>
        <label class="field"><span>Password</span><input name="password" type="password" autocomplete="current-password" required></label>
        <div id="err" class="err" role="alert" hidden></div>
        <div class="row">
          <button type="button" id="deny" class="ghost">Cancel</button>
          <button type="submit" id="allow" class="primary">Allow</button>
        </div>
      </form>
      <p class="foot">You'll be sent back to <b>${esc(where(ar.redirect_uri))}</b>. Disconnect it at any time under Settings → Access tokens.</p>`;

  /* The request rides in the page as data. `<` is escaped so nothing in it can close the script. */
  const data = ar ? JSON.stringify(ar).replace(/</g, '\\u003c') : 'null';
  const script = ar ? `
    const ar = ${data};
    const f = document.getElementById('f'), err = document.getElementById('err');
    const allow = document.getElementById('allow'), deny = document.getElementById('deny');
    async function send(decision) {
      err.hidden = true; allow.disabled = deny.disabled = true;
      allow.textContent = decision === 'allow' ? 'Connecting…' : 'Allow';
      try {
        const r = await fetch(location.pathname, { method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ ...ar, decision, access: f.access.value, username: f.username.value, password: f.password.value }) });
        const d = await r.json().catch(() => ({}));
        if (d.redirect) { location.assign(d.redirect); return; }
        throw new Error(d.error || 'Something went wrong. Try again.');
      } catch (e) {
        err.textContent = e.message; err.hidden = false;
        allow.disabled = deny.disabled = false; allow.textContent = 'Allow';
      }
    }
    f.addEventListener('submit', (e) => { e.preventDefault(); send('allow'); });
    deny.addEventListener('click', () => send('deny'));
    f.username.focus();` : '';

  return `<!doctype html>
<html lang="en"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>Connect to 8Legs</title>
<style>
  :root { --bg:#f2f4f8; --card:#fff; --ink:#0d0f14; --soft:#5b6578; --muted:#8a97b0; --line:#d8dde8; --field:#f7f8fb; --primary:#EF9F27; --danger:#dc2626; color-scheme: light; }
  @media (prefers-color-scheme: dark) { :root { --bg:#0e1015; --card:#171a21; --ink:#e9ebf1; --soft:#a9b1c2; --muted:#7a859b; --line:#272c37; --field:#1d2129; color-scheme: dark; } }
  * { box-sizing: border-box; }
  body { margin:0; min-height:100vh; display:flex; align-items:center; justify-content:center; padding:24px 16px;
         background:var(--bg); color:var(--ink); font: 15px/1.5 'Plus Jakarta Sans', ui-sans-serif, system-ui, -apple-system, 'Segoe UI', sans-serif; }
  main { width:100%; max-width:440px; background:var(--card); border:1px solid var(--line); border-radius:18px; padding:28px 26px 22px; box-shadow:0 10px 40px rgba(13,15,20,.08); }
  .brand { display:flex; align-items:center; gap:10px; font-weight:800; letter-spacing:-.01em; margin-bottom:18px; }
  h1 { font-size:21px; line-height:1.3; margin:0 0 8px; letter-spacing:-.015em; }
  .who { color:var(--primary); }
  .lead { margin:0 0 12px; color:var(--soft); }
  .dest { margin:-2px 0 12px; font-size:14px; color:var(--soft); }
  .dest b { color:var(--ink); }
  .warn { margin:0 0 14px; padding:10px 12px; border-radius:10px; font-size:13.5px; line-height:1.5;
          background:rgba(220,38,38,.08); border:1px solid rgba(220,38,38,.35); color:var(--ink); }
  .can { margin:0 0 18px; padding-left:18px; color:var(--soft); font-size:14px; }
  .can li { margin:3px 0; }
  fieldset { border:0; padding:0; margin:0 0 14px; }
  legend { font-size:12px; font-weight:700; color:var(--muted); text-transform:uppercase; letter-spacing:.06em; margin-bottom:8px; }
  .opt { display:flex; gap:10px; align-items:flex-start; padding:10px 12px; border:1px solid var(--line); border-radius:12px; margin-bottom:8px; cursor:pointer; }
  .opt:has(input:checked) { border-color:var(--primary); background:rgba(239,159,39,.08); }
  .opt input { margin-top:4px; accent-color:var(--primary); }
  .opt b { display:block; font-size:14px; } .opt small { color:var(--muted); font-size:12.5px; }
  .field { display:block; margin-bottom:12px; }
  .field span { display:block; font-size:13px; font-weight:600; margin-bottom:5px; }
  .field input { width:100%; padding:10px 12px; border-radius:10px; border:1px solid var(--line); background:var(--field); color:var(--ink); font:inherit; font-size:16px; }
  .field input:focus { outline:2px solid var(--primary); outline-offset:1px; border-color:transparent; }
  .row { display:flex; gap:10px; justify-content:flex-end; margin-top:6px; }
  button { font:inherit; font-weight:700; font-size:14px; padding:10px 18px; border-radius:10px; cursor:pointer; border:1px solid var(--line); }
  .primary { background:var(--primary); border-color:var(--primary); color:#0a0a0a; min-width:110px; }
  .ghost { background:transparent; color:var(--ink); }
  button:disabled { opacity:.6; cursor:default; }
  .err { color:var(--danger); font-size:13.5px; margin:2px 0 10px; }
  .foot { margin:16px 0 0; font-size:12.5px; color:var(--muted); }
</style></head>
<body><main>
  <div class="brand">${mark}<span>8Legs</span></div>
  ${body}
</main>
${script ? `<script nonce="${nonce}">${script}</script>` : ''}
</body></html>`;
}

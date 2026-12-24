/**
 * SQL against an organization's own database: PostgreSQL, MySQL or SQL Server.
 *
 * This file is plain logic the SQL step, the Connections screen and the
 * probes share: a database's settings, a query's :names and its parameters.
 * Queries are run by api/_sqlRun.js, which only api/automation-sql.js
 * imports, so the drivers — SQL Server's brings 40 MB of Azure sign-in
 * libraries — are bundled with that one function and no other. Nothing here
 * may import a driver, or _sqlRun.js.
 *
 * Values never go into the query's text. A query names them `:name`, and
 * they are sent to the database apart from it, as parameters (`$1` for
 * PostgreSQL, `?` escaped by mysql2, `@name` for SQL Server). A customer's
 * message or a webhook's body can then be anything at all without changing
 * what the query does.
 */
import { internalSecret } from './_auth.js';

export const ENGINES = {
  postgres: { label: 'PostgreSQL', port: 5432 },
  mysql:    { label: 'MySQL', port: 3306 },
  mssql:    { label: 'SQL Server', port: 1433 },
};

/* ssl: 'require' encrypts and does not check the certificate (self-signed
   ones are common on a company's own server); 'verify' also checks it is the
   host's; 'off' sends in the clear, for a server that has no TLS. */
export const SSL_MODES = ['require', 'verify', 'off'];

export const SQL_LIMITS = {
  rows: 5000, defaultRows: 500,
  timeoutSeconds: 120, defaultTimeout: 30,
  params: 50, queryChars: 20000,
  connectMs: 10000,
};

export const fail = (message, code = 'BAD_DATABASE') => Object.assign(new Error(message), { code, status: 400 });

/* ─────────────────── a database's settings ─────────────────── */

/** A connection string's parts, for whoever pastes one. */
function fromUrl(raw) {
  let u;
  try { u = new URL(String(raw).trim()); } catch { throw fail('That connection string is not one that can be read.'); }
  const engine = { 'postgres:': 'postgres', 'postgresql:': 'postgres', 'mysql:': 'mysql', 'mariadb:': 'mysql', 'sqlserver:': 'mssql', 'mssql:': 'mssql' }[u.protocol];
  if (!engine) throw fail('A connection string starts with postgres://, mysql:// or sqlserver://.');
  const mode = (u.searchParams.get('sslmode') || u.searchParams.get('ssl-mode') || '').toLowerCase();
  const ssl = /disable|false|off/.test(mode) ? 'off' : /verify/.test(mode) ? 'verify' : 'require';
  return {
    engine, host: u.hostname.replace(/^\[|\]$/g, ''), port: u.port ? Number(u.port) : undefined,
    database: decodeURIComponent(u.pathname.replace(/^\//, '')), user: decodeURIComponent(u.username), password: decodeURIComponent(u.password), ssl,
  };
}

/**
 * Settings that can be stored: { engine, host, port, database, user, password, ssl }.
 * Takes them one by one or as `url`, a connection string. Throws with words a
 * person can act on.
 */
export function databaseSettings(input = {}) {
  const src = input.url ? { ...fromUrl(input.url), ...Object.fromEntries(Object.entries(input).filter(([k, v]) => k !== 'url' && v !== undefined && v !== '')) } : input;
  const engine = String(src.engine || '').toLowerCase();
  if (!ENGINES[engine]) throw fail('Pick the kind of database: postgres, mysql or mssql (SQL Server).');
  const host = String(src.host || '').trim().replace(/^\[|\]$/g, '');
  if (!host || host.length > 255 || /[\s/\\@]/.test(host)) throw fail('The host is the server\'s address, such as db.example.com.');
  const port = src.port === undefined || src.port === '' || src.port === null ? ENGINES[engine].port : Number(src.port);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw fail('The port is a number from 1 to 65535.');
  const database = String(src.database || '').trim();
  if (database.length > 128) throw fail('The database name is too long.');
  const user = String(src.user || '').trim();
  if (!user || user.length > 128) throw fail('The database needs a user name to sign in with.');
  const password = String(src.password ?? '');
  if (password.length > 1024) throw fail('The password is too long.');
  const ssl = SSL_MODES.includes(src.ssl) ? src.ssl : src.ssl === false ? 'off' : src.ssl === true ? 'require' : 'require';
  return { engine, host, port, database, user, password, ssl };
}

/** What a screen shows of a database connection: everything but the password. */
export const accountOf = (s) => `${s.engine}://${s.user}@${s.host}:${s.port}${s.database ? `/${s.database}` : ''}`;

/* ─────────────────── the query ─────────────────── */

/*
 * Walks the query's text, skipping what cannot hold a parameter: quoted
 * strings and names, comments, PostgreSQL's $tag$ strings and its :: casts.
 * `onName(name, start, end)` is called for every :name outside them.
 */
function scan(query, onName) {
  const q = String(query);
  let i = 0;
  while (i < q.length) {
    const ch = q[i];
    const two = q.slice(i, i + 2);
    if (ch === '\'' || ch === '"' || ch === '`') {
      let j = i + 1;
      for (;;) {
        const k = q.indexOf(ch, j);
        if (k === -1) { j = q.length; break; }
        if (q[k + 1] === ch) { j = k + 2; continue; }   /* '' inside a string */
        if (ch === '\'' && q[k - 1] === '\\' && q[k - 2] !== '\\') { j = k + 1; continue; }   /* MySQL's \' */
        j = k + 1; break;
      }
      i = j;
    } else if (ch === '[') {
      const k = q.indexOf(']', i + 1);
      i = k === -1 ? q.length : k + 1;
    } else if (two === '--') {
      const k = q.indexOf('\n', i);
      i = k === -1 ? q.length : k + 1;
    } else if (two === '/*') {
      const k = q.indexOf('*/', i + 2);
      i = k === -1 ? q.length : k + 2;
    } else if (ch === '$' && /^\$[A-Za-z_]?\w*\$/.test(q.slice(i))) {
      const tag = q.slice(i).match(/^\$[A-Za-z_]?\w*\$/)[0];
      const k = q.indexOf(tag, i + tag.length);
      i = k === -1 ? q.length : k + tag.length;
    } else if (two === '::') {
      i += 2;
    } else if (ch === ':' && /[A-Za-z_]/.test(q[i + 1] || '') && q[i - 1] !== ':') {
      const m = q.slice(i + 1).match(/^[A-Za-z_][A-Za-z0-9_]*/);
      onName(m[0], i, i + 1 + m[0].length);
      i += 1 + m[0].length;
    } else {
      i++;
    }
  }
}

/** The :names a query uses, each once, in order. */
export function queryNames(query) {
  const out = [];
  scan(query, (name) => { if (!out.includes(name)) out.push(name); });
  return out;
}

/** A value as a database takes it: objects and lists as JSON text. */
export function sqlValue(v) {
  if (v === undefined) return null;
  if (v === null || typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') return v;
  if (v instanceof Date) return v;
  return JSON.stringify(v);
}

/**
 * The query in the engine's own placeholders, and the values that go with
 * it. `params` is { name: value }. A :name with no value is an error, so a
 * typo never quietly sends NULL.
 */
export function bindParams(query, engine, params = {}) {
  const q = String(query);
  const parts = [];
  const values = [];
  const index = new Map();
  let last = 0;
  scan(q, (name, start, end) => {
    if (!Object.prototype.hasOwnProperty.call(params, name)) throw fail(`uses :${name}, which is not one of its parameters`, 'NO_PARAM');
    parts.push(q.slice(last, start));
    if (engine === 'postgres') {
      if (!index.has(name)) { values.push(sqlValue(params[name])); index.set(name, values.length); }
      parts.push(`$${index.get(name)}`);
    } else if (engine === 'mysql') {
      values.push(sqlValue(params[name]));
      parts.push('?');
    } else {
      if (!index.has(name)) { index.set(name, true); values.push([name, sqlValue(params[name])]); }
      parts.push(`@${name}`);
    }
    last = end;
  });
  parts.push(q.slice(last));
  return { text: parts.join(''), values };
}

/** Does the query only read? (Anything else is treated as changing the database.) */
export function isReadOnlyQuery(query) {
  /* Strings and comments out, then: one statement, starting with a reading word. */
  const bare = String(query)
    .replace(/--[^\n]*/g, ' ').replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/'(?:[^']|'')*'/g, "''").replace(/"(?:[^"]|"")*"/g, '""')
    .trim().replace(/;\s*$/, '');
  if (!bare || bare.includes(';')) return false;
  return /^(select|show|explain|describe|desc|values)\b/i.test(bare) && !/\binto\b/i.test(bare.split(/\bfrom\b/i)[0]);
}

/* ─────────────────── asking the function that runs queries ─────────────────── */

/**
 * Has api/automation-sql.js run a query (or `check: true`) on a database
 * connection. Answers its result; throws with the database's own words.
 * `baseUrl` is this deployment's public address.
 */
export async function askDatabase(baseUrl, body, { fetchImpl = fetch, ms = 60_000 } = {}) {
  if (!baseUrl) throw new Error('the database cannot be reached from here');
  let res;
  try {
    res = await fetchImpl(`${String(baseUrl).replace(/\/+$/, '')}/api/automation-sql`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Internal-Secret': internalSecret() },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(Math.max(1000, ms)),
    });
  } catch (err) {
    if (err && (err.name === 'TimeoutError' || err.name === 'AbortError')) throw new Error('the database did not answer in time');
    throw err;
  }
  const data = await res.json().catch(() => null);
  if (!data || typeof data !== 'object') throw new Error(`the database could not be asked (${res.status})`);
  if (data.error) throw Object.assign(new Error(String(data.error)), { code: 'QUERY_FAILED' });
  return data;
}

/**
 * Runs a query on an organization's database. Imported by
 * api/automation-sql.js alone: the drivers are bundled with that function.
 *
 * The database is reached only at a public address, checked as the HTTP
 * step's are (api/_netGuard.js), and the connection goes to the very address
 * that was checked (pinned), so a second DNS answer cannot turn it inward.
 * The certificate is still checked against the host's name.
 */
import dns from 'dns/promises';
import net from 'net';
import { isPublicAddress, netGuardTesting } from './_netGuard.js';
import { databaseSettings, bindParams, SQL_LIMITS, fail } from './_sqlQuery.js';

/* ─────────────────── reaching the database ─────────────────── */

const INSIDE = 'That database is on a private or internal address, which 8Legs does not connect to. Use the address it has on the internet.';

/** The one address to connect to: every address the host has must be public. */
export async function publicAddress(host, { allowPrivate = false, lookup = dns.lookup } = {}) {
  const lenient = allowPrivate || netGuardTesting.allowPrivate;
  const h = String(host || '').toLowerCase().replace(/\.$/, '');
  if (!lenient && (!h || h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.internal') || h.endsWith('.local'))) throw fail(INSIDE, 'PRIVATE');
  let addresses;
  if (net.isIP(h)) addresses = [{ address: h, family: net.isIP(h) }];
  else {
    try { addresses = await lookup(h, { all: true, verbatim: true }); } catch { throw fail(`Could not find the database server "${host}".`, 'NO_HOST'); }
  }
  if (!addresses || !addresses.length) throw fail(`Could not find the database server "${host}".`, 'NO_HOST');
  if (!lenient && addresses.some(a => !isPublicAddress(a.address))) throw fail(INSIDE, 'PRIVATE');
  return addresses[0].address;
}

/** A socket to that address, once it is connected. */
function connectTo(address, port, ms) {
  return new Promise((resolve, reject) => {
    const socket = net.connect({ host: address, port });
    const timer = setTimeout(() => { socket.destroy(); reject(fail('The database did not answer in time.', 'TIMEOUT')); }, ms);
    socket.once('connect', () => { clearTimeout(timer); resolve(socket); });
    socket.once('error', (err) => { clearTimeout(timer); reject(err); });
  });
}

const tlsFor = (s) => (s.ssl === 'off' ? false : { rejectUnauthorized: s.ssl === 'verify' });

async function onPostgres({ s, address, text, values, timeoutMs, rollback, drivers }) {
  const pg = drivers.pg || (await import('pg')).default;
  const client = new pg.Client({
    host: address, port: s.port, database: s.database || undefined, user: s.user, password: s.password,
    /* The certificate is checked against the name, though the connection goes to the address. */
    ssl: s.ssl === 'off' ? false : { ...tlsFor(s), host: s.host, ...(net.isIP(s.host) ? {} : { servername: s.host }) },
    connectionTimeoutMillis: Math.min(SQL_LIMITS.connectMs, timeoutMs),
    statement_timeout: timeoutMs, query_timeout: timeoutMs + 2000,
    application_name: '8legs-automation',
  });
  await client.connect();
  try {
    if (rollback) await client.query('begin');
    const res = await client.query({ text, values });
    const last = Array.isArray(res) ? res[res.length - 1] : res;
    return { rows: last.rows || [], columns: (last.fields || []).map(f => f.name), rowCount: last.rowCount ?? null };
  } finally {
    if (rollback) await client.query('rollback').catch(() => {});
    await client.end().catch(() => {});
  }
}

async function onMysql({ s, address, text, values, timeoutMs, rollback, drivers }) {
  const mysql = drivers.mysql || (await import('mysql2/promise')).default;
  const conn = await mysql.createConnection({
    host: s.host, port: s.port, database: s.database || undefined, user: s.user, password: s.password,
    stream: () => net.connect({ host: address, port: s.port }),
    ssl: s.ssl === 'off' ? undefined : { ...tlsFor(s), verifyIdentity: s.ssl === 'verify' },
    connectTimeout: SQL_LIMITS.connectMs, multipleStatements: false,
    supportBigNumbers: true, bigNumberStrings: true,
  });
  try {
    if (rollback) await conn.query('START TRANSACTION');
    const [result, fields] = await conn.query({ sql: text, values, timeout: timeoutMs });
    if (Array.isArray(result)) return { rows: result, columns: (fields || []).map(f => f.name), rowCount: result.length };
    return { rows: [], columns: [], rowCount: result.affectedRows ?? null, insertId: result.insertId || undefined };
  } finally {
    if (rollback) await conn.query('ROLLBACK').catch(() => {});
    await conn.end().catch(() => {});
  }
}

async function onMssql({ s, address, text, values, timeoutMs, rollback, drivers, allowPrivate, lookup }) {
  const mssql = drivers.mssql || (await import('mssql')).default;
  const pool = new mssql.ConnectionPool({
    server: s.host, port: s.port, database: s.database || undefined, user: s.user, password: s.password,
    connectionTimeout: SQL_LIMITS.connectMs, requestTimeout: timeoutMs, pool: { max: 1, min: 0 },
    options: {
      encrypt: s.ssl !== 'off', trustServerCertificate: s.ssl !== 'verify', appName: '8legs-automation',
      /* The address that was checked; a redirect to another server (Azure) is checked too. */
      connector: async (opts) => {
        const to = opts && opts.host && String(opts.host).toLowerCase() !== s.host.toLowerCase()
          ? await publicAddress(opts.host, { allowPrivate, lookup }) : address;
        return connectTo(to, (opts && opts.port) || s.port, SQL_LIMITS.connectMs);
      },
    },
  });
  await pool.connect();
  let tx = null;
  try {
    if (rollback) { tx = new mssql.Transaction(pool); await tx.begin(); }
    const req = tx ? new mssql.Request(tx) : pool.request();
    for (const [name, v] of values) req.input(name, v);
    const res = await req.query(text);
    const rows = res.recordset || [];
    return { rows: [...rows], columns: rows.columns ? Object.keys(rows.columns) : Object.keys(rows[0] || {}),
             rowCount: Array.isArray(res.rowsAffected) ? res.rowsAffected.reduce((a, b) => a + b, 0) : null };
  } finally {
    if (tx) await tx.rollback().catch(() => {});
    await pool.close().catch(() => {});
  }
}

/** Database errors in words, without the password or the internals. */
function plainError(err, s) {
  const msg = String((err && err.message) || err || 'The query failed.');
  const code = err && err.code;
  if (code === 'ECONNREFUSED') return `The database at ${s.host}:${s.port} refused the connection. Is the port right, and does it accept connections from the internet?`;
  if (code === 'ETIMEDOUT' || code === 'TIMEOUT' || /timeout/i.test(msg) && /connect/i.test(msg)) return `The database at ${s.host}:${s.port} did not answer in time. It may only accept known addresses (a firewall).`;
  if (/self[- ]signed|certificate|unable to verify/i.test(msg)) return `${msg} — set SSL to "require" to encrypt without checking the certificate.`;
  return msg.split(s.password || '\u0000').join('••••').slice(0, 1000);
}

/**
 * Runs one query. Returns { rows, columns, count, rowCount, truncated, first }.
 * `rollback` runs it in a transaction that is undone (testing a step on its
 * own). `drivers` and `lookup` are for probes.
 */
export async function runQuery({ settings, query, params = {}, limit = SQL_LIMITS.defaultRows, timeoutSeconds = SQL_LIMITS.defaultTimeout,
                                 rollback = false, allowPrivate = false, drivers = {}, lookup = dns.lookup }) {
  const s = databaseSettings(settings);
  const text0 = String(query || '');
  if (!text0.trim()) throw fail('There is no query to run.');
  if (text0.length > SQL_LIMITS.queryChars) throw fail(`The query is longer than ${SQL_LIMITS.queryChars} characters.`);
  const max = Math.max(1, Math.min(SQL_LIMITS.rows, Math.floor(Number(limit) || SQL_LIMITS.defaultRows)));
  const timeoutMs = Math.max(1, Math.min(SQL_LIMITS.timeoutSeconds, Number(timeoutSeconds) || SQL_LIMITS.defaultTimeout)) * 1000;
  const { text, values } = bindParams(text0, s.engine, params);
  const address = await publicAddress(s.host, { allowPrivate, lookup });
  const run = { postgres: onPostgres, mysql: onMysql, mssql: onMssql }[s.engine];
  let got;
  try {
    got = await run({ s, address, text, values, timeoutMs, rollback, drivers, allowPrivate, lookup });
  } catch (err) {
    throw Object.assign(new Error(plainError(err, s)), { code: 'QUERY_FAILED' });
  }
  const rows = (got.rows || []).slice(0, max).map(r => ({ ...r }));
  return {
    rows, first: rows[0] ?? null, count: rows.length, columns: got.columns || [],
    rowCount: got.rowCount ?? null, truncated: (got.rows || []).length > max,
    ...(got.insertId ? { insertId: got.insertId } : {}), ...(rollback ? { rolledBack: true } : {}),
  };
}

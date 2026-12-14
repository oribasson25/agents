/**
 * "Start counting again" in Admin › Usage (api/admin/billing.js): the usage
 * counted so far is set aside, and OpenRouter's figure for the key is counted
 * from the same moment, so the two can be compared.
 *
 *   node --import ./probes/stub-db.mjs probes/usage-reset-probe.mjs
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { seal } from '../api/_connections.js';

let passed = 0;
const check = async (name, fn) => {
  try { await fn(); passed++; } catch (err) { console.error(`✗ ${name}\n  ${err.stack || err.message}`); process.exitCode = 1; }
};

/* ── the database and OpenRouter ── */
const KEY = 'sk-or-v1-PLATFORM';
const platformRow = { openrouter_key: seal(KEY), default_model: 'anthropic/claude-sonnet-4.5', monthly_ceiling_usd: '50' };
const statements = [];
globalThis.__db = (text, params) => {
  if (/select \* from platform_billing/.test(text)) return [platformRow];
  if (/delete from llm_usage/.test(text)) {
    statements.push({ text, params });
    return [{ usage_reset_at: new Date().toISOString(), archived: 435, counters: 6 }];
  }
  return [];
};
let keyAnswer = { status: 200, json: { data: { usage: 29.24, usage_monthly: 29.24 } } };
const asked = [];
globalThis.fetch = async (url, opts = {}) => {
  asked.push({ url, auth: (opts.headers || {}).Authorization });
  const { status, json } = keyAnswer;
  return { ok: status >= 200 && status < 300, status, json: async () => json, text: async () => JSON.stringify(json) };
};

const { resetUsage, openRouterSince, keyId } = await import('../api/admin/billing.js');
const admin = { userId: 'u-admin', username: 'admin' };

/* ── starting again ── */
await check('nothing is reset when OpenRouter cannot say what the key has used', async () => {
  statements.length = 0;
  keyAnswer = { status: 500, json: { error: { message: 'down' } } };
  const r = await resetUsage(admin);
  assert.ok(r.error && /nothing was reset/.test(r.error), r.error);
  assert.equal(statements.length, 0);
});

await check('otherwise one statement moves the rows, sets the counters to $0 and writes down the moment', async () => {
  statements.length = 0; asked.length = 0;
  keyAnswer = { status: 200, json: { data: { usage: 29.24, usage_monthly: 29.24 } } };
  const r = await resetUsage(admin);
  assert.equal(r.ok, true, r.error);
  assert.equal(asked[0].url, 'https://openrouter.ai/api/v1/key');
  assert.equal(asked[0].auth, `Bearer ${KEY}`, 'asked with the platform key');
  assert.equal(statements.length, 1, 'all of it in one statement, so it happens whole or not at all');
  const { text, params } = statements[0];
  assert.match(text, /delete from llm_usage returning \*/);
  assert.match(text, /insert into llm_usage_archive \(row\) select to_jsonb\(m\) from moved m/, 'the rows are kept, as JSON');
  assert.match(text, /update llm_month_spend set spent_usd = 0/);
  assert.ok(!/held_usd\s*=/.test(text), 'holds of calls in flight are left alone');
  assert.match(text, /usage_reset_at = now\(\)/);
  assert.ok(params.includes('u-admin'), 'who started it');
  assert.ok(params.includes(29.24), 'OpenRouter\'s figure at that moment');
  assert.ok(params.includes(keyId(KEY)), 'and which key it belongs to');
  assert.ok(!params.some((v) => String(v).includes('sk-or')), 'never the key itself');
});

/* ── OpenRouter over the same stretch ── */
const monthStart = new Date(Date.UTC(2026, 11, 1)).toISOString();
const info = (usage, usageMonthly) => ({ ok: true, usage, usageMonthly });
const resetRow = (at, baseline, key = KEY) => ({ usage_reset_at: at, openrouter_usage_baseline: String(baseline), openrouter_baseline_key: keyId(key) });

await check('after starting again this month, OpenRouter counts from the same moment', async () => {
  const r = openRouterSince({ p: resetRow('2026-12-14T16:50:00Z', 29.24), key: KEY, info: info(30.0, 30.0), monthStart });
  assert.equal(Math.round(r.usd * 100) / 100, 0.76);
  assert.equal(r.why, '');
});

await check('a different key since then has no figure to compare, and says why', async () => {
  const r = openRouterSince({ p: resetRow('2026-12-14T16:50:00Z', 29.24, 'sk-or-v1-OLD'), key: KEY, info: info(1, 1), monthStart });
  assert.deepEqual(r, { usd: null, why: 'key-changed' });
});

await check('a start in an earlier month counts the calendar month, as OpenRouter does', async () => {
  const r = openRouterSince({ p: resetRow('2026-11-20T10:00:00Z', 5), key: KEY, info: info(40, 12.5), monthStart });
  assert.deepEqual(r, { usd: 12.5, why: '' });
  const never = openRouterSince({ p: {}, key: KEY, info: info(40, 12.5), monthStart });
  assert.deepEqual(never, { usd: 12.5, why: '' });
});

await check('no figure when OpenRouter cannot be read, or there is no key', async () => {
  assert.deepEqual(openRouterSince({ p: {}, key: KEY, info: { ok: false, why: 'x' }, monthStart }), { usd: null, why: 'unreadable' });
  assert.deepEqual(openRouterSince({ p: {}, key: '', info: null, monthStart }), { usd: null, why: 'no-key' });
});

/* ── the screen ── */
const src = fs.readFileSync(new URL('../agentforge.html', import.meta.url), 'utf8');
await check('the Usage tab compares the two and offers to start again, behind a question', async () => {
  assert.ok(src.includes("put('reset', { resetUsage: true })"));
  assert.ok(src.includes('<ConfirmDialog busy={busy === \'reset\'}'));
  assert.ok(src.includes('data-usage-gap') && src.includes('data.month.gapUsd'));
  assert.ok(!src.includes('info.usageMonthly)}</span>'), 'OpenRouter\'s whole month is no longer set next to a stretch it does not match');
});

const migration = fs.readFileSync(new URL('../migrations/052-usage-reset.sql', import.meta.url), 'utf8');
await check('migration 052 makes the archive and the columns the reset writes', async () => {
  for (const s of ['create table if not exists llm_usage_archive', 'usage_reset_at', 'usage_reset_by', 'openrouter_usage_baseline', 'openrouter_baseline_key']) {
    assert.ok(migration.includes(s), s);
  }
});

console.log(`${process.exitCode ? '✗' : '✓'} usage-reset-probe: ${passed} checks passed`);

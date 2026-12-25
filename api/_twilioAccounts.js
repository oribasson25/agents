import crypto from 'node:crypto';
import { sql } from './_db.js';
import { seal, unseal } from './_connections.js';
import { twilioAccount, accountInfo, findNumber, pointNumber, e164 } from './_twilio.js';

/*
 * The Twilio accounts phone numbers are in (migrations/073-org-twilio-accounts.sql):
 *
 *   the platform's own (TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN), whose numbers
 *     the platform admin gives to organizations (api/admin/phone-numbers.js);
 *   an organization's own, which its admin connects and adds numbers from
 *     (api/phone/numbers.js).
 *
 * A number's twilio_account_id says which: null is the platform's. An account
 * here is `{ sid, token, id, orgId, platform }`, id and orgId null for the
 * platform's.
 *
 * Whatever Twilio sends names its account (AccountSid) and is checked with
 * that account's token; then what it is about (the number called, a
 * campaign's call) must be in that account (owns). An organization knows its
 * own token, so what it could sign with it reaches only its own numbers.
 */

const fail = (status, message) => Object.assign(new Error(message), { status });
const SID = /^AC[0-9a-f]{32}$/i;
const NUMBER_SID = /^PN[0-9a-f]{32}$/i;

/** The platform's account, or null when it is not set up. */
export function platformAccount() {
  const a = twilioAccount();
  return a ? { ...a, id: null, orgId: null, platform: true } : null;
}

function fromRow(r) {
  if (!r) return null;
  let token = '';
  try { token = unseal(r.auth_token); } catch { return null; }
  if (typeof token !== 'string' || !token) return null;
  return { sid: r.account_sid, token, id: r.id, orgId: r.org_id, platform: false };
}

/** What the organization's screen shows of its own account (never the token), or null. */
export async function orgAccountRow(orgId) {
  if (!orgId) return null;
  const [r] = await sql`select id, org_id, account_sid, name, created_at from org_twilio_accounts where org_id = ${orgId}`;
  return r || null;
}

/** The organization's own account, ready to use, or null (none, or its token cannot be read). */
export async function orgAccount(orgId) {
  if (!orgId) return null;
  const [r] = await sql`select * from org_twilio_accounts where org_id = ${orgId}`;
  return fromRow(r);
}

export async function accountById(id) {
  if (typeof id !== 'string' || !id || id.length > 80) return null;
  const [r] = await sql`select * from org_twilio_accounts where id = ${id}`;
  return fromRow(r);
}

/** The account a request from Twilio says it came from: the platform's, or an organization's own. */
export async function accountBySid(sid) {
  if (typeof sid !== 'string' || !SID.test(sid)) return null;
  const p = platformAccount();
  if (p && p.sid === sid) return p;
  const [r] = await sql`select * from org_twilio_accounts where account_sid = ${sid}`;
  return fromRow(r);
}

/** The account a number is in. */
export async function accountOfNumber(row) {
  if (!row) return null;
  return row.twilio_account_id ? accountById(row.twilio_account_id) : platformAccount();
}

/** The account a call went through (phone_calls.twilio_account_id; null: the platform's). */
export async function accountOfCall(row) {
  if (!row) return null;
  return row.twilio_account_id ? accountById(row.twilio_account_id) : platformAccount();
}

/** Whether the number is in this account. */
export function owns(account, row) {
  if (!account || !row) return false;
  return row.twilio_account_id ? account.id === row.twilio_account_id : !!account.platform;
}

/* ─────────────────── an organization's own account ─────────────────── */

/**
 * Connects the organization's own Twilio account, or gives the one it has a
 * new token. The SID and token are tried on Twilio first. Not the platform's
 * account, not one another organization connected, and not a different one
 * while numbers from the one it has are still here.
 */
export async function connectOrgAccount({ orgId, userId = null, accountSid, authToken }, { fetchImpl } = {}) {
  const given = String(accountSid || '').trim();
  if (!SID.test(given)) throw fail(400, 'The Account SID starts with AC and has 32 more letters and digits, as on your Twilio account\'s home page.');
  const sid = `AC${given.slice(2).toLowerCase()}`;
  const token = String(authToken || '').trim();
  if (!/^[A-Za-z0-9]{16,64}$/.test(token)) throw fail(400, 'Paste the Auth Token as Twilio shows it, from your Twilio account\'s home page.');
  const platform = platformAccount();
  if (platform && platform.sid.toLowerCase() === sid.toLowerCase()) throw fail(409, 'This is the platform\'s own Twilio account.');
  const [elsewhere] = await sql`select org_id from org_twilio_accounts where account_sid = ${sid}`;
  if (elsewhere && elsewhere.org_id !== orgId) throw fail(409, 'This Twilio account is connected to another organization.');
  const current = await orgAccountRow(orgId);
  if (current && current.account_sid !== sid) {
    const [{ n }] = await sql`select count(*)::int as n from phone_numbers where twilio_account_id = ${current.id}`;
    if (n) throw fail(409, 'Another Twilio account is connected, with numbers. Disconnect it first.');
  }
  let info;
  try {
    info = await accountInfo({ sid, token }, { fetchImpl });
  } catch (err) {
    if (err.twilioStatus === 401 || err.twilioStatus === 404) throw fail(400, 'Twilio did not accept this Account SID and Auth Token.');
    throw err;
  }
  if (info.status && info.status !== 'active') throw fail(400, `This Twilio account is ${info.status}.`);
  const id = current ? current.id : crypto.randomUUID();
  await sql`
    insert into org_twilio_accounts (id, org_id, account_sid, auth_token, name, created_by)
    values (${id}, ${orgId}, ${sid}, ${seal(token)}, ${info.name || ''}, ${userId})
    on conflict (org_id) do update
      set account_sid = excluded.account_sid, auth_token = excluded.auth_token, name = excluded.name, updated_at = now()
  `;
  return { id, sid, name: info.name || '' };
}

/**
 * Disconnects the organization's own account. Its numbers leave with it:
 * Twilio stops sending their calls here (when the token still works; a number
 * already gone from the account is fine). `{ removed }`.
 */
export async function disconnectOrgAccount(orgId, { fetchImpl } = {}) {
  const row = await orgAccountRow(orgId);
  if (!row) return { removed: 0 };
  const account = await accountById(row.id);
  const numbers = await sql`select id, provider_sid from phone_numbers where twilio_account_id = ${row.id}`;
  if (account) {
    for (const n of numbers) await pointNumber(account, n.provider_sid, '', { fetchImpl }).catch(() => {});
  }
  await sql`delete from phone_numbers where twilio_account_id = ${row.id}`;
  await sql`delete from org_twilio_accounts where id = ${row.id}`;
  return { removed: numbers.length };
}

/** `AC…` with all but its last four hidden: enough to tell which account, nothing to use. */
export const maskedSid = (sid) => (sid ? `AC…${String(sid).slice(-4)}` : '');

/* ─────────────────── numbers in an account ─────────────────── */

/**
 * A number in `account` joins the organization, and Twilio is told to send
 * its calls to `webhook`. The number must be in the account, take calls, and
 * not be here already. `{ id }`.
 */
export async function addNumber({ account, orgId, number: given, label = '', userId = null, webhook }, { fetchImpl } = {}) {
  if (!account) throw fail(503, 'There is no Twilio account to add it from.');
  const number = e164(given);
  if (!number) throw fail(400, 'Write the number in full, with its country code, like +972 4 376 7977.');
  if (!/^https?:\/\/[^/]+\/api\//.test(webhook || '')) throw fail(503, 'The platform does not know its own address (APP_URL), so it cannot tell Twilio where to send calls.');
  const [taken] = await sql`select org_id from phone_numbers where number = ${number}`;
  if (taken) throw fail(409, taken.org_id === orgId ? 'This number is already here.' : 'This number already belongs to another organization.');
  const found = await findNumber(account, number, { fetchImpl });
  if (!found) {
    throw fail(404, account.platform ? 'The platform\'s Twilio account does not have this number. Buy it in Twilio first.'
      : 'Your Twilio account does not have this number. Buy it in Twilio first, or check the number.');
  }
  if (!found.voice) throw fail(400, 'This number cannot take calls.');
  const id = crypto.randomUUID();
  await sql`
    insert into phone_numbers (id, org_id, number, provider, provider_sid, label, created_by, twilio_account_id)
    values (${id}, ${orgId}, ${number}, 'twilio', ${found.sid}, ${String(label || '').trim().slice(0, 60)}, ${userId}, ${account.id})
  `;
  try {
    await pointNumber(account, found.sid, webhook, { fetchImpl });
  } catch (err) {
    await sql`delete from phone_numbers where id = ${id}`;
    throw err;
  }
  return { id, number };
}

/** The number leaves its organization, and Twilio stops sending its calls here (a number already gone from the account is fine). */
export async function releaseNumber(row, { fetchImpl } = {}) {
  const account = await accountOfNumber(row);
  if (account && NUMBER_SID.test(row.provider_sid || '')) {
    /* Gone from the account (404), or the account no longer lets us in (401): it is let go here all the same. */
    await pointNumber(account, row.provider_sid, '', { fetchImpl }).catch((err) => { if (err.twilioStatus !== 404 && err.twilioStatus !== 401) throw err; });
  }
  await sql`delete from phone_numbers where id = ${row.id}`;
}

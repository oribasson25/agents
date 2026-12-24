import { sql } from '../_db.js';
import { requireAdmin } from '../_auth.js';
import { resealed } from '../_connections.js';
import { workerAuthorized } from '../_waControl.js';

/**
 * Seals every stored secret again under the current key, after
 * CONNECTIONS_KEY is set or changed (api/_connections.js). Platform admin only.
 *
 *   GET  → { counts } — how many are still under an older key, per place, and how many no key opens
 *   POST → the same, after sealing the older ones again
 *
 * Covers: connections (Gmail, Microsoft tokens), the platform's OpenRouter key,
 * organizations' own model keys, WhatsApp linked-device keys, the secret
 * global variables (org_variables), the MCP servers' keys and tokens
 * (org_mcp_servers), and organizations' own Twilio Auth Tokens
 * (org_twilio_accounts). Safe to run
 * twice; what is already current is left as it is. Values are never returned.
 *
 * Vercel's cron also calls it (vercel.json, with CRON_SECRET), and then a GET
 * seals too: so after CONNECTIONS_KEY changes and the site is redeployed,
 * everything moves to the new key by itself within minutes. A run that finds
 * nothing older writes nothing and logs nothing. Stopping partway is harmless:
 * every value is under either key, and both still open it.
 */

export default async function handler(req, res) {
  const fromCron = workerAuthorized(req);
  const admin = fromCron ? { userId: 'cron' } : await requireAdmin(req, res);
  if (!admin) return;
  if (req.method !== 'GET' && req.method !== 'POST') return res.status(405).json({ error: 'GET or POST' });
  const write = fromCron || req.method === 'POST';

  const counts = {};
  const tally = (place, what) => {
    counts[place] = counts[place] || { current: 0, older: 0, resealed: 0, unreadable: 0 };
    counts[place][what] += 1;
  };
  /* One value: count it, and when write, hand the new text to `save`. */
  const visit = async (place, sealedText, save) => {
    let next;
    try { next = resealed(sealedText); } catch { tally(place, 'unreadable'); return; }
    if (next === null) { tally(place, 'current'); return; }
    tally(place, 'older');
    if (write) { await save(next); tally(place, 'resealed'); }
  };

  try {
    for (const row of await sql`select id, data from connections where data ? 'sealed'`) {
      await visit('connections', row.data.sealed, (next) =>
        sql`update connections set data = jsonb_set(data, '{sealed}', to_jsonb(${next}::text)) where id = ${row.id}`);
    }
    for (const row of await sql`select openrouter_key from platform_billing where openrouter_key <> ''`) {
      await visit('platform_openrouter_key', row.openrouter_key, (next) =>
        sql`update platform_billing set openrouter_key = ${next} where id = true`);
    }
    for (const row of await sql`select org_id, api_key from org_model_keys where api_key <> ''`) {
      await visit('org_model_keys', row.api_key, (next) =>
        sql`update org_model_keys set api_key = ${next} where org_id = ${row.org_id}`);
    }
    for (const row of await sql`select number_id, k, v from wa_auth where v like 'v1.%'`) {
      await visit('wa_auth', row.v, (next) =>
        sql`update wa_auth set v = ${next} where number_id = ${row.number_id} and k = ${row.k}`);
    }
    for (const row of await sql`select id, value from org_variables where secret and value <> ''`) {
      await visit('org_variables', row.value, (next) =>
        sql`update org_variables set value = ${next} where id = ${row.id} and secret`);
    }
    for (const row of await sql`select id, sealed from org_mcp_servers where sealed <> ''`) {
      await visit('org_mcp_servers', row.sealed, (next) =>
        sql`update org_mcp_servers set sealed = ${next} where id = ${row.id} and sealed = ${row.sealed}`);
    }
    for (const row of await sql`select id, auth_token from org_twilio_accounts where auth_token <> ''`) {
      await visit('org_twilio_accounts', row.auth_token, (next) =>
        sql`update org_twilio_accounts set auth_token = ${next} where id = ${row.id} and auth_token = ${row.auth_token}`);
    }
  } catch (err) {
    console.error('[reseal]', err);
    return res.status(500).json({ error: 'Stopped partway; run it again.', counts });
  }
  const found = Object.values(counts).some((c) => c.older || c.unreadable);
  if (!fromCron || found) console.log(`[reseal] ${write ? 'resealed' : 'checked'} by ${admin.userId}:`, JSON.stringify(counts));
  return res.json({ counts });
}

import { requireAdmin } from '../_auth.js';
import { sql } from '../_db.js';
import { appBaseUrl } from '../_agentRunner.js';
import { listNumbers, e164 } from '../_twilio.js';
import { numberById } from '../_phoneNumbers.js';
import { platformAccount, addNumber, releaseNumber, maskedSid } from '../_twilioAccounts.js';

/**
 * The platform's phone numbers, for the platform admin: every number in the
 * platform's Twilio account (TWILIO_ACCOUNT_SID), and which organization each
 * is given to. A number given to an organization shows in its Phone numbers at
 * once; its admin picks the chatbot that answers it, and cannot take it away.
 * (Organizations' own Twilio accounts and their numbers are theirs:
 * api/phone/numbers.js. They are only counted here.)
 *
 *   GET  → { ready, error, numbers: [{ number, name, voice, inTwilio, id, orgId, orgName, label, agentName }],
 *            orgs: [{ id, name, kind }], own: [{ orgId, orgName, sid, numbers }] }
 *          inTwilio false: given to an organization but no longer in the account
 *   POST { op: 'give', number, orgId }  the number goes to the organization: added (Twilio
 *                                       is told to send its calls here), or moved from the one
 *                                       it was given to (which loses it, and whose chatbot no
 *                                       longer answers it)
 *        { op: 'take', id }             the number leaves its organization, and Twilio stops
 *                                       sending its calls here
 */

const fail = (status, message) => Object.assign(new Error(message), { status });

async function overview() {
  const account = platformAccount();
  const [rows, orgs, own] = await Promise.all([
    sql`
      select p.id, p.number, p.label, p.org_id, o.name as org_name, a.data->>'name' as agent_name
      from phone_numbers p
      join organizations o on o.id = p.org_id
      left join agents a on a.id = p.agent_id
      where p.twilio_account_id is null
      order by p.created_at`,
    sql`select id, name, kind from organizations order by lower(name)`,
    sql`
      select t.org_id, o.name as org_name, t.account_sid,
             (select count(*)::int from phone_numbers p where p.twilio_account_id = t.id) as numbers
      from org_twilio_accounts t join organizations o on o.id = t.org_id
      order by lower(o.name)`,
  ]);
  let inTwilio = [];
  let error = '';
  if (account) {
    try { inTwilio = await listNumbers(account); } catch (err) { error = err.message; }
  }
  const given = new Map(rows.map((r) => [r.number, r]));
  const shape = (n, r) => ({
    number: n ? n.number : r.number, name: n ? n.name : '', voice: n ? n.voice : true, inTwilio: !!n,
    id: r ? r.id : null, orgId: r ? r.org_id : null, orgName: r ? r.org_name : '', label: r ? r.label || '' : '', agentName: r ? r.agent_name || '' : '',
  });
  const numbers = inTwilio.map((n) => shape(n, given.get(n.number)));
  /* Given, but not in the account any more (released in Twilio, or the list could not be read). */
  const listed = new Set(inTwilio.map((n) => n.number));
  for (const r of rows) if (!listed.has(r.number)) numbers.push({ ...shape(null, r), inTwilio: !!error });
  return {
    ready: !!account,
    error,
    numbers,
    orgs: orgs.map((o) => ({ id: o.id, name: o.name, kind: o.kind || 'organization' })),
    own: own.map((o) => ({ orgId: o.org_id, orgName: o.org_name, sid: maskedSid(o.account_sid), numbers: o.numbers })),
  };
}

async function give(req, admin, b) {
  const account = platformAccount();
  if (!account) throw fail(503, 'Twilio is not set up on the server: set TWILIO_ACCOUNT_SID and TWILIO_AUTH_TOKEN, then deploy.');
  const orgId = typeof b.orgId === 'string' ? b.orgId.slice(0, 80) : '';
  const [org] = orgId ? await sql`select id from organizations where id = ${orgId}` : [];
  if (!org) throw fail(404, 'No such organization.');
  const number = e164(b.number);
  if (!number) throw fail(400, 'Write the number in full, with its country code, like +972 4 376 7977.');
  const [row] = await sql`select * from phone_numbers where number = ${number}`;
  if (row && row.twilio_account_id) throw fail(409, 'This number is in an organization\'s own Twilio account, not the platform\'s.');
  if (row) {
    if (row.org_id === org.id) return { id: row.id, moved: false };
    /* A new organization: the old one's chatbot no longer answers it, and its name for it goes too. */
    await sql`update phone_numbers set org_id = ${org.id}, agent_id = null, label = '', updated_at = now() where id = ${row.id}`;
    return { id: row.id, moved: true };
  }
  const done = await addNumber({ account, orgId: org.id, number, userId: admin.userId || null, webhook: `${appBaseUrl(req)}/api/phone/twilio` });
  return { id: done.id, moved: false };
}

async function take(b) {
  const row = await numberById(b.id);
  if (!row) throw fail(404, 'No such number.');
  if (row.twilio_account_id) throw fail(409, 'This number is in an organization\'s own Twilio account: its admin removes it.');
  await releaseNumber(row);
  return { ok: true };
}

export default async function handler(req, res) {
  const admin = await requireAdmin(req, res);
  if (!admin) return;
  res.setHeader('Cache-Control', 'no-store');
  try {
    if (req.method === 'GET') return res.json(await overview());
    if (req.method !== 'POST') return res.status(405).end();
    const b = req.body || {};
    if (b.op === 'give') return res.json(await give(req, admin, b));
    if (b.op === 'take') return res.json(await take(b));
    return res.status(400).json({ error: 'op must be give or take' });
  } catch (err) {
    if (!err.status) console.error('[admin phone numbers] error:', err.message);
    return res.status(err.status || 500).json({ error: err.status ? err.message : 'Something went wrong. Please try again.' });
  }
}

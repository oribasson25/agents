import crypto from 'node:crypto';
import { checkAuthOrToken } from '../_auth.js';
import { sql } from '../_db.js';
import { member, isOrgAdmin } from '../_access.js';
import { appBaseUrl } from '../_agentRunner.js';
import { twilioAccount, findNumber, pointNumber, e164 } from '../_twilio.js';
import { numberById, mayAddNumbers } from '../_phoneNumbers.js';

/**
 * The organization's phone numbers, and which chatbot answers each.
 *
 *   GET   everyone in the organization: { numbers: [{ id, number, label, agentId, agentName }],
 *         canManage, canAdd, platformAdmin, ready }
 *   POST  { op: 'add', number, label? }    the platform admin, or the admin of an organization
 *                                          the platform admin opened (mayAddNumbers): a number
 *                                          the platform's Twilio account holds joins this
 *                                          organization, and Twilio is told to send its calls here
 *         { op: 'assign', id, agentId }    the organization's admin: which chatbot answers it
 *                                          (null: none, and calls are turned away)
 *         { op: 'rename', id, label }      the organization's admin
 *         { op: 'remove', id }             whoever may add: the number leaves, and Twilio
 *                                          stops sending its calls here
 */

const MAX_LABEL = 60;
const fail = (status, message) => Object.assign(new Error(message), { status });

async function list(orgId) {
  const rows = await sql`
    select p.id, p.number, p.label, p.agent_id, a.data->>'name' as agent_name
    from phone_numbers p left join agents a on a.id = p.agent_id
    where p.org_id = ${orgId}
    order by p.created_at
  `;
  return rows.map((r) => ({ id: r.id, number: r.number, label: r.label || '', agentId: r.agent_id || null, agentName: r.agent_name || '' }));
}

async function ownNumber(me, id) {
  const row = await numberById(id);
  if (!row || row.org_id !== me.orgId) throw fail(404, 'No such number in this organization.');
  return row;
}

async function add(req, me, b) {
  const account = twilioAccount();
  if (!account) throw fail(503, 'Phone calls are not set up: TWILIO_ACCOUNT_SID and TWILIO_AUTH_TOKEN are missing on the server.');
  const number = e164(b.number);
  if (!number) throw fail(400, 'Write the number in full, with its country code, like +972 4 376 7977.');
  /* Where Twilio will send its calls; a request with no host (a script on a schedule) and no APP_URL has none. */
  const webhook = `${appBaseUrl(req)}/api/phone/twilio`;
  if (!/^https?:\/\/[^/]+\/api\//.test(webhook)) throw fail(503, 'The platform does not know its own address (APP_URL), so it cannot tell Twilio where to send calls.');
  const [taken] = await sql`select org_id from phone_numbers where number = ${number}`;
  if (taken) throw fail(409, taken.org_id === me.orgId ? 'This number is already here.' : 'This number already belongs to another organization.');
  const found = await findNumber(account, number);
  if (!found) throw fail(404, me.isPlatformAdmin ? 'The platform\'s Twilio account does not have this number. Buy it in Twilio first.'
    : 'The platform\'s Twilio account does not have this number. Ask the platform\'s admin to buy it first.');
  if (!found.voice) throw fail(400, 'This number cannot take calls.');
  const id = crypto.randomUUID();
  const label = typeof b.label === 'string' ? b.label.trim().slice(0, MAX_LABEL) : '';
  await sql`
    insert into phone_numbers (id, org_id, number, provider, provider_sid, label, created_by)
    values (${id}, ${me.orgId}, ${number}, 'twilio', ${found.sid}, ${label}, ${me.userId || null})
  `;
  try {
    await pointNumber(account, found.sid, webhook);
  } catch (err) {
    await sql`delete from phone_numbers where id = ${id}`;
    throw err;
  }
  return { id };
}

async function assign(me, b) {
  const row = await ownNumber(me, b.id);
  let agentId = null;
  if (b.agentId !== null && b.agentId !== undefined && b.agentId !== '') {
    if (typeof b.agentId !== 'string') throw fail(400, 'agentId must be an agent\'s id, or null.');
    const [a] = await sql`select id, org_id, data ->> 'kind' as kind from agents where id = ${b.agentId.slice(0, 80)}`;
    if (!a || a.org_id !== me.orgId) throw fail(404, 'No such agent in this organization.');
    if (a.kind === 'analyzer') throw fail(400, 'A recording analyzer does not take calls: it is sent recordings over its API.');
    agentId = a.id;
  }
  await sql`update phone_numbers set agent_id = ${agentId}, updated_at = now() where id = ${row.id}`;
  return { ok: true };
}

async function rename(me, b) {
  const row = await ownNumber(me, b.id);
  const label = typeof b.label === 'string' ? b.label.trim().slice(0, MAX_LABEL) : '';
  await sql`update phone_numbers set label = ${label}, updated_at = now() where id = ${row.id}`;
  return { ok: true };
}

async function remove(me, b) {
  const row = await ownNumber(me, b.id);
  const account = twilioAccount();
  /* Twilio stops sending its calls here; a number already gone from the account is fine to drop. */
  if (account && row.provider_sid) await pointNumber(account, row.provider_sid, '').catch((err) => { if (err.status !== 502 || !/404/.test(err.message)) throw err; });
  await sql`delete from phone_numbers where id = ${row.id}`;
  return { ok: true };
}

export default async function handler(req, res) {
  const user = await checkAuthOrToken(req, res);
  if (!user) return;
  const me = await member(user);
  if (!me || !me.orgId) return res.status(401).json({ error: 'unauthorized' });
  const admin = me.isPlatformAdmin || isOrgAdmin(me);

  try {
    if (req.method === 'GET') {
      return res.json({ numbers: await list(me.orgId), canManage: admin, canAdd: await mayAddNumbers(me), platformAdmin: !!me.isPlatformAdmin, ready: !!twilioAccount() });
    }
    if (req.method !== 'POST') return res.status(405).end();
    const b = req.body || {};
    if (b.op === 'add' || b.op === 'remove') {
      if (!(await mayAddNumbers(me))) {
        return res.status(403).json({ error: admin ? 'Phone numbers for this organization are added by the platform\'s admin.' : 'Only the organization\'s admin adds and removes phone numbers.' });
      }
      return res.json(b.op === 'add' ? await add(req, me, b) : await remove(me, b));
    }
    if (b.op === 'assign' || b.op === 'rename') {
      if (!admin) return res.status(403).json({ error: 'Only the organization\'s admin chooses which agent answers a number.' });
      return res.json(b.op === 'assign' ? await assign(me, b) : await rename(me, b));
    }
    return res.status(400).json({ error: 'op must be add, assign, rename or remove' });
  } catch (err) {
    if (!err.status) console.error('[phone numbers] error:', err.message);
    return res.status(err.status || 500).json({ error: err.status ? err.message : 'Something went wrong. Please try again.' });
  }
}

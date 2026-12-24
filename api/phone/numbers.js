import { checkAuthOrToken } from '../_auth.js';
import { sql } from '../_db.js';
import { member, isOrgAdmin } from '../_access.js';
import { appBaseUrl } from '../_agentRunner.js';
import { listNumbers } from '../_twilio.js';
import { numberById } from '../_phoneNumbers.js';
import {
  orgAccountRow, orgAccount, connectOrgAccount, disconnectOrgAccount, addNumber, releaseNumber, maskedSid,
} from '../_twilioAccounts.js';

/**
 * The organization's phone numbers, and which chatbot answers each. A number
 * comes from one of two places (api/_twilioAccounts.js):
 *   - 'platform': the platform's Twilio account; the platform admin gives it
 *     to the organization and takes it back (api/admin/phone-numbers.js);
 *   - 'own': the organization's own Twilio account, which its admin connects
 *     here and adds numbers from.
 *
 *   GET   everyone in the organization:
 *         { numbers: [{ id, number, label, agentId, agentName, from: 'platform'|'own' }],
 *           canManage, canAdd, twilio: { connected, sid, name } | null }
 *         (twilio, for the organization's admin only: its own account, the SID masked)
 *   GET ?available=1   the organization's admin: the numbers in its own Twilio account,
 *         { numbers: [{ number, name, voice, added }] }
 *   POST  the organization's admin:
 *         { op: 'connect', accountSid, authToken }   connects its own Twilio account (or a new
 *                                                    token for it); tried on Twilio first
 *         { op: 'disconnect' }             its numbers leave with it
 *         { op: 'add', number, label? }    a number in its own account joins the organization,
 *                                          and Twilio is told to send its calls here
 *         { op: 'remove', id }             one of its own account's numbers leaves, and Twilio
 *                                          stops sending its calls here (a number the platform
 *                                          gave is taken back only by the platform admin)
 *         { op: 'assign', id, agentId }    which chatbot answers it (null: none, calls are
 *                                          turned away), any number of the organization's
 *         { op: 'rename', id, label }
 */

const MAX_LABEL = 60;
const fail = (status, message) => Object.assign(new Error(message), { status });

async function list(orgId) {
  const rows = await sql`
    select p.id, p.number, p.label, p.agent_id, p.twilio_account_id, a.data->>'name' as agent_name
    from phone_numbers p left join agents a on a.id = p.agent_id
    where p.org_id = ${orgId}
    order by p.created_at
  `;
  return rows.map((r) => ({
    id: r.id, number: r.number, label: r.label || '', agentId: r.agent_id || null, agentName: r.agent_name || '',
    from: r.twilio_account_id ? 'own' : 'platform',
  }));
}

async function ownNumber(me, id) {
  const row = await numberById(id);
  if (!row || row.org_id !== me.orgId) throw fail(404, 'No such number in this organization.');
  return row;
}

async function connected(me) {
  const account = await orgAccount(me.orgId);
  if (account) return account;
  throw fail(409, (await orgAccountRow(me.orgId))
    ? 'Twilio no longer lets us into your account with the token kept here. Connect it again with its Auth Token.'
    : 'Connect your Twilio account first.');
}

async function available(me) {
  const account = await connected(me);
  const [numbers, here] = await Promise.all([
    listNumbers(account),
    sql`select number from phone_numbers where twilio_account_id = ${account.id}`,
  ]);
  const added = new Set(here.map((r) => r.number));
  return { numbers: numbers.map((n) => ({ number: n.number, name: n.name, voice: n.voice, added: added.has(n.number) })) };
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
  if (!row.twilio_account_id) throw fail(403, 'This number was given to the organization by 8Legs: only the platform\'s admin takes it back.');
  await releaseNumber(row);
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
      if (req.query && req.query.available) {
        if (!admin) return res.status(403).json({ error: 'Only the organization\'s admin sees its Twilio account.' });
        return res.json(await available(me));
      }
      const own = admin ? await orgAccountRow(me.orgId) : null;
      return res.json({
        numbers: await list(me.orgId),
        canManage: admin,
        canAdd: !!own,
        twilio: admin ? (own ? { connected: true, sid: maskedSid(own.account_sid), name: own.name || '' } : { connected: false }) : null,
      });
    }
    if (req.method !== 'POST') return res.status(405).end();
    const b = req.body || {};
    if (!['connect', 'disconnect', 'add', 'remove', 'assign', 'rename'].includes(b.op)) {
      return res.status(400).json({ error: 'op must be connect, disconnect, add, remove, assign or rename' });
    }
    if (!admin) return res.status(403).json({ error: 'Only the organization\'s admin changes its phone numbers.' });
    if (b.op === 'connect') {
      const done = await connectOrgAccount({ orgId: me.orgId, userId: me.userId || null, accountSid: b.accountSid, authToken: b.authToken });
      return res.json({ connected: true, sid: maskedSid(done.sid), name: done.name });
    }
    if (b.op === 'disconnect') return res.json(await disconnectOrgAccount(me.orgId));
    if (b.op === 'add') {
      const account = await connected(me);
      const label = typeof b.label === 'string' ? b.label.trim().slice(0, MAX_LABEL) : '';
      const done = await addNumber({ account, orgId: me.orgId, number: b.number, label, userId: me.userId || null, webhook: `${appBaseUrl(req)}/api/phone/twilio` });
      return res.json({ id: done.id });
    }
    if (b.op === 'remove') return res.json(await remove(me, b));
    return res.json(b.op === 'assign' ? await assign(me, b) : await rename(me, b));
  } catch (err) {
    if (!err.status) console.error('[phone numbers] error:', err.message);
    return res.status(err.status || 500).json({ error: err.status ? err.message : 'Something went wrong. Please try again.' });
  }
}

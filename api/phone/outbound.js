import { appBaseUrl } from '../_agentRunner.js';
import { logError } from '../_errorLog.js';
import { streamPass, streamTwiml, hangupTwiml, e164 } from '../_twilio.js';
import { signedBy, xml } from './_webhook.js';
import { targetWithCampaign } from '../_campaigns.js';
import { numberById } from '../_phoneNumbers.js';
import { owns } from '../_twilioAccounts.js';
import { sql } from '../_db.js';

/**
 * A call a campaign placed (api/_campaigns.js tick) was answered: Twilio asks
 * here what to do with it (the Url of the call).
 *
 *   POST ?t=<target id> (form, signed by Twilio) CallSid, AccountSid, To, …
 *     → TwiML: connect the call's audio to api/phone/stream.js, with a pass
 *       good for this call and this target only; or hang up, when the call is
 *       not the one the target is waiting on.
 *
 * Whether a person or a machine answered is told separately, while the call
 * goes on (api/phone/status.js), so a person does not wait for it. The call is
 * placed from the campaign's number, through the account the number is in, and
 * the request must be signed by that account.
 */

export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).end();
  const got = await signedBy(req);
  if (!got) return res.status(403).json({ error: 'forbidden' });
  const { p, account } = got;

  const callSid = String(p.CallSid || '');
  const targetId = String((req.query && req.query.t) || '');
  try {
    const t = await targetWithCampaign(targetId);
    if (!t || t.status !== 'calling' || e164(p.To) !== t.phone) return xml(res, hangupTwiml());
    if (!owns(account, await numberById(t.campaign.number_id))) return xml(res, hangupTwiml());
    /* Twilio may ask before the dialler wrote the call's id: this call is the target's. */
    if (!t.call_sid) {
      const [row] = await sql`update call_campaign_targets set call_sid = ${callSid} where id = ${t.id} and call_sid is null returning call_sid`;
      if (!row) return xml(res, hangupTwiml());
    } else if (t.call_sid !== callSid) {
      return xml(res, hangupTwiml());
    }
    const base = appBaseUrl(req);
    const stream = `${base.replace(/^http/, 'ws')}/api/phone/stream`;
    const pass = streamPass(account.token, { callSid, numberId: t.campaign.number_id, from: t.phone, target: t.id });
    return xml(res, streamTwiml(stream, { pass, from: t.phone, ct: t.id }));
  } catch (err) {
    console.error('[phone] an outbound call failed:', err.message);
    await logError({ source: 'phone', message: `A campaign's call could not connect: ${err.message}`, context: { target: targetId } });
    return xml(res, hangupTwiml());
  }
}

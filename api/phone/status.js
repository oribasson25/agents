import { logError } from '../_errorLog.js';
import { redirectCall, hangupTwiml } from '../_twilio.js';
import { answeredBy, callEnded, targetWithCampaign } from '../_campaigns.js';
import { numberById } from '../_phoneNumbers.js';
import { owns } from '../_twilioAccounts.js';
import { signedBy } from './_webhook.js';

/**
 * What became of a call a campaign placed (api/_campaigns.js), from Twilio:
 *
 *   POST ?t=<target id>&amd=1  AnsweredBy: human, machine_start, fax, unknown…
 *     A machine answered: the call is hung up (the person is tried again the
 *     next day, once the call is over). A person: nothing changes.
 *   POST ?t=<target id>        CallStatus: completed, busy, no-answer, failed,
 *                              canceled; CallDuration
 *     The call is over: a call with a conversation was already finished by
 *     the stream; anything else is tried again later, or given up.
 *
 * Both are signed by Twilio, by the account the campaign's number is in.
 * Twilio only needs a 200 back.
 */
export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).end();
  const got = await signedBy(req);
  if (!got) return res.status(403).json({ error: 'forbidden' });
  const { p, account } = got;

  const targetId = String((req.query && req.query.t) || '');
  const callSid = String(p.CallSid || '');
  try {
    /* Only a call placed through this account: a campaign's number's. */
    const t = await targetWithCampaign(targetId);
    if (!t || !owns(account, await numberById(t.campaign.number_id))) return res.status(403).json({ error: 'forbidden' });
    if (req.query && req.query.amd) {
      const machine = await answeredBy(targetId, callSid, p.AnsweredBy || '');
      if (machine) await redirectCall(account, callSid, hangupTwiml()).catch((err) => console.warn('[phone] could not hang up on a machine:', err.message));
    } else {
      await callEnded(targetId, { callSid, status: String(p.CallStatus || ''), duration: p.CallDuration });
    }
  } catch (err) {
    console.error('[phone] a campaign call\'s status failed:', err.message);
    await logError({ source: 'phone', message: `A campaign's call status could not be kept: ${err.message}`, context: { target: targetId } });
  }
  res.statusCode = 200;
  res.setHeader('Content-Type', 'text/plain');
  return res.end('ok');
}

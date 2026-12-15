import { logError } from '../_errorLog.js';
import { twilioAccount, redirectCall, hangupTwiml } from '../_twilio.js';
import { answeredBy, callEnded } from '../_campaigns.js';
import { signed } from './_webhook.js';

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
 * Both are signed by Twilio. Twilio only needs a 200 back.
 */
export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).end();
  const account = twilioAccount();
  if (!account) return res.status(503).json({ error: 'Phone calls are not set up.' });
  const p = signed(req, account);
  if (!p) return res.status(403).json({ error: 'forbidden' });

  const targetId = String((req.query && req.query.t) || '');
  const callSid = String(p.CallSid || '');
  try {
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

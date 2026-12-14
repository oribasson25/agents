import { appBaseUrl } from '../_agentRunner.js';
import { logError } from '../_errorLog.js';
import {
  twilioAccount, fromTwilio, streamPass, streamTwiml, transferTwiml, transferActionUrl, hangupTwiml, e164, sipUser,
} from '../_twilio.js';
import { numberByE164 } from '../_phoneNumbers.js';

/**
 * A call the agent passed on (transfer_call, api/_phoneCall.js), once the
 * other end hung up or never answered: Twilio asks here what next.
 *
 *   POST (form, signed by Twilio) CallSid, From, To, DialCallStatus, …
 *        ?to=<destination's name>&num=<number>&ext=<keys>&n=<try>
 *     → TwiML:
 *       - they spoke (completed): the call is over;
 *       - the call did not go out (failed) on the first try, which showed the
 *         caller's own number: once more, showing the number they called,
 *         since some lines refuse a number that is not ours;
 *       - nobody answered, it was busy, or it failed again: back to the agent,
 *         on a new stream that carries on the same conversation and says that
 *         the transfer did not go through (api/phone/stream.js, `resume`).
 *
 * Twilio signs the address with its query, so the destination in it is ours.
 */

function fields(req) {
  const b = req.body;
  if (b && typeof b === 'object' && !Buffer.isBuffer(b)) {
    return Object.fromEntries(Object.entries(b).map(([k, v]) => [k, Array.isArray(v) ? String(v[0]) : String(v ?? '')]));
  }
  return Object.fromEntries(new URLSearchParams(Buffer.isBuffer(b) ? b.toString('utf8') : String(b || '')));
}

const xml = (res, body) => {
  res.statusCode = 200;
  res.setHeader('Content-Type', 'text/xml; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(body);
};

export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).end();
  const account = twilioAccount();
  if (!account) return res.status(503).json({ error: 'Phone calls are not set up.' });

  const p = fields(req);
  const base = appBaseUrl(req);
  const host = req.headers.host ? `https://${req.headers.host}` : base;
  const urls = [...new Set([`${base}${req.url}`, `${host}${req.url}`])];
  if (!fromTwilio(account.token, req.headers['x-twilio-signature'], urls, p) || p.AccountSid !== account.sid) {
    return res.status(403).json({ error: 'forbidden' });
  }

  const q = new URL(req.url, 'http://x').searchParams;
  const status = String(p.DialCallStatus || '');
  const callSid = String(p.CallSid || '');
  /* As api/phone/twilio.js reads them: a call that came in over SIP has SIP addresses here. */
  const from = sipUser(p.From).slice(0, 32);
  const to = e164(sipUser(p.To));
  const name = String(q.get('to') || '').slice(0, 60);

  /* They spoke and it is over, or the caller is gone: nothing more to do. */
  if (status === 'completed' || status === 'answered' || status === 'canceled' || p.CallStatus === 'completed') {
    return xml(res, hangupTwiml());
  }

  /* Some lines take only our own numbers as who is calling: once more, from the number they called. */
  if (status === 'failed' && q.get('n') === '1' && to) {
    const number = q.get('num') || '';
    const ext = q.get('ext') || '';
    return xml(res, transferTwiml({ number, ext, callerId: to, action: transferActionUrl(base, { to: name, number, ext, n: 2 }) }));
  }

  /* Nobody answered, the line was busy, or it could not be dialled: the agent takes the call back. */
  try {
    const row = to ? await numberByE164(to) : null;
    if (!row || !row.agent_id) return xml(res, hangupTwiml());
    const why = status === 'busy' ? 'busy' : status === 'no-answer' ? 'no-answer' : 'failed';
    if (why === 'failed') {
      await logError({ agentId: row.agent_id, source: 'phone', message: `A call could not be transferred to ${name || 'its destination'} (${q.get('num') || ''}).`, context: { callSid, status } });
    }
    const stream = `${base.replace(/^http/, 'ws')}/api/phone/stream`;
    return xml(res, streamTwiml(stream, { pass: streamPass(account.token, { callSid, numberId: row.id, from }), from, resume: why, target: name }));
  } catch (err) {
    console.error('[phone] after a transfer:', err.message);
    await logError({ source: 'phone', message: `After a transfer from ${to || p.To}: ${err.message}` }).catch(() => {});
    return xml(res, hangupTwiml());
  }
}

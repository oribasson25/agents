import { appBaseUrl } from '../_agentRunner.js';
import { voiceReady } from '../_llm.js';
import { logError } from '../_errorLog.js';
import { streamPass, streamTwiml, rejectTwiml, e164, sipUser, sipHeaders } from '../_twilio.js';
import { numberByE164, callSetup } from '../_phoneNumbers.js';
import { owns } from '../_twilioAccounts.js';
import { signedBy } from './_webhook.js';

/**
 * A call to one of the numbers: Twilio asks here what to do with it (each
 * number's Voice URL is set to this address when it is added, in the
 * platform's Twilio account or in the organization's own). The request is
 * checked with the token of the account it names, and the number called must
 * be in that account.
 *
 *   POST (form, signed by Twilio) CallSid, AccountSid, From, To, …
 *     → TwiML: connect the call's audio to api/phone/stream.js, with a pass
 *       good for this call only; or turn it away (busy) when the number points
 *       at no chatbot, or the chatbot's organization cannot pay for calls.
 *
 * A call to the account's SIP Domain comes here too (its Voice URL is set to
 * this address in Twilio): the number is the user part of its SIP address
 * (sip:+97243767977@….sip.twilio.com), and its X- and User-to-User headers
 * go on to the stream, and from there to the chatbot.
 */

const xml = (res, body, status = 200) => {
  res.statusCode = status;
  res.setHeader('Content-Type', 'text/xml; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(body);
};

export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).end();
  const got = await signedBy(req);
  if (!got) return res.status(403).json({ error: 'forbidden' });
  const { p, account } = got;
  const base = appBaseUrl(req);

  /* Over SIP, To and From are SIP addresses: the number is the part before the @. */
  const to = e164(sipUser(p.To));
  const callSid = String(p.CallSid || '');
  const from = sipUser(p.From).slice(0, 32);
  const headers = sipHeaders(p);
  const sip = Object.keys(headers).length ? JSON.stringify(headers) : '';
  try {
    const found = to ? await numberByE164(to) : null;
    /* A number here, but called through another Twilio account than the one it is in: not this call's. */
    if (found && !owns(account, found)) {
      await logError({ source: 'phone', message: `A call to ${to} came through a Twilio account the number is not in, and was turned away.`, context: { number: found.id } });
      return xml(res, rejectTwiml());
    }
    const row = found;
    const setup = await callSetup(row);
    if (!setup) {
      if (row) await logError({ source: 'phone', message: `A call to ${to} was turned away: the number answers with no chatbot.`, context: { number: row.id } });
      return xml(res, rejectTwiml());
    }
    const ready = await voiceReady(setup.cfg, setup.meta);
    if (!ready.ok) {
      await logError({ agentId: setup.agentId, source: 'phone', message: `A call to ${to} was turned away: ${ready.why}`, context: { code: ready.code } });
      return xml(res, rejectTwiml());
    }
    const stream = `${base.replace(/^http/, 'ws')}/api/phone/stream`;
    const pass = streamPass(account.token, { callSid, numberId: row.id, from, sip });
    return xml(res, streamTwiml(stream, { pass, from, ...(sip ? { sip } : {}) }));
  } catch (err) {
    console.error('[phone] an incoming call failed:', err.message);
    await logError({ source: 'phone', message: `An incoming call to ${to || p.To} failed: ${err.message}` });
    return xml(res, rejectTwiml());
  }
}

import { appBaseUrl } from '../_agentRunner.js';
import { voiceReady } from '../_llm.js';
import { logError } from '../_errorLog.js';
import { twilioAccount, fromTwilio, streamPass, streamTwiml, rejectTwiml, e164, sipUser, sipHeaders } from '../_twilio.js';
import { numberByE164, callSetup } from '../_phoneNumbers.js';

/**
 * A call to one of the platform's numbers: Twilio asks here what to do with it
 * (each number's Voice URL is set to this address by api/phone/numbers.js).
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

function fields(req) {
  const b = req.body;
  if (b && typeof b === 'object' && !Buffer.isBuffer(b)) {
    return Object.fromEntries(Object.entries(b).map(([k, v]) => [k, Array.isArray(v) ? String(v[0]) : String(v ?? '')]));
  }
  return Object.fromEntries(new URLSearchParams(Buffer.isBuffer(b) ? b.toString('utf8') : String(b || '')));
}

const xml = (res, body, status = 200) => {
  res.statusCode = status;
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

  /* Over SIP, To and From are SIP addresses: the number is the part before the @. */
  const to = e164(sipUser(p.To));
  const callSid = String(p.CallSid || '');
  const from = sipUser(p.From).slice(0, 32);
  const headers = sipHeaders(p);
  const sip = Object.keys(headers).length ? JSON.stringify(headers) : '';
  try {
    const row = to ? await numberByE164(to) : null;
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

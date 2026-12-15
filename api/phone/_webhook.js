import { appBaseUrl } from '../_agentRunner.js';
import { fromTwilio } from '../_twilio.js';

/* What the webhooks of the calls a campaign places share (api/phone/outbound.js, api/phone/status.js). */

export function fields(req) {
  const b = req.body;
  if (b && typeof b === 'object' && !Buffer.isBuffer(b)) {
    return Object.fromEntries(Object.entries(b).map(([k, v]) => [k, Array.isArray(v) ? String(v[0]) : String(v ?? '')]));
  }
  return Object.fromEntries(new URLSearchParams(Buffer.isBuffer(b) ? b.toString('utf8') : String(b || '')));
}

export const xml = (res, body, status = 200) => {
  res.statusCode = status;
  res.setHeader('Content-Type', 'text/xml; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(body);
};

/** The request's form fields when Twilio signed it with this account's token; otherwise null. */
export function signed(req, account) {
  const p = fields(req);
  const base = appBaseUrl(req);
  const host = req.headers.host ? `https://${req.headers.host}` : base;
  const urls = [...new Set([`${base}${req.url}`, `${host}${req.url}`])];
  if (!fromTwilio(account.token, req.headers['x-twilio-signature'], urls, p) || p.AccountSid !== account.sid) return null;
  return p;
}

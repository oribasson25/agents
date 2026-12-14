import crypto from 'crypto';
import { sql } from '../../_db.js';
import { requireSession } from '../../_auth.js';
import { accessTo, allows, refuse } from '../../_access.js';
import { findPhoneNumberConflict, PHONE_CONFLICT_MESSAGE } from '../../_whatsappClaim.js';
import { rateLimit } from '../../_throttle.js';
import {
  metaApp, readNumber, exchangeCode, wabaNumbers, subscribeApp, registerNumber,
  newPin, publicWhatsapp, isGraphId,
} from '../../_waCloud.js';

/**
 * A chatbot's WhatsApp number, through Meta's Cloud API.
 *
 *   GET            what is connected (no secrets), the webhook address, and
 *                  whether "Continue with Facebook" is set up; ?check=1 also
 *                  asks Meta whether the number still answers to its token
 *   POST meta      { code, wabaId, phoneNumberId, businessId } from Embedded
 *                  Signup: the code is exchanged for the business's token, the
 *                  number is checked against the account the person chose,
 *                  the platform's app is subscribed to its messages and the
 *                  number is registered for the API
 *   POST manual    { phoneNumberId, accessToken, appSecret, verifyToken } from
 *                  a Meta app of the business's own; the token has to reach
 *                  the number, so nobody can park a number that is not theirs
 *   POST enabled   { enabled } answers on WhatsApp or stops
 *   DELETE         forgets the number
 *
 * The number is written straight onto the published chatbot. It is not part
 * of a draft: a draft cannot move it, and publishing one keeps it as it is.
 */
export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  const user = await requireSession(req, res);
  if (!user) return;

  const id = String(req.query.id || '');
  const { level } = await accessTo(user, 'agent', id);
  if (!allows(level, 'view')) return res.status(404).json({ error: 'Not found' });
  const canEdit = allows(level, 'edit');

  const [row] = await sql`select data->'whatsapp' as wa from agents where id = ${id}`;
  if (!row) return res.status(404).json({ error: 'Not found' });
  const wa = row.wa && typeof row.wa === 'object' ? row.wa : {};
  const app = metaApp();
  const view = (w, extra = {}) => ({
    ...publicWhatsapp(w, { canEdit }),
    canEdit,
    webhookUrl: `${origin(req)}/api/whatsapp/webhook`,
    meta: app ? { appId: app.appId, configId: app.configId } : null,
    ...extra,
  });

  if (req.method === 'GET') {
    const out = view(wa);
    if (req.query.check === '1' && out.connected) out.health = await health(wa);
    return res.json(out);
  }

  if (!canEdit) return refuse(res, level, 'this AI Agent');

  if (req.method === 'DELETE') {
    const saved = await store(id, { enabled: false });
    return res.json(view(saved));
  }

  if (req.method !== 'POST') return res.status(405).end();
  const body = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {};

  if (body.action === 'enabled') {
    if (!publicWhatsapp(wa).connected) return res.status(400).json({ error: 'There is no WhatsApp number on this AI Agent yet.' });
    const saved = await store(id, { ...wa, enabled: !!body.enabled });
    return res.json(view(saved));
  }

  if (body.action !== 'meta' && body.action !== 'manual') {
    return res.status(400).json({ error: 'action is meta, manual or enabled.' });
  }

  /* Each attempt reaches Meta on the platform's behalf. */
  if (!(await rateLimit(`wa-connect:${user.userId}`, 30, 3600))) {
    return res.status(429).json({ error: 'Too many attempts. Wait a few minutes and try again.' });
  }

  const result = body.action === 'meta'
    ? await connectMeta({ app, body, wa, id })
    : await connectManual({ body, wa, id });
  if (result.error) return res.status(result.status || 400).json({ error: result.error, code: result.code || '' });

  let saved;
  try {
    saved = await store(id, { ...result.wa, connectedAt: new Date().toISOString(), connectedBy: user.userId });
  } catch (err) {
    /* Two chatbots claiming one number at once: the unique index decides. */
    if (err && (err.code === '23505' || /agents_whatsapp_phone_uniq/.test(err.message || ''))) {
      return res.status(409).json({ error: PHONE_CONFLICT_MESSAGE, code: 'PHONE_CONFLICT' });
    }
    throw err;
  }
  return res.json(view(saved, result.warning ? { warning: result.warning } : {}));
}

async function connectMeta({ app, body, wa, id }) {
  if (!app) {
    return { status: 400, code: 'META_NOT_SET_UP', error: 'Connecting with a Meta account is not set up on this platform yet. Enter the details from Meta by hand instead.' };
  }
  const code = str(body.code);
  const wabaId = str(body.wabaId);
  const phoneNumberId = str(body.phoneNumberId);
  const businessId = str(body.businessId);
  if (!code || code.length > 4000 || /\s/.test(code)) return { error: 'Meta did not hand back a sign-in code. Try again.' };
  if (!isGraphId(wabaId) || !isGraphId(phoneNumberId)) {
    return { error: 'Meta did not say which WhatsApp number you chose. Finish every step in the Meta window, including the phone number, and try again.' };
  }
  /* Before the one-time code is spent. */
  if (await findPhoneNumberConflict(phoneNumberId, id)) return { status: 409, code: 'PHONE_CONFLICT', error: PHONE_CONFLICT_MESSAGE };

  const ex = await exchangeCode(code, app);
  if (!ex.ok) return { error: `Meta refused the sign-in: ${ex.error}` };

  /* The number has to be in the account the person picked, as their token sees it. */
  const listed = await wabaNumbers(wabaId, ex.token);
  if (!listed.ok) return { error: `Could not read your WhatsApp Business account: ${listed.error}` };
  const number = listed.numbers.find(n => String(n.id) === phoneNumberId);
  if (!number) return { error: 'That number is not in the WhatsApp Business account you chose. Try again and pick the number in the Meta window.' };

  const sub = await subscribeApp(wabaId, ex.token);
  if (!sub.ok) return { status: 502, error: `Meta would not send this account's messages to the platform: ${sub.error}` };

  const pin = newPin();
  const reg = await registerNumber(phoneNumberId, ex.token, pin);
  const keptPin = reg.ok ? pin : (wa.phoneNumberId === phoneNumberId && wa.pin) || '';

  return {
    wa: {
      enabled: true,
      via: 'meta',
      phoneNumberId,
      wabaId,
      businessId: isGraphId(businessId) ? businessId : '',
      accessToken: ex.token,
      appSecret: '',
      verifyToken: '',
      pin: keptPin,
      displayPhoneNumber: number.display_phone_number || '',
      verifiedName: number.verified_name || '',
    },
    warning: reg.ok ? '' : `The number is connected, but Meta did not register it for sending: ${reg.error} If it does not answer, turn off two-step verification for the number in WhatsApp Manager and connect again.`,
  };
}

async function connectManual({ body, wa, id }) {
  const phoneNumberId = str(body.phoneNumberId);
  /* The same number again, entered by hand before: an empty secret keeps the
     one already stored, so changing one detail does not mean pasting them all. */
  const same = wa.via !== 'meta' && wa.phoneNumberId && wa.phoneNumberId === phoneNumberId;
  const accessToken = str(body.accessToken) || (same ? str(wa.accessToken) : '');
  const appSecret = str(body.appSecret) || (same ? str(wa.appSecret) : '');
  const verifyToken = str(body.verifyToken) || (same && str(wa.verifyToken)) || crypto.randomBytes(18).toString('base64url');

  if (!isGraphId(phoneNumberId)) return { error: 'The phone number ID is the long number under WhatsApp › API Setup in your Meta app, digits only (not the phone number itself).' };
  if (accessToken.length < 20 || accessToken.length > 4000 || /\s/.test(accessToken)) return { error: 'Paste the access token from your Meta app (a permanent one, from a system user).' };
  if (!/^[A-Za-z0-9]{16,128}$/.test(appSecret)) return { error: 'The app secret is under App settings › Basic in your Meta app (32 letters and digits).' };
  if (verifyToken.length < 8 || verifyToken.length > 200 || !/^[\x21-\x7e]+$/.test(verifyToken)) return { error: 'The verify token is 8 to 200 letters, digits or symbols, without spaces.' };

  if (await findPhoneNumberConflict(phoneNumberId, id)) return { status: 409, code: 'PHONE_CONFLICT', error: PHONE_CONFLICT_MESSAGE };

  /* Proof the person controls the number: their token has to reach it. */
  const number = await readNumber(phoneNumberId, accessToken);
  if (!number.ok) return { error: `Meta refused these details: ${number.error}` };

  return {
    wa: {
      enabled: true,
      via: 'manual',
      phoneNumberId,
      accessToken,
      appSecret,
      verifyToken,
      displayPhoneNumber: number.displayPhoneNumber,
      verifiedName: number.verifiedName,
    },
  };
}

/** Whether Meta still answers for the number with the token stored. */
async function health(wa) {
  if (wa.via === 'meta' && !metaApp()) {
    return { ok: false, error: 'This number was connected with a Meta account, and the platform\'s Meta app is no longer set up, so its messages cannot be checked.' };
  }
  if (wa.via !== 'meta' && !wa.appSecret) return { ok: false, error: 'The app secret is missing, so messages cannot be checked. Enter the details again.' };
  const n = await readNumber(wa.phoneNumberId, wa.accessToken);
  if (!n.ok) {
    return { ok: false, error: n.code === 190 ? 'The access token expired or was revoked. Connect the number again.' : `Meta answered: ${n.error}` };
  }
  return { ok: true, displayPhoneNumber: n.displayPhoneNumber, verifiedName: n.verifiedName };
}

/** Writes only the `whatsapp` key of the published chatbot, in one statement. */
async function store(id, wa) {
  await sql`
    update agents
    set data = jsonb_set(data, '{whatsapp}', ${JSON.stringify(wa)}::jsonb, true), updated_at = now()
    where id = ${id}
  `;
  return wa;
}

const str = (v) => (typeof v === 'string' ? v.trim() : '');

function origin(req) {
  const fixed = String(process.env.APP_URL || '').trim().replace(/\/+$/, '');
  if (/^https:\/\/[^\s/]+$/.test(fixed)) return fixed;
  const h = req.headers || {};
  const host = String(h.host || '').split(',')[0].trim().replace(/[^A-Za-z0-9.:-]/g, '');
  return `https://${host}`;
}

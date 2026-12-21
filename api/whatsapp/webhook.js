import crypto from 'crypto';
import { sql } from '../_db.js';
import { dlpMessages } from '../_agentRunner.js';
import { heldTurn } from '../_handoffTurn.js';
import { keepHandoff, replyMessages } from '../_handoff.js';
import { ensureStart } from '../_startTools.js';
import { resolveAgentApiConfig } from '../_settings.js';
import { logError } from '../_errorLog.js';
import { isStopped, stopMessage } from '../_llm.js';
import { branchForSession, loadForConversation } from '../_branches.js';
import { appendExchange, normalizeHistory, recentMessages } from '../_waHistory.js';
import { clientIp, rateLimit } from '../_throttle.js';
import { GRAPH, platformVerifyToken, signingSecret } from '../_waCloud.js';
import { getMeta, applyDetails } from '../_sessionMeta.js';

// A message is claimed before work starts and confirmed once the reply is out.
// This window must stay above the function's maxDuration in vercel.json (90s)
// so a claim is never stolen from an invocation that is still working.
const CLAIM_TTL = '150 seconds';

// Signature verification needs the request body as bytes. This is a plain
// Vercel Node function, not Next.js, so there is no `bodyParser: false` switch:
// the runtime may already have drained and parsed the stream before the handler
// runs. Read the stream while it is intact, and fall back to the parsed body.
async function readRawBody(req) {
  if (req.readable && !req.readableEnded) {
    const chunks = [];
    for await (const chunk of req) {
      chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk);
    }
    if (chunks.length > 0) return { raw: Buffer.concat(chunks).toString('utf8'), exact: true };
  }

  // `await` covers runtimes whose `req.body` is a lazily-resolved promise.
  const parsed = await req.body;
  if (typeof parsed === 'string') return { raw: parsed, exact: true };
  if (Buffer.isBuffer(parsed)) return { raw: parsed.toString('utf8'), exact: true };
  if (parsed && typeof parsed === 'object') return { raw: JSON.stringify(parsed), exact: false };
  return { raw: '', exact: true };
}

// When the body had to be re-serialized we no longer have Meta's exact bytes.
// Meta sends compact JSON, so a round-trip usually matches, but it escapes
// non-ASCII text as \uXXXX while JSON.stringify emits it literally — try both
// forms rather than rejecting every Hebrew message. Both still require the app
// secret to produce a match, so this does not weaken verification.
function signatureBodies({ raw, exact }) {
  if (exact) return [raw];
  const escaped = raw.replace(/[\u007f-\uffff]/g, c =>
    '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'));
  return escaped === raw ? [raw] : [raw, escaped];
}

export default async function handler(req, res) {
  if (req.method === 'GET') return handleVerify(req, res);
  if (req.method !== 'POST') return res.status(405).end();
  return handleInbound(req, res);
}

/*
 * Meta's subscription handshake. The challenge is echoed back, so it is only
 * ever echoed as plain text and only when it is what Meta sends (digits): an
 * echo as HTML was a script on the platform's own domain for anyone who set a
 * verify token of their own. Wrong tokens count against the caller's address,
 * so tokens of other chatbots cannot be guessed at speed.
 */
async function handleVerify(req, res) {
  res.setHeader('Content-Type', 'text/plain; charset=utf-8');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Cache-Control', 'no-store');
  const mode = req.query['hub.mode'];
  const token = String(req.query['hub.verify_token'] || '');
  const challenge = String(req.query['hub.challenge'] || '');

  if (mode !== 'subscribe' || !token || !/^\d{1,64}$/.test(challenge)) return res.status(400).send('Bad request');

  /* The platform's own Meta app, which numbers connected with "Continue with
     Facebook" arrive through. */
  const platform = platformVerifyToken();
  if (platform && sameText(token, platform)) return res.status(200).send(challenge);

  /* Any chatbot with this verify token, switched on or not: Meta's "Verify"
     button is usually pressed before the channel is enabled, and answering
     the digits it sent reveals nothing. A right token always passes. Wrong
     ones are counted per address, generously, because Meta calls from
     addresses every customer shares: one customer's typos must not lock out
     the others. (A verify token grants nothing beyond this handshake, so
     guessing one gains nothing.) */
  const [hit] = await sql`
    select 1 from agents
    where data->'whatsapp'->>'verifyToken' = ${token}
      and coalesce(data->'whatsapp'->>'verifyToken', '') <> ''
    limit 1
  `;
  if (hit) return res.status(200).send(challenge);
  const allowed = await rateLimit(`wa-verify-miss:${clientIp(req)}`, 60, 3600, { failOpen: true });
  return res.status(allowed ? 403 : 429).send(allowed ? 'Verification failed' : 'Too many attempts');
}

async function handleInbound(req, res) {
  const body = await readRawBody(req);

  let payload;
  try {
    payload = JSON.parse(body.raw);
  } catch (_) {
    // Don't ack: a 200 here would drop the delivery silently and forever.
    console.error(`[whatsapp webhook] unparseable request body (${body.raw.length} bytes)`);
    return res.status(400).end();
  }

  // Meta batches: one delivery can carry several entries/changes, and they may
  // belong to different phone numbers. Collect every message, grouped by the
  // number it was sent to, instead of assuming entry[0].changes[0].
  const groups = collectMessageGroups(payload);
  if (groups.length === 0) return res.status(200).end(); // status/delivery events

  const signature = req.headers['x-hub-signature-256'] || '';
  const bodyVariants = signatureBodies(body);
  const proto = req.headers['x-forwarded-proto'] || 'https';
  const baseUrl = `${proto}://${req.headers.host}`;

  let knownNumber = false;
  let verifiedAny = false;
  // A message that failed, or that another invocation is still answering, makes
  // the whole delivery fail, so Meta sends it again. What was answered meanwhile
  // is recognised by its claim and not answered twice.
  let retry = false;

  for (const group of groups) {
    const candidates = await sql`
      select id, data, user_id from agents
      where data->'whatsapp'->>'phoneNumberId' = ${group.phoneNumberId}
        and data->'whatsapp'->>'enabled' = 'true'
      order by updated_at desc
      limit 10
    `;
    if (candidates.length === 0) continue; // unknown number: ack, don't leak info
    knownNumber = true;

    // phoneNumberId is not a secret, so another tenant can configure the same
    // one. Route by proof of the app secret rather than by row recency, so no
    // one can take over — or silently kill — someone else's channel. A number
    // connected through the Meta account is signed with the platform's app
    // secret; one entered by hand, with the business's own.
    const owner = candidates.find(c => {
      const secret = signingSecret(c.data?.whatsapp);
      return secret && verifySignature(bodyVariants, signature, secret);
    });
    if (!owner) {
      console.error(
        '[whatsapp webhook] no agent with a matching appSecret for ' +
        `phoneNumberId=${group.phoneNumberId} (${candidates.length} candidate(s))`
      );
      continue;
    }
    verifiedAny = true;

    // The key, provider and model come from the owner's account settings.
    const agent = { ...owner.data, apiConfig: await resolveAgentApiConfig(owner) };

    for (const msg of group.messages) {
      try {
        if ((await handleMessage(owner.id, agent, agent.whatsapp || {}, msg, baseUrl)) === 'busy') retry = true;
      } catch (err) {
        retry = true;
        console.error(`[whatsapp webhook] agentId=${owner.id} handleMessage error:`, err.message);
        await logError({ agentId: owner.id, source: 'whatsapp', message: err.message, context: { messageId: msg?.id || null } }).catch(() => {});
      }
    }
  }

  if (knownNumber && !verifiedAny) return res.status(401).send('Invalid signature');
  if (retry) return res.status(500).end();
  return res.status(200).end();
}

function collectMessageGroups(payload) {
  const byNumber = new Map();
  for (const entry of payload?.entry || []) {
    for (const change of entry?.changes || []) {
      const value = change?.value;
      const phoneNumberId = value?.metadata?.phone_number_id;
      const messages = value?.messages || [];
      if (!phoneNumberId || messages.length === 0) continue;
      if (!byNumber.has(phoneNumberId)) byNumber.set(phoneNumberId, { phoneNumberId, messages: [] });
      byNumber.get(phoneNumberId).messages.push(...messages);
    }
  }
  return [...byNumber.values()];
}

function sameText(a, b) {
  const x = Buffer.from(String(a));
  const y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

function verifySignature(bodyVariants, signature, appSecret) {
  const sigBuf = Buffer.from(signature);
  return bodyVariants.some(variant => {
    const expected = Buffer.from(
      'sha256=' + crypto.createHmac('sha256', appSecret).update(variant).digest('hex')
    );
    return sigBuf.length === expected.length && crypto.timingSafeEqual(sigBuf, expected);
  });
}

/**
 * Answers one message once. Returns 'done' (answered now, or already),
 * 'busy' (another invocation holds it and has not finished), or throws.
 */
async function handleMessage(agentId, agent, wa, msg, baseUrl) {
  if (!msg?.id) return 'done';

  // Two-phase idempotency: claim the message now, confirm it only once the
  // reply is out. An invocation that throws releases its claim and the delivery
  // answers 500, so Meta sends it again. A retry that finds the claim still held
  // answers 500 too rather than 200: if the invocation holding it is killed
  // (maxDuration), Meta keeps retrying, and once the claim is older than
  // CLAIM_TTL a retry takes it over. Only a confirmed message is acked.
  const [claim] = await sql`
    insert into whatsapp_messages (message_id, agent_id)
    values (${msg.id}, ${agentId})
    on conflict (message_id) do update
      set agent_id   = excluded.agent_id,
          created_at = now()
      where whatsapp_messages.processed_at is null
        and whatsapp_messages.created_at < now() - ${CLAIM_TTL}::interval
    returning message_id
  `;
  if (!claim) {
    const [seen] = await sql`select processed_at from whatsapp_messages where message_id = ${msg.id}`;
    return seen && !seen.processed_at ? 'busy' : 'done';
  }

  try {
    await respond(agentId, agent, wa, msg, baseUrl);
  } catch (err) {
    await sql`
      delete from whatsapp_messages
      where message_id = ${msg.id} and processed_at is null
    `;
    throw err;
  }

  await sql`update whatsapp_messages set processed_at = now() where message_id = ${msg.id}`;
  return 'done';
}

/* How long what the start tools returned is used before they run again (one conversation per person, for good). */
const START_MAX_AGE_MS = 12 * 60 * 60 * 1000;

async function respond(agentId, agent, wa, msg, baseUrl) {
  const from = msg.from;

  if (msg.type === 'reaction') return; // ack silently, nothing to reply to

  if (msg.type !== 'text') {
    await sendText(wa, from, 'Sorry, I can only read text messages right now.', agentId);
    return;
  }

  const text = typeof msg.text?.body === 'string' ? msg.text.body : '';
  if (!text.trim()) return; // nothing to answer, and providers reject empty turns

  const sessionId = `wa_${agentId}_${from}`;

  // Which version of the agent this person is talking to. Decided the first
  // time they write and then kept, so nobody's agent changes mid-conversation.
  const branchId = await branchForSession(agentId, sessionId);
  if (branchId) {
    const chosen = await loadForConversation(agentId, branchId);
    // The account's key was resolved for the owner, not for the branch.
    agent = { ...chosen.agent, apiConfig: agent.apiConfig };
  }
  const userMsg = { role: 'user', content: text };

  const stored = await recentMessages(sessionId, agentId);
  const context = normalizeHistory([...stored, userMsg]);
  /* The person writes first: the start tools run before the first answer. This
     channel keeps one conversation per person for good, so they run again once
     what they returned is START_MAX_AGE_MS old. */
  const start = await ensureStart({ sessionId, agentId, source: 'whatsapp', agent, branchId, baseUrl, facts: { phone: from }, maxAgeMs: START_MAX_AGE_MS });

  /* Each chatbot's reply in this turn: two when the conversation was passed to another one (api/_handoffTurn.js). */
  let replies;
  /* What the chatbot keeps of the conversation (api/_sessionMeta.js), written once the exchange is stored. */
  let details = null;
  let held = null;
  try {
    held = await heldTurn({ entry: { agentId, agent }, start, sessionId, messages: context, baseUrl, details: await getMeta(sessionId), facts: { channel: 'whatsapp', phone: from } });
    details = held.details || null;
    replies = held.replies.map((r) => ({ ...r, text: typeof r.text === 'string' ? r.text.trim() : '' })).filter((r) => r.text);
    // Providers can legitimately return no text (OpenAI `content: null`, Claude
    // stopping on max_tokens). Never send or store an empty turn: the Graph API
    // rejects it, and it poisons the stored history for every later turn.
    if (!replies.length) {
      console.error(`[whatsapp webhook] agentId=${agentId} empty reply from provider`);
      await logError({ agentId, source: 'whatsapp', message: 'The provider returned an empty reply', context: { from } });
      replies = [{ agentId: held.holder.agentId, text: 'Sorry, I could not generate a reply. Please try again.' }];
    }
  } catch (err) {
    console.error(`[whatsapp webhook] agentId=${agentId} turn error:`, err.message);
    await logError({ agentId, source: 'whatsapp', message: err.message, context: { code: err.code || null, from } });
    replies = [{ agentId, text: isStopped(err) ? await stopMessage(text)
      : err.code === 'NO_API_KEY'
      ? "This agent isn't fully configured yet. Please contact the owner."
      : 'Sorry, something went wrong. Please try again in a moment.' }];
  }

  // Persist the DLP-masked user turn, like the widget path does, so masked PII
  // never reaches chat_sessions or the admin viewer.
  const said = replyMessages(replies, agentId);
  const turn = [...dlpMessages([userMsg], held ? held.dlp : agent.dlp || {}), ...said];
  if (!(await appendExchange({ sessionId, agentId, branchId, exchange: turn }))) {
    await logError({ agentId, source: 'whatsapp', message: 'A conversation with this id belongs to something else; this exchange was not stored', context: { sessionId } });
  } else {
    await applyDetails(sessionId, details);
    if (held && held.handoff) await keepHandoff(sessionId, held.handoff);
  }

  for (const m of said) await sendText(wa, from, m.content, agentId);
}

async function sendText(wa, to, text, agentId = null) {
  if (!text) return;
  for (const chunk of splitMessage(text)) {
    try {
      const resp = await fetch(`${GRAPH}/${wa.phoneNumberId}/messages`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${wa.accessToken}`,
        },
        body: JSON.stringify({
          messaging_product: 'whatsapp',
          to,
          type: 'text',
          text: { body: chunk },
        }),
      });
      if (!resp.ok) {
        const errBody = await resp.json().catch(() => ({}));
        const detail = errBody?.error?.message || JSON.stringify(errBody);
        if (errBody?.error?.code === 190) {
          console.error(`[whatsapp send] access token expired/invalid for phoneNumberId=${wa.phoneNumberId}`);
          await logError({ agentId, source: 'whatsapp', message: `Access token expired or invalid: ${detail}`, context: { graphCode: 190 } });
        } else {
          console.error('[whatsapp send] Graph API error:', JSON.stringify(errBody));
          await logError({ agentId, source: 'whatsapp', message: `Could not send the reply: ${detail}`, context: { graphCode: errBody?.error?.code || null } });
        }
      }
    } catch (err) {
      console.error('[whatsapp send] request failed:', err.message);
      await logError({ agentId, source: 'whatsapp', message: `Could not reach the Graph API: ${err.message}`, context: {} });
    }
  }
}

function splitMessage(text, maxLen = 4000) {
  if (text.length <= maxLen) return [text];
  const chunks = [];
  let rest = text;
  while (rest.length > maxLen) {
    let splitAt = rest.lastIndexOf('\n', maxLen);
    if (splitAt < maxLen * 0.5) splitAt = rest.lastIndexOf(' ', maxLen);
    if (splitAt < maxLen * 0.5) splitAt = maxLen;
    chunks.push(rest.slice(0, splitAt).trim());
    rest = rest.slice(splitAt).trim();
  }
  if (rest) chunks.push(rest);
  return chunks;
}

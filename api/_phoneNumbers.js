import { sql } from './_db.js';
import { getUserSettings, resolveApiConfig } from './_settings.js';
import { branchForSession, loadForConversation } from './_branches.js';
import { VOICE_DEFAULTS } from './_voice.js';
import { cleanSettings } from './voice.js';
import { openingFor } from './_convVars.js';
import { runStartTools, startTools } from './_startTools.js';

/*
 * Phone numbers (migrations/049-phone-numbers.sql): each one the platform's
 * Twilio account holds, given to an organization, and pointed by it at one of
 * its chatbots. The numbers page is api/phone/numbers.js; a call to a number
 * comes in at api/phone/twilio.js and talks in api/phone/stream.js.
 */

export async function numberByE164(number) {
  const [row] = await sql`select * from phone_numbers where number = ${number}`;
  return row || null;
}

/**
 * Who adds numbers to an organization (and removes them): the platform admin,
 * and the admin of an organization the platform admin opened. An organization
 * that signed itself up does not: a number is the platform's Twilio account's,
 * paid for by the platform, and anyone can sign up.
 */
export async function mayAddNumbers(me) {
  if (!me || !me.orgId) return false;
  if (me.isPlatformAdmin) return true;
  if (me.orgRole !== 'admin') return false;
  const [org] = await sql`select signed_up from organizations where id = ${me.orgId}`;
  return !!org && !org.signed_up;
}

export async function numberById(id) {
  if (typeof id !== 'string' || !id || id.length > 80) return null;
  const [row] = await sql`select * from phone_numbers where id = ${id}`;
  return row || null;
}

/**
 * What a call to this number runs: the chatbot it is pointed at, as its
 * public conversations get it (main, or the branch the traffic split draws),
 * with the call settings from its Voice call tab, on its owner's account, and
 * counted to its organization as a public conversation. Null when the number
 * answers with nothing.
 */
export async function callSetup(row, call = null) {
  if (!row || !row.agent_id) return null;
  const on = await onCall(row.agent_id, row.org_id);
  if (!on) return null;
  const demo = call ? await demoExtras(row.agent_id, on.ownerId, call, on.settings) : {};
  return {
    ...demo,
    ...on.setup,
    /* With "the caller speaks first" the opening message is not said on calls. Its {{variables}} are the chatbot's defaults here (api/_convVars.js). */
    opening: !on.settings.skipOpening && typeof on.base.openingMessage === 'string' ? openingFor(on.base) : '',
  };
}

/**
 * A chatbot as a call runs it: its version for a new conversation (main, or
 * the branch the traffic split draws), with the call settings from its Voice
 * call tab, on its owner's account, counted to its organization as a public
 * conversation. Null unless it is a chatbot of `orgId`.
 */
async function onCall(agentId, orgId) {
  const [a] = await sql`select data, user_id, org_id from agents where id = ${agentId}`;
  /* Only a chatbot of the organization the number was given to. */
  if (!a || a.org_id !== orgId) return null;
  const branchId = await branchForSession(agentId, null);
  const chosen = (branchId && await loadForConversation(agentId, branchId)) || { agent: a.data, branchId: null };
  const base = chosen.agent || a.data || {};
  const settings = cleanSettings(null, base.voice);
  /* A voice that needs one named (ElevenLabs) says nothing without it: the default for the chatbot's gender. */
  if (!settings.voice) settings.voice = VOICE_DEFAULTS.voice[settings.gender || 'female'];
  const cfg = resolveApiConfig(a.user_id ? await getUserSettings(a.user_id) : null, { model: settings.model || VOICE_DEFAULTS.model });
  return {
    base, settings, ownerId: a.user_id,
    setup: {
      agent: { ...base, voice: { ...(base.voice || {}), ...settings }, apiConfig: cfg },
      agentId,
      agentName: base.name || '',
      settings,
      cfg,
      meta: { orgId: a.org_id || cfg.orgId || null, ownerId: a.user_id || null, source: 'phone', itemType: 'agent', itemId: agentId, public: true },
      branchId: chosen.branchId || null,
    },
  };
}

/**
 * Another chatbot of the organization taking a call over (transfer_to_agent,
 * api/_handoff.js): set up as the number's own is, in its own voice, with its
 * start tools running as it takes over (`start`, a promise of what they
 * returned). Null unless it is a chatbot of `orgId`.
 */
export async function takeOverSetup(agentId, { orgId, baseUrl, sessionId = '', facts = {} }) {
  const on = await onCall(agentId, orgId);
  if (!on) return null;
  const { agent } = on.setup;
  const start = startTools(agent).length
    ? runStartTools({ agent, agentId, baseUrl, facts: { ...facts, conversation_id: sessionId } }).catch(() => [])
    : [];
  return { ...on.setup, start };
}

/*
 * The front page's demo chatbot on the phone: it says the brand as it is said
 * and can pass on a caller's details with save_lead, as on the website
 * (api/demo-voice.js). Every other chatbot gets nothing extra.
 */
async function demoExtras(agentId, ownerId, call, settings) {
  const { DEMO_AGENT_ID, brandSaid, leadTool } = await import('./demo-voice.js');
  if (agentId !== DEMO_AGENT_ID) return {};
  const sayAs = (t) => brandSaid(/[\u0590-\u05FF]/.test(t) ? 'he' : 'en')(t);
  const from = String(call.from || '').replace(/[^0-9+]/g, '').slice(0, 20);
  const id = String(call.callSid || '').replace(/[^A-Za-z0-9]/g, '').slice(-16) || 'phonecall';
  const lead = leadTool({ id, lang: settings.language || 'he' }, `phone:${from || 'unknown'}`, { userId: ownerId }, from);
  return { sayAs, turnExtras: { sayAs, extraTools: [lead] } };
}

/** The id a call's conversation is kept under: who called, and the call. */
export function callSessionId(callSid, from) {
  const who = String(from || '').replace(/[^0-9+]/g, '').slice(0, 20) || 'unknown';
  return `call:${who}:${String(callSid || '').replace(/[^A-Za-z0-9]/g, '').slice(0, 40)}`;
}

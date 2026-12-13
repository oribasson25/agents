import { sql } from './_db.js';
import { getUserSettings, resolveApiConfig } from './_settings.js';
import { branchForSession, loadForConversation } from './_branches.js';
import { VOICE_DEFAULTS } from './_voice.js';
import { cleanSettings } from './voice.js';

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
export async function callSetup(row) {
  if (!row || !row.agent_id) return null;
  const [a] = await sql`select data, user_id, org_id from agents where id = ${row.agent_id}`;
  /* Only a chatbot of the organization the number was given to. */
  if (!a || a.org_id !== row.org_id) return null;
  const branchId = await branchForSession(row.agent_id, null);
  const chosen = (branchId && await loadForConversation(row.agent_id, branchId)) || { agent: a.data, branchId: null };
  const base = chosen.agent || a.data || {};
  const settings = cleanSettings(null, base.voice);
  const cfg = resolveApiConfig(a.user_id ? await getUserSettings(a.user_id) : null, { model: settings.model || VOICE_DEFAULTS.model });
  return {
    agent: { ...base, voice: { ...(base.voice || {}), ...settings }, apiConfig: cfg },
    agentId: row.agent_id,
    agentName: base.name || '',
    settings,
    cfg,
    meta: { orgId: a.org_id || cfg.orgId || null, ownerId: a.user_id || null, source: 'phone', itemType: 'agent', itemId: row.agent_id, public: true },
    branchId: chosen.branchId || null,
    opening: typeof base.openingMessage === 'string' ? base.openingMessage : '',
  };
}

/** The id a call's conversation is kept under: who called, and the call. */
export function callSessionId(callSid, from) {
  const who = String(from || '').replace(/[^0-9+]/g, '').slice(0, 20) || 'unknown';
  return `call:${who}:${String(callSid || '').replace(/[^A-Za-z0-9]/g, '').slice(0, 40)}`;
}

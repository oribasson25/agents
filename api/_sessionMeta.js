import { sql } from './_db.js';

/*
 * A conversation's details: a small key-value store on each conversation
 * (chat_sessions.meta, migrations/055-conversation-meta.sql), for what is
 * learned in it. A voice call keeps the caller's gender here
 * (api/_callerGender.js: caller_gender, caller_gender_by, caller_gender_turn);
 * over MCP anyone who may edit the chatbot reads and writes any key
 * (get_conversation, set_conversation_details); the Interactions screen
 * shows them.
 *
 * Keys are short names (letters, digits, _ . -); values are text, numbers,
 * true/false or null, each short; a conversation holds a limited number of
 * them. Setting a key to null, or listing it under `remove`, takes it off.
 *
 * Until the migration has run, the column is not there: reads give {}, and
 * writes say so (code META_NOT_READY) rather than fail the call they are in.
 */

export const META_LIMITS = { keys: 100, keyChars: 64, valueChars: 2000, totalChars: 32000 };
const KEY = /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,63}$/;

const fail = (message, code = 'BAD_META') => Object.assign(new Error(message), { code, status: 400 });
const notReady = (err) => err && (err.code === '42703' || /column "meta"/.test(String(err.message)));

/** `{ set, remove }` checked: throws (status 400) with what is wrong. */
export function cleanMetaChange({ set = {}, remove = [] } = {}) {
  if (set === null || typeof set !== 'object' || Array.isArray(set)) throw fail('set must be an object of key: value');
  if (!Array.isArray(remove)) throw fail('remove must be a list of keys');
  const put = {};
  const drop = new Set();
  for (const [k, v] of Object.entries(set)) {
    if (!KEY.test(k)) throw fail(`"${String(k).slice(0, 80)}" is not a key: up to ${META_LIMITS.keyChars} letters, digits, _ . or -, not starting with . or -`);
    if (v === null) { drop.add(k); continue; }
    if (typeof v === 'string') {
      if (v.length > META_LIMITS.valueChars) throw fail(`The value of "${k}" is longer than ${META_LIMITS.valueChars} characters`);
      put[k] = v;
    } else if (typeof v === 'number') {
      if (!Number.isFinite(v)) throw fail(`The value of "${k}" is not a number that can be kept`);
      put[k] = v;
    } else if (typeof v === 'boolean') {
      put[k] = v;
    } else {
      throw fail(`The value of "${k}" must be text, a number, true/false or null`);
    }
  }
  for (const k of remove) {
    if (typeof k !== 'string' || !KEY.test(k)) throw fail(`"${String(k).slice(0, 80)}" in remove is not a key`);
    drop.add(k);
  }
  for (const k of drop) delete put[k];
  if (!Object.keys(put).length && !drop.size) throw fail('Nothing to change: give set or remove');
  return { put, drop: [...drop] };
}

/** The details, merged: what fits the limits after the change, or an error saying which limit. */
function merged(current, { put, drop }) {
  const out = { ...(current && typeof current === 'object' && !Array.isArray(current) ? current : {}) };
  for (const k of drop) delete out[k];
  Object.assign(out, put);
  if (Object.keys(out).length > META_LIMITS.keys) throw fail(`A conversation keeps up to ${META_LIMITS.keys} details`);
  if (JSON.stringify(out).length > META_LIMITS.totalChars) throw fail(`A conversation's details may come to ${META_LIMITS.totalChars} characters in all`);
  return out;
}

/** A conversation's details, or {} (also before the migration). */
export async function getMeta(sessionId, db = sql) {
  try {
    const [row] = await db`select to_jsonb(cs) -> 'meta' as meta from chat_sessions cs where cs.id = ${sessionId}`;
    const m = row && row.meta;
    return m && typeof m === 'object' && !Array.isArray(m) ? m : {};
  } catch (err) {
    console.warn('[conversation details] could not read:', err.message);
    return {};
  }
}

/**
 * Changes a stored conversation's details. Returns the details after the
 * change, or null when there is no such conversation. Throws code
 * META_NOT_READY before the migration, BAD_META for a change that does not fit.
 */
export async function changeMeta(sessionId, change, db = sql) {
  const c = cleanMetaChange(change);
  try {
    /* Read and write in one statement per try, so two writers do not lose each other's keys:
       the write only lands if the details are still what was read. */
    for (let attempt = 0; attempt < 4; attempt++) {
      const [row] = await db`select meta from chat_sessions where id = ${sessionId}`;
      if (!row) return null;
      const next = merged(row.meta, c);
      const done = await db`
        update chat_sessions set meta = ${JSON.stringify(next)}::jsonb
        where id = ${sessionId} and meta is not distinct from ${JSON.stringify(row.meta)}::jsonb
        returning meta
      `;
      if (done.length) return done[0].meta;
    }
    throw Object.assign(new Error('The details changed while being written; try again.'), { code: 'META_BUSY', status: 409 });
  } catch (err) {
    if (notReady(err)) throw Object.assign(new Error('Conversation details are not switched on yet: the database update (migrations/055-conversation-meta.sql) has not run.'), { code: 'META_NOT_READY', status: 503 });
    throw err;
  }
}

/** For the platform's own writes (a call's caller gender): never throws, says whether it was kept. */
export async function saveMeta(sessionId, set) {
  try {
    return !!(await changeMeta(sessionId, { set }));
  } catch (err) {
    if (err.code !== 'META_NOT_READY') console.warn('[conversation details] could not store:', err.message);
    return false;
  }
}

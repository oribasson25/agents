import { sql } from '../_db.js';
import { sessionToken, hashPassword } from '../_auth.js';
import { cleanUsername } from '../_orgs.js';
import { seedDefaultAgents } from '../_defaultAgent.js';
import { seedDefaultApp } from '../_defaultApp.js';
import { clientIp, isLocked, recordFailure, rateLimit, LOCKED_MESSAGE } from '../_throttle.js';
import crypto from 'crypto';
import { sessionInfo } from '../_session.js';

/**
 * Sign-up, open to anyone, as one of two kinds of account:
 *
 *   kind 'personal'      one person: a username, a password and a phone. It is
 *                        an organization of one underneath, named after them,
 *                        and nobody can be added to it.
 *   kind 'organization'  the same, plus the organization's name (required).
 *                        The person signing up is its admin and adds the rest
 *                        of its people themselves (Team).
 *
 * A request without a kind is an organization, named after the person when it
 * has no name: what sign-up did before there were two kinds.
 *
 * The organization starts with no model source (org_billing.model_source
 * null), so nothing in it can reach a model until its admin chooses one in
 * Settings › Models: its own Claude or OpenAI key, or tokens bought from the
 * platform admin, who turns them on. An open door with no phone check must
 * never be able to spend the platform's OpenRouter money.
 */
const PHONE = /^\+?[0-9][0-9\s\-().]{6,22}$/;

export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).end();

  const { username, password, phone, orgName, kind: askedKind } = req.body || {};
  if (askedKind !== undefined && askedKind !== 'personal' && askedKind !== 'organization') {
    return res.status(400).json({ error: 'An account is personal or an organization.' });
  }
  const kind = askedKind === 'personal' ? 'personal' : 'organization';
  if (!username || !password || !phone) {
    return res.status(400).json({ error: 'username, password and phone required' });
  }
  /* The same rules as every other way an account is made or a password set. */
  let name;
  try { name = cleanUsername(username); }
  catch (err) { return res.status(400).json({ error: err.message }); }
  if (String(password).length < 8) {
    return res.status(400).json({ error: 'A password needs at least 8 characters.' });
  }
  const tel = String(phone).trim();
  if (!PHONE.test(tel)) {
    return res.status(400).json({ error: 'Enter a phone number, like 050-1234567 or +972501234567.' });
  }
  const asked = String(orgName || '').trim().slice(0, 80);
  if (askedKind === 'organization' && !asked) {
    return res.status(400).json({ error: 'Give the organization a name.' });
  }
  /* A personal account is named after its person, whatever else was sent. */
  const org = kind === 'personal' ? name : (asked || name);

  /* A username-taken answer is a small enumeration oracle. It is useful enough
     to a real user to keep, so instead of hiding it we cap how fast one
     address can probe. Distinct from the login bucket, and fail-open. */
  const ip = clientIp(req);
  const regBucket = `reg-ip:${ip}`;
  if (await isLocked(regBucket)) {
    return res.status(429).json({ error: LOCKED_MESSAGE });
  }

  const [existing] = await sql`select id from users where username = ${name}`;
  if (existing) {
    await recordFailure(regBucket);
    return res.status(409).json({ error: 'Username already taken' });
  }

  /* Organizations made from one address: a few an hour is a person, more is a script. */
  if (!(await rateLimit(`signup-ip:${ip}`, 5, 3600, { failOpen: true }))) {
    return res.status(429).json({ error: LOCKED_MESSAGE });
  }

  const id = crypto.randomUUID();
  const orgId = `org-${id}`;
  try {
    await sql`insert into organizations (id, name, created_by, signed_up, kind) values (${orgId}, ${org}, null, true, ${kind})`;
    /* No model source and the platform's tokens off: nothing runs until its admin chooses. */
    await sql`insert into org_billing (org_id, model_source, platform_enabled) values (${orgId}, null, false)`;
    await sql`
      insert into users (id, username, password_hash, phone, is_admin, org_id, org_role, org_access)
      values (${id}, ${name}, ${hashPassword(String(password))}, ${tel}, false, ${orgId}, 'admin', 'edit')
    `;
    await sql`update organizations set created_by = ${id} where id = ${orgId}`;
  } catch (err) {
    await sql`delete from organizations where id = ${orgId}`.catch(() => {});
    /* Somebody took the name in the seconds since the check above, or the write failed outright. */
    const taken = /unique|duplicate/i.test(err.message || '');
    return res.status(taken ? 409 : 500).json({
      error: taken ? 'Username already taken' : 'Could not create the account. Try again.',
    });
  }

  // A new account starts with a copy of each starter agent. This never throws,
  // so a missing or broken template cannot fail the sign-up.
  await seedDefaultAgents(id);
  // And the default app, a chat page linked to those chatbots. Never throws either.
  await seedDefaultApp(id);

  const token = sessionToken({ id, username: name, is_admin: false, token_version: 0 });

  return res.status(201).json({ token, username: name, isAdmin: false, signedUp: true, ...(await sessionInfo(id)) });
}

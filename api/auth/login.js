import { sql } from '../_db.js';
import { sessionToken, hashPassword } from '../_auth.js';
import { checkCredentials } from '../_login.js';
import crypto from 'crypto';
import { sessionInfo } from '../_session.js';

// Auto-initialize admin user on first ever login if no users exist yet.
async function ensureAdminExists() {
  const [{ count }] = await sql`select count(*)::int as count from users`;
  if (count > 0) return;

  const adminUsername = process.env.ADMIN_USERNAME || 'admin';
  const adminPassword = process.env.ADMIN_PASSWORD;
  if (!adminPassword) return; // can't create without a password

  const adminId = crypto.randomUUID();
  const orgId = `org-${adminId}`;
  await sql`insert into organizations (id, name) values (${orgId}, ${adminUsername})`;
  await sql`
    insert into users (id, username, password_hash, is_admin, org_id, org_role, org_access)
    values (${adminId}, ${adminUsername}, ${hashPassword(adminPassword)}, true, ${orgId}, 'admin', 'edit')
  `;

  // Assign all existing agents (no owner yet) to the admin
  await sql`update agents set user_id = ${adminId}, org_id = ${orgId} where user_id is null`;
}

export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).end();

  const { username, password } = req.body || {};
  if (!username || !password) {
    return res.status(400).json({ error: 'username and password required' });
  }

  await ensureAdminExists();

  /* The brakes on guessing live in checkCredentials, shared with the page
     that connects an outside AI (api/oauth/[step].js). */
  const checked = await checkCredentials(req, username, password);
  if (!checked.user) return res.status(checked.status).json({ error: checked.error });
  const user = checked.user;

  const token = sessionToken(user);
  return res.json({ token, username: user.username, isAdmin: user.is_admin, ...(await sessionInfo(user.id)) });
}

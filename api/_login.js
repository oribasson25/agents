import { sql } from './_db.js';
import { verifyPassword, verifyAgainstNothing } from './_auth.js';
import { clientIp, isLocked, hitLocked, refund, recordFailure, clearThrottle, LOCKED_MESSAGE } from './_throttle.js';

/**
 * A username and password, checked behind the same brakes wherever someone
 * signs in: the login screen (api/auth/login.js) and the page that connects an
 * outside AI over OAuth (api/oauth/[step].js). Two doors with two sets of
 * brakes would leave a guesser the weaker one.
 *
 * Answers `{ user }` (the whole users row) or `{ status, error }`.
 *
 * Two brakes, neither of which can shut a person out of their own account:
 *   - per address: every attempt is counted before the password is looked at,
 *     so parallel guesses all count; past the limit the address is refused for
 *     a few minutes. A correct password gives its own attempt back but does
 *     not wipe the record, so signing in to an account of your own cannot
 *     launder guesses at other people's.
 *   - per username: failures are recorded, but a hot username is never
 *     refused — anyone could do that to anyone, admin included. Its answers
 *     just slow down, which costs a guesser spread over many addresses far
 *     more than it costs the person, whose right password still gets in.
 */
export async function checkCredentials(req, username, password) {
  const name = String(username);
  const userBucket = `user:${name}`;
  const ipBucket = `ip:${clientIp(req)}`;
  if (await hitLocked(ipBucket)) return { status: 429, error: LOCKED_MESSAGE };
  if (await isLocked(userBucket)) await new Promise(r => setTimeout(r, 2000));

  const [user] = await sql`select * from users where username = ${name}`;
  /* An unknown name costs the same scrypt as a wrong password, so the time of
     the answer does not say which names exist. */
  const good = user ? verifyPassword(String(password), user.password_hash) : verifyAgainstNothing(String(password));
  if (!good) {
    await recordFailure(userBucket);
    return { status: 401, error: 'invalid credentials' };
  }

  await clearThrottle([userBucket]);
  await refund(ipBucket);
  await sql`update users set last_login_at = now() where id = ${user.id}`;
  return { user };
}

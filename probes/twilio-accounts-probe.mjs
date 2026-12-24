/**
 * Phone numbers from two places (api/_twilioAccounts.js): the platform's
 * Twilio account, whose numbers the platform admin gives to organizations
 * (api/admin/phone-numbers.js), and an organization's own, which its admin
 * connects and adds numbers from (api/phone/numbers.js). An in-memory
 * database and a fake Twilio with two accounts; nothing leaves the machine.
 *
 *   node --import ./probes/stub-db.mjs probes/twilio-accounts-probe.mjs
 */

const ROOT = new URL('..', import.meta.url).pathname.replace(/\/$/, '');
process.env.JWT_SECRET = 'twilio-accounts-probe-secret';
process.env.APP_URL = 'https://platform.test';
const PLATFORM_SID = `AC${'a'.repeat(32)}`;
const PLATFORM_TOKEN = 'platformtoken0000000000000000000';
const OWN_SID = `AC${'b'.repeat(32)}`;
const OWN_TOKEN = 'owntoken000000000000000000000000';
process.env.TWILIO_ACCOUNT_SID = PLATFORM_SID;
process.env.TWILIO_AUTH_TOKEN = PLATFORM_TOKEN;

let failed = 0;
const check = (label, ok, detail = '') => {
  console.log(`${ok ? '✓' : '✗'} ${label}${!ok && detail ? `\n    ${detail}` : ''}`);
  if (!ok) failed++;
};

/* ── the fake Twilio: two accounts, their numbers, and where each sends its calls ── */
const pn = (c) => `PN${c.repeat(32)}`;
const TW = {
  [PLATFORM_SID]: { token: PLATFORM_TOKEN, name: '8Legs', status: 'active', numbers: [
    { sid: pn('1'), phone_number: '+97243767977', friendly_name: 'Haifa', voice_url: '' },
    { sid: pn('2'), phone_number: '+97235550000', friendly_name: 'Tel Aviv', voice_url: '' },
  ] },
  [OWN_SID]: { token: OWN_TOKEN, name: 'Acme Twilio', status: 'active', numbers: [
    { sid: pn('3'), phone_number: '+12025550100', friendly_name: 'DC office', voice_url: 'https://acme.example/old' },
    { sid: pn('4'), phone_number: '+12025550101', friendly_name: '', voice_url: '' },
  ] },
};
const reply = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
globalThis.fetch = async (url, opts = {}) => {
  const u = new URL(url);
  const m = /^\/2010-04-01\/Accounts\/(AC[0-9a-f]{32})(.*)$/.exec(u.pathname);
  if (!m) return reply(404, {});
  const acct = TW[m[1]];
  const auth = Buffer.from(String(opts.headers.Authorization || '').slice(6), 'base64').toString();
  if (!acct || auth !== `${m[1]}:${acct.token}`) return reply(401, { message: 'Authenticate' });
  if (m[2] === '.json') return reply(200, { friendly_name: acct.name, status: acct.status });
  if (m[2] === '/IncomingPhoneNumbers.json') {
    const want = u.searchParams.get('PhoneNumber');
    const list = want ? acct.numbers.filter((n) => n.phone_number === want) : acct.numbers;
    return reply(200, { incoming_phone_numbers: list.map((n) => ({ ...n, capabilities: { voice: true } })) });
  }
  const one = /^\/IncomingPhoneNumbers\/(PN[0-9a-f]{32})\.json$/.exec(m[2]);
  if (one && opts.method === 'POST') {
    const n = acct.numbers.find((x) => x.sid === one[1]);
    if (!n) return reply(404, { message: 'not found' });
    n.voice_url = new URLSearchParams(opts.body).get('VoiceUrl');
    return reply(200, n);
  }
  return reply(404, {});
};
const voiceUrl = (sid, number) => TW[sid].numbers.find((n) => n.phone_number === number).voice_url;

/* ── the database ── */
const db = {
  users: [
    { id: 'p', username: 'admin', is_admin: true, org_id: 'org-p', org_role: 'admin' },
    { id: 'a', username: 'acme-admin', is_admin: false, org_id: 'org-a', org_role: 'admin' },
    { id: 'm', username: 'acme-member', is_admin: false, org_id: 'org-a', org_role: 'member' },
    { id: 'b', username: 'beta-admin', is_admin: false, org_id: 'org-b', org_role: 'admin' },
  ],
  orgs: [
    { id: 'org-p', name: 'admin', kind: 'organization' },
    { id: 'org-a', name: 'Acme', kind: 'organization' },
    { id: 'org-b', name: 'Beta', kind: 'personal' },
  ],
  accounts: [],
  numbers: [],
};
const orgOf = (id) => db.orgs.find((o) => o.id === id);
globalThis.__db = (text, p) => {
  const q = text.replace(/\s+/g, ' ').trim();
  if (/from users u left join organizations o/.test(q)) {
    const u = db.users.find((x) => x.id === p[0]);
    return u ? [{ ...u, org_access: 'edit', must_change_password: false, token_version: 0, org_name: orgOf(u.org_id).name, org_kind: orgOf(u.org_id).kind }] : [];
  }
  /* org_twilio_accounts */
  if (/^select id, org_id, account_sid, name, created_at from org_twilio_accounts where org_id =/.test(q)) return db.accounts.filter((a) => a.org_id === p[0]);
  if (/^select \* from org_twilio_accounts where org_id =/.test(q)) return db.accounts.filter((a) => a.org_id === p[0]);
  if (/^select \* from org_twilio_accounts where id =/.test(q)) return db.accounts.filter((a) => a.id === p[0]);
  if (/^select \* from org_twilio_accounts where account_sid =/.test(q)) return db.accounts.filter((a) => a.account_sid === p[0]);
  if (/^select org_id from org_twilio_accounts where account_sid =/.test(q)) return db.accounts.filter((a) => a.account_sid === p[0]).map((a) => ({ org_id: a.org_id }));
  if (/^insert into org_twilio_accounts/.test(q)) {
    const [id, org_id, account_sid, auth_token, name] = p;
    const had = db.accounts.find((a) => a.org_id === org_id);
    if (had) Object.assign(had, { account_sid, auth_token, name });
    else db.accounts.push({ id, org_id, account_sid, auth_token, name });
    return [];
  }
  if (/^delete from org_twilio_accounts where id =/.test(q)) { db.accounts = db.accounts.filter((a) => a.id !== p[0]); return []; }
  if (/^select t\.org_id, o\.name as org_name, t\.account_sid/.test(q)) {
    return db.accounts.map((a) => ({ org_id: a.org_id, org_name: orgOf(a.org_id).name, account_sid: a.account_sid, numbers: db.numbers.filter((n) => n.twilio_account_id === a.id).length }));
  }
  /* phone_numbers */
  if (/^select count\(\*\)::int as n from phone_numbers where twilio_account_id =/.test(q)) return [{ n: db.numbers.filter((n) => n.twilio_account_id === p[0]).length }];
  if (/^select id, provider_sid from phone_numbers where twilio_account_id =/.test(q)) return db.numbers.filter((n) => n.twilio_account_id === p[0]);
  if (/^select number from phone_numbers where twilio_account_id =/.test(q)) return db.numbers.filter((n) => n.twilio_account_id === p[0]);
  if (/^delete from phone_numbers where twilio_account_id =/.test(q)) { db.numbers = db.numbers.filter((n) => n.twilio_account_id !== p[0]); return []; }
  if (/^select org_id from phone_numbers where number =/.test(q)) return db.numbers.filter((n) => n.number === p[0]).map((n) => ({ org_id: n.org_id }));
  if (/^select \* from phone_numbers where number =/.test(q)) return db.numbers.filter((n) => n.number === p[0]);
  if (/^select \* from phone_numbers where id =/.test(q)) return db.numbers.filter((n) => n.id === p[0]);
  if (/^insert into phone_numbers/.test(q)) {
    const [id, org_id, number, provider_sid, label, created_by, twilio_account_id] = p;
    db.numbers.push({ id, org_id, number, provider_sid, label, created_by, twilio_account_id, agent_id: null });
    return [];
  }
  if (/^delete from phone_numbers where id =/.test(q)) { db.numbers = db.numbers.filter((n) => n.id !== p[0]); return []; }
  if (/^update phone_numbers set org_id = \?, agent_id = null, label = ''/.test(q)) {
    const n = db.numbers.find((x) => x.id === p[1]);
    if (n) Object.assign(n, { org_id: p[0], agent_id: null, label: '' });
    return [];
  }
  if (/^select p\.id, p\.number, p\.label, p\.agent_id, p\.twilio_account_id/.test(q)) {
    return db.numbers.filter((n) => n.org_id === p[0]).map((n) => ({ ...n, agent_name: n.agent_id ? 'Front desk' : null }));
  }
  if (/^select p\.id, p\.number, p\.label, p\.org_id, o\.name as org_name/.test(q)) {
    return db.numbers.filter((n) => !n.twilio_account_id).map((n) => ({ ...n, org_name: orgOf(n.org_id).name, agent_name: n.agent_id ? 'Front desk' : null }));
  }
  if (/^select id, name, kind from organizations/.test(q)) return db.orgs;
  if (/^select id from organizations where id =/.test(q)) return db.orgs.filter((o) => o.id === p[0]).map((o) => ({ id: o.id }));
  throw new Error(`the probe's database does not know: ${q.slice(0, 120)}`);
};

const { signJWT } = await import(`${ROOT}/api/_auth.js`);
const { unseal } = await import(`${ROOT}/api/_connections.js`);
const T = await import(`${ROOT}/api/_twilioAccounts.js`);
const { default: numbersApi } = await import(`${ROOT}/api/phone/numbers.js`);
const { default: adminApi } = await import(`${ROOT}/api/admin/phone-numbers.js`);

const tokenOf = (id) => `Bearer ${signJWT({ userId: id, username: id, isAdmin: id === 'p', tv: 0, exp: Math.floor(Date.now() / 1000) + 600 })}`;
async function call(handler, who, method, { body, query = {} } = {}) {
  const res = { statusCode: 200, headers: {}, body: null };
  res.setHeader = (k, v) => { res.headers[k.toLowerCase()] = v; };
  res.status = (c) => { res.statusCode = c; return res; };
  res.json = (o) => { res.body = o; return res; };
  res.end = () => res;
  await handler({ method, url: '/api/x', query, body, headers: { host: 'platform.test', authorization: tokenOf(who) } }, res);
  return res;
}
const org = (who, method, body, query) => call(numbersApi, who, method, { body, query });
const admin = (who, method, body) => call(adminApi, who, method, { body });

/* ── which account ── */
check('the platform\'s account is the one in the environment, and owns the numbers with no account of their own',
  T.platformAccount().sid === PLATFORM_SID && T.owns(T.platformAccount(), { twilio_account_id: null }) && !T.owns(T.platformAccount(), { twilio_account_id: 'x' }));
check('an organization\'s account owns only its own numbers',
  T.owns({ id: 'x', platform: false }, { twilio_account_id: 'x' }) && !T.owns({ id: 'x', platform: false }, { twilio_account_id: null }) && !T.owns({ id: 'x' }, { twilio_account_id: 'y' }));

/* ── an organization connects its own account ── */
let r = await org('a', 'GET');
check('before connecting, the admin sees the section with no account, and cannot add', r.statusCode === 200 && r.body.twilio.connected === false && r.body.canAdd === false && r.body.canManage === true, JSON.stringify(r.body));
r = await org('m', 'GET');
check('a member is not shown the Twilio account', r.statusCode === 200 && r.body.twilio === null && r.body.canManage === false);
r = await org('m', 'POST', { op: 'connect', accountSid: OWN_SID, authToken: OWN_TOKEN });
check('a member cannot connect one', r.statusCode === 403);
r = await org('a', 'POST', { op: 'connect', accountSid: 'AC123', authToken: OWN_TOKEN });
check('a SID that is not one is refused before Twilio is asked', r.statusCode === 400 && /AC/.test(r.body.error), JSON.stringify(r.body));
r = await org('a', 'POST', { op: 'connect', accountSid: PLATFORM_SID, authToken: PLATFORM_TOKEN });
check('the platform\'s own account cannot be connected as an organization\'s', r.statusCode === 409 && /platform/.test(r.body.error));
r = await org('a', 'POST', { op: 'connect', accountSid: OWN_SID, authToken: 'wrongtoken00000000000000000000000' });
check('a token Twilio does not accept is refused, and nothing is kept', r.statusCode === 400 && /did not accept/.test(r.body.error) && !db.accounts.length, JSON.stringify(r.body));
r = await org('a', 'POST', { op: 'connect', accountSid: OWN_SID.toUpperCase().replace(/^AC/, 'AC'), authToken: OWN_TOKEN });
check('the right SID and token connect it, with its SID masked in the answer', r.statusCode === 200 && r.body.connected && r.body.sid === `AC…${OWN_SID.slice(-4)}` && r.body.name === 'Acme Twilio', JSON.stringify(r.body));
check('the token is kept sealed, never as it was typed, and the SID as Twilio writes it',
  db.accounts.length === 1 && db.accounts[0].auth_token !== OWN_TOKEN && !db.accounts[0].auth_token.includes(OWN_TOKEN) && unseal(db.accounts[0].auth_token) === OWN_TOKEN && db.accounts[0].account_sid === OWN_SID);
r = await org('b', 'POST', { op: 'connect', accountSid: OWN_SID, authToken: OWN_TOKEN });
check('another organization cannot connect the same account', r.statusCode === 409 && /another organization/.test(r.body.error));
r = await org('a', 'GET');
check('connected, the admin sees it masked and can add', r.body.twilio.connected && r.body.twilio.sid === `AC…${OWN_SID.slice(-4)}` && r.body.canAdd === true && !JSON.stringify(r.body).includes(OWN_TOKEN));

/* ── adding from it ── */
r = await org('a', 'GET', undefined, { available: '1' });
check('the numbers in its account are listed to pick from', r.statusCode === 200 && r.body.numbers.length === 2 && r.body.numbers.every((n) => !n.added), JSON.stringify(r.body));
r = await org('m', 'GET', undefined, { available: '1' });
check('but not to a member', r.statusCode === 403);
r = await org('a', 'POST', { op: 'add', number: '+97243767977' });
check('a number that is not in its account is not added (the platform\'s, say)', r.statusCode === 404 && /Your Twilio account does not have/.test(r.body.error) && !db.numbers.length, JSON.stringify(r.body));
r = await org('a', 'POST', { op: 'add', number: '+1 202 555 0100', label: 'DC' });
const own = db.numbers.find((n) => n.number === '+12025550100');
check('a number in its account is added as the organization\'s, from that account', r.statusCode === 200 && own && own.org_id === 'org-a' && own.twilio_account_id === db.accounts[0].id && own.label === 'DC', JSON.stringify(db.numbers));
check('and its calls are sent here, in the organization\'s own Twilio account', voiceUrl(OWN_SID, '+12025550100') === 'https://platform.test/api/phone/twilio');
r = await org('a', 'GET', undefined, { available: '1' });
check('once added, it is marked so in the list', r.body.numbers.find((n) => n.number === '+12025550100').added === true);
r = await org('a', 'POST', { op: 'add', number: '+12025550100' });
check('the same number is not added twice', r.statusCode === 409);

/* ── the platform admin gives numbers ── */
r = await admin('a', 'GET');
check('only the platform admin sees the platform\'s numbers', r.statusCode === 403);
r = await admin('p', 'GET');
check('the platform admin sees every number in the platform\'s account, none given yet, and the organizations',
  r.statusCode === 200 && r.body.ready && r.body.numbers.length === 2 && r.body.numbers.every((n) => !n.orgId && n.inTwilio) && r.body.orgs.length === 3, JSON.stringify(r.body));
check('and the organizations\' own accounts, counted, masked', r.body.own.length === 1 && r.body.own[0].orgName === 'Acme' && r.body.own[0].numbers === 1 && r.body.own[0].sid === `AC…${OWN_SID.slice(-4)}`);
r = await admin('p', 'POST', { op: 'give', number: '+97243767977', orgId: 'org-a' });
const given = db.numbers.find((n) => n.number === '+97243767977');
check('giving a number puts it in the organization, from the platform\'s account', r.statusCode === 200 && given && given.org_id === 'org-a' && given.twilio_account_id === null, JSON.stringify(r.body));
check('and points its calls here, in the platform\'s Twilio account', voiceUrl(PLATFORM_SID, '+97243767977') === 'https://platform.test/api/phone/twilio');
r = await org('a', 'GET');
check('the organization sees it at once, marked as from 8Legs, beside its own',
  r.body.numbers.length === 2 && r.body.numbers.find((n) => n.number === '+97243767977').from === 'platform' && r.body.numbers.find((n) => n.number === '+12025550100').from === 'own', JSON.stringify(r.body.numbers));
r = await org('a', 'POST', { op: 'remove', id: given.id });
check('its admin cannot remove a number 8Legs gave', r.statusCode === 403 && /platform/.test(r.body.error) && db.numbers.some((n) => n.id === given.id));
r = await admin('p', 'POST', { op: 'give', number: '+12025550100', orgId: 'org-b' });
check('the platform admin cannot give away a number from an organization\'s own account', r.statusCode === 409 && db.numbers.find((n) => n.number === '+12025550100').org_id === 'org-a');
given.agent_id = 'agent-1'; given.label = 'Haifa line';
r = await admin('p', 'POST', { op: 'give', number: '+97243767977', orgId: 'org-b' });
check('moving it to another organization takes it from the first, with the chatbot and name it had there',
  r.statusCode === 200 && r.body.moved && given.org_id === 'org-b' && given.agent_id === null && given.label === '', JSON.stringify(given));
r = await admin('p', 'POST', { op: 'give', number: '+97243767977', orgId: 'org-nope' });
check('a number is not given to an organization that does not exist', r.statusCode === 404);
r = await admin('p', 'POST', { op: 'take', id: given.id });
check('taking it back: it leaves the organization, and Twilio stops sending its calls here',
  r.statusCode === 200 && !db.numbers.some((n) => n.id === given.id) && voiceUrl(PLATFORM_SID, '+97243767977') === '');

/* ── the organization's own numbers go, and the account ── */
r = await org('a', 'POST', { op: 'add', number: '+12025550101' });
r = await admin('p', 'POST', { op: 'give', number: '+97235550000', orgId: 'org-a' });
r = await org('a', 'POST', { op: 'remove', id: db.numbers.find((n) => n.number === '+12025550101').id });
check('its admin removes one of its own numbers: it leaves, and Twilio stops sending its calls here',
  r.statusCode === 200 && !db.numbers.some((n) => n.number === '+12025550101') && voiceUrl(OWN_SID, '+12025550101') === '');
r = await org('a', 'POST', { op: 'connect', accountSid: `AC${'c'.repeat(32)}`, authToken: OWN_TOKEN });
check('another account is not connected while this one still has numbers here', r.statusCode === 409 && /Disconnect it first/.test(r.body.error));
r = await org('a', 'POST', { op: 'disconnect' });
check('disconnecting takes its numbers with it, and Twilio stops sending their calls here',
  r.statusCode === 200 && r.body.removed === 1 && !db.numbers.some((n) => n.number === '+12025550100') && voiceUrl(OWN_SID, '+12025550100') === '' && !db.accounts.length, JSON.stringify(r.body));
check('a number 8Legs gave stays', db.numbers.some((n) => n.number === '+97235550000' && n.org_id === 'org-a'));
r = await org('a', 'POST', { op: 'add', number: '+12025550101' });
check('with no account connected, nothing is added from one', r.statusCode === 409 && /Connect your Twilio account first/.test(r.body.error));

/* ── a token Twilio stops taking ── */
await org('a', 'POST', { op: 'connect', accountSid: OWN_SID, authToken: OWN_TOKEN });
await org('a', 'POST', { op: 'add', number: '+12025550100' });
TW[OWN_SID].token = 'rotatedtoken00000000000000000000';
r = await org('a', 'POST', { op: 'remove', id: db.numbers.find((n) => n.number === '+12025550100').id });
check('a number is still removed when Twilio no longer takes the token kept for its account', r.statusCode === 200 && !db.numbers.some((n) => n.number === '+12025550100'), JSON.stringify(r.body));
r = await org('a', 'POST', { op: 'connect', accountSid: OWN_SID, authToken: 'rotatedtoken00000000000000000000' });
check('connecting the same account again with its new token keeps it as it was, with the new token',
  r.statusCode === 200 && db.accounts.length === 1 && unseal(db.accounts[0].auth_token) === 'rotatedtoken00000000000000000000');

console.log(failed ? `\n${failed} FAILURE(S)` : '\nall green');
process.exit(failed ? 1 : 0);

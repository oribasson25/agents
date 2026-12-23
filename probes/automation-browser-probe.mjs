/**
 * The Browser step: its rules, the step wired to the function that holds
 * Chromium, and — when Chrome is on this machine — a real headless browser
 * signing in to a stand-in site, reading it, and never reaching inside.
 *
 *   node --import ./probes/stub-db.mjs probes/automation-browser-probe.mjs
 *
 * The "internet" is a stand-in transport (api/_netGuard.js) answering for a
 * public address; "inside" is a real server on 127.0.0.1 that must never be
 * reached.
 */
process.env.JWT_SECRET = 'browser-probe-secret';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';

const ROOT = new URL('..', import.meta.url).pathname.replace(/\/$/, '');
const { internalSecret } = await import(`${ROOT}/api/_auth.js`);
const { checkAutomation, BROWSER_LIMITS } = await import(`${ROOT}/api/_automationSpec.js`);
const { changesTheWorld } = await import(`${ROOT}/api/_automationEngine.js`);
const { CONNECTED_RUNNERS } = await import(`${ROOT}/api/_automationConnected.js`);
const { onwardPage, browserArgs } = await import(`${ROOT}/api/_browserGuard.js`);
const { netGuardTesting } = await import(`${ROOT}/api/_netGuard.js`);

let passed = 0, skipped = 0;
const check = async (name, fn) => {
  try { await fn(); passed++; }
  catch (err) { console.error(`✗ ${name}\n  ${err.stack || err.message}`); process.exitCode = 1; }
};
const rejects = async (promise, words) => {
  try { await promise; } catch (err) { assert.match(err.message, words); return err; }
  assert.fail(`should have failed with ${words}`);
};

/* ─────────────────── the step's rules ─────────────────── */

const def = (config) => ({
  name: 'x', trigger: { type: 'manual' },
  steps: [{ id: 'b', type: 'browser', name: '', config: { url: 'https://portal.example.com/login', timeout: 60, actions: [
    { do: 'fill', selector: '#user', value: '{{vars.USER}}' },
    { do: 'fill', selector: '#pass', value: '{{secrets.PASS}}' },
    { do: 'click', selector: 'text=Sign in' },
    { do: 'read', selector: '.balance', name: 'balance' },
  ], ...config } }],
  edges: [{ from: 'trigger', to: 'b', port: 'out' }],
});
const problems = (config) => checkAutomation(def(config)).errors.join(' | ');

await check('a complete Browser step is valid', () => assert.equal(problems({}), ''));

await check('it needs an http(s) address to start on', () => {
  assert.match(problems({ url: '' }), /needs the address to open first/);
  assert.match(problems({ url: 'ftp://x' }), /starts with https:\/\//);
  assert.equal(problems({ url: '{{trigger.link}}' }), '', 'a reference is checked when it runs');
});

await check('each action says what it needs', () => {
  assert.match(problems({ actions: [{ do: 'hover', selector: 'x' }] }), /"hover" is not one of/);
  assert.match(problems({ actions: [{ do: 'click' }] }), /action 1 \(click\) needs the element/);
  assert.match(problems({ actions: [{ do: 'fill', selector: '#a' }] }), /needs the value/);
  assert.match(problems({ actions: [{ do: 'goto' }] }), /goto\) needs the address/);
  assert.match(problems({ actions: [{ do: 'press' }] }), /needs the key/);
  assert.match(problems({ actions: [{ do: 'wait' }] }), /waits for an element, or for some seconds/);
  assert.match(problems({ actions: [{ do: 'wait', seconds: 31 }] }), /at most 30 seconds/);
  assert.match(problems({ actions: [{ do: 'read', selector: 'x' }] }), /needs a simple name/);
  assert.match(problems({ actions: [{ do: 'read', selector: 'x', name: 'a' }, { do: 'screenshot', name: 'a' }] }), /two actions give "a"/);
});

await check('the number of actions and the time are bounded', () => {
  assert.match(problems({ actions: Array.from({ length: 51 }, () => ({ do: 'wait', seconds: 1 })) }), /at most 50 actions/);
  assert.match(problems({ timeout: 2 }), /5 to 120 seconds/);
  assert.match(problems({ timeout: 121 }), /5 to 120 seconds/);
});

await check('reading only is safe to run again; filling or clicking is guarded', () => {
  const d = def({});
  const reading = { ...d.steps[0], config: { url: 'https://x.example', actions: [{ do: 'wait', seconds: 1 }, { do: 'read', selector: 'h1', name: 'h' }, { do: 'screenshot', name: 's' }] } };
  assert.equal(changesTheWorld(reading, d), false);
  assert.equal(changesTheWorld(d.steps[0], d), true);
});

await check('the page that sends a navigation on cannot be broken out of', () => {
  const html = onwardPage('https://x.example/a?b="c"&d=</script><script>alert(1)</script>');
  assert.ok(!/<\/script><script>alert/.test(html), html);
  assert.ok(html.includes('content="0;url=https://x.example/a?b=&quot;c&quot;&amp;d=&lt;/script&gt;'), html);
  assert.ok(html.includes('name="x-onward"'));
});

/* ─────────────────── the step and the function that runs it ─────────────────── */

await check('the step asks the browser function with the internal secret, the address and the actions', async () => {
  const asked = [];
  const fetch = async (url, init) => { asked.push({ url, secret: init.headers['X-Internal-Secret'], body: JSON.parse(init.body) });
    return { status: 200, json: async () => ({ url: 'https://portal.example.com/home', title: 'Home', text: 'hi', data: { balance: '12' }, actions: [{ do: 'click', ms: 5 }] }) }; };
  const { output, port } = await CONNECTED_RUNNERS.browser({ url: ' https://portal.example.com/login ', actions: [{ do: 'click', selector: 'a' }], timeout: 400 }, { baseUrl: 'https://app.test/', fetch });
  assert.equal(port, 'out');
  assert.equal(asked[0].url, 'https://app.test/api/automation-browser');
  assert.equal(asked[0].secret, internalSecret());
  assert.deepEqual(asked[0].body, { url: 'https://portal.example.com/login', actions: [{ do: 'click', selector: 'a' }], timeoutSeconds: BROWSER_LIMITS.timeoutSeconds });
  assert.equal(output.data.balance, '12');
});

await check('a failed action fails the step in its words, with what was read before it', async () => {
  const fetch = async () => ({ status: 200, json: async () => ({ error: 'action 3 (click text=Sign in) could not find "text=Sign in" on the page within 30 seconds', output: { data: { a: 1 } } }) });
  const err = await rejects(CONNECTED_RUNNERS.browser({ url: 'https://x.example', actions: [] }, { baseUrl: 'https://app.test', fetch }), /action 3 \(click text=Sign in\) could not find/);
  assert.deepEqual(err.output, { data: { a: 1 } });
});

await check('the browser function answers only an internal call', async () => {
  const { default: handler } = await import(`${ROOT}/api/automation-browser.js`);
  const call = async (method, headers = {}) => {
    const res = { statusCode: 200, status(c) { this.statusCode = c; return this; }, json(v) { this.payload = v; return this; }, end() { return this; } };
    await handler({ method, headers, body: { url: 'https://x.example' } }, res);
    return res;
  };
  assert.equal((await call('POST')).statusCode, 401);
  assert.equal((await call('POST', { 'x-internal-secret': 'guess' })).statusCode, 401);
  assert.equal((await call('GET', { 'x-internal-secret': internalSecret() })).statusCode, 405);
  const inside = await call('POST', { 'x-internal-secret': internalSecret() });
  assert.equal(inside.statusCode, 200);
});

await check('Chromium is loaded by the browser files alone', () => {
  const files = fs.readdirSync(`${ROOT}/api`, { recursive: true }).filter(f => /\.(m?js)$/.test(f)).map(String);
  const loads = files.filter(f => /['"]@sparticuz\/chromium['"]|['"]playwright-core['"]/.test(fs.readFileSync(`${ROOT}/api/${f}`, 'utf8'))).sort();
  assert.deepEqual(loads, ['_browserRun.js', '_docPdf.js', 'scrape_browser.js'], 'the PDF printer (api/_docPdf.js) is the document function\'s own');
  const users = files.filter(f => /(from|import\()\s*['"]\.\/_browserRun\.js['"]/.test(fs.readFileSync(`${ROOT}/api/${f}`, 'utf8')));
  assert.deepEqual(users, ['automation-browser.js']);
  const vercel = JSON.parse(fs.readFileSync(`${ROOT}/vercel.json`, 'utf8'));
  assert.ok(vercel.functions['api/automation-browser.js'].maxDuration >= BROWSER_LIMITS.timeoutSeconds + 20);
});

await check('Chromium keeps the same-origin rule, and has a Hebrew font beside it', () => {
  const args = browserArgs(['--no-sandbox', '--disable-web-security', '--allow-running-insecure-content', '--disable-web-security-x', '--headless']);
  assert.deepEqual(args, ['--no-sandbox', '--disable-web-security-x', '--headless']);
  assert.ok(fs.statSync(`${ROOT}/fonts/Heebo.ttf`).size > 50000);
  /* Vercel builds api/ as CommonJS: import.meta there stops the function from loading at all. */
  const files = fs.readdirSync(`${ROOT}/api`, { recursive: true }).filter((f) => /\.js$/.test(f)).map(String);
  assert.deepEqual(files.filter((f) => /\bimport\.meta\b/.test(fs.readFileSync(`${ROOT}/api/${f}`, 'utf8').replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, ''))), [], 'no import.meta in api/');
  assert.match(fs.readFileSync(`${ROOT}/api/_browserGuard.js`, 'utf8'), /join\(process\.cwd\(\), 'fonts', 'Heebo\.ttf'\)/);
  assert.ok(fs.existsSync(`${ROOT}/fonts/OFL.txt`), 'the font\'s licence goes with it');
  const vercel = JSON.parse(fs.readFileSync(`${ROOT}/vercel.json`, 'utf8'));
  for (const f of ['api/automation-browser.js', 'api/scrape_browser.js']) assert.equal(vercel.functions[f].includeFiles, 'fonts/**', f);
  for (const f of ['_browserRun.js', 'scrape_browser.js']) {
    const src = fs.readFileSync(`${ROOT}/api/${f}`, 'utf8');
    assert.match(src, /browserArgs\(chromium\.args\)/, f);
    assert.match(src, /await addFonts\(\)/, f);
  }
});

/* ─────────────────── a real browser ─────────────────── */

const CHROME = process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
if (!fs.existsSync(CHROME)) {
  skipped++;
  console.log('– the real-browser checks are skipped: no Chrome at', CHROME, '(set CHROME_PATH)');
} else {
  const { chromium } = await import('playwright-core');
  const { runBrowser } = await import(`${ROOT}/api/_browserRun.js`);
  const launch = () => chromium.launch({ executablePath: CHROME });

  const reached = [];
  const upgrades = [];
  const inside = http.createServer((q, s) => { reached.push(q.url); s.end('INSIDE'); });
  inside.on('upgrade', (q, sock) => { upgrades.push(q.url); sock.destroy(); });
  await new Promise(r => inside.listen(0, '127.0.0.1', r));
  const INSIDE_AT = `http://127.0.0.1:${inside.address().port}`;
  const SITE = 'http://93.184.216.34';

  const page = (b) => new Response(`<!doctype html><html><head><title>Portal</title></head><body>${b}</body></html>`, { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' } });
  netGuardTesting.transport = async (url, init) => {
    const u = new URL(url);
    const cookie = (init.headers && init.headers.cookie) || '';
    if (u.pathname === '/login' && init.method === 'GET') return page('<form method=post action="/login"><input id=user name=user><input id=pass name=pass type=password><select id=branch name=branch><option value=tlv>תל אביב</option><option value=hfa>חיפה</option></select><label><input id=keep name=keep type=checkbox>keep</label><button type=submit>כניסה</button></form>');
    if (u.pathname === '/login' && init.method === 'POST') {
      const form = new URLSearchParams(Buffer.from(init.body || '').toString());
      if (form.get('user') === 'dana' && form.get('pass') === 'pw-9' && form.get('branch') === 'hfa' && form.get('keep') === 'on') {
        return new Response('', { status: 302, headers: { location: '/orders', 'set-cookie': 'sid=s1; Path=/; HttpOnly' } });
      }
      return page(`<p id=err>wrong: ${form.toString()}</p>`);
    }
    if (u.pathname === '/orders') {
      if (!/sid=s1/.test(cookie)) return new Response('', { status: 302, headers: { location: '/login' } });
      return page('<h1>הזמנות</h1><span class=balance>1,250 ₪</span><input id=ref value="R-77"><a class=doc href="/doc/1">a</a><a class=doc href="/doc/2">b</a>'
        + '<table id=t><thead><tr><th>מספר</th><th>סטטוס</th></tr></thead><tbody><tr><td>1001</td><td>נשלח</td></tr><tr><td>1002</td><td>בטיפול</td></tr></tbody></table>'
        + '<a id=out href="/to-inside">x</a><a id=pop href="/popup" target=_blank>p</a>');
    }
    if (u.pathname === '/popup') return page('<p id=in-popup>opened in a new tab</p>');
    if (u.pathname === '/to-inside') return new Response('', { status: 302, headers: { location: `${INSIDE_AT}/secret` } });
    if (u.pathname === '/pixel') return new Response('', { status: 302, headers: { location: `${INSIDE_AT}/pixel` } });
    if (u.pathname === '/sneaky') return page(`<script>fetch(${JSON.stringify(`${INSIDE_AT}/fetch`)}).catch(()=>{}); try { new WebSocket(${JSON.stringify(INSIDE_AT.replace('http', 'ws'))}) } catch (e) {}</script><p>hi</p>`);
    if (u.pathname === '/img') return page('<img src="/pixel"><p>hi</p>');
    return new Response('nope', { status: 404 });
  };

  const signIn = [
    { do: 'fill', selector: '#user', value: 'dana' },
    { do: 'fill', selector: '#pass', value: 'pw-9' },
    { do: 'select', selector: '#branch', value: 'חיפה' },
    { do: 'check', selector: '#keep', value: true },
    { do: 'click', selector: 'text=כניסה' },
    { do: 'wait', selector: '.balance' },
  ];

  await check('a real browser signs in, the session holds past the redirect, and it reads text, values, lists, a table and a screenshot', async () => {
    const out = await runBrowser({ url: `${SITE}/login`, launch, timeoutSeconds: 40, actions: [
      ...signIn,
      { do: 'read', selector: '.balance', name: 'balance' },
      { do: 'read', selector: '#ref', name: 'ref' },
      { do: 'read', selector: 'a.doc', name: 'links', all: true, attr: 'href' },
      { do: 'read_table', selector: '#t', name: 'orders' },
      { do: 'screenshot', name: 'shot' },
    ] });
    assert.match(out.url, /\/orders$/);
    assert.equal(out.title, 'Portal');
    assert.equal(out.data.balance, '1,250 ₪');
    assert.equal(out.data.ref, 'R-77', 'an input gives its value');
    assert.deepEqual(out.data.links, ['/doc/1', '/doc/2']);
    assert.deepEqual(out.data.orders, { columns: ['מספר', 'סטטוס'], rows: [{ 'מספר': '1001', 'סטטוס': 'נשלח' }, { 'מספר': '1002', 'סטטוס': 'בטיפול' }] });
    assert.equal(out.data.shot.mime, 'image/jpeg');
    assert.ok(Buffer.from(out.data.shot.data, 'base64').subarray(0, 2).equals(Buffer.from([0xff, 0xd8])), 'a JPEG');
    assert.match(out.text, /הזמנות/);
    assert.equal(out.actions.length, 11);
  });

  await check('a link that opens a new tab is followed there', async () => {
    const out = await runBrowser({ url: `${SITE}/login`, launch, timeoutSeconds: 40, actions: [...signIn, { do: 'click', selector: '#pop' }, { do: 'read', selector: '#in-popup', name: 'p' }] });
    assert.equal(out.data.p, 'opened in a new tab');
  });

  await check('a redirect into the platform\'s network is refused, and the address inside is never reached', async () => {
    await rejects(runBrowser({ url: `${SITE}/login`, launch, timeoutSeconds: 40, actions: [...signIn, { do: 'click', selector: '#out' }] }), /inside the platform's network/);
    await rejects(runBrowser({ url: `${SITE}/to-inside`, launch, timeoutSeconds: 20 }), /inside the platform's network/);
    await rejects(runBrowser({ url: `${SITE}/img`, launch, timeoutSeconds: 20 }), /inside the platform's network/);
    await rejects(runBrowser({ url: `${INSIDE_AT}/direct`, launch, timeoutSeconds: 20 }), /inside the platform's network/);
    assert.deepEqual(reached, []);
  });

  await check('a page\'s own fetch or WebSocket to an address inside goes nowhere', async () => {
    await rejects(runBrowser({ url: `${SITE}/sneaky`, launch, timeoutSeconds: 20, actions: [{ do: 'wait', seconds: 1 }] }), /inside the platform's network/);
    assert.deepEqual(reached, []);
    assert.deepEqual(upgrades, []);
  });

  await check('an action that does not work fails naming it, with what was read before', async () => {
    const t0 = Date.now();
    const err = await rejects(runBrowser({ url: `${SITE}/login`, launch, timeoutSeconds: 15, actions: [
      { do: 'read', selector: '#user', name: 'before' }, { do: 'click', selector: '#missing' }] }), /action 2 \(click #missing\) could not find "#missing"/);
    assert.deepEqual(err.output.data, { before: '' });
    /* A missing element is waited for once, within the step's own time. */
    assert.ok(Date.now() - t0 < 20000, `took ${Date.now() - t0} ms`);
    await rejects(runBrowser({ url: `${SITE}/login`, launch, timeoutSeconds: 15, actions: [{ do: 'select', selector: '#branch', value: 'ירושלים' }] }), /the list "#branch" has no option "ירושלים"/);
  });

  netGuardTesting.transport = null;
  inside.close();
}

console.log(`${process.exitCode ? '✗' : '✓'} Browser step: ${passed} passed${skipped ? `, real browser skipped` : ''}`);
process.exit(process.exitCode || 0);

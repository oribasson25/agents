/**
 * Accessibility (IS 5568 / WCAG 2.1 AA): the shared menu (a11y/a11y.js), the
 * statement (accessibility.html), the public pages that carry the menu, the
 * app's colours, keyboard and dialogs, the chat widget and its snippet, the
 * video-call page, the default app and the apps guide.
 *
 * Static checks always run. The menu's behaviour is checked in a real Chrome
 * when one is found (CHROME_PATH, or the usual macOS place); without one those
 * checks are skipped and say so.
 *
 *   node --import ./probes/stub-db.mjs probes/a11y-probe.mjs
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const ROOT = new URL('..', import.meta.url).pathname;
const read = (f) => fs.readFileSync(ROOT + f, 'utf8');

let passed = 0;
const check = async (name, fn) => {
  try { await fn(); passed++; } catch (err) { console.error(`✗ ${name}\n  ${err.stack || err.message}`); process.exitCode = 1; }
};

const { contrast, readablePair } = await import('../api/_contrast.js');

/* ── the menu script ── */
const A11Y = read('a11y/a11y.js');
await check('a11y.js parses as a plain browser script', () => { new vm.Script(A11Y, { filename: 'a11y.js' }); });
await check('a11y.js: the sizes, the switches, the key it keeps them under, its API', () => {
  assert.match(A11Y, /SIZES\s*=\s*\[1,\s*1\.25,\s*1\.5,\s*2\]/);
  for (const k of ['contrast', 'links', 'font', 'motion', 'focus', 'cursor']) assert.ok(A11Y.includes(`'${k}'`), k);
  assert.ok(A11Y.includes("'8legs_a11y'"));
  for (const k of ['open:', 'close:', 'still:', 'on:', 'state:', 'dialogs:']) assert.ok(A11Y.includes(k), k);
  assert.match(A11Y, /prefers-reduced-motion/);
  assert.match(A11Y, /prefers-contrast: more/);
});
await check('a11y.js: both languages say the same things', () => {
  const block = (lang) => A11Y.slice(A11Y.indexOf(`${lang}: {`), A11Y.indexOf('}', A11Y.indexOf(`${lang}: {`)));
  const keys = (b) => [...b.matchAll(/(\w+):\s*'/g)].map((m) => m[1]).sort();
  assert.deepEqual(keys(block('he')), keys(block('en')));
  assert.ok(block('he').includes('הצהרת נגישות'));
});

/* ── the statement ── */
const STATEMENT = read('accessibility.html');
await check('the statement: the standard, the level, what is not accessible yet, a date, how to reach us, in both languages', () => {
  assert.match(STATEMENT, /5568/);
  assert.match(STATEMENT, /WCAG 2\.1/);
  assert.match(STATEMENT, /AA/);
  assert.match(STATEMENT, /mailto:/);
  assert.match(STATEMENT, /2026/);
  assert.match(STATEMENT, /הצהרת נגישות/);
  assert.match(STATEMENT, /Accessibility statement/);
  assert.match(STATEMENT, /<script src="\/a11y\/a11y\.js"><\/script>/);
});
await check('vercel.json serves /accessibility, with the same headers as privacy and terms', () => {
  const v = JSON.parse(read('vercel.json'));
  assert.ok((v.rewrites || []).some((r) => r.source === '/accessibility' && r.destination === '/accessibility.html'));
  assert.ok((v.headers || []).some((h) => /accessibility/.test(h.source) && /privacy/.test(h.source)));
});

/* ── the public pages ── */
for (const f of ['landing/index.html', 'mobile/index.html', 'privacy.html', 'terms.html']) {
  await check(`${f}: the menu in <head>, a button that opens it, a link to the statement, <main>, a language`, () => {
    const s = read(f);
    const head = s.slice(0, s.indexOf('</head>'));
    assert.match(head, /<script src="\/a11y\/a11y\.js"><\/script>/);
    assert.match(s, /<html[^>]* lang="/);
    assert.match(s, /data-a11y-open/);
    assert.match(s, /href="\/accessibility/);
    assert.match(s, /<main[\s>]/);
    /* main:focus is the skip link's landing place (tabindex -1), not a control. */
    assert.ok(!/(?<!main):focus\s*\{\s*outline:\s*(none|0)/.test(s), 'no focus outline is taken away');
  });
}
for (const f of ['landing/index.html', 'mobile/index.html']) {
  await check(`${f}: text sizes follow the menu, and every video that plays by itself can be paused`, () => {
    const s = read(f);
    assert.ok((s.match(/var\(--a11y-fs, 1\)/g) || []).length > 40);
    assert.match(s, /vid-toggle/);
    assert.match(s, /data-user-paused/);
  });
}

/* ── the app ── */
const APP = read('agentforge.html');
const tokens = (sel) => {
  const at = APP.indexOf(sel);
  const block = APP.slice(at, APP.indexOf('}', at));
  return Object.fromEntries([...block.matchAll(/--([\w-]+):\s*(#[0-9a-fA-F]{6})/g)].map((m) => [m[1], m[2].toLowerCase()]));
};
const light = tokens(':root {\n      color-scheme: light;');
const dark = tokens(':root[data-theme="dark"] {');
await check('the app: the menu in <head>, the page says its language, dialogs adopted, an Accessibility item and setting', () => {
  const head = APP.slice(0, APP.indexOf('</head>'));
  assert.match(head, /<script src="\/a11y\/a11y\.js"><\/script>/);
  assert.match(APP, /document\.documentElement\.setAttribute\('lang', UI_LANG\)/);
  assert.match(APP, /window\.A11Y\.dialogs\('\.m-dialog'\)/);
  assert.match(APP, /a11y:\s*\{ label: L\('Accessibility', 'נגישות'\)/);
  assert.match(APP, /\{navItem\('a11y'\)\}/);
  assert.match(APP, /data-a11y-setting/);
  assert.match(APP, /--ui-zoom: calc\(0\.72 \* var\(--a11y-fs, 1\)\)/);
  assert.match(APP, /\/accessibility\?lang=he/);
  /* A skip link and a main region, in the wide layout and the narrow one. */
  assert.equal((APP.match(/<a href="#app-main" className="a11y-skip"/g) || []).length, 2);
  assert.equal((APP.match(/id="app-main" role="main" tabIndex=\{-1\}/g) || []).length, 2);
});
await check('the app: text colours stand 4.5:1 on its light surfaces', () => {
  assert.ok(light['text-muted'] && light['bg-card'], 'tokens found');
  const surfaces = { card: light['bg-card'], panel: light['bg-panel'], sidebar: light['bg-sidebar'], input: light['bg-input'] };
  for (const t of ['text', 'text-2', 'text-muted', 'primary-text', 'success', 'warning', 'danger', 'teal', 'violet']) {
    for (const [n, bg] of Object.entries(surfaces)) {
      const c = contrast(light[t], bg);
      assert.ok(c >= 4.5, `--${t} ${light[t]} on ${n} ${bg}: ${c.toFixed(2)}`);
    }
  }
});
await check('the app: text colours stand 4.5:1 on its dark surfaces', () => {
  const surfaces = { card: dark['bg-card'], panel: dark['bg-panel'], sidebar: dark['bg-sidebar'] };
  for (const t of ['text', 'text-2', 'text-muted', 'primary-text']) {
    for (const [n, bg] of Object.entries(surfaces)) {
      if (!dark[t] || !bg) continue;
      const c = contrast(dark[t], bg);
      assert.ok(c >= 4.5, `dark --${t} ${dark[t]} on ${n} ${bg}: ${c.toFixed(2)}`);
    }
  }
});
await check('the app: the focus ring stands 3:1 (WCAG 1.4.11) in both themes, and every focusable shows it', () => {
  assert.ok(contrast(light['focus-ring'], light['bg-card']) >= 3, 'light');
  assert.ok(contrast(dark['focus-ring'], dark['bg-card']) >= 3, 'dark');
  assert.match(APP, /:where\(a\[href\], button, summary, select, \[role="button"\]/);
});
await check('the app: no clickable <div>/<tr> without a way in from the keyboard', () => {
  /* Each clickable row or card goes through pressable(), or has its own
     tabIndex and key handler, or is a backdrop or a drag surface. */
  const bad = [];
  const lines = APP.split('\n');
  lines.forEach((ln, i) => {
    const m = ln.match(/<(div|tr|span|li)\b[^>]*\sonClick=\{/);
    if (!m) return;
    const near = lines.slice(Math.max(0, i - 2), i + 6).join('\n');
    if (/tabIndex|pressable|role="button"|stopPropagation|onClose|onCancel|setOpen\(false\)|aria-hidden|data-backdrop|onMouseDown|backdrop/i.test(near)) return;
    bad.push(`${i + 1}: ${ln.trim().slice(0, 100)}`);
  });
  /* The two that remain are known: the timeline scrubber (its rows seek too)
     and the full-screen slideshow (the arrow keys move it). */
  assert.ok(bad.length <= 2, `${bad.length} clickable elements with no keyboard way in:\n  ${bad.slice(0, 40).join('\n  ')}`);
});
await check('the app: cards are opened from their title (a card holds buttons, and a button may not)', () => {
  assert.equal((APP.match(/data-card-open/g) || []).length >= 3, true);
  assert.ok(!/className=\{`item-card [^`]*`\}[^>]*\n\s*role="button"/.test(APP));
});

/* ── the chat widget ── */
await check('readablePair: the customer\'s colours when they read, white or ink when not, a darker background as a last resort', () => {
  assert.deepEqual(readablePair('#1d4ed8', '#ffffff'), { bg: '#1d4ed8', fg: '#ffffff' });
  assert.equal(readablePair('#ffd400', '#ffffff').bg, '#ffd400');
  assert.ok(contrast(readablePair('#ffd400', '#ffffff').fg, '#ffd400') >= 4.5);
  let seed = 7;
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const hex = () => '#' + [0, 0, 0].map(() => Math.floor(rnd() * 256).toString(16).padStart(2, '0')).join('');
  for (let i = 0; i < 500; i++) {
    const p = readablePair(hex(), hex());
    assert.ok(contrast(p.bg, p.fg) >= 4.5, JSON.stringify(p));
  }
});
await check('the widget page: language, a named log, a status line, a labelled field, colours that read', async () => {
  globalThis.__db = () => [{ data: { name: 'Front desk', openingMessage: 'שלום, איך אפשר לעזור?', widget: { accent: '#ffd400', titleColor: '#ffffff' } } }];
  const mod = await import('../api/widget/[agentId].js');
  const res = { h: {}, code: 200, setHeader(k, v) { this.h[k] = v; }, status(c) { this.code = c; return this; }, send(b) { this.body = b; }, end() {} };
  await mod.default({ method: 'GET', query: { agentId: 'a1' } }, res);
  const html = res.body || '';
  assert.equal(res.code, 200);
  assert.match(html, /<html lang="he"/);
  assert.match(html, /role="log"/);
  assert.match(html, /aria-live="polite"/);
  assert.match(html, /role="status"/);
  assert.match(html, /<label[^>]+for="inp"/);
  assert.match(html, /:focus-visible/);
  delete globalThis.__db;
});
await check('the widget snippet: the button says what it does and whether the chat is open; the iframe has a title', async () => {
  const src = read('api/_mcpTools.js');
  assert.match(src, /aria-expanded="false" aria-controls="_agentpanel"/);
  assert.match(src, /setAttribute\('aria-expanded','true'\)/);
  assert.match(src, /<iframe src="\$\{url\}" title="\$\{chatTitle\}"/);
  assert.match(src, /title="Video call"/);
  assert.match(APP, /aria-expanded="false" aria-controls="_agentpanel"/);
});
await check('the meeting page: <main>, status lines read aloud, a visible focus, a language, named controls', async () => {
  const { meetingPage, noMeetingPage } = await import('../api/_meetingPage.js');
  for (const lang of ['en', 'he']) {
    const html = meetingPage({ code: 'abc-defg-hjk', meeting: { title: 'Sync', status: 'scheduled', settings: {}, maxPeople: 8 }, lang, nonce: 'n' });
    assert.match(html, new RegExp(`<html lang="${lang}"`));
    assert.match(html, /<main[\s>]/);
    assert.match(html, /id="waitText"[^>]*role="status"/);
    assert.match(html, /id="doorMsg"[^>]*role="status"/);
    assert.match(html, /:focus-visible/);
    for (const b of html.match(/<button class="ctl"[^>]*>/g) || []) assert.match(b, /aria-label="[^"]+"/, b);
  }
  assert.match(noMeetingPage('he'), /<main/);
});
await check('the video-call page: a status line read aloud, <main>, a visible focus, a start button that reads', async () => {
  const { videoPage } = await import('../api/_videoPage.js');
  const html = videoPage({ agentId: 'a1', setup: { base: { name: 'Front desk', openingMessage: 'Hi' }, video: { enabled: true, camera: true, screen: false }, settings: { language: 'en' }, opening: 'Hi' }, query: { accent: '#ffd400' }, nonce: 'n' });
  assert.match(html, /id="statusText"[^>]*role="status"|role="status"[^>]*id="statusText"/);
  assert.match(html, /<main/);
  assert.match(html, /:focus-visible/);
});

/* ── apps ── */
await check('the default app: lang, a labelled field, replies read aloud once, pressed tabs, a visible focus', async () => {
  const { defaultAppFiles } = await import('../api/_defaultApp.js');
  const f = defaultAppFiles();
  assert.match(f['index.html'], /<label for="input"/);
  assert.match(f['index.html'], /role="status"/);
  assert.match(f['app.js'], /document\.documentElement\.lang = /);
  assert.match(f['app.js'], /aria-pressed/);
  assert.ok(!/role', 'tab'/.test(f['app.js']));
  assert.match(f['style.css'], /:focus-visible/);
  const muted = f['style.css'].match(/--muted: (#[0-9a-f]{6})/)[1];
  assert.ok(contrast(muted, '#f7f7f5') >= 4.5, muted);
});
await check('the apps guide asks for accessible pages', async () => {
  const { AGENTS_MD } = await import('../api/_appFiles.js');
  assert.match(AGENTS_MD, /## Accessible to everyone/);
  assert.match(read('api/_mcpGuide.js'), /IS 5568/);
});

/* ── the manual ── */
await check('the manual: Settings has the accessibility job', async () => {
  const s = (await import('../manual/sections/settings.js')).default;
  assert.ok(s.tasks.some((t) => t.id === 'accessibility'));
});

/* ── a real Chrome: the menu and the dialogs at work ── */
const CHROME = process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
if (!fs.existsSync(CHROME)) {
  console.log('– the real-browser checks are skipped: no Chrome at', CHROME, '(set CHROME_PATH)');
} else {
  const { chromium } = await import('playwright-core');
  const browser = await chromium.launch({ executablePath: CHROME });
  const page_ = (lang, prefs) => `<!doctype html><html lang="${lang}"><head><meta charset="utf-8"><script>${prefs ? `localStorage.setItem('8legs_a11y', ${JSON.stringify(JSON.stringify(prefs))});` : ''}</script><script src="/a11y/a11y.js"></script></head>
    <body><button id="opener" data-a11y-open>Accessibility</button><a href="#x">a link</a>
    <div id="back"><div class="m-dialog"><h2>Delete the table?</h2><button id="b1">Cancel</button><button id="b2">Delete</button></div></div></body></html>`;
  const open = async (lang, prefs, opts = {}) => {
    const ctx = await browser.newContext({ reducedMotion: opts.reducedMotion || 'no-preference' });
    await ctx.route('https://a11y.test/**', (route) => {
      const p = new URL(route.request().url()).pathname;
      if (p === '/a11y/a11y.js') return route.fulfill({ status: 200, contentType: 'text/javascript; charset=utf-8', body: A11Y });
      return route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: page_(lang, prefs) });
    });
    const page = await ctx.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.goto('https://a11y.test/');
    return { page, ctx, errors };
  };

  await check('real Chrome: saved choices are on <html> before the page draws', async () => {
    const { page, ctx, errors } = await open('en', { text: 3, contrast: true, motion: true });
    const a = await page.evaluate(() => ({
      text: document.documentElement.getAttribute('data-a11y-text'),
      contrast: document.documentElement.hasAttribute('data-a11y-contrast'),
      fs: getComputedStyle(document.documentElement).getPropertyValue('--a11y-fs').trim(),
      still: window.A11Y.still(),
    }));
    assert.equal(a.text, '3');
    assert.equal(a.contrast, true);
    assert.equal(a.fs, '2');
    assert.equal(a.still, true);
    assert.deepEqual(errors, []);
    await ctx.close();
  });
  await check('real Chrome: the device asking for less motion counts until the visitor chooses', async () => {
    const { page, ctx } = await open('en', null, { reducedMotion: 'reduce' });
    assert.equal(await page.evaluate(() => window.A11Y.still()), true);
    await ctx.close();
  });
  await check('real Chrome: the menu opens from any [data-a11y-open], takes focus, switches, remembers, closes on Escape and gives focus back', async () => {
    const { page, ctx, errors } = await open('he');
    await page.focus('#opener');
    await page.keyboard.press('Enter');
    await page.waitForTimeout(100);
    const shown = await page.evaluate(() => {
      const d = document.querySelector('dialog.a11y-panel');
      return { open: !!(d && d.open), label: d && (d.getAttribute('aria-label') || (d.querySelector('h2') || {}).textContent), inside: !!(d && d.contains(document.activeElement)) };
    });
    assert.equal(shown.open, true);
    assert.match(shown.label || '', /נגישות/);
    assert.equal(shown.inside, true);
    await page.locator('dialog.a11y-panel .a11y-row').first().click();
    const after = await page.evaluate(() => ({ html: document.documentElement.getAttributeNames().filter((n) => n.startsWith('data-a11y-')), saved: localStorage.getItem('8legs_a11y') }));
    assert.ok(after.html.length >= 1, 'a switch sets an attribute');
    assert.ok(after.saved && after.saved !== '{}', 'and is remembered');
    await page.keyboard.press('Escape');
    await page.waitForTimeout(100);
    assert.equal(await page.evaluate(() => !!document.querySelector('dialog.a11y-panel[open]')), false);
    assert.equal(await page.evaluate(() => document.activeElement.id), 'opener');
    assert.deepEqual(errors, []);
    await ctx.close();
  });
  await check('real Chrome: A11Y.dialogs() names a dialog, moves focus in, keeps Tab in, closes on Escape as a click outside does, gives focus back', async () => {
    const { page, ctx, errors } = await open('en');
    await page.evaluate(() => {
      window.__closed = 0;
      document.getElementById('back').addEventListener('click', (e) => { if (e.target.id === 'back') { window.__closed++; e.target.remove(); } });
      document.getElementById('opener').focus();
      const back = document.getElementById('back');
      back.remove();
      window.__back = back;
    });
    await page.evaluate(() => { window.A11Y.dialogs('.m-dialog'); document.body.appendChild(window.__back); });
    await page.waitForTimeout(120);
    const d = await page.evaluate(() => { const el = document.querySelector('.m-dialog'); return { role: el.getAttribute('role'), modal: el.getAttribute('aria-modal'), label: el.getAttribute('aria-label'), focus: document.activeElement.id }; });
    assert.deepEqual(d, { role: 'dialog', modal: 'true', label: 'Delete the table?', focus: 'b1' });
    await page.keyboard.press('Tab');
    await page.keyboard.press('Tab');
    assert.equal(await page.evaluate(() => document.activeElement.id), 'b1', 'Tab wraps inside');
    await page.keyboard.press('Shift+Tab');
    assert.equal(await page.evaluate(() => document.activeElement.id), 'b2', 'Shift+Tab wraps inside');
    await page.keyboard.press('Escape');
    await page.waitForTimeout(80);
    assert.equal(await page.evaluate(() => window.__closed), 1);
    assert.equal(await page.evaluate(() => document.activeElement.id), 'opener');
    assert.deepEqual(errors, []);
    await ctx.close();
  });
  await browser.close();
}

console.log(`\n${process.exitCode ? 'FAILED' : 'all good'} — ${passed} checks passed`);

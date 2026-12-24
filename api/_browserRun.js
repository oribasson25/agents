/**
 * An automation's Browser step: a headless browser opens a site and does what
 * the step lists, one action after another — sign in, fill a form, click,
 * wait, read text or a table, take a screenshot.
 *
 * Imported by api/automation-browser.js alone, so Chromium is bundled with
 * that one function. Every request the browser makes goes through the guard
 * (api/_browserGuard.js): public addresses only, pinned, redirects included.
 *
 *   runBrowser({ url, actions, timeoutSeconds })
 *     → { url, title, text, data: { name: value }, actions: [{ do, ms }] }
 *
 * A read gives text (or an attribute, or an input's value); `all` gives every
 * match. read_table gives a table's rows as objects by its headings. A
 * screenshot is a file, { name, mime, data } in base64, that an email step
 * can attach.
 */
import { checkPublicUrl } from './_netGuard.js';
import { makeGate, guard, settle, INSIDE, browserArgs, addFonts } from './_browserGuard.js';
import { BROWSER_LIMITS, BROWSER_ACTIONS } from './_automationSpec.js';

const fail = (message, extra = {}) => Object.assign(new Error(message), extra);

async function launchChromium() {
  const chromium = (await import('@sparticuz/chromium')).default;
  const { chromium: playwright } = await import('playwright-core');
  const executablePath = await chromium.executablePath();
  await addFonts();
  return playwright.launch({ args: browserArgs(chromium.args), executablePath, headless: chromium.headless });
}

/** Playwright's error, as one sentence a person can act on. */
function plain(err, a, ms) {
  const msg = String((err && err.message) || err || 'failed');
  const first = msg.split('\n')[0].replace(/^[\w.]+:\s*/, '');
  /* What Playwright was waiting for when time ran out is in its call log. */
  if (/did not find some options/i.test(msg)) return `the list ${JSON.stringify(String(a.selector))} has no option ${JSON.stringify(String(a.value))}`;
  if (/not an? <?(select|input|textarea)/i.test(msg) || /Element is not an? <input>/i.test(msg)) return `${JSON.stringify(String(a.selector))} is not a field that takes ${a.do === 'select' ? 'a choice' : 'text'}`;
  if (/Timeout \d+ms exceeded/i.test(first)) {
    if (a.selector) return `could not find ${JSON.stringify(String(a.selector))} on the page within ${Math.round(ms / 1000)} seconds`;
    return `the page did not finish within ${Math.round(ms / 1000)} seconds`;
  }
  if (/strict mode violation/i.test(first)) return `${JSON.stringify(String(a.selector))} matches several elements`;
  if (/net::ERR_/i.test(first)) return `the page could not be loaded (${(first.match(/net::ERR_\w+/) || [''])[0]})`;
  return first.slice(0, 300);
}

/* These run inside the page, so each is whole by itself (a site's CSP may
   forbid building code there with new Function). */

/** What a read gives of each element: an input's value, an attribute, or its text. */
const readEls = (els, [attr, max]) => els.slice(0, max).map((el) => {
  if (attr) return el.getAttribute(attr);
  const tag = el.tagName;
  if (tag === 'INPUT' && (el.type === 'checkbox' || el.type === 'radio')) return el.checked;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return el.value;
  return (el.innerText || el.textContent || '').trim();
});

/** A table's rows, as objects by its headings (the first row's, when there is no <thead>). */
const readTable = (el, max) => {
  const table = el.tagName === 'TABLE' ? el : el.querySelector('table');
  if (!table) return { columns: [], rows: [] };
  const cells = (row) => Array.from(row.querySelectorAll('th,td')).map(c => (c.innerText || c.textContent || '').trim());
  const rows = Array.from(table.querySelectorAll('tr'));
  if (!rows.length) return { columns: [], rows: [] };
  const headRow = table.querySelector('thead tr') || rows[0];
  const seen = {};
  const keys = cells(headRow).map((h, i) => {
    const k = h || `column_${i + 1}`;
    seen[k] = (seen[k] || 0) + 1;
    return seen[k] > 1 ? `${k}_${seen[k]}` : k;
  });
  const body = rows.filter(r => r !== headRow && !r.closest('thead')).slice(0, max);
  return { columns: keys, rows: body.map(r => { const v = cells(r); return Object.fromEntries(keys.map((k, i) => [k, v[i] ?? ''])); }) };
};

async function act(page, a, data, ms) {
  const loc = () => page.locator(String(a.selector)).first();
  /* A click that opens a new tab: the tab is announced a moment after the
     click returns, so wait for it — long for a link or form with a target,
     a moment for one a script opens. Answers the new page, if any. */
  const clickOpening = async (doClick) => {
    const t0 = Date.now();
    await loc().waitFor({ state: 'attached', timeout: ms });
    const target = await loc().evaluate((el) => {
      const t = el.closest('a[target],area[target],form[target]') || (el.form && el.form.target ? el.form : null);
      return t ? String(t.getAttribute('target') || '') : '';
    }, null, { timeout: 1000 }).catch(() => '');
    const opens = !!target && !/^_(self|parent|top)$/i.test(target);
    const next = page.context().waitForEvent('page', { timeout: opens ? 5000 : 300 }).catch(() => null);
    await doClick(Math.max(1000, ms - (Date.now() - t0)));
    return next;
  };
  switch (a.do) {
    case 'goto': {
      const to = new URL(String(a.url), page.url()).toString();
      await page.goto(to, { waitUntil: 'domcontentloaded', timeout: ms });
      return;
    }
    case 'click': return clickOpening((t) => loc().click({ timeout: t }));
    case 'fill': await loc().fill(String(a.value ?? ''), { timeout: ms }); return;
    case 'select': await loc().selectOption(String(a.value ?? ''), { timeout: ms }); return;
    case 'check': await loc().setChecked(!(a.value === false || a.value === 'false' || a.value === 0), { timeout: ms }); return;
    case 'press':
      if (String(a.selector || '').trim()) return clickOpening((t) => loc().press(String(a.key), { timeout: t }));
      await page.keyboard.press(String(a.key));
      return;
    case 'wait':
      if (String(a.selector || '').trim()) await loc().waitFor({ state: 'visible', timeout: ms });
      else await page.waitForTimeout(Math.min(BROWSER_LIMITS.waitSeconds, Number(a.seconds) || 1) * 1000);
      return;
    case 'read': {
      const attr = String(a.attr || '').trim() || null;
      const all = page.locator(String(a.selector));
      if (a.all) data[a.name] = await all.evaluateAll(readEls, [attr, BROWSER_LIMITS.readItems]);
      else {
        await all.first().waitFor({ state: 'attached', timeout: ms });
        data[a.name] = (await all.first().evaluateAll(readEls, [attr, 1]))[0] ?? null;
      }
      return;
    }
    case 'read_table': {
      const t = page.locator(String(a.selector)).first();
      await t.waitFor({ state: 'attached', timeout: ms });
      data[a.name] = await t.evaluate(readTable, BROWSER_LIMITS.tableRows);
      return;
    }
    case 'screenshot': {
      const shot = await page.screenshot({ type: 'jpeg', quality: 60, fullPage: !!a.full, timeout: ms });
      data[a.name] = { name: `${a.name}.jpg`, mime: 'image/jpeg', data: shot.toString('base64') };
      return;
    }
    default:
      throw fail(`"${a.do}" is not one of ${BROWSER_ACTIONS.join(', ')}`);
  }
}

/**
 * Opens `url` and does `actions`. Throws on the first action that fails,
 * naming it; what was read before it rides along as `err.output`.
 * `launch` and `allowPrivate` are for probes.
 */
export async function runBrowser({ url, actions = [], timeoutSeconds = BROWSER_LIMITS.defaultTimeout, launch = launchChromium, allowPrivate = false }) {
  const total = Math.max(BROWSER_LIMITS.minTimeout, Math.min(BROWSER_LIMITS.timeoutSeconds, Number(timeoutSeconds) || BROWSER_LIMITS.defaultTimeout)) * 1000;
  const deadline = Date.now() + total;
  const left = () => Math.max(500, deadline - Date.now());
  const list = (Array.isArray(actions) ? actions : []).slice(0, BROWSER_LIMITS.actions);
  const start = String(url || '').trim();
  if (!/^https?:\/\//i.test(start)) throw fail('The Browser step opens an address that starts with https://');
  try { await checkPublicUrl(start, { allowPrivate }); } catch { throw fail(INSIDE); }

  const gate = makeGate({ allowPrivate });
  const data = {};
  const done = [];
  const browser = await launch();
  try {
    const context = await browser.newContext({
      serviceWorkers: 'block', acceptDownloads: false, viewport: { width: 1280, height: 800 },
      locale: 'he-IL', timezoneId: 'Asia/Jerusalem', extraHTTPHeaders: { 'Accept-Language': 'he,en-US;q=0.9,en;q=0.8' },
    });
    await guard(context, gate, { skip: ['media'], cookies: true, allowPrivate });
    context.on('request', (request) => gate.watch(request.url()));
    /* The tab the step works in; a click that opens a new tab moves it there (act). */
    let page = await context.newPage();

    const output = () => ({ data, actions: done });
    try {
      await page.goto(start, { waitUntil: 'domcontentloaded', timeout: left() });
      await settle(page, Math.min(10000, left()));
    } catch (err) {
      if (await gate.refused()) throw fail(INSIDE);
      throw fail(`could not open ${start}: ${plain(err, {}, total)}`, { output: output() });
    }
    for (let i = 0; i < list.length; i++) {
      const a = list[i] || {};
      const t0 = Date.now();
      const ms = Math.min(left(), 30000);
      try {
        const opened = await act(page, a, data, ms);
        if (opened) page = opened;
        if (['click', 'press', 'goto', 'select', 'check'].includes(a.do)) await settle(page, Math.min(5000, left()));
      } catch (err) {
        if (await gate.refused()) throw fail(INSIDE);
        throw fail(`action ${i + 1} (${a.do}${a.selector ? ` ${a.selector}` : ''}) ${plain(err, a, ms)}`, { output: output() });
      }
      if (await gate.refused()) throw fail(INSIDE);
      done.push({ do: a.do, ms: Date.now() - t0 });
      if (Date.now() >= deadline) throw fail(`the step ran out of its ${total / 1000} seconds after action ${i + 1}`, { output: output() });
    }
    await settle(page, Math.min(3000, left()));
    if (await gate.refused() || !(await gate.allowed(page.url()))) throw fail(INSIDE);
    const title = await page.title().catch(() => '');
    const text = await page.evaluate(() => (document.body ? document.body.innerText : '').replace(/\n{3,}/g, '\n\n').trim()).catch(() => '');
    return { url: page.url(), title, text: text.slice(0, BROWSER_LIMITS.textChars), data, actions: done };
  } finally {
    await browser.close().catch(() => {});
  }
}

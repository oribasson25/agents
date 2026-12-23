/**
 * Keeps a headless browser on the public internet.
 *
 * Chromium never opens a connection of its own: every http(s) request a page
 * makes is fetched here through safeFetch (the address checked, and the
 * connection pinned to the checked address, api/_netGuard.js) and handed
 * back. Otherwise Chromium would resolve the name again after the check (DNS
 * rebinding) and reach whatever it pleased.
 *
 * Redirects need care. When a redirect is handed back to Chromium, it follows
 * it by itself and the next hop is NOT shown to the route handler (Playwright
 * routes only the first address of a chain), so a public page could send the
 * browser anywhere. So:
 *   - a navigation's redirect comes back as a tiny page that goes on to the
 *     next address: that is a navigation of its own, routed and checked here;
 *   - any other request's redirects are followed inside safeFetch, which
 *     checks every hop, and the browser gets the last answer.
 * WebSockets, which a route handler does not see, are closed.
 *
 * Used by api/scrape_browser.js (an agent reads a page) and api/_browserRun.js
 * (an automation's Browser step).
 */
import { promises as fsp } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkPublicUrl, safeFetch } from './_netGuard.js';

/**
 * The flags to start the serverless Chromium with. Its own list turns off
 * the same-origin rule (--disable-web-security) and lets an https page load
 * http parts; a browser that signs in to one site must not let another site
 * read its answers, so those two are left out.
 */
export const browserArgs = (args) => (Array.isArray(args) ? args : [])
  .filter((a) => !/^--(disable-web-security|allow-running-insecure-content)(=|$)/.test(String(a)));

/**
 * The serverless Chromium has one font (Open Sans), with no Hebrew. Heebo
 * (fonts/, under its licence there) goes where its font list looks
 * (/tmp/fonts), so Hebrew pages, screenshots and PDFs show letters, not
 * boxes. Call it after chromium.executablePath(), which makes that folder.
 * The font is found from the working folder (the function's root, where
 * vercel.json's includeFiles puts fonts/): not import.meta, which Vercel's
 * CommonJS build of this file cannot load.
 */
export async function addFonts() {
  if (process.platform !== 'linux') return;
  try {
    const dir = join(tmpdir(), 'fonts');
    await fsp.mkdir(dir, { recursive: true });
    const to = join(dir, 'Heebo.ttf');
    try { await fsp.access(to); return; } catch {}
    await fsp.copyFile(join(process.cwd(), 'fonts', 'Heebo.ttf'), to);
  } catch { /* the page still loads; Hebrew shows in its own web fonts only */ }
}

export const INSIDE = 'That address is inside the platform\'s network and cannot be read.';

/**
 * Whether the browser may load `url`, decided by the same check every other
 * outbound fetch uses: the name is resolved and every address must be public.
 * One verdict per host, so a page with a hundred images does not cost a
 * hundred lookups. Every request the page makes is also watched, so one that
 * somehow went inside spoils the answer.
 */
export function makeGate({ allowPrivate = false } = {}) {
  const verdicts = new Map();
  const pending = [];
  let firstRefused = null;
  const allowed = (url) => {
    let parsed;
    try { parsed = new URL(url); } catch { return Promise.resolve(false); }
    if (parsed.protocol === 'data:' || parsed.protocol === 'blob:' || parsed.protocol === 'about:') return Promise.resolve(true);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return Promise.resolve(false);
    const key = `${parsed.protocol}//${parsed.host}`;
    if (!verdicts.has(key)) verdicts.set(key, checkPublicUrl(url, { allowPrivate }).then(() => true, () => false));
    return verdicts.get(key);
  };
  return {
    allowed,
    watch(url) {
      const p = allowed(url).then(ok => { if (!ok && !firstRefused) firstRefused = url; });
      pending.push(p);
    },
    refuse(url) { if (!firstRefused) firstRefused = url; },
    async refused() { await Promise.all(pending); return firstRefused; },
  };
}

const attr = (s) => String(s).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** A page that goes straight on to `to`, so the next hop is a request of its own. */
export function onwardPage(to) {
  const js = JSON.stringify(String(to)).replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
  return `<!doctype html><meta name="x-onward" content="1"><meta http-equiv="refresh" content="0;url=${attr(to)}"><script>location.replace(${js})</script>`;
}

/**
 * Waits until the page has stopped going on through redirects and its
 * content is there (DOMContentLoaded), or `ms` runs out.
 */
export async function settle(page, ms = 10000) {
  const end = Date.now() + ms;
  for (;;) {
    await page.waitForLoadState('domcontentloaded', { timeout: Math.max(200, end - Date.now()) }).catch(() => {});
    /* An error means the page is between two documents: still going. */
    const onward = await page.evaluate(() => !!document.querySelector('meta[name="x-onward"]')).catch(() => true);
    if (!onward || Date.now() >= end) return;
    await page.waitForTimeout(100);
  }
}

/* Hop-by-hop and length headers: the body handed back is whole and plain. */
const DROP = new Set(['content-length', 'content-encoding', 'transfer-encoding', 'connection', 'keep-alive', 'set-cookie']);

/**
 * Routes every request of `target` (a page, or a context: its popups too)
 * through safeFetch.
 *
 *   skip       resource types not to load at all ('image', 'media', 'font')
 *   cookies    hand Set-Cookie to the browser, so a sign-in holds across pages
 *   maxBytes   the most one answer may be (cut beyond it)
 */
export async function guard(target, gate, { skip = [], cookies = false, maxBytes = 5 * 1048576, timeoutMs = 15000, allowPrivate = false } = {}) {
  await target.route('**/*', async (route) => {
    const request = route.request();
    const url = request.url();
    let parsed;
    try { parsed = new URL(url); } catch { return route.abort('blockedbyclient'); }
    if (parsed.protocol === 'data:' || parsed.protocol === 'blob:') return route.continue();
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') { gate.refuse(url); return route.abort('blockedbyclient'); }
    if (skip.includes(request.resourceType())) return route.abort('blockedbyclient');
    const navigation = request.isNavigationRequest();
    try {
      const sent = { ...request.headers() };
      for (const k of ['host', 'content-length', 'accept-encoding', 'connection']) delete sent[k];
      if (!cookies) delete sent.cookie;
      const answer = await safeFetch(url, {
        method: request.method(), headers: sent, body: request.postDataBuffer() || undefined,
        redirect: navigation ? 'manual' : 'follow', timeoutMs, maxBytes, truncate: true, allowPrivate,
      });
      const headers = {};
      answer.headers.forEach((v, k) => { if (!DROP.has(k)) headers[k] = v; });
      if (cookies) {
        const set = typeof answer.headers.getSetCookie === 'function' ? answer.headers.getSetCookie() : [];
        if (set.length) headers['set-cookie'] = set.join('\n');
      }
      const location = answer.status >= 300 && answer.status < 400 && answer.headers.get('location');
      if (location) {
        let to;
        try { to = new URL(location, url).toString(); } catch { return route.abort('failed'); }
        delete headers.location;
        return route.fulfill({ status: 200, headers: { ...headers, 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' }, body: onwardPage(to) });
      }
      return route.fulfill({ status: answer.status, headers, body: Buffer.from(await answer.arrayBuffer()) });
    } catch (err) {
      if (/inside the platform|user name or password|Only http/.test(String(err && err.message))) gate.refuse(url);
      return route.abort('failed');
    }
  });
  if (typeof target.routeWebSocket === 'function') await target.routeWebSocket(/.*/, (ws) => ws.close());
}

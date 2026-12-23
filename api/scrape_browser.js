/**
 * Browser-based scraper using Playwright + @sparticuz/chromium.
 * Renders JavaScript before extracting content — handles SPAs and dynamic sites.
 *
 * POST { "url": "https://..." }  →  { url, title, text, error? }
 * GET  ?url=https://...          →  same
 */
import chromium from '@sparticuz/chromium';
import { chromium as playwright } from 'playwright-core';
import { checkInternalOrAuth } from './_auth.js';
import { checkPublicUrl } from './_netGuard.js';
import { makeGate, guard, settle, INSIDE, browserArgs, addFonts } from './_browserGuard.js';

export default async function handler(req, res) {
  if (req.method === 'OPTIONS') return res.status(200).end();

  /* Was open to the whole internet with CORS `*`, which let anyone use the
     server as a fetch proxy. The browser calls this same-origin with its
     session token; the agent runner calls it with the internal secret. */
  if (!(await checkInternalOrAuth(req, res))) return;

  let url = String((req.method === 'POST' ? req.body?.url : req.query?.url) || '');
  url = url.trim();
  if (!url) return res.json({ error: 'url is required' });
  if (!/^https?:\/\//i.test(url)) url = 'https://' + url;
  try {
    await checkPublicUrl(url);
  } catch (err) {
    return res.status(400).json({ error: err.message || 'That address is not allowed.' });
  }

  const gate = makeGate();
  let browser;
  try {
    const executablePath = await chromium.executablePath();
    await addFonts();
    browser = await playwright.launch({
      args: browserArgs(chromium.args),
      executablePath,
      headless: chromium.headless,
    });

    const page = await browser.newPage();
    await page.setExtraHTTPHeaders({ 'Accept-Language': 'he,en-US,en;q=0.9' });
    /* Every request goes through safeFetch, checked and pinned; redirects
       and WebSockets cannot slip past (api/_browserGuard.js). Images, media
       and fonts are not needed to read a page's text. */
    await guard(page, gate, { skip: ['image', 'media', 'font'] });
    page.on('request', (request) => gate.watch(request.url()));

    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 25000 });
    await settle(page, 10000);

    // Give JS time to render
    await page.waitForTimeout(2500);

    if (await gate.refused() || !(await gate.allowed(page.url()))) {
      return res.status(400).json({ error: INSIDE });
    }

    const title = await page.title();

    const text = await page.evaluate(() => {
      // Remove noise elements
      ['script', 'style', 'noscript', 'nav', 'footer', 'header', 'aside', 'iframe']
        .forEach(tag => document.querySelectorAll(tag).forEach(el => el.remove()));
      return (document.body?.innerText || '').replace(/\n{3,}/g, '\n\n').trim();
    });

    if (await gate.refused()) return res.status(400).json({ error: INSIDE });
    res.json({ url, title, text: text.slice(0, 8000) });
  } catch (err) {
    if (await gate.refused()) return res.status(400).json({ error: INSIDE });
    res.json({ error: err.message });
  } finally {
    if (browser) await browser.close().catch(() => {});
  }
}

/**
 * A PDF template's page, printed to PDF by a headless Chromium.
 *
 * Imported by api/automation-document.js alone, so Chromium is bundled with
 * that one function. The page runs no scripts; what it loads (a logo, a web
 * font) comes through the guard (api/_browserGuard.js), from public addresses
 * only. Heebo is there for Hebrew; a page sets its own size and margins with
 * @page (A4 with 16 mm margins unless it says otherwise).
 */
import { makeGate, guard, browserArgs, addFonts } from './_browserGuard.js';

const fail = (message) => Object.assign(new Error(message), { status: 400 });
const REFUSED = 'The page loads something it may not: an address inside the platform\'s network, or a file on the server. Pictures and fonts come from public https:// addresses (or data: ones).';

async function launchChromium() {
  const chromium = (await import('@sparticuz/chromium')).default;
  const { chromium: playwright } = await import('playwright-core');
  const executablePath = await chromium.executablePath();
  await addFonts();
  return playwright.launch({ args: browserArgs(chromium.args), executablePath, headless: chromium.headless });
}

/* Before the page's own styles, so the page's win. */
const BASE = '<style>@page{size:A4;margin:16mm}html{-webkit-print-color-adjust:exact;print-color-adjust:exact}body{font-family:Heebo,"Open Sans",Arial,sans-serif}</style>';

export function withBase(html) {
  const page = String(html || '');
  if (/<head[^>]*>/i.test(page)) return page.replace(/<head[^>]*>/i, (h) => h + BASE);
  if (/<!doctype[^>]*>/i.test(page)) return page.replace(/<!doctype[^>]*>/i, (d) => d + BASE);
  return BASE + page;
}

/** The page as a PDF (bytes). `launch` and `allowPrivate` are for probes. */
export async function htmlToPdf(html, { launch = launchChromium, allowPrivate = false, timeoutMs = 30000 } = {}) {
  const gate = makeGate({ allowPrivate });
  const browser = await launch();
  try {
    const context = await browser.newContext({ javaScriptEnabled: false, serviceWorkers: 'block', acceptDownloads: false });
    await guard(context, gate, { skip: ['media'], allowPrivate });
    context.on('request', (request) => gate.watch(request.url()));
    const page = await context.newPage();
    try {
      await page.setContent(withBase(html), { waitUntil: 'load', timeout: timeoutMs });
    } catch (err) {
      if (await gate.refused()) throw fail(REFUSED);
      /* A picture that never came is no reason to fail the document. */
      if (!/Timeout/i.test(String(err && err.message))) throw err;
    }
    if (await gate.refused()) throw fail(REFUSED);
    return await page.pdf({ printBackground: true, preferCSSPageSize: true, timeout: timeoutMs });
  } finally {
    await browser.close().catch(() => {});
  }
}

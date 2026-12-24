/*
  The accessibility menu, one file for every page of 8Legs: the landing page,
  the phone page, privacy, terms, the accessibility statement and the app.

  Load it early in <head>, without defer or async:
      <script src="/a11y/a11y.js"></script>
  so the visitor's choices are on <html> before anything paints (like the
  theme). It then wires every element with [data-a11y-open] to open the menu.
  The page draws that button itself, in its own style.

  What it can do, all kept in this browser under 8legs_a11y:
    text size        --a11y-fs on <html> (1, 1.25, 1.5, 2). Pages write their
                     font sizes as calc(Npx * var(--a11y-fs, 1)); the app
                     multiplies its --ui-zoom by it instead.
    contrast         darker secondary text and borders (data-a11y-contrast)
    links            every link underlined (data-a11y-links)
    font             a plainer font with more space (data-a11y-font)
    motion           animations stop, videos pause (data-a11y-motion)
    focus            a thick two-tone ring where the keyboard is (data-a11y-focus)
    cursor           a large pointer (data-a11y-cursor)

  It also follows the device: "reduce motion" stops animations and "more
  contrast" turns contrast on, until the visitor chooses otherwise here.

  Pages ask window.A11Y.still() before playing a video or an animation, and
  A11Y.on(fn) tells them when a choice changes. A11Y.open() opens the menu.

  The menu is a modal <dialog>: focus goes into it, Tab stays inside, Escape
  closes it and focus goes back to the button that opened it. It speaks the
  page's language (<html lang>), Hebrew right to left.

  The words of the menu say what it does, not that the site "complies": the
  site is made accessible in its own code; this menu only adds choices.
*/
(function () {
  'use strict';
  if (window.A11Y) return;

  var KEY = '8legs_a11y';
  var SIZES = [1, 1.25, 1.5, 2];
  var TOGGLES = ['contrast', 'links', 'font', 'motion', 'focus', 'cursor'];
  var CONTACT = 'oribasson25@gmail.com';
  var root = document.documentElement;
  var listeners = [];

  function mq(q) {
    try { return !!(window.matchMedia && window.matchMedia(q).matches); } catch (e) { return false; }
  }

  function read() {
    var p = null;
    try { p = JSON.parse(localStorage.getItem(KEY) || 'null'); } catch (e) { p = null; }
    if (!p || typeof p !== 'object') p = {};
    var out = { text: SIZES[p.text] ? p.text | 0 : 0 };
    TOGGLES.forEach(function (k) { out[k] = typeof p[k] === 'boolean' ? p[k] : null; });
    return out;
  }
  function write(p) {
    try { localStorage.setItem(KEY, JSON.stringify(p)); } catch (e) { /* storage blocked: this visit only */ }
  }

  var prefs = read();

  /* A choice the visitor never made follows the device. */
  function on(k) {
    if (prefs[k] !== null && prefs[k] !== undefined) return !!prefs[k];
    if (k === 'motion') return mq('(prefers-reduced-motion: reduce)');
    if (k === 'contrast') return mq('(prefers-contrast: more)');
    return false;
  }

  function apply() {
    root.style.setProperty('--a11y-fs', String(SIZES[prefs.text] || 1));
    if (prefs.text) root.setAttribute('data-a11y-text', String(prefs.text));
    else root.removeAttribute('data-a11y-text');
    TOGGLES.forEach(function (k) {
      if (on(k)) root.setAttribute('data-a11y-' + k, '');
      else root.removeAttribute('data-a11y-' + k);
    });
    if (on('motion')) pauseVideos();
  }

  function pauseVideos() {
    if (!document.querySelectorAll) return;
    var vids = document.querySelectorAll('video');
    for (var i = 0; i < vids.length; i++) {
      var v = vids[i];
      /* Only what plays by itself, silent and looping: never a call or a video the visitor started. */
      if (v.muted && (v.loop || v.autoplay) && !v.paused && !v.hasAttribute('data-user-play')) { try { v.pause(); } catch (e) { /* ignore */ } }
    }
  }

  /* ── the look of every choice, and of the menu ── */
  var ARROW = "url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='48' height='48' viewBox='0 0 24 24'%3E%3Cpath d='M4 2.5l14.5 11-6.4 1 3.8 7-2.8 1.5-3.7-7.2L4 20.5z' fill='%230d0f14' stroke='%23ffffff' stroke-width='1.2' stroke-linejoin='round'/%3E%3C/svg%3E\") 8 5";
  var CSS = [
    ':root{--a11y-fs:1}',
    /* Contrast: secondary words as dark as body text nearly, borders that show. */
    'html[data-a11y-contrast]{--text-2:#1f2633;--text-muted:#363f52;--muted:#363f52;--border:#6b7589;--primary-text:#6b3d02}',
    'html[data-a11y-contrast][data-theme="dark"]{--text-2:#e6e9ef;--text-muted:#c9cfda;--muted:#c9cfda;--border:#8a94a7}',
    'html[data-a11y-contrast] ::placeholder{color:var(--text-2)!important;opacity:1!important}',
    /* Links. */
    'html[data-a11y-links] a[href],html[data-a11y-links] [role="link"]{text-decoration:underline!important;text-decoration-thickness:2px!important;text-underline-offset:3px!important}',
    /* A plainer font with room between letters, words and lines. Code keeps its own. */
    'html[data-a11y-font] body,html[data-a11y-font] body :not(code):not(pre):not(kbd):not(samp):not(.monaco-editor *):not(svg *){font-family:Arial,"Heebo",system-ui,sans-serif!important;letter-spacing:0.03em!important;word-spacing:0.1em!important}',
    'html[data-a11y-font] p,html[data-a11y-font] li,html[data-a11y-font] dd,html[data-a11y-font] blockquote,html[data-a11y-font] td,html[data-a11y-font] label{line-height:1.75!important}',
    /* Motion: everything lands where it ends, at once. */
    'html[data-a11y-motion] *,html[data-a11y-motion] *::before,html[data-a11y-motion] *::after{animation-duration:0.001ms!important;animation-delay:0s!important;animation-iteration-count:1!important;transition-duration:0.001ms!important;transition-delay:0s!important;scroll-behavior:auto!important}',
    /* Focus: two tones, so it shows on light and dark alike. */
    'html[data-a11y-focus] :focus-visible,html[data-a11y-focus] input:focus,html[data-a11y-focus] textarea:focus,html[data-a11y-focus] select:focus{outline:3px solid #0d0f14!important;outline-offset:2px!important;box-shadow:0 0 0 5px #ffffff!important}',
    'html[data-a11y-focus][data-theme="dark"] :focus-visible,html[data-a11y-focus][data-theme="dark"] input:focus,html[data-a11y-focus][data-theme="dark"] textarea:focus,html[data-a11y-focus][data-theme="dark"] select:focus{outline-color:#ffffff!important;box-shadow:0 0 0 5px #0d0f14!important}',
    /* A large pointer, except where text is typed. */
    'html[data-a11y-cursor],html[data-a11y-cursor] *{cursor:' + ARROW + ',auto!important}',
    'html[data-a11y-cursor] input:not([type=checkbox]):not([type=radio]):not([type=range]):not([type=color]),html[data-a11y-cursor] textarea,html[data-a11y-cursor] [contenteditable="true"]{cursor:text!important}',

    /* "Skip to content": hidden until the keyboard reaches it. */
    '.a11y-skip{position:fixed;top:8px;inset-inline-start:8px;z-index:2147483646;padding:10px 16px;border-radius:10px;background:#0d0f14;color:#ffffff!important;font:700 calc(15px * var(--a11y-fs,1))/1.3 system-ui,sans-serif;text-decoration:none;transform:translateY(-160%);transition:transform .15s ease}',
    '.a11y-skip:focus,.a11y-skip:focus-visible{transform:none;outline:3px solid #EF9F27!important;outline-offset:2px}',

    /* The menu. It keeps its own size, whatever zoom the page is drawn at. */
    '.a11y-panel{zoom:calc(1 / var(--ui-zoom, 1));position:fixed;inset:auto;top:16px;inset-inline-end:16px;inset-inline-start:auto;margin:0;width:min(360px,calc(100vw - 32px));max-height:calc(100vh - 32px);overflow:auto;padding:0;border:1px solid var(--border,#d8dde8);border-radius:16px;background:var(--bg-card,#ffffff);color:var(--text,#0d0f14);box-shadow:0 18px 50px rgba(15,23,42,0.22);font-family:inherit;font-size:calc(15px * var(--a11y-fs,1));line-height:1.45;text-align:start}',
    '.a11y-panel::backdrop{background:rgba(15,23,42,0.28)}',
    '.a11y-panel *{box-sizing:border-box}',
    '.a11y-head{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:14px 14px 10px 18px}',
    '.a11y-panel[dir="rtl"] .a11y-head{padding:14px 18px 10px 14px}',
    '.a11y-head h2{display:flex;align-items:center;gap:9px;margin:0;font-size:calc(18px * var(--a11y-fs,1));font-weight:800;letter-spacing:-0.01em;color:var(--text,#0d0f14)}',
    '.a11y-head h2 svg{width:22px;height:22px;flex-shrink:0}',
    '.a11y-panel button,.a11y-panel a{font:inherit;color:inherit;background:none;border:0;cursor:pointer;text-decoration:none;border-radius:10px}',
    '.a11y-panel button:hover,.a11y-panel a:hover{background:var(--tint,rgba(13,15,20,0.06))}',
    '.a11y-panel :focus-visible{outline:2px solid var(--text,#0d0f14)!important;outline-offset:1px}',
    '.a11y-x{width:44px;height:44px;display:grid;place-items:center;flex-shrink:0}',
    '.a11y-x svg{width:20px;height:20px}',
    '.a11y-sec{padding:4px 8px 6px}',
    '.a11y-lbl{display:block;padding:8px 10px 4px;font-size:calc(13px * var(--a11y-fs,1));font-weight:700;color:var(--text-2,#445068)}',
    '.a11y-sizes{display:flex;flex-wrap:wrap;gap:2px;padding:0 2px}',
    '.a11y-sizes button{min-width:64px;min-height:44px;padding:6px 10px;font-weight:600;color:var(--text-2,#445068)}',
    '.a11y-sizes button[aria-pressed="true"]{color:var(--text,#0d0f14);font-weight:800;text-decoration:underline;text-decoration-color:#EF9F27;text-decoration-thickness:3px;text-underline-offset:6px}',
    '.a11y-list{list-style:none;margin:0;padding:0}',
    '.a11y-row{display:flex;align-items:center;justify-content:space-between;gap:14px;width:100%;min-height:46px;padding:8px 10px;text-align:start;font-weight:600}',
    '.a11y-row .a11y-ic{display:inline-flex;align-items:center;gap:11px;min-width:0}',
    '.a11y-row .a11y-ic svg{width:19px;height:19px;flex-shrink:0;color:var(--text-2,#445068)}',
    /* The switch: the one drawn shape in the menu, as in the app. */
    '.a11y-sw{position:relative;flex-shrink:0;width:38px;height:22px;border-radius:999px;background:transparent;box-shadow:inset 0 0 0 2px var(--text-2,#445068);transition:background .15s ease}',
    '.a11y-sw::after{content:"";position:absolute;top:5px;inset-inline-start:5px;width:12px;height:12px;border-radius:50%;background:var(--text-2,#445068);transition:inset-inline-start .15s ease}',
    '.a11y-row[aria-pressed="true"] .a11y-sw{background:var(--text,#0d0f14);box-shadow:none}',
    '.a11y-row[aria-pressed="true"] .a11y-sw::after{top:3px;inset-inline-start:19px;width:16px;height:16px;background:var(--bg-card,#ffffff)}',
    '.a11y-foot{display:flex;flex-direction:column;align-items:stretch;gap:0;margin-top:4px;padding:8px 8px 10px;border-top:1px solid var(--border,#d8dde8)}',
    '.a11y-foot a,.a11y-foot button{display:flex;align-items:center;gap:10px;min-height:44px;padding:8px 10px;font-weight:600;text-align:start}',
    '.a11y-foot svg{width:18px;height:18px;flex-shrink:0;color:var(--text-2,#445068)}',
    '.a11y-note{margin:2px 10px 0;font-size:calc(12.5px * var(--a11y-fs,1));color:var(--text-2,#445068)}',
    /* The page's own button: its icon. */
    '[data-a11y-open] .a11y-icon{width:18px;height:18px;flex-shrink:0}'
  ].join('\n');

  function addStyle() {
    if (document.getElementById('a11y-style')) return;
    var s = document.createElement('style');
    s.id = 'a11y-style';
    s.textContent = CSS;
    (document.head || root).appendChild(s);
  }

  /* ── words ── */
  var WORDS = {
    en: {
      title: 'Accessibility', close: 'Close the accessibility menu', size: 'Text size',
      contrast: 'High contrast', links: 'Underline links', font: 'Readable font',
      motion: 'Stop animations and videos', focus: 'Clear keyboard focus', cursor: 'Large cursor',
      reset: 'Reset all', statement: 'Accessibility statement', report: 'Report an accessibility problem',
      note: 'Your choices are kept in this browser, on every page of 8Legs.',
      subject: 'Accessibility problem on 8Legs'
    },
    he: {
      title: 'נגישות', close: 'סגירת תפריט הנגישות', size: 'גודל טקסט',
      contrast: 'ניגודיות גבוהה', links: 'קו תחת קישורים', font: 'גופן קריא',
      motion: 'עצירת אנימציות וסרטונים', focus: 'סימון בולט של המקלדת', cursor: 'סמן עכבר גדול',
      reset: 'איפוס הכול', statement: 'הצהרת נגישות', report: 'דיווח על בעיית נגישות',
      note: 'הבחירות נשמרות בדפדפן הזה, בכל הדפים של 8Legs.',
      subject: 'בעיית נגישות ב-8Legs'
    }
  };
  function lang() { return /^he/i.test(root.getAttribute('lang') || '') ? 'he' : 'en'; }

  /* ── icons: one stroke, the text colour ── */
  function svg(body, extra) {
    return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"' + (extra || '') + '>' + body + '</svg>';
  }
  var ICON = {
    access: '<circle cx="12" cy="12" r="10"/><circle cx="12" cy="7" r="1.4" fill="currentColor" stroke="none"/><path d="M7.5 9.6l4.5 1 4.5-1"/><path d="M12 10.6v3.6"/><path d="M12 14.2l-2.5 4.3"/><path d="M12 14.2l2.5 4.3"/>',
    close: '<path d="M6 6l12 12M18 6L6 18"/>',
    contrast: '<circle cx="12" cy="12" r="9"/><path d="M12 3v18" /><path d="M12 3a9 9 0 0 1 0 18z" fill="currentColor"/>',
    links: '<path d="M10 13a5 5 0 0 0 7.5.5l3-3a5 5 0 0 0-7-7l-1.7 1.7"/><path d="M14 11a5 5 0 0 0-7.5-.5l-3 3a5 5 0 0 0 7 7l1.7-1.7"/>',
    font: '<path d="M4 20l6-16 6 16"/><path d="M6.5 14h7"/><path d="M17 20v-6.5a2.5 2.5 0 0 1 5 0V20"/>',
    motion: '<circle cx="12" cy="12" r="9"/><path d="M10 9v6M14 9v6"/>',
    focus: '<path d="M4 8V5a1 1 0 0 1 1-1h3M16 4h3a1 1 0 0 1 1 1v3M20 16v3a1 1 0 0 1-1 1h-3M8 20H5a1 1 0 0 1-1-1v-3"/><rect x="8" y="9" width="8" height="6" rx="1.5"/>',
    cursor: '<path d="M5 3l14 10.5-6 1 3.6 6.5-2.6 1.4-3.5-6.7L5 20z"/>',
    reset: '<path d="M3 12a9 9 0 1 0 3-6.7"/><path d="M3 4v5h5"/>',
    doc: '<path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5M9 13h6M9 17h4"/>',
    mail: '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="m3 7 9 6 9-6"/>'
  };

  /* ── the menu ── */
  var dlg = null;
  var opener = null;

  function build() {
    var w = WORDS[lang()];
    var he = lang() === 'he';
    var d = document.createElement('dialog');
    d.className = 'a11y-panel';
    d.setAttribute('aria-labelledby', 'a11y-title');
    d.setAttribute('lang', he ? 'he' : 'en');
    d.setAttribute('dir', he ? 'rtl' : 'ltr');

    var sizes = SIZES.map(function (s, i) {
      return '<button type="button" data-a11y-size="' + i + '" aria-pressed="' + (prefs.text === i) + '">' + Math.round(s * 100) + '%</button>';
    }).join('');
    var rows = TOGGLES.map(function (k) {
      return '<li><button type="button" class="a11y-row" data-a11y-k="' + k + '" aria-pressed="' + on(k) + '">' +
        '<span class="a11y-ic">' + svg(ICON[k]) + '<span>' + w[k] + '</span></span><span class="a11y-sw" aria-hidden="true"></span></button></li>';
    }).join('');
    var statement = '/accessibility' + (he ? '?lang=he' : '');
    var mail = 'mailto:' + CONTACT + '?subject=' + encodeURIComponent(w.subject) +
      '&body=' + encodeURIComponent((he ? 'עמוד: ' : 'Page: ') + location.href + '\n\n');

    d.innerHTML =
      '<div class="a11y-head"><h2 id="a11y-title">' + svg(ICON.access) + '<span>' + w.title + '</span></h2>' +
      '<button type="button" class="a11y-x" data-a11y-close aria-label="' + w.close + '">' + svg(ICON.close) + '</button></div>' +
      '<div class="a11y-sec"><span class="a11y-lbl" id="a11y-size-l">' + w.size + '</span>' +
      '<div class="a11y-sizes" role="group" aria-labelledby="a11y-size-l">' + sizes + '</div></div>' +
      '<div class="a11y-sec"><ul class="a11y-list">' + rows + '</ul></div>' +
      '<div class="a11y-foot">' +
      '<button type="button" data-a11y-reset>' + svg(ICON.reset) + '<span>' + w.reset + '</span></button>' +
      '<a href="' + statement + '">' + svg(ICON.doc) + '<span>' + w.statement + '</span></a>' +
      '<a href="' + mail + '">' + svg(ICON.mail) + '<span>' + w.report + '</span></a>' +
      '<p class="a11y-note">' + w.note + '</p></div>';

    d.addEventListener('click', function (e) {
      var t = e.target;
      /* A click on the dim backdrop lands on the dialog itself, outside its box. */
      if (t === d) {
        var r = d.getBoundingClientRect();
        if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) close();
        return;
      }
      var b = t.closest ? t.closest('button') : null;
      if (!b || !d.contains(b)) return;
      if (b.hasAttribute('data-a11y-close')) { close(); return; }
      if (b.hasAttribute('data-a11y-size')) { set('text', +b.getAttribute('data-a11y-size')); return; }
      if (b.hasAttribute('data-a11y-k')) { var k = b.getAttribute('data-a11y-k'); set(k, !on(k)); return; }
      if (b.hasAttribute('data-a11y-reset')) { reset(); }
    });
    d.addEventListener('close', function () {
      if (opener && opener.focus && document.contains(opener)) { try { opener.focus(); } catch (e) { /* ignore */ } }
      opener = null;
    });
    /* Escape closes a modal dialog by itself; Tab stays in it (the rest of the page is inert). */
    return d;
  }

  function sync() {
    if (!dlg) return;
    var b = dlg.querySelectorAll('[data-a11y-size]');
    for (var i = 0; i < b.length; i++) b[i].setAttribute('aria-pressed', String(+b[i].getAttribute('data-a11y-size') === prefs.text));
    var r = dlg.querySelectorAll('[data-a11y-k]');
    for (var j = 0; j < r.length; j++) r[j].setAttribute('aria-pressed', String(on(r[j].getAttribute('data-a11y-k'))));
  }

  function open(from) {
    opener = from || document.activeElement;
    /* Built again each time, so it speaks the page's language of the moment. */
    if (dlg && dlg.parentNode) dlg.parentNode.removeChild(dlg);
    dlg = build();
    document.body.appendChild(dlg);
    if (dlg.showModal) dlg.showModal(); else dlg.setAttribute('open', '');
    var first = dlg.querySelector('[data-a11y-size][aria-pressed="true"]') || dlg.querySelector('button');
    if (first) first.focus();
  }
  function close() {
    if (!dlg) return;
    if (dlg.close && dlg.open) dlg.close();
    else { dlg.removeAttribute('open'); if (opener && opener.focus) opener.focus(); }
  }

  function set(k, v) {
    if (k === 'text') prefs.text = SIZES[v] ? v : 0;
    else prefs[k] = !!v;
    write(prefs);
    apply();
    sync();
    emit();
  }
  function reset() {
    prefs = { text: 0 };
    TOGGLES.forEach(function (k) { prefs[k] = null; });
    try { localStorage.removeItem(KEY); } catch (e) { /* ignore */ }
    apply();
    sync();
    emit();
  }
  function emit() {
    listeners.forEach(function (fn) { try { fn(api.state()); } catch (e) { /* a page's listener failed: not ours */ } });
    try { window.dispatchEvent(new CustomEvent('a11ychange')); } catch (e) { /* old browser */ }
  }

  /* ── dialogs a page draws itself ──
     A11Y.dialogs('.m-dialog') (the app) makes every element that matches,
     now or later, behave as a modal dialog: it is announced as one, with a
     name (its first heading or line) when it has none; focus moves into it
     and Tab stays inside; Escape closes it the way a click outside does (a
     click on what is behind it); and when it goes, focus goes back to where
     it was. */
  var FOCUSABLE = 'a[href],button:not([disabled]),input:not([disabled]):not([type=hidden]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"]),[contenteditable="true"]';
  var stack = [];
  function shown(el) { return !!(el.offsetWidth || el.offsetHeight || el.getClientRects().length); }
  function focusables(el) { return Array.prototype.filter.call(el.querySelectorAll(FOCUSABLE), shown); }
  function nameOf(el) {
    var h = el.querySelector('h1,h2,h3,h4,[data-dialog-title]');
    var t = h ? h.textContent : '';
    if (!t && document.createTreeWalker) {
      var w = document.createTreeWalker(el, 4 /* text */, null);
      var n;
      while ((n = w.nextNode())) { if (n.nodeValue.trim() && !(n.parentNode.closest && n.parentNode.closest('button,[aria-hidden="true"]'))) { t = n.nodeValue; break; } }
    }
    return (t || '').trim().replace(/\s+/g, ' ').slice(0, 90);
  }
  function adopt(el) {
    if (el.__a11yDialog) return;
    el.__a11yDialog = true;
    if (!el.getAttribute('role')) el.setAttribute('role', 'dialog');
    el.setAttribute('aria-modal', 'true');
    /* Where focus was before the dialog: React may have focused a field in
       it already (autoFocus) by the time it is seen here. */
    var back = document.activeElement;
    for (var h = seen.length - 1; h >= 0 && back && el.contains(back); h--) back = seen[h];
    if (back && el.contains(back)) back = null;
    stack.push({ el: el, back: back });
    setTimeout(function () {
      if (!document.contains(el)) return;
      if (!el.hasAttribute('aria-label') && !el.hasAttribute('aria-labelledby')) {
        var t = nameOf(el);
        if (t) el.setAttribute('aria-label', t);
      }
      if (el.contains(document.activeElement)) return;   /* it focused something itself (autoFocus) */
      var f = el.querySelector('[autofocus],[data-autofocus]') || focusables(el)[0];
      if (!f) { el.setAttribute('tabindex', '-1'); f = el; }
      try { f.focus({ preventScroll: true }); } catch (e) { f.focus(); }
    }, 30);
  }
  function release(el) {
    for (var i = stack.length - 1; i >= 0; i--) {
      if (stack[i].el !== el) continue;
      var back = stack[i].back;
      stack.splice(i, 1);
      var a = document.activeElement;
      if (back && back.focus && document.contains(back) && (!a || a === document.body || !document.contains(a))) {
        try { back.focus({ preventScroll: true }); } catch (e) { /* ignore */ }
      }
    }
  }
  var watching = null;
  var seen = [];   /* the last few elements that had focus, newest last */
  function dialogs(selector) {
    if (watching || !window.MutationObserver || !document.body) return;
    watching = selector;
    document.addEventListener('focusin', function (e) {
      if (seen[seen.length - 1] !== e.target) seen.push(e.target);
      if (seen.length > 8) seen.shift();
    }, true);
    var each = function (root, fn) {
      if (root.nodeType !== 1) return;
      if (root.matches && root.matches(selector)) fn(root);
      if (root.querySelectorAll) Array.prototype.forEach.call(root.querySelectorAll(selector), fn);
    };
    new MutationObserver(function (muts) {
      for (var i = 0; i < muts.length; i++) {
        var m = muts[i];
        for (var j = 0; j < m.addedNodes.length; j++) each(m.addedNodes[j], adopt);
        for (var k = 0; k < m.removedNodes.length; k++) {
          var gone = m.removedNodes[k];
          if (gone.nodeType !== 1) continue;
          stack.slice().forEach(function (d) { if (d.el === gone || gone.contains(d.el)) release(d.el); });
        }
      }
    }).observe(document.body, { childList: true, subtree: true });
    each(document.body, adopt);
    document.addEventListener('keydown', function (e) {
      while (stack.length && !document.contains(stack[stack.length - 1].el)) stack.pop();
      var top = stack[stack.length - 1];
      if (!top || (dlg && dlg.open)) return;
      var el = top.el;
      if (e.key === 'Escape') {
        if (e.defaultPrevented) return;
        var t = e.target;
        /* Escape that belongs to something inside: an open list, the code editor. */
        if (t && t.closest && (t.closest('.monaco-editor') || t.closest('[aria-expanded="true"]') || t.tagName === 'SELECT')) return;
        var behind = el.parentElement;
        if (behind) { e.preventDefault(); behind.click(); }
      } else if (e.key === 'Tab') {
        var f = focusables(el);
        if (!f.length) { e.preventDefault(); return; }
        var first = f[0], last = f[f.length - 1], a = document.activeElement;
        if (!el.contains(a)) { e.preventDefault(); first.focus(); }
        else if (e.shiftKey && (a === first || a === el)) { e.preventDefault(); last.focus(); }
        else if (!e.shiftKey && a === last) { e.preventDefault(); first.focus(); }
      }
    });
  }

  var api = {
    open: function () { open(); },
    dialogs: dialogs,
    close: close,
    still: function () { return on('motion'); },
    on: function (fn) { if (typeof fn === 'function') listeners.push(fn); },
    icon: function (cls) { return svg(ICON.access, ' class="' + (cls || 'a11y-icon') + '"'); },
    state: function () {
      var s = { text: SIZES[prefs.text] };
      TOGGLES.forEach(function (k) { s[k] = on(k); });
      return s;
    }
  };
  window.A11Y = api;

  addStyle();
  apply();

  /* The device's own settings can change while the page is open. */
  try {
    ['(prefers-reduced-motion: reduce)', '(prefers-contrast: more)'].forEach(function (q) {
      var m = window.matchMedia(q);
      var fn = function () { apply(); sync(); emit(); };
      if (m.addEventListener) m.addEventListener('change', fn); else if (m.addListener) m.addListener(fn);
    });
  } catch (e) { /* no matchMedia */ }

  /* Any [data-a11y-open] on the page opens the menu, including ones drawn later (the app). */
  document.addEventListener('click', function (e) {
    var t = e.target && e.target.closest ? e.target.closest('[data-a11y-open]') : null;
    if (!t) return;
    e.preventDefault();
    open(t);
  });

  /* Videos that start after the page loads (in view, later) stay paused too,
     unless the visitor pressed play on that one (the page marks it data-user-play). */
  document.addEventListener('play', function (e) {
    var v = e.target;
    if (on('motion') && v && v.tagName === 'VIDEO' && v.muted && (v.loop || v.autoplay) && !v.hasAttribute('data-user-play')) { try { v.pause(); } catch (x) { /* ignore */ } }
  }, true);
})();

/*
  The 8Legs spider (the headset mascot, as agentforge.html draws it in
  mascotMarkPaths / HomeMascot) peeking in from the side of the landing pages.

  Both front pages load this file: landing/index.html on a computer and
  mobile/index.html on a phone. It adds its own styles and drawing, so one
  <script src="/mobile/peek.js" defer> is all a page needs.

  - It sits behind everything: the text and the pictures are drawn over it.
    It never takes a click or a tap.
  - It is always half out of the screen at one side, leaning in.
  - As the page scrolls it ducks out and comes back on the other side, a bit
    higher or lower, and waves hello when it gets there. Every 0.75 of a
    screen scrolled is one swap, so scrolling back brings it back where it was.
  - A page can send it away for good from one point down: mark that element
    data-peek-stop. The phone page does, at its MCP section; the computer
    page has no stop, so the spider stays to the end.
  - While it waits it makes faces: a wink, a look around, its tongue out,
    surprise, another wave. It blinks now and then.

  With reduced motion it stays where it first appears, smiling, and nothing
  moves.
*/
(function () {
  if (!document.body || document.querySelector('.peek-stage')) return;
  /* Reduced motion, or the accessibility menu's "stop animations" (a11y/a11y.js). */
  var still = (window.A11Y && window.A11Y.still()) ||
    (!!window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);

  var INK = '#2B1A06';        /* the face, as in the app */
  var AMBER = '#EF9F27';
  var TONGUE = '#D85A30';

  var css = [
    /* A layer the size of the window, behind the page's content (the page's
       own background and dot grid stay under it). It clips the half of the
       spider that is out of the screen, so nothing scrolls sideways. */
    '.peek-stage { position: fixed; inset: 0; z-index: -1; overflow: hidden; pointer-events: none; }',
    '.peek {',
    '  --peek-size: clamp(108px, 12.5vw, 190px);',
    '  position: absolute; right: 0; top: var(--peek-y, 60%);',
    '  width: var(--peek-size); height: var(--peek-size);',
    '  margin-top: calc(var(--peek-size) * -0.567);',
    '  transform: translateX(35%);',
    '  transition: transform .75s cubic-bezier(.3,1.45,.5,1);',
    '}',
    '.peek[data-side="left"] { right: auto; left: 0; transform: translateX(-35%); }',
    /* Ducking out, and the moment it changes sides while out of sight. */
    '.peek.is-away { transform: translateX(120%); transition: transform .36s cubic-bezier(.55,0,.8,.3); }',
    '.peek[data-side="left"].is-away { transform: translateX(-120%); }',
    '.peek.is-instant { transition: none; }',
    /* Leaning in from the right; on the left the same, mirrored. */
    '.pk-pose { width: 100%; height: 100%; transform: rotate(-28deg); transform-origin: 50% 56.7%; }',
    '.peek[data-side="left"] .pk-pose { transform: scaleX(-1) rotate(-28deg); }',
    /* It leans a little further out and back, all the time. */
    '.pk-bob { width: 100%; height: 100%; transform-origin: 90% 60%; animation: pk-lean 3.8s ease-in-out infinite; }',
    '.pk-bob svg { display: block; width: 100%; height: 100%; overflow: visible; color: #0d0f14; }',
    '@keyframes pk-lean { 0%, 100% { transform: none; } 50% { transform: translateX(-5%) rotate(-4deg); } }',

    /* The faces. Each part says which moods show it (.on-<mood>); the stage
       says which mood is on (data-mood). */
    '.peek svg g, .peek svg path, .peek svg ellipse, .peek svg circle { transform-box: fill-box; transform-origin: center; }',
    '.pk-x { opacity: 0; transition: opacity .12s ease; }',
    '.peek[data-mood="smile"] .on-smile, .peek[data-mood="hello"] .on-hello, .peek[data-mood="wink"] .on-wink,',
    '.peek[data-mood="silly"] .on-silly, .peek[data-mood="wow"] .on-wow, .peek[data-mood="look"] .on-look { opacity: 1; }',
    /* Open eyes blink now and then. */
    '.pk-eye { animation: pk-blink 4.6s ease-in-out infinite; transition: transform .25s cubic-bezier(.34,1.56,.64,1); }',
    '.pk-eye.r { animation-delay: .02s; }',
    '@keyframes pk-blink { 0%, 92%, 100% { transform: scaleY(1); } 95% { transform: scaleY(.08); } }',
    '.pk-pupil { transition: transform .3s ease; }',
    /* Surprise: wide eyes, small pupils in the middle, eyebrows up, and it
       jumps back a little. */
    '.peek[data-mood="wow"] .pk-eye { animation: none; transform: scale(1.16); }',
    '.peek[data-mood="wow"] .pk-pupil.l { transform: translate(1.5px, -1px) scale(.7); }',
    '.peek[data-mood="wow"] .pk-pupil.r { transform: translate(1.5px, -1px) scale(.7); }',
    '.peek[data-mood="wow"] .pk-bob { animation: pk-startle .55s cubic-bezier(.3,1.6,.5,1) both; }',
    '@keyframes pk-startle { 0% { transform: none; } 35% { transform: translateX(9%) rotate(5deg); } 100% { transform: translateX(3%) rotate(2deg); } }',
    /* Looking around: the eyes go one way, then the other. */
    '.peek[data-mood="look"] .pk-pupil { animation: pk-look 2.2s ease-in-out both; }',
    '@keyframes pk-look { 0%, 100% { transform: none; } 22%, 42% { transform: translate(-3px, 1px); } 60%, 84% { transform: translate(3.5px, -1.5px); } }',
    /* Tongue out: a quick wiggle. */
    '.peek[data-mood="silly"] .pk-bob { animation: pk-wiggle .16s ease-in-out 8 alternate; }',
    '@keyframes pk-wiggle { from { transform: rotate(-3deg); } to { transform: rotate(3deg); } }',
    /* Hello: the top leg comes up and waves. */
    '.peek .pk-wave { transform-box: view-box; transform-origin: 50px 58px; transition: transform .3s cubic-bezier(.34,1.56,.64,1); }',
    '.peek[data-mood="hello"] .pk-wave { animation: pk-wave .36s ease-in-out infinite alternate; }',
    '@keyframes pk-wave { from { transform: rotate(28deg); } to { transform: rotate(88deg); } }',

    '@media (prefers-reduced-motion: reduce) {',
    '  .peek, .peek * { animation: none !important; transition: none !important; }',
    '}'
  ].join('\n');

  function leg(d, x, y) {
    return '<path d="' + d + '" fill="none" stroke="' + AMBER + '" stroke-width="6" stroke-linecap="round"/>' +
      '<circle cx="' + x + '" cy="' + y + '" r="4.4" fill="' + AMBER + '"/>';
  }
  /* An open eye: the white and a pupil that looks in, toward the page. */
  function eye(side, cx) {
    var px = cx - 1.6;
    return '<g class="pk-eye ' + side + '">' +
      '<ellipse cx="' + cx + '" cy="62" rx="7.5" ry="9" fill="#fff"/>' +
      '<circle class="pk-pupil ' + side + '" cx="' + px + '" cy="63" r="4.2" fill="' + INK + '"/>' +
      '</g>';
  }
  var line = 'fill="none" stroke="' + INK + '" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"';

  /* The same round spider as the app, in a 120 box with its body at (60,68).
     Its right side is the side that is out of the screen. */
  var svg = '<svg viewBox="0 0 120 120" aria-hidden="true" focusable="false">' +
    /* legs: the far side, then the near side; the top near leg is the one that waves */
    leg('M70,58 C80,42 92,40 100,50', 100, 50) + leg('M72,66 C84,56 98,58 105,68', 105, 68) +
    leg('M72,74 C84,72 96,78 101,88', 101, 88) + leg('M69,82 C76,88 84,96 87,104', 87, 104) +
    leg('M48,66 C36,56 22,58 15,68', 15, 68) + leg('M48,74 C36,72 24,78 19,88', 19, 88) +
    leg('M51,82 C44,88 36,96 33,104', 33, 104) +
    '<g class="pk-wave">' + leg('M50,58 C40,42 28,40 20,50', 20, 50) + '</g>' +
    '<circle cx="60" cy="68" r="25" fill="' + AMBER + '"/>' +
    /* cheeks */
    '<g class="pk-x on-hello on-wink on-silly">' +
      '<ellipse cx="42.5" cy="73" rx="4" ry="2.4" fill="#F0563A" opacity=".35"/>' +
      '<ellipse cx="77.5" cy="73" rx="4" ry="2.4" fill="#F0563A" opacity=".35"/>' +
    '</g>' +
    /* eyes: open (each on its own, for the wink), happy, squeezed */
    '<g class="pk-x on-smile on-wink on-wow on-look">' + eye('l', 51) + '</g>' +
    '<g class="pk-x on-smile on-wow on-look">' + eye('r', 69) + '</g>' +
    '<path class="pk-x on-hello" d="M44.5,63 Q51,55 57.5,63" ' + line + '/>' +
    '<path class="pk-x on-hello on-wink" d="M62.5,63 Q69,55 75.5,63" ' + line + '/>' +
    '<path class="pk-x on-silly" d="M45.5,57 L55,62 L45.5,67 M74.5,57 L65,62 L74.5,67" ' + line + '/>' +
    '<path class="pk-x on-wow" d="M44,49.5 Q50.5,45 57,48.5 M63,48.5 Q69.5,45 76,49.5" ' + line + ' stroke-width="2.4"/>' +
    /* mouths: a smile, a big grin, the tongue out, an O */
    '<g class="pk-x on-smile on-wink on-look">' +
      '<path d="M52,73 Q60,84 68,73 Z" fill="' + INK + '"/><ellipse cx="60" cy="77.4" rx="3.6" ry="2" fill="' + TONGUE + '"/>' +
    '</g>' +
    '<g class="pk-x on-hello">' +
      '<path d="M50,72 Q60,89 70,72 Z" fill="' + INK + '"/><ellipse cx="60" cy="79.2" rx="4.6" ry="2.6" fill="' + TONGUE + '"/>' +
    '</g>' +
    '<g class="pk-x on-silly">' +
      '<path d="M56.2,75.2 h7.6 v4.6 a3.8,3.8 0 0 1 -7.6,0 Z" fill="' + TONGUE + '"/>' +
      '<path d="M60,76.5 v3.6" stroke="#A83F1E" stroke-width="1.1" stroke-linecap="round"/>' +
      '<path d="M51,73 Q60,79 69,73" ' + line + ' stroke-width="2.6"/>' +
    '</g>' +
    '<ellipse class="pk-x on-wow" cx="60" cy="77.5" rx="3.6" ry="4.6" fill="' + INK + '"/>' +
    /* the headset, in the page's ink */
    '<path d="M32,68 A28,28 0 0 1 88,68" fill="none" stroke="currentColor" stroke-width="4.5" stroke-linecap="round"/>' +
    '<rect x="27" y="60" width="10" height="17" rx="4" fill="currentColor"/>' +
    '<rect x="83" y="60" width="10" height="17" rx="4" fill="currentColor"/>' +
    '<path d="M32,76 Q34,90 46,88" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round"/>' +
    '<circle cx="48.5" cy="87.5" r="3.6" fill="currentColor"/>' +
    '</svg>';

  var style = document.createElement('style');
  style.textContent = css;
  document.head.appendChild(style);

  var stage = document.createElement('div');
  stage.className = 'peek-stage';
  stage.setAttribute('aria-hidden', 'true');
  stage.innerHTML = '<div class="peek is-away is-instant" data-side="right" data-mood="smile">' +
    '<div class="pk-pose"><div class="pk-bob">' + svg + '</div></div></div>';
  document.body.insertBefore(stage, document.body.firstChild);
  var peek = stage.firstChild;

  /* Where on the screen it looks in from (its middle, as a share of the
     window's height), swap by swap. */
  var HEIGHTS = [0.6, 0.36, 0.66, 0.42, 0.56, 0.32];
  /* A page can say where the spider bows out: from the element marked
     data-peek-stop on, it stays out of sight (the phone page marks its MCP
     section). It goes once that element's top is halfway up the screen,
     about where the spider is, and comes back when the page is scrolled up
     above it again. */
  var GONE = -2;
  var stop = document.querySelector('[data-peek-stop]');
  function stepNow() {
    if (stop && stop.getBoundingClientRect().top < window.innerHeight * 0.5) return GONE;
    var y = window.pageYOffset || document.documentElement.scrollTop || 0;
    return Math.max(0, Math.floor(y / (Math.max(window.innerHeight, 320) * 0.75)));
  }
  function place(step) {
    peek.setAttribute('data-side', step % 2 ? 'left' : 'right');
    peek.style.setProperty('--peek-y', (HEIGHTS[step % HEIGHTS.length] * 100) + '%');
  }

  if (still) {
    /* No motion: it stays where it first appears, only out of sight past
       the page's stop. */
    var stay = function () { peek.classList.toggle('is-away', stepNow() === GONE); };
    place(0);
    stay();
    if (stop) {
      window.addEventListener('scroll', stay, { passive: true });
      window.addEventListener('resize', stay);
    }
    return;
  }

  /* Faces, one at a time, with its plain smile in between. */
  var MOODS = ['wink', 'look', 'silly', 'wow', 'hello'];
  var next = 0, moodTimer = null;
  function mood(name, hold) {
    clearTimeout(moodTimer);
    peek.setAttribute('data-mood', name);
    moodTimer = setTimeout(function () {
      peek.setAttribute('data-mood', 'smile');
      moodTimer = setTimeout(function () {
        mood(MOODS[next], MOODS[next] === 'look' ? 2300 : 1900);
        next = (next + 1) % MOODS.length;
      }, 1500 + Math.random() * 1300);
    }, hold);
  }

  /* Out at one side, in at the other. While it is on its way, more
     scrolling only changes where it ends up. */
  var shown = -1, want = 0, moving = false;
  function go() {
    if (moving || want === shown) return;
    moving = true;
    var out = shown < 0;   /* not in yet, or gone past the stop */
    if (!out) peek.classList.add('is-away');
    if (want === GONE) {
      clearTimeout(moodTimer);
      shown = GONE;
      setTimeout(function () { moving = false; go(); }, 380);
      return;
    }
    setTimeout(function () {
      var step = want;
      peek.classList.add('is-instant');
      place(step);
      void peek.offsetWidth;
      peek.classList.remove('is-instant', 'is-away');
      shown = step;
      mood('hello', 1900);
      setTimeout(function () { moving = false; go(); }, 700);
    }, shown === -1 ? 600 : out ? 0 : 380);
  }

  var queued = false;
  function onScroll() {
    if (queued) return;
    queued = true;
    requestAnimationFrame(function () { queued = false; want = stepNow(); go(); });
  }
  window.addEventListener('scroll', onScroll, { passive: true });
  window.addEventListener('resize', onScroll);
  want = stepNow();
  go();

  /* "Stop animations" chosen while it plays: it leaves, and stays away until the next visit. */
  if (window.A11Y) window.A11Y.on(function (s) {
    if (!s.motion) return;
    clearTimeout(moodTimer);
    window.removeEventListener('scroll', onScroll);
    window.removeEventListener('resize', onScroll);
    peek.classList.add('is-away');
  });
})();

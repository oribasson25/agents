import { avatarSvg, markColor } from './_mark.js';
import { readablePair } from './_contrast.js';

/*
 * The page of a chatbot's video call (api/video/[agentId].js), as the server
 * writes it. Everything of the chatbot's goes in as text: its name through
 * he(), and the settings the script needs as JSON that cannot close the
 * <script> it sits in (js()). The script is the platform's own file,
 * mobile/video-call.js, and the CSP lets nothing else run.
 */

function he(s) {
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function js(value) {
  return JSON.stringify(value === undefined ? null : value)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

const hexColor = (value, fallback) => {
  const v = String(value || '').trim();
  return /^#[0-9a-f]{6}$/i.test(v) ? v : fallback;
};

/* What the page says, in the call's language. {name} is the chatbot's name. */
export const STRINGS = {
  en: {
    start: 'Start video call',
    notice: '{name} will hear you, and see what you choose to show with your camera or by sharing your screen. Pictures are not saved.',
    noticeCamera: '{name} will hear you, and see what you choose to show with your camera. Pictures are not saved.',
    noticeScreen: '{name} will hear you, and see your screen when you choose to share it. Pictures are not saved.',
    screenComputer: 'Screen sharing works from a computer. From this device, {name} will only hear you.',
    connecting: 'Connecting…',
    listening: 'Listening',
    hearing: 'Listening…',
    thinking: 'Thinking…',
    speaking: 'Speaking',
    sees: 'Visible to the agent',
    showHint: 'Turn on the camera or share your screen to show something',
    showHintCamera: 'Turn on the camera to show something',
    showHintScreen: 'Share your screen to show something',
    mic: 'Mute', micOn: 'Unmute',
    camera: 'Camera', cameraOff: 'Turn off camera',
    flip: 'Switch camera',
    screen: 'Share screen', screenOff: 'Stop sharing',
    end: 'End call',
    ended: 'Call ended.',
    timeUp: 'The call reached its time limit.',
    again: 'Call again',
    noMic: 'The microphone was not allowed. Allow it in the browser and try again.',
    micFail: 'The microphone could not be opened.',
    noCamera: 'The camera was not allowed. Allow it in the browser, or go on without it.',
    noScreen: 'Screen sharing is not available here.',
    unsupported: 'This browser cannot make video calls. Try Chrome, Safari or Edge.',
    busy: 'Too many calls right now. Try again in a minute.',
    unavailable: 'The agent is not available right now.',
    muted: 'Muted',
  },
  he: {
    start: 'התחלת שיחת וידאו',
    notice: '{name} ישמע אתכם ויראה את מה שתבחרו להראות במצלמה או בשיתוף מסך. התמונות לא נשמרות.',
    noticeCamera: '{name} ישמע אתכם ויראה את מה שתבחרו להראות במצלמה. התמונות לא נשמרות.',
    noticeScreen: '{name} ישמע אתכם ויראה את המסך כשתבחרו לשתף אותו. התמונות לא נשמרות.',
    screenComputer: 'שיתוף מסך עובד ממחשב. מהמכשיר הזה {name} רק ישמע אתכם.',
    connecting: 'מתחברים…',
    listening: 'מקשיב',
    hearing: 'מקשיב…',
    thinking: 'חושב…',
    speaking: 'מדבר',
    sees: 'הסוכן רואה את זה',
    showHint: 'הפעילו מצלמה או שתפו מסך כדי להראות משהו',
    showHintCamera: 'הפעילו מצלמה כדי להראות משהו',
    showHintScreen: 'שתפו מסך כדי להראות משהו',
    mic: 'השתקה', micOn: 'ביטול השתקה',
    camera: 'מצלמה', cameraOff: 'כיבוי מצלמה',
    flip: 'החלפת מצלמה',
    screen: 'שיתוף מסך', screenOff: 'הפסקת שיתוף',
    end: 'סיום שיחה',
    ended: 'השיחה הסתיימה.',
    timeUp: 'השיחה הגיעה למגבלת הזמן.',
    again: 'שיחה חדשה',
    noMic: 'לא התקבלה גישה למיקרופון. אשרו אותה בדפדפן ונסו שוב.',
    micFail: 'לא הצלחנו לפתוח את המיקרופון.',
    noCamera: 'לא התקבלה גישה למצלמה. אשרו אותה בדפדפן, או המשיכו בלעדיה.',
    noScreen: 'שיתוף מסך לא זמין כאן.',
    unsupported: 'הדפדפן הזה לא תומך בשיחות וידאו. נסו את Chrome, Safari או Edge.',
    busy: 'יש יותר מדי שיחות כרגע. נסו שוב בעוד דקה.',
    unavailable: 'הסוכן לא זמין כרגע.',
    muted: 'מושתק',
  },
};

/* In Hebrew the agent speaks of itself as a woman or a man (its Voice call tab): the page does too. */
const HE_FEMALE = {
  notice: '{name} תשמע אתכם ותראה את מה שתבחרו להראות במצלמה או בשיתוף מסך. התמונות לא נשמרות.',
  noticeCamera: '{name} תשמע אתכם ותראה את מה שתבחרו להראות במצלמה. התמונות לא נשמרות.',
  noticeScreen: '{name} תשמע אתכם ותראה את המסך כשתבחרו לשתף אותו. התמונות לא נשמרות.',
  screenComputer: 'שיתוף מסך עובד ממחשב. מהמכשיר הזה {name} רק תשמע אתכם.',
  listening: 'מקשיבה',
  hearing: 'מקשיבה…',
  thinking: 'חושבת…',
  speaking: 'מדברת',
  sees: 'הסוכנת רואה את זה',
  unavailable: 'הסוכנת לא זמינה כרגע.',
};

export function stringsFor(lang, gender) {
  if (lang !== 'he') return STRINGS.en;
  return gender === 'female' ? { ...STRINGS.he, ...HE_FEMALE } : STRINGS.he;
}

/* The call's language: as its Voice call tab says, or, for "either", the opening message's. */
function pageLanguage(setup, query) {
  if (setup.settings.language === 'he' || setup.settings.language === 'en') return setup.settings.language;
  if (query.lang === 'he' || query.lang === 'en') return query.lang;
  return /[֐-׿]/.test(String(setup.base.openingMessage || '')) ? 'he' : 'en';
}

/* The buttons' pictures: line icons in the page's ink, no colour (mono icons, as everywhere on the platform). */
const ICON = {
  mic: '<path d="M12 3a3 3 0 0 0-3 3v6a3 3 0 0 0 6 0V6a3 3 0 0 0-3-3z"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3"/>',
  micOff: '<path d="M9 9v3a3 3 0 0 0 5.1 2.1M15 9.3V6a3 3 0 0 0-5.7-1.3"/><path d="M5 11a7 7 0 0 0 11.3 5.5M19 11a7 7 0 0 1-.6 2.8M12 18v3M3 3l18 18"/>',
  camera: '<path d="M15 10l5-3v10l-5-3z"/><rect x="3" y="6" width="12" height="12" rx="2"/>',
  flip: '<path d="M4 8h12l-3-3M20 16H8l3 3"/>',
  screen: '<rect x="3" y="4" width="18" height="12" rx="2"/><path d="M8 20h8M12 16v4"/>',
  end: '<path d="M4.5 14.5c4.6-4 10.4-4 15 0l-2 2.5-3-1.2v-2.3a9 9 0 0 0-5 0v2.3l-3 1.2z"/>',
};
const icon = (d) => `<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;

export function videoPage({ agentId, setup, query = {}, nonce }) {
  const lang = pageLanguage(setup, query);
  const t = stringsFor(lang, setup.settings.gender);
  const name = String(setup.base.name || '').trim().slice(0, 80) || (lang === 'he' ? 'הסוכן' : 'The agent');
  const mark = markColor(setup.base.avatar);
  const accent = hexColor(query.accent, mark);
  /* The start button's words on the accent read 4.5:1 or better (api/_contrast.js). */
  const go = readablePair(accent, '#111111');
  const { camera, screen } = setup.video;
  const notice = (camera && screen ? t.notice : camera ? t.noticeCamera : t.noticeScreen).replace('{name}', name);
  const config = {
    agentId,
    endpoint: `/api/video/${encodeURIComponent(agentId)}`,
    lang,
    name,
    camera,
    screen,
    opening: !!setup.opening,
    interrupt: setup.settings.interrupt,
    /* What is heard while it thinks, and the office behind the call (mobile/call-sounds.js). */
    sounds: { thinkingSound: setup.settings.thinkingSound, background: setup.settings.background },
    strings: t,
    icons: ICON,
  };
  return `<!DOCTYPE html>
<html lang="${lang}" dir="${lang === 'he' ? 'rtl' : 'ltr'}">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<meta name="robots" content="noindex">
<title>${he(name)}</title>
<style>
*{box-sizing:border-box;margin:0;padding:0}
:root{--accent:${accent};--ink:#f4f5f8;--muted:#9aa1b2;--bg:#0b0d12;--panel:#151821;--line:#262a36;--danger:#e5484d;--lvl:0}
html,body{height:100%}
body{background:var(--bg);color:var(--ink);font-family:system-ui,-apple-system,'Segoe UI',Arial,sans-serif;display:flex;flex-direction:column;overflow:hidden;-webkit-font-smoothing:antialiased}
button{font:inherit;color:inherit;border:none;background:none;cursor:pointer}
button:disabled{opacity:.4;cursor:default}
:focus-visible{outline:2px solid var(--ink);outline-offset:3px}
#stage{position:relative;flex:1;min-height:0;display:flex;align-items:center;justify-content:center;overflow:hidden;background:#000}
#view{position:absolute;inset:0;width:100%;height:100%;object-fit:contain;background:#000;display:none}
#view.on{display:block}
#view.mirror{transform:scaleX(-1)}
.agent{display:flex;flex-direction:column;align-items:center;gap:14px;text-align:center;padding:16px}
.face{position:relative;display:flex;align-items:center;justify-content:center;border-radius:50%;background:var(--panel);transition:box-shadow .08s linear}
.face svg{display:block}
#big .face{width:148px;height:148px;transform:scale(calc(1 + var(--lvl) * .06));box-shadow:0 0 0 calc(var(--lvl) * 14px) color-mix(in srgb,var(--accent) 35%,transparent)}
#big .nm{font-weight:650;font-size:17px}
#big .hint{font-size:13px;color:var(--muted);max-width:280px;line-height:1.5}
#pip{position:absolute;top:12px;inset-inline-end:12px;display:none;flex-direction:column;align-items:center;gap:4px}
#pip .face{width:64px;height:64px;box-shadow:0 0 0 calc(2px + var(--lvl) * 8px) color-mix(in srgb,var(--accent) 55%,transparent)}
#pip .nm{font-size:11px;font-weight:600;max-width:90px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;text-shadow:0 1px 3px #000}
body.showing #pip{display:flex}
body.showing #big{display:none}
#sees{position:absolute;top:12px;inset-inline-start:12px;display:none;align-items:center;gap:6px;font-size:12px;font-weight:600;padding:5px 10px;border-radius:999px;background:rgba(0,0,0,.6)}
#sees::before{content:'';width:8px;height:8px;border-radius:50%;background:var(--danger)}
body.showing #sees{display:flex}
#caption{position:absolute;left:12px;right:12px;bottom:12px;display:none;justify-content:center;pointer-events:none}
#caption span{max-width:640px;font-size:15px;line-height:1.45;padding:8px 12px;border-radius:10px;background:rgba(0,0,0,.66);unicode-bidi:plaintext}
#caption.on{display:flex}
#bar{flex-shrink:0;display:flex;flex-direction:column;gap:10px;padding:12px 12px calc(12px + env(safe-area-inset-bottom));background:var(--panel);border-top:1px solid var(--line)}
#status{display:flex;align-items:center;justify-content:center;gap:8px;font-size:13px;color:var(--muted);min-height:18px}
#clock{font-variant-numeric:tabular-nums;color:var(--ink);font-weight:600}
#controls{display:flex;justify-content:center;gap:12px}
.ctl{width:52px;height:52px;border-radius:50%;display:flex;align-items:center;justify-content:center;background:#232735}
.ctl[aria-pressed="true"]{background:var(--ink);color:#0b0d12}
.ctl.off{background:#3a2326;color:#ffb4b6}
.ctl.hang{background:var(--danger);color:#fff}
.ctl[hidden]{display:none}
#intro{position:absolute;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:16px;padding:24px;text-align:center;background:var(--bg);z-index:5}
#intro .face{width:120px;height:120px}
#intro .nm{font-weight:700;font-size:19px}
#intro p{font-size:13.5px;color:var(--muted);max-width:340px;line-height:1.55}
#go{background:${go.bg};color:${go.fg};font-weight:700;font-size:15px;padding:12px 22px;border-radius:999px}
#msg{font-size:13px;color:#ffb4b6;max-width:340px;line-height:1.5;min-height:1em}
body.live #intro{display:none}
body:not(.live) #bar{display:none}
@media (max-width:420px){.ctl{width:46px;height:46px}#big .face{width:120px;height:120px}}
@media (prefers-reduced-motion:reduce){#big .face,#pip .face{transform:none;transition:none}}
</style>
</head>
<body>
<main id="stage">
  <video id="view" playsinline muted autoplay></video>
  <div id="big" class="agent">
    <div class="face">${avatarSvg(mark, 108)}</div>
    <div class="nm">${he(name)}</div>
    <div class="hint" id="hint">${he(camera && screen ? t.showHint : camera ? t.showHintCamera : t.showHintScreen)}</div>
  </div>
  <div id="pip" class="agent"><div class="face">${avatarSvg(mark, 46)}</div><div class="nm">${he(name)}</div></div>
  <div id="sees">${he(t.sees)}</div>
  <div id="caption"><span id="captionText"></span></div>
  <div id="intro">
    <div class="face">${avatarSvg(mark, 88)}</div>
    <div class="nm">${he(name)}</div>
    <p id="notice">${he(notice)}</p>
    <button id="go" type="button">${he(t.start)}</button>
    <div id="msg" role="status"></div>
  </div>
</main>
<div id="bar">
  <div id="status"><span id="statusText" role="status"></span><span id="clock"></span></div>
  <div id="controls">
    <button class="ctl" id="micBtn" type="button" title="${he(t.mic)}" aria-label="${he(t.mic)}" aria-pressed="false">${icon(ICON.mic)}</button>
    <button class="ctl" id="camBtn" type="button" title="${he(t.camera)}" aria-label="${he(t.camera)}" aria-pressed="false"${camera ? '' : ' hidden'}>${icon(ICON.camera)}</button>
    <button class="ctl" id="flipBtn" type="button" title="${he(t.flip)}" aria-label="${he(t.flip)}" hidden>${icon(ICON.flip)}</button>
    <button class="ctl" id="scrBtn" type="button" title="${he(t.screen)}" aria-label="${he(t.screen)}" aria-pressed="false"${screen ? '' : ' hidden'}>${icon(ICON.screen)}</button>
    <button class="ctl hang" id="endBtn" type="button" title="${he(t.end)}" aria-label="${he(t.end)}">${icon(ICON.end)}</button>
  </div>
</div>
<script type="application/json" id="vc-config">${js(config)}</script>
<script src="/mobile/rnnoise.js" nonce="${nonce}"></script>
<script src="/mobile/call-sounds.js" nonce="${nonce}"></script>
<script src="/mobile/video-call.js" nonce="${nonce}"></script>
</body>
</html>`;
}

/** The page when the chatbot has no video calls (or is not there). */
export function offPage() {
  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>Video call</title>
<style>body{margin:0;height:100vh;display:flex;align-items:center;justify-content:center;background:#0b0d12;color:#9aa1b2;font-family:system-ui,-apple-system,'Segoe UI',Arial,sans-serif;font-size:14px;text-align:center;padding:24px}</style>
</head><body><div><div>Video calls are not available here.</div><div dir="rtl" style="margin-top:6px">שיחות וידאו לא זמינות כאן.</div></div></body></html>`;
}

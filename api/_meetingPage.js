/*
 * The page of a meeting (api/meet/[code].js), as the server writes it: the
 * door (name, language, camera and microphone), the wait for the host, and
 * the room. Everything of the meeting's goes in as text: its title through
 * he(), and what the script needs as JSON that cannot close the <script> it
 * sits in (js()). The script is the platform's own, mobile/meeting.js, with
 * LiveKit's browser library (mobile/livekit-client.js, Apache-2.0) and the
 * call recorder (mobile/call-recording.js); the CSP lets nothing else run.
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

/* The languages people speak and hear, each in its own words. */
export const LANGUAGE_LABELS = { he: 'עברית', en: 'English', ar: 'العربية', ru: 'Русский', es: 'Español' };

export const STRINGS = {
  en: {
    joinTitle: 'Join the meeting',
    hostTitle: 'You are the host',
    yourName: 'Your name',
    namePh: 'How the others will see you',
    iSpeak: 'I speak',
    ask: 'Ask to join',
    start: 'Start the meeting',
    enter: 'Join',
    camera: 'Camera', cameraOff: 'Turn camera off', cameraOn: 'Turn camera on',
    mic: 'Microphone', micOff: 'Mute', micOn: 'Unmute',
    screen: 'Share screen', screenOff: 'Stop sharing',
    headphones: 'Headphones keep translations from echoing back.',
    approval: 'The host lets each person in.',
    waiting: 'Waiting for the host to let you in…',
    notStarted: 'The host has not started the meeting yet. You will come in once they let you in.',
    denied: 'The host did not let you in.',
    askAgain: 'Ask again',
    cancel: 'Cancel',
    removed: 'The host took you out of this meeting.',
    locked: 'The host locked the meeting: no one new can come in.',
    full: 'The meeting is full.',
    ended: 'The meeting has ended.',
    left: 'You left the meeting.',
    rejoin: 'Join again',
    dropped: 'The connection dropped.',
    reconnecting: 'Reconnecting…',
    timeUp: 'The meeting reached its hour.',
    endsSoon: 'The meeting ends in 5 minutes.',
    summaryInApp: 'The transcript and summary are in 8Legs, under Meetings.',
    leave: 'Leave',
    endAll: 'End for everyone',
    endAsk: 'End the meeting for everyone?',
    people: 'People',
    hear: 'Hearing and translation',
    captions: 'Captions',
    transcript: 'Transcript',
    recording: 'Recording',
    you: 'you',
    host: 'host',
    wantsIn: 'wants to join',
    letIn: 'Let in',
    notNow: 'Not now',
    remove: 'Remove',
    lock: 'Lock the meeting',
    lockHint: 'No one new can ask to join',
    waitingList: 'Waiting to join',
    inMeeting: 'In the meeting',
    nobodyWaiting: 'No one is waiting.',
    speaks: 'Speaks {lang}',
    original: 'Original',
    voice: 'Translated voice',
    textOnly: 'Translated captions',
    into: 'Into',
    woman: 'Woman',
    man: 'Man',
    showCaptions: 'Show captions',
    nobodyElse: 'When others join, choose here how you hear each of them.',
    noTranslate: 'Translation is off in this meeting.',
    ai: 'AI',
    aiTranscribe: 'Transcript',
    aiTranslate: 'Live translation',
    aiSummary: 'Summary at the end',
    aiOffHint: 'Off costs nothing.',
    tapToHear: 'Tap to hear the meeting',
    noMic: 'The microphone was not allowed. You can still join and listen.',
    noCamera: 'The camera was not allowed.',
    unsupported: 'This browser cannot join meetings. Try Chrome, Safari or Edge.',
    notFound: 'This meeting link is not valid.',
    tooMany: 'Too many tries. Wait a minute and try again.',
    failed: 'Something went wrong. Try again.',
    translating: 'translating…',
    noAi: 'Translation is not available right now.',
    copyLink: 'Copy link',
    copied: 'Copied',
    minutesLeft: '{n} min left',
  },
  he: {
    joinTitle: 'הצטרפות לפגישה',
    hostTitle: 'הפגישה שלך',
    yourName: 'השם שלך',
    namePh: 'איך האחרים יראו אותך',
    iSpeak: 'השפה שלי',
    ask: 'בקשה להצטרף',
    start: 'התחלת הפגישה',
    enter: 'כניסה',
    camera: 'מצלמה', cameraOff: 'כיבוי מצלמה', cameraOn: 'הפעלת מצלמה',
    mic: 'מיקרופון', micOff: 'השתקה', micOn: 'ביטול השתקה',
    screen: 'שיתוף מסך', screenOff: 'הפסקת שיתוף',
    headphones: 'עם אוזניות התרגום לא חוזר כהד.',
    approval: 'מנהל הפגישה מאשר כל מי שנכנס.',
    waiting: 'ממתינים שמנהל הפגישה יכניס אותך…',
    notStarted: 'הפגישה עוד לא התחילה. הכניסה תיפתח כשמנהל הפגישה יאשר.',
    denied: 'מנהל הפגישה לא אישר את הכניסה.',
    askAgain: 'לבקש שוב',
    cancel: 'ביטול',
    removed: 'מנהל הפגישה הוציא אותך מהפגישה.',
    locked: 'מנהל הפגישה נעל אותה: אי אפשר להצטרף עכשיו.',
    full: 'הפגישה מלאה.',
    ended: 'הפגישה הסתיימה.',
    left: 'יצאת מהפגישה.',
    rejoin: 'להצטרף שוב',
    dropped: 'החיבור נפל.',
    reconnecting: 'מתחברים מחדש…',
    timeUp: 'הפגישה הגיעה לשעה שלה.',
    endsSoon: 'הפגישה תסתיים בעוד 5 דקות.',
    summaryInApp: 'התמלול והסיכום נמצאים ב-8Legs, במסך פגישות.',
    leave: 'יציאה',
    endAll: 'סיום לכולם',
    endAsk: 'לסיים את הפגישה לכולם?',
    people: 'משתתפים',
    hear: 'שמיעה ותרגום',
    captions: 'כתוביות',
    transcript: 'תמלול',
    recording: 'מוקלט',
    you: 'אני',
    host: 'מנהל הפגישה',
    wantsIn: 'רוצה להצטרף',
    letIn: 'אישור',
    notNow: 'לא עכשיו',
    remove: 'הוצאה',
    lock: 'נעילת הפגישה',
    lockHint: 'אף אחד חדש לא יוכל לבקש להצטרף',
    waitingList: 'ממתינים להצטרף',
    inMeeting: 'בפגישה',
    nobodyWaiting: 'אין ממתינים.',
    speaks: 'שפה: {lang}',
    original: 'מקור',
    voice: 'קול מתורגם',
    textOnly: 'כתוביות מתורגמות',
    into: 'לשפה',
    woman: 'אישה',
    man: 'גבר',
    showCaptions: 'להציג כתוביות',
    nobodyElse: 'כשאחרים יצטרפו, כאן בוחרים איך לשמוע כל אחד מהם.',
    noTranslate: 'התרגום כבוי בפגישה הזו.',
    ai: 'AI',
    aiTranscribe: 'תמלול',
    aiTranslate: 'תרגום חי',
    aiSummary: 'סיכום בסוף',
    aiOffHint: 'כבוי לא עולה כלום.',
    tapToHear: 'לחצו כדי לשמוע את הפגישה',
    noMic: 'לא התקבלה גישה למיקרופון. אפשר להצטרף ולהקשיב.',
    noCamera: 'לא התקבלה גישה למצלמה.',
    unsupported: 'הדפדפן הזה לא יכול להצטרף לפגישות. נסו את Chrome, Safari או Edge.',
    notFound: 'הקישור לפגישה לא תקין.',
    tooMany: 'יותר מדי ניסיונות. חכו דקה ונסו שוב.',
    failed: 'משהו השתבש. נסו שוב.',
    translating: 'מתרגם…',
    noAi: 'התרגום לא זמין כרגע.',
    copyLink: 'העתקת קישור',
    copied: 'הועתק',
    minutesLeft: 'נותרו {n} דק׳',
  },
};

/* The page's language: ?lang=, else the browser's (Hebrew or English). */
export function pageLanguage(req) {
  const q = req && req.query && req.query.lang;
  if (q === 'he' || q === 'en') return q;
  const accept = String((req && req.headers && req.headers['accept-language']) || '').toLowerCase();
  return /^(he|iw)\b/.test(accept) ? 'he' : 'en';
}

/* Line icons in the page's ink (mono, as everywhere on the platform). */
const ICON = {
  mic: '<path d="M12 3a3 3 0 0 0-3 3v6a3 3 0 0 0 6 0V6a3 3 0 0 0-3-3z"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3"/>',
  micOff: '<path d="M9 9v3a3 3 0 0 0 5.1 2.1M15 9.3V6a3 3 0 0 0-5.7-1.3"/><path d="M5 11a7 7 0 0 0 11.3 5.5M19 11a7 7 0 0 1-.6 2.8M12 18v3M3 3l18 18"/>',
  camera: '<path d="M15 10l5-3v10l-5-3z"/><rect x="3" y="6" width="12" height="12" rx="2"/>',
  cameraOff: '<path d="M15 10l5-3v10l-5-3z"/><path d="M13 6H5a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h8a2 2 0 0 0 2-2v-3M3 3l18 18"/>',
  screen: '<rect x="3" y="4" width="18" height="12" rx="2"/><path d="M8 20h8M12 16v4"/>',
  captions: '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="M7 12h3M13 12h4M7 15h6M15 15h2"/>',
  hear: '<path d="M4 5h8M8 3v2M6 5c0 4 3 7 6 8M10 5c0 3-2 6-6 8"/><path d="M13 21l4-9 4 9M14.5 18h5"/>',
  people: '<circle cx="9" cy="8" r="3"/><path d="M3 19c0-3.3 2.7-6 6-6s6 2.7 6 6"/><path d="M16 5.5a3 3 0 0 1 0 5.5M18 13.5c1.8.8 3 2.6 3 4.5"/>',
  leave: '<path d="M4.5 14.5c4.6-4 10.4-4 15 0l-2 2.5-3-1.2v-2.3a9 9 0 0 0-5 0v2.3l-3 1.2z"/>',
  close: '<path d="M6 6l12 12M18 6L6 18"/>',
  lock: '<rect x="5" y="11" width="14" height="9" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/>',
  link: '<path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1"/><path d="M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1"/>',
};
const icon = (d, size = 22) => `<svg viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;

/** The meeting's page. `meeting` is pageMeeting's, with its code. */
export function meetingPage({ code, meeting, lang, nonce }) {
  const t = STRINGS[lang] || STRINGS.en;
  const title = meeting.title || (lang === 'he' ? 'פגישה' : 'Meeting');
  const config = {
    code,
    endpoint: `/api/meet/${encodeURIComponent(code)}`,
    lang,
    title,
    meeting,
    languages: Object.entries(LANGUAGE_LABELS).map(([id, label]) => ({ id, label })),
    strings: t,
    icons: ICON,
  };
  return `<!DOCTYPE html>
<html lang="${lang}" dir="${lang === 'he' ? 'rtl' : 'ltr'}">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<meta name="robots" content="noindex">
<meta name="referrer" content="no-referrer">
<title>${he(title)}</title>
<style>
@font-face{font-family:Heebo;src:url(/fonts/Heebo.ttf) format('truetype');font-weight:100 900;font-display:swap}
*{box-sizing:border-box;margin:0;padding:0}
:root{--ink:#f4f5f8;--muted:#9aa1b2;--bg:#0b0d12;--stage:#13161c;--panel:#1c2029;--line:#272c37;--chip:#2c313d;--amber:#f5a524;--danger:#e5484d;--ok:#3fb950}
html,body{height:100%}
body{background:var(--bg);color:var(--ink);font-family:Heebo,system-ui,-apple-system,'Segoe UI',Arial,sans-serif;-webkit-font-smoothing:antialiased;overflow:hidden}
button,input,select{font:inherit;color:inherit}
button{border:none;background:none;cursor:pointer}
button:disabled{opacity:.4;cursor:default}
[hidden]{display:none!important}
.screen{position:fixed;inset:0;display:none}
body[data-view="door"] #door,body[data-view="wait"] #wait,body[data-view="room"] #room,body[data-view="over"] #over{display:flex}
/* the door */
#door,#wait,#over{align-items:center;justify-content:center;padding:24px;overflow:auto}
.card{width:100%;max-width:420px;display:flex;flex-direction:column;gap:16px}
.card h1{font-size:22px;font-weight:700;line-height:1.3;unicode-bidi:plaintext}
.card .sub{font-size:14px;color:var(--muted);line-height:1.5}
#preview{position:relative;aspect-ratio:16/10;border-radius:14px;background:var(--stage);overflow:hidden;display:flex;align-items:center;justify-content:center}
#preview video{position:absolute;inset:0;width:100%;height:100%;object-fit:cover;transform:scaleX(-1)}
#preview .initials{font-size:34px;font-weight:700;color:var(--muted)}
#preview .tools{position:absolute;bottom:10px;left:0;right:0;display:flex;justify-content:center;gap:10px}
.round{width:44px;height:44px;border-radius:50%;display:flex;align-items:center;justify-content:center;background:rgba(28,32,41,.9)}
.round.off{background:#3a2326;color:#ffb4b6}
label.field{display:flex;flex-direction:column;gap:6px;font-size:13px;color:var(--muted)}
.field input,.field select{background:var(--panel);border:1px solid var(--line);border-radius:10px;padding:11px 12px;font-size:15px;color:var(--ink);unicode-bidi:plaintext}
.field input:focus,.field select:focus{outline:2px solid var(--amber);outline-offset:1px}
:focus-visible{outline:2px solid var(--amber);outline-offset:2px}
.primary{display:inline-flex;align-items:center;gap:8px;font-weight:700;font-size:16px;padding:6px 0;color:var(--ink);align-self:flex-start}
.primary::before{content:'';width:8px;height:8px;border-radius:50%;background:var(--amber)}
.textbtn{font-weight:600;font-size:14px;color:var(--ink);padding:6px 0}
.textbtn.muted{color:var(--muted);font-weight:500}
.note{font-size:12.5px;color:var(--muted);line-height:1.5}
.msg{font-size:13.5px;color:#ffb4b6;line-height:1.5;min-height:1em}
.dots::after{content:'';display:inline-block;width:1.2em;text-align:start;animation:dots 1.4s steps(4,end) infinite}
@keyframes dots{0%{content:''}25%{content:'.'}50%{content:'..'}75%{content:'...'}}
/* the room */
#room{flex-direction:column}
#top{flex-shrink:0;display:flex;align-items:center;gap:12px;padding:10px 14px;font-size:13px;color:var(--muted)}
#top .ttl{color:var(--ink);font-weight:600;font-size:14px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;unicode-bidi:plaintext;min-width:0}
#top .sp{flex:1}
#clock{font-variant-numeric:tabular-nums;color:var(--ink);font-weight:600}
.chip{display:inline-flex;align-items:center;gap:6px;padding:3px 9px;border-radius:999px;background:var(--chip);font-size:12px;font-weight:600;color:var(--ink);white-space:nowrap}
.chip.rec::before{content:'';width:7px;height:7px;border-radius:50%;background:var(--danger)}
#main{position:relative;flex:1;min-height:0;display:flex}
#stagewrap{position:relative;flex:1;min-width:0;display:flex;flex-direction:column;padding:0 10px 10px;gap:8px}
#share{position:relative;flex:1;min-height:0;border-radius:12px;background:#000;overflow:hidden;display:none}
#share video{width:100%;height:100%;object-fit:contain}
#share .nm{position:absolute;top:8px;inset-inline-start:8px}
body.sharing #share{display:block}
#grid{flex:1;min-height:0;display:grid;gap:8px;grid-template-columns:repeat(var(--cols,2),1fr);grid-auto-rows:1fr}
body.sharing #grid{flex:0 0 120px;grid-template-columns:none;grid-auto-flow:column;grid-auto-columns:160px;overflow-x:auto}
.tile{position:relative;border-radius:12px;background:var(--stage);overflow:hidden;display:flex;align-items:center;justify-content:center;min-height:0;box-shadow:0 0 0 0 transparent;transition:box-shadow .12s}
.tile.talking{box-shadow:0 0 0 3px var(--amber) inset}
.tile video{position:absolute;inset:0;width:100%;height:100%;object-fit:cover}
.tile.me video{transform:scaleX(-1)}
.tile .initials{width:64px;height:64px;border-radius:50%;background:var(--chip);display:flex;align-items:center;justify-content:center;font-size:24px;font-weight:700;color:var(--muted)}
.nm{position:absolute;bottom:8px;inset-inline-start:8px;max-width:calc(100% - 16px);display:flex;align-items:center;gap:6px;padding:3px 8px;border-radius:8px;background:rgba(0,0,0,.6);font-size:12.5px;font-weight:600;white-space:nowrap;overflow:hidden}
.nm span{overflow:hidden;text-overflow:ellipsis;unicode-bidi:plaintext}
.nm .lang{color:var(--muted);font-weight:500}
.nm svg{flex-shrink:0}
.tile .tr{position:absolute;top:8px;inset-inline-end:8px}
#captions{position:absolute;left:12px;right:12px;bottom:14px;display:flex;flex-direction:column;align-items:center;gap:4px;pointer-events:none;z-index:3}
#captions div{max-width:760px;font-size:15.5px;line-height:1.45;padding:6px 12px;border-radius:10px;background:rgba(0,0,0,.72);unicode-bidi:plaintext;text-align:start}
#captions b{font-weight:600;color:var(--amber);margin-inline-end:6px}
#side{flex:0 0 340px;display:none;flex-direction:column;background:var(--panel);border-inline-start:1px solid var(--line);min-height:0}
body.panel #side{display:flex}
#side header{display:flex;align-items:center;gap:6px;padding:10px 12px;border-bottom:1px solid var(--line)}
#side header .tabs{display:flex;gap:14px;flex:1}
#side header .tab{font-size:14px;font-weight:500;color:var(--muted);padding:4px 0}
#side header .tab[aria-selected="true"]{color:var(--ink);font-weight:700;box-shadow:0 2px 0 var(--amber)}
#sidebody{flex:1;overflow:auto;padding:12px;display:flex;flex-direction:column;gap:14px}
.sec{display:flex;flex-direction:column;gap:8px}
.sec h3{font-size:12px;font-weight:600;color:var(--muted);text-transform:none}
.row{display:flex;align-items:center;gap:8px;min-height:32px}
.row .who{flex:1;min-width:0;display:flex;flex-direction:column}
.row .who b{font-weight:600;font-size:14px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;unicode-bidi:plaintext}
.row .who small{font-size:12px;color:var(--muted)}
.hearcard{display:flex;flex-direction:column;gap:8px;padding:10px;border-radius:10px;background:var(--stage)}
.seg{display:flex;flex-wrap:wrap;gap:6px}
.seg button{font-size:12.5px;padding:5px 10px;border-radius:999px;background:var(--chip);color:var(--muted)}
.seg button[aria-pressed="true"]{background:var(--ink);color:#0b0d12;font-weight:600}
select.small{background:var(--chip);border:none;border-radius:8px;padding:5px 8px;font-size:12.5px}
.toggle{display:flex;align-items:center;gap:10px;font-size:14px;cursor:pointer}
.toggle input{appearance:none;width:34px;height:20px;border-radius:999px;background:var(--chip);position:relative;flex-shrink:0;cursor:pointer}
.toggle input::after{content:'';position:absolute;top:3px;inset-inline-start:3px;width:14px;height:14px;border-radius:50%;background:var(--muted);transition:inset-inline-start .12s}
.toggle input:checked{background:var(--ink)}
.toggle input:checked::after{inset-inline-start:17px;background:#0b0d12}
.line{font-size:13.5px;line-height:1.5;unicode-bidi:plaintext}
.line b{font-weight:600;margin-inline-end:6px}
.line small{color:var(--muted);margin-inline-end:6px;font-variant-numeric:tabular-nums}
.line .tx{display:block;color:var(--muted);font-size:12.5px}
#knocks{position:absolute;top:8px;inset-inline-end:12px;display:flex;flex-direction:column;gap:8px;z-index:4;max-width:320px}
.knock{display:flex;flex-direction:column;gap:8px;padding:12px 14px;border-radius:12px;background:var(--panel);box-shadow:0 8px 24px rgba(0,0,0,.4);border:1px solid var(--line)}
.knock > .t{font-size:14px;line-height:1.4}
.knock > .t > b{unicode-bidi:plaintext}
.knock > .a{display:flex;gap:16px}
#banner{position:absolute;top:8px;left:50%;transform:translateX(-50%);z-index:4;padding:8px 14px;border-radius:10px;background:var(--panel);border:1px solid var(--line);font-size:13.5px;font-weight:600;display:none}
#banner.on{display:block}
#bar{flex-shrink:0;display:flex;align-items:center;justify-content:center;gap:10px;padding:10px 12px calc(10px + env(safe-area-inset-bottom));background:var(--panel);border-top:1px solid var(--line)}
.ctl{position:relative;width:48px;height:48px;border-radius:50%;display:flex;align-items:center;justify-content:center;background:var(--chip)}
.ctl[aria-pressed="true"]{background:var(--ink);color:#0b0d12}
.ctl.off{background:#3a2326;color:#ffb4b6}
.ctl .badge{position:absolute;top:2px;inset-inline-end:2px;min-width:18px;height:18px;padding:0 5px;border-radius:999px;background:var(--amber);color:#111;font-size:11px;font-weight:700;display:flex;align-items:center;justify-content:center}
.ctl.leave{background:var(--danger);color:#fff;width:auto;padding:0 18px;border-radius:999px;gap:8px;font-weight:700;font-size:14px}
#leaveMenu{position:absolute;bottom:72px;inset-inline-end:12px;display:none;flex-direction:column;gap:2px;padding:8px;border-radius:12px;background:var(--panel);border:1px solid var(--line);z-index:6;min-width:200px}
#leaveMenu.on{display:flex}
#leaveMenu button{text-align:start;padding:10px 12px;border-radius:8px;font-size:14px;font-weight:600}
#leaveMenu button:hover{background:var(--chip)}
#leaveMenu .danger{color:#ffb4b6}
#audioGate{position:absolute;inset:0;display:none;align-items:center;justify-content:center;z-index:8;background:rgba(11,13,18,.7)}
#audioGate.on{display:flex}
@media (max-width:760px){
  #side{position:absolute;inset:auto 0 0 0;height:70%;border-inline-start:none;border-top:1px solid var(--line);border-radius:16px 16px 0 0;z-index:7;flex-basis:auto}
  .ctl{width:44px;height:44px}
  #bar{gap:8px}
  .ctl.leave{padding:0 14px}
  #grid{grid-template-columns:repeat(var(--mcols,1),1fr)}
}
@media (prefers-reduced-motion:reduce){.dots::after{animation:none;content:'…'}.tile{transition:none}}
</style>
</head>
<body data-view="door">
<main id="mt-main">
<section class="screen" id="door">
  <div class="card">
    <h1 id="doorTitle">${he(title)}</h1>
    <div class="sub" id="doorSub">${he(t.approval)}</div>
    <div id="preview"><span class="initials" id="previewInitials"></span><video id="previewVideo" playsinline muted autoplay hidden></video>
      <div class="tools">
        <button class="round" id="pMic" type="button" title="${he(t.micOff)}" aria-label="${he(t.micOff)}">${icon(ICON.mic)}</button>
        <button class="round" id="pCam" type="button" title="${he(t.cameraOff)}" aria-label="${he(t.cameraOff)}">${icon(ICON.camera)}</button>
      </div>
    </div>
    <label class="field">${he(t.yourName)}<input id="name" type="text" maxlength="40" autocomplete="name" placeholder="${he(t.namePh)}"></label>
    <label class="field">${he(t.iSpeak)}<select id="speak"></select></label>
    <button class="primary" id="joinBtn" type="button">${he(t.ask)}</button>
    <div class="note" id="doorNote">${he(t.headphones)}</div>
    <div class="msg" id="doorMsg" role="status"></div>
  </div>
</section>
<section class="screen" id="wait">
  <div class="card">
    <h1>${he(title)}</h1>
    <div class="sub dots" id="waitText" role="status">${he(t.waiting)}</div>
    <div class="row" style="gap:20px"><button class="textbtn" id="askAgain" type="button" hidden>${he(t.askAgain)}</button><button class="textbtn muted" id="cancelWait" type="button">${he(t.cancel)}</button></div>
  </div>
</section>
<section class="screen" id="room">
  <div id="top"><span class="ttl">${he(title)}</span><span class="chip rec" id="recChip" hidden>${he(t.recording)}</span><span class="sp"></span><button class="textbtn muted" id="copyLink" type="button">${he(t.copyLink)}</button><span id="clock"></span></div>
  <div id="main">
    <div id="stagewrap">
      <div id="share"><video id="shareVideo" playsinline autoplay muted></video><div class="nm"><span id="shareName"></span></div></div>
      <div id="grid"></div>
      <div id="captions" aria-live="polite"></div>
      <div id="knocks"></div>
      <div id="banner" role="status"></div>
      <div id="audioGate"><button class="primary" id="audioGateBtn" type="button">${he(t.tapToHear)}</button></div>
    </div>
    <aside id="side">
      <header><div class="tabs" role="tablist" id="tabs"></div><button class="round" id="closeSide" type="button" title="${he(t.cancel)}" aria-label="${he(t.cancel)}" style="width:32px;height:32px;background:none">${icon(ICON.close, 18)}</button></header>
      <div id="sidebody"></div>
    </aside>
  </div>
  <div id="bar">
    <button class="ctl" id="micBtn" type="button" title="${he(t.micOff)}" aria-label="${he(t.micOff)}">${icon(ICON.mic)}</button>
    <button class="ctl" id="camBtn" type="button" title="${he(t.cameraOff)}" aria-label="${he(t.cameraOff)}">${icon(ICON.camera)}</button>
    <button class="ctl" id="scrBtn" type="button" title="${he(t.screen)}" aria-label="${he(t.screen)}" aria-pressed="false">${icon(ICON.screen)}</button>
    <button class="ctl" id="ccBtn" type="button" title="${he(t.captions)}" aria-label="${he(t.captions)}" aria-pressed="false">${icon(ICON.captions)}</button>
    <button class="ctl" id="hearBtn" type="button" title="${he(t.hear)}" aria-label="${he(t.hear)}" aria-pressed="false">${icon(ICON.hear)}</button>
    <button class="ctl" id="peopleBtn" type="button" title="${he(t.people)}" aria-label="${he(t.people)}" aria-pressed="false">${icon(ICON.people)}<span class="badge" id="waitBadge" hidden></span></button>
    <button class="ctl leave" id="leaveBtn" type="button">${icon(ICON.leave, 20)}<span>${he(t.leave)}</span></button>
  </div>
  <div id="leaveMenu" role="menu"><button type="button" id="leaveOnly" role="menuitem">${he(t.leave)}</button><button type="button" class="danger" id="endAll" role="menuitem">${he(t.endAll)}</button></div>
  <div id="sinks" hidden></div>
</section>
<section class="screen" id="over" role="status">
  <div class="card">
    <h1 id="overTitle">${he(t.ended)}</h1>
    <div class="sub" id="overText"></div>
    <button class="primary" id="rejoinBtn" type="button" hidden>${he(t.rejoin)}</button>
  </div>
</section>
</main>
<script type="application/json" id="mt-config">${js(config)}</script>
<script src="/mobile/livekit-client.js" nonce="${nonce}"></script>
<script src="/mobile/call-recording.js" nonce="${nonce}"></script>
<script src="/mobile/meeting.js" nonce="${nonce}"></script>
</body>
</html>`;
}

/** The page when there is no such meeting. */
export function noMeetingPage(lang) {
  const t = STRINGS[lang] || STRINGS.en;
  return `<!DOCTYPE html>
<html lang="${lang}" dir="${lang === 'he' ? 'rtl' : 'ltr'}"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>8Legs</title>
<style>body{margin:0;height:100vh;display:flex;align-items:center;justify-content:center;background:#0b0d12;color:#9aa1b2;font-family:system-ui,-apple-system,'Segoe UI',Arial,sans-serif;font-size:15px;text-align:center;padding:24px}</style>
</head><body><main role="status">${he(t.notFound)}</main></body></html>`;
}

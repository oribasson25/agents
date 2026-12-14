/*
 * Whether the person on a voice call is a man or a woman, so the agent can
 * speak to them in the right forms of Hebrew. Two signs, each turn, up to the
 * person's sixth message (TURNS), and then the answer stays as it is:
 *
 *  - their words: in Hebrew people speak of themselves in the masculine or the
 *    feminine ("אני צריכה", "אני מעוניין"). That is what they said, so it wins
 *    and settles it.
 *  - their voice: its pitch, measured on what they said (YIN, on the voiced
 *    10 ms frames). Men's voices sit mostly around 85 to 155 Hz and women's
 *    around 165 to 255 Hz; between the two, and with too little voice to go
 *    on, it says nothing. A guess, and the agent is told so.
 *
 * Until either says anything, the agent is told to use forms that fit both.
 *
 * The state travels with the call: the phone call keeps it, a call in a
 * browser sends it back with each turn (so it is checked as anything a
 * browser sends), and it goes into the conversation's details
 * (api/_sessionMeta.js) as caller_gender, caller_gender_by and
 * caller_gender_turn.
 */

export const TURNS = 6;
const BIN_HZ = 10;
const MIN_HZ = 60;
const MAX_HZ = 400;
const BINS = (MAX_HZ - MIN_HZ) / BIN_HZ;
const MIN_FRAMES = 30;      /* 0.3 s of voiced frames (10 ms hops) before the voice says anything */
const MALE_BELOW = 155;
const FEMALE_ABOVE = 165;
const DIP = 0.15;          /* YIN's line for a period */
const ACCEPT = 0.35;       /* the deepest dip still taken as one */

export function emptyCaller() {
  return { gender: '', by: '', turn: 0, done: false, hist: new Array(BINS).fill(0) };
}

/** A caller state from anywhere (a browser included), made safe; an empty one when it is not one. */
export function cleanCaller(c) {
  const out = emptyCaller();
  if (!c || typeof c !== 'object') return out;
  if (c.gender === 'female' || c.gender === 'male') out.gender = c.gender;
  if (out.gender && (c.by === 'voice' || c.by === 'words')) out.by = c.by;
  if (!out.by) out.gender = '';
  const turn = parseInt(c.turn, 10);
  out.turn = Number.isFinite(turn) ? Math.min(Math.max(turn, 0), 1000) : 0;
  out.done = c.done === true;
  if (Array.isArray(c.hist) && c.hist.length === BINS) {
    out.hist = c.hist.map((n) => { const v = parseInt(n, 10); return Number.isFinite(v) ? Math.min(Math.max(v, 0), 100000) : 0; });
  }
  return out;
}

/* ───────────── the voice ───────────── */

/** 16-bit mono PCM samples and rate from a WAV, or null. */
export function pcmOfWav(wav) {
  if (!wav || wav.length < 44) return null;
  const buf = Buffer.isBuffer(wav) ? wav : Buffer.from(wav);
  if (buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WAVE') return null;
  let rate = 0;
  let channels = 1;
  let bits = 16;
  for (let at = 12; at + 8 <= buf.length;) {
    const id = buf.toString('ascii', at, at + 4);
    const size = buf.readUInt32LE(at + 4);
    const body = at + 8;
    if (id === 'fmt ' && body + 16 <= buf.length) {
      channels = buf.readUInt16LE(body + 2);
      rate = buf.readUInt32LE(body + 4);
      bits = buf.readUInt16LE(body + 14);
    } else if (id === 'data') {
      if (!rate || bits !== 16 || channels < 1) return null;
      const end = Math.min(buf.length, body + size);
      const n = Math.floor((end - body) / (2 * channels));
      const out = new Int16Array(n);
      for (let i = 0; i < n; i++) out[i] = buf.readInt16LE(body + i * 2 * channels);
      return { samples: out, rate };
    }
    at = body + size + (size & 1);
  }
  return null;
}

/** The voice's pitch (Hz) in each voiced 40 ms window, every 10 ms. */
export function pitches(samples, rate) {
  /* Down to about 8 kHz: enough for a voice's pitch, and quick. */
  const k = Math.max(1, Math.floor(rate / 8000));
  const sr = rate / k;
  const n = Math.floor(samples.length / k);
  const x = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    let s = 0;
    for (let j = 0; j < k; j++) s += samples[i * k + j];
    x[i] = s / k / 32768;
  }
  const win = Math.round(sr * 0.04);
  const hop = Math.round(sr * 0.01);
  const minLag = Math.floor(sr / MAX_HZ);
  const maxLag = Math.ceil(sr / MIN_HZ);
  const W = win - maxLag;
  if (W < 32 || n < win) return [];

  const energy = [];
  for (let at = 0; at + win <= n; at += hop) {
    let e = 0;
    for (let i = at; i < at + win; i++) e += x[i] * x[i];
    energy.push(Math.sqrt(e / win));
  }
  /* Quiet windows are pauses or breath, not voice. */
  const loudest = [...energy].sort((a, b) => b - a)[Math.floor(energy.length * 0.1)] || 0;
  const gate = Math.max(0.003, loudest * 0.25);

  const out = [];
  const d = new Float32Array(maxLag + 2);
  for (let f = 0, at = 0; at + win <= n; f++, at += hop) {
    if (energy[f] < gate) continue;
    /* YIN: the difference at each lag, normalized by its running mean. */
    let run = 0;
    let best = -1;
    for (let tau = 1; tau <= maxLag + 1; tau++) {
      let s = 0;
      for (let i = at; i < at + W; i++) { const v = x[i] - x[i + tau]; s += v * v; }
      run += s;
      d[tau] = run ? (s * tau) / run : 1;
    }
    for (let tau = minLag; tau <= maxLag; tau++) {
      if (d[tau] < DIP) {
        while (tau + 1 <= maxLag && d[tau + 1] < d[tau]) tau++;
        best = tau;
        break;
      }
    }
    /* No lag under the line: the deepest dip, if it is deep enough to be a voice's period. */
    if (best < 0) {
      for (let tau = minLag; tau <= maxLag; tau++) if (best < 0 || d[tau] < d[best]) best = tau;
      if (d[best] > ACCEPT) continue;
    }
    const a = d[best - 1];
    const b = d[best];
    const c = d[best + 1];
    const den = a - 2 * b + c;
    const lag = den > 0 ? best + (a - c) / (2 * den) : best;
    const hz = sr / lag;
    if (hz >= MIN_HZ && hz < MAX_HZ) out.push(hz);
  }
  return out;
}

/** The middle pitch in a histogram of pitches, and how many it holds. */
export function middleOf(hist) {
  const total = hist.reduce((a, b) => a + b, 0);
  if (!total) return { hz: 0, frames: 0 };
  let seen = 0;
  for (let i = 0; i < hist.length; i++) {
    if (seen + hist[i] >= total / 2) {
      const within = hist[i] ? (total / 2 - seen) / hist[i] : 0.5;
      return { hz: MIN_HZ + (i + within) * BIN_HZ, frames: total };
    }
    seen += hist[i];
  }
  return { hz: MAX_HZ, frames: total };
}

export function voiceSays(hist) {
  const { hz, frames } = middleOf(hist);
  if (frames < MIN_FRAMES) return '';
  if (hz < MALE_BELOW) return 'male';
  if (hz > FEMALE_ABOVE) return 'female';
  return '';
}

/* ───────────── the words ───────────── */

/* Words that speak of oneself, masculine and feminine. Only forms that differ: "אני רוצה" says nothing. */
const PAIRS = [
  ['צריך', 'צריכה'], ['יכול', 'יכולה'], ['מעוניין', 'מעוניינת'], ['מתעניין', 'מתעניינת'], ['חושב', 'חושבת'],
  ['מחפש', 'מחפשת'], ['בטוח', 'בטוחה'], ['עובד', 'עובדת'], ['גר', 'גרה'], ['מנהל', 'מנהלת'], ['שמח', 'שמחה'],
  ['מבין', 'מבינה'], ['יודע', 'יודעת'], ['מכיר', 'מכירה'], ['מתכנן', 'מתכננת'], ['מבקש', 'מבקשת'],
  ['מתקשר', 'מתקשרת'], ['עצמאי', 'עצמאית'], ['עסוק', 'עסוקה'], ['זקוק', 'זקוקה'], ['מוכן', 'מוכנה'],
  ['נשוי', 'נשואה'], ['מתלבט', 'מתלבטת'], ['משתמש', 'משתמשת'], ['מאמין', 'מאמינה'], ['אוהב', 'אוהבת'],
  ['שואל', 'שואלת'], ['מדבר', 'מדברת'], ['רשום', 'רשומה'], ['לקוח', 'לקוחה'], ['סטודנט', 'סטודנטית'],
  ['מרגיש', 'מרגישה'], ['מתקשה', 'מתקשה'], ['מצטער', 'מצטערת'], ['רוצה לדעת', 'רוצה לדעת'], ['חוזר', 'חוזרת'],
  ['מעדיף', 'מעדיפה'], ['מסכים', 'מסכימה'], ['מקווה', 'מקווה'], ['פנוי', 'פנויה'], ['זמין', 'זמינה'],
  ['מודאג', 'מודאגת'], ['בעל עסק', 'בעלת עסק'], ['מתעסק', 'מתעסקת'], ['מוכר', 'מוכרת'], ['מפתח', 'מפתחת'],
];
const WORD = new Map();
for (const [m, f] of PAIRS) {
  if (m === f) continue;
  WORD.set(m.split(' ')[0], m.includes(' ') ? null : 'male');
  WORD.set(f.split(' ')[0], f.includes(' ') ? null : 'female');
}
/* "בעל/בעלת עסק" only with the word after it. */
WORD.set('בעל', null);
WORD.set('בעלת', 'female');
const FILLER = new Set(['ממש', 'לא', 'כן', 'גם', 'עדיין', 'די', 'כבר', 'מאוד', 'באמת', 'פשוט', 'רק', 'בדיוק', 'בעצם', 'דווקא', 'קצת', 'יותר', 'כל', 'כך', 'תמיד', 'לפעמים', 'בכלל', 'עכשיו', 'היום']);

/** 'female' | 'male' | '' from how the person speaks of themselves in Hebrew. */
export function wordsSay(text) {
  const words = String(text || '').replace(/[֑-ׇ]/g, '').split(/[^א-ת]+/).filter(Boolean);
  const found = new Set();
  for (let i = 0; i < words.length; i++) {
    if (words[i] !== 'אני' && words[i] !== 'ואני' && words[i] !== 'שאני' && words[i] !== 'כשאני') continue;
    for (let j = i + 1; j < Math.min(words.length, i + 4); j++) {
      const w = words[j];
      if (FILLER.has(w)) continue;
      if (w === 'בעל' && words[j + 1] === 'עסק') { found.add('male'); break; }
      const g = WORD.get(w);
      if (g) found.add(g);
      break;
    }
  }
  return found.size === 1 ? [...found][0] : '';
}

/** The pitches in a WAV's first `seconds` (enough to tell, and quick): [] when it is not 16-bit PCM. */
export function voiceOf(wav, seconds = 8) {
  const pcm = pcmOfWav(wav);
  if (!pcm) return [];
  return pitches(pcm.samples.subarray(0, Math.floor(pcm.rate * seconds)), pcm.rate);
}

/* ───────────── a turn ───────────── */

/**
 * The state after one more thing the person said: `wav` (their audio, or
 * null; or `voice`, its pitches from voiceOf, worked out beforehand) and
 * `heard` (its words). `turn` is which of their messages it is,
 * from 1. Past TURNS, or once their words have settled it, nothing changes.
 */
export function updateCaller(prev, { wav = null, voice = null, heard = '', turn = 1 } = {}) {
  const c = cleanCaller(prev);
  if (c.done) return c;
  c.turn = Math.max(c.turn, turn);
  const said = wordsSay(heard);
  if (said) {
    c.gender = said;
    c.by = 'words';
  } else if (c.by !== 'words' && (voice || wav)) {
    for (const hz of voice || voiceOf(wav)) c.hist[Math.min(BINS - 1, Math.floor((hz - MIN_HZ) / BIN_HZ))]++;
    const v = voiceSays(c.hist);
    c.gender = v;
    c.by = v ? 'voice' : '';
  }
  if (c.by === 'words' || c.turn >= TURNS) c.done = true;
  return c;
}

/** What the agent is told about the person, for the call's instructions. */
export function callerLine(c) {
  const g = c && c.gender;
  if (g && c.by === 'words') {
    return g === 'female'
      ? '- The person speaks of herself in the feminine: in Hebrew, speak to her in the feminine.'
      : '- The person speaks of himself in the masculine: in Hebrew, speak to him in the masculine.';
  }
  if (g) {
    return g === 'female'
      ? '- The person\'s voice sounds like a woman\'s (a guess from its pitch, which can be wrong). In Hebrew, speak to them in the feminine; if their own words show otherwise, follow their words.'
      : '- The person\'s voice sounds like a man\'s (a guess from its pitch, which can be wrong). In Hebrew, speak to them in the masculine; if their own words show otherwise, follow their words.';
  }
  return '- You do not know yet whether the person is a man or a woman. In Hebrew, speak to them in forms that fit both (for example plural or impersonal phrasing) until their own words show it.';
}

/** The conversation details (api/_sessionMeta.js) the state comes to. */
export function callerDetails(c) {
  return {
    caller_gender: c.gender || 'unknown',
    caller_gender_by: c.by || 'none',
    caller_gender_turn: c.turn,
  };
}

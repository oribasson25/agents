/**
 * Words as search compares them: Hebrew and English, without a dictionary.
 *
 * Postgres has no Hebrew stemmer, so "להקפיא", "הקפאה" and "מקפיאים" were
 * three unrelated words to it, and "במילואים" never met "מילואים". Here each
 * word is given a few forms: as written, without the letters Hebrew glues to
 * its front (ו ה ב כ ל מ ש), without its ending, and its consonants alone.
 * Two words that share a form meet; the closer the form is to what was
 * written, the more the meeting is worth (FORM_WEIGHT).
 *
 * Words that say nothing about the subject ("את", "אני", "כמה", "the") are
 * left out: a question full of them used to be answered by whichever passage
 * held the most of them.
 */

const FINALS = { ך: 'כ', ם: 'מ', ן: 'נ', ף: 'פ', ץ: 'צ' };

const STOP = new Set((
  'של את על אל עם זה זו זאת אלה אלו הוא היא הם הן אני אתה אתם אתן אנחנו אנו לי לך לו לה לנו לכם לכן להם להן '
  + 'שלי שלך שלו שלה שלנו שלכם שלהם אותי אותך אותו אותה אותנו אתכם אותם מה מי איך איפה היכן מתי למה מדוע כמה האם איזה איזו אילו '
  + 'יש אין היה היתה הייתה היו יהיה תהיה יהיו להיות כן לא גם רק או אם כי אבל אז כל כלל עוד כבר מאוד מאד יותר פחות כמו בין עד אחרי לפני '
  + 'אפשר ניתן צריך צריכה צריכים רוצה רוצים יכול יכולה יכולים מותר אצל אצלכם אליכם אלי אליי בשביל כדי לגבי בקשר משהו מישהו פה כאן שם '
  + 'היי הי שלום תודה בבקשה אשמח בוקר טוב ערב אחד אחת ואני שאני כשאני שיש ויש מהו מהי מהם ומה אשר בו בה בהם זמן דבר דברים קורה עושים לעשות מגיע '
  + 'a an the of to in on at for from by with and or not no is are was were be been do does did can could will would should have has had i you he she it we they me my your our their his her its '
  + 'this that these those what which who whom when where why how much many there here if then so as about into please hi hello thanks want need get'
).split(/\s+/).map((w) => plain(w)));

/** One word as it is compared: no vowel points, one shape for final letters, no quote marks inside it. */
function plain(w) {
  return String(w).toLowerCase()
    .replace(/[\u0591-\u05C7]/g, '')
    .replace(/["'׳״’‘“”`]/g, '')
    .replace(/[ךםןףץ]/g, (c) => FINALS[c]);
}

const HEBREW = /[\u05D0-\u05EA]/;
/* A number with its separators, a code (E-417), or a word; Hebrew quote marks stay inside a word (ש"ח, ג'קוזי). */
const TOKEN = /\d+(?:[.,:/]\d+)*%?|[a-z]+-?\d+[a-z\d]*|[\p{L}\u0591-\u05C7]+(?:["'׳״’][\p{L}]+)*['׳]?/giu;

const PREFIX = 'והבכלמש';
const PREFIX_PAIRS = new Set(['וה', 'וב', 'וכ', 'ול', 'ומ', 'וש', 'שה', 'שב', 'שכ', 'של', 'שמ', 'מה', 'לה', 'כש', 'בה', 'כה']);
const SUFFIXES = ['ויות', 'ותי', 'יות', 'ימ', 'ות', 'ית', 'יה', 'ני', 'נו', 'כמ', 'כנ', 'המ', 'הנ', 'תי', 'תמ', 'ה', 'ת', 'י', 'ו', 'כ'];

function withoutPrefix(w) {
  const out = [];
  if (w.length >= 4 && PREFIX.includes(w[0])) out.push(w.slice(1));
  if (w.length >= 5 && PREFIX_PAIRS.has(w.slice(0, 2))) out.push(w.slice(2));
  if (w.length >= 6 && /^(?:וכש|ושה|ומה|ולה|שלה|כשה|שבה)/.test(w)) out.push(w.slice(3));
  return out;
}
function withoutSuffix(w) {
  for (const s of SUFFIXES) if (w.endsWith(s) && w.length - s.length >= 3) return w.slice(0, -s.length);
  return w;
}
/* The consonants: ו and י inside a word come and go with its form ("ביטול", "לבטל", "בטלתי"). */
const bones = (w) => w[0] + w.slice(1).replace(/[וי]/g, '');

function englishStem(w) {
  let s = w.replace(/'s$/, '');
  if (s.length > 4 && s.endsWith('ies')) return `${s.slice(0, -3)}y`;
  for (const end of ['ations', 'ation', 'ings', 'ing', 'ers', 'er', 'edly', 'ed', 'es', 's', 'ly', 'e']) {
    if (s.endsWith(end) && s.length - end.length >= 3) { s = s.slice(0, -end.length); break; }
  }
  return s.length > 3 && s[s.length - 1] === s[s.length - 2] ? s.slice(0, -1) : s;
}

export const FORM_WEIGHT = { exact: 1, prefix: 0.9, stem: 0.75, bones: 0.5 };

/**
 * The forms of one word, best first: `[[form, weight], …]`. Forms that are
 * not the word itself carry a mark ("~"), so a stem only ever meets a stem.
 */
export function formsOf(word) {
  const w = plain(word);
  if (!w) return [];
  const forms = new Map();
  const put = (f, weight) => { if (f && !(forms.get(f) >= weight)) forms.set(f, weight); };
  if (!HEBREW.test(w)) {
    const n = w.replace(/(\d),(?=\d{3})/g, '$1');
    put(n, FORM_WEIGHT.exact);
    if (/^[a-z]+$/.test(n)) put(`~${englishStem(n)}`, FORM_WEIGHT.stem);
    if (/^[a-z]+-\d/.test(n)) put(n.replace('-', ''), FORM_WEIGHT.exact);
    return [...forms];
  }
  put(w, FORM_WEIGHT.exact);
  const bases = [w, ...withoutPrefix(w)];
  for (const b of bases) {
    if (b !== w) put(b, FORM_WEIGHT.prefix);
    const stem = withoutSuffix(b);
    if (stem.length >= 3) put(`~${stem}`, FORM_WEIGHT.stem);
    /* It may itself be what is left of a longer form: "מנויים" comes down to "מנוי", which ends like a suffix too. */
    if (stem !== b) put(`~${b}`, FORM_WEIGHT.stem);
    const frame = bones(stem);
    if (frame.length >= 3) put(`^${frame}`, FORM_WEIGHT.bones);
  }
  return [...forms];
}

/** The words of a text, as written. */
export const wordsOf = (text) => String(text || '').normalize('NFKC').replace(/[\u200e\u200f\u202a-\u202e]/g, '').match(TOKEN) || [];

/** Whether a word says something about a subject: not a stop word, not a lone letter. */
export function isContentWord(word) {
  const w = plain(word);
  if (!w || STOP.has(w)) return false;
  if (/^\d$/.test(w)) return true;
  if (w.length < 2) return false;
  /* "ואם", "שאתה": a small word with ו or ש glued to it. Not the other letters: "מלא" is not "לא". */
  return !(HEBREW.test(w) && /^(?:וש|ו|ש)/.test(w) && (STOP.has(w.slice(1)) || STOP.has(w.slice(2))) && w.length <= 7);
}

/**
 * What the index keeps of a text: every form of every content word, repeated
 * as often as it occurs, and how many words those came from.
 */
export function indexTerms(text) {
  const terms = [];
  let words = 0;
  for (const word of wordsOf(text)) {
    if (!isContentWord(word)) continue;
    words++;
    for (const [form] of formsOf(word)) terms.push(form);
  }
  return { terms, words };
}

/**
 * A question as search asks it: its content words, each with its forms
 * (`[{ word, forms: [[form, weight]] }]`). A question made of nothing but
 * small words ("ומה איתו?") has none.
 */
export function queryTerms(text, max = 24) {
  const out = new Map();
  for (const word of wordsOf(text)) {
    if (!isContentWord(word)) continue;
    const key = plain(word);
    if (!out.has(key)) out.set(key, { word: key, forms: formsOf(word) });
    if (out.size >= max) break;
  }
  return [...out.values()];
}

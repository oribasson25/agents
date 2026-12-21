import { llmStream, replyText } from './_llm.js';

/*
 * Hearing a turn a second time, with the conversation (voice and phone calls).
 *
 * A transcription model hears one stretch of speech and nothing else. On an
 * 8 kHz phone line, a short Hebrew answer is often heard as other words that
 * sound alike: asked "in town or on long drives?", "בעיר" came back as
 * "ביי יאללה", and the chatbot hung up. A model that hears the same audio
 * and knows what the agent just asked gets it right far more often. Measured
 * 2026-12-21 on the 26 caller turns of three real calls: AssemblyAI alone
 * got 15 right; Gemini 3.7 Flash, given the conversation, got 24. But it
 * takes ~2 s, not ~0.3 s.
 *
 * So a turn is heard twice at once (api/_voiceCall.js): the fast model's
 * words start the answer, and the answer waits to be heard (and its tools
 * wait to run) until this check says the words were right. When it heard
 * something else, that answer is dropped and the chatbot answers what it
 * heard instead.
 */

export const HEARING_MODEL = 'google/gemini-3.7-flash';
/* How long the answer waits for the check, from when hearing started: after this it goes with the fast words. */
export const CHECK_WAIT_MS = 3000;

const LANGUAGES = { he: 'Hebrew', en: 'English' };
const clip = (s, n) => { const t = String(s || '').replace(/\s+/g, ' ').trim(); return t.length > n ? `${t.slice(0, n)}…` : t; };

/** What the hearing model is asked: the conversation's last few lines, then the audio. */
export function hearingPrompt({ history = [], prior = '', language = '' } = {}) {
  const lines = (Array.isArray(history) ? history : [])
    .filter((m) => m && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string' && m.content.trim())
    .slice(-6);
  const lastAgent = lines.length && lines[lines.length - 1].role === 'assistant' ? lines.pop() : null;
  const said = lines.map((m) => `${m.role === 'assistant' ? 'Agent' : 'Caller'}: "${clip(m.content, 300)}"`);
  const lang = LANGUAGES[language];
  return [
    `You are the ears of an AI agent on a phone call. Transcribe what the caller says in this audio${lang ? `, in ${lang}` : ''}. It may be a phone line (8 kHz).`,
    '',
    'The conversation so far, for context only:',
    ...(said.length ? said : ['(nothing before)']),
    lastAgent ? `Agent (just now): "${clip(lastAgent.content, 500)}"` : '',
    prior ? `Caller (just before this audio): "${clip(prior, 300)}"` : '',
    '',
    'Write the words the caller says in this audio, exactly as spoken, in the language\'s own script.',
    'The conversation only helps you choose between words that sound alike. Never write a word you did not hear, never complete or guess an answer, never fix their grammar.',
    'Write numbers as digits. If a word is unclear, write what it sounds like. Write only the transcript, or nothing at all if there are no words.',
  ].filter((l) => l !== null && l !== undefined && l !== false).join('\n').replace(/\n{3,}/g, '\n\n');
}

/**
 * Hears `wav` (one stretch of the caller's speech) with what was said before
 * it. Counted on the organization's tokens like any model call. Returns
 * `{ text, ms }`; throws when the model cannot be reached.
 */
export async function hearInContext({ cfg, meta = {}, wav, history = [], prior = '', language = '', signal, model = HEARING_MODEL, stream = llmStream }) {
  const t0 = Date.now();
  const body = {
    messages: [{ role: 'user', content: [
      { type: 'text', text: hearingPrompt({ history, prior, language }) },
      { type: 'input_audio', input_audio: { data: Buffer.from(wav).toString('base64'), format: 'wav' } },
    ] }],
    max_tokens: 400,
    temperature: 0,
    /* Gemini 3.7 Flash cannot be told not to reason; at 'minimal' it mostly does not. */
    reasoning: { effort: 'minimal' },
  };
  const out = await stream({ cfg: { ...cfg, provider: 'openrouter', model }, body, meta, signal });
  if (!out.ok) throw Object.assign(new Error((out.data && out.data.error && out.data.error.message) || `The hearing model answered ${out.status}`), { code: out.aborted ? 'ABORTED' : 'HEARING' });
  return { text: cleanHeard(replyText(out.data)), ms: Date.now() - t0 };
}

/* The transcript alone: no quotes or labels the model may put around it. */
function cleanHeard(s) {
  return String(s || '')
    .replace(/^\s*(transcript|caller)\s*:\s*/i, '')
    .replace(/^["'“”״]+|["'“”״]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/* ─────────────────── whether two hearings are the same words ─────────────────── */

const NUMBER_WORDS = {
  /* Hebrew */
  אפס: '0', אחד: '1', אחת: '1', שניים: '2', שתיים: '2', שני: '2', שתי: '2', שלושה: '3', שלוש: '3', ארבעה: '4', ארבע: '4',
  חמישה: '5', חמש: '5', שישה: '6', שש: '6', שבעה: '7', שבע: '7', שמונה: '8', תשעה: '9', תשע: '9', עשרה: '10', עשר: '10',
  עשרים: '20', שלושים: '30', ארבעים: '40', חמישים: '50', שישים: '60', שבעים: '70', שמונים: '80', תשעים: '90', מאה: '100', אלף: '1000',
  /* English */
  zero: '0', one: '1', two: '2', three: '3', four: '4', five: '5', six: '6', seven: '7', eight: '8', nine: '9', ten: '10',
  twenty: '20', thirty: '30', forty: '40', fifty: '50', sixty: '60', seventy: '70', eighty: '80', ninety: '90', hundred: '100', thousand: '1000',
};
const FILLERS = new Set(['אה', 'אהה', 'אמ', 'אממ', 'אמממ', 'הממ', 'uh', 'um', 'umm', 'er', 'erm', 'hmm', 'ah']);
const HE_PREFIX = /^[בלוה]-?/;

/** The words of a hearing, made comparable: no punctuation, fillers, vowel letters or spelled-out numbers. */
export function comparable(s) {
  let t = String(s || '').normalize('NFKC').toLowerCase()
    .replace(/[֑-ׇ]/g, '')            // niqqud and cantillation
    .replace(/(\d),(?=\d{3}\b)/g, '$1')         // 50,000 → 50000
    .replace(/(\d+):00\b/g, '$1');              // 10:00 → 10
  t = t.replace(/[^\p{L}\p{N}\s-]/gu, ' ').replace(/-/g, ' ');
  const words = [];
  for (const raw of t.split(/\s+/).filter(Boolean)) {
    if (FILLERS.has(raw)) continue;
    let w = raw;
    if (!NUMBER_WORDS[w] && HE_PREFIX.test(w) && NUMBER_WORDS[w.replace(HE_PREFIX, '')]) w = w.replace(HE_PREFIX, '');
    words.push(NUMBER_WORDS[w] || w);
  }
  /* "50 1000" (חמישים אלף) and "50000" are the same number. */
  const joined = [];
  for (const w of words) {
    const prev = joined[joined.length - 1];
    if (w === '1000' && prev && /^\d+$/.test(prev)) joined[joined.length - 1] = String(Number(prev) * 1000);
    else joined.push(w);
  }
  /* Hebrew is spelled with or without vowel letters (נסע / נוסע): those are not a different word. */
  return joined.join('').replace(/[והי]/g, '');
}

function distance(a, b) {
  const d = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    let prev = d[0];
    d[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const keep = d[j];
      d[j] = Math.min(d[j] + 1, d[j - 1] + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
      prev = keep;
    }
  }
  return d[b.length];
}

/**
 * Whether two hearings of a turn say the same thing: equal once made
 * comparable, give or take a letter in five (a suffix, a spelling).
 */
export function sameWords(a, b) {
  const x = comparable(a);
  const y = comparable(b);
  if (x === y) return true;
  if (!x || !y) return false;
  return distance(x, y) / Math.max(x.length, y.length) <= 0.2;
}

import { CALL_SOUNDS } from './_callSoundsData.js';
import { fromUlaw, LINE_RATE } from './_twilio.js';

/**
 * The sounds behind a phone call (agent.voice.thinkingSound and
 * agent.voice.background, the Voice call tab's "Sounds on the call"): typing
 * or paper while the agent works on its answer, and an office behind the
 * whole call. A phone line carries one stream, so they are mixed here, with
 * the voice; api/_phoneCall.js says when. A browser plays the same loops
 * itself (mobile/call-sounds.js).
 *
 * The loops are the platform's own, made by probes/make-call-sounds.py.
 */

/* The silence before a thinking sound starts. */
export const THINK_AFTER_MS = 750;
/* How loud each loop is played: the office at about -46, -40 and -33 dB, under a voice at about -21. mobile/call-sounds.js has the same. */
export const THINKING_GAIN = 0.35;
export const BACKGROUND_GAIN = { low: 0.0625, medium: 0.125, high: 0.28 };

const loops = new Map();
/* A loop's samples, unpacked the first time a call needs it. */
function loopOf(name) {
  if (!loops.has(name)) {
    const s = CALL_SOUNDS[name];
    loops.set(name, { pcm: fromUlaw(Buffer.from(s.ulaw, 'base64')), starts: s.starts.map((ms) => Math.round((ms * LINE_RATE) / 1000)) });
  }
  return loops.get(name);
}

const clip = (v) => (v > 32767 ? 32767 : v < -32768 ? -32768 : Math.round(v));

export class LineSounds {
  constructor(settings) {
    this.at = 0;            // where the office is
    this.thinkAt = 0;       // where the typing (or the paper) is
    this.thinking = false;
    this.set(settings);
  }

  /** The settings of whoever answers now (another chatbot may take the call over). */
  set(settings) {
    const s = settings || {};
    this.gain = BACKGROUND_GAIN[s.background] || 0;
    this.kind = s.thinkingSound === 'typing' || s.thinkingSound === 'paper' ? s.thinkingSound : '';
    this.on = this.gain > 0 || !!this.kind;
    /* Unpacked now, not in the middle of an answer. */
    if (this.gain) loopOf('office');
    if (this.kind) loopOf(this.kind);
  }

  /** The next `n` samples with nobody talking, `think` with the thinking sound over them; null when there is nothing to hear. */
  take(n, think = false) {
    const typing = think && !!this.kind;
    if (!this.gain && !typing) { this.thinking = false; return null; }
    const out = this.mix(new Int16Array(n));
    if (typing) {
      const { pcm, starts } = loopOf(this.kind);
      /* Each time from the next place where typing begins, so it does not sound the same at every answer. */
      if (!this.thinking) this.thinkAt = starts.find((x) => x > this.thinkAt) ?? starts[0];
      for (let i = 0; i < n; i++) {
        out[i] = clip(out[i] + pcm[this.thinkAt] * THINKING_GAIN);
        if (++this.thinkAt === pcm.length) this.thinkAt = 0;
      }
    }
    this.thinking = typing;
    return out;
  }

  /** `pcm` (the voice) with the office behind it. */
  mix(pcm) {
    if (!this.gain) return pcm;
    const office = loopOf('office').pcm;
    const out = new Int16Array(pcm.length);
    for (let i = 0; i < pcm.length; i++) {
      out[i] = clip(pcm[i] + office[this.at] * this.gain);
      if (++this.at === office.length) this.at = 0;
    }
    return out;
  }

  /** `ms` of what was made was never heard: the office goes on from where it was. */
  back(ms) {
    if (!this.gain || !(ms > 0)) return;
    const size = loopOf('office').pcm.length;
    this.at = (((this.at - Math.round((ms * LINE_RATE) / 1000)) % size) + size) % size;
  }
}

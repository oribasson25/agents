import { voiceTurn } from './_voiceCall.js';
import { speak } from './_voice.js';
import { saveSession } from './_agentRunner.js';
import { fromUlaw, toUlaw, samplesOf, LineResampler, wavOf, LINE_RATE } from './_twilio.js';

/*
 * One phone call with a chatbot, on the server: the Voice call tab's engine
 * (VoiceCall in agentforge.html), with Twilio's Media Stream in place of the
 * microphone and the speaker. The line's audio comes in as 20 ms frames; a
 * stretch of speech is sent after a short pause (SEND) and its answer only
 * played once the pause is long enough to be the end of what they meant
 * (COMMIT). If they carry on, that turn is dropped, and what was heard of it
 * goes along with the next one. Talking over the answer stops it (BARGE), and
 * the chatbot is told how much of it was heard.
 *
 * The answer is sent to Twilio as fast as it is made, and Twilio plays it in
 * order; when each piece will have been heard is reckoned from how long it
 * is, and a mark after each clause, which Twilio sends back once it has
 * played it, says when an answer is really over.
 */

const FRAME = LINE_RATE / 50;       // 160 samples: 20 ms
const PREROLL = 15;                 // frames kept from before the speech started: 300 ms
const START = 3;                    // frames over the line before it is speech: 60 ms
const SEND = 18;                    // frames of quiet before the stretch is sent: 360 ms
const COMMIT = 32;                  // frames of quiet before its answer may play: 640 ms
const MIN_VOICED = 10;              // less voice than this in a stretch (200 ms) is a cough, not words
const BARGE = 12;                   // frames of talking over the answer before it stops: 240 ms
const MAX_FRAMES = 50 * 50;         // a stretch goes after 50 s whatever happens
const SLACK_MS = 300;               // the line and Twilio's buffer: audio is heard a little after we reckon
const MARK_WAIT_MS = 4000;          // an answer whose marks never come back is taken as heard after this
const CHUNK_BYTES = 4000;           // half a second of μ-law per message to Twilio
export const CUT_MARK = '[the person interrupted here]';

/** Error codes after which a call cannot go on. */
const FATAL = ['VOICE_NEEDS_TOKENS', 'NOT_SET_UP', 'PLATFORM_OFF', 'NO_PLATFORM_KEY', 'NO_MODEL', 'PROVIDER_REFUSED', 'BUDGET', 'ORG_CAP', 'ITEM_LIMIT', 'MEMBER_LIMIT', 'BILLING_UNAVAILABLE'];

/* What of an answer was heard before it stopped: its whole clauses, then the words of the one cut short. */
export function heardPart(says, spans, now) {
  const out = [];
  for (const s of says) {
    const span = spans.get(s.seq);
    if (!span || span.start >= now) break;
    if (s.said && span.end <= now) { out.push(s.text); continue; }
    const whole = s.said ? span.secs : Math.max(span.secs, s.text.length * 0.065);
    const words = s.text.split(/\s+/);
    const k = Math.floor(words.length * Math.min(1, (now - span.start) / 1000 / whole));
    if (k > 0) out.push(words.slice(0, k).join(' '));
    break;
  }
  return out.join(' ');
}

export class PhoneCall {
  /**
   * `send(msg)` hands Twilio a message (media, mark, clear) for this stream;
   * `hangUp()` closes the stream, which ends the call. `onChange()` is told
   * when `lines` or `state` change, for whoever watches the call live.
   * `turnExtras` go to every turn as they are (the demo chatbot's sayAs and
   * save_lead); `sayAs` rewrites the opening for the voice only.
   * `turn`, `say`, `save` and `now` stand in for the real ones in probes.
   */
  constructor({ agent, agentId, settings, cfg, meta, baseUrl, sessionId, branchId = null, opening = '', send, hangUp,
    turnExtras = {}, sayAs = (t) => t, turn = voiceTurn, say = speak, save = saveSession, now = Date.now, maxMs = 780_000, log = () => {}, onChange = () => {} }) {
    Object.assign(this, { agent, agentId, settings, cfg, meta, baseUrl, sessionId, branchId, opening, turnExtras, sayAs, sendMsg: send, hangUpFn: hangUp, turnFn: turn, sayFn: say, saveFn: save, now, maxMs, log, onChange });
    this.status = 'starting';
    this.startedAt = now();
    /* What a live view shows: the call as it goes (VoiceCall's lines and status, in the browser). */
    this.lines = [];
    this.lineN = 0;
    this.state = 'starting';
    this.userLine = null;
    this.history = [];
    this.pending = { prior: '', segments: [] };
    this.turn = null;
    this.reply = null;
    this.replies = 0;
    /* listening */
    this.carry = new Int16Array(0);
    this.floor = 0.004;
    this.above = 0;
    this.quiet = 0;
    this.inSpeech = false;
    this.seg = [];
    this.voiced = 0;
    this.preroll = [];
    this.lastVoice = 0;
    /* what has been sent to be played */
    this.playEnd = 0;
    this.spans = new Map();
    this.marks = new Map();
    this.markN = 0;
  }

  /* ─────────── what a live view shows ─────────── */

  changed() { try { this.onChange(); } catch { /* the watcher's trouble is its own */ } }
  setState(s) { if (this.state !== s && this.status !== 'ended') { this.state = s; this.changed(); } }
  line(l) { const x = { id: ++this.lineN, at: this.now() - this.startedAt, ...l }; this.lines.push(x); this.changed(); return x; }
  edit(x, patch) { if (x) { Object.assign(x, patch); this.changed(); } }
  drop(x) { if (x) { this.lines = this.lines.filter((l) => l !== x); this.changed(); } }

  /* ─────────── the line, out ─────────── */

  /** Sends 8 kHz samples of clause `seq` to be played; returns when (ms) they start being heard. */
  play(seq, pcm) {
    if (!pcm.length) return null;
    const now = this.now();
    const start = Math.max(now, this.playEnd);
    const ms = (pcm.length / LINE_RATE) * 1000;
    this.playEnd = start + ms;
    const span = this.spans.get(seq) || { start, end: start, secs: 0 };
    span.end = this.playEnd;
    span.secs += ms / 1000;
    this.spans.set(seq, span);
    const bytes = toUlaw(pcm);
    for (let i = 0; i < bytes.length; i += CHUNK_BYTES) {
      this.sendMsg({ event: 'media', media: { payload: bytes.subarray(i, i + CHUNK_BYTES).toString('base64') } });
    }
    return start;
  }

  /** A mark after what has been sent so far: `fn` runs when Twilio has played up to it (or dropped it). */
  mark(fn) {
    const name = `m${++this.markN}`;
    this.marks.set(name, fn);
    this.sendMsg({ event: 'mark', mark: { name } });
  }

  busy() { return this.playEnd + SLACK_MS > this.now(); }

  /** Stops what is playing, and says how far each clause got. */
  stopPlaying() {
    this.sendMsg({ event: 'clear' });
    const spans = this.spans;
    this.spans = new Map();
    this.marks = new Map();
    this.playEnd = 0;
    return { now: this.now(), spans };
  }

  /* ─────────── the line, in ─────────── */

  /** A media message's payload: base64 μ-law. */
  media(payload) {
    if (this.status === 'ended') return;
    const pcm = fromUlaw(Buffer.from(payload || '', 'base64'));
    let buf = pcm;
    if (this.carry.length) { buf = new Int16Array(this.carry.length + pcm.length); buf.set(this.carry); buf.set(pcm, this.carry.length); }
    let at = 0;
    for (; at + FRAME <= buf.length; at += FRAME) this.frame(buf.slice(at, at + FRAME));
    this.carry = buf.slice(at);
  }

  /** Twilio played up to a mark (or cleared it). */
  marked(name) {
    const fn = this.marks.get(name);
    if (!fn) return;
    this.marks.delete(name);
    fn();
  }

  frame(pcm) {
    if (this.status === 'ended') return;
    if (this.now() - this.startedAt > this.maxMs) { this.log('the call reached its longest'); this.end('limit'); return; }
    let sum = 0;
    for (let i = 0; i < pcm.length; i++) { const v = pcm[i] / 32768; sum += v * v; }
    const rms = Math.sqrt(sum / pcm.length);
    const speaking = this.busy();
    /* While the answer plays, a phone held on speaker may hand some of it back: that is not the person. */
    const on = Math.max(this.floor * (speaking ? 4.5 : 3), speaking ? 0.02 : 0.01);
    const off = Math.max(this.floor * 2, 0.006);
    const loud = rms > (this.inSpeech ? off : on);

    if (!this.inSpeech) {
      this.preroll.push(pcm);
      if (this.preroll.length > PREROLL) this.preroll.shift();
      if (loud) {
        if (++this.above >= START) this.speechStarts();
      } else {
        this.above = 0;
        this.quiet++;
        this.floor = Math.min(0.05, Math.max(0.0005, this.floor + (rms - this.floor) * (rms < this.floor ? 0.1 : 0.01)));
      }
    } else {
      this.seg.push(pcm);
      if (loud) { this.voiced++; this.quiet = 0; this.lastVoice = this.now(); } else this.quiet++;
      if (this.reply && this.reply.playing && this.busy()) {
        if (this.voiced >= BARGE) this.bargeIn();
      } else if (this.turn && !this.turn.playing && this.voiced >= MIN_VOICED) {
        /* They were not done: the turn sent at the pause goes along with this. */
        this.dropTurn();
      }
      if (this.voiced >= START && !(this.reply && this.reply.playing)) this.setState('hearing');
      if (this.quiet >= SEND || this.seg.length >= MAX_FRAMES) this.speechEnds();
    }

    const t = this.turn;
    if (t && !t.committed && !this.inSpeech && this.quiet >= COMMIT) this.commit(t);
    const r = this.reply;
    if (r && r.done && !this.busy() && (r.marksOut === 0 || this.now() - this.playEnd > MARK_WAIT_MS)) this.finish(r);
  }

  speechStarts() {
    this.inSpeech = true;
    this.seg = this.preroll;
    this.preroll = [];
    this.voiced = this.above;
    this.above = 0;
    this.quiet = 0;
    this.lastVoice = this.now();
  }

  speechEnds() {
    this.inSpeech = false;
    const seg = this.seg;
    this.seg = [];
    /* Not enough to stop the answer, or to be words at all: a cough, a click, the line. */
    if ((this.reply && this.reply.playing) || this.voiced < MIN_VOICED) {
      if (!this.reply && !this.turn) this.setState('listening');
      else if (this.turn && !this.turn.playing) this.setState('thinking');
      return;
    }
    this.pending.segments.push(seg);
    this.send();
  }

  /* ─────────── turns ─────────── */

  start() {
    this.status = 'live';
    if (this.opening && this.opening.trim()) this.greet(this.opening.trim());
    else this.setState('listening');
  }

  newReply(extra) {
    return { id: ++this.replies, controller: new AbortController(), says: [], text: '', done: false, tools: [], playing: false,
      committed: false, queue: [], heard: null, marksOut: 0, res: new Map(), ...extra };
  }

  /* The opening message, said as the call is picked up. */
  async greet(text) {
    const r = this.newReply({ greeting: true, says: [{ seq: 0, text, said: false }], text, playing: true, committed: true });
    this.reply = r;
    this.spans = new Map();
    r.line = this.line({ role: 'assistant', text });
    this.setState('speaking');
    const s = this.settings;
    try {
      await this.sayFn({
        cfg: this.cfg, meta: this.meta, model: s.tts, voice: s.voice, text: this.sayAs(text), speed: s.speed, signal: r.controller.signal,
        onAudio: (buf, rate) => { if (this.reply === r) this.play(0, this.toLine(r, 0, buf, rate)); },
      });
    } catch (e) {
      if (r.controller.signal.aborted) return;
      this.log(`the opening could not be said: ${e.message}`);
      if (FATAL.includes(e.code)) { this.end('error'); return; }
    }
    if (this.reply !== r) return;
    r.says[0].said = true;
    this.markFor(r);
    r.done = true;
  }

  /** A reply's clause audio, at whatever rate the voice makes it, down to the line's. */
  toLine(r, seq, buf, rate) {
    let res = r.res.get(seq);
    if (!res) { res = new LineResampler(rate); r.res.set(seq, res); }
    return res.push(samplesOf(buf));
  }

  markFor(r) {
    r.marksOut++;
    this.mark(() => { r.marksOut--; });
  }

  /* What was said and not yet answered, to the chatbot. */
  send() {
    if (this.turn) this.dropTurn();
    const { prior, segments } = this.pending;
    const gap = Array.from({ length: 6 }, () => new Int16Array(FRAME));
    const frames = segments.flatMap((seg, i) => (i ? [...gap, ...seg] : seg));
    const t = this.newReply({ endedAt: this.lastVoice });
    this.turn = t;
    this.setState('thinking');
    const signal = t.controller.signal;
    Promise.resolve()
      .then(() => this.turnFn({
        agent: this.agent, agentId: this.agentId, settings: this.settings, history: this.history.slice(-40), prior,
        wav: frames.length ? wavOf(frames) : null, cfg: this.cfg, meta: this.meta, baseUrl: this.baseUrl, signal,
        emit: (ev) => this.event(t, ev),
        ...this.turnExtras,
      }))
      .catch((e) => { if (!signal.aborted) this.event(t, { t: 'error', message: e.message, code: e.code || '' }); })
      .then(() => {
        if (t.done || signal.aborted) return;
        if (t.playing) { t.done = true; t.final = t.text; } else this.event(t, { t: 'error', message: 'The answer stopped before it was over.' });
      });
  }

  event(t, ev) {
    if (this.turn !== t && this.reply !== t) return;
    switch (ev.t) {
      case 'heard':
        t.heard = ev.text;
        if (this.userLine) this.edit(this.userLine, { text: ev.text, pending: true });
        else this.userLine = this.line({ role: 'user', text: ev.text, pending: true });
        break;
      case 'empty':
        this.turn = null;
        this.pending = { prior: '', segments: [] };
        this.drop(this.userLine);
        this.userLine = null;
        if (!this.inSpeech) this.setState('listening');
        break;
      case 'say':
        t.says.push({ seq: ev.seq, text: ev.text, said: false });
        break;
      case 'text':
        t.text += ev.d;
        if (t.line) this.edit(t.line, { text: t.text });
        break;
      case 'audio': {
        const pcm = this.toLine(t, ev.seq, ev.data, ev.rate);
        if (t.committed) this.playPart(t, ev.seq, pcm); else t.queue.push({ seq: ev.seq, pcm });
        break;
      }
      case 'said': {
        const s = t.says.find((x) => x.seq === ev.seq);
        if (s) s.said = true;
        if (t.committed) { if (t.playing) this.markFor(t); } else t.queue.push({ said: ev.seq });
        break;
      }
      case 'tool':
        t.tools.push(ev.name);
        if (t.line) this.edit(t.line, { tools: t.tools.slice() });
        break;
      case 'done':
        t.done = true;
        t.final = ev.text;
        t.tools = (ev.tools || []).map((x) => x.name);
        t.ended = !!ev.ended;
        if (t.committed && !t.playing) this.begin(t);
        break;
      case 'error':
        if (ev.seq !== undefined) break;   // one clause could not be voiced; the rest still is
        this.log(`a turn failed: ${ev.message}`);
        if (FATAL.includes(ev.code)) { this.end('error', ev.message); return; }
        if (t.playing) { t.done = true; t.final = t.text; break; }
        this.turn = null;
        this.pending = { prior: '', segments: [] };
        if (this.userLine) { this.edit(this.userLine, { pending: false }); this.userLine = null; }
        this.line({ role: 'error', text: ev.message });
        if (!this.inSpeech) this.setState('listening');
        break;
      default:
    }
  }

  /* The pause was long enough: they are done, and the answer may be heard. */
  commit(t) {
    t.committed = true;
    const queued = t.queue;
    t.queue = [];
    for (const q of queued) {
      if (q.pcm) this.playPart(t, q.seq, q.pcm);
      else if (t.playing) this.markFor(t);
    }
    if (!t.playing && t.done) this.begin(t);
  }

  playPart(t, seq, pcm) {
    if (!t.playing) this.spans = new Map();
    const at = this.play(seq, pcm);
    if (!t.playing && at !== null) {
      t.firstAudio = at;
      this.begin(t);
    }
  }

  /* The answer starts: what they said is now part of the conversation. */
  begin(t) {
    t.playing = true;
    this.reply = t;
    this.history.push({ role: 'user', content: t.heard || '' });
    this.pending = { prior: '', segments: [] };
    if (this.userLine) { this.edit(this.userLine, { pending: false }); this.userLine = null; }
    const ms = t.firstAudio && t.endedAt ? Math.max(0, Math.round(t.firstAudio - t.endedAt)) : null;
    if (ms !== null) this.log(`answered ${ms} ms after they stopped talking`);
    t.line = this.line({ role: 'assistant', text: t.text, ms, tools: t.tools.slice() });
    this.setState('speaking');
  }

  /* The answer was heard to the end. */
  finish(r) {
    this.reply = null;
    if (this.turn === r) this.turn = null;
    const text = r.greeting ? r.text : (r.final || r.text);
    this.history.push({ role: 'assistant', content: text });
    this.edit(r.line, { text, tools: r.tools.slice() });
    if (r.ended) { this.log('the chatbot hung up'); this.end('hangup'); return; }
    this.save();
    this.setState(this.inSpeech ? 'hearing' : this.turn ? 'thinking' : 'listening');
  }

  /* They talked over the answer: it stops where they cut in. */
  bargeIn() {
    const r = this.reply;
    const { now, spans } = this.stopPlaying();
    r.controller.abort();
    this.reply = null;
    if (this.turn === r) this.turn = null;
    const part = heardPart(r.says, spans, now);
    this.history.push({ role: 'assistant', content: part ? `${part}… ${CUT_MARK}` : CUT_MARK });
    this.edit(r.line, { text: part ? `${part}…` : '', cut: true });
    this.save();
    this.setState('hearing');
  }

  dropTurn() {
    const t = this.turn;
    this.turn = null;
    t.controller.abort();
    if (t.heard !== null) this.pending = { prior: t.heard, segments: [] };
  }

  save() {
    if (!this.history.some((m) => m.role === 'user' && m.content)) return Promise.resolve(false);
    const msgs = [];
    if (this.opening && this.opening.trim() && !(this.history[0] && this.history[0].role === 'assistant')) msgs.push({ role: 'assistant', content: this.opening.trim() });
    return Promise.resolve(this.saveFn(this.sessionId, this.agentId, [...msgs, ...this.history], 'phone', this.branchId)).catch(() => false);
  }

  /**
   * The call is over: `reason` 'stopped' when the caller hung up (Twilio
   * closes the stream itself); otherwise ('hangup', 'limit', 'error') the
   * line is dropped from here.
   */
  end(reason = 'stopped', message = '') {
    if (this.status === 'ended') return this.saving;
    if (this.turn) this.turn.controller.abort();
    if (this.reply) this.reply.controller.abort();
    this.turn = null;
    this.reply = null;
    if (this.userLine && this.userLine.pending) this.edit(this.userLine, { pending: false });
    this.line({ role: 'note', note: reason, ...(message ? { text: message } : {}) });
    this.state = 'ended';
    this.status = 'ended';
    this.changed();
    this.saving = this.save();
    if (reason !== 'stopped') this.hangUpFn();
    return this.saving;
  }
}

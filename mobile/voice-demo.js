/*
 * The front page's voice demo: talk out loud with the 8Legs demo agent, for a
 * few minutes, in English or Hebrew. Both front pages (landing/index.html on a
 * computer, mobile/index.html on a phone) carry the same markup, marked
 * [data-voice-demo], and load this file.
 *
 * It is the editor's Voice call (agentforge.html, VoiceCall) without the
 * editor: the microphone is heard here and cut into stretches of speech where
 * the person pauses; each goes to POST /api/demo-voice (op 'turn'), and the
 * answer comes back a clause at a time as audio. Talking over the answer
 * stops it. The server decides everything that costs money: which agent,
 * which models, how long a call lasts and how many there may be
 * (api/demo-voice.js). The waves are the sound itself: the person's
 * microphone while they talk, the agent's voice while it answers.
 */
(function () {
  'use strict';
  var root = document.documentElement;
  var box = document.querySelector('[data-voice-demo]');
  if (!box) return;

  var canvas = box.querySelector('.vdemo-wave');
  var callBtn = box.querySelector('[data-vd="call"]');
  var statusEl = box.querySelector('.vdemo-status');
  var captionEl = box.querySelector('.vdemo-caption');
  var langBtns = Array.prototype.slice.call(box.querySelectorAll('[data-vd-lang]'));

  var pageHe = function () { return root.getAttribute('data-lang') === 'he'; };
  /* Both languages are written; the page's stylesheet shows the one it is in. */
  var both = function (en, he) { return '<span class="en">' + en + '</span><span class="he">' + he + '</span>'; };
  var esc = function (s) { return String(s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); };

  var supported = !!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia && (window.AudioContext || window.webkitAudioContext) && window.AudioWorkletNode && window.fetch && window.ReadableStream);

  /* ─────────── the language of the conversation ─────────── */

  var chosen = null;   // the visitor's pick; until then, the page's language
  var talkLang = function () { return chosen || (pageHe() ? 'he' : 'en'); };
  function showLang() {
    var l = talkLang();
    langBtns.forEach(function (b) {
      var on = b.getAttribute('data-vd-lang') === l;
      b.classList.toggle('on', on);
      b.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
  }
  langBtns.forEach(function (b) {
    b.addEventListener('click', function () {
      if (call) return;
      chosen = b.getAttribute('data-vd-lang');
      showLang();
    });
  });
  new MutationObserver(showLang).observe(root, { attributes: true, attributeFilter: ['data-lang'] });
  showLang();

  /* ─────────── what it says under the waves ─────────── */

  var IDLE = both('Live voice demo, up to 3 minutes. It uses your microphone.', 'שיחת דמו קולית, עד 3 דקות. היא משתמשת במיקרופון שלכם.');
  var STATUS = {
    starting: both('Connecting…', 'מתחברים…'),
    listening: both('Listening. Ask anything about 8Legs', 'מקשיבה. שאלו כל דבר על 8Legs'),
    hearing: both('Listening…', 'מקשיבה…'),
    thinking: both('Thinking…', 'חושבת…'),
    speaking: both('Speaking. Talk over it to interrupt', 'מדברת. אפשר לקטוע אותה בדיבור'),
  };
  function setStatus(html, clock) {
    statusEl.innerHTML = html + (clock ? ' <b class="vd-clock">' + clock + '</b>' : '');
  }
  function setCaption(text) {
    if (!captionEl) return;
    captionEl.textContent = text || '';
    captionEl.setAttribute('dir', talkLang() === 'he' ? 'rtl' : 'ltr');
  }
  if (!supported) {
    setStatus(both('This browser cannot do voice calls. Try Chrome, Safari or Edge.', 'הדפדפן הזה לא תומך בשיחה קולית. נסו את Chrome, Safari או Edge.'));
    callBtn.disabled = true;
  } else {
    setStatus(IDLE);
  }

  /* ─────────── audio ─────────── */

  var RATE = 16000;
  var PREROLL = 15, START = 3, SEND = 18, COMMIT = 32, MIN_VOICED = 10, DUCK = 4, BARGE = 12, MAX_FRAMES = 30 * 50;
  /* Telling a voice from noise (mobile/rnnoise.js): how likely a frame must sound like a voice to start speech, and to carry it on. */
  var VOICE_ON = 0.55, VOICE_OFF = 0.3, VOICE_FADE = 0.6;
  var CUT_MARK = '[the person interrupted here]';
  var WORKLET = 'class VoiceTap extends AudioWorkletProcessor{constructor(){super();this.n=Math.round(sampleRate/50);this.buf=new Float32Array(this.n);this.at=0}process(i){const c=i[0]&&i[0][0];if(c)for(let k=0;k<c.length;k++){this.buf[this.at++]=c[k];if(this.at===this.n){this.port.postMessage(this.buf);this.buf=new Float32Array(this.n);this.at=0}}return true}}registerProcessor("voice-tap",VoiceTap);';

  function to16k(frame) {
    var n = RATE / 50, ratio = frame.length / n, out = new Int16Array(n);
    for (var i = 0; i < n; i++) {
      var a = Math.floor(i * ratio), b = Math.max(a + 1, Math.floor((i + 1) * ratio)), sum = 0;
      for (var j = a; j < b; j++) sum += frame[j];
      var v = sum / (b - a);
      out[i] = v <= -1 ? -32768 : v >= 1 ? 32767 : Math.round(v * 32767);
    }
    return out;
  }
  function wav64(frames) {
    var n = 0; frames.forEach(function (f) { n += f.length; });
    var buf = new ArrayBuffer(44 + n * 2), dv = new DataView(buf);
    var word = function (at, s) { for (var i = 0; i < s.length; i++) dv.setUint8(at + i, s.charCodeAt(i)); };
    word(0, 'RIFF'); dv.setUint32(4, 36 + n * 2, true); word(8, 'WAVE'); word(12, 'fmt '); dv.setUint32(16, 16, true);
    dv.setUint16(20, 1, true); dv.setUint16(22, 1, true); dv.setUint32(24, RATE, true); dv.setUint32(28, RATE * 2, true);
    dv.setUint16(32, 2, true); dv.setUint16(34, 16, true); word(36, 'data'); dv.setUint32(40, n * 2, true);
    var at = 44;
    frames.forEach(function (f) { for (var i = 0; i < f.length; i++, at += 2) dv.setInt16(at, f[i], true); });
    var bytes = new Uint8Array(buf), bin = '';
    for (var k = 0; k < bytes.length; k += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(k, k + 0x8000));
    return btoa(bin);
  }
  function pcmOf(b64) {
    var bin = atob(b64), bytes = new Uint8Array(bin.length & ~1);
    for (var i = 0; i < bytes.length; i++) bytes[i] = bin.charCodeAt(i);
    return new Int16Array(bytes.buffer);
  }
  async function readPcm(r, onPcm) {
    var rate = Number((/rate=(\d+)/.exec(r.headers.get('Content-Type') || '') || [])[1]) || 24000;
    var reader = r.body.getReader(), carry = null;
    for (;;) {
      var x = await reader.read();
      if (x.done) break;
      var bytes = x.value;
      if (carry) { var m = new Uint8Array(carry.length + bytes.length); m.set(carry); m.set(bytes, carry.length); bytes = m; }
      var even = bytes.length & ~1;
      carry = even < bytes.length ? bytes.slice(even) : null;
      if (even) onPcm(new Int16Array(bytes.slice(0, even).buffer), rate);
    }
  }

  /* The answer, queued piece after piece through one gain (turned down while they talk over it) and an analyser (the waves). */
  function Player(ctx) {
    this.ctx = ctx;
    this.gain = ctx.createGain();
    this.analyser = ctx.createAnalyser();
    this.analyser.fftSize = 256;
    this.analyser.smoothingTimeConstant = 0.6;
    this.gain.connect(this.analyser);
    this.analyser.connect(ctx.destination);
    this.at = 0; this.sources = new Set(); this.spans = new Map();
  }
  Player.prototype.play = function (seq, pcm, rate) {
    if (!pcm.length) return null;
    var buf = this.ctx.createBuffer(1, pcm.length, rate), ch = buf.getChannelData(0);
    for (var i = 0; i < pcm.length; i++) ch[i] = pcm[i] / 32768;
    var src = this.ctx.createBufferSource(), self = this;
    src.buffer = buf; src.connect(this.gain);
    var t = Math.max(this.ctx.currentTime + 0.03, this.at);
    src.start(t);
    this.at = t + buf.duration;
    this.sources.add(src);
    src.onended = function () { self.sources.delete(src); };
    var span = this.spans.get(seq) || { start: t, end: t, secs: 0 };
    span.end = this.at; span.secs += buf.duration;
    this.spans.set(seq, span);
    return t;
  };
  Player.prototype.busy = function () { return this.at > this.ctx.currentTime; };
  Player.prototype.fresh = function () { this.spans = new Map(); };
  Player.prototype.duck = function (on) { this.gain.gain.setTargetAtTime(on ? 0.25 : 1, this.ctx.currentTime, 0.04); };
  Player.prototype.stop = function () {
    var now = this.ctx.currentTime;
    this.sources.forEach(function (s) { try { s.stop(); } catch (e) { /* over */ } });
    this.sources.clear();
    var spans = this.spans;
    this.spans = new Map(); this.at = 0;
    this.gain.gain.cancelScheduledValues(now); this.gain.gain.setValueAtTime(1, now);
    return { now: now, spans: spans };
  };
  /* How loud the agent is right now, 0..1. */
  Player.prototype.level = function () {
    if (!this.buf) this.buf = new Uint8Array(this.analyser.fftSize);
    this.analyser.getByteTimeDomainData(this.buf);
    var sum = 0;
    for (var i = 0; i < this.buf.length; i++) { var v = (this.buf[i] - 128) / 128; sum += v * v; }
    return Math.sqrt(sum / this.buf.length);
  };

  function heardPart(says, spans, now) {
    var out = [];
    for (var i = 0; i < says.length; i++) {
      var s = says[i], span = spans.get(s.seq);
      if (!span || span.start >= now) break;
      if (s.said && span.end <= now) { out.push(s.text); continue; }
      var whole = s.said ? span.secs : Math.max(span.secs, s.text.length * 0.065);
      var words = s.text.split(/\s+/), k = Math.floor(words.length * Math.min(1, (now - span.start) / whole));
      if (k > 0) out.push(words.slice(0, k).join(' '));
      break;
    }
    return out.join(' ');
  }

  async function post(body, signal) {
    return fetch('/api/demo-voice', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: signal });
  }

  /* ─────────── one call ─────────── */

  var call = null;

  function Call(lang) {
    this.lang = lang;
    this.status = 'starting';
    this.history = [];
    this.pending = { prior: '', segments: [] };
    this.turn = null; this.reply = null;
    this.floor = 0.004; this.above = 0; this.quiet = 0; this.inSpeech = false;
    /* RNNoise, once loaded (until then, or without it, loudness alone); and what is known of the person (the server's 'caller'). */
    this.gate = null; this.voice = 1; this.caller = null;
    this.seg = []; this.voiced = 0; this.preroll = []; this.ducked = false; this.lastVoice = 0;
    this.mic = 0;
  }

  Call.prototype.show = function () {
    if (this.status === 'ended') return;
    setStatus(STATUS[this.status] || '', this.clock());
  };
  Call.prototype.clock = function () {
    if (!this.endsAt) return '';
    var s = Math.max(0, Math.ceil((this.endsAt - Date.now()) / 1000));
    return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');
  };
  Call.prototype.setStatus = function (s) {
    if (this.status === s || this.status === 'ended') return;
    this.status = s;
    this.show();
  };

  Call.prototype.start = async function () {
    var self = this;
    /* Made in the click, or Safari keeps it silent. */
    var ctx = new (window.AudioContext || window.webkitAudioContext)();
    this.ctx = ctx;
    this.show();
    try {
      await ctx.resume();
      this.stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 } });
    } catch (e) {
      this.fail(e && e.name === 'NotAllowedError'
        ? both('The microphone was not allowed. Allow it in the address bar and try again.', 'לא התקבלה גישה למיקרופון. אשרו אותה בשורת הכתובת ונסו שוב.')
        : both('The microphone could not be opened.', 'לא הצלחנו לפתוח את המיקרופון.'));
      return;
    }
    if (this.status === 'ended') { this.release(); return; }
    if (window.EightLegsVoiceGate) {
      window.EightLegsVoiceGate.create(ctx.sampleRate).then(function (g) {
        if (!g) return;
        if (self.status === 'ended') g.close(); else self.gate = g;
      });
    }
    var r;
    try {
      r = await post({ op: 'start', lang: this.lang });
    } catch (e) { r = null; }
    if (!r || !r.ok) {
      var code = '';
      try { code = ((await r.json()).error || {}).code || ''; } catch (e) { /* none */ }
      this.fail(code === 'DEMO_LIMIT'
        ? both('That is all the demo calls for today from here. Try again tomorrow.', 'אלה כל שיחות הדמו להיום מכאן. נסו שוב מחר.')
        : code === 'DEMO_BUSY'
        ? both('The demo is busy right now. Please try again later.', 'הדמו עמוס כרגע. נסו שוב מאוחר יותר.')
        : both('The demo is not available right now.', 'הדמו לא זמין כרגע.'));
      return;
    }
    var d = await r.json();
    if (this.status === 'ended') { this.release(); return; }
    this.token = d.token;
    this.endsAt = Date.now() + d.seconds * 1000;
    this.ticker = setInterval(function () {
      if (Date.now() >= self.endsAt && !(self.reply && self.reply.playing)) { self.timeUp(); return; }
      self.show();
    }, 500);
    try {
      var url = URL.createObjectURL(new Blob([WORKLET], { type: 'application/javascript' }));
      await ctx.audioWorklet.addModule(url);
      URL.revokeObjectURL(url);
      var tap = new AudioWorkletNode(ctx, 'voice-tap');
      tap.port.onmessage = function (e) { self.frame(e.data); };
      ctx.createMediaStreamSource(this.stream).connect(tap);
      var sink = ctx.createGain(); sink.gain.value = 0;
      tap.connect(sink); sink.connect(ctx.destination);
      this.player = new Player(ctx);
    } catch (e) {
      this.fail(both('The microphone could not be opened.', 'לא הצלחנו לפתוח את המיקרופון.'));
      return;
    }
    this.greet(d.greeting);
  };

  Call.prototype.greet = async function (text) {
    var self = this;
    var reply = { greeting: true, controller: new AbortController(), says: [{ seq: 0, text: text, said: false }], text: text, done: false, playing: true };
    this.reply = reply;
    this.player.fresh();
    setCaption(text);
    this.setStatus('speaking');
    try {
      var r = await post({ op: 'greet', token: this.token }, reply.controller.signal);
      if (!r.ok) throw new Error('HTTP ' + r.status);
      await readPcm(r, function (pcm, rate) { if (self.reply === reply) self.player.play(0, pcm, rate); });
    } catch (e) {
      if (reply.controller.signal.aborted) return;
      this.fail(both('The demo is not available right now.', 'הדמו לא זמין כרגע.'));
      return;
    }
    reply.says[0].said = true;
    reply.done = true;
  };

  Call.prototype.frame = function (samples) {
    if (this.status === 'ended') return;
    var sum = 0;
    for (var i = 0; i < samples.length; i++) sum += samples[i] * samples[i];
    var rms = Math.sqrt(sum / samples.length);
    this.mic = rms;
    var pcm = to16k(samples);
    var speaking = this.player && this.player.busy();
    /* A fan or the street can be loud, but it is not someone talking. */
    if (this.gate) this.voice = Math.max(this.gate.push(samples, 32768), this.voice * VOICE_FADE);
    var voiced = !this.gate || this.voice >= (this.inSpeech ? VOICE_OFF : VOICE_ON);
    var on = Math.max(this.floor * (speaking ? 4.5 : this.gate ? 2 : 3), speaking ? 0.02 : 0.01);
    var off = Math.max(this.floor * 2, 0.006);
    var loud = voiced && rms > (this.inSpeech ? off : on);

    if (!this.inSpeech) {
      this.preroll.push(pcm);
      if (this.preroll.length > PREROLL) this.preroll.shift();
      if (loud) { if (++this.above >= START) this.speechStarts(); }
      else {
        this.above = 0; this.quiet++;
        this.floor = Math.min(0.05, Math.max(0.0005, this.floor + (rms - this.floor) * (rms < this.floor ? 0.1 : 0.01)));
      }
    } else {
      this.seg.push(pcm);
      if (loud) { this.voiced++; this.quiet = 0; this.lastVoice = performance.now(); } else this.quiet++;
      if (this.reply && this.reply.playing && this.player.busy()) {
        if (this.voiced >= DUCK && !this.ducked) { this.player.duck(true); this.ducked = true; }
        if (this.voiced >= BARGE) this.bargeIn();
      } else if (this.turn && !this.turn.playing && this.voiced >= MIN_VOICED) {
        this.dropTurn();
      }
      if (this.voiced >= START && !(this.reply && this.reply.playing)) this.setStatus('hearing');
      if (this.quiet >= SEND || this.seg.length >= MAX_FRAMES) this.speechEnds();
    }
    var t = this.turn;
    if (t && !t.committed && !this.inSpeech && this.quiet >= COMMIT) this.commit(t);
    if (this.reply && this.reply.done && !this.player.busy()) this.finish(this.reply);
  };

  Call.prototype.speechStarts = function () {
    this.inSpeech = true; this.seg = this.preroll; this.preroll = [];
    this.voiced = this.above; this.above = 0; this.quiet = 0; this.ducked = false;
    this.lastVoice = performance.now();
  };

  Call.prototype.speechEnds = function () {
    this.inSpeech = false;
    var seg = this.seg; this.seg = [];
    if (this.ducked) { this.player.duck(false); this.ducked = false; }
    if ((this.reply && this.reply.playing) || this.voiced < MIN_VOICED) {
      if (!this.reply && !this.turn) this.setStatus('listening');
      else if (this.turn && !this.turn.playing) this.setStatus('thinking');
      return;
    }
    /* The clock ran out: what they say now is not sent. */
    if (Date.now() >= this.endsAt) return;
    this.pending.segments.push(seg);
    this.send();
  };

  Call.prototype.send = function () {
    if (this.turn) this.dropTurn();
    var prior = this.pending.prior, segments = this.pending.segments;
    var gap = []; for (var g = 0; g < 6; g++) gap.push(new Int16Array(RATE / 50));
    var frames = [];
    segments.forEach(function (seg, i) { if (i) frames = frames.concat(gap); frames = frames.concat(seg); });
    var t = { controller: new AbortController(), heard: null, committed: false, playing: false, queue: [], says: [], text: '', done: false };
    this.turn = t;
    this.setStatus('thinking');
    this.fetchTurn(t, { op: 'turn', token: this.token, history: this.history, prior: prior, audio: frames.length ? wav64(frames) : null, caller: this.caller });
  };

  Call.prototype.fetchTurn = async function (t, body) {
    try {
      var r = await post(body, t.controller.signal);
      if (!r.ok) {
        var code = '';
        try { code = ((await r.json()).error || {}).code || ''; } catch (e) { /* none */ }
        throw Object.assign(new Error('HTTP ' + r.status), { code: code });
      }
      var reader = r.body.getReader(), dec = new TextDecoder(), buf = '';
      for (;;) {
        var x = await reader.read();
        if (x.done) break;
        buf += dec.decode(x.value, { stream: true });
        var i;
        while ((i = buf.indexOf('\n\n')) >= 0) {
          var chunk = buf.slice(0, i);
          buf = buf.slice(i + 2);
          if (chunk.indexOf('data: ') === 0) this.event(t, JSON.parse(chunk.slice(6)));
        }
      }
      if (!t.done && !t.controller.signal.aborted) {
        if (t.playing) { t.done = true; t.final = t.text; } else this.event(t, { t: 'error' });
      }
    } catch (e) {
      if (t.controller.signal.aborted) return;
      this.event(t, { t: 'error', code: e.code || '' });
    }
  };

  var FATAL = ['CALL_OVER', 'NO_CALL', 'DEMO_OFF', 'DEMO_BUSY', 'VOICE_NEEDS_TOKENS', 'NOT_SET_UP', 'PLATFORM_OFF', 'NO_PLATFORM_KEY', 'BUDGET', 'ORG_CAP', 'ITEM_LIMIT', 'ORG_PUBLIC_CAP', 'BILLING_UNAVAILABLE'];

  Call.prototype.event = function (t, ev) {
    if (this.turn !== t && this.reply !== t) return;
    switch (ev.t) {
      case 'heard': t.heard = ev.text; break;
      case 'caller': t.caller = ev.caller; break;
      case 'empty':
        this.turn = null;
        this.pending = { prior: '', segments: [] };
        if (!this.inSpeech) this.setStatus('listening');
        break;
      case 'say': t.says.push({ seq: ev.seq, text: ev.text, said: false }); break;
      case 'text': t.text += ev.d; if (t.playing) setCaption(t.text); break;
      case 'audio': {
        var pcm = pcmOf(ev.data);
        if (t.committed) this.play(t, ev.seq, pcm, ev.rate); else t.queue.push([ev.seq, pcm, ev.rate]);
        break;
      }
      case 'said': {
        var s = t.says.filter(function (x) { return x.seq === ev.seq; })[0];
        if (s) s.said = true;
        break;
      }
      case 'done':
        t.done = true; t.final = ev.text; t.ended = !!ev.ended;
        if (t.committed && !t.playing) this.begin(t);
        break;
      case 'error':
        if (ev.seq !== undefined) break;
        if (FATAL.indexOf(ev.code) >= 0) {
          if (ev.code === 'CALL_OVER') { this.timeUp(); return; }
          this.fail(both('The demo is not available right now.', 'הדמו לא זמין כרגע.'));
          return;
        }
        if (t.playing) { t.done = true; t.final = t.text; break; }
        this.turn = null;
        this.pending = { prior: '', segments: [] };
        if (!this.inSpeech) this.setStatus('listening');
        break;
      default:
    }
  };

  Call.prototype.commit = function (t) {
    t.committed = true;
    var q = t.queue; t.queue = [];
    for (var i = 0; i < q.length; i++) this.play(t, q[i][0], q[i][1], q[i][2]);
    if (!t.playing && t.done) this.begin(t);
  };
  Call.prototype.play = function (t, seq, pcm, rate) {
    if (!t.playing) this.player.fresh();
    var at = this.player.play(seq, pcm, rate);
    if (!t.playing && at !== null) this.begin(t);
  };
  Call.prototype.begin = function (t) {
    t.playing = true;
    this.reply = t;
    this.history.push({ role: 'user', content: t.heard || '' });
    if (t.caller) this.caller = t.caller;
    this.pending = { prior: '', segments: [] };
    setCaption(t.text);
    this.setStatus('speaking');
  };
  Call.prototype.finish = function (r) {
    this.reply = null;
    if (this.turn === r) this.turn = null;
    var text = r.greeting ? r.text : (r.final || r.text);
    this.history.push({ role: 'assistant', content: text });
    if (r.ended || Date.now() >= this.endsAt) { this.end(both('Thanks for talking with us.', 'תודה ששוחחתם איתנו.')); return; }
    this.setStatus(this.inSpeech ? 'hearing' : this.turn ? 'thinking' : 'listening');
  };
  Call.prototype.bargeIn = function () {
    var r = this.reply, x = this.player.stop();
    this.ducked = false;
    r.controller.abort();
    this.reply = null;
    if (this.turn === r) this.turn = null;
    var part = heardPart(r.says, x.spans, x.now);
    this.history.push({ role: 'assistant', content: part ? part + '… ' + CUT_MARK : CUT_MARK });
    setCaption('');
    this.setStatus('hearing');
  };
  Call.prototype.dropTurn = function () {
    var t = this.turn;
    this.turn = null;
    t.controller.abort();
    if (t.heard !== null) this.pending = { prior: t.heard, segments: [] };
  };
  Call.prototype.timeUp = function () {
    this.end(both('That was the 3-minute demo. Build your own agent in a few minutes.', 'זה היה הדמו של 3 דקות. אפשר לבנות סוכן משלכם בכמה דקות.'));
  };
  Call.prototype.fail = function (html) { this.end(html); };
  Call.prototype.end = function (html) {
    if (this.status === 'ended') return;
    if (this.turn) this.turn.controller.abort();
    if (this.reply && this.reply.controller) this.reply.controller.abort();
    if (this.player) this.player.stop();
    this.turn = null; this.reply = null;
    clearInterval(this.ticker);
    this.release();
    this.status = 'ended';
    setStatus(html || IDLE);
    setCaption('');
    if (call === this) call = null;
    box.classList.remove('live');
    langBtns.forEach(function (b) { b.disabled = false; });
  };
  Call.prototype.release = function () {
    if (this.gate) { this.gate.close(); this.gate = null; }
    if (this.stream) this.stream.getTracks().forEach(function (tr) { tr.stop(); });
    if (this.ctx && this.ctx.state !== 'closed') this.ctx.close().catch(function () {});
  };
  /* What the waves show: the agent's voice while it plays, the person's otherwise. */
  Call.prototype.levels = function () {
    if (this.status === 'ended') return { who: 'idle', level: 0 };
    if (this.player && this.player.busy()) return { who: 'agent', level: this.player.level() * 3.2 };
    if (this.status === 'thinking') return { who: 'thinking', level: 0 };
    return { who: 'user', level: Math.max(0, this.mic - this.floor) * 9 };
  };

  callBtn.addEventListener('click', function () {
    if (call) { call.end(both('Call ended.', 'השיחה הסתיימה.')); return; }
    if (!supported) return;
    call = new Call(talkLang());
    box.classList.add('live');
    langBtns.forEach(function (b) { b.disabled = true; });
    setCaption('');
    call.start();
  });
  window.addEventListener('pagehide', function () { if (call) call.end(); });

  /* ─────────── the waves ─────────── */

  var cx = canvas.getContext('2d');
  var BARS = 56;
  var heights = new Float32Array(BARS);
  var level = 0, t0 = performance.now();
  var reducedOs = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  /* Still bars with reduced motion, or when the accessibility menu (a11y/a11y.js) stops animations. */
  function reduced() { return window.A11Y ? window.A11Y.still() : reducedOs; }
  var css = getComputedStyle(root);
  var AMBER = (css.getPropertyValue('--primary') || '#EF9F27').trim();
  var INK = (css.getPropertyValue('--text') || '#0d0f14').trim();
  var MUTED = (css.getPropertyValue('--text-muted') || '#8a97b0').trim();

  function size() {
    var dpr = Math.min(window.devicePixelRatio || 1, 2);
    var w = canvas.clientWidth, h = canvas.clientHeight;
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
      canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr);
    }
    cx.setTransform(dpr, 0, 0, dpr, 0, 0);
    return { w: w, h: h };
  }

  function draw(now) {
    var s = size();
    cx.clearRect(0, 0, s.w, s.h);
    var state = call ? call.levels() : { who: 'idle', level: 0 };
    var target = Math.min(1, state.level);
    level += (target - level) * (target > level ? 0.45 : 0.12);
    var time = (now - t0) / 1000;
    var gap = s.w / BARS, bw = Math.max(2, gap * 0.42), mid = s.h / 2;
    for (var i = 0; i < BARS; i++) {
      var x = i / (BARS - 1);
      /* Taller in the middle, quiet at the ends, like a voice. */
      var env = Math.pow(Math.sin(Math.PI * x), 1.4);
      var idle = 0.07 + 0.05 * Math.sin(time * 1.6 + i * 0.45);
      var wobble = 0.55 + 0.45 * Math.sin(time * 7 + i * 1.7) * Math.sin(time * 3.1 + i * 0.6);
      var want;
      if (state.who === 'thinking') want = 0.12 + 0.18 * Math.max(0, Math.sin(time * 5 - i * 0.35));
      else want = idle + level * wobble * 1.15;
      want = Math.min(1, want * env + 0.03);
      if (reduced()) want = 0.08 + level * 0.6 * env;
      heights[i] += (want - heights[i]) * 0.35;
      var h = Math.max(bw, heights[i] * (s.h - 4));
      cx.fillStyle = state.who === 'agent' ? AMBER : state.who === 'user' ? INK : state.who === 'thinking' ? AMBER : MUTED;
      cx.globalAlpha = state.who === 'idle' ? 0.55 : state.who === 'thinking' ? 0.6 : 0.95;
      var px = i * gap + (gap - bw) / 2, py = mid - h / 2, r = bw / 2;
      cx.beginPath();
      if (cx.roundRect) cx.roundRect(px, py, bw, h, r); else cx.rect(px, py, bw, h);
      cx.fill();
    }
    cx.globalAlpha = 1;
    requestAnimationFrame(draw);
  }
  requestAnimationFrame(draw);
})();

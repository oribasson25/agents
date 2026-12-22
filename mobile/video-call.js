/*
 * A chatbot's video call, in the page api/video/[agentId].js writes (any
 * website may frame it). The person talks out loud with the chatbot and can
 * show it things: with the camera (front or back) or by sharing their screen.
 *
 * The voice is the front page's voice demo (mobile/voice-demo.js) on another
 * endpoint: the microphone is cut into stretches of speech where the person
 * pauses, each goes to POST {op:'turn'}, and the answer comes back a clause at
 * a time as audio; talking over it stops it, as the chatbot's Voice call tab
 * allows (interrupt).
 *
 * Seeing (api/_video.js): while something is shown, the page takes still
 * pictures of it. While the person speaks it looks every SAMPLE_MS at a tiny
 * copy of the picture, and when that changed a lot keeps a picture (at most
 * two); when they stop, it takes the last one. Those go with the turn, as
 * JPEG. Nothing is sent while nothing is shown, and no picture is sent at any
 * other moment. The server answers with a line about them ('seen'), and the
 * conversation keeps that line, not the pictures.
 */
(function () {
  'use strict';
  var cfgEl = document.getElementById('vc-config');
  if (!cfgEl) return;
  var C = JSON.parse(cfgEl.textContent);
  var T = C.strings;
  var $ = function (id) { return document.getElementById(id); };
  var body = document.body;
  var view = $('view'), statusText = $('statusText'), clockEl = $('clock');
  var captionBox = $('caption'), captionText = $('captionText'), msgEl = $('msg');
  var goBtn = $('go'), micBtn = $('micBtn'), camBtn = $('camBtn'), flipBtn = $('flipBtn'), scrBtn = $('scrBtn'), endBtn = $('endBtn');
  var root = document.documentElement;

  var md = navigator.mediaDevices;
  var supported = !!(md && md.getUserMedia && (window.AudioContext || window.webkitAudioContext) && window.AudioWorkletNode && window.fetch && window.ReadableStream);
  var canShare = !!(md && md.getDisplayMedia) && !/Android|iPhone|iPad|iPod/i.test(navigator.userAgent);
  if (!canShare) scrBtn.hidden = true;
  /* Phones can't share their screen: say what they can show from here. */
  if (!canShare && C.screen) {
    var noticeEl = $('notice'), hintEl = $('hint');
    if (C.camera) {
      if (noticeEl) noticeEl.textContent = T.noticeCamera.replace('{name}', C.name);
      if (hintEl) hintEl.textContent = T.showHintCamera;
    } else {
      if (noticeEl) noticeEl.textContent = T.screenComputer.replace('{name}', C.name);
      if (hintEl) hintEl.textContent = '';
    }
  }
  var phone = !!(window.matchMedia && window.matchMedia('(pointer: coarse)').matches);
  if (!supported) { msgEl.textContent = T.unsupported; goBtn.disabled = true; }

  function svg(d) {
    return '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + d + '</svg>';
  }
  function setBtn(btn, iconKey, label, pressed) {
    btn.innerHTML = svg(C.icons[iconKey]);
    btn.title = label; btn.setAttribute('aria-label', label);
    if (pressed !== undefined) btn.setAttribute('aria-pressed', pressed ? 'true' : 'false');
  }
  function setStatus(text) { statusText.textContent = text || ''; }
  function setCaption(text) {
    captionText.textContent = text || '';
    captionBox.classList.toggle('on', !!text);
  }

  /* ─────────── audio (as mobile/voice-demo.js) ─────────── */

  var RATE = 16000;
  var PREROLL = 15, START = 3, SEND = 18, COMMIT = 32, MIN_VOICED = 10, DUCK = 4, BARGE = 12, MAX_SEG = 45 * 50;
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

  function post(payload, signal) {
    return fetch(C.endpoint, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload), signal: signal });
  }

  /* ─────────── what is shown ─────────── */

  /* How often the picture is looked at while they talk, and how many pictures go with a turn. */
  var SAMPLE_MS = 1200, MID_FRAMES = 2, CHANGED = 16;
  /* A picture's longest side and JPEG quality: a screen needs more to read its text. */
  var SIZE = { camera: [1024, 0.72], screen: [1568, 0.78] };
  var MAX_B64 = 520000;   // the server takes up to ~400 KB a picture
  var canvas = document.createElement('canvas'), c2d = canvas.getContext('2d');
  var tiny = document.createElement('canvas'), t2d = tiny.getContext('2d', { willReadFrequently: true });
  tiny.width = 32; tiny.height = 18;

  var shown = { stream: null, kind: '', facing: phone ? 'environment' : 'user', cameras: 0 };

  function showStream(stream, kind) {
    stopShown(true);
    shown.stream = stream; shown.kind = kind;
    view.srcObject = stream;
    view.classList.add('on');
    view.classList.toggle('mirror', kind === 'camera' && shown.facing === 'user');
    view.play().catch(function () { /* muted video plays on its own */ });
    stream.getVideoTracks().forEach(function (tr) {
      tr.addEventListener('ended', function () { if (shown.stream === stream) stopShown(); });
    });
    body.classList.add('showing');
    paintShowButtons();
  }
  function stopShown(quiet) {
    if (shown.stream) shown.stream.getTracks().forEach(function (tr) { tr.stop(); });
    shown.stream = null; shown.kind = '';
    view.srcObject = null;
    view.classList.remove('on', 'mirror');
    body.classList.remove('showing');
    if (!quiet) paintShowButtons();
  }
  function paintShowButtons() {
    var cam = shown.kind === 'camera', scr = shown.kind === 'screen';
    setBtn(camBtn, 'camera', cam ? T.cameraOff : T.camera, cam);
    setBtn(scrBtn, 'screen', scr ? T.screenOff : T.screen, scr);
    flipBtn.hidden = !(cam && shown.cameras > 1);
  }
  async function startCamera() {
    if (!C.camera) return;
    try {
      var s = await md.getUserMedia({ video: { facingMode: { ideal: shown.facing }, width: { ideal: 1280 }, height: { ideal: 720 } }, audio: false });
      var settings = s.getVideoTracks()[0] && s.getVideoTracks()[0].getSettings ? s.getVideoTracks()[0].getSettings() : {};
      if (settings.facingMode === 'user' || settings.facingMode === 'environment') shown.facing = settings.facingMode;
      try {
        var devices = await md.enumerateDevices();
        shown.cameras = devices.filter(function (d) { return d.kind === 'videoinput'; }).length;
      } catch (e) { shown.cameras = 0; }
      showStream(s, 'camera');
    } catch (e) {
      flash(T.noCamera);
    }
  }
  async function startScreen() {
    if (!C.screen || !canShare) return;
    try {
      var s = await md.getDisplayMedia({ video: { frameRate: { ideal: 5, max: 10 } }, audio: false });
      showStream(s, 'screen');
    } catch (e) {
      if (e && e.name !== 'NotAllowedError' && e.name !== 'AbortError') flash(T.noScreen);
    }
  }
  var flashTimer = null;
  function flash(text) {
    setCaption(text);
    clearTimeout(flashTimer);
    flashTimer = setTimeout(function () { if (captionText.textContent === text) setCaption(''); }, 4000);
  }

  /* A picture of what is shown now, as the server takes it ({ data, source, facing }), or null. */
  function grab() {
    if (!shown.stream || !view.videoWidth || view.readyState < 2) return null;
    var size = SIZE[shown.kind] || SIZE.camera;
    var w = view.videoWidth, h = view.videoHeight;
    for (var attempt = 0; attempt < 3; attempt++) {
      var side = size[0] * (attempt ? 0.8 : 1), q = size[1] - attempt * 0.12;
      var k = Math.min(1, side / Math.max(w, h));
      canvas.width = Math.round(w * k); canvas.height = Math.round(h * k);
      c2d.drawImage(view, 0, 0, canvas.width, canvas.height);
      var url = canvas.toDataURL('image/jpeg', q);
      var data = url.slice(url.indexOf(',') + 1);
      if (data.length <= MAX_B64) return { data: data, source: shown.kind, facing: shown.kind === 'camera' ? shown.facing : '', look: look() };
    }
    return null;
  }
  /* A tiny grey copy of the picture, to tell whether it changed. */
  function look() {
    if (!shown.stream || !view.videoWidth || view.readyState < 2) return null;
    t2d.drawImage(view, 0, 0, tiny.width, tiny.height);
    var px = t2d.getImageData(0, 0, tiny.width, tiny.height).data, out = new Uint8Array(tiny.width * tiny.height);
    for (var i = 0, j = 0; i < px.length; i += 4, j++) out[j] = (px[i] * 3 + px[i + 1] * 6 + px[i + 2]) / 10;
    return out;
  }
  function differ(a, b) {
    if (!a || !b) return true;
    var sum = 0;
    for (var i = 0; i < a.length; i++) sum += Math.abs(a[i] - b[i]);
    return sum / a.length > CHANGED;
  }

  /* ─────────── one call ─────────── */

  var call = null;

  function Call() {
    this.status = 'starting';
    this.history = [];
    this.pending = { prior: '', segments: [], frames: [] };
    this.turn = null; this.reply = null;
    this.floor = 0.004; this.above = 0; this.quiet = 0; this.inSpeech = false;
    this.gate = null; this.voice = 1; this.caller = null;
    /* Typing while it thinks, an office behind the call (mobile/call-sounds.js). */
    this.sounds = null;
    this.seg = []; this.voiced = 0; this.preroll = []; this.ducked = false;
    this.mic = 0; this.muted = false;
    this.sampler = null; this.lastLook = null;
  }

  Call.prototype.show = function () {
    if (this.status === 'ended') return;
    var s = this.muted && this.status !== 'speaking' && this.status !== 'thinking' ? T.muted : T[this.status] || '';
    setStatus(s);
    clockEl.textContent = this.clock();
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
  /* Whether talking over the answer stops it (the chatbot's Voice call tab). */
  Call.prototype.canCut = function (r) {
    return C.interrupt === 'always' || (C.interrupt === 'not-opening' && !r.greeting);
  };

  Call.prototype.start = async function () {
    var self = this;
    var ctx = new (window.AudioContext || window.webkitAudioContext)();
    this.ctx = ctx;
    this.show();
    try {
      await ctx.resume();
      this.stream = await md.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 } });
    } catch (e) {
      this.end(e && e.name === 'NotAllowedError' ? T.noMic : T.micFail);
      return;
    }
    if (this.status === 'ended') { this.release(); return; }
    if (window.EightLegsVoiceGate) {
      window.EightLegsVoiceGate.create(ctx.sampleRate).then(function (g) {
        if (!g) return;
        if (self.status === 'ended') g.close(); else self.gate = g;
      });
    }
    var r = null;
    try { r = await post({ op: 'start' }); } catch (e) { r = null; }
    if (!r || !r.ok) {
      var code = '';
      try { code = ((await r.json()).error || {}).code || ''; } catch (e) { /* none */ }
      this.end(code === 'SLOW_DOWN' ? T.busy : T.unavailable);
      return;
    }
    var d = await r.json();
    if (this.status === 'ended') { this.release(); return; }
    this.token = d.token;
    this.endsAt = Date.now() + d.seconds * 1000;
    this.ticker = setInterval(function () {
      if (Date.now() >= self.endsAt && !(self.reply && self.reply.playing)) { self.end(T.timeUp); return; }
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
      if (window.EightLegsCallSounds && C.sounds) this.sounds = window.EightLegsCallSounds.create(ctx);
    } catch (e) {
      this.end(T.micFail);
      return;
    }
    if (d.opening) this.greet(d.opening); else this.setStatus('listening');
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
      /* No voice for the opening: the call goes on, the opening shown as written. */
    }
    reply.says[0].said = true;
    reply.done = true;
  };

  Call.prototype.frame = function (samples) {
    if (this.status === 'ended') return;
    var sum = 0;
    for (var i = 0; i < samples.length; i++) sum += samples[i] * samples[i];
    var rms = this.muted ? 0 : Math.sqrt(sum / samples.length);
    this.mic = rms;
    var pcm = to16k(samples);
    var speaking = this.player && this.player.busy();
    if (this.gate && !this.muted) this.voice = Math.max(this.gate.push(samples, 32768), this.voice * VOICE_FADE);
    var voiced = !this.gate || this.voice >= (this.inSpeech ? VOICE_OFF : VOICE_ON);
    var on = Math.max(this.floor * (speaking ? 4.5 : this.gate ? 2 : 3), speaking ? 0.02 : 0.01);
    var off = Math.max(this.floor * 2, 0.006);
    var loud = !this.muted && voiced && rms > (this.inSpeech ? off : on);

    if (!this.inSpeech) {
      this.preroll.push(pcm);
      if (this.preroll.length > PREROLL) this.preroll.shift();
      if (loud) { if (++this.above >= START) this.speechStarts(); }
      else {
        this.above = 0; this.quiet++;
        if (!this.muted) this.floor = Math.min(0.05, Math.max(0.0005, this.floor + (rms - this.floor) * (rms < this.floor ? 0.1 : 0.01)));
      }
    } else {
      this.seg.push(pcm);
      if (loud) { this.voiced++; this.quiet = 0; } else this.quiet++;
      if (this.reply && this.reply.playing && this.player.busy()) {
        if (this.canCut(this.reply)) {
          if (this.voiced >= DUCK && !this.ducked) { this.player.duck(true); this.ducked = true; }
          if (this.voiced >= BARGE) this.bargeIn();
        }
      } else if (this.turn && !this.turn.playing && this.voiced >= MIN_VOICED) {
        this.dropTurn();
      }
      if (this.voiced >= START && !(this.reply && this.reply.playing)) this.setStatus('hearing');
      if (this.quiet >= SEND || this.seg.length >= MAX_SEG) this.speechEnds();
    }
    var t = this.turn;
    if (t && !t.committed && !this.inSpeech && this.quiet >= COMMIT) this.commit(t);
    if (this.reply && this.reply.done && !this.player.busy()) this.finish(this.reply);
    if (this.sounds) this.sounds.frame(C.sounds, this.work(), this.player.busy(), this.inSpeech);
  };
  /* What the agent is working on with nothing more to say yet: a turn not answered, or an answer that waits for a tool. */
  Call.prototype.work = function () {
    var t = this.turn, r = this.reply;
    if (t && !t.playing) return t;
    return r && r.playing && !r.done && !r.greeting ? r : null;
  };

  Call.prototype.speechStarts = function () {
    var self = this;
    this.inSpeech = true; this.seg = this.preroll; this.preroll = [];
    this.voiced = this.above; this.above = 0; this.quiet = 0; this.ducked = false;
    /* While they talk, a picture is kept when what is shown changed a lot. */
    this.lastLook = look();
    clearInterval(this.sampler);
    this.sampler = setInterval(function () { self.sample(); }, SAMPLE_MS);
  };
  Call.prototype.sample = function () {
    if (!this.inSpeech || !shown.stream) return;
    var now = look();
    if (!differ(now, this.lastLook)) return;
    var f = grab();
    if (!f) return;
    this.lastLook = f.look;
    this.pending.frames.push(f);
    if (this.pending.frames.length > MID_FRAMES) this.pending.frames.shift();
  };

  Call.prototype.speechEnds = function () {
    this.inSpeech = false;
    clearInterval(this.sampler); this.sampler = null;
    var seg = this.seg; this.seg = [];
    if (this.ducked) { this.player.duck(false); this.ducked = false; }
    if ((this.reply && this.reply.playing) || this.voiced < MIN_VOICED) {
      if (!this.reply && !this.turn) this.setStatus('listening');
      else if (this.turn && !this.turn.playing) this.setStatus('thinking');
      return;
    }
    if (Date.now() >= this.endsAt) return;
    this.pending.segments.push(seg);
    this.send();
  };

  /* The pictures for a turn: the ones kept while they spoke that differ from the last, then the last. */
  Call.prototype.framesNow = function () {
    var last = grab();
    var mid = this.pending.frames.filter(function (f) { return !last || differ(f.look, last.look); }).slice(-MID_FRAMES);
    var all = last ? mid.concat([last]) : mid;
    return all.map(function (f) { return { data: f.data, source: f.source, facing: f.facing }; });
  };

  Call.prototype.send = function () {
    if (this.turn) this.dropTurn();
    var prior = this.pending.prior, segments = this.pending.segments;
    var gap = []; for (var g = 0; g < 6; g++) gap.push(new Int16Array(RATE / 50));
    var frames = [];
    segments.forEach(function (seg, i) { if (i) frames = frames.concat(gap); frames = frames.concat(seg); });
    var pictures = this.framesNow();
    /* Now the turn's own: given back by dropTurn if they carry on talking. */
    this.pending.frames = [];
    var t = { controller: new AbortController(), heard: null, note: '', committed: false, playing: false, queue: [], says: [], text: '', done: false, pictures: pictures };
    this.turn = t;
    this.setStatus('thinking');
    this.fetchTurn(t, { op: 'turn', token: this.token, history: this.history, prior: prior, audio: frames.length ? wav64(frames) : null, frames: pictures, caller: this.caller });
  };

  Call.prototype.fetchTurn = async function (t, payload) {
    try {
      var r = await post(payload, t.controller.signal);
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

  var FATAL = ['CALL_OVER', 'NO_CALL', 'VIDEO_OFF', 'VOICE_NEEDS_TOKENS', 'NOT_SET_UP', 'PLATFORM_OFF', 'NO_PLATFORM_KEY', 'BUDGET', 'ORG_CAP', 'ITEM_LIMIT', 'ORG_PUBLIC_CAP', 'BILLING_UNAVAILABLE', 'FORBIDDEN'];

  Call.prototype.event = function (t, ev) {
    if (this.turn !== t && this.reply !== t) return;
    switch (ev.t) {
      case 'heard': t.heard = ev.text; break;
      case 'seen':
        t.note = typeof ev.note === 'string' ? ev.note : '';
        /* Already in the conversation: the note goes before what they said. */
        if (t.at !== undefined && this.history[t.at]) this.history[t.at].content = this.userLine(t);
        break;
      case 'caller': t.caller = ev.caller; break;
      case 'empty':
        this.turn = null;
        this.pending = { prior: '', segments: [], frames: [] };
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
          this.end(ev.code === 'CALL_OVER' ? T.timeUp : T.unavailable);
          return;
        }
        if (t.playing) { t.done = true; t.final = t.text; break; }
        this.turn = null;
        this.pending = { prior: '', segments: [], frames: [] };
        if (!this.inSpeech) this.setStatus('listening');
        break;
      default:
    }
  };

  Call.prototype.userLine = function (t) { return (t.note ? t.note + '\n' : '') + (t.heard || ''); };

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
    this.history.push({ role: 'user', content: this.userLine(t) });
    t.at = this.history.length - 1;
    if (t.caller) this.caller = t.caller;
    this.pending = { prior: '', segments: [], frames: [] };
    setCaption(t.text);
    this.setStatus('speaking');
  };
  Call.prototype.finish = function (r) {
    this.reply = null;
    if (this.turn === r) this.turn = null;
    var text = r.greeting ? r.text : (r.final || r.text);
    this.history.push({ role: 'assistant', content: text });
    setCaption('');
    if (r.ended) { this.end(T.ended); return; }
    if (Date.now() >= this.endsAt) { this.end(T.timeUp); return; }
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
    /* They carried on: what was heard goes again with what they say next, and so do the pictures, if what is shown changes. */
    if (t.heard !== null) this.pending.prior = t.heard;
    this.pending.frames = (t.pictures || []).map(function (f) { return { data: f.data, source: f.source, facing: f.facing, look: null }; }).concat(this.pending.frames).slice(-MID_FRAMES);
  };
  Call.prototype.toggleMute = function () {
    var muted = this.muted = !this.muted;
    this.stream.getAudioTracks().forEach(function (tr) { tr.enabled = !muted; });
    setBtn(micBtn, this.muted ? 'micOff' : 'mic', this.muted ? T.micOn : T.mic, this.muted);
    micBtn.classList.toggle('off', this.muted);
    if (this.muted && this.inSpeech) { this.inSpeech = false; this.seg = []; clearInterval(this.sampler); }
    this.show();
  };
  Call.prototype.end = function (text) {
    if (this.status === 'ended') return;
    if (this.turn) this.turn.controller.abort();
    if (this.reply && this.reply.controller) this.reply.controller.abort();
    if (this.player) this.player.stop();
    this.turn = null; this.reply = null;
    clearInterval(this.ticker); clearInterval(this.sampler);
    this.release();
    this.status = 'ended';
    if (call === this) call = null;
    stopShown();
    setCaption(''); setStatus(''); clockEl.textContent = '';
    root.style.setProperty('--lvl', '0');
    body.classList.remove('live');
    msgEl.textContent = text || '';
    goBtn.textContent = T.again;
  };
  Call.prototype.release = function () {
    if (this.sounds) { this.sounds.close(); this.sounds = null; }
    if (this.gate) { this.gate.close(); this.gate = null; }
    if (this.stream) this.stream.getTracks().forEach(function (tr) { tr.stop(); });
    if (this.ctx && this.ctx.state !== 'closed') this.ctx.close().catch(function () {});
  };

  /* ─────────── the buttons ─────────── */

  goBtn.addEventListener('click', function () {
    if (call || !supported) return;
    msgEl.textContent = '';
    setBtn(micBtn, 'mic', T.mic, false); micBtn.classList.remove('off');
    paintShowButtons();
    body.classList.add('live');
    setCaption('');
    call = new Call();
    call.start();
  });
  endBtn.addEventListener('click', function () { if (call) call.end(T.ended); });
  micBtn.addEventListener('click', function () { if (call && call.stream) call.toggleMute(); });
  camBtn.addEventListener('click', function () { if (shown.kind === 'camera') stopShown(); else startCamera(); });
  scrBtn.addEventListener('click', function () { if (shown.kind === 'screen') stopShown(); else startScreen(); });
  flipBtn.addEventListener('click', function () {
    if (shown.kind !== 'camera') return;
    shown.facing = shown.facing === 'user' ? 'environment' : 'user';
    /* Many phones open one camera at a time: the one in use is closed first. */
    stopShown(true);
    startCamera();
  });
  window.addEventListener('pagehide', function () { if (call) call.end(); stopShown(); });

  /* ─────────── the agent's face moves with its voice ─────────── */

  var level = 0;
  var still = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  function tick() {
    var want = call && call.player && call.player.busy() ? Math.min(1, call.player.level() * 4) : call && call.status === 'thinking' ? 0.12 : 0;
    level += (want - level) * (want > level ? 0.5 : 0.15);
    root.style.setProperty('--lvl', still ? '0' : level.toFixed(3));
    requestAnimationFrame(tick);
  }
  requestAnimationFrame(tick);
})();

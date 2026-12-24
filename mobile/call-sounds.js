/*
 * The sounds behind a call in a browser (agent.voice.thinkingSound and
 * agent.voice.background, the Voice call tab's "Sounds on the call"): typing
 * or paper while the agent works on its answer, and an office behind the
 * whole call. The editor's voice call (agentforge.html) and the video call
 * (mobile/video-call.js) load this file; a phone call has the same sounds
 * mixed on the server (api/_callSounds.js).
 *
 * They play beside the answer, through a gain of their own, so what is known
 * of the answer (when it is over, how loud it is, stopping it) stays as it
 * was. The browser's echo cancellation takes them out of the microphone, as
 * it does the voice.
 *
 * The loops (mobile/sounds, made by probes/make-call-sounds.py) are fetched
 * only when a call uses them. One that cannot be had is not heard; the call
 * goes on.
 */
(function () {
  'use strict';
  var THINK_AFTER = 0.75;     // seconds of silence before a thinking sound starts (THINK_AFTER_MS)
  var THINKING_GAIN = 0.35;
  var BACKGROUND_GAIN = { low: 0.0625, medium: 0.125, high: 0.28 };
  var PAD = 0.25;             // each file has this much of the loop's end before it, and of its start after it
  var LOOPS = {
    typing: { secs: 12, starts: [0.02, 3.635, 7.206, 9.227] },
    paper: { secs: 12, starts: [0.02, 1.1, 2.203, 3.365, 4.403, 5.423, 6.425, 7.334, 8.365, 9.27, 10.258] },
    office: { secs: 32, starts: [0] },
  };

  /* The files as fetched, once a page; each call decodes its own. */
  var files = {};
  function fileOf(name) {
    if (!files[name]) {
      files[name] = fetch('/mobile/sounds/' + name + '.mp3').then(function (r) {
        if (!r.ok) throw new Error('HTTP ' + r.status);
        return r.arrayBuffer();
      }).catch(function (e) { delete files[name]; throw e; });
    }
    return files[name];
  }

  function Sounds(ctx, out) {
    this.ctx = ctx;
    this.out = out || ctx.destination;   // where the call is heard
    this.buffers = {};        // decoded, by name; null while on its way, or when it could not be had
    this.level = '';          // the office's, as it plays now
    this.office = null;
    this.thinking = null;     // the source that plays now
    this.last = 0;            // where in the loop typing last began
    this.workOn = null;
    this.from = 0;
    this.closed = false;
  }

  Sounds.prototype.bufferOf = function (name) {
    var self = this;
    if (this.buffers[name] === undefined) {
      this.buffers[name] = null;
      fileOf(name).then(function (bytes) { return self.closed ? null : self.ctx.decodeAudioData(bytes.slice(0)); })
        .then(function (buf) { self.buffers[name] = buf || null; })
        .catch(function (e) { console.warn('[call sounds] ' + name + ' could not be loaded:', e && e.message); });
    }
    return this.buffers[name];
  };

  /* A loop playing from `at` seconds in, through a gain of its own. */
  Sounds.prototype.play = function (name, at, volume, fade) {
    var buf = this.bufferOf(name);
    if (!buf) return null;
    var now = this.ctx.currentTime;
    var src = this.ctx.createBufferSource(), gain = this.ctx.createGain();
    src.buffer = buf;
    src.loop = true;
    src.loopStart = PAD;
    src.loopEnd = PAD + LOOPS[name].secs;
    gain.gain.setValueAtTime(0, now);
    gain.gain.linearRampToValueAtTime(volume, now + fade);
    src.connect(gain);
    gain.connect(this.out);
    src.start(now, PAD + at);
    return { src: src, gain: gain };
  };
  Sounds.prototype.drop = function (x, fade) {
    var now = this.ctx.currentTime;
    try {
      x.gain.gain.cancelScheduledValues(now);
      x.gain.gain.setTargetAtTime(0, now, fade / 3);
      x.src.stop(now + fade * 2);
    } catch (e) { /* already over */ }
  };

  /*
   * Called with every 20 ms of the microphone. `settings` are the call's
   * (thinkingSound, background), read each time, so a change is heard at once.
   * `work` is what the agent is working on with nothing said yet, or null (an
   * object per turn: another one is another wait); `busy`: its voice is
   * playing; `hush`: the person is talking.
   */
  Sounds.prototype.frame = function (settings, work, busy, hush) {
    if (this.closed) return;
    var s = settings || {}, now = this.ctx.currentTime;
    var level = BACKGROUND_GAIN[s.background] ? s.background : '';
    var kind = s.thinkingSound === 'typing' || s.thinkingSound === 'paper' ? s.thinkingSound : '';

    if (level !== this.level) {
      if (!level) {
        if (this.office) this.drop(this.office, 0.2);
        this.office = null;
        this.level = '';
      } else if (this.office) {
        this.office.gain.gain.cancelScheduledValues(now);
        this.office.gain.gain.setTargetAtTime(BACKGROUND_GAIN[level], now, 0.1);
        this.level = level;
      } else {
        this.office = this.play('office', Math.random() * LOOPS.office.secs, BACKGROUND_GAIN[level], 0.4);
        if (this.office) this.level = level;   // else: once it is loaded
      }
    }

    if (kind) this.bufferOf(kind);
    if (!work || busy || (work !== this.workOn && this.workOn !== 'passing')) this.from = now;
    this.workOn = work;
    var want = !!kind && !!work && !busy && !hush && now - this.from >= THINK_AFTER;
    if (this.thinking && (!want || this.thinking.kind !== kind)) {
      this.drop(this.thinking, 0.03);
      this.thinking = null;
    }
    if (want && !this.thinking) {
      /* Each time from the next place where typing begins, so it does not sound the same at every answer. */
      var starts = LOOPS[kind].starts, at = starts[0];
      for (var i = 0; i < starts.length; i++) if (starts[i] > this.last) { at = starts[i]; break; }
      this.thinking = this.play(kind, at, THINKING_GAIN, 0.005);
      if (this.thinking) { this.thinking.kind = kind; this.last = at; }
    }
  };

  /* The call is over. */
  Sounds.prototype.close = function () {
    if (this.closed) return;
    if (this.thinking) this.drop(this.thinking, 0.03);
    if (this.office) this.drop(this.office, 0.03);
    this.thinking = null;
    this.office = null;
    this.closed = true;
  };

  /* A few seconds of one sound, as loud as on a call, for the Voice call tab. Resolves when it is over; `stop()` ends it. */
  function preview(settings) {
    var ctx = new (window.AudioContext || window.webkitAudioContext)();
    var sounds = new Sounds(ctx), name = settings.background ? 'office' : settings.thinkingSound;
    var over = false, finish, timer = null;
    var done = new Promise(function (r) { finish = r; });
    var stop = function () {
      if (over) return;
      over = true;
      clearTimeout(timer);
      sounds.close();
      ctx.close().catch(function () {});
      finish();
    };
    var volume = settings.background ? BACKGROUND_GAIN[settings.background] : THINKING_GAIN;
    ctx.resume().then(function () { return fileOf(name); }).then(function (bytes) { return ctx.decodeAudioData(bytes.slice(0)); }).then(function (buf) {
      if (over) return;
      sounds.buffers[name] = buf;
      sounds.play(name, LOOPS[name].starts[0], volume, 0.02);
      timer = setTimeout(stop, 6000);
    }).catch(stop);
    return { done: done, stop: stop };
  }

  window.EightLegsCallSounds = {
    create: function (ctx, out) { return new Sounds(ctx, out); },
    preview: preview,
    THINK_AFTER: THINK_AFTER, THINKING_GAIN: THINKING_GAIN, BACKGROUND_GAIN: BACKGROUND_GAIN, LOOPS: LOOPS,
  };
})();

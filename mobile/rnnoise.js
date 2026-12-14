/*
 * Telling a voice from noise in a voice call in the browser: RNNoise, the
 * same as a phone call uses on the server (api/_rnnoise.js, which explains
 * it). window.EightLegsVoiceGate.create(rate) gives a gate for the
 * microphone's audio at `rate` Hz, or null when it cannot load (speech is
 * then told by loudness alone); gate.push(samples, 32768) says how likely
 * those samples held a voice, 0 to 1. The WebAssembly is mobile/rnnoise.wasm
 * (from @jitsi/rnnoise-wasm, Apache-2.0: mobile/rnnoise.LICENSE).
 */
(function () {
  'use strict';
  var RATE = 48000;
  var SIZE = 480;
  var loading = null;

  function load() {
    if (!loading) {
      loading = (async function () {
        if (!window.WebAssembly || !window.fetch) return null;
        var mem = null;
        var imports = { a: {
          b: function (dest, src, num) { new Uint8Array(mem.buffer).copyWithin(dest, src, src + num); },
          a: function (size) {
            size >>>= 0;
            if (size > 2147483648) return 0;
            try { mem.grow(Math.max(0, (size - mem.buffer.byteLength + 65535) >>> 16)); return 1; } catch (e) { return 0; }
          },
        } };
        var r = await fetch('/mobile/rnnoise.wasm');
        if (!r.ok) return null;
        var made = await WebAssembly.instantiate(await r.arrayBuffer(), imports);
        var x = made.instance.exports;
        mem = x.c;
        x.d();
        return {
          mem: mem,
          create: function () { return x.f(0); },
          destroy: function (st) { x.h(st); },
          malloc: function (n) { return x.g(n); },
          free: function (p) { x.i(p); },
          process: function (st, out, inp) { return x.j(st, out, inp); },
        };
      })().catch(function () { return null; });
    }
    return loading;
  }

  function Gate(m, rate) {
    this.m = m;
    this.step = (Number(rate) || RATE) / RATE;
    this.state = m.create();
    this.inP = m.malloc(SIZE * 4);
    this.outP = m.malloc(SIZE * 4);
    this.buf = new Float32Array(SIZE);
    this.at = 0;
    this.pos = 0;
    this.prev = 0;
    this.vad = 0;
  }

  Gate.prototype.push = function (samples, scale) {
    if (!this.state) return this.vad;
    scale = scale || 1;
    var n = samples.length;
    var best = -1;
    var pos = this.pos;
    while (pos < n) {
      var i = Math.floor(pos);
      var a = i === 0 ? this.prev : samples[i - 1] * scale;
      var b = samples[i] * scale;
      this.buf[this.at++] = a + (b - a) * (pos - i);
      if (this.at === SIZE) {
        this.at = 0;
        new Float32Array(this.m.mem.buffer, this.inP, SIZE).set(this.buf);
        this.vad = this.m.process(this.state, this.outP, this.inP);
        if (this.vad > best) best = this.vad;
      }
      pos += this.step;
    }
    this.pos = pos - n;
    if (n) this.prev = samples[n - 1] * scale;
    return best >= 0 ? best : this.vad;
  };

  Gate.prototype.close = function () {
    if (!this.state) return;
    this.m.destroy(this.state);
    this.m.free(this.inP);
    this.m.free(this.outP);
    this.state = 0;
  };

  window.EightLegsVoiceGate = {
    create: function (rate) {
      return load().then(function (m) { return m ? new Gate(m, rate) : null; }, function () { return null; });
    },
  };
})();

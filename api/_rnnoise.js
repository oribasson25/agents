import { RNNOISE_WASM } from './_rnnoiseWasm.js';

/*
 * Telling a voice from noise on a call: RNNoise, a small neural network that
 * removes background noise and, for every 10 ms of audio, says how likely it
 * is that a person is speaking in it (0 to 1). A call's speech detection used
 * only loudness, so a fan, traffic or a television loud enough counted as the
 * caller talking: it cut the agent off, or held a turn open so the agent never
 * answered. With this, a stretch has to sound like a voice as well as be loud.
 *
 * RNNoise works on 48 kHz audio in frames of 480 samples, with samples on the
 * 16-bit scale. VoiceGate takes audio at any rate (a phone line's 8 kHz, a
 * browser's 44.1 or 48 kHz), brings it to 48 kHz and says, for each piece
 * pushed, how likely it held a voice.
 *
 * The WebAssembly comes from @jitsi/rnnoise-wasm (api/_rnnoiseWasm.js), loaded
 * here without its Emscripten wrapper, which only runs in a browser build. The
 * browser has the same loader in mobile/rnnoise.js.
 */

export const RNNOISE_RATE = 48000;
const SIZE = 480;

let loading = null;

function b64bytes(b64) {
  return typeof Buffer !== 'undefined' ? Buffer.from(b64, 'base64') : Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
}

/** The module, loaded once per process; null when it cannot be (speech detection then goes on loudness alone). */
export function loadRnnoise() {
  if (!loading) {
    loading = (async () => {
      let mem = null;
      const imports = { a: {
        /* emscripten_memcpy_big */
        b: (dest, src, num) => { new Uint8Array(mem.buffer).copyWithin(dest, src, src + num); },
        /* emscripten_resize_heap */
        a: (size) => {
          size >>>= 0;
          if (size > 2 ** 31) return 0;
          try { mem.grow(Math.max(0, (size - mem.buffer.byteLength + 65535) >>> 16)); return 1; } catch { return 0; }
        },
      } };
      const { instance } = await WebAssembly.instantiate(b64bytes(RNNOISE_WASM), imports);
      const x = instance.exports;
      mem = x.c;
      x.d(); /* __wasm_call_ctors */
      return {
        mem,
        create: () => x.f(0),          /* rnnoise_create(default model) */
        destroy: (st) => x.h(st),      /* rnnoise_destroy */
        malloc: (n) => x.g(n),
        free: (p) => x.i(p),
        process: (st, out, inp) => x.j(st, out, inp), /* rnnoise_process_frame → voice probability */
      };
    })().catch((err) => {
      console.warn('[rnnoise] could not load, speech is told by loudness alone:', err.message);
      return null;
    });
  }
  return loading;
}

export class VoiceGate {
  /** A gate for audio at `rate` Hz, or null when RNNoise cannot load. */
  static async create(rate) {
    const m = await loadRnnoise();
    return m ? new VoiceGate(m, rate) : null;
  }

  constructor(m, rate) {
    this.m = m;
    this.rate = Number(rate) || RNNOISE_RATE;
    this.step = this.rate / RNNOISE_RATE;
    this.state = m.create();
    this.inP = m.malloc(SIZE * 4);
    this.outP = m.malloc(SIZE * 4);
    this.buf = new Float32Array(SIZE);
    this.at = 0;
    this.pos = 0;
    this.prev = 0;
    this.vad = 0;
  }

  /**
   * Audio, oldest first, on the 16-bit scale (`scale` turns other samples into
   * it: 32768 for a browser's -1..1). Returns how likely the piece held a voice:
   * the highest of the 10 ms frames it completed, or the last one's when it
   * completed none.
   */
  push(samples, scale = 1) {
    if (!this.state) return this.vad;
    const n = samples.length;
    let best = -1;
    let pos = this.pos;
    /* Linear interpolation up to 48 kHz; index 0 of the stretch is the last sample of the piece before. */
    while (pos < n) {
      const i = Math.floor(pos);
      const a = i === 0 ? this.prev : samples[i - 1] * scale;
      const b = samples[i] * scale;
      this.buf[this.at++] = a + (b - a) * (pos - i);
      if (this.at === SIZE) {
        this.at = 0;
        const v = this.frame();
        if (v > best) best = v;
      }
      pos += this.step;
    }
    this.pos = pos - n;
    if (n) this.prev = samples[n - 1] * scale;
    return best >= 0 ? best : this.vad;
  }

  frame() {
    const { m } = this;
    new Float32Array(m.mem.buffer, this.inP, SIZE).set(this.buf);
    this.vad = m.process(this.state, this.outP, this.inP);
    return this.vad;
  }

  close() {
    if (!this.state) return;
    this.m.destroy(this.state);
    this.m.free(this.inP);
    this.m.free(this.outP);
    this.state = 0;
  }
}

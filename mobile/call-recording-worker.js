/*
 * Turns a test call's sound into MP3 as it happens (mobile/call-recording.js
 * starts it, away from the page so the page never waits for it). It is sent
 *   { rate }                the sound's sample rate, once
 *   { pcm: Float32Array }   the next stretch of it, one channel
 *   { stop: true }          the call is over
 * and answers with { part: ArrayBuffer }, about PART_SECS of the recording
 * at a time, then { done: true }. The parts one after the other are the file:
 * MP3 at a constant rate, so a player knows its length and can go to any
 * second of it, in every browser.
 */
'use strict';
importScripts('/mobile/lame.js');

var KBPS = 40;              // 5 KB a second: 3 MB for ten minutes
var PART_SECS = 15;
var MAX_SECS = 60 * 60;     // what is said after an hour is not recorded
var FRAME = 1152;

var enc = null;
var step = 1;               // samples in for each one out
var outRate = 24000;
var taps = null;            // takes out what the lower rate cannot hold
var hist = null;            // the last samples in, for the filter
var phase = 0;
var pending = new Int16Array(FRAME);
var filled = 0;
var bytes = [];
var size = 0;
var secs = 0;
var partSecs = 0;
var over = false;

/* The rate of the recording: a half or a quarter of the device's, up to 24 kHz (the agent's voice comes at 24 kHz). */
function begin(rate) {
  step = Math.max(1, Math.round(rate / (rate % 11025 ? 24000 : 22050)));
  outRate = rate / step;
  if ([8000, 11025, 12000, 16000, 22050, 24000, 32000].indexOf(outRate) < 0) throw new Error('no MP3 at ' + outRate + ' Hz');
  enc = new lamejs.Mp3Encoder(1, outRate, KBPS);
  if (step === 1) return;
  var n = 16 * step + 1, mid = (n - 1) / 2, sum = 0;
  taps = new Float32Array(n);
  for (var i = 0; i < n; i++) {
    var x = i - mid;
    var sinc = x === 0 ? 1 : Math.sin(Math.PI * x * 0.92 / step) / (Math.PI * x * 0.92 / step);
    taps[i] = sinc * (0.54 + 0.46 * Math.cos(Math.PI * x / mid));
    sum += taps[i];
  }
  for (var j = 0; j < n; j++) taps[j] /= sum;
  hist = new Float32Array(n - 1);
}

function lower(pcm) {
  if (step === 1) return pcm;
  var t = taps, n = t.length;
  var all = new Float32Array(hist.length + pcm.length);
  all.set(hist);
  all.set(pcm, hist.length);
  var out = [];
  var at = phase;
  for (; at + n <= all.length; at += step) {
    var sum = 0;
    for (var i = 0; i < n; i++) sum += all[at + i] * t[i];
    out.push(sum);
  }
  phase = at - (all.length - hist.length);
  hist = all.slice(all.length - hist.length);
  return out;
}

function keep(chunk) {
  if (!chunk || !chunk.length) return;
  bytes.push(new Uint8Array(chunk));
  size += chunk.length;
}
function send() {
  if (!size) return;
  var part = new Uint8Array(size), at = 0;
  for (var i = 0; i < bytes.length; i++) { part.set(bytes[i], at); at += bytes[i].length; }
  bytes = [];
  size = 0;
  partSecs = 0;
  postMessage({ part: part.buffer }, [part.buffer]);
}

onmessage = function (e) {
  var m = e.data || {};
  if (m.rate) { begin(m.rate); return; }
  if (over) return;
  if (m.pcm) {
    var pcm = lower(m.pcm);
    for (var i = 0; i < pcm.length; i++) {
      var v = pcm[i];
      pending[filled++] = v <= -1 ? -32768 : v >= 1 ? 32767 : Math.round(v * 32767);
      if (filled === FRAME) { keep(enc.encodeBuffer(pending)); filled = 0; }
    }
    secs += pcm.length / outRate;
    partSecs += pcm.length / outRate;
    if (secs < MAX_SECS) { if (partSecs >= PART_SECS) send(); return; }
  } else if (!m.stop) return;
  over = true;
  if (filled) keep(enc.encodeBuffer(pending.subarray(0, filled)));
  keep(enc.flush());
  send();
  postMessage({ done: true });
};

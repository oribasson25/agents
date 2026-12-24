/*
 * Records a test call in the browser, both sides, as the person testing
 * heard it: their microphone, the agent's voice (turned down and stopped
 * where they talked over it) and the sounds behind it. The editor's voice
 * call (agentforge.html) uses it, and Manual tests plays the recording. A
 * phone call is recorded by Twilio instead (api/_twilio.js).
 *
 *   window.EightLegsCallRecording.create(ctx, onPart) → a recording, or null
 *   when this browser cannot make one (the call goes on without it):
 *     .mic      where the microphone is connected; its gain is 0 while muted
 *     .agent    where everything that is played is connected
 *     .on       whether it is being recorded (false once something failed)
 *     .at(t)    seconds into the recording of the AudioContext time `t`
 *     .stop()   the call is over
 *
 * onPart(bytes) is given the recording as it is made, some seconds at a time
 * (mobile/call-recording-worker.js, which turns it into MP3).
 */
(function () {
  'use strict';

  /* Both sides, mixed, as they come. With nothing connected it hands over silence, so the recording keeps the call's time. */
  var TAP = [
    'class CallRecording extends AudioWorkletProcessor {',
    '  constructor() { super(); this.buf = new Float32Array(4096); this.at = 0; this.begun = false; }',
    '  process(inputs) {',
    '    if (!this.begun) { this.begun = true; this.port.postMessage({ from: currentTime }); }',
    '    const ch = inputs[0] && inputs[0][0];',
    '    for (let i = 0, n = ch ? ch.length : 128; i < n; i++) {',
    '      this.buf[this.at++] = ch ? ch[i] : 0;',
    '      if (this.at === 4096) { this.port.postMessage({ pcm: this.buf }, [this.buf.buffer]); this.buf = new Float32Array(4096); this.at = 0; }',
    '    }',
    '    return true;',
    '  }',
    '}',
    "registerProcessor('call-recording', CallRecording);",
  ].join('\n');

  async function create(ctx, onPart) {
    var worker = null;
    try {
      var url = URL.createObjectURL(new Blob([TAP], { type: 'application/javascript' }));
      await ctx.audioWorklet.addModule(url);
      URL.revokeObjectURL(url);
      worker = new Worker('/mobile/call-recording-worker.js');
      var tap = new AudioWorkletNode(ctx, 'call-recording', { channelCount: 1, channelCountMode: 'explicit' });
      var mic = ctx.createGain(), agent = ctx.createGain(), quiet = ctx.createGain();
      mic.connect(tap);
      agent.connect(tap);
      /* Some browsers only run a node whose sound goes somewhere: here, nowhere audible. */
      quiet.gain.value = 0;
      tap.connect(quiet);
      quiet.connect(ctx.destination);

      var from = ctx.currentTime;
      var rec = {
        mic: mic,
        agent: agent,
        on: true,
        at: function (t) { return Math.max(0, Math.round((t - from) * 100) / 100); },
        stop: function () {
          if (!rec.on) return;
          rec.on = false;
          worker.postMessage({ stop: true });
        },
      };
      worker.onmessage = function (e) {
        if (e.data.part) onPart(new Uint8Array(e.data.part));
        if (e.data.done) { rec.on = false; worker.terminate(); }
      };
      worker.onerror = function (e) {
        console.warn('[call recording] this call is not recorded:', e && e.message);
        rec.on = false;
        worker.terminate();
      };
      tap.port.onmessage = function (e) {
        if (e.data.from !== undefined) from = e.data.from;
        else if (rec.on) worker.postMessage(e.data, [e.data.pcm.buffer]);
      };
      worker.postMessage({ rate: ctx.sampleRate });
      return rec;
    } catch (e) {
      console.warn('[call recording] this call is not recorded:', e && e.message);
      if (worker) worker.terminate();
      return null;
    }
  }

  window.EightLegsCallRecording = { create: create };
})();

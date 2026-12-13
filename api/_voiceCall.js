import { runVoiceTurn } from './_agentRunner.js';
import { isStopped, openRouterModels } from './_llm.js';
import { logError } from './_errorLog.js';
import { transcribe, speak, speechModels, nextClause, callInstructions } from './_voice.js';

/**
 * One turn of a voice call, whatever carries it: the editor's Voice call tab
 * today (api/voice.js), the website widget and phone calls later. It hears
 * the person, runs the chatbot, and speaks the answer a clause at a time, and
 * hands each step to `emit` as it happens:
 *
 *   { t: 'heard', text }            what the person said this turn (prior + the audio, transcribed)
 *   { t: 'empty' }                  the audio had no words; nothing more follows
 *   { t: 'text', d }                the answer, as it is written
 *   { t: 'tool', name }             a tool started
 *   { t: 'say', seq, text }         a clause that will be spoken
 *   { t: 'audio', seq, rate, data } its audio: a Buffer of 16-bit mono PCM, in order
 *   { t: 'said', seq }              its audio is complete
 *   { t: 'done', text, tools }      the turn is over
 *   { t: 'error', message, code }
 *
 * Hearing is one call on a finished stretch of speech (`wav`), with `prior`
 * holding what was already heard of the same turn. A transport with live
 * transcription passes `prior` alone, the whole of what was said, and no `wav`.
 *
 * `signal` cancels everything: the model stops and the speech stops, and what
 * they used so far is counted. Nothing is emitted after it fires.
 */
export async function voiceTurn({ agent, agentId, settings, history, prior = '', wav = null, cfg, meta, baseUrl, signal, emit }) {
  const send = (ev) => { if (!signal.aborted) emit(ev); };
  const news = bell();
  signal.addEventListener('abort', () => news.ring());
  let writing = true;
  let outbox = Promise.resolve();

  try {
    /* The model and voice lists the calls below look up, fetched while the person is heard. */
    openRouterModels().catch(() => {});
    speechModels().catch(() => {});
    let heard = String(prior || '').trim();
    if (wav) {
      const { text } = await transcribe({ cfg, meta, model: settings.stt, wav, language: settings.language, signal });
      heard = [heard, text].filter(Boolean).join(' ').trim();
    }
    if (signal.aborted) return;
    if (!heard) { send({ t: 'empty' }); return; }
    send({ t: 'heard', text: heard });

    const messages = [...history, { role: 'user', content: heard }];

    /* The answer is spoken a clause at a time: each clause's speech starts as
       soon as it is cut (up to three at once), and its audio goes out in order. */
    const jobs = [];
    const waiting = [];
    let inFlight = 0;
    let buffer = '';
    let first = true;
    const startNext = () => {
      while (inFlight < 3 && waiting.length) {
        const job = waiting.shift();
        inFlight++;
        speak({
          cfg, meta, model: settings.tts, voice: settings.voice, text: job.text, speed: settings.speed, signal,
          onAudio: (buf, rate) => { job.rate = rate; job.chunks.push(buf); news.ring(); },
        }).catch((err) => { job.error = err; })
          .finally(() => { job.done = true; inFlight--; startNext(); news.ring(); });
      }
    };
    const say = (text) => {
      const job = { seq: jobs.length, text, chunks: [], rate: 24000, done: false, error: null };
      jobs.push(job);
      waiting.push(job);
      send({ t: 'say', seq: job.seq, text });
      startNext();
    };
    const cut = (final) => {
      let c;
      while ((c = nextClause(buffer, { first, final }))) {
        buffer = c.rest;
        if (c.clause) { say(c.clause); first = false; }
      }
    };
    outbox = (async () => {
      for (let i = 0; ; i++) {
        while (i >= jobs.length && writing && !signal.aborted) await news.wait();
        if (i >= jobs.length || signal.aborted) return;
        const job = jobs[i];
        let at = 0;
        for (;;) {
          if (signal.aborted) return;
          if (at < job.chunks.length) {
            /* What arrived since the last look goes out as one piece. */
            const parts = job.chunks.slice(at);
            at = job.chunks.length;
            send({ t: 'audio', seq: job.seq, rate: job.rate, data: Buffer.concat(parts) });
            continue;
          }
          if (job.done) break;
          await news.wait();
        }
        if (job.error) send({ t: 'error', message: job.error.message, code: job.error.code || 'TTS', seq: job.seq });
        send({ t: 'said', seq: job.seq });
      }
    })();

    let out;
    try {
      out = await runVoiceTurn({
        agent, agentId, messages, baseUrl, meta,
        extraPrompt: callInstructions(settings.language), signal,
        onText: (d) => { buffer += d; send({ t: 'text', d }); cut(false); },
        onTool: (name) => send({ t: 'tool', name }),
      });
      cut(true);
    } finally {
      writing = false;
      news.ring();
    }
    await outbox;
    if (out.aborted || signal.aborted) return;
    send({ t: 'done', text: out.text, tools: out.tools });
  } catch (err) {
    writing = false;
    news.ring();
    /* What was already cut is still spoken; then the error. */
    await outbox.catch(() => {});
    if (signal.aborted) return;
    const stopped = isStopped(err) || ['VOICE_NEEDS_TOKENS', 'MEMBER_LIMIT', 'BILLING_UNAVAILABLE', 'BAD_AUDIO', 'TOO_LONG'].includes(err.code);
    if (!stopped) {
      console.error(`[voice] agentId=${agentId} error:`, err.message);
      await logError({ agentId, source: 'voice', message: err.message, context: { code: err.code || null } }).catch(() => {});
    }
    send({ t: 'error', message: err.message, code: err.code || '' });
  }
}

/* A promise that a waiting loop can sleep on until something happens. */
function bell() {
  let ring;
  let p = new Promise((r) => { ring = r; });
  return {
    wait: () => p,
    ring: () => { const r = ring; p = new Promise((x) => { ring = x; }); r(); },
  };
}

import { runVoiceTurn } from './_agentRunner.js';
import { isStopped, openRouterModels } from './_llm.js';
import { logError } from './_errorLog.js';
import { transcribe, speak, wordsFor, speechModels, speechAhead, audioTab, wavInfo, nextClause, callInstructions, announceOf, announcementLine, stillWorkingLine, transferTool } from './_voice.js';
import { cleanCaller, updateCaller, callerLine, voiceOf } from './_callerGender.js';
import { describeFrames, framesForModel, seenNote, videoInstructions } from './_video.js';
import { CONSULT_TOOL, consultToolDef, pickTarget } from './_handoff.js';
import { hearInContext, sameWords, CHECK_WAIT_MS } from './_hearing.js';

/**
 * One turn of a voice call, whatever carries it: the editor's Voice call tab
 * today (api/voice.js), the website widget and phone calls later. It hears
 * the person, runs the chatbot, and speaks the answer a clause at a time, and
 * hands each step to `emit` as it happens:
 *
 *   { t: 'heard', text }            what the person said this turn (prior + the audio, transcribed)
 *   { t: 'caller', caller }         what is known of the person after this turn (api/_callerGender.js):
 *                                   the transport keeps it and gives it back as `caller` next turn
 *   { t: 'empty' }                  the audio had no words; nothing more follows
 *   { t: 'text', d }                the answer, as it is written
 *   { t: 'tool', name, id }         a tool started (and if it runs long, a line about it is said)
 *   { t: 'tool-done', name, id }    it finished
 *   { t: 'say', seq, text }         a clause that will be spoken
 *   { t: 'audio', seq, rate, data } its audio: a Buffer of 16-bit mono PCM, in order
 *   { t: 'said', seq }              its audio is complete
 *   { t: 'done', text, tools, ended, knowledge, transfer, handoff, details }  the turn is over; `ended`: the chatbot
 *                                   hung up, after this; `transfer`: and the call goes on to this
 *                                   destination ({ id, name, number, ext }) instead; `handoff`: it
 *                                   passed the call to another chatbot ({ target, reason, summary },
 *                                   api/_handoff.js), which carries on with its own voice; `tools`:
 *                                   [{ name, input, result }]; `knowledge`: the titles of what was
 *                                   read from its knowledge for this answer; `details`: what the
 *                                   chatbot kept of the conversation this turn ({ set, remove }, or
 *                                   null), for the transport to write once the call is stored
 *   { t: 'details', details }       what the chatbot kept so far this turn ({ set, remove }), each
 *                                   time it changes: the turn's details as `done` would give them,
 *                                   for a turn that is cut off before its `done`
 *   { t: 'seen', text, note }       a video call's pictures, in one line (api/_video.js), and the note
 *                                   that stands in for them afterwards: the transport puts `note`
 *                                   before what was heard, in the conversation it keeps
 *   { t: 'check', fast, heard, same, used, ms }  how the turn was heard twice (below): what the fast
 *                                   model heard, what the check heard, whether they agree, which
 *                                   was answered ('fast' | 'checked' | 'late' | 'failed'), and how
 *                                   long the check took
 *   { t: 'error', message, code }
 *
 * Hearing is one call on a finished stretch of speech (`wav`), with `prior`
 * holding what was already heard of the same turn. Unless the call's
 * settings say not (`checkHearing: false`), a short turn is heard twice at
 * once (api/_hearing.js): the fast model's words start the answer, and a
 * model that knows the conversation checks them. Until it has, nothing of
 * the answer is emitted and no tool runs. When it heard the same words, or
 * says nothing within CHECK_WAIT_MS, the answer goes on; when it heard
 * something else, that answer is dropped and the chatbot answers what it
 * heard. `hear` and `check` stand in for the two in probes, and `checkWait`
 * for how long the check is waited for. A transport with live
 * transcription passes `prior` alone, the whole of what was said, and no `wav`.
 * `typed` is what the person typed on a phone's keypad this turn, as the
 * chatbot is to read it; it comes after what they said. `keypad` (a phone
 * call that takes keys: the key that ends them) tells the chatbot it can ask
 * for them.
 *
 * `signal` cancels everything: the model stops and the speech stops, and what
 * they used so far is counted. Nothing is emitted after it fires but `details`,
 * from a tool that was already running. `runTurn`
 * stands in for the chatbot's turn in probes. `sayAs` rewrites a clause as the
 * voice should read it (a brand said a set way), while the words shown and
 * remembered stay as written. `firstClause` is how long the first spoken piece
 * must be before it is cut at a comma. `context` is what the chatbot is told
 * about the call itself, after the call's instructions (a phone call's SIP
 * headers). `caller` is what the turn before learned of the person (whether
 * they are a man or a woman, for Hebrew), or null on the first turn.
 * `details` is what is kept with the conversation so far (api/_sessionMeta.js),
 * for a transport that stores it: the chatbot sees them and can keep more.
 *
 * `start` is what the tools run as the call started returned
 * (api/_startTools.js), or a promise of it while they still run: they run
 * beside the greeting, and a turn that comes first waits for them once the
 * person has been heard, before the chatbot is asked.
 *
 * Several chatbots on one call (api/_handoff.js): `handoff` are the chatbots
 * it may pass the call to (transfer_to_agent), `consult` (`{ targets, ask }`)
 * the ones it may ask (ask_agent), and `brief` what it is told of the ones
 * that had the call before it (takeoverBlock). `takeover`: the chatbot the
 * call was just passed to speaks first, with nothing new heard: it answers
 * the person's last words.
 *
 * A video call (api/video/[agentId].js) passes `video` (agent.video, cleaned)
 * and the turn's `frames` (cleanFrames): the chatbot sees them with what was
 * said, is told how seeing works (videoInstructions), and its knowledge is
 * searched with the line about them too. `describe` stands in for
 * describeFrames in probes.
 */
export async function voiceTurn({ agent, agentId, settings, history, prior = '', wav = null, typed = '', keypad = '', cfg, meta, baseUrl, signal, emit, runTurn = runVoiceTurn, sayAs = (t) => t, firstClause = 12, extraTools = [], context = '', start = [], caller = null, details = null, variables = null, handoff = null, consult = null, brief = '', takeover = false, frames = [], video = null, describe = describeFrames, hear = transcribe, check = hearInContext, checkWait = CHECK_WAIT_MS }) {
  const past = Array.isArray(history) ? history : [];
  const before = cleanCaller(caller);
  const join = (...parts) => parts.map((x) => String(x || '').trim()).filter(Boolean).join(' ');
  const earlier = String(prior || '').trim();
  const keys = String(typed || '').trim();
  let shown = [];
  let seeing = null;
  /* The turn's transcription and speech draw on one hold and are settled together, after the turn (api/_voice.js audioTab). */
  const tab = audioTab({ cfg, meta, ahead: () => speechAhead(settings.tts) });
  const speaking = [];
  try {
    /* The model and voice lists the calls below look up, fetched while the person is heard. */
    openRouterModels().catch(() => {});
    speechModels().catch(() => {});
    /* A video call's pictures: one line about them is written while the words are transcribed (api/_video.js). */
    shown = video && !takeover && Array.isArray(frames) ? frames : [];
    seeing = shown.length
      ? describe({ cfg, meta, frames: shown, hint: video.hint || '', language: settings.language, signal }).catch(() => '')
      : null;
    /* Once had, the line goes to the transport: it keeps it as the note before what was said. */
    if (seeing) seeing.then((line) => { if (line && !signal.aborted) emit({ t: 'seen', text: line, note: seenNote(line, shown) }); });
    if (!wav || takeover) { await answer({ heard: join(earlier, keys), signal, emit, voice: null }); return; }

    /* The voice's pitch is worked out while the words are being transcribed. */
    const voice = !before.done ? new Promise((r) => setImmediate(() => { try { r(voiceOf(wav)); } catch { r([]); } })) : null;
    const startedAt = Date.now();
    const hearing = new AbortController();
    const stopHearing = () => hearing.abort();
    signal.addEventListener('abort', stopHearing);
    /* Speech this long is more than a short answer: it is not sent to be checked at all. */
    const seconds = (wavInfo(wav) || {}).seconds || 0;
    let checking = settings.checkHearing === false || seconds > CHECK_MAX_SECONDS ? null
      : Promise.resolve().then(() => check({ cfg, meta, wav, history: past, prior: earlier, language: settings.language, signal: hearing.signal }))
        .then((c) => ({ text: String((c && c.text) || '').trim(), ms: c && c.ms }), (error) => ({ error }));
    let fast;
    try {
      ({ text: fast } = await hear({ cfg, meta, model: settings.stt, wav, language: settings.language, signal, tab }));
    } catch (err) {
      /* The fast model failed: the check's words, when it has any. */
      const c = checking && !signal.aborted ? await checking : null;
      if (!c || c.error || !c.text) throw err;
      fast = c.text;
      checking = null;
    }
    fast = String(fast || '').trim();
    if (signal.aborted) return;
    /* A long turn carries its meaning past a misheard word, and no words at all are nothing to check. */
    if (!checking || !fast || fast.split(/\s+/).length > CHECK_MAX_WORDS) {
      stopHearing();
      signal.removeEventListener('abort', stopHearing);
      await answer({ heard: join(earlier, fast, keys), signal, emit, voice });
      return;
    }

    /* The answer to the fast words is made now and held: emitted, and its tools run, only once the check agrees. */
    const first = new AbortController();
    const stopFirst = () => first.abort();
    signal.addEventListener('abort', stopFirst);
    const held = [];
    let open = false;
    let agreed;
    const verdict = new Promise((r) => { agreed = r; });
    const running = answer({ heard: join(earlier, fast, keys), signal: first.signal, emit: (ev) => { if (open) emit(ev); else held.push(ev); }, voice, ready: () => verdict });
    let c;
    try {
      let timer;
      c = await Promise.race([checking, new Promise((r) => { timer = setTimeout(() => r({ late: true }), Math.max(0, startedAt + checkWait - Date.now())); })]);
      clearTimeout(timer);
      if (c.late) stopHearing();
      signal.removeEventListener('abort', stopHearing);
      if (signal.aborted) return;
      const same = !c.late && !c.error && !!c.text && sameWords(fast, c.text);
      c.used = c.late ? 'late' : c.error || !c.text ? 'failed' : same ? 'fast' : 'checked';
      emit({ t: 'check', fast, heard: c.late || c.error ? '' : c.text, same, used: c.used, ms: c.late || !c.ms ? Date.now() - startedAt : c.ms });
      if (c.used !== 'checked') {
        open = true;
        for (const ev of held.splice(0)) if (!first.signal.aborted || ev.t === 'details') emit(ev);
      }
    } finally {
      /* Whatever happened, the held answer is let go: on, when the check agreed; stopped, unheard, otherwise. */
      if (!open) first.abort();
      agreed();
      await running.catch(() => {});
      signal.removeEventListener('abort', stopFirst);
    }
    if (open || signal.aborted) return;
    /* It heard something else: the chatbot answers what the check heard. */
    await answer({ heard: join(earlier, c.text, keys), signal, emit, voice });
  } catch (err) {
    if (signal.aborted) return;
    emit(await failure(err, agentId));
  } finally {
    /* Once every clause has finished (or stopped), the turn's audio is settled, in the background. */
    inBackground(Promise.allSettled(speaking).then(() => tab.close()));
  }

  /* Everything after the words are heard: the chatbot's answer, spoken, on its own `signal` and `emit`. */
  async function answer({ heard, signal, emit, voice, ready = null }) {
    const send = (ev) => { if (!signal.aborted) emit(ev); };
    const news = bell();
    signal.addEventListener('abort', () => news.ring());
    let writing = true;
    let outbox = Promise.resolve();

    try {
      let messages;
      let known;
      if (takeover) {
        /* Taking the call over: it answers the person's last words. What the one before said after them is in its brief. */
        const last = past.map((m) => m && m.role).lastIndexOf('user');
        if (last < 0) { send({ t: 'empty' }); return; }
        messages = past.slice(0, last + 1);
        heard = String(past[last].content || '');
        known = before;
      } else {
        if (!heard) { send({ t: 'empty' }); return; }
        send({ t: 'heard', text: heard });
        const turnNo = past.filter((m) => m && m.role === 'user').length + 1;
        known = updateCaller(before, { voice: voice ? await voice : null, heard, turn: turnNo });
        send({ t: 'caller', caller: known });
        messages = [...past, { role: 'user', content: heard }];
      }
      const begun = await Promise.resolve(start).catch(() => []);
      if (signal.aborted) return;
      /* The line about the pictures helps find the right knowledge, if it comes soon enough: past SEEN_WAIT_MS the chatbot answers without it. */
      const seen = seeing ? await Promise.race([seeing, pause(SEEN_WAIT_MS).then(() => '')]) : '';
      if (signal.aborted) return;

      /* ask_agent: asking another chatbot is a tool of this turn's, and a slow one, so the call says something while it waits. */
      const askTool = consult && typeof consult.ask === 'function' ? consultToolDef(consult.targets) : null;
      const tools = askTool ? [...extraTools.filter((t) => t.definition.name !== CONSULT_TOOL), {
        definition: askTool.function,
        run: async (inputs) => {
          const target = pickTarget(consult.targets, inputs.to);
          if (!target) return `There is no agent called "${String(inputs.to || '')}". Choose one of: ${consult.targets.map((t) => `"${t.name}"`).join(', ')}.`;
          const question = String(inputs.question || '').trim();
          if (!question) return 'Say what you want to ask (question).';
          return consult.ask(target, { question, context: String(inputs.context || ''), transcript: messages, details });
        },
      }] : extraTools;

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
          speaking.push(speak({
            cfg, meta, model: settings.tts, voice: settings.voice, text: sayAs(job.text), words: wordsFor(settings, known && known.gender), speed: settings.speed, language: settings.language, signal, tab,
            onAudio: (buf, rate) => { job.rate = rate; job.chunks.push(buf); news.ring(); },
          }).catch((err) => { job.error = err; })
            .finally(() => { job.done = true; inFlight--; startNext(); news.ring(); }));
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
        while ((c = nextClause(buffer, { first, final, firstMin: firstClause }))) {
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

      /* Everything said, announcements included: what the conversation keeps. */
      let spoken = '';
      const sayText = (d) => { spoken += d; send({ t: 'text', d }); };

      /* A tool that runs long says something, once, after the time set on it. */
      const waits = new Map();
      const toolStarts = (name, id) => {
        send({ t: 'tool', name, id });
        cut(true);   // what it said before the tool is spoken now, not after it
        const tool = (agent.tools || []).find((x) => x && x.name === name)
          || (name === CONSULT_TOOL ? { name, description: 'Asks another AI agent of the organization a question.', announce: { mode: 'ai', text: 'You are checking with a colleague; the answer takes a moment.', after: 4 } } : null);
        const a = announceOf(tool);
        if (!a) return;
        const w = { running: true, timers: [], line: a.mode === 'fixed' ? Promise.resolve(a.text) : null };
        const write = () => {
          if (!w.line) {
            w.line = announcementLine({ cfg, meta, tool, hint: a.text, heard, said: spoken, language: settings.language, gender: settings.gender, signal })
              .catch(() => '');
          }
        };
        /* The model's line is asked for a little before it is needed, not for every tool that runs. */
        if (a.mode === 'ai') w.timers.push(setTimeout(write, Math.max(0, a.after * 1000 - 1500)));
        w.timers.push(setTimeout(async () => {
          write();
          const line = (await w.line) || stillWorkingLine({ language: settings.language, gender: settings.gender, heard });
          if (!w.running || signal.aborted || !writing) return;
          sayText(`${spoken && !/\s$/.test(spoken) ? '\n' : ''}${line}\n`);
          say(line);
          first = false;
        }, a.after * 1000));
        waits.set(id, w);
      };
      const toolEnds = (name, id) => {
        send({ t: 'tool-done', name, id });
        const w = waits.get(id);
        if (!w) return;
        w.running = false;
        w.timers.forEach(clearTimeout);
      };

      /* What was kept so far, each time it changes (a turn's runner reports it as it goes; one that does not, at its end). */
      let toldDetails = 'null';
      const tellDetails = (change) => {
        const key = JSON.stringify(change || null);
        if (key === toldDetails) return;
        toldDetails = key;
        emit({ t: 'details', details: change });
      };

      let out;
      try {
        out = await runTurn({
          agent, agentId, messages, baseUrl, meta, signal, hangUp: settings.hangUp, transfer: settings.transfer, extraTools: tools, details, variables,
          handoff, brief, ready, language: settings.language,
          images: shown.length ? framesForModel(shown) : [], lookup: seen,
          start: Array.isArray(begun) ? begun : [],
          extraPrompt: [`${callInstructions(settings.language, { hangUp: settings.hangUp, transfer: !!transferTool(settings.transfer), keypad, handoff: Array.isArray(handoff) && handoff.length > 0 })}\n${callerLine(known)}`, video ? videoInstructions(video) : '', context].filter(Boolean).join('\n\n'),
          onText: (d) => { buffer += d; sayText(d); cut(false); },
          onTool: toolStarts,
          onToolDone: toolEnds,
          /* Even after `signal` fired: what was kept before they cut in, or hung up, still counts. */
          onDetails: tellDetails,
        });
        cut(true);
      } finally {
        writing = false;
        for (const w of waits.values()) { w.running = false; w.timers.forEach(clearTimeout); }
        news.ring();
      }
      await outbox;
      /* The line about the pictures, if it is still on its way: 'seen' goes out before 'done', so the transport has it to keep. */
      if (seeing) await Promise.race([seeing, pause(SEEN_LATE_MS)]);
      /* Cut off (they talked over it): what it saved still came from what they said, so it is handed on anyway. */
      if (out.aborted || signal.aborted) { if (out && out.details) tellDetails(out.details); return; }
      send({ t: 'done', text: spoken.replace(/\n{2,}/g, '\n').trim() || out.text, tools: out.tools, ended: !!out.ended, knowledge: out.knowledge || [], transfer: out.transfer || null, handoff: out.handoff || null, details: out.details || null });
    } catch (err) {
      writing = false;
      news.ring();
      /* What was already cut is still spoken; then the error. */
      await outbox.catch(() => {});
      if (signal.aborted) return;
      send(await failure(err, agentId));
    }
  }
}

/* How long, after the person was heard, the chatbot waits for the line about the pictures before answering without it; and, at the end of the turn, how much longer it is waited for. */
export const SEEN_WAIT_MS = 1200;
const SEEN_LATE_MS = 4000;
const pause = (ms) => new Promise((r) => { const t = setTimeout(r, ms); if (t.unref) t.unref(); });

/* A short turn is heard twice (api/_hearing.js); one longer than this many words, or seconds of audio, is answered at once. */
const CHECK_MAX_WORDS = 6;
const CHECK_MAX_SECONDS = 6;

/* The error event for what went wrong, logged unless it is a stop the person is told about. */
async function failure(err, agentId) {
  const stopped = isStopped(err) || ['VOICE_NEEDS_TOKENS', 'MEMBER_LIMIT', 'BILLING_UNAVAILABLE', 'BAD_AUDIO', 'TOO_LONG'].includes(err.code);
  if (!stopped) {
    console.error(`[voice] agentId=${agentId} error:`, err.message);
    await logError({ agentId, source: 'voice', message: err.message, context: { code: err.code || null } }).catch(() => {});
  }
  return { t: 'error', message: err.message, code: err.code || '' };
}

/* Work that may outlive the request: Vercel keeps the function alive for it. */
function inBackground(work) {
  import('@vercel/functions').then(({ waitUntil }) => waitUntil(work)).catch(() => {});
  return work;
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

import http from 'node:http';
import { WebSocketServer } from 'ws';
import { waitUntil } from '@vercel/functions';
import { PhoneCall, sipPrompt } from '../_phoneCall.js';
import { liveCall, callSoFar } from '../_phoneLive.js';
import { checkPass, redirectCall, transferTwiml, transferActionUrl, startRecording, cleanSipHeaders } from '../_twilio.js';
import { accountBySid, owns } from '../_twilioAccounts.js';
import { numberById, callSetup, callSessionId, takeOverSetup } from '../_phoneNumbers.js';
import { callLinks } from '../_handoffTurn.js';
import { keepHandoff } from '../_handoff.js';
import { appBaseUrl } from '../_agentRunner.js';
import { outboundSetup, finish as finishCampaignCall } from '../_campaigns.js';
import { ensureStart, startTools } from '../_startTools.js';
import { logError } from '../_errorLog.js';

/**
 * A phone call's audio, both ways: Twilio's Media Stream for a call that
 * api/phone/twilio.js connected here. A WebSocket, held open for the whole
 * call (vercel.json gives this function its longest run; the call ends a
 * little before it, in api/_phoneCall.js).
 *
 * Twilio sends JSON messages: `connected`, then `start` (the call, and the
 * parameters the TwiML gave it: the pass, who called, and the SIP headers of a
 * call that came in over SIP; on a call a campaign placed, who was called and
 * the campaign's target, `ct`, from api/phone/outbound.js), then `media` every
 * 20 ms (8 kHz μ-law, base64), `mark` when a mark we sent has been played, and
 * `stop` when the call is over. Nothing is heard or said before the pass in
 * `start` checks out.
 */

const server = http.createServer((req, res) => {
  res.statusCode = 426;
  res.setHeader('Content-Type', 'text/plain; charset=utf-8');
  res.end('This address takes a phone call\'s audio stream.');
});
const wss = new WebSocketServer({ server, maxPayload: 256 * 1024 });

wss.on('connection', (ws, req) => {
  let call = null;
  let live = null;
  let outbound = null;
  let starting = false;
  let streamSid = '';
  const early = [];
  /* A stream that never says which call it is goes. */
  const timer = setTimeout(() => { if (!call) ws.close(1008, 'no start'); }, 15000);
  const send = (msg) => {
    if (ws.readyState === ws.OPEN && streamSid) ws.send(JSON.stringify({ ...msg, streamSid }));
  };

  /* The call is over: its conversation is saved, and its live record says so; on a campaign's call, what came of it goes in the person's row. */
  let ended = null;
  const over = () => {
    if (ended) return ended;
    ended = Promise.all([call.end('stopped'), live.end(call)])
      .then(() => (outbound ? finishCampaignCall(outbound, call) : null))
      .catch((err) => console.warn('[phone] the call could not be finished:', err.message));
    return ended;
  };

  /* Both sides of the call, recorded by Twilio, for its page (api/phone/calls.js). When it
     started is reckoned from the middle of the request that started it. */
  async function record(account, callSid) {
    const asked = Date.now();
    try {
      const r = await startRecording(account, callSid);
      if (!call) return;
      call.recording = { sid: r.sid, at: call.rel((asked + Date.now()) / 2), status: r.status || 'in-progress' };
      call.note('recording', { sid: r.sid });
    } catch (err) {
      console.warn('[phone] the call could not be recorded:', err.message);
      if (call) {
        call.recording = { error: err.message };
        call.note('recording', { error: err.message });
      }
    }
  }

  async function start(m) {
    const s = m.start || {};
    streamSid = String(m.streamSid || s.streamSid || '');
    const params = s.customParameters || {};
    /* The account the call is in (the platform's, or the organization's own): its token signed the pass. */
    const account = await accountBySid(s.accountSid);
    const from = typeof params.from === 'string' ? params.from : '';
    /* The call's SIP headers, as the webhook passed them on: the pass vouches for them too. */
    const sip = typeof params.sip === 'string' ? params.sip : '';
    /* A call a campaign placed: `from` is the person called, and the pass vouches for the target too. */
    const target = typeof params.ct === 'string' ? params.ct.slice(0, 80) : '';
    const numberId = account && s.accountSid === account.sid
      ? checkPass(account.token, params.pass, { callSid: s.callSid, from, sip, target })
      : null;
    if (!numberId) { ws.close(1008, 'forbidden'); return; }
    let headers = {};
    try { headers = sip ? cleanSipHeaders(JSON.parse(sip)) : {}; } catch { headers = {}; }
    try {
      const number = await numberById(numberId);
      /* An organization knows its own token: a pass it signed is good only for a number in its account. */
      if (!owns(account, number)) { ws.close(1008, 'forbidden'); return; }
      outbound = target ? await outboundSetup(target, { callSid: s.callSid }) : null;
      if (target && (!outbound || outbound.number.id !== numberId)) { ws.close(1011, 'no campaign'); return; }
      const setup = outbound ? outbound.setup : await callSetup(number, { callSid: s.callSid, from });
      if (!setup) { ws.close(1011, 'no chatbot'); return; }
      if (ws.readyState !== ws.OPEN) return;
      const sessionId = callSessionId(s.callSid, from);
      const log = (msg) => console.log(`[phone ${String(s.callSid || '').slice(-8)}] ${msg}`);
      /* Back from a transfer that did not go through (api/phone/transfer.js): the same call goes on. */
      const resume = typeof params.resume === 'string' ? params.resume.slice(0, 20) : '';
      const before = resume ? await callSoFar(sessionId) : { history: [], restore: null };
      /* A call back from a transfer keeps the SIP headers it came in with. */
      if (resume && !sip) headers = cleanSipHeaders(before.sip);
      const hasSip = Object.keys(headers).length > 0;
      const base = appBaseUrl(req);
      /* Written as it goes, for the Phone numbers page to show live (api/phone/calls.js). */
      live = liveCall({ id: sessionId, orgId: number.org_id, numberId, agentId: setup.agentId, number: number.number, caller: from, callSid: s.callSid, twilioAccountId: account.id });
      const campaignInfo = outbound ? { direction: 'outbound', campaign: { id: outbound.campaign.id, name: outbound.campaign.name, target: outbound.target.id } } : {};
      /* The chatbot's start tools run now, while the greeting is said (a call back from a transfer gets what they returned the first time). */
      const begun = startTools(setup.agent).length
        ? ensureStart({ sessionId, agentId: setup.agentId, source: 'phone', agent: setup.agent, branchId: setup.branchId, baseUrl: base, facts: { phone: from } })
        : null;
      call = new PhoneCall({
        ...setup,
        ...(resume ? { opening: '', history: before.history, restore: before.restore } : {}),
        /* The chatbot is told the SIP headers on every turn. */
        turnExtras: hasSip ? { ...(setup.turnExtras || {}), context: sipPrompt(headers) } : setup.turnExtras,
        baseUrl: base,
        sessionId,
        start: begun,
        info: outbound
          ? { callSid: s.callSid || '', from: number.number, to: from, ...campaignInfo }
          : { callSid: s.callSid || '', from, to: number.number, ...(hasSip ? { sip: headers } : {}) },
        send,
        hangUp: () => { if (ws.readyState === ws.OPEN) ws.close(1000, 'done'); },
        /* transfer_call: the call is given a Dial to follow, which ends this stream. */
        /* A campaign's call is not passed on (api/phone/transfer.js takes calls that came in). */
        transfer: outbound ? null : (to) => redirectCall(account, s.callSid, transferTwiml({
          number: to.number, ext: to.ext,
          action: transferActionUrl(base, { to: to.name, number: to.number, ext: to.ext, n: 1 }),
        })),
        /* Another chatbot of the organization may take the call over (transfer_to_agent), in its own voice, or be asked (ask_agent). */
        links: callLinks({ entryId: setup.agentId, baseUrl: base }),
        takeOver: (to) => takeOverSetup(to.agentId, { orgId: number.org_id, baseUrl: base, sessionId, facts: { phone: from } }),
        keep: keepHandoff,
        log,
        onChange: () => { if (call) { if (call.status === 'ended') live.end(call); else live.changed(call); } },
      });
      clearTimeout(timer);
      call.note('stream', { streamSid, tracks: s.tracks || [], format: s.mediaFormat || null, ...(resume ? { resume } : {}) });
      if (hasSip && !resume) call.note('sip', { headers });
      if (resume) call.resumeAfter(resume, typeof params.target === 'string' ? params.target.slice(0, 60) : '');
      else call.start();
      for (const payload of early.splice(0)) call.media(payload);
      /* A call back from a transfer is still being recorded from its start. */
      if (!(call.recording && call.recording.sid)) record(account, s.callSid);
    } catch (err) {
      console.error('[phone] a call could not start:', err.message);
      waitUntil(logError({ source: 'phone', message: `A call could not start: ${err.message}`, context: { number: numberId } }));
      ws.close(1011, 'error');
    }
  }

  ws.on('message', (data, isBinary) => {
    if (isBinary) return;
    let m;
    try { m = JSON.parse(data.toString('utf8')); } catch { return; }
    switch (m && m.event) {
      case 'start':
        if (starting) return;
        starting = true;
        start(m);
        break;
      case 'media':
        if (!m.media || (m.media.track && m.media.track !== 'inbound')) return;
        if (call) call.media(m.media.payload);
        else if (starting && early.length < 50) early.push(m.media.payload);
        break;
      case 'mark':
        if (call && m.mark) call.marked(String(m.mark.name || ''));
        break;
      case 'dtmf':
        if (call && m.dtmf) call.key(m.dtmf.digit);
        break;
      case 'stop':
        if (call) { call.note('stop'); waitUntil(over()); }
        break;
      default:
    }
  });
  ws.on('close', () => {
    clearTimeout(timer);
    if (call) waitUntil(over());
  });
  ws.on('error', (err) => console.warn('[phone] stream error:', err.message));
});

export default server;

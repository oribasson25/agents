/*
 * A meeting's page (api/meet/[code].js, written by api/_meetingPage.js).
 *
 * The door: name, the language they speak, camera and microphone. Asking to
 * join sends a knock; the page waits until the host lets them in (or not),
 * then joins the LiveKit room with the token our API gave
 * (mobile/livekit-client.js). The host comes with a pass in the link's
 * #fragment and goes straight in.
 *
 * In the room: everyone's camera and screen, a clock to the meeting's hour,
 * captions, and how each person hears each other person: as they are, in a
 * translated voice (a woman's or a man's) or in translated captions, into the
 * language they pick. The page cuts its own microphone into sentences and
 * sends one only when something needs it: the meeting's transcript, or
 * someone who listens to this person translated (each page tells the others
 * whom it needs, on the room's data channel). The translations of a person
 * someone hears translated are fetched and played in turn, with that person's
 * own voice turned off for them.
 *
 * The host's page also lets people in, takes them out, locks the door,
 * switches the AI parts on and off, and records the meeting's sound (its
 * microphone and everyone else's) as MP3 when the meeting's recording is on
 * (mobile/call-recording.js), sending it as it goes.
 */
(function () {
  'use strict';
  var cfgEl = document.getElementById('mt-config');
  if (!cfgEl) return;
  var C = JSON.parse(cfgEl.textContent);
  var T = C.strings, ICON = C.icons;
  var LK = window.LivekitClient;
  var $ = function (id) { return document.getElementById(id); };
  var body = document.body;
  var LABEL = {};
  C.languages.forEach(function (l) { LABEL[l.id] = l.label; });

  var md = navigator.mediaDevices;
  var supported = !!(LK && md && md.getUserMedia && (window.AudioContext || window.webkitAudioContext) && window.AudioWorkletNode && window.fetch);
  var canShare = !!(md && md.getDisplayMedia) && !/Android|iPhone|iPad|iPod/i.test(navigator.userAgent);
  var phone = !!(window.matchMedia && window.matchMedia('(max-width: 760px)').matches);

  function svg(d, size) {
    return '<svg viewBox="0 0 24 24" width="' + (size || 22) + '" height="' + (size || 22) + '" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + d + '</svg>';
  }
  function el(tag, cls, text) {
    var x = document.createElement(tag);
    if (cls) x.className = cls;
    if (text !== undefined) x.textContent = text;
    return x;
  }
  function initials(name) {
    var w = String(name || '').trim().split(/\s+/).filter(Boolean);
    return ((w[0] || '?').charAt(0) + (w[1] ? w[1].charAt(0) : '')).toUpperCase();
  }
  function show(view) { body.setAttribute('data-view', view); }

  /* ─────────── this device: its key, and who it is in this meeting ─────────── */

  var STORE = '8legs-meet:' + C.code;
  function load() { try { return JSON.parse(localStorage.getItem(STORE)) || {}; } catch (e) { return {}; } }
  function save() { try { localStorage.setItem(STORE, JSON.stringify(saved)); } catch (e) { /* private mode: this visit only */ } }
  function randomKey() {
    var a = new Uint8Array(32);
    crypto.getRandomValues(a);
    return btoa(String.fromCharCode.apply(null, a)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }
  var saved = load();
  if (!saved.key) { saved.key = randomKey(); save(); }
  saved.choices = saved.choices || {};

  /* The host's pass, in the #fragment: read once and taken out of the address. */
  var pass = '';
  var passName = '';
  var hm = /[#&]pass=([^&]+)/.exec(location.hash);
  if (hm) {
    pass = decodeURIComponent(hm[1]);
    try { history.replaceState(null, '', location.pathname + location.search); } catch (e) { /* stays */ }
    try { passName = JSON.parse(atob(pass.split('.')[0].replace(/-/g, '+').replace(/_/g, '/'))).n || ''; } catch (e) { passName = ''; }
  }

  /* ─────────── our API ─────────── */

  function api(payload, opts) {
    var b = Object.assign({ person: saved.person, key: saved.key }, payload);
    return fetch(C.endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(b),
      signal: opts && opts.signal,
      keepalive: !!(opts && opts.keepalive),
    });
  }
  async function call(payload) {
    var r = await api(payload);
    var d = null;
    try { d = await r.json(); } catch (e) { d = null; }
    if (!r.ok) {
      var err = new Error((d && d.error && d.error.message) || ('HTTP ' + r.status));
      err.code = (d && d.error && d.error.code) || '';
      err.status = r.status;
      throw err;
    }
    return d;
  }

  /* ─────────── the door ─────────── */

  var nameIn = $('name'), speakSel = $('speak'), joinBtn = $('joinBtn'), doorMsg = $('doorMsg');
  var previewVideo = $('previewVideo'), pMic = $('pMic'), pCam = $('pCam');
  C.languages.forEach(function (l) {
    var o = el('option', '', l.label);
    o.value = l.id;
    speakSel.appendChild(o);
  });
  function guessLang() {
    var b = String(navigator.language || '').slice(0, 2).toLowerCase();
    if (b === 'iw') b = 'he';
    return LABEL[b] ? b : (C.meeting.settings.language || 'he');
  }
  speakSel.value = saved.lang && LABEL[saved.lang] ? saved.lang : guessLang();
  nameIn.value = saved.name || passName || '';
  if (pass) {
    $('doorSub').textContent = T.hostTitle;
    joinBtn.textContent = C.meeting.status === 'live' ? T.enter : T.start;
  }
  function doorError(text) { doorMsg.textContent = text || ''; }
  function paintPreviewInitials() { $('previewInitials').textContent = initials(nameIn.value || passName); }
  nameIn.addEventListener('input', paintPreviewInitials);
  paintPreviewInitials();

  var local = { audio: null, video: null, micOn: true, camOn: true };
  function paintPreview() {
    pMic.innerHTML = svg(local.micOn ? ICON.mic : ICON.micOff);
    pMic.classList.toggle('off', !local.micOn);
    pMic.title = local.micOn ? T.micOff : T.micOn;
    pMic.setAttribute('aria-label', pMic.title);
    pMic.disabled = !local.audio;
    pCam.innerHTML = svg(local.camOn ? ICON.camera : ICON.cameraOff);
    pCam.classList.toggle('off', !local.camOn);
    pCam.title = local.camOn ? T.cameraOff : T.cameraOn;
    pCam.setAttribute('aria-label', pCam.title);
    pCam.disabled = !local.video;
    previewVideo.hidden = !(local.video && local.camOn);
  }
  async function startPreview() {
    try {
      local.audio = await LK.createLocalAudioTrack({ echoCancellation: true, noiseSuppression: true, autoGainControl: true });
    } catch (e) {
      local.audio = null;
      local.micOn = false;
      doorError(T.noMic);
    }
    try {
      local.video = await LK.createLocalVideoTrack({ resolution: LK.VideoPresets.h540.resolution, facingMode: 'user' });
      local.video.attach(previewVideo);
    } catch (e) {
      local.video = null;
      local.camOn = false;
    }
    paintPreview();
  }
  pMic.addEventListener('click', async function () {
    if (!local.audio) return;
    local.micOn = !local.micOn;
    if (local.micOn) await local.audio.unmute(); else await local.audio.mute();
    paintPreview();
  });
  pCam.addEventListener('click', async function () {
    if (!local.video) return;
    local.camOn = !local.camOn;
    try { if (local.camOn) await local.video.unmute(); else await local.video.mute(); } catch (e) { local.camOn = false; }
    paintPreview();
  });

  var ctx = null;
  function ensureCtx() {
    if (!ctx) ctx = new (window.AudioContext || window.webkitAudioContext)();
    if (ctx.state !== 'running') ctx.resume().catch(function () { /* the gate asks */ });
    return ctx;
  }

  joinBtn.addEventListener('click', async function () {
    var name = nameIn.value.trim();
    if (!name && !pass) { doorError(T.yourName); nameIn.focus(); return; }
    saved.name = name;
    saved.lang = speakSel.value;
    save();
    ensureCtx();
    joinBtn.disabled = true;
    doorError('');
    await knock();
    joinBtn.disabled = false;
  });

  async function knock() {
    try {
      var d = await call({ op: 'knock', name: saved.name, lang: saved.lang, pass: pass || undefined });
      pass = '';
      saved.person = d.person;
      save();
      onState(d);
    } catch (e) {
      if (e.code === 'BAD_PASS') pass = '';
      if (e.code === 'REMOVED') return over(T.removed);
      if (e.code === 'ENDED') return over(T.ended);
      doorError(e.code === 'LOCKED' ? T.locked : e.code === 'FULL' ? T.full : e.code === 'SLOW_DOWN' ? T.tooMany : (e.message || T.failed));
      show('door');
    }
  }

  /* ─────────── waiting at the door ─────────── */

  var pollTimer = null;
  var waitText = $('waitText'), askAgain = $('askAgain');
  function onState(d) {
    clearTimeout(pollTimer);
    if (d.state === 'admitted' && d.token) return enterRoom(d);
    if (d.state === 'ended') return over(T.ended);
    if (d.state === 'removed') return over(T.removed);
    show('wait');
    if (d.state === 'denied') {
      waitText.textContent = T.denied;
      waitText.classList.remove('dots');
      askAgain.hidden = false;
      return;
    }
    askAgain.hidden = true;
    waitText.classList.add('dots');
    waitText.textContent = d.started === false ? T.notStarted : T.waiting;
    pollTimer = setTimeout(poll, 2000);
  }
  async function poll() {
    try { onState(await call({ op: 'poll' })); } catch (e) {
      if (e.status === 401) { saved.person = ''; save(); show('door'); doorError(T.failed); return; }
      if (e.code === 'MINUTES_USED' || e.code === 'NO_LIVEKIT') { show('door'); doorError(e.message); return; }
      pollTimer = setTimeout(poll, 4000);
    }
  }
  askAgain.addEventListener('click', function () { askAgain.hidden = true; knock(); });
  $('cancelWait').addEventListener('click', function () {
    clearTimeout(pollTimer);
    api({ op: 'leave' }, { keepalive: true }).catch(function () { /* gone */ });
    show('door');
  });

  /* ─────────── audio helpers (as mobile/video-call.js) ─────────── */

  var RATE = 16000;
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

  /* What is played to this person: the translations, one after the other. */
  function Player(c) {
    this.ctx = c;
    this.gain = c.createGain();
    this.gain.connect(c.destination);
    this.at = 0;
  }
  Player.prototype.play = function (pcm, rate) {
    var c = this.ctx, b = c.createBuffer(1, pcm.length, rate), ch = b.getChannelData(0);
    for (var i = 0; i < pcm.length; i++) ch[i] = pcm[i] / 32768;
    var src = c.createBufferSource();
    src.buffer = b;
    src.connect(this.gain);
    this.at = Math.max(this.at, c.currentTime + 0.04);
    src.start(this.at);
    this.at += b.duration;
  };
  Player.prototype.busy = function () { return this.at > this.ctx.currentTime; };

  /* ─────────── the room ─────────── */

  var room = null;
  var player = null;
  var S = { me: null, meeting: C.meeting, people: {}, wants: {}, cc: false, lines: [], panel: '', waiting: [], dismissed: {}, shareId: '', warned: false, ending: false };
  var grid = $('grid'), captionsBox = $('captions'), knocksBox = $('knocks'), banner = $('banner');
  var micBtn = $('micBtn'), camBtn = $('camBtn'), scrBtn = $('scrBtn'), ccBtn = $('ccBtn'), hearBtn = $('hearBtn'), peopleBtn = $('peopleBtn');
  var beatTimer = null, clockTimer = null;
  if (!canShare) scrBtn.hidden = true;

  var isHost = function () { return !!(S.me && S.me.kind === 'host'); };
  var settings = function () { return (S.meeting && S.meeting.settings) || {}; };
  function langOf(id) {
    if (S.me && id === S.me.id) return S.me.lang;
    var p = S.people[id];
    if (p && p.lang) return p.lang;
    var rp = room && room.remoteParticipants.get(id);
    try { return (rp && JSON.parse(rp.metadata || '{}').lang) || ''; } catch (e) { return ''; }
  }
  function nameOf(id) {
    if (S.me && id === S.me.id) return S.me.name;
    var p = S.people[id];
    if (p) return p.name;
    var rp = room && room.remoteParticipants.get(id);
    return (rp && rp.name) || '';
  }
  function participant(id) {
    if (!room) return null;
    if (S.me && id === S.me.id) return room.localParticipant;
    return room.remoteParticipants.get(id) || null;
  }

  function flash(text, ms) {
    banner.textContent = text;
    banner.classList.add('on');
    clearTimeout(flash.t);
    flash.t = setTimeout(function () { banner.classList.remove('on'); }, ms || 6000);
  }

  async function enterRoom(d) {
    S.me = d.me;
    S.meeting = d.meeting;
    S.recParts = d.recParts || 0;
    show('room');
    ensureCtx();
    player = player || new Player(ctx);
    paintTop();
    paintBar();

    room = new LK.Room({ adaptiveStream: true, dynacast: true, webAudioMix: { audioContext: ctx } });
    var E = LK.RoomEvent;
    room.on(E.ParticipantConnected, function (p) { addTile(p.identity); tellWants(); paintPanel(); });
    room.on(E.ParticipantDisconnected, function (p) { removeTile(p.identity); delete S.wants[p.identity]; paintShare(); paintPanel(); });
    room.on(E.TrackSubscribed, function (track, pub, p) { onTrack(track, p, true); });
    room.on(E.TrackUnsubscribed, function (track, pub, p) { onTrack(track, p, false); });
    room.on(E.TrackMuted, function (pub, p) { paintTile(p.identity); paintShare(); });
    room.on(E.TrackUnmuted, function (pub, p) { paintTile(p.identity); paintShare(); });
    room.on(E.LocalTrackPublished, function () { paintTile(S.me.id); paintShare(); paintBar(); });
    room.on(E.LocalTrackUnpublished, function () { paintTile(S.me.id); paintShare(); paintBar(); });
    room.on(E.ActiveSpeakersChanged, function (speakers) {
      var on = {};
      speakers.forEach(function (p) { on[p.identity] = true; });
      grid.querySelectorAll('.tile').forEach(function (t) { t.classList.toggle('talking', !!on[t.dataset.id]); });
    });
    room.on(E.DataReceived, function (payload, p) {
      var msg;
      try { msg = JSON.parse(new TextDecoder().decode(payload)); } catch (e) { return; }
      onData(msg, p);
    });
    room.on(E.Reconnecting, function () { flash(T.reconnecting, 60000); });
    room.on(E.Reconnected, function () { banner.classList.remove('on'); });
    room.on(E.AudioPlaybackStatusChanged, paintGate);
    room.on(E.Disconnected, onDisconnected);

    try {
      await room.connect(d.url, d.token);
    } catch (e) {
      room = null;
      return over(T.dropped, true);
    }
    try {
      if (local.audio) await room.localParticipant.publishTrack(local.audio, { source: LK.Track.Source.Microphone });
      if (local.video && local.camOn) await room.localParticipant.publishTrack(local.video, { source: LK.Track.Source.Camera, simulcast: true });
      else if (local.video) { local.video.stop(); local.video = null; }
    } catch (e) { /* in the meeting all the same, maybe without camera or microphone */ }

    addTile(S.me.id);
    room.remoteParticipants.forEach(function (p) {
      addTile(p.identity);
      p.trackPublications.forEach(function (pub) { if (pub.track) onTrack(pub.track, p, true); });
    });
    await startMicTap();
    paintBar();
    paintGate();
    tellWants();
    startRecording();
    clockTimer = setInterval(tick, 1000);
    tick();
    beat();
    beatTimer = setInterval(beat, 10000);
  }

  /* LiveKit's reasons a room let go: 4 taken out by the host, 5 the room closed, 2 the same person joined elsewhere. */
  function onDisconnected(reason) {
    var R = LK.DisconnectReason || {};
    if (S.leaving) return;
    if (reason === R.PARTICIPANT_REMOVED || reason === 4) return over(T.removed);
    if (reason === R.ROOM_DELETED || reason === 5) return over(S.timeUp ? T.timeUp : T.ended);
    if (reason === R.DUPLICATE_IDENTITY || reason === 2) return over(T.left, true);
    over(T.dropped, true);
  }

  function paintGate() {
    var blocked = (room && !room.canPlaybackAudio) || (ctx && ctx.state !== 'running');
    $('audioGate').classList.toggle('on', !!blocked);
  }
  $('audioGateBtn').addEventListener('click', function () {
    if (ctx) ctx.resume().then(paintGate, paintGate);
    if (room) room.startAudio().then(paintGate, paintGate);
  });

  /* ─────────── tiles ─────────── */

  function tileOf(id) {
    var all = grid.querySelectorAll('.tile');
    for (var i = 0; i < all.length; i++) if (all[i].dataset.id === id) return all[i];
    return null;
  }
  function addTile(id) {
    if (tileOf(id)) return paintTile(id);
    var t = el('div', 'tile' + (S.me && id === S.me.id ? ' me' : ''));
    t.dataset.id = id;
    t.appendChild(el('span', 'initials'));
    var v = el('video');
    v.setAttribute('playsinline', '');
    v.autoplay = true;
    v.muted = true;
    v.hidden = true;
    t.appendChild(v);
    var nm = el('div', 'nm');
    nm.appendChild(el('span', 'mic'));
    nm.appendChild(el('span', 'n'));
    nm.appendChild(el('span', 'lang'));
    t.appendChild(nm);
    var tr = el('span', 'chip tr');
    tr.hidden = true;
    t.appendChild(tr);
    grid.appendChild(t);
    layout();
    paintTile(id);
  }
  function removeTile(id) {
    var t = tileOf(id);
    if (t) t.remove();
    layout();
  }
  function layout() {
    var n = grid.children.length;
    grid.style.setProperty('--cols', n <= 1 ? 1 : n <= 4 ? 2 : 3);
    grid.style.setProperty('--mcols', n <= 2 ? 1 : 2);
  }
  function paintTile(id) {
    var t = tileOf(id);
    var p = participant(id);
    if (!t || !p) return;
    var me = S.me && id === S.me.id;
    t.querySelector('.initials').textContent = initials(nameOf(id));
    t.querySelector('.n').textContent = nameOf(id) + (me ? ' (' + T.you + ')' : '');
    var lang = langOf(id);
    t.querySelector('.lang').textContent = lang ? (LABEL[lang] || lang) : '';
    var mpub = p.getTrackPublication(LK.Track.Source.Microphone);
    var micOff = !mpub || mpub.isMuted;
    t.querySelector('.mic').innerHTML = micOff ? svg(ICON.micOff, 14) : '';
    var cpub = p.getTrackPublication(LK.Track.Source.Camera);
    var v = t.querySelector('video');
    var camOn = !!(cpub && cpub.track && !cpub.isMuted);
    if (camOn && v.dataset.sid !== cpub.trackSid) {
      cpub.track.attach(v);
      v.dataset.sid = cpub.trackSid;
    }
    v.hidden = !camOn;
    var tr = t.querySelector('.tr');
    var c = !me && translating(id);
    tr.hidden = !c;
    if (c) tr.textContent = '→ ' + (LABEL[c.lang] || c.lang);
  }
  function paintTiles() { grid.querySelectorAll('.tile').forEach(function (t) { paintTile(t.dataset.id); }); }

  /* The screen someone shares, large; the latest one when there are two. */
  function paintShare() {
    if (!room) return;
    var found = null;
    var look = function (p) {
      var pub = p.getTrackPublication(LK.Track.Source.ScreenShare);
      if (pub && pub.track && !pub.isMuted) found = found && found.id === S.shareId ? found : { id: p.identity, track: pub.track, name: p.name || nameOf(p.identity) };
    };
    look(room.localParticipant);
    room.remoteParticipants.forEach(look);
    var v = $('shareVideo');
    if (!found) {
      body.classList.remove('sharing');
      S.shareId = '';
      v.dataset.sid = '';
      return;
    }
    if (v.dataset.sid !== found.track.sid) {
      found.track.attach(v);
      v.dataset.sid = found.track.sid;
    }
    S.shareId = found.id;
    $('shareName').textContent = found.name;
    body.classList.add('sharing');
  }

  var recSources = {};
  function onTrack(track, p, on) {
    if (track.kind === 'audio') {
      if (on) {
        if (track.source === LK.Track.Source.Microphone) {
          var a = track.attach();
          a.dataset.sid = track.sid;
          $('sinks').appendChild(a);
          applyVolume(p.identity);
          recAdd(track);
        }
      } else {
        track.detach().forEach(function (x) { x.remove(); });
        recDrop(track);
      }
    }
    paintTile(p.identity);
    paintShare();
  }

  /* ─────────── how each person is heard ─────────── */

  function choiceFor(id) {
    var c = saved.choices[id];
    if (c && c.mode) return c;
    var them = langOf(id), mine = (S.me && S.me.lang) || 'he';
    c = { mode: settings().translate && them && them !== mine ? 'voice' : 'original', lang: mine, voice: 'female' };
    if (them) { saved.choices[id] = c; save(); }
    return c;
  }
  /* The choice that is in force for a person: null when they are heard as they are. */
  function translating(id) {
    if (!settings().translate) return null;
    var c = choiceFor(id);
    return c.mode !== 'original' && langOf(id) && langOf(id) !== c.lang ? c : null;
  }
  function applyVolume(id) {
    var p = room && room.remoteParticipants.get(id);
    if (!p) return;
    var c = translating(id);
    p.setVolume(c && c.mode === 'voice' ? 0 : 1);
  }
  function applyAll() {
    if (!room) return;
    room.remoteParticipants.forEach(function (p) { applyVolume(p.identity); });
    paintTiles();
    tellWants();
  }

  /* Whom this page needs the words of: the ones it hears translated, and everyone while captions are on. */
  function myWants() {
    var s = settings();
    if (!room || (!s.translate && !s.transcribe)) return [];
    var out = [];
    room.remoteParticipants.forEach(function (p) {
      if (S.cc || translating(p.identity)) out.push(p.identity);
    });
    return out;
  }
  function tellWants() {
    if (!room || !room.localParticipant) return;
    var data = new TextEncoder().encode(JSON.stringify({ t: 'hear', want: myWants() }));
    room.localParticipant.publishData(data, { reliable: true, topic: 'hear' }).catch(function () { /* next time */ });
  }
  /* Whether anything needs what this person says: the transcript, or someone who hears them translated or captioned. */
  function needMe() {
    var s = settings();
    if (s.transcribe) return true;
    if (!s.translate || !room) return false;
    if (S.cc) return true;
    var any = false;
    Object.keys(S.wants).forEach(function (id) { if (S.wants[id].indexOf(S.me.id) >= 0 && room.remoteParticipants.has(id)) any = true; });
    return any;
  }

  /* ─────────── messages ─────────── */

  function onData(msg, from) {
    if (!msg || typeof msg !== 'object') return;
    if (from) {
      /* From another page: only whom it needs. */
      if (msg.t === 'hear' && Array.isArray(msg.want)) S.wants[from.identity] = msg.want.map(String).slice(0, 20);
      return;
    }
    /* From our server. */
    if (msg.t === 'line') return onLine(msg);
    if (msg.t === 'knock' || msg.t === 'people') return beat();
    if (msg.t === 'settings') {
      S.meeting.settings = msg.settings || S.meeting.settings;
      S.meeting.locked = !!msg.locked;
      onSettings();
      return;
    }
    if (msg.t === 'ended') {
      S.timeUp = msg.why === 'time';
      return over(msg.why === 'time' ? T.timeUp : T.ended);
    }
  }

  function onSettings() {
    paintTop();
    paintBar();
    applyAll();
    paintPanel();
    if (settings().record) startRecording(); else stopRecording();
  }

  function caption(name, text) {
    if (!text) return;
    var d = el('div');
    var b = el('b', '', name);
    d.appendChild(b);
    d.appendChild(el('span', '', text));
    captionsBox.appendChild(d);
    while (captionsBox.children.length > 3) captionsBox.firstChild.remove();
    setTimeout(function () { d.remove(); }, Math.min(14000, 5000 + text.length * 60));
  }

  var playChain = Promise.resolve();
  var aiWarned = false;
  function aiError(e) {
    if (aiWarned || !e) return;
    if (e.status === 402 || e.status === 503 || e.code === 'TRANSLATE_OFF') {
      aiWarned = true;
      flash(e.message || T.noAi, 9000);
    }
  }

  function onLine(line) {
    if (!line || !line.id) return;
    S.lines.push(line);
    if (S.lines.length > 600) S.lines.shift();
    if (S.panel === 'transcript') paintPanel();
    if (S.me && line.person === S.me.id) {
      if (S.cc) caption(S.me.name, line.text);
      return;
    }
    var c = translating(line.person);
    if (!c || line.lang === c.lang) { if (S.cc) caption(line.name, line.text); return; }
    if (c.mode === 'captions') {
      call({ op: 'hear', line: line.id, lang: c.lang })
        .then(function (d) { caption(line.name, d.text); })
        .catch(aiError);
      return;
    }
    /* Fetched at once; played after what is playing. */
    var pending = api({ op: 'hear', line: line.id, lang: c.lang, voice: c.voice });
    playChain = playChain.then(async function () {
      var r;
      try { r = await pending; } catch (e) { return; }
      if (!r.ok) {
        var d = null;
        try { d = await r.json(); } catch (e) { d = null; }
        aiError({ status: r.status, code: d && d.error && d.error.code, message: d && d.error && d.error.message });
        return;
      }
      var type = r.headers.get('Content-Type') || '';
      if (type.indexOf('audio/pcm') !== 0) {
        try { var j = await r.json(); if (S.cc) caption(line.name, j.text); } catch (e) { /* none */ }
        return;
      }
      var text = '';
      try { text = decodeURIComponent(r.headers.get('X-Text') || ''); } catch (e) { text = ''; }
      if (S.cc) caption(line.name, text);
      try { await readPcm(r, function (pcm, rate) { player.play(pcm, rate); }); } catch (e) { /* cut */ }
    });
  }

  /* ─────────── this person's microphone, in sentences ─────────── */

  var V = { floor: 0.003, inSpeech: false, seg: [], preroll: [], above: 0, quiet: 0, voiced: 0 };
  var PREROLL = 15, START = 3, SEND = 20, MIN_VOICED = 12, MAX_SEG = 20 * 50;
  var tap = null, micSrc = null, micTrackId = '';
  async function startMicTap() {
    if (tap || !ctx) return;
    try {
      var url = URL.createObjectURL(new Blob([WORKLET], { type: 'application/javascript' }));
      await ctx.audioWorklet.addModule(url);
      URL.revokeObjectURL(url);
      tap = new AudioWorkletNode(ctx, 'voice-tap');
      tap.port.onmessage = function (e) { frame(e.data); };
      var sink = ctx.createGain();
      sink.gain.value = 0;
      tap.connect(sink);
      sink.connect(ctx.destination);
      connectMic();
    } catch (e) { tap = null; }
  }
  /* The microphone's track now (it is a new one after some changes): into the sentence cutter and the recording. */
  function connectMic() {
    if (!room) return;
    var pub = room.localParticipant.getTrackPublication(LK.Track.Source.Microphone);
    var mst = pub && pub.track && pub.track.mediaStreamTrack;
    if (!mst || mst.id === micTrackId) return;
    if (micSrc) { try { micSrc.disconnect(); } catch (e) { /* gone */ } }
    micTrackId = mst.id;
    micSrc = ctx.createMediaStreamSource(new MediaStream([mst]));
    if (tap) micSrc.connect(tap);
    if (rec) micSrc.connect(rec.mic);
  }
  function micIsOn() {
    var pub = room && room.localParticipant.getTrackPublication(LK.Track.Source.Microphone);
    return !!(pub && pub.track && !pub.isMuted);
  }

  function frame(samples) {
    if (!room) return;
    var sum = 0;
    for (var i = 0; i < samples.length; i++) sum += samples[i] * samples[i];
    var muted = !micIsOn();
    var rms = muted ? 0 : Math.sqrt(sum / samples.length);
    /* While a translation plays from the speakers, it takes more to count as speech: it may be the translation heard back. */
    var playing = player && player.busy();
    var on = Math.max(V.floor * (playing ? 4.5 : 3), playing ? 0.02 : 0.01);
    var off = Math.max(V.floor * 2, 0.006);
    var loud = !muted && rms > (V.inSpeech ? off : on);
    var pcm = to16k(samples);
    if (!V.inSpeech) {
      V.preroll.push(pcm);
      if (V.preroll.length > PREROLL) V.preroll.shift();
      if (loud) {
        if (++V.above >= START) {
          V.inSpeech = true;
          V.seg = V.preroll;
          V.preroll = [];
          V.voiced = V.above;
          V.above = 0;
          V.quiet = 0;
        }
      } else {
        V.above = 0;
        if (!muted) V.floor = Math.min(0.05, Math.max(0.0005, V.floor + (rms - V.floor) * (rms < V.floor ? 0.1 : 0.01)));
      }
      return;
    }
    V.seg.push(pcm);
    if (loud) { V.voiced++; V.quiet = 0; } else V.quiet++;
    if (V.quiet >= SEND || V.seg.length >= MAX_SEG || muted) endSentence();
  }

  var sendChain = Promise.resolve();
  function endSentence() {
    V.inSpeech = false;
    var seg = V.seg;
    V.seg = [];
    var cut = Math.max(0, V.quiet - 6);
    if (cut) seg = seg.slice(0, seg.length - cut);
    if (V.voiced < MIN_VOICED || !needMe()) return;
    var audio = wav64(seg);
    /* One after the other, so the sentences keep their order. */
    sendChain = sendChain.then(function () { return call({ op: 'speak', audio: audio }).catch(aiError); });
  }

  /* ─────────── the recording (the host's page) ─────────── */

  var rec = null, recPart = 0, upChain = Promise.resolve();
  async function startRecording() {
    if (rec || !isHost() || !settings().record || !room || !window.EightLegsCallRecording) return;
    rec = await window.EightLegsCallRecording.create(ctx, onPart);
    if (!rec) return;
    recPart = S.recParts || 0;
    micTrackId = '';
    connectMic();
    room.remoteParticipants.forEach(function (p) {
      var pub = p.getTrackPublication(LK.Track.Source.Microphone);
      if (pub && pub.track) recAdd(pub.track);
    });
    paintTop();
  }
  function stopRecording() {
    if (!rec) return;
    rec.stop();
    rec = null;
    recSources = {};
    paintTop();
  }
  function recAdd(track) {
    if (!rec || recSources[track.sid] || !track.mediaStreamTrack) return;
    try {
      var src = ctx.createMediaStreamSource(new MediaStream([track.mediaStreamTrack]));
      src.connect(rec.agent);
      recSources[track.sid] = src;
    } catch (e) { /* not in the recording */ }
  }
  function recDrop(track) {
    var src = recSources[track.sid];
    if (!src) return;
    try { src.disconnect(); } catch (e) { /* gone */ }
    delete recSources[track.sid];
  }
  function onPart(bytes) {
    var n = recPart++;
    S.recParts = recPart;
    upChain = upChain.then(function () { return upload(n, bytes, 0); });
  }
  async function upload(n, bytes, tries) {
    try {
      var r = await fetch(C.endpoint + '?op=rec&part=' + n, {
        method: 'POST',
        headers: { 'Content-Type': 'application/octet-stream', 'X-Meeting-Person': saved.person, 'X-Meeting-Key': saved.key },
        body: bytes,
      });
      if (r.ok || r.status === 409 || r.status === 413 || r.status === 403) return;
      throw new Error('HTTP ' + r.status);
    } catch (e) {
      if (tries >= 3) return;
      await new Promise(function (ok) { setTimeout(ok, 1500 * (tries + 1)); });
      return upload(n, bytes, tries + 1);
    }
  }

  /* ─────────── the meeting's state, every ten seconds ─────────── */

  async function beat() {
    if (!S.me) return;
    var d;
    try { d = await call({ op: 'beat', here: true }); } catch (e) {
      if (e.status === 401) over(T.removed);
      return;
    }
    if (d.status === 'ended') return over(S.timeUp ? T.timeUp : T.ended);
    if (d.state && d.state !== 'admitted') return over(d.state === 'removed' ? T.removed : T.left, d.state !== 'removed');
    var before = JSON.stringify(settings());
    if (d.meeting) S.meeting = d.meeting;
    var people = {};
    (d.people || []).forEach(function (p) { people[p.id] = p; });
    S.people = people;
    if (people[S.me.id]) S.me.lang = people[S.me.id].lang;
    S.waiting = d.waiting || [];
    if (JSON.stringify(settings()) !== before) onSettings(); else { paintTop(); applyAll(); paintPanel(); }
    paintKnocks();
  }

  function tick() {
    var ends = S.meeting && S.meeting.endsAt ? new Date(S.meeting.endsAt).getTime() : 0;
    var clock = $('clock');
    if (!ends) { clock.textContent = ''; return; }
    var left = Math.max(0, Math.round((ends - Date.now()) / 1000));
    clock.textContent = Math.floor(left / 60) + ':' + String(left % 60).padStart(2, '0');
    if (!S.warned && left <= 300 && left > 0) {
      S.warned = true;
      flash(T.endsSoon, 10000);
    }
    /* At the hour the host's page ends it; the server ends it too, a moment later. */
    if (left <= 0 && isHost() && !S.ending) {
      S.ending = true;
      S.timeUp = true;
      call({ op: 'end' }).catch(function () { /* the server ends it */ });
    }
  }

  /* ─────────── the top, the bar ─────────── */

  function paintTop() {
    $('recChip').hidden = !settings().record;
    $('copyLink').hidden = !isHost();
  }
  $('copyLink').addEventListener('click', function () {
    var link = location.origin + '/m/' + C.code;
    var btn = this;
    (navigator.clipboard ? navigator.clipboard.writeText(link) : Promise.reject()).then(function () {
      btn.textContent = T.copied;
      setTimeout(function () { btn.textContent = T.copyLink; }, 2000);
    }, function () { window.prompt(T.copyLink, link); });
  });

  function setBtn(btn, iconD, label, pressed, off) {
    btn.innerHTML = svg(iconD) + (btn.querySelector('.badge') ? btn.querySelector('.badge').outerHTML : '');
    btn.title = label;
    btn.setAttribute('aria-label', label);
    if (pressed !== undefined && pressed !== null) btn.setAttribute('aria-pressed', pressed ? 'true' : 'false');
    btn.classList.toggle('off', !!off);
  }
  function paintBar() {
    var s = settings();
    var micOn = micIsOn();
    setBtn(micBtn, micOn ? ICON.mic : ICON.micOff, micOn ? T.micOff : T.micOn, null, !micOn);
    micBtn.disabled = !local.audio;
    var cpub = room && room.localParticipant.getTrackPublication(LK.Track.Source.Camera);
    var camOn = !!(cpub && cpub.track && !cpub.isMuted);
    setBtn(camBtn, camOn ? ICON.camera : ICON.cameraOff, camOn ? T.cameraOff : T.cameraOn, null, !camOn);
    var spub = room && room.localParticipant.getTrackPublication(LK.Track.Source.ScreenShare);
    var sharing = !!(spub && spub.track && !spub.isMuted);
    setBtn(scrBtn, ICON.screen, sharing ? T.screenOff : T.screen, sharing);
    ccBtn.hidden = !(s.transcribe || s.translate);
    ccBtn.setAttribute('aria-pressed', S.cc ? 'true' : 'false');
    hearBtn.hidden = !s.translate;
    hearBtn.setAttribute('aria-pressed', S.panel === 'hear' ? 'true' : 'false');
    peopleBtn.setAttribute('aria-pressed', S.panel === 'people' ? 'true' : 'false');
    var n = isHost() ? S.waiting.length : 0;
    var badge = $('waitBadge');
    badge.hidden = !n;
    badge.textContent = n ? String(n) : '';
  }

  micBtn.addEventListener('click', async function () {
    if (!room) return;
    try { await room.localParticipant.setMicrophoneEnabled(!micIsOn()); } catch (e) { /* stays */ }
    connectMic();
    paintBar();
    paintTile(S.me.id);
  });
  camBtn.addEventListener('click', async function () {
    if (!room) return;
    var cpub = room.localParticipant.getTrackPublication(LK.Track.Source.Camera);
    var on = !!(cpub && cpub.track && !cpub.isMuted);
    try { await room.localParticipant.setCameraEnabled(!on); } catch (e) { flash(T.noCamera); }
    paintBar();
    paintTile(S.me.id);
  });
  scrBtn.addEventListener('click', async function () {
    if (!room) return;
    var spub = room.localParticipant.getTrackPublication(LK.Track.Source.ScreenShare);
    var on = !!(spub && spub.track && !spub.isMuted);
    try { await room.localParticipant.setScreenShareEnabled(!on, { audio: false }); } catch (e) { /* they changed their mind */ }
    paintBar();
    paintShare();
  });
  ccBtn.addEventListener('click', function () {
    S.cc = !S.cc;
    if (!S.cc) captionsBox.innerHTML = '';
    paintBar();
    tellWants();
    paintPanel();
  });
  hearBtn.addEventListener('click', function () { openPanel(S.panel === 'hear' ? '' : 'hear'); });
  peopleBtn.addEventListener('click', function () { openPanel(S.panel === 'people' ? '' : 'people'); });
  $('closeSide').addEventListener('click', function () { openPanel(''); });

  var leaveMenu = $('leaveMenu');
  $('leaveBtn').addEventListener('click', function (e) {
    e.stopPropagation();
    if (!isHost()) return leaveNow();
    leaveMenu.classList.toggle('on');
  });
  document.addEventListener('click', function () { leaveMenu.classList.remove('on'); });
  $('leaveOnly').addEventListener('click', function () { leaveNow(); });
  $('endAll').addEventListener('click', async function () {
    leaveMenu.classList.remove('on');
    if (!window.confirm(T.endAsk)) return;
    S.leaving = true;
    try { await call({ op: 'end' }); } catch (e) { /* the room closes anyway */ }
    over(T.ended);
  });

  function leaveNow() {
    S.leaving = true;
    api({ op: 'leave' }, { keepalive: true }).catch(function () { /* gone */ });
    over(T.left, true);
  }
  window.addEventListener('pagehide', function () {
    if (room && !S.leaving) api({ op: 'leave' }, { keepalive: true }).catch(function () { /* gone */ });
  });

  /* ─────────── the door's knocks (the host's) ─────────── */

  function paintKnocks() {
    knocksBox.innerHTML = '';
    paintBar();
    if (!isHost()) return;
    S.waiting.filter(function (w) { return !S.dismissed[w.id]; }).slice(0, 3).forEach(function (w) {
      var k = el('div', 'knock');
      var t = el('div', 't');
      t.appendChild(el('b', '', w.name));
      t.appendChild(document.createTextNode(' ' + T.wantsIn + (w.lang ? ' · ' + (LABEL[w.lang] || w.lang) : '')));
      k.appendChild(t);
      var a = el('div', 'a');
      var yes = el('button', 'primary', T.letIn);
      yes.type = 'button';
      yes.addEventListener('click', function () { decide('admit', w.id); });
      var no = el('button', 'textbtn muted', T.notNow);
      no.type = 'button';
      no.addEventListener('click', function () { decide('deny', w.id); });
      a.appendChild(yes);
      a.appendChild(no);
      k.appendChild(a);
      knocksBox.appendChild(k);
    });
  }
  async function decide(op, who) {
    try {
      var d = await call({ op: op, who: who });
      S.waiting = d.waiting || [];
      if (d.people) { var people = {}; d.people.forEach(function (p) { people[p.id] = p; }); S.people = people; }
      paintKnocks();
      paintPanel();
    } catch (e) {
      if (op === 'admit' && e.code === 'FULL') flash(T.full); else flash(e.message || T.failed);
    }
  }

  /* ─────────── the side panel ─────────── */

  function openPanel(which) {
    S.panel = which;
    body.classList.toggle('panel', !!which);
    paintPanel();
    paintBar();
  }
  function tabs() {
    var s = settings();
    var list = [];
    if (s.translate || s.transcribe) list.push(['hear', T.hear]);
    list.push(['people', T.people]);
    if (s.transcribe || s.translate) list.push(['transcript', T.transcript]);
    if (isHost()) list.push(['ai', T.ai]);
    return list;
  }
  function paintPanel() {
    if (!S.panel) return;
    var bar = $('tabs');
    bar.innerHTML = '';
    var list = tabs();
    if (!list.some(function (x) { return x[0] === S.panel; })) S.panel = list[0][0];
    list.forEach(function (x) {
      var b = el('button', 'tab', x[1]);
      b.type = 'button';
      b.setAttribute('role', 'tab');
      b.setAttribute('aria-selected', x[0] === S.panel ? 'true' : 'false');
      b.addEventListener('click', function () { openPanel(x[0]); });
      bar.appendChild(b);
    });
    var box = $('sidebody');
    box.innerHTML = '';
    if (S.panel === 'hear') paintHear(box);
    else if (S.panel === 'people') paintPeople(box);
    else if (S.panel === 'transcript') paintTranscript(box);
    else if (S.panel === 'ai') paintAi(box);
  }

  function toggle(label, on, onChange, hint) {
    var l = el('label', 'toggle');
    var i = el('input');
    i.type = 'checkbox';
    i.checked = !!on;
    i.addEventListener('change', function () { onChange(i.checked); });
    l.appendChild(i);
    var t = el('span', '', label);
    l.appendChild(t);
    if (hint) { var h = el('small', 'note', hint); l.appendChild(h); }
    return l;
  }
  function seg(options, value, onPick) {
    var box = el('div', 'seg');
    options.forEach(function (o) {
      var b = el('button', '', o[1]);
      b.type = 'button';
      b.setAttribute('aria-pressed', o[0] === value ? 'true' : 'false');
      b.addEventListener('click', function () { onPick(o[0]); });
      box.appendChild(b);
    });
    return box;
  }
  function langSelect(value, onPick) {
    var sel = el('select', 'small');
    C.languages.forEach(function (l) { var o = el('option', '', l.label); o.value = l.id; sel.appendChild(o); });
    sel.value = value;
    sel.addEventListener('change', function () { onPick(sel.value); });
    return sel;
  }

  function paintHear(box) {
    var s = settings();
    var mine = el('div', 'sec');
    mine.appendChild(el('h3', '', T.iSpeak));
    mine.appendChild(langSelect(S.me.lang, async function (v) {
      S.me.lang = v;
      saved.lang = v;
      save();
      try { await call({ op: 'lang', lang: v }); } catch (e) { flash(e.message || T.failed); }
      paintTile(S.me.id);
    }));
    if (s.transcribe || s.translate) mine.appendChild(toggle(T.showCaptions, S.cc, function (on) { S.cc = on; if (!on) captionsBox.innerHTML = ''; paintBar(); tellWants(); }));
    box.appendChild(mine);
    if (!s.translate) { box.appendChild(el('div', 'note', T.noTranslate)); return; }
    var others = [];
    room.remoteParticipants.forEach(function (p) { others.push(p.identity); });
    if (!others.length) { box.appendChild(el('div', 'note', T.nobodyElse)); return; }
    others.forEach(function (id) {
      var c = choiceFor(id);
      var card = el('div', 'hearcard');
      var row = el('div', 'row');
      var who = el('div', 'who');
      who.appendChild(el('b', '', nameOf(id)));
      var lang = langOf(id);
      who.appendChild(el('small', '', lang ? T.speaks.replace('{lang}', LABEL[lang] || lang) : ''));
      row.appendChild(who);
      card.appendChild(row);
      var set = function (patch) {
        saved.choices[id] = Object.assign({}, c, patch);
        save();
        applyAll();
        paintPanel();
      };
      card.appendChild(seg([['original', T.original], ['voice', T.voice], ['captions', T.textOnly]], c.mode, function (v) { set({ mode: v }); }));
      if (c.mode !== 'original') {
        var r2 = el('div', 'row');
        r2.appendChild(el('small', 'note', T.into));
        r2.appendChild(langSelect(c.lang, function (v) { set({ lang: v }); }));
        if (c.mode === 'voice') r2.appendChild(seg([['female', T.woman], ['male', T.man]], c.voice, function (v) { set({ voice: v }); }));
        card.appendChild(r2);
      }
      box.appendChild(card);
    });
  }

  function paintPeople(box) {
    var host = isHost();
    if (host) {
      var w = el('div', 'sec');
      w.appendChild(el('h3', '', T.waitingList));
      if (!S.waiting.length) w.appendChild(el('div', 'note', T.nobodyWaiting));
      S.waiting.forEach(function (p) {
        var row = el('div', 'row');
        var who = el('div', 'who');
        who.appendChild(el('b', '', p.name));
        who.appendChild(el('small', '', LABEL[p.lang] || ''));
        row.appendChild(who);
        var yes = el('button', 'textbtn', T.letIn);
        yes.type = 'button';
        yes.addEventListener('click', function () { decide('admit', p.id); });
        var no = el('button', 'textbtn muted', T.notNow);
        no.type = 'button';
        no.addEventListener('click', function () { decide('deny', p.id); });
        row.appendChild(yes);
        row.appendChild(no);
        w.appendChild(row);
      });
      box.appendChild(w);
    }
    var inSec = el('div', 'sec');
    inSec.appendChild(el('h3', '', T.inMeeting));
    var ids = [S.me.id];
    room.remoteParticipants.forEach(function (p) { ids.push(p.identity); });
    ids.forEach(function (id) {
      var row = el('div', 'row');
      var who = el('div', 'who');
      var p = S.people[id];
      who.appendChild(el('b', '', nameOf(id) + (id === S.me.id ? ' (' + T.you + ')' : '')));
      var bits = [];
      if (langOf(id)) bits.push(LABEL[langOf(id)] || langOf(id));
      if ((p && p.kind === 'host') || (id === S.me.id && host)) bits.push(T.host);
      who.appendChild(el('small', '', bits.join(' · ')));
      row.appendChild(who);
      if (host && id !== S.me.id && !(p && p.kind === 'host')) {
        var out = el('button', 'textbtn muted', T.remove);
        out.type = 'button';
        out.addEventListener('click', function () { decide('remove', id); });
        row.appendChild(out);
      }
      inSec.appendChild(row);
    });
    box.appendChild(inSec);
    if (host) {
      var l = el('div', 'sec');
      l.appendChild(toggle(T.lock, S.meeting.locked, async function (on) {
        try { var d = await call({ op: 'lock', on: on }); if (d.meeting) S.meeting = d.meeting; } catch (e) { flash(e.message || T.failed); }
        paintPanel();
      }));
      l.appendChild(el('div', 'note', T.lockHint));
      box.appendChild(l);
    }
  }

  function clockOf(ms) {
    var s = Math.floor((Number(ms) || 0) / 1000);
    return String(Math.floor(s / 60)).padStart(2, '0') + ':' + String(s % 60).padStart(2, '0');
  }
  function paintTranscript(box) {
    S.lines.slice(-200).forEach(function (l) {
      var d = el('div', 'line');
      d.appendChild(el('small', '', clockOf(l.atMs)));
      d.appendChild(el('b', '', l.name));
      d.appendChild(el('span', '', l.text));
      box.appendChild(d);
    });
    box.scrollTop = box.scrollHeight;
  }

  function paintAi(box) {
    var s = settings();
    var sec = el('div', 'sec');
    var put = async function (patch) {
      try {
        var d = await call({ op: 'settings', settings: Object.assign({}, s, patch) });
        if (d.meeting) S.meeting = d.meeting;
        onSettings();
      } catch (e) { flash(e.message || T.failed); }
    };
    sec.appendChild(toggle(T.aiTranscribe, s.transcribe, function (on) { put({ transcribe: on, summary: on ? s.summary : false }); }));
    sec.appendChild(toggle(T.aiTranslate, s.translate, function (on) { put({ translate: on }); }));
    sec.appendChild(toggle(T.aiSummary, s.summary, function (on) { put({ summary: on, transcribe: on ? true : s.transcribe }); }));
    sec.appendChild(el('div', 'note', T.aiOffHint));
    box.appendChild(sec);
  }

  /* ─────────── over ─────────── */

  function over(text, canRejoin) {
    clearTimeout(pollTimer);
    clearInterval(beatTimer);
    clearInterval(clockTimer);
    stopRecording();
    var r = room;
    room = null;
    S.leaving = true;
    if (r) { try { r.disconnect(); } catch (e) { /* gone */ } }
    if (tap) { try { tap.disconnect(); } catch (e) { /* gone */ } tap = null; }
    micSrc = null;
    micTrackId = '';
    if (local.audio) { local.audio.stop(); local.audio = null; }
    if (local.video) { local.video.stop(); local.video = null; }
    grid.innerHTML = '';
    body.classList.remove('sharing', 'panel');
    $('overTitle').textContent = text;
    var ended = text === T.ended || text === T.timeUp;
    $('overText').textContent = ended && isHost() && (settings().transcribe || settings().summary) ? T.summaryInApp : '';
    $('rejoinBtn').hidden = !canRejoin;
    show('over');
  }
  $('rejoinBtn').addEventListener('click', async function () {
    S.leaving = false;
    S.timeUp = false;
    ensureCtx();
    $('rejoinBtn').hidden = true;
    await startPreview();
    await knock();
  });

  /* ─────────── start ─────────── */

  if (!supported) {
    doorError(T.unsupported);
    joinBtn.disabled = true;
    return;
  }
  if (C.meeting.status === 'ended') { over(T.ended); return; }
  startPreview();
})();

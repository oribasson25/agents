/**
 * Making the things 8Legs Studio is made of, on the platform's tokens:
 * pictures (OpenRouter /images, answered at once), clips (/videos: submitted,
 * polled, downloaded; a job in studio_jobs), voiceovers (speech, as WAV) and
 * music (Lyria, through chat completions).
 *
 * Each call holds what it can cost before it is sent (holdMedia) and settles
 * to what OpenRouter says it cost (settleMedia), like every other model call;
 * one that fails and cost nothing gives its hold back.
 */
import { OPENROUTER_BASE, orHeaders, holdMedia, settleMedia, releaseMedia, platformKey } from './_llm.js';
import { logError } from './_errorLog.js';
import { sql } from './_db.js';
import { speak } from './_voice.js';
import { saveAsset, assetDataUrl, insertJob, updateCreation, fileUrl, fail } from './_studioStore.js';
import { studioModels, imagePrice, videoPerSecond, fitDuration, fitAspect, PREFERRED, preferred } from './_studioModels.js';
import { bestImageSettings, bestVideoResolution, pickVoice } from './_studioCraft.js';
import { speechModels } from './_voice.js';

const round6 = (v) => Math.round(Number(v) * 1e6) / 1e6;

/* What OpenRouter said, in its own words. */
async function saidOf(r) {
  const t = await r.text().catch(() => '');
  try {
    const j = JSON.parse(t);
    const e = j && j.error;
    const raw = e && e.metadata && e.metadata.raw;
    return String((e && (e.message || e.code)) || t || `HTTP ${r.status}`) + (raw ? ` (${String(raw).slice(0, 300)})` : '');
  } catch { return t.slice(0, 400) || `HTTP ${r.status}`; }
}

/* ─────────────────── pictures: their size, from their first bytes ─────────────────── */

export function imageSize(buf) {
  try {
    if (buf.length > 24 && buf.readUInt32BE(0) === 0x89504e47) return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
    if (buf.length > 30 && buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP') {
      const chunk = buf.toString('ascii', 12, 16);
      if (chunk === 'VP8X') return { width: 1 + buf.readUIntLE(24, 3), height: 1 + buf.readUIntLE(27, 3) };
      if (chunk === 'VP8 ') return { width: buf.readUInt16LE(26) & 0x3fff, height: buf.readUInt16LE(28) & 0x3fff };
      if (chunk === 'VP8L') { const b = buf.readUInt32LE(21); return { width: 1 + (b & 0x3fff), height: 1 + ((b >> 14) & 0x3fff) }; }
    }
    if (buf[0] === 0xff && buf[1] === 0xd8) {
      let i = 2;
      while (i < buf.length - 9) {
        if (buf[i] !== 0xff) { i++; continue; }
        const marker = buf[i + 1];
        const len = buf.readUInt16BE(i + 2);
        if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) return { width: buf.readUInt16BE(i + 7), height: buf.readUInt16BE(i + 5) };
        i += 2 + len;
      }
    }
  } catch { /* not one we can read */ }
  return { width: null, height: null };
}

/** What a file is, from its first bytes: { kind, mime } or null. */
export function sniffMedia(buf) {
  if (!buf || buf.length < 12) return null;
  const head = buf.subarray(0, 16);
  const ascii = head.toString('latin1');
  if (head.readUInt32BE(0) === 0x89504e47) return { kind: 'image', mime: 'image/png' };
  if (head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) return { kind: 'image', mime: 'image/jpeg' };
  if (ascii.startsWith('GIF8')) return { kind: 'image', mime: 'image/gif' };
  if (ascii.startsWith('RIFF') && ascii.slice(8, 12) === 'WEBP') return { kind: 'image', mime: 'image/webp' };
  if (ascii.startsWith('RIFF') && ascii.slice(8, 12) === 'WAVE') return { kind: 'audio', mime: 'audio/wav' };
  if (ascii.slice(4, 8) === 'ftyp') return /^M4A/.test(ascii.slice(8, 12)) ? { kind: 'audio', mime: 'audio/mp4' } : { kind: 'video', mime: 'video/mp4' };
  if (head.readUInt32BE(0) === 0x1a45dfa3) return { kind: 'video', mime: 'video/webm' };
  if (ascii.startsWith('ID3') || (head[0] === 0xff && (head[1] & 0xe0) === 0xe0)) return { kind: 'audio', mime: 'audio/mpeg' };
  if (ascii.startsWith('OggS')) return { kind: 'audio', mime: 'audio/ogg' };
  if (ascii.startsWith('fLaC')) return { kind: 'audio', mime: 'audio/flac' };
  const text = buf.subarray(0, 400).toString('utf8').trimStart().toLowerCase();
  if (text.startsWith('<svg') || (text.startsWith('<?xml') && text.includes('<svg'))) return { kind: 'image', mime: 'image/svg+xml' };
  if (ascii.startsWith('%PDF')) return { kind: 'file', mime: 'application/pdf' };
  return null;
}

/** 16-bit PCM in a WAV file. */
export function wavOf(pcm, rate = 24000, channels = 1) {
  const h = Buffer.alloc(44);
  h.write('RIFF', 0); h.writeUInt32LE(36 + pcm.length, 4); h.write('WAVE', 8);
  h.write('fmt ', 12); h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(channels, 22);
  h.writeUInt32LE(rate, 24); h.writeUInt32LE(rate * channels * 2, 28); h.writeUInt16LE(channels * 2, 32); h.writeUInt16LE(16, 34);
  h.write('data', 36); h.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([h, pcm]);
}

/* ─────────────────── pictures ─────────────────── */

/**
 * Makes `n` pictures on one model and keeps them. `refs` are pictures it
 * works from (asset ids or data: URLs): the picture to change, a logo, a
 * style. `markup` is a transparent PNG (data: URL) marking where to change.
 * Returns `{ assets: [{ id, url, width, height }], cost }`.
 */
export async function makeImages({ cfg, meta, orgId, userId, creationId = null, model, prompt, aspect = '', resolution = '', n = 1, refs = [], markup = '', background = '', quality = '', fetchImpl = fetch }) {
  const { image: list } = await studioModels({ fetchImpl });
  const m = list.find((x) => x.id === model) || list.find((x) => x.id === preferred(list.filter((y) => !y.editOnly), 'image'));
  if (!m) throw fail('No picture model is available right now.', 503);
  const count = Math.max(1, Math.min(Number(n) || 1, 4));
  const refUrls = [];
  for (const r of (refs || []).slice(0, Math.max(m.refsMax, 0) || 0)) {
    if (!r) continue;
    if (/^data:image\//.test(r) || /^https:\/\//.test(r)) refUrls.push(r);
    else { const d = await assetDataUrl(r, orgId); if (d) refUrls.push(d); }
  }
  if (m.refsMin > refUrls.length) throw fail(`${m.name} changes a picture it is given: give it one.`, 400);
  /* The best the model makes unless asked otherwise: its high quality, at 2K. */
  const best = bestImageSettings(m, { resolution });
  const each = imagePrice(m, { resolution: best.resolution }) ?? 0.06;
  const est = round6(each * count * 2 + 0.01);
  const { key, hold } = await holdMedia({ cfg, meta: { ...meta, orgId }, est });

  const body = { model: m.id, prompt: String(prompt || '').slice(0, 8000) };
  const a = aspect && m.aspects.length ? fitAspect(m, aspect) : '';
  if (a) body.aspect_ratio = a;
  if (best.resolution) body.resolution = best.resolution;
  if (refUrls.length) body.input_references = refUrls.map((url) => ({ type: 'image_url', image_url: { url } }));
  if (markup && /^data:image\/png;base64,/.test(markup)) body.markup = markup;
  if (background && m.background.includes(background)) body.background = background;
  if (quality && m.quality.includes(quality)) body.quality = quality;
  else if (best.quality) body.quality = best.quality;
  /* A JPEG is a third the size of a PNG at 2K, and looks the same; a transparent picture stays PNG. */
  if (background !== 'transparent' && (m.formats || []).includes('jpeg')) body.output_format = 'jpeg';
  body.response_format = 'b64_json';
  const perCall = Math.min(count, m.maxN || 1);
  const calls = Math.ceil(count / perCall);

  const out = [];
  let cost = 0;
  let lastError = '';
  for (let c = 0; c < calls; c++) {
    const want = Math.min(perCall, count - out.length);
    if (want <= 0) break;
    let r;
    try {
      r = await fetchImpl(`${OPENROUTER_BASE}/images`, {
        method: 'POST', headers: orHeaders(key),
        body: JSON.stringify(want > 1 ? { ...body, n: want } : body),
        signal: AbortSignal.timeout(170_000),
      });
    } catch (err) {
      lastError = err.name === 'TimeoutError' ? 'the picture took too long' : err.message;
      continue;
    }
    if (!r.ok) { lastError = await saidOf(r); continue; }
    const d = await r.json().catch(() => ({}));
    cost += Number(d.usage && d.usage.cost) || 0;
    for (const item of (Array.isArray(d.data) ? d.data : [])) {
      let bytes = null;
      let mime = item.media_type || 'image/png';
      if (item.b64_json) bytes = Buffer.from(item.b64_json, 'base64');
      else if (item.url) {
        const g = await fetchImpl(item.url).catch(() => null);
        if (g && g.ok) { bytes = Buffer.from(await g.arrayBuffer()); mime = g.headers.get('content-type') || mime; }
      }
      if (!bytes || !bytes.length) continue;
      const sniff = sniffMedia(bytes);
      if (sniff) mime = sniff.mime;
      const { width, height } = imageSize(bytes);
      const asset = await saveAsset({ orgId, userId, creationId, kind: 'image', mime, name: `${m.id.split('/').pop()}-${Date.now()}.${mime.split('/')[1].replace('svg+xml', 'svg').replace('jpeg', 'jpg')}`, bytes, width, height, source: { model: m.id, prompt: body.prompt.slice(0, 2000), aspect: a, refs: refUrls.length } });
      out.push({ id: asset.id, url: fileUrl(asset.id), width, height, mime });
    }
  }
  if (cost > 0 || out.length) await settleMedia({ orgId, meta, model: m.id, cost: cost || each * out.length, hold, fetchImpl });
  else await releaseMedia(hold);
  if (creationId && (cost || out.length)) await updateCreation(creationId, orgId, null, { addCost: cost || each * out.length });
  if (!out.length) {
    await logError({ source: 'studio', message: `Pictures failed (${m.id}): ${String(lastError).slice(0, 400)}`, context: { org: orgId, model: m.id } });
    throw fail(`${m.name} could not make the picture: ${lastError || 'it answered with none'}`, 502, 'MEDIA_FAILED');
  }
  return { assets: out, cost: round6(cost), model: m.id };
}

/* ─────────────────── clips ─────────────────── */

/**
 * Sends one clip to be made and records it as a job. The clip arrives later
 * (advanceJobs). Returns the job's id.
 */
export async function startClip({ cfg, meta, orgId, userId, creationId, target, model, prompt, seconds = 6, aspect = '16:9', resolution = '1080p', audio = true, firstFrame = '', fetchImpl = fetch }) {
  const { video: list } = await studioModels({ fetchImpl });
  const m = list.find((x) => x.id === model && x.fromWords) || list.find((x) => x.id === preferred(list.filter((y) => y.fromWords), 'video'));
  if (!m) throw fail('No video model is available right now.', 503);
  const duration = fitDuration(m, seconds);
  const res = bestVideoResolution(m, resolution || '1080p');
  const body = { model: m.id, prompt: String(prompt || '').slice(0, 4000) };
  if (m.durations.length) body.duration = duration;
  if (res) body.resolution = res;
  const a = fitAspect(m, aspect);
  if (a && m.aspects.length) body.aspect_ratio = a;
  if (m.audio) body.generate_audio = !!audio;
  if (firstFrame && m.frames.includes('first_frame')) {
    const url = /^data:/.test(firstFrame) ? firstFrame : await assetDataUrl(firstFrame, orgId);
    if (url) body.frame_images = [{ type: 'image_url', image_url: { url }, frame_type: 'first_frame' }];
  }
  const per = videoPerSecond(m, { resolution: res || '720p', audio: !!audio }) ?? 0.3;
  const est = round6(per * duration * 1.25 + 0.02);
  const { key, hold } = await holdMedia({ cfg, meta: { ...meta, orgId }, est });
  let r;
  try {
    r = await fetchImpl(`${OPENROUTER_BASE}/videos`, { method: 'POST', headers: orHeaders(key), body: JSON.stringify(body), signal: AbortSignal.timeout(60_000) });
  } catch (err) {
    await releaseMedia(hold);
    throw fail(`The clip could not be sent to ${m.name}: ${err.message}`, 502, 'MEDIA_FAILED');
  }
  if (!r.ok) {
    const said = await saidOf(r);
    await releaseMedia(hold);
    await logError({ source: 'studio', message: `A clip was refused (${m.id}): ${said.slice(0, 400)}`, context: { org: orgId, model: m.id } });
    throw fail(`${m.name} refused the clip: ${said}`, r.status === 402 ? 402 : 502, 'MEDIA_FAILED');
  }
  const d = await r.json().catch(() => ({}));
  const { frame_images, ...kept } = body;
  return insertJob({
    orgId, userId, creationId, target, kind: 'video', model: m.id,
    request: { ...kept, firstFrame: frame_images ? true : undefined, meta: { ...meta, orgId } },
    providerId: d.id || null, pollingUrl: d.polling_url || (d.id ? `${OPENROUTER_BASE}/videos/${d.id}` : null),
    status: 'running', hold, estUsd: est,
  });
}

/* A job's answer from OpenRouter, and what to do with it. */
async function advanceOne(job, { fetchImpl = fetch } = {}) {
  const key = await platformKey().catch(() => null);
  const meta = (job.request && job.request.meta) || { orgId: job.org_id, source: 'studio' };
  const finish = async (fields) => {
    await sql`
      update studio_jobs set status = ${fields.status}, progress = ${fields.progress ?? null}, asset_id = ${fields.assetId || null},
        error = ${fields.error || null}, cost_usd = ${fields.cost ?? null}, updated_at = now()
      where id = ${job.id}
    `;
  };
  if (!key || !job.polling_url) {
    await releaseMedia(job.hold);
    return finish({ status: 'failed', error: 'The clip could not be followed up.' });
  }
  let r;
  try {
    r = await fetchImpl(job.polling_url, { headers: orHeaders(key), signal: AbortSignal.timeout(20_000) });
  } catch { return null; }
  if (r.status === 429 || r.status >= 500) return null;
  if (!r.ok) {
    const said = await saidOf(r);
    await releaseMedia(job.hold);
    return finish({ status: 'failed', error: said.slice(0, 500) });
  }
  const d = await r.json().catch(() => ({}));
  const status = String(d.status || '');
  if (status === 'completed') {
    const src = (Array.isArray(d.unsigned_urls) && d.unsigned_urls[0]) || (Array.isArray(d.urls) && d.urls[0]) || (job.provider_id ? `${OPENROUTER_BASE}/videos/${job.provider_id}/content?index=0` : '');
    let bytes = null;
    try {
      const g = await fetchImpl(src, { headers: orHeaders(key), redirect: 'follow', signal: AbortSignal.timeout(120_000) });
      if (g.status === 409) return null;   // stored a moment from now
      if (g.ok) bytes = Buffer.from(await g.arrayBuffer());
    } catch { return null; }
    if (!bytes || !bytes.length) return null;
    const cost = Number(d.usage && d.usage.cost);
    const sniff = sniffMedia(bytes);
    const asset = await saveAsset({
      orgId: job.org_id, userId: job.created_by, creationId: job.creation_id, kind: 'video', mime: (sniff && sniff.mime) || 'video/mp4',
      name: `${job.target || 'clip'}-${job.model.split('/').pop()}.mp4`, bytes,
      seconds: job.request && job.request.duration ? Number(job.request.duration) : null,
      source: { model: job.model, prompt: String((job.request && job.request.prompt) || '').slice(0, 2000) },
    });
    const charged = Number.isFinite(cost) ? cost : Number(job.est_usd) || 0;
    await settleMedia({ orgId: job.org_id, meta, model: job.model, cost: charged, hold: job.hold, fetchImpl });
    if (job.creation_id) await updateCreation(job.creation_id, job.org_id, null, { addCost: charged });
    return finish({ status: 'done', progress: 100, assetId: asset.id, cost: charged });
  }
  if (['failed', 'cancelled', 'expired'].includes(status)) {
    const cost = Number(d.usage && d.usage.cost);
    if (Number.isFinite(cost) && cost > 0) await settleMedia({ orgId: job.org_id, meta, model: job.model, cost, hold: job.hold, fetchImpl });
    else await releaseMedia(job.hold);
    await logError({ source: 'studio', message: `A clip ${status} (${job.model}): ${String(d.error || '').slice(0, 300)}`, context: { org: job.org_id, job: job.id } });
    return finish({ status: 'failed', error: String((d.error && (d.error.message || d.error)) || `The model said the clip ${status}.`).slice(0, 500), cost: Number.isFinite(cost) ? cost : null });
  }
  const progress = Number.isFinite(Number(d.progress)) ? Math.round(Number(d.progress)) : null;
  await sql`update studio_jobs set progress = ${progress}, updated_at = now() where id = ${job.id}`;
  return null;
}

/**
 * Moves clips on: asks OpenRouter about the ones not looked at for a little
 * while (one creation's, or every organization's from the cron), downloads the
 * finished ones and settles what they cost. Two callers never take the same
 * job: each one claims it first.
 */
export async function advanceJobs({ creationId = null, orgId = null, limit = 6, fetchImpl = fetch } = {}) {
  const claimed = await sql`
    update studio_jobs set updated_at = now()
    where id in (
      select id from studio_jobs
      where status in ('pending', 'running')
        and updated_at < now() - interval '8 seconds'
        and (${creationId}::text is null or creation_id = ${creationId})
        and (${orgId}::text is null or org_id = ${orgId})
      order by updated_at limit ${limit}
      for update skip locked
    )
    returning *
  `;
  /* A clip that has been going for over half an hour is not coming. */
  for (const job of claimed) {
    if (Date.now() - new Date(job.created_at).getTime() > 30 * 60_000) {
      await releaseMedia(job.hold);
      await sql`update studio_jobs set status = 'failed', error = 'The model did not finish the clip in 30 minutes.', updated_at = now() where id = ${job.id}`;
      continue;
    }
    try { await advanceOne(job, { fetchImpl }); }
    catch (err) { console.warn('[studio] a clip could not be advanced:', err.message); }
  }
  return claimed.length;
}

/* ─────────────────── voiceovers ─────────────────── */

/**
 * Speaks one line and keeps it as a WAV. Returns `{ id, url, seconds }`.
 * A voice is always sent: some speech models refuse without one, so when
 * none was chosen the model's best voice of `gender` is.
 */
export async function makeVoiceover({ cfg, meta, orgId, userId, creationId, text, model, voice, speed, gender = '' }) {
  const chunks = [];
  let rate = 24000;
  const modelId = model || PREFERRED.voice[0];
  const info = (await speechModels().catch(() => [])).find((x) => x.id === modelId) || null;
  voice = pickVoice(info, { want: voice || '', gender });
  const out = await speak({
    cfg, meta: { ...meta, orgId }, model: modelId, voice: voice || undefined, text, speed,
    onAudio: (buf, r) => { chunks.push(Buffer.from(buf)); rate = r || rate; },
  });
  const pcm = Buffer.concat(chunks);
  if (!pcm.length) throw fail('The voice came back silent.', 502, 'MEDIA_FAILED');
  const asset = await saveAsset({
    orgId, userId, creationId, kind: 'audio', mime: 'audio/wav', name: `voice-${Date.now()}.wav`,
    bytes: wavOf(pcm, out.rate || rate), seconds: Math.round((out.seconds || pcm.length / (rate * 2)) * 100) / 100,
    source: { model: model || PREFERRED.voice[0], voice: voice || '', text: String(text).slice(0, 2000) },
  });
  if (creationId && out.cost) await updateCreation(creationId, orgId, null, { addCost: out.cost });
  return { id: asset.id, url: fileUrl(asset.id), seconds: Number(asset.seconds) || out.seconds || 0, cost: out.cost || 0, voice: voice || '' };
}

/* ─────────────────── music ─────────────────── */

/**
 * A music track from words, on Lyria (chat completions with audio out,
 * streamed). Returns `{ id, url, seconds }`.
 */
export async function makeMusic({ cfg, meta, orgId, userId, creationId, prompt, seconds = 30, fetchImpl = fetch }) {
  const { music } = await studioModels({ fetchImpl });
  const m = music.find((x) => x.id === preferred(music, 'music')) || music[0];
  if (!m) throw fail('No music model is available right now.', 503);
  const { key, hold } = await holdMedia({ cfg, meta: { ...meta, orgId }, est: round6((m.perTrack || 0.1) * 1.5) });
  const ask = `${String(prompt || 'Calm, modern background music for a product video').slice(0, 1500)}. Instrumental, no vocals, about ${Math.round(seconds)} seconds, steady enough to sit under a voiceover.`;
  let r;
  try {
    r = await fetchImpl(`${OPENROUTER_BASE}/chat/completions`, {
      method: 'POST', headers: orHeaders(key),
      body: JSON.stringify({ model: m.id, messages: [{ role: 'user', content: ask }], modalities: ['text', 'audio'], audio: { format: 'pcm16' }, stream: true, usage: { include: true } }),
      signal: AbortSignal.timeout(240_000),
    });
  } catch (err) {
    await releaseMedia(hold);
    throw fail(`The music could not be made: ${err.message}`, 502, 'MEDIA_FAILED');
  }
  if (!r.ok || !r.body) {
    const said = await saidOf(r);
    await releaseMedia(hold);
    await logError({ source: 'studio', message: `Music failed (${m.id}): ${said.slice(0, 400)}`, context: { org: orgId } });
    throw fail(`${m.name} could not make the music: ${said}`, 502, 'MEDIA_FAILED');
  }
  const pieces = [];
  let cost = 0;
  let rate = 48000;
  let channels = 2;
  let buf = '';
  const dec = new TextDecoder();
  for await (const chunk of r.body) {
    buf += dec.decode(chunk, { stream: true });
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      if (!line.startsWith('data:')) continue;
      const data = line.slice(5).trim();
      if (data === '[DONE]') continue;
      try {
        const j = JSON.parse(data);
        const delta = j.choices && j.choices[0] && j.choices[0].delta;
        const au = delta && delta.audio;
        if (au && au.data) pieces.push(Buffer.from(au.data, 'base64'));
        if (au && au.sample_rate) rate = Number(au.sample_rate) || rate;
        if (au && au.channels) channels = Number(au.channels) || channels;
        if (j.usage && j.usage.cost !== undefined) cost = Number(j.usage.cost) || cost;
      } catch { /* a line that is not JSON */ }
    }
  }
  const raw = Buffer.concat(pieces);
  if (!raw.length) {
    await releaseMedia(hold);
    throw fail(`${m.name} answered without music. Upload a track instead.`, 502, 'MEDIA_FAILED');
  }
  const sniff = sniffMedia(raw);
  const bytes = sniff && sniff.kind === 'audio' ? raw : wavOf(raw, rate, channels);
  const asset = await saveAsset({
    orgId, userId, creationId, kind: 'audio', mime: sniff && sniff.kind === 'audio' ? sniff.mime : 'audio/wav', name: `music-${Date.now()}.${sniff && sniff.kind === 'audio' ? sniff.mime.split('/')[1].replace('mpeg', 'mp3') : 'wav'}`,
    bytes, seconds: sniff ? null : Math.round(raw.length / (rate * channels * 2)), source: { model: m.id, prompt: ask.slice(0, 1000) },
  });
  await settleMedia({ orgId, meta, model: m.id, cost: cost || m.perTrack || 0.1, hold, fetchImpl });
  if (creationId) await updateCreation(creationId, orgId, null, { addCost: cost || m.perTrack || 0.1 });
  return { id: asset.id, url: fileUrl(asset.id), seconds: Number(asset.seconds) || null };
}

import { llmStream, replyText } from './_llm.js';

/**
 * Video calls (api/video/[agentId].js): a voice call in a page any website can
 * frame, where the person can also show the chatbot things, with their camera
 * or by sharing their screen.
 *
 * The chatbot does not watch a stream. While the person talks, the page takes
 * still pictures (frames) of what they show, and sends them with what they
 * said: the last one from the moment they stopped, and up to two earlier ones
 * when the picture changed while they spoke. The chatbot sees those pictures
 * with the words, in that turn only. In the same moment a quick model writes
 * one line about them (describeFrames), which does three jobs:
 *  - it is added to what the chatbot's knowledge is searched with, since "what
 *    is this?" alone finds nothing;
 *  - it stands in for the pictures in the conversation afterwards (a note in
 *    square brackets before what they said), so later turns know what was
 *    shown without paying for the pictures again;
 *  - it is what the stored conversation keeps: the pictures themselves are
 *    never stored.
 *
 * The chatbot is the same chatbot as on every other channel. What a video call
 * adds to its prompt is videoInstructions, after the voice call's own.
 */

/* ─────────────────── settings (agent.video) ─────────────────── */

export const VIDEO_DEFAULTS = {
  enabled: false,
  camera: true,
  screen: true,
  /* Whether only the websites in `sites` may frame the page; off: any website may. */
  restrict: false,
  /* The websites that may frame it when restricted; none: only its own link works. */
  sites: [],
  /* What people are expected to show, in a line or two: it steers the chatbot and the line about each picture. */
  hint: '',
  /* How long a call may last, in minutes. */
  minutes: 10,
};

const MAX_SITES = 20;
const MAX_HINT = 400;

/**
 * A site the page may be framed by, as written in the editor ("shop.example.com",
 * "https://example.com", "*.example.com", "localhost:3000"), as a
 * frame-ancestors source, or '' when it is not one. Only a scheme, a host and a
 * port: nothing that could add another directive to the header.
 */
export function cleanSite(raw) {
  const s = String(raw || '').trim().toLowerCase().replace(/\/+$/, '');
  const m = /^(?:(https?):\/\/)?((?:\*\.)?[a-z0-9-]+(?:\.[a-z0-9-]+)*)(?::(\d{1,5}))?$/.exec(s);
  if (!m) return '';
  const [, scheme, host, port] = m;
  if (host.split('.').some((label) => !label || label.length > 63)) return '';
  if (port && (Number(port) < 1 || Number(port) > 65535)) return '';
  const local = host === 'localhost' || host === '127.0.0.1';
  /* A site on the internet needs https to frame a page that uses the camera; a test on one's own computer may be http. */
  const proto = scheme === 'http' && local ? 'http' : local && !scheme ? 'http' : 'https';
  return `${proto}://${host}${port ? `:${port}` : ''}`;
}

/** agent.video as saved, checked; anything missing or malformed falls back. */
export function cleanVideo(v) {
  const x = v && typeof v === 'object' ? v : {};
  const minutes = Math.round(Number(x.minutes));
  const sites = [...new Set((Array.isArray(x.sites) ? x.sites : []).map(cleanSite).filter(Boolean))].slice(0, MAX_SITES);
  const out = {
    enabled: x.enabled === true,
    camera: x.camera !== false,
    screen: x.screen !== false,
    /* Set before there was a switch: a list meant only those sites. */
    restrict: typeof x.restrict === 'boolean' ? x.restrict : sites.length > 0,
    sites,
    hint: typeof x.hint === 'string' ? x.hint.replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, ' ').trim().slice(0, MAX_HINT) : '',
    minutes: Number.isFinite(minutes) && minutes >= 1 && minutes <= 30 ? minutes : VIDEO_DEFAULTS.minutes,
  };
  /* At least one thing to show: with both off, the call would be a voice call. */
  if (!out.camera && !out.screen) out.camera = true;
  return out;
}

/**
 * The frame-ancestors of the call page, from cleanVideo's settings: '' (no
 * frame-ancestors at all) when not restricted, since '*' leaves out pages that
 * are not on http(s), such as a file opened on one's own computer; else the
 * sites listed and the platform itself (the editor), so with none listed it
 * opens only as a page of its own.
 */
export function frameAncestors(video) {
  const v = video && typeof video === 'object' ? video : {};
  if (v.restrict !== true) return '';
  const list = (Array.isArray(v.sites) ? v.sites : []).map(cleanSite).filter(Boolean);
  return ["'self'", ...list].join(' ');
}

/* ─────────────────── frames ─────────────────── */

export const MAX_FRAMES = 3;
const MAX_FRAME_BYTES = 400_000;      // a 1280 px JPEG at the quality the page uses is ~60–150 KB
const SOURCES = ['camera', 'screen'];

/**
 * The frames a turn sent, checked: at most MAX_FRAMES, each a JPEG (base64)
 * from the camera or the shared screen, `facing` 'user' (front) or
 * 'environment' (back) for the camera, and `last` on the one taken as they
 * stopped talking. Anything else is dropped.
 */
export function cleanFrames(list) {
  const out = [];
  for (const f of (Array.isArray(list) ? list : []).slice(-MAX_FRAMES)) {
    if (!f || typeof f !== 'object' || typeof f.data !== 'string') continue;
    if (f.data.length > Math.ceil(MAX_FRAME_BYTES * 4 / 3) + 8 || !/^[A-Za-z0-9+/]+=*$/.test(f.data)) continue;
    const bytes = Buffer.from(f.data, 'base64');
    /* A JPEG starts FF D8 FF: nothing else is passed to the model. */
    if (bytes.length < 100 || bytes[0] !== 0xff || bytes[1] !== 0xd8 || bytes[2] !== 0xff) continue;
    const source = SOURCES.includes(f.source) ? f.source : 'camera';
    out.push({
      data: bytes.toString('base64'),
      source,
      facing: source === 'camera' && (f.facing === 'user' || f.facing === 'environment') ? f.facing : '',
    });
  }
  return out;
}

/** What a frame is, for the model: where it came from and when. */
export function frameLabel(frame, isLast) {
  const where = frame.source === 'screen'
    ? 'their shared screen'
    : `their camera${frame.facing === 'user' ? ' (front, mirrored for them)' : frame.facing === 'environment' ? ' (back)' : ''}`;
  return `[picture from ${where}, ${isLast ? 'as they finished speaking' : 'while they were speaking'}]`;
}

/** The frames as the parts of a chat message: each one's label, then the picture. */
export function framesForModel(frames) {
  const parts = [];
  frames.forEach((f, i) => {
    parts.push({ type: 'text', text: frameLabel(f, i === frames.length - 1) });
    parts.push({ type: 'image_url', image_url: { url: `data:image/jpeg;base64,${f.data}` } });
  });
  return parts;
}

/** The note that stands in for the pictures afterwards, before what they said. */
export function seenNote(line, frames) {
  const text = String(line || '').replace(/[[\]\r\n]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (!text) return '';
  const screen = frames.length && frames.every((f) => f.source === 'screen');
  return `[showed on their ${screen ? 'screen' : 'camera'}: ${text}]`;
}

/* ─────────────────── what the chatbot is told ─────────────────── */

/** Added to the chatbot's prompt on a video call, after the voice call's instructions. */
export function videoInstructions({ hint = '', camera = true, screen = true } = {}) {
  const ways = camera && screen ? 'with their camera or by sharing their screen' : screen ? 'by sharing their screen' : 'with their camera';
  return [
    '## Video',
    `This is a video call: the person can show you things ${ways}.`,
    '- With some of their messages come pictures, each labelled with where it came from. They are taken while the person speaks; the last one is from the moment they finished.',
    '- These are still pictures, not live video: you see only those moments, not what happened between them. Never say you are watching. A message with no picture means they are not showing anything right now.',
    '- Use what you see to answer what they said. Do not describe the picture unless they ask.',
    '- Say only what you can actually see. If it is blurry, dark, cut off or too small to read, say so and ask them to hold it closer or steadier: you will see it again the next time they speak. Never guess text or numbers you cannot read.',
    '- On the front camera they see themselves as in a mirror: their left is the right side of the picture.',
    '- Do not read long text out loud: say what matters in it.',
    '- Do not comment on how anyone looks or say who they are, and never say out loud passwords, card numbers or other personal details that happen to be in view.',
    '- Pictures from earlier in the call are gone: a note in square brackets before what the person said tells what was in them. Say out loud anything you will need later, such as a model name or an error code.',
    hint ? `- What people are expected to show you: ${hint}` : '',
  ].filter(Boolean).join('\n');
}

/**
 * One line about what the frames show, for the notes (see the top of this
 * file), on the call's model, counted like any other call. '' when it cannot
 * be had. `language` is the call's ('he', 'en', or '' for either).
 */
export async function describeFrames({ cfg, meta, frames, hint = '', language = '', signal }) {
  if (!frames.length) return '';
  const body = {
    messages: [
      { role: 'system', content: [
        'Someone on a video call is showing something to an assistant. Write one line, for notes, about what the pictures show.',
        'Include the details someone would need later: product and model names, numbers, codes and words that can be read, the colours of lights, what is on a screen.',
        'If a picture is blurry, dark or cut off, say so. Never guess text you cannot read.',
        'Nothing about how people look or who they are.',
        hint ? `They are expected to show: ${hint}` : '',
        language === 'he' ? 'Write it in Hebrew; keep names, models and codes as written.' : 'Write it in English.',
        'At most 30 words. Write only the line: no quotes, no Markdown.',
      ].filter(Boolean).join('\n') },
      { role: 'user', content: framesForModel(frames) },
    ],
    max_tokens: 120,
    reasoning: { effort: 'none' },
  };
  const out = await llmStream({ cfg, body, meta: { ...meta, source: meta && meta.source ? meta.source : 'video' }, signal });
  if (!out.ok) return '';
  return replyText(out.data).split('\n').map((l) => l.trim()).find(Boolean)?.replace(/^["'“”״]+|["'“”״]+$/g, '').slice(0, 300) || '';
}

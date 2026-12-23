import { isInternalCall } from './_auth.js';
import { member } from './_access.js';

/*
 * An automation's Studio step (api/_automationConnected.js): a picture, a
 * presentation or a video planned from the step's words and made in the
 * organization's 8Legs Studio (api/_studio.js), as the person the run acts
 * for. Internal only (X-Internal-Secret). Kept apart so the Studio's code is
 * bundled here and not with the automations, and so the making goes on after
 * the step has its answer (waitUntil) while the run waits, parked.
 *
 *   POST { op: 'start', orgId, userId, kind, words, brandKit, model, settings, improve, planOnly }
 *        → { id, kind, title, estimate, status: 'making' }   (planOnly: 'planned', nothing made or paid for)
 *   POST { op: 'status', orgId, userId, id }
 *        → { id, kind, title, status, failure, costUsd, ...what was made: images, file, pptx, video }
 *          (failure: why the Studio could not make it; `error` is only this function's own)
 *
 * Addresses it answers are the platform's own (/api/studio?file=…, signed);
 * the step makes them whole. Answers { error } (200) when it cannot.
 */
export const STUDIO_STEP_LIMITS = { inlineBytes: 700 * 1024, pptxHours: 7 * 24 };

async function later(work) {
  try {
    const { waitUntil } = await import('@vercel/functions');
    waitUntil(work);
  } catch { await work; }
}

export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).end();
  if (!isInternalCall(req)) return res.status(401).json({ error: 'unauthorized' });
  const b = req.body || {};
  try {
    const user = { userId: String(b.userId || ''), viaToken: true };
    const me = b.userId ? await member(user) : null;
    if (!me || !b.orgId || me.orgId !== b.orgId) {
      throw new Error('the person this automation acts for is no longer in the organization: publish it again as someone who is');
    }
    if (b.op === 'start') return res.json(await start(user, me, b));
    if (b.op === 'status') return res.json(await status(me, b));
    return res.json({ error: 'op is "start" or "status"' });
  } catch (err) {
    return res.json({ error: String((err && err.message) || err).slice(0, 1000) });
  }
}

async function start(user, me, b) {
  const S = await import('./_studio.js');
  const { listKits } = await import('./_studioStore.js');
  if (!S.canMake(me)) throw new Error(`${me.username} cannot make things in the Studio: it takes the organization's admin, or a member who can edit everything`);
  /* The brand kit by name (or id): left empty, the organization's default one; "none", none. */
  const want = String(b.brandKit || '').trim();
  let brandKitId;
  if (want.toLowerCase() === 'none') brandKitId = 'none';
  else if (want) {
    const kits = await listKits(me.orgId);
    const kit = kits.find((k) => k.id === want) || kits.find((k) => String(k.name).toLowerCase() === want.toLowerCase());
    if (!kit) throw new Error(`there is no brand kit named "${want}" in the Studio${kits.length ? ` (there are: ${kits.map((k) => k.name).join(', ')})` : ''}`);
    brandKitId = kit.id;
  }
  const planned = await S.plan(user, me, {
    kind: b.kind, words: b.words, brandKitId, model: b.model || 'auto', improve: b.improve !== false,
    settings: b.settings && typeof b.settings === 'object' ? b.settings : {},
  });
  const c = planned.creation;
  const out = { id: c.id, kind: c.kind, title: c.title, estimate: (c.plan && c.plan.estimate) || null };
  const media = planned.media || { ok: true };
  if (b.planOnly) return { ...out, status: 'planned', mediaReady: !!media.ok, ...(media.ok ? {} : { mediaWhy: media.why || '' }) };
  if (!media.ok) throw new Error(`the Studio cannot make it: ${media.why || 'pictures and videos are made on 8Legs tokens, and there are none'}`);
  await later(S.make(user, me, { id: c.id }).catch((err) => console.error('[automation studio] make', c.id, err && err.message)));
  return { ...out, status: 'making' };
}

const safeName = (t) => String(t || 'studio').replace(/[\r\n\u0000"\\/:*?<>|]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 100) || 'studio';
const EXT = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif', 'image/svg+xml': 'svg' };

async function status(me, b) {
  const S = await import('./_studio.js');
  const store = await import('./_studioStore.js');
  const c = await S.creationFull(String(b.id || ''), me, { advance: true });
  const out = { id: c.id, kind: c.kind, title: c.title, status: c.status, failure: c.error || null, costUsd: c.costUsd };
  if (c.status !== 'ready') return out;
  const doc = c.doc || {};
  if (c.kind === 'image') {
    const ids = (Array.isArray(doc.variations) && doc.variations.length ? doc.variations : [doc.base]).filter(Boolean);
    out.images = ids.map((id) => store.fileUrl(id));
    out.image = out.images[0] || null;
    const got = doc.base ? await store.assetBytes(doc.base, me.orgId) : null;
    if (got) {
      const mime = got.row.mime || 'image/png';
      const name = `${safeName(c.title)}.${EXT[mime] || 'png'}`;
      out.file = got.bytes.length <= STUDIO_STEP_LIMITS.inlineBytes
        ? { name, mime, data: got.bytes.toString('base64') }
        : { name, mime, link: out.image, note: 'Too large to hand on inside the run: send its link.' };
      out.size = got.bytes.length;
    }
  } else if (c.kind === 'presentation') {
    out.slides = Array.isArray(doc.slides) ? doc.slides.length : 0;
    out.pptx = store.exportUrl('pptx', c.id, Date.now(), STUDIO_STEP_LIMITS.pptxHours);
    out.image = c.thumb || null;
  } else {
    const clip = (c.clips || {})[doc.pick] || null;
    if (!clip || !clip.assetId || clip.status === 'failed') {
      out.status = 'failed';
      out.failure = (clip && clip.error) || 'the video was not made';
    } else {
      out.video = store.fileUrl(clip.assetId);
      out.seconds = Number(doc.seconds) || null;
      out.image = c.thumb || null;
    }
  }
  return out;
}

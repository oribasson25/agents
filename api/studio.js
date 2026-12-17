import { checkAuthOrToken } from './_auth.js';
import { member } from './_access.js';
import { logError } from './_errorLog.js';
import {
  sendFile, exportAllowed, listKits, listSkills, skillRow, shapeKit, shapeSkill, assetsOf, deleteKit, deleteSkill, creationRow,
} from './_studioStore.js';
import { writeZip } from './_studioSkills.js';
import { deckToPptx } from './_studioPptx.js';
import {
  overview, modelsFor, listWithPreviews, creationFull, plan, make, change, saveDoc, remake, music, imageOp, duplicate, remove,
  upload, uploadPart, uploadFromUrl, kitFrom, kitSave, kitToSkill, skillWrite, skillSave, skillImport, skillFiles, platformItems, canMake, isAdmin,
} from './_studio.js';

/**
 * 8Legs Studio: presentations, videos and pictures from words.
 *
 *   GET  ?file=&exp=&sig=        a file (picture, clip, voiceover), by its signed address
 *   GET                          { canMake, isAdmin, media, kits, skills, recent, counts }
 *   GET  ?list=1&kind=&q=        { creations }   newest first, each with a preview
 *   GET  ?id=                    { creation }    doc, plan, files and clips (moves clips on)
 *   GET  ?models=1               { image, video, music, voices, preferred }
 *   GET  ?items=1                { items }       what a creation can be about
 *   GET  ?kits=1 | ?skills=1 | ?skill=<id>
 *   GET  ?export=pptx&id=        the presentation as PowerPoint
 *   GET  ?export=skill&id=       a design skill as a zip (SKILL.md and its files)
 *   POST { do: plan | make | change | save | remake | music | image-op | duplicate | upload
 *              | kit-from | kit-save | kit-delete | kit-skill
 *              | skill-write | skill-save | skill-delete | skill-import, ... }
 *   DELETE ?id=                  a creation
 */
async function sendPptx(res, r) {
  const buf = await deckToPptx({ creation: r, orgId: r.org_id });
  const name = (r.title || 'presentation').slice(0, 80).replace(/["\\\r\n]/g, '');
  res.writeHead(200, {
    'Content-Type': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    'Content-Disposition': `attachment; filename="presentation.pptx"; filename*=UTF-8''${encodeURIComponent(name)}.pptx`,
    'Content-Length': String(buf.length),
    'Cache-Control': 'no-store',
  });
  return res.end(buf);
}

export default async function handler(req, res) {
  if (req.method === 'GET' && req.query && req.query.file) {
    try { return await sendFile(req, res); }
    catch (err) {
      console.error('[studio] file:', err.message);
      if (!res.headersSent) return res.status(500).json({ error: 'The file could not be read.' });
      return res.end();
    }
  }
  /* A PowerPoint by its signed address (studio_export hands these out). */
  if (req.method === 'GET' && req.query && req.query.export === 'pptx' && req.query.sig) {
    try {
      if (!exportAllowed('pptx', String(req.query.id || ''), req.query.exp, req.query.sig)) return res.status(403).json({ error: 'This link has expired.' });
      const { sql } = await import('./_db.js');
      const [r] = await sql`select * from studio_creations where id = ${String(req.query.id)} and kind = 'presentation'`;
      if (!r) return res.status(404).json({ error: 'No such presentation.' });
      return await sendPptx(res, r);
    } catch (err) {
      console.error('[studio] export:', err.message);
      return res.status(500).json({ error: 'The PowerPoint could not be made.' });
    }
  }
  const user = await checkAuthOrToken(req, res);
  if (!user) return;
  const me = await member(user);
  if (!me || !me.orgId) return res.status(401).json({ error: 'unauthorized' });
  res.setHeader('Cache-Control', 'no-store');
  const q = req.query || {};
  try {
    if (req.method === 'GET') {
      if (q.export === 'pptx') {
        const r = await creationRow(q.id, me.orgId);
        if (!r || r.kind !== 'presentation') return res.status(404).json({ error: 'No such presentation.' });
        return await sendPptx(res, r);
      }
      if (q.export === 'skill') {
        const { row, files } = await skillFiles(me, q.id);
        const zip = writeZip(files.map((f) => ({ path: `${row.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'skill'}/${f.path}`, bytes: f.bytes })));
        res.writeHead(200, { 'Content-Type': 'application/zip', 'Content-Disposition': `attachment; filename="${encodeURIComponent(row.name)}.zip"`, 'Content-Length': String(zip.length) });
        return res.end(zip);
      }
      if (q.id) return res.json({ creation: await creationFull(String(q.id), me) });
      if (q.list) return res.json({ creations: await listWithPreviews(me, { kind: q.kind || '', q: q.q || '', limit: q.limit }) });
      if (q.models) return res.json(await modelsFor(me));
      if (q.items) return res.json({ items: await platformItems(me) });
      if (q.kits) {
        const kits = await listKits(me.orgId);
        const assets = await assetsOf(me.orgId, kits.flatMap((k) => ((k.kit || {}).logos || []).map((l) => l.assetId)));
        return res.json({ kits: kits.map((k) => shapeKit(k, assets)) });
      }
      if (q.skills) return res.json({ skills: (await listSkills(me.orgId)).map((s) => shapeSkill(s, { full: q.full === '1' })) });
      if (q.skill) {
        const s = await skillRow(q.skill, me.orgId);
        if (!s) return res.status(404).json({ error: 'No such design skill.' });
        return res.json({ skill: shapeSkill(s) });
      }
      return res.json(await overview(user, me));
    }
    if (req.method === 'DELETE') return res.json(await remove(user, me, q.id));
    if (req.method !== 'POST') return res.status(405).end();
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const baseUrl = `https://${req.headers['x-forwarded-host'] || req.headers.host || 'www.8legs.world'}`;
    switch (body.do) {
      case 'plan': return res.json(await plan(user, me, body));
      case 'make': return res.json(await make(user, me, body));
      case 'change': return res.json(await change(user, me, body));
      case 'save': return res.json(await saveDoc(user, me, body));
      case 'remake': return res.json(await remake(user, me, body));
      case 'music': return res.json(await music(user, me, body));
      case 'image-op': return res.json(await imageOp(user, me, body));
      case 'duplicate': return res.json(await duplicate(user, me, body));
      case 'upload': return res.json(await upload(user, me, body));
      case 'upload-part': return res.json(await uploadPart(user, me, body));
      case 'upload-url': return res.json(await uploadFromUrl(user, me, body));
      case 'kit-from': return res.json(await kitFrom(user, me, body, { baseUrl }));
      case 'kit-save': return res.json(await kitSave(user, me, body));
      case 'kit-delete':
        if (!canMake(me)) return res.status(403).json({ error: 'You cannot change the Studio\'s brand kits.' });
        return res.json({ ok: await deleteKit(body.id, me.orgId) });
      case 'kit-skill': return res.json(await kitToSkill(user, me, body));
      case 'skill-write': return res.json(await skillWrite(user, me, body));
      case 'skill-save': return res.json(await skillSave(user, me, body));
      case 'skill-delete':
        if (!canMake(me)) return res.status(403).json({ error: 'You cannot change the Studio\'s design skills.' });
        return res.json({ ok: await deleteSkill(body.id, me.orgId) });
      case 'skill-import': return res.json(await skillImport(user, me, body));
      default: return res.status(400).json({ error: 'Unknown action.', isAdmin: isAdmin(me) });
    }
  } catch (err) {
    if (err && err.status && err.status < 500) return res.status(err.status).json({ error: err.message, code: err.code || undefined });
    console.error('[studio]', err);
    await logError({ source: 'studio', message: (err && (err.stack || err.message)) || String(err) });
    return res.status(err && err.status ? err.status : 500).json({ error: err && err.status ? err.message : 'Something went wrong in the Studio. Try again.', code: (err && err.code) || undefined });
  }
}

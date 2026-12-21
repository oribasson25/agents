import { requireSession } from './_auth.js';
import { member, isOrgAdmin } from './_access.js';
import {
  listCampaigns, getCampaign, createCampaign, updateCampaign, deleteCampaign, previewCampaign,
  startCampaign, pauseCampaign, listOptOuts, addOptOut, removeOptOut,
  placeDirectCall, directCallOf, cancelDirectCall,
} from './_campaigns.js';
import { appBaseUrl } from './_agentRunner.js';
import { rateLimit } from './_throttle.js';

/* Calls placed one by one (op call), for the whole organization, a minute. */
const CALLS_PER_ORG_PER_MINUTE = 20;

/**
 * Outbound call campaigns (api/_campaigns.js), on the Call campaigns screen.
 *
 * Every member sees the organization's campaigns and what came of their
 * calls. Only its admin creates, changes, starts, pauses and deletes them, and
 * keeps the list of numbers not to call: a campaign calls people in the
 * organization's name, at its cost.
 *
 *   GET                           → { campaigns, canEdit }
 *   GET ?id=<id>                  → { campaign }        with its counts and calls
 *   GET ?optOuts=1                → { optOuts }
 *   POST { op, ... }
 *     create { campaign }         → { campaign }        a draft
 *     update { id, campaign }     → { campaign }        not while it calls
 *     preview { id }              → { preview }         who it would call, about what it costs, what is missing
 *     start { id, consent? }      → { campaign }        consent { confirmed: true, text } for a marketing campaign
 *     pause { id }                → { campaign }
 *     delete { id }               → { ok }
 *     optOut { phone, reason }    → { phone }           never call this number again
 *     optIn { phone }             → { ok }              take it off that list
 *
 * One call, to one person, without a campaign (the MCP server's place_call;
 * an app's button goes through api/app-run.js): placing and calling it off
 * are the admin's too, reading it is any member's.
 *   GET ?call=<id>                → { call }            how it goes, and what came of it once over
 *   POST call { call }            → { call }            { agentId, to, from?, name?, variables?, goal?, opening?, outcomes?, fields?, language?, attempts?, retryMinutes?, onlyInHours? }
 *   POST cancelCall { id }        → { call }            not placed if it is not on yet
 */
export default async function handler(req, res) {
  const user = await requireSession(req, res);
  if (!user) return;
  const me = await member(user);
  if (!me || !me.orgId) return res.status(401).json({ error: 'unauthorized' });
  const canEdit = isOrgAdmin(me) || me.isPlatformAdmin;
  const q = req.query || {};

  try {
    if (req.method === 'GET') {
      if (q.id) {
        const campaign = await getCampaign(me.orgId, String(q.id), { limit: q.limit });
        return campaign ? res.json({ campaign, canEdit }) : res.status(404).json({ error: 'No such campaign.' });
      }
      if (q.optOuts) return res.json({ optOuts: await listOptOuts(me.orgId), canEdit });
      if (q.call) {
        const call = await directCallOf(me.orgId, String(q.call));
        return call ? res.json({ call }) : res.status(404).json({ error: 'No such call.' });
      }
      return res.json({ campaigns: await listCampaigns(me.orgId), canEdit });
    }
    if (req.method !== 'POST') return res.status(405).end();
    const b = req.body || {};
    if (b.op === 'preview') return res.json({ preview: await previewCampaign(me.orgId, String(b.id || '')) });
    if (!canEdit) return res.status(403).json({ error: 'Only the organization\'s admin can run call campaigns.' });
    switch (b.op) {
      case 'create': return res.json({ campaign: await createCampaign(me.orgId, me.userId, b.campaign || {}) });
      case 'update': return res.json({ campaign: await updateCampaign(me.orgId, String(b.id || ''), b.campaign || {}) });
      case 'start': return res.json({ campaign: await startCampaign(me.orgId, me.userId, String(b.id || ''), { consent: b.consent || null }) });
      case 'pause': return res.json({ campaign: await pauseCampaign(me.orgId, String(b.id || '')) });
      case 'delete': return res.json(await deleteCampaign(me.orgId, String(b.id || '')));
      case 'optOut': return res.json(await addOptOut(me.orgId, b.phone, { reason: b.reason, source: 'member', userId: me.userId }));
      case 'optIn': return res.json(await removeOptOut(me.orgId, b.phone));
      case 'call': {
        if (!(await rateLimit(`place-call:${me.orgId}`, CALLS_PER_ORG_PER_MINUTE, 60))) {
          res.setHeader('Retry-After', '60');
          return res.status(429).json({ error: 'Too many calls placed this minute. Wait a minute and try again.' });
        }
        return res.json(await placeDirectCall({
          orgId: me.orgId, userId: me.userId, via: { by: 'api', userId: me.userId }, baseUrl: appBaseUrl(req), call: b.call || {},
        }));
      }
      case 'cancelCall': {
        const call = await cancelDirectCall(me.orgId, String(b.id || ''));
        return call ? res.json({ call }) : res.status(404).json({ error: 'No such call.' });
      }
      default: return res.status(400).json({ error: 'Unknown operation.' });
    }
  } catch (err) {
    if (err.status) return res.status(err.status).json({ error: err.message });
    console.error('[campaigns] error:', err.message);
    return res.status(500).json({ error: 'Something went wrong. Please try again.' });
  }
}

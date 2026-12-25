import { requireSession } from './_auth.js';
import { member } from './_access.js';
import { appBaseUrl } from './_agentRunner.js';
import {
  listMeetings, getMeeting, saveMeeting, deleteMeeting, endMeetingFor, resummarize, hostPass, sendRecording,
  minutesState, livekit, aiReady, MAX_PEOPLE, MAX_MINUTES, LANGUAGES,
} from './_meetings.js';

/**
 * The organization's meetings (api/_meetings.js), on the Meetings screen and
 * through the MCP server. Each member sees the meetings they host; the
 * organization's admin sees all of them.
 *
 *   GET                          → { meetings, ready, minutes, limits }
 *   GET ?id=<meeting>            → { meeting, people, lines, recording, cost, minutes }
 *   GET ?audio=<meeting>&parts=&exp=&sig=   the recording: a signed link, which GET ?id= gives
 *   PUT { meeting }              → { meeting }      makes one (no id) or changes it
 *   POST { op: 'join', id }      → { url }          the host's way in: /m/<code>#pass=…
 *   POST { op: 'end', id }       → { meeting }      ends it for everyone
 *   POST { op: 'summarize', id } → { meeting }      makes the summary again
 *   DELETE ?id=<meeting>         → { ok, deleted }
 */
export default async function handler(req, res) {
  if (req.method === 'GET' && req.query && req.query.audio) {
    try { return await sendRecording(req, res); } catch (err) {
      console.error('[meetings] recording:', err.message);
      if (!res.headersSent) return res.status(500).json({ error: 'The recording could not be read.' });
      return res.end();
    }
  }
  const user = await requireSession(req, res);
  if (!user) return;
  const me = await member(user);
  if (!me || !me.orgId) return res.status(401).json({ error: 'unauthorized' });

  const query = req.query || {};
  const body = req.body && typeof req.body === 'object' ? req.body : {};
  const base = appBaseUrl(req);
  try {
    if (req.method === 'GET') {
      if (query.id) return res.json(await getMeeting(me, String(query.id), { base }));
      const [meetings, minutes, cfg, ai] = await Promise.all([
        listMeetings(me, { base }), minutesState(), livekit(), aiReady(me.orgId).catch(() => ({ ok: false })),
      ]);
      return res.json({
        meetings,
        ready: { video: !!cfg, ai: !!ai.ok, aiWhy: ai.ok ? '' : (ai.why || '') },
        minutes: { used: minutes.used, cap: minutes.cap, open: minutes.open },
        limits: { people: MAX_PEOPLE, minutes: MAX_MINUTES, languages: LANGUAGES },
      });
    }
    if (req.method === 'PUT') return res.json({ meeting: await saveMeeting(me, body.meeting, { base }) });
    if (req.method === 'DELETE') {
      const gone = await deleteMeeting(me, String(query.id || ''));
      return res.json({ ok: true, deleted: gone.id, title: gone.title });
    }
    if (req.method === 'POST' && body.op === 'join') {
      if (!(await livekit())) return res.status(503).json({ error: 'Meetings are not set up on this platform yet: its admin connects LiveKit in Admin › Platform.', code: 'NO_LIVEKIT' });
      const { code, pass } = await hostPass(me, String(body.id || ''));
      return res.json({ url: `${base}/m/${code}#pass=${encodeURIComponent(pass)}` });
    }
    if (req.method === 'POST' && body.op === 'end') {
      await endMeetingFor(me, String(body.id || ''));
      return res.json(await getMeeting(me, String(body.id || ''), { base }));
    }
    if (req.method === 'POST' && body.op === 'summarize') {
      await resummarize(me, String(body.id || ''));
      return res.json(await getMeeting(me, String(body.id || ''), { base }));
    }
    if (req.method === 'POST') return res.status(400).json({ error: 'op is "join", "end" or "summarize".' });
    return res.status(405).end();
  } catch (err) {
    if (err.code === '42P01' || err.code === '42703') return res.status(503).json({ error: 'Meetings are not ready yet: the database update (migrations/074-meetings.sql) has not run.', code: 'NOT_READY' });
    if (err.status) return res.status(err.status).json({ error: err.message, code: err.code });
    console.error('[meetings] error:', err.message);
    return res.status(500).json({ error: 'Something went wrong. Please try again.' });
  }
}

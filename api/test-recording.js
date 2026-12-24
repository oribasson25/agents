import { requireSession } from './_auth.js';
import { accessTo, allows } from './_access.js';
import { rawBody } from './_analyzer.js';
import { testOpenForRecording, keepPart, sendRecording, PART_BYTES } from './_testRecording.js';

/**
 * The recording of a voice test (api/_testRecording.js).
 *
 *   POST ?id=<conversation>&part=<n>   the MP3's next bytes, raw, while the call is on → { ok, parts }
 *   GET  ?audio=<conversation>&parts=&exp=&sig=   the recording: a signed link, which
 *        GET /api/chat-sessions?id= gives as `recording.url`
 *
 * Whoever may see the chatbot may test it, and so record their test.
 */
export default async function handler(req, res) {
  if (req.method === 'GET') return sendRecording(req, res);
  if (req.method !== 'POST') return res.status(405).end();
  const user = await requireSession(req, res);
  if (!user) return;
  try {
    const id = String(req.query.id || '').slice(0, 120);
    const test = id ? await testOpenForRecording(id) : null;
    const { level } = test ? await accessTo(user, 'agent', test.agent_id) : { level: null };
    if (!allows(level, 'view')) return res.status(404).json({ error: 'Not found' });
    /* Raw bytes, read before anything touches the body. */
    const bytes = await rawBody(req, PART_BYTES);
    return res.json(await keepPart(id, Number(req.query.part), bytes));
  } catch (err) {
    if (err.code === '42P01') return res.status(503).json({ error: 'Test calls are not recorded yet: the database update (migrations/067-test-recordings.sql) has not run.', code: 'RECORDING_NOT_READY' });
    /* The conversation was deleted meanwhile. */
    if (err.code === '23503') return res.status(404).json({ error: 'Not found' });
    if (err.status && err.status < 500) return res.status(err.status).json({ error: err.message, code: err.code });
    throw err;
  }
}

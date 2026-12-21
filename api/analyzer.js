import { sql } from './_db.js';
import { requireSession } from './_auth.js';
import { accessTo, allows, refuse } from './_access.js';
import { loadAgent } from './_branches.js';
import {
  isAnalyzer, keyInfo, setKey, revokeKey, callbackSecret, recentJobs, jobRow, jobResult, createJob, putPart,
  finishUpload, retryJob, runJob, shapeJob, sendAudio, rawBody, readAnalyzer, baseUrl,
  PART_BYTES, MAX_AUDIO_BYTES, AUDIO_HOURS, RATE_PER_MINUTE, TRANSCRIBERS, LANGUAGES, LIMITS,
} from './_analyzer.js';

/**
 * Recording analyzers (api/_analyzer.js), for the screens and MCP. The
 * analyzer's own API, opened with its key, is api/analyze/[id].js.
 *
 *   GET  ?audio=<job>&exp=&sig=        the recording (a signed link, for <audio>)
 *   GET  ?agentId=<id>                 → { endpoint, key, callbackSecret, jobs, limits, transcribers }
 *   GET  ?job=<id>                     → { job }  with its transcript, analysis and a link to the audio
 *   GET  ?agentId=<id>&externalId=<x>  → { job }  the same, by the sender's own id
 *   POST { action: 'key', agentId }    → { key, prefix, callbackSecret }  a new key (the old one stops working)
 *   POST { action: 'revoke', agentId } → { ok }
 *   POST { action: 'send', agentId, audioUrl | transcript | upload, externalId?, metadata?, occurredAt?, language?, published? }
 *        → { job, upload? }  analyzed by the draft when there is one (published: true for the
 *        published version), like a recording sent with the key
 *   POST ?action=part&job=<id>&part=<n>  the raw bytes of part n
 *   POST { action: 'finish', job }     → { job }
 *   POST { action: 'retry', job }      → { job }
 *
 * Reading needs view access to the analyzer; everything else edit access.
 */
async function later(work) {
  try {
    const { waitUntil } = await import('@vercel/functions');
    waitUntil(work);
  } catch { await work; }
}
const start = (id) => later(runJob(id).catch((err) => console.error('[analyzer] job', id, err.message)));

async function analyzerFor(user, agentId, need) {
  const { level, item } = await accessTo(user, 'agent', agentId);
  if (!allows(level, need)) return { level, agent: null };
  const [row] = await sql`select id, org_id, user_id, data from agents where id = ${item.id}`;
  if (!row || !isAnalyzer(row.data)) {
    throw Object.assign(new Error('This AI Agent is not a recording analyzer. Create one with "Recording analyzer" on the new-agent screen.'), { status: 400, code: 'NOT_ANALYZER' });
  }
  return { level, agent: row };
}

const endpointOf = (req, agentId) => `${baseUrl(req)}/api/analyze/${encodeURIComponent(agentId)}`;

export default async function handler(req, res) {
  if (req.method === 'GET' && req.query.audio) return sendAudio(req, res);
  const user = await requireSession(req, res);
  if (!user) return;
  try {
    if (req.method === 'GET') {
      if (req.query.job) {
        const job = await jobRow(String(req.query.job).slice(0, 80));
        if (!job) return res.status(404).json({ error: 'Not found' });
        const { level } = await accessTo(user, 'agent', job.agent_id);
        if (!allows(level, 'view')) return res.status(404).json({ error: 'Not found' });
        return res.json({ job: await jobResult(job, { withAudio: true, base: baseUrl(req) }) });
      }
      if (req.query.agentId && req.query.externalId) {
        const { agent } = await analyzerFor(user, String(req.query.agentId), 'view');
        if (!agent) return res.status(404).json({ error: 'Not found' });
        const [job] = await sql`select * from analyzer_jobs where agent_id = ${agent.id} and external_id = ${String(req.query.externalId).slice(0, 200)}`;
        if (!job) return res.status(404).json({ error: 'Nothing was sent to this analyzer with that externalId.' });
        return res.json({ job: await jobResult(job, { withAudio: true, base: baseUrl(req) }) });
      }
      if (req.query.agentId) {
        const { level, agent } = await analyzerFor(user, String(req.query.agentId), 'view');
        if (!agent) return res.status(404).json({ error: 'Not found' });
        const key = await keyInfo(agent.id);
        return res.json({
          endpoint: endpointOf(req, agent.id),
          key: key ? { prefix: key.prefix, createdAt: key.createdAt, lastUsedAt: key.lastUsedAt } : null,
          /* Shown to its editors: what checks that a callback came from 8Legs. */
          callbackSecret: key && allows(level, 'edit') ? callbackSecret(agent.id, key.hash) : null,
          settings: readAnalyzer(agent.data),
          jobs: await recentJobs(agent.id, Math.min(100, parseInt(req.query.limit, 10) || 30)),
          limits: { partBytes: PART_BYTES, maxBytes: MAX_AUDIO_BYTES, audioHours: AUDIO_HOURS, perMinute: RATE_PER_MINUTE, transcriptChars: LIMITS.transcriptChars },
          transcribers: Object.entries(TRANSCRIBERS).map(([id, t]) => ({ id, name: t.name, perMinuteUsd: t.perMin })),
          languages: LANGUAGES,
        });
      }
      return res.status(400).json({ error: 'agentId or job is required' });
    }
    if (req.method !== 'POST') return res.status(405).end();

    /* A part of a file: raw bytes, read before anything touches the body. */
    if (req.query.action === 'part') {
      const job = await jobRow(String(req.query.job || '').slice(0, 80));
      if (!job) return res.status(404).json({ error: 'Not found' });
      const { level } = await accessTo(user, 'agent', job.agent_id);
      if (!allows(level, 'edit')) return refuse(res, level, 'this analyzer');
      const bytes = await rawBody(req, PART_BYTES + 1024);
      return res.json(await putPart(job, Number(req.query.part), bytes));
    }

    const b = req.body && typeof req.body === 'object' ? req.body : {};
    const action = String(b.action || '');
    if (action === 'finish' || action === 'retry') {
      const job = await jobRow(String(b.job || '').slice(0, 80));
      if (!job) return res.status(404).json({ error: 'Not found' });
      const { level } = await accessTo(user, 'agent', job.agent_id);
      if (!allows(level, 'edit')) return refuse(res, level, 'this analyzer');
      const next = action === 'finish' ? await finishUpload(job) : await retryJob(job);
      start(next.id);
      return res.json({ job: shapeJob(next) });
    }

    const agentId = String(b.agentId || '');
    if (!agentId) return res.status(400).json({ error: 'agentId is required' });
    const { level, agent } = await analyzerFor(user, agentId, 'edit');
    if (!agent) return refuse(res, level, 'this analyzer');

    if (action === 'key') {
      const made = await setKey(agent.id, user.userId);
      const info = await keyInfo(agent.id);
      return res.json({ ...made, callbackSecret: callbackSecret(agent.id, info ? info.hash : ''), endpoint: endpointOf(req, agent.id) });
    }
    if (action === 'revoke') {
      await revokeKey(agent.id);
      return res.json({ ok: true });
    }
    if (action === 'send') {
      /* A person trying a recording: by the draft they are editing, unless they ask for the published version. */
      let branchId = null;
      if (b.published !== true) {
        const draft = await loadAgent({ agentId: agent.id, user, branch: 'draft' }).catch((err) => { if (err.code === 'NO_BRANCH') return null; throw err; });
        branchId = draft ? draft.branchId : null;
      }
      const { audioUrl, transcript, upload, externalId, metadata, occurredAt, language } = b;
      const { job, existing } = await createJob({ agent, by: user.userId, branchId, input: { audioUrl, transcript, upload, externalId, metadata, occurredAt, language } });
      if (existing) return res.json({ job: shapeJob(job), existing: true });
      if (job.status === 'queued') start(job.id);
      return res.json({
        job: shapeJob(job),
        ...(job.status === 'uploading' ? { upload: { partBytes: PART_BYTES, parts: Math.ceil(Number(job.size) / PART_BYTES) } } : {}),
      });
    }
    return res.status(400).json({ error: 'action is one of: key, revoke, send, part, finish, retry' });
  } catch (err) {
    if (err.code === '42P01' || err.code === '42703') {
      return res.status(503).json({ error: 'Recording analyzers are not switched on yet: the database update (migrations/062-recording-analyzer.sql) has not run.', code: 'ANALYZER_NOT_READY' });
    }
    if (err.code === 'READ_ONLY') return res.status(403).json({ error: err.message, code: err.code });
    if (err.status && err.status < 500) return res.status(err.status).json({ error: err.message, code: err.code, ...(err.missing ? { missing: err.missing } : {}) });
    throw err;
  }
}

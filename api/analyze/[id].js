import { sql } from '../_db.js';
import { logError } from '../_errorLog.js';
import {
  agentByKey, createJob, putPart, finishUpload, jobRow, jobResult, recentJobs, runJob, shapeJob,
  rawBody, baseUrl, PART_BYTES, KEY_PREFIX,
} from '../_analyzer.js';

/**
 * A recording analyzer's API: /api/analyze/<analyzer id>, opened with the
 * analyzer's key (`Authorization: Bearer 8la_…`, or `X-Api-Key: 8la_…`).
 * There is no session here, and the key opens this analyzer only.
 *
 *   POST   { audioUrl | transcript | upload, externalId?, metadata?, callbackUrl?, occurredAt?, language? }
 *          → 202 { job }   (200 with the first job when externalId was sent before)
 *          A link is fetched and transcribed; a transcript is analyzed as it is;
 *          `upload: { name, size }` waits for the file in parts:
 *   POST   ?job=<id>&part=<n>   the raw bytes of part n (0-based), every part but the
 *                               last exactly 2 MB; or JSON { data: <base64> }
 *   POST   ?job=<id>&finish=1   once every part is in → 202 { job }
 *   GET    ?job=<id>            → { job }  its state; once done, the transcript and the analysis
 *   GET    ?externalId=<id>     → { job }  the same, by your own id
 *   GET                         → { jobs } the latest 30
 *
 * The work starts at once and takes about a minute; a callbackUrl is sent
 * the result, signed (X-8Legs-Signature), or ask GET ?job= now and then.
 */
const MAX_JSON_BYTES = 1024 * 1024;

function keyOf(req) {
  const auth = String(req.headers.authorization || '');
  const m = auth.match(/^Bearer\s+(\S+)$/i);
  if (m) return m[1];
  const x = req.headers['x-api-key'];
  return typeof x === 'string' ? x.trim() : '';
}

async function jsonBody(req, max = MAX_JSON_BYTES) {
  const raw = await rawBody(req, max);
  if (!raw.length) return {};
  try { return JSON.parse(raw.toString('utf8')); }
  catch { throw Object.assign(new Error('The body is not JSON.'), { status: 400, code: 'BAD_JSON' }); }
}

async function later(work) {
  try {
    const { waitUntil } = await import('@vercel/functions');
    waitUntil(work);
  } catch { await work; }
}

const start = (id) => later(runJob(id).catch((err) => console.error('[analyze] job', id, err.message)));

function uploadSteps(req, agentId, job) {
  const base = `${baseUrl(req)}/api/analyze/${encodeURIComponent(agentId)}?job=${encodeURIComponent(job.id)}`;
  const count = Math.ceil(Number(job.size) / PART_BYTES);
  return { partBytes: PART_BYTES, parts: count, partUrl: `${base}&part={n}`, finishUrl: `${base}&finish=1` };
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  try {
    const agentId = String(req.query.id || '');
    const key = keyOf(req);
    const agent = await agentByKey(agentId, key);
    if (!agent) {
      return res.status(401).json({
        error: key && key.startsWith(KEY_PREFIX)
          ? 'This key does not open this analyzer. Make a key on the analyzer\'s API tab, and send it as Authorization: Bearer <key>.'
          : 'Send the analyzer\'s key: Authorization: Bearer 8la_… (or X-Api-Key). Make one on the analyzer\'s API tab.',
        code: 'UNAUTHORIZED',
      });
    }

    if (req.method === 'GET') {
      if (req.query.job) {
        const job = await jobRow(String(req.query.job).slice(0, 80), agent.id);
        if (!job) return res.status(404).json({ error: 'No such recording.', code: 'NOT_FOUND' });
        return res.json({ job: await jobResult(job, { base: baseUrl(req) }) });
      }
      if (req.query.externalId) {
        const [job] = await sql`select * from analyzer_jobs where agent_id = ${agent.id} and external_id = ${String(req.query.externalId).slice(0, 200)}`;
        if (!job) return res.status(404).json({ error: 'No recording was sent with this externalId.', code: 'NOT_FOUND' });
        return res.json({ job: await jobResult(job, { base: baseUrl(req) }) });
      }
      return res.json({ jobs: await recentJobs(agent.id, 30) });
    }

    if (req.method !== 'POST') return res.status(405).json({ error: 'GET or POST.' });

    if (req.query.job) {
      const job = await jobRow(String(req.query.job).slice(0, 80), agent.id);
      if (!job) return res.status(404).json({ error: 'No such recording.', code: 'NOT_FOUND' });
      if (req.query.part !== undefined) {
        const n = Number(req.query.part);
        const type = String(req.headers['content-type'] || '');
        let bytes;
        if (/json/i.test(type)) {
          /* A part as base64 is a third larger than the part. */
          const b = await jsonBody(req, Math.ceil(PART_BYTES / 3) * 4 + 4096);
          if (typeof b.data !== 'string') return res.status(400).json({ error: 'Send the part\'s bytes as the body, or JSON { data: "<base64>" }.' });
          bytes = Buffer.from(b.data, 'base64');
        } else {
          bytes = await rawBody(req, PART_BYTES + 1024);
        }
        return res.json(await putPart(job, n, bytes));
      }
      if (req.query.finish) {
        const done = await finishUpload(job);
        start(done.id);
        return res.status(202).json({ job: shapeJob(done) });
      }
      return res.status(400).json({ error: 'With ?job=, send &part=<n> (a part of the file) or &finish=1.' });
    }

    const body = await jsonBody(req);
    const { job, existing } = await createJob({ agent, by: 'api', input: body });
    if (existing) return res.status(200).json({ job: await jobResult(job, { base: baseUrl(req) }), existing: true });
    if (job.status === 'queued') start(job.id);
    return res.status(202).json({
      job: shapeJob(job),
      ...(job.status === 'uploading' ? { upload: uploadSteps(req, agent.id, job) } : {}),
    });
  } catch (err) {
    if (err.code === '42P01' || err.code === '42703') {
      return res.status(503).json({ error: 'Recording analyzers are not switched on yet.', code: 'ANALYZER_NOT_READY' });
    }
    if (err.status && err.status < 500) {
      return res.status(err.status).json({ error: err.message, code: err.code, ...(err.missing ? { missing: err.missing } : {}) });
    }
    await logError({ source: 'analyzer', message: `The analyzer API failed: ${String(err.message).slice(0, 300)}`, context: { agent: String(req.query.id || '').slice(0, 80) } }).catch(() => {});
    return res.status(500).json({ error: 'Something went wrong. Try again in a minute.' });
  }
}

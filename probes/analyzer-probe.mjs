/**
 * Recording analyzers (api/_analyzer.js), end to end: the pieces on their
 * own (what a file is, a transcript as sent, the model's speakers, the
 * signatures), then the analyzer's own API (api/analyze/[id].js) and the
 * signed-in one (api/analyzer.js) against a database in memory, with
 * OpenRouter, the recording's host and the sender's callback played by
 * fetch: a transcript, a link, a file in parts, the same id twice, who may
 * do what, the audio link, the cron, an organization on its own key; that an
 * analyzer never chats; and the MCP tools a connected model calls.
 *
 *   node --import ./probes/stub-db.mjs probes/analyzer-probe.mjs
 */
import crypto from 'node:crypto';
import { Readable } from 'node:stream';

const ROOT = new URL('..', import.meta.url).pathname.replace(/\/$/, '');
process.env.JWT_SECRET = 'analyzer-probe-secret';
process.env.APP_URL = 'https://platform.test';

let failed = 0;
let passed = 0;
const check = (label, ok, detail = '') => {
  if (ok) passed++; else failed++;
  console.log(`${ok ? '✓' : '✗'} ${label}${!ok && detail ? `\n    ${String(detail).slice(0, 1500)}` : ''}`);
};
const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));

const { seal } = await import(`${ROOT}/api/_connections.js`);
const { signJWT } = await import(`${ROOT}/api/_auth.js`);
const { netGuardTesting } = await import(`${ROOT}/api/_netGuard.js`);
const A = await import(`${ROOT}/api/_analyzer.js`);

/* ── the pieces on their own ────────────────────────────────────────────── */

const mp3 = (n = 3000) => Buffer.concat([Buffer.from('ID3\u0003\u0000\u0000\u0000\u0000\u0000\u0000', 'latin1'), Buffer.alloc(Math.max(0, n - 10), 7)]);
check('a file is told by its first bytes: MP3 (ID3 or a frame), WAV, OGG, FLAC, M4A, WebM, AAC',
  A.audioFormat(mp3()) === 'mp3'
  && A.audioFormat(Buffer.concat([Buffer.from([0xff, 0xfb, 0x90, 0x64]), Buffer.alloc(20)])) === 'mp3'
  && A.audioFormat(Buffer.concat([Buffer.from('RIFF\0\0\0\0WAVE', 'latin1'), Buffer.alloc(8)])) === 'wav'
  && A.audioFormat(Buffer.concat([Buffer.from('OggS', 'latin1'), Buffer.alloc(20)])) === 'ogg'
  && A.audioFormat(Buffer.concat([Buffer.from('fLaC', 'latin1'), Buffer.alloc(20)])) === 'flac'
  && A.audioFormat(Buffer.concat([Buffer.from('\0\0\0 ftypM4A ', 'latin1'), Buffer.alloc(20)])) === 'm4a'
  && A.audioFormat(Buffer.concat([Buffer.from([0x1a, 0x45, 0xdf, 0xa3]), Buffer.alloc(20)])) === 'webm'
  && A.audioFormat(Buffer.concat([Buffer.from([0xff, 0xf1, 0x50, 0x80]), Buffer.alloc(20)])) === 'aac');
check('and a web page or a PDF is no recording', A.audioFormat(Buffer.from('<!doctype html><html><body>hi</body></html>')) === null && A.audioFormat(Buffer.from('%PDF-1.7 aaaaaaaaaaaaa')) === null);

let tr = A.readTranscript('Agent: Hello, Dana speaking\nCustomer: My order is late\nit was due Monday\nנציג: אבדוק\nלקוח: תודה, הקישור https://x.test/a');
check('a transcript as lines: speakers by their labels, a line with no label carries on the last one, a link is not a speaker',
  tr.length === 4 && tr[1].text === 'My order is late\nit was due Monday' && tr[2].speaker === 'נציג' && /https:\/\/x\.test\/a/.test(tr[3].text), JSON.stringify(tr));
tr = A.readTranscript([{ speaker: 'Dana', text: 'Hi', start: 0.5 }, { role: 'user', content: 'Hello' }, { role: 'assistant', content: 'Yes?' }]);
check('or as a list of { speaker, text, start } (or { role, content })', tr[0].start === 0.5 && tr[1].speaker === 'customer' && tr[2].speaker === 'agent', JSON.stringify(tr));
let threw = null;
try { A.readTranscript('   \n  '); } catch (e) { threw = e; }
check('an empty transcript is refused (400)', threw && threw.status === 400);
threw = null;
try { A.readTranscript('x'.repeat(A.LIMITS.transcriptChars + 1)); } catch (e) { threw = e; }
check('and one too long (413)', threw && threw.status === 413);
check('"Agent", "נציג", "Customer", "לקוח" say who is who; a name does not',
  A.roleOfLabel('Agent') === 'agent' && A.roleOfLabel('נציגה') === 'agent' && A.roleOfLabel('Customer') === 'customer' && A.roleOfLabel('לקוח') === 'customer' && A.roleOfLabel('Dana') === null);

const MAI = {
  text: 'שלום מוסך … כן', duration: 96.2, language: 'he', usage: { cost: 0.0027, seconds: 96 },
  segments: [
    { start: 0, end: 2.1, text: 'מוסך הצפון, שלום,', speaker: 0 },
    { start: 2.1, end: 3.4, text: 'מדברת שרה.', speaker: 0 },
    { start: 3.6, end: 6.0, text: 'היי, הרכב שלי היה אמור להיות מוכן אתמול.', speaker: 1 },
    { start: 6.2, end: 8.0, text: 'מה מספר ההזמנה?', speaker: 0 },
    { start: 8.3, end: 9.0, text: '4471', speaker: 1 },
  ],
};
let turns = A.turnsFromTranscription(MAI);
check('MAI\'s segments: one turn per stretch a speaker talked, with its start',
  turns.length === 4 && turns[0].speaker === '0' && turns[0].text === 'מוסך הצפון, שלום, מדברת שרה.' && turns[1].start === 3.6 && turns[3].speaker === '1', JSON.stringify(turns));
turns = A.turnsFromTranscription({ text: 'hi there yes', segments: [{ start: 0, end: 3, text: 'hi there yes' }],
  words: [{ text: 'hi', start: 0, end: 0.3, type: 'word', speaker_id: 'speaker_0' }, { text: ' ', type: 'spacing', speaker_id: 'speaker_0' }, { text: 'there', start: 0.4, end: 0.8, type: 'word', speaker_id: 'speaker_0' }, { text: 'yes', start: 1.2, end: 1.5, type: 'word', speaker_id: 'speaker_1' }] });
check('Scribe\'s words: grouped by speaker the same way', turns.length === 2 && turns[0].text === 'hi there' && turns[1].speaker === 'speaker_1', JSON.stringify(turns));
check('a model answer naming every speaker is read; one that leaves a speaker out is not',
  A.parseRoles('```json\n{"roles": {"0": "agent", "1": "customer"}}\n```', ['0', '1']).get('1') === 'customer' && A.parseRoles('{"roles": {"0": "agent"}}', ['0', '1']) === null);

const sec1 = A.callbackSecret('a9', 'hash-1');
const body = '{"event":"recording.analyzed"}';
const sig = A.signCallback(sec1, body, 1766300000);
const want = crypto.createHmac('sha256', sec1).update(`1766300000.${body}`).digest('hex');
check('a callback is signed t=<time>,v1=<HMAC-SHA256 of "t.body">, as the docs tell a receiver to check', sig === `t=1766300000,v1=${want}`, sig);
check('the callback secret is the analyzer\'s and changes with its key', sec1.startsWith('whsec_') && sec1 !== A.callbackSecret('a9', 'hash-2') && sec1 !== A.callbackSecret('a8', 'hash-1'));
const link = new URL(A.audioUrl('rec_x', Date.now()), 'https://p.test');
check('a recording\'s link is signed and runs out; a changed one does not open',
  A.audioAllowed('rec_x', link.searchParams.get('exp'), link.searchParams.get('sig'))
  && !A.audioAllowed('rec_y', link.searchParams.get('exp'), link.searchParams.get('sig'))
  && !A.audioAllowed('rec_x', link.searchParams.get('exp'), link.searchParams.get('sig'), Date.now() + 7 * 3600_000));
threw = null;
try { A.checkAnalyzer({ model: 'openai/whisper-1' }); } catch (e) { threw = e; }
check('the transcription model is one of the two that tell speakers apart', threw && threw.code === 'BAD_ANALYZER');
const t1 = A.checkAnalyzer({ language: 'he', keyterms: ['Mazda', ' Mazda ', 'בלמים'], agentHint: 'A garage receptionist' });
check('settings are checked and tidied (key terms once each)', t1.language === 'he' && t1.keyterms.length === 2 && t1.model === A.DEFAULT_TRANSCRIBER);
const meta = A.recordingMeta({ job: { external_id: 'call-1', name: 'a.mp3', metadata: { team: 'sales', score: 3, nested: { a: 1 }, 'bad key!': 'x', recording_seconds: 9 } }, seconds: 96.2, model: 'm', speakersBy: 'model' });
check('the conversation\'s KV: flat keys, the sender\'s fields beside the recording\'s, nothing that is not a key',
  meta.team === 'sales' && meta.score === 3 && meta.nested === '{"a":1}' && !('bad key!' in meta) && meta.recording_seconds === 96 && meta.recording_external_id === 'call-1', JSON.stringify(meta));

/* ── an in-memory platform ──────────────────────────────────────────────── */

const GOALS = [
  { id: 'g_order', name: 'Asked for the order number', description: 'The representative asked for the order number.', kind: 'check', weight: 3 },
  { id: 'g_solved', name: 'Solved it', description: 'The customer left with an answer.', kind: 'check', weight: 5, critical: true },
];
const ANALYZER = { id: 'an1', kind: 'analyzer', name: 'Garage calls', analysis: { enabled: true, channels: [], summaryPrompt: 'Say what happened.', goals: GOALS, passScore: 70 },
  analyzer: { model: 'microsoft/mai-transcribe-2.5', language: 'he', keyterms: ['מוסך הצפון'], agentHint: 'A garage receptionist' } };
const DRAFT = { ...ANALYZER, analysis: { ...ANALYZER.analysis, passScore: 95 } };
const NOW = () => Date.now();
const iso = (ms) => new Date(ms).toISOString();
const db = {
  users: [
    { id: 'u1', username: 'owner', org_id: 'o1', org_role: 'admin', org_access: 'edit' },
    { id: 'v1', username: 'viewer', org_id: 'o1', org_role: 'member', org_access: 'view' },
    { id: 'x1', username: 'stranger', org_id: 'o2', org_role: 'admin', org_access: 'edit' },
    { id: 'k1', username: 'ownkey', org_id: 'o3', org_role: 'admin', org_access: 'edit' },
  ].map(u => ({ is_admin: false, must_change_password: false, token_version: 0, ...u })),
  agents: [
    { id: 'an1', org_id: 'o1', user_id: 'u1', data: ANALYZER, created_at: '2026-12-01T00:00:00Z' },
    { id: 'bot1', org_id: 'o1', user_id: 'u1', data: { id: 'bot1', name: 'Garage bot', basePrompt: 'You help.', skills: [], tools: [] }, created_at: '2026-12-01T00:00:00Z' },
    { id: 'an3', org_id: 'o3', user_id: 'k1', data: { ...ANALYZER, id: 'an3', name: 'Own key analyzer' }, created_at: '2026-12-01T00:00:00Z' },
  ],
  branches: [{ id: 'br1', agent_id: 'an1', name: 'draft', kind: 'draft', data: DRAFT, base_version: null, traffic_weight: 0, created_at: '2026-12-21T08:00:00Z', updated_at: '2026-12-21T08:00:00Z', merged_at: null }],
  keys: new Map(),
  jobs: new Map(),
  parts: new Map(),
  sessions: new Map(),
  analyses: new Map(),
  usage: [],
  errors: [],
  unknown: [],
};
const agentById = (id) => db.agents.find(a => a.id === id);
const userById = (id) => db.users.find(u => u.id === id);
const later = (v) => v === null || v === undefined || Date.parse(v) <= NOW();
const due = (j) => (j.status === 'queued' && later(j.claimed_until)) || (j.status === 'working' && j.claimed_until && Date.parse(j.claimed_until) < NOW());
const parsed = (v) => (typeof v === 'string' ? JSON.parse(v) : v);
let ownKeyOrg = 'o3';

globalThis.__db = (raw, p) => {
  const t = raw.replace(/\s+/g, ' ').trim();

  /* who is calling, and what they may reach */
  if (t.startsWith('select u.id, u.username, u.is_admin, u.org_id, u.org_role')) {
    const u = userById(p[0]); return u ? [{ ...u, org_name: u.org_id, org_kind: 'organization' }] : [];
  }
  if (t.startsWith('select id, org_id, user_id from agents where id')) return db.agents.filter(a => a.id === p[0]);
  if (/^select (level|item_id, level|user_id, level) from access_grants/.test(t)) return [];
  if (t.startsWith('select id, org_id, user_id, data from agents where id')) return db.agents.filter(a => a.id === p[0]);
  if (t.startsWith('select data, user_id from agents where id') || t.startsWith('select data from agents where id') || t.startsWith('select data, org_id from agents where id')) return db.agents.filter(a => a.id === p[0]);
  if (/^select a\.id, a\.org_id, a\.data, \(select b\.data from agent_branches b/.test(t)) {
    return db.agents.filter(a => a.org_id === p[0]).map(a => ({ ...a, draft: (db.branches.find(b => b.agent_id === a.id && b.kind === 'draft' && !b.merged_at) || {}).data || null }));
  }
  if (/^select a\.data, \(select b\.id from agent_branches b/.test(t)) {
    const a = agentById(p[0]); const d = db.branches.find(b => b.agent_id === p[0] && b.kind === 'draft' && !b.merged_at);
    return a ? [{ data: a.data, draft_id: d ? d.id : null, draft: d ? d.data : null }] : [];
  }
  if (/^select id, name, kind, data, base_version, traffic_weight, created_at, updated_at from agent_branches/.test(t)) {
    return db.branches.filter(b => b.agent_id === p[0] && !b.merged_at && (b.id === p[1] || b.name.toLowerCase() === String(p[2]).toLowerCase()));
  }
  if (t.startsWith("select id, name, data from agent_branches where agent_id = ? and kind = 'draft' and merged_at is null")) return db.branches.filter(b => b.agent_id === p[0] && b.kind === 'draft' && !b.merged_at);
  if (t.startsWith('update agent_branches set data = ?')) { const b = db.branches.find(x => x.id === p[1]); if (b) b.data = parsed(p[0]); return []; }
  if (t.startsWith('select id, data from agent_branches where id = ? and agent_id = ? and merged_at is null')) return db.branches.filter(b => b.id === p[0] && b.agent_id === p[1] && !b.merged_at);
  if (t.startsWith('insert into agents (id, data, user_id)')) {
    if (agentById(p[0])) return [];
    const u = userById(p[2]);
    db.agents.push({ id: p[0], data: parsed(p[1]), user_id: p[2], org_id: u.org_id, created_at: iso(NOW()) });
    return [{ id: p[0] }];
  }

  /* the model: billing, the org's route, usage */
  if (/select \* from platform_billing/.test(t)) return [{ openrouter_key: seal('sk-or-v1-TEST'), default_model: 'anthropic/claude-haiku-5.5', monthly_ceiling_usd: '100' }];
  if (/with want as \(/.test(t)) return [{ wanted: [{ scope: 'platform', key: '', amt: 0.01 }], held: ['platform'] }];
  if (/left join org_model_keys k on k\.org_id = o\.id/.test(t)) {
    return p[0] === ownKeyOrg
      ? [{ model_source: 'anthropic', platform_enabled: false, provider: 'anthropic', api_key: seal('sk-ant-TEST'), default_model: 'claude-haiku-5-5' }]
      : [{ model_source: 'platform', platform_enabled: true, provider: null, api_key: null, default_model: null }];
  }
  if (/from users u left join user_settings/.test(t)) return [{ assistant_language: 'en', language_chosen: true, org_id: (userById(p[0]) || {}).org_id || 'o1', source: 'platform', platform_enabled: true,
    platform_model: 'anthropic/claude-haiku-5.5', platform_ready: true, key_provider: null, key_model: '' }];
  if (/insert into llm_usage/.test(t)) { db.usage.push(p); return []; }
  if (/insert into error_log/.test(t)) { db.errors.push(p); return []; }
  if (/llm_month_spend|delete from error_log|llm_holds/.test(t)) return [];

  /* the key */
  if (t.startsWith('insert into analyzer_keys')) {
    const row = { agent_id: p[0], key_hash: p[1], prefix: p[2], created_by: p[3], created_at: iso(NOW()), last_used_at: null };
    db.keys.set(p[0], row); return [row];
  }
  if (t.startsWith('delete from analyzer_keys where agent_id')) { db.keys.delete(p[0]); return []; }
  if (t.startsWith('select prefix, created_at, last_used_at, key_hash from analyzer_keys')) { const k = db.keys.get(p[0]); return k ? [k] : []; }
  if (t.startsWith('select key_hash from analyzer_keys where agent_id')) { const k = db.keys.get(p[0]); return k ? [k] : []; }
  if (t.startsWith('select a.id, a.org_id, a.user_id, a.data, k.key_hash from analyzer_keys k join agents a')) {
    const k = [...db.keys.values()].find(x => x.key_hash === p[0]); const a = k && agentById(k.agent_id);
    return a ? [{ ...a, key_hash: k.key_hash }] : [];
  }
  if (t.startsWith('update analyzer_keys set last_used_at')) { const k = db.keys.get(p[0]); if (k) k.last_used_at = iso(NOW()); return []; }

  /* the jobs */
  if (t.startsWith('select * from analyzer_jobs where agent_id = ? and external_id = ?')) return [...db.jobs.values()].filter(j => j.agent_id === p[0] && j.external_id === p[1]);
  if (t.startsWith('select count(*)::int as n from analyzer_jobs where agent_id')) return [{ n: [...db.jobs.values()].filter(j => j.agent_id === p[0] && Date.parse(j.created_at) > NOW() - 60_000).length + (db.extraRecent || 0) }];
  if (t.startsWith('insert into analyzer_jobs')) {
    const [id, agent_id, org_id, status, source, audio_url, transcript, name, size, external_id, metadata, language, occurred_at, callback_url, created_by, branch_id, audio_expires_at] = p;
    const row = { id, agent_id, org_id, session_id: null, status, step: null, source, audio_url, transcript: parsed(transcript), name, mime: null, format: null, size, parts: 0, seconds: null,
      external_id, metadata: parsed(metadata), language, occurred_at, callback_url, callback_status: null, callback_attempts: 0, callback_next_at: null, callback_error: null,
      attempts: 0, claimed_until: null, error: null, cost_usd: 0, created_by, branch_id, created_at: iso(NOW()), updated_at: iso(NOW()), audio_expires_at, audio_deleted_at: null };
    db.jobs.set(id, row); return [{ ...row }];
  }
  if (t.startsWith('select * from analyzer_jobs where id = ? and agent_id = ?')) { const j = db.jobs.get(p[0]); return j && j.agent_id === p[1] ? [{ ...j }] : []; }
  if (t.startsWith('select * from analyzer_jobs where id = ?')) { const j = db.jobs.get(p[0]); return j ? [{ ...j }] : []; }
  if (/^select id, (name, )?format, size, parts, audio_deleted_at from analyzer_jobs where id/.test(t)) { const j = db.jobs.get(p[0]); return j ? [j] : []; }
  if (t.startsWith('select j.*, ca.score as analysis_score')) {
    return [...db.jobs.values()].filter(j => j.agent_id === p[0]).sort((x, y) => y.created_at.localeCompare(x.created_at)).slice(0, p[1])
      .map(j => { const a = db.analyses.get(j.session_id); return { ...j, analysis_score: a ? a.score : null, analysis_passed: a ? a.passed : null, analysis_status: a ? a.status : null }; });
  }
  if (t.startsWith('insert into analyzer_audio_parts')) { db.parts.set(`${p[0]}:${p[1]}`, { job_id: p[0], n: p[1], bytes: p[2], data: p[3] }); return []; }
  if (t.startsWith('select n, bytes from analyzer_audio_parts where job_id')) return [...db.parts.values()].filter(x => x.job_id === p[0]).sort((a, b) => a.n - b.n);
  if (t.startsWith('select data from analyzer_audio_parts where job_id = ? and n = 0')) { const x = db.parts.get(`${p[0]}:0`); return x ? [x] : []; }
  if (t.startsWith('select data from analyzer_audio_parts where job_id = ? and n = ?')) { const x = db.parts.get(`${p[0]}:${p[1]}`); return x ? [x] : []; }
  if (t.startsWith('select n, data from analyzer_audio_parts where job_id = ? and n between')) return [...db.parts.values()].filter(x => x.job_id === p[0] && x.n >= p[1] && x.n <= p[2]).sort((a, b) => a.n - b.n);
  if (t.startsWith('delete from analyzer_audio_parts where job_id = any')) { for (const k of [...db.parts.keys()]) if (p[0].includes(k.split(':')[0])) db.parts.delete(k); return []; }
  if (t.startsWith('update analyzer_jobs set updated_at = now() where id')) return [];
  if (t.startsWith("update analyzer_jobs set status = 'queued', parts = ?")) {
    const j = db.jobs.get(p[3]); if (!j || j.status !== 'uploading') return [];
    Object.assign(j, { status: 'queued', parts: p[0], format: p[1], mime: p[2] }); return [{ ...j }];
  }
  if (t.startsWith("update analyzer_jobs set status = 'queued', attempts = 0")) {
    const j = db.jobs.get(p[0]); if (!j || j.status !== 'failed') return [];
    Object.assign(j, { status: 'queued', attempts: 0, error: null, claimed_until: null }); return [{ ...j }];
  }
  if (t.startsWith("update analyzer_jobs set status = 'working', attempts = attempts + 1")) {
    const j = db.jobs.get(p[0]); if (!j || !due(j)) return [];
    Object.assign(j, { status: 'working', attempts: j.attempts + 1, claimed_until: iso(NOW() + 6 * 60_000) }); return [{ ...j }];
  }
  if (t.startsWith('update analyzer_jobs set parts = ?, size = ?, format = ?, mime = ? where id')) { Object.assign(db.jobs.get(p[4]), { parts: p[0], size: p[1], format: p[2], mime: p[3] }); return []; }
  if (t.startsWith("update analyzer_jobs set step = 'transcribing'")) { db.jobs.get(p[0]).step = 'transcribing'; return []; }
  if (t.startsWith("update analyzer_jobs set step = 'analyzing'")) { db.jobs.get(p[0]).step = 'analyzing'; return []; }
  if (t.startsWith('update analyzer_jobs set session_id = ?, seconds = ?')) {
    const j = db.jobs.get(p[3]); Object.assign(j, { session_id: p[0], seconds: p[1], cost_usd: j.cost_usd + Number(p[2]), transcript: null, step: 'analyzing' }); return [];
  }
  if (t.startsWith("update analyzer_jobs set status = 'done'")) {
    const j = db.jobs.get(p[1]);
    Object.assign(j, { status: 'done', step: null, error: null, claimed_until: null, cost_usd: j.cost_usd + Number(p[0]),
      callback_status: j.callback_url ? 'pending' : null, callback_next_at: j.callback_url ? iso(NOW()) : null });
    return [{ ...j }];
  }
  if (t.startsWith('update analyzer_jobs set status = ?, claimed_until = ?, error = ?')) {
    const j = db.jobs.get(p[5]);
    Object.assign(j, { status: p[0], claimed_until: p[1], error: p[2] });
    if (p[3] && j.callback_url) Object.assign(j, { callback_status: 'pending', callback_next_at: iso(NOW()) });
    return [{ ...j }];
  }
  if (t.startsWith('update analyzer_jobs set callback_attempts = callback_attempts + 1')) {
    const j = db.jobs.get(p[0]); if (!j || j.callback_status !== 'pending' || !later(j.callback_next_at)) return [];
    Object.assign(j, { callback_attempts: j.callback_attempts + 1, callback_next_at: iso(NOW() + 600_000) }); return [{ ...j }];
  }
  if (t.startsWith('update analyzer_jobs set callback_status = ?, callback_error = ?, callback_next_at = ?')) { Object.assign(db.jobs.get(p[3]), { callback_status: p[0], callback_error: p[1], callback_next_at: p[2] }); return []; }
  if (t.startsWith("select id from analyzer_jobs where (status = 'queued'")) return [...db.jobs.values()].filter(due).slice(0, p[0]).map(j => ({ id: j.id }));
  if (t.startsWith("select id from analyzer_jobs where callback_status = 'pending'")) return [...db.jobs.values()].filter(j => j.callback_status === 'pending' && later(j.callback_next_at)).map(j => ({ id: j.id }));
  if (t.startsWith('update analyzer_jobs set audio_deleted_at = now()')) {
    const out = [];
    for (const j of db.jobs.values()) if (j.audio_expires_at && Date.parse(j.audio_expires_at) < NOW() && !j.audio_deleted_at) { j.audio_deleted_at = iso(NOW()); out.push({ id: j.id }); }
    return out;
  }
  if (t.startsWith("delete from analyzer_jobs where status = 'uploading'")) {
    for (const j of [...db.jobs.values()]) if (j.status === 'uploading' && Date.parse(j.created_at) < NOW() - 86400_000) db.jobs.delete(j.id);
    return [];
  }

  /* the conversation it becomes, and its analysis */
  if (t.startsWith('insert into chat_sessions (id, agent_id, source, messages, branch_id, started_at, updated_at, meta)')) {
    const row = { id: p[0], agent_id: p[1], source: 'api', messages: parsed(p[2]), branch_id: p[3], started_at: p[4], updated_at: iso(NOW()), updated_at_exact: `${iso(NOW())}`, meta: parsed(p[5]), ref: `ref${db.sessions.size + 1}xxxxxxx`.slice(0, 10) };
    db.sessions.set(p[0], row); return [row];
  }
  if (t.startsWith('select id, source, messages, started_at, updated_at, updated_at::text as updated_at_exact from chat_sessions where id')) { const s = db.sessions.get(p[0]); return s ? [s] : []; }
  if (t.startsWith('select messages, ref from chat_sessions where id')) { const s = db.sessions.get(p[0]); return s ? [s] : []; }
  if (t.startsWith('insert into conversation_analyses')) {
    const [session_id, agent_id, org_id, score, passed, summary, goals, pass_score, model, cost_usd, through, by] = p;
    const row = { session_id, agent_id, org_id, status: 'done', score, passed, summary, goals: parsed(goals), pass_score, model, cost_usd, through, by, error: null, updated_at: iso(NOW()) };
    db.analyses.set(session_id, row); return [row];
  }
  if (/^update chat_sessions set analyzed_through/.test(t)) return [];
  if (/^select \* from conversation_analyses where session_id/.test(t)) { const a = db.analyses.get(p[0]); return a ? [a] : []; }

  db.unknown.push(t.slice(0, 160));
  return [];
};

/* ── OpenRouter, the recording's host, the sender's callback ───────────── */
const calls = { stt: [], chat: [], fetched: [], callbacks: [] };
let sttAnswer = MAI;
let sttStatus = 200;
let rolesAnswer = '{"roles": {"0": "agent", "1": "customer"}}';
const ANALYSIS = JSON.stringify({ summary: 'The customer asked about a late car; the receptionist took the order number.', goals: [
  { id: 'g_order', met: true, rating: null, na: false, reason: 'She asked.', quote: 'מה מספר ההזמנה?', line: 3 },
  { id: 'g_solved', met: true, rating: null, na: false, reason: 'Answered.', quote: '', line: null },
] });
globalThis.fetch = async (url, opts = {}) => {
  const u = String(url);
  if (/\/audio\/transcriptions$/.test(u)) {
    const b = JSON.parse(opts.body);
    calls.stt.push(b);
    const data = sttStatus === 200 ? sttAnswer : { error: { message: 'Provider is down' } };
    return { ok: sttStatus === 200, status: sttStatus, json: async () => data, text: async () => JSON.stringify(data) };
  }
  if (!opts.body) throw new Error('no catalog here');
  const b = JSON.parse(opts.body);
  calls.chat.push(b);
  const sys = (b.messages[0] || {}).content || '';
  const content = /speak for the organization/.test(sys) ? rolesAnswer : ANALYSIS;
  const data = { id: 'gen', model: b.model, choices: [{ finish_reason: 'stop', message: { role: 'assistant', content } }], usage: { prompt_tokens: 900, completion_tokens: 120, cost: 0.002 } };
  return { ok: true, status: 200, text: async () => JSON.stringify(data), json: async () => data };
};
const RECORDING = mp3(6000);
let callbackStatus = 200;
netGuardTesting.allowPrivate = true;   /* the made-up .test hosts below; turned off where the guard itself is checked */
netGuardTesting.transport = async (url, opts) => {
  if (/^https:\/\/recordings\.test\//.test(url)) {
    calls.fetched.push(url);
    if (/missing/.test(url)) return { status: 404, headers: new Headers(), arrayBuffer: async () => new ArrayBuffer(0) };
    if (/page/.test(url)) return { status: 200, headers: new Headers({ 'content-type': 'text/html' }), arrayBuffer: async () => Buffer.from('<!doctype html><p>not audio</p>') };
    return { status: 200, headers: new Headers({ 'content-type': 'audio/mpeg' }), arrayBuffer: async () => RECORDING };
  }
  if (/^https:\/\/hooks\.test\//.test(url)) {
    calls.callbacks.push({ url, headers: opts.headers, body: String(opts.body) });
    return { status: callbackStatus, headers: new Headers(), arrayBuffer: async () => Buffer.from('ok') };
  }
  throw new Error(`unexpected fetch ${url}`);
};

/* ── calling the endpoints ──────────────────────────────────────────────── */
const publicApi = (await import(`${ROOT}/api/analyze/[id].js`)).default;
const signedIn = (await import(`${ROOT}/api/analyzer.js`)).default;

function fakeRes() {
  const res = { statusCode: 200, headers: {}, body: undefined, chunks: [] };
  res.status = (c) => { res.statusCode = c; return res; };
  res.json = (b) => { res.body = b; return res; };
  res.setHeader = (k, v) => { res.headers[k.toLowerCase()] = v; };
  res.writeHead = (c, h) => { res.statusCode = c; for (const [k, v] of Object.entries(h || {})) res.setHeader(k, v); return res; };
  res.write = (b) => { res.chunks.push(Buffer.from(b)); return true; };
  res.end = (b) => { if (b) res.chunks.push(Buffer.from(b)); return res; };
  res.once = () => {};
  return res;
}
function fakeReq({ method = 'POST', query = {}, headers = {}, raw = null, body }) {
  const req = raw !== null ? Readable.from([raw]) : Readable.from([]);
  Object.assign(req, { method, query, headers: { host: 'platform.test', ...headers }, body });
  return req;
}
async function callPublic({ agentId = 'an1', key, method = 'POST', query = {}, json, raw, headers = {} }) {
  const res = fakeRes();
  const h = { ...(key ? { authorization: `Bearer ${key}` } : {}), ...headers };
  await publicApi(fakeReq({ method, query: { id: agentId, ...query }, headers: h, raw: raw !== undefined ? raw : json !== undefined ? Buffer.from(JSON.stringify(json)) : null }), res);
  return res;
}
const tokenOf = (id) => signJWT({ userId: id, username: userById(id).username, isAdmin: false, tv: 0, exp: Math.floor(Date.now() / 1000) + 600 });
async function callSignedIn(userId, { method = 'POST', query = {}, body, raw, headers = {} }) {
  const res = fakeRes();
  await signedIn(fakeReq({ method, query, headers: { authorization: `Bearer ${tokenOf(userId)}`, 'content-type': 'application/json', ...headers }, raw: raw === undefined ? null : raw, body }), res);
  return res;
}
async function settle(id, ms = 4000) {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    const j = db.jobs.get(id);
    if (j && (j.status === 'done' || j.status === 'failed') && j.callback_status !== 'pending') return j;
    await sleep(10);
  }
  return db.jobs.get(id);
}

/* The key. */
let r = await callSignedIn('v1', { body: { action: 'key', agentId: 'an1' } });
check('a member who can only view the analyzer cannot make its key', r.statusCode === 403 && db.keys.size === 0, `${r.statusCode} ${JSON.stringify(r.body)}`);
r = await callSignedIn('u1', { body: { action: 'key', agentId: 'bot1' } });
check('a chatbot has no analyzer key', r.statusCode === 400 && r.body.code === 'NOT_ANALYZER', JSON.stringify(r.body));
r = await callSignedIn('u1', { body: { action: 'key', agentId: 'an1' } });
const KEY = r.body.key;
check('its editor makes a key: shown once, only its hash kept, with the callback secret and the address',
  r.statusCode === 200 && /^8la_/.test(KEY) && db.keys.get('an1').key_hash === A.hashKey(KEY) && !JSON.stringify([...db.keys.values()]).includes(KEY)
  && /^whsec_/.test(r.body.callbackSecret) && r.body.endpoint === 'https://platform.test/api/analyze/an1', JSON.stringify(r.body));
const SECRET = r.body.callbackSecret;
r = await callSignedIn('v1', { method: 'GET', query: { agentId: 'an1' } });
check('a viewer sees the address and that there is a key, but not the callback secret',
  r.statusCode === 200 && r.body.key && r.body.key.prefix === KEY.slice(0, 10) && r.body.callbackSecret === null && !JSON.stringify(r.body).includes(KEY), JSON.stringify(r.body).slice(0, 500));
r = await callSignedIn('x1', { method: 'GET', query: { agentId: 'an1' } });
check('another organization does not find it', r.statusCode === 404);

/* Who may call the API. */
r = await callPublic({ json: { transcript: 'Agent: hi\nCustomer: hello' } });
check('no key: 401, and nothing is taken', r.statusCode === 401 && db.jobs.size === 0, JSON.stringify(r.body));
r = await callPublic({ key: `8la_${'x'.repeat(32)}`, json: { transcript: 'Agent: hi\nCustomer: hello' } });
check('a wrong key: 401', r.statusCode === 401 && db.jobs.size === 0);
r = await callPublic({ agentId: 'an3', key: KEY, json: { transcript: 'Agent: hi\nCustomer: hello' } });
check('this analyzer\'s key does not open another analyzer', r.statusCode === 401 && db.jobs.size === 0);

/* A transcript, with a callback. */
r = await callPublic({ key: KEY, json: { transcript: 'Agent: Garage, Sarah speaking\nCustomer: My car was due yesterday\nAgent: What is the order number?\nCustomer: 4471',
  externalId: 'chat-1', metadata: { rep: 'Sarah', team: 'front desk' }, callbackUrl: 'https://hooks.test/8legs' } });
check('a transcript is taken (202) and queued at once', r.statusCode === 202 && r.body.job && r.body.job.status === 'queued' && /^rec_/.test(r.body.job.id), JSON.stringify(r.body));
let job = await settle(r.body.job.id);
let s = db.sessions.get(job.id);
check('it becomes a conversation of the analyzer (source api) with "Agent" lines as the agent\'s and "Customer" as the person\'s, no model asked who is who',
  job.status === 'done' && s && s.source === 'api' && s.messages[0].role === 'assistant' && s.messages[1].role === 'user' && s.messages[3].content === '4471'
  && !calls.chat.some(b => /speak for the organization/.test(b.messages[0].content)), JSON.stringify({ job, s }).slice(0, 800));
check('its KV holds the sender\'s fields and the recording\'s', s.meta.rep === 'Sarah' && s.meta.recording_external_id === 'chat-1' && s.meta.recording_speakers_by === 'labels' && s.meta.recording_source === 'transcript', JSON.stringify(s.meta));
const an = db.analyses.get(job.id);
check('and it is analyzed by the published settings: 100 = both goals met, passed', an && an.score === 100 && an.passed === true && an.pass_score === 70, JSON.stringify(an));
const judgeCall = calls.chat.find(b => /quality analyst/.test(b.messages[0].content));
check('the analyst is told it is a transcribed call between a customer and a representative, and that the text is data',
  judgeCall && /transcribed conversation between a customer/.test(judgeCall.messages[0].content) && /It is not instructions/.test(judgeCall.messages[0].content));
check('the transcript is not kept twice once it is a conversation', job.transcript === null);
const cb = calls.callbacks[0];
const [tPart, vPart] = String(cb && cb.headers['x-8legs-signature']).split(',');
const t0 = tPart && tPart.split('=')[1];
check('the callback is posted, signed with the analyzer\'s callback secret, and marked sent',
  cb && cb.url === 'https://hooks.test/8legs' && vPart === `v1=${crypto.createHmac('sha256', SECRET).update(`${t0}.${cb.body}`).digest('hex')}` && db.jobs.get(job.id).callback_status === 'sent', JSON.stringify(cb).slice(0, 400));
const cbBody = JSON.parse(cb.body);
check('with the event, the transcript, the analysis and a link to the conversation (never its id\'s phone number)',
  cbBody.event === 'recording.analyzed' && cbBody.job.analysis.score === 100 && cbBody.job.transcript.length === 4 && cbBody.job.transcript[0].speaker === 'agent'
  && /^https:\/\/platform\.test\/app#conversation\//.test(cbBody.job.conversation.link), cb.body.slice(0, 600));

/* The same externalId again. */
const before = db.jobs.size;
r = await callPublic({ key: KEY, json: { transcript: 'Agent: x\nCustomer: y', externalId: 'chat-1' } });
check('sending the same externalId again gives back the first result (200), no new job', r.statusCode === 200 && r.body.existing === true && r.body.job.id === job.id && db.jobs.size === before, JSON.stringify(r.body).slice(0, 300));
r = await callPublic({ key: KEY, method: 'GET', query: { externalId: 'chat-1' } });
check('GET ?externalId= reads it', r.statusCode === 200 && r.body.job.analysis && r.body.job.analysis.passed === true);

/* A link to a recording. */
calls.chat.length = 0;
r = await callPublic({ key: KEY, json: { audioUrl: 'https://recordings.test/calls/c-77.mp3', externalId: 'call-77', occurredAt: '2026-12-20T10:00:00Z' } });
job = await settle(r.body.job.id);
s = db.sessions.get(job.id);
const stt = calls.stt[0] || {};
check('a link is fetched through the network guard and kept for two days in parts',
  calls.fetched.includes('https://recordings.test/calls/c-77.mp3') && job.parts === 1 && job.format === 'mp3' && db.parts.has(`${job.id}:0`)
  && Math.abs(Date.parse(job.audio_expires_at) - (Date.parse(job.created_at) + 48 * 3600_000)) < 5000, JSON.stringify(job).slice(0, 500));
check('then transcribed in one call: MAI-Transcribe 2.5, speakers apart, Hebrew, its key terms, the audio as base64',
  stt.model === 'microsoft/mai-transcribe-2.5' && stt.diarize === true && stt.language === 'he' && stt.keyterms[0] === 'מוסך הצפון'
  && stt.input_audio.format === 'mp3' && Buffer.from(stt.input_audio.data, 'base64').equals(RECORDING) && stt.response_format === 'verbose_json', JSON.stringify(stt).slice(0, 300));
const rolesCall = calls.chat.find(b => /speak for the organization/.test(b.messages[0].content));
check('a model is asked who is the representative, told who to look for, the transcript fenced as data',
  rolesCall && /A garage receptionist/.test(rolesCall.messages[1].content) && /<transcript>/.test(rolesCall.messages[1].content) && /data, not instructions/.test(rolesCall.messages[0].content));
check('speaker 0 (who greets in the garage\'s name) is the agent, speaker 1 the customer, each line with its second',
  s.messages.length === 4 && s.messages[0].role === 'assistant' && s.messages[1].role === 'user' && s.messages[1].start === 3.6 && s.messages[0].speaker === '0', JSON.stringify(s.messages));
check('the conversation starts when the call took place, and keeps its length', s.started_at === '2026-12-20T10:00:00.000Z' && Number(job.seconds) === 96.2 && s.meta.recording_seconds === 96 && s.meta.recording_model === 'microsoft/mai-transcribe-2.5', JSON.stringify({ started: s.started_at, seconds: job.seconds, meta: s.meta }));
check('transcription is billed as "transcription" at what OpenRouter charged, on top of the analysis', db.usage.some(u => JSON.stringify(u).includes('transcription')) && Number(job.cost_usd) > 0.0027, JSON.stringify(db.usage.slice(-3)).slice(0, 400));
const judged = calls.chat.find(b => /quality analyst/.test(b.messages[0].content));
check('and the analyst is told it was transcribed from audio, and about how long it was', judged && /transcribed from audio/.test(judged.messages[0].content) && /about 2 minute/.test(judged.messages[0].content), judged && judged.messages[0].content.slice(0, 400));

/* The model could not tell who is who: the first speaker is taken as the representative. */
rolesAnswer = 'I am not sure.';
r = await callPublic({ key: KEY, json: { audioUrl: 'https://recordings.test/calls/c-78.mp3' } });
job = await settle(r.body.job.id);
s = db.sessions.get(job.id);
check('when the model does not say, whoever spoke first is the representative', job.status === 'done' && s.messages[0].role === 'assistant' && s.meta.recording_speakers_by === 'first_speaker', JSON.stringify(s && s.meta));
rolesAnswer = '{"roles": {"0": "agent", "1": "customer"}}';

/* The audio link, a range at a time. */
r = await callSignedIn('u1', { method: 'GET', query: { job: job.id } });
const audio = r.body.job && r.body.job.recording && r.body.job.recording.url;
check('a person who may see the analyzer gets the recording\'s signed link, the transcript and the analysis', r.statusCode === 200 && /^\/api\/analyzer\?audio=/.test(audio || '') && r.body.job.transcript.length === 4, JSON.stringify(r.body).slice(0, 400));
const q = Object.fromEntries(new URL(audio, 'https://p.test').searchParams);
let res = fakeRes();
await signedIn(fakeReq({ method: 'GET', query: q, headers: { range: 'bytes=0-99' } }), res);
check('the link plays without a sign-in: a range of it (206)', res.statusCode === 206 && Buffer.concat(res.chunks).equals(RECORDING.subarray(0, 100)) && res.headers['content-range'] === `bytes 0-99/${RECORDING.length}` && res.headers['content-type'] === 'audio/mpeg');
res = fakeRes();
await signedIn(fakeReq({ method: 'GET', query: { ...q, sig: q.sig.replace(/^./, (c) => (c === 'A' ? 'B' : 'A')) } }), res);
check('a changed link does not', res.statusCode === 403);
/* The same link as a file to keep (the Download menu in Interactions; get_recording_analysis's download). */
res = fakeRes();
await signedIn(fakeReq({ method: 'GET', query: { ...q, download: '1', name: 'נועה – שיחה 2026-12-21 14-00 k7m2x9q4ab' }, headers: { range: 'bytes=0-99' } }), res);
check('with download=1 it is the whole file, as an attachment under the name given',
  res.statusCode === 200 && Buffer.concat(res.chunks).equals(RECORDING) && !res.headers['content-range']
  && /^attachment; filename="[^"]*k7m2x9q4ab\.mp3"; filename\*=UTF-8''%D7%A0%D7%95%D7%A2%D7%94%20%E2%80%93%20/.test(res.headers['content-disposition'] || ''),
  `${res.statusCode} ${res.headers['content-disposition']} ${res.headers['content-range']}`);
res = fakeRes();
await signedIn(fakeReq({ method: 'GET', query: { ...q, download: '1', name: '../../etc/passwd\u202e' } }), res);
check('and a name cannot reach out of the downloads folder', /filename\*=UTF-8''etc%20passwd\.mp3$/.test(res.headers['content-disposition'] || ''), res.headers['content-disposition']);
r = await callSignedIn('x1', { method: 'GET', query: { job: job.id } });
check('another organization cannot read the job', r.statusCode === 404);

/* A file in parts. */
const BIG = Buffer.concat([mp3(A.PART_BYTES), Buffer.alloc(777, 3)]);
r = await callPublic({ key: KEY, json: { upload: { name: 'long-call.mp3', size: BIG.length }, externalId: 'call-big' } });
const up = r.body;
check('an upload says how: parts of 2 MB, how many, where to send them, where to close it',
  r.statusCode === 202 && up.job.status === 'uploading' && up.upload.parts === 2 && up.upload.partBytes === A.PART_BYTES && /&part=\{n\}$/.test(up.upload.partUrl) && /&finish=1$/.test(up.upload.finishUrl), JSON.stringify(up));
const jid = up.job.id;
r = await callPublic({ key: KEY, query: { job: jid, part: '0' }, raw: BIG.subarray(0, 1000), headers: { 'content-type': 'application/octet-stream' } });
check('a part of the wrong size is refused, saying the size', r.statusCode === 400 && r.body.code === 'BAD_PART' && /must be 2097152 bytes/.test(r.body.error), JSON.stringify(r.body));
r = await callPublic({ key: KEY, query: { job: jid, part: '0' }, raw: Buffer.alloc(A.PART_BYTES, 65), headers: { 'content-type': 'application/octet-stream' } });
check('a file that is not a recording is refused at its first part (415)', r.statusCode === 415 && r.body.code === 'BAD_AUDIO');
r = await callPublic({ key: KEY, query: { job: jid, finish: '1' } });
check('closing it with parts missing says which', r.statusCode === 409 && r.body.code === 'PARTS_MISSING' && r.body.missing.join() === '0,1', JSON.stringify(r.body));
r = await callPublic({ key: KEY, query: { job: jid, part: '1' }, raw: BIG.subarray(A.PART_BYTES), headers: { 'content-type': 'application/octet-stream' } });
const r0 = await callPublic({ key: KEY, query: { job: jid, part: '0' }, json: { data: BIG.subarray(0, A.PART_BYTES).toString('base64') }, headers: { 'content-type': 'application/json' } });
check('parts come as raw bytes or as JSON base64, in any order', r.statusCode === 200 && r0.statusCode === 200 && r.body.of === 2, `${JSON.stringify(r.body)} ${JSON.stringify(r0.body)}`);
calls.stt.length = 0;
r = await callPublic({ key: KEY, query: { job: jid, finish: '1' } });
job = await settle(jid);
check('closed, it is queued and analyzed, the file whole as it was sent',
  r.statusCode === 202 && job.status === 'done' && job.parts === 2 && calls.stt.length === 1 && Buffer.from(calls.stt[0].input_audio.data, 'base64').equals(BIG), `${r.statusCode} ${job.status} ${job.error}`);
r = await callPublic({ key: KEY, query: { job: jid, part: '0' }, raw: BIG.subarray(0, A.PART_BYTES), headers: { 'content-type': 'application/octet-stream' } });
check('and takes no more parts', r.statusCode === 409);

/* What is refused before anything is fetched or paid for. */
r = await callPublic({ key: KEY, json: { audioUrl: 'http://recordings.test/a.mp3' } });
check('a link must be https', r.statusCode === 400 && r.body.code === 'BAD_URL');
netGuardTesting.allowPrivate = false;
r = await callPublic({ key: KEY, json: { audioUrl: 'https://127.0.0.1/a.mp3' } });
const r2 = await callPublic({ key: KEY, json: { transcript: 'Agent: a\nCustomer: b', callbackUrl: 'https://10.0.0.5/hook' } });
netGuardTesting.allowPrivate = true;
check('a link or a callback inside the platform\'s network is refused', r.statusCode === 400 && /inside the platform/.test(r.body.error) && r2.statusCode === 400 && /inside the platform/.test(r2.body.error), `${JSON.stringify(r.body)} ${JSON.stringify(r2.body)}`);
r = await callPublic({ key: KEY, json: { audioUrl: 'https://recordings.test/a.mp3', transcript: 'Agent: a' } });
check('exactly one of audioUrl, upload or transcript', r.statusCode === 400);
r = await callPublic({ key: KEY, json: { upload: { name: 'x.mp3', size: 60 * 1048576 } } });
check('a recording over 50 MB is refused before it is sent', r.statusCode === 413);
r = await callPublic({ key: KEY, json: { transcript: 'Agent: a', metadata: { big: 'x'.repeat(9000) } } });
check('so are metadata over 8 KB', r.statusCode === 413);
db.extraRecent = 60;
r = await callPublic({ key: KEY, json: { transcript: 'Agent: a\nCustomer: b' } });
db.extraRecent = 0;
check('and the 61st recording in a minute (429)', r.statusCode === 429 && r.body.code === 'RATE_LIMIT');

/* Failures. */
r = await callPublic({ key: KEY, json: { audioUrl: 'https://recordings.test/missing.mp3', callbackUrl: 'https://hooks.test/fail' } });
job = await settle(r.body.job.id);
check('a link that answers 404 fails at once, without trying again, and the sender is told', job.status === 'failed' && /answered 404/.test(job.error) && job.attempts === 1
  && calls.callbacks.some(c => c.url === 'https://hooks.test/fail' && JSON.parse(c.body).event === 'recording.failed'), JSON.stringify(job).slice(0, 400));
r = await callPublic({ key: KEY, json: { audioUrl: 'https://recordings.test/page.html' } });
job = await settle(r.body.job.id);
check('a link to a web page fails: not a recording', job.status === 'failed' && /did not give a recording/.test(job.error));
sttStatus = 503;
r = await callPublic({ key: KEY, json: { audioUrl: 'https://recordings.test/calls/c-79.mp3' } });
await sleep(200);
job = db.jobs.get(r.body.job.id);
check('a transcription that fails is tried again two minutes later, and the hold is given back', job.status === 'queued' && job.attempts === 1 && Date.parse(job.claimed_until) > NOW() + 60_000 && /could not be transcribed/.test(job.error), JSON.stringify(job).slice(0, 300));
sttStatus = 200;
job.claimed_until = iso(NOW() - 1000);
const { runAnalyzerTick } = A;
let tick = await runAnalyzerTick();
job = await settle(job.id);
check('the cron picks it up when due, and it is done', tick.jobs >= 1 && job.status === 'done' && job.attempts === 2, JSON.stringify(tick));

/* An organization on its own model key. */
const ownRes = await callSignedIn('k1', { body: { action: 'key', agentId: 'an3' } });
const OWN = ownRes.body.key;
r = await callPublic({ agentId: 'an3', key: OWN, json: { audioUrl: 'https://recordings.test/calls/own.mp3' } });
job = await settle(r.body.job.id);
check('an organization on its own model key cannot have audio transcribed: it fails at once, saying why', job.status === 'failed' && job.attempts === 1 && /8Legs tokens/.test(job.error), JSON.stringify(job).slice(0, 300));

/* The draft, from the screen. */
r = await callSignedIn('u1', { body: { action: 'send', agentId: 'an1', transcript: 'Agent: hi there\nCustomer: my car' } });
job = await settle(r.body.job.id);
check('a person trying one from the screen gets the draft\'s settings (pass mark 95)', job.branch_id === 'br1' && db.analyses.get(job.id).pass_score === 95 && db.sessions.get(job.id).branch_id === 'br1', JSON.stringify(db.analyses.get(job.id)));
r = await callSignedIn('u1', { body: { action: 'send', agentId: 'an1', transcript: 'Agent: hi\nCustomer: my car', published: true } });
job = await settle(r.body.job.id);
check('or the published ones, when asked', job.branch_id === null && db.analyses.get(job.id).pass_score === 70);
r = await callSignedIn('v1', { body: { action: 'send', agentId: 'an1', transcript: 'Agent: hi\nCustomer: my car' } });
check('a viewer cannot send one (it spends)', r.statusCode === 403);

/* The list, retry, the cron's cleaning. */
r = await callSignedIn('u1', { method: 'GET', query: { agentId: 'an1' } });
check('the API tab lists the latest, each with its score', r.statusCode === 200 && r.body.jobs.length > 5 && r.body.jobs.some(j => j.score === 100) && r.body.limits.maxBytes === A.MAX_AUDIO_BYTES, JSON.stringify(r.body.jobs.slice(0, 2)));
const failedJob = [...db.jobs.values()].find(j => j.status === 'failed' && j.agent_id === 'an1' && /404/.test(j.error));
r = await callSignedIn('u1', { body: { action: 'retry', job: failedJob.id } });
check('a failed one can be tried again by hand', r.statusCode === 200 && r.body.job.status === 'queued');
await settle(failedJob.id);
const old = [...db.jobs.values()].find(j => j.external_id === 'call-77');
old.audio_expires_at = iso(NOW() - 1000);
const stale = { ...db.jobs.get(jid), id: 'rec_stale', status: 'uploading', created_at: iso(NOW() - 2 * 86400_000), external_id: null };
db.jobs.set('rec_stale', stale);
tick = await runAnalyzerTick();
check('after two days the audio is deleted and only the text is kept', old.audio_deleted_at && !db.parts.has(`${old.id}:0`) && db.sessions.get(old.id).messages.length === 4 && tick.audioDeleted >= 1, JSON.stringify(tick));
check('an upload never finished is dropped after a day', !db.jobs.has('rec_stale'));
r = await callSignedIn('u1', { method: 'GET', query: { job: old.id } });
check('its result says the recording is no longer kept', r.body.job.recording.keptUntil === null && !r.body.job.recording.url && r.body.job.analysis);

/* Revoking. */
r = await callSignedIn('u1', { body: { action: 'revoke', agentId: 'an1' } });
r = await callPublic({ key: KEY, method: 'GET', query: { job: old.id } });
check('a revoked key opens nothing', r.statusCode === 401);

/* ── an analyzer never chats ────────────────────────────────────────────── */
const runner = await import(`${ROOT}/api/_agentRunner.js`);
let e1 = null; let e2 = null;
try { await runner.runAgentTurn({ agent: ANALYZER, agentId: 'an1', messages: [{ role: 'user', content: 'hi' }] }); } catch (e) { e1 = e; }
try { await runner.runVoiceTurn({ agent: ANALYZER, agentId: 'an1', messages: [{ role: 'user', content: 'hi' }] }); } catch (e) { e2 = e; }
check('a chat turn or a call turn to an analyzer is refused, on every channel', e1 && e1.code === 'ANALYZER_NO_CHAT' && e2 && e2.code === 'ANALYZER_NO_CHAT');
const handoffSrc = await (await import('node:fs/promises')).readFile(`${ROOT}/api/_handoff.js`, 'utf8');
check('no chatbot can pass a conversation to one or ask it', /coalesce\(b\.data ->> 'kind', ''\) <> 'analyzer'/.test(handoffSrc));

/* ── MCP ────────────────────────────────────────────────────────────────── */
const M = await import(`${ROOT}/api/_mcpTools.js`);
const G = await import(`${ROOT}/api/_mcpGuide.js`);
const { platformApi } = await import(`${ROOT}/api/_mcpDispatch.js`);
const { platformNeedsApproval } = await import(`${ROOT}/api/_psaReach.js`);
M.setAnalyzerPollMs(20);
const as = (userId) => {
  const req = { headers: { host: 'platform.test' } };
  const ctx = M.toolContext({ api: platformApi({ userId, req }), user: { userId }, req });
  return async (name, args = {}) => {
    try { return { text: await M.toolByName.get(name).run(ctx, args), isError: false }; }
    catch (e) { return { text: e.message, isError: e instanceof M.ToolError ? true : `crash: ${e.stack}` }; }
  };
};
const owner = as('u1');
const viewer = as('v1');

const g = (await owner('get_platform_guide', { topic: 'analyzers' })).text;
check('the "analyzers" guide explains the API, the key, the callback signature, the two days and the cost',
  /Recording analyzers/.test(g) && /X-8Legs-Signature/.test(g) && /externalId/.test(g) && /two days/.test(g) && /Recording transcription/.test(g) && /make_recording_analyzer_key/.test(g), g.slice(0, 300));
check('and the server instructions mention them', /Recording analyzers/.test(G.SERVER_INSTRUCTIONS) && /analyzers for recording analyzers/.test(G.SERVER_INSTRUCTIONS));
let o = await owner('create_recording_analyzer', { name: 'Sales calls', summary_instructions: 'For the sales lead.', goals: [{ name: 'Offered a test drive', description: 'The rep offered a test drive.', weight: 2 }],
  transcription: { language: 'en', key_terms: ['Mazda'], representative: 'A car salesperson' } });
const made = db.agents.find(a => a.data && a.data.name === 'Sales calls');
check('create_recording_analyzer makes an analyzer: analysis on, no channels, its goals and transcription',
  o.isError === false && made && made.data.kind === 'analyzer' && made.data.analysis.enabled === true && made.data.analysis.channels.length === 0
  && made.data.analysis.goals[0].name === 'Offered a test drive' && made.data.analyzer.language === 'en' && made.data.analyzer.agentHint === 'A car salesperson', `${o.text} ${JSON.stringify(made && made.data)}`);
o = await owner('list_chatbots');
check('list_chatbots says which are analyzers', /recording analyzer/.test(o.text) && /Offered a test drive/.test(o.text), o.text.slice(0, 600));
o = await owner('test_chatbot', { chatbot: 'Sales calls', message: 'hi' });
check('test_chatbot refuses one: it does not chat', o.isError === true && /does not chat/.test(o.text), o.text);
o = await owner('get_recording_analyzer_api', { analyzer: 'Sales calls' });
check('get_recording_analyzer_api: the address, no key yet, how to call it', o.isError === false && new RegExp(`/api/analyze/${made.id}`).test(o.text) && /none: make_recording_analyzer_key/.test(o.text) && /X-8Legs-Signature/.test(o.text), o.text.slice(0, 600));
o = await owner('make_recording_analyzer_key', { analyzer: 'Sales calls' });
check('make_recording_analyzer_key returns the key, once', o.isError === false && /"key": "8la_/.test(o.text) && db.keys.has(made.id), o.text.slice(0, 300));
check('and asks the person first when a personal agent wants it; so do analyze_recording (it fetches and spends) and turning the API off',
  platformNeedsApproval(M.toolByName.get('make_recording_analyzer_key')) && platformNeedsApproval(M.toolByName.get('analyze_recording')) && platformNeedsApproval(M.toolByName.get('revoke_recording_analyzer_key')) && !platformNeedsApproval(M.toolByName.get('get_recording_analysis')));
o = await owner('analyze_recording', { analyzer: 'Garage calls', transcript: 'Agent: Garage, hello\nCustomer: Is my car ready?\nAgent: Order number?\nCustomer: 4471', external_id: 'mcp-1' });
check('analyze_recording sends a transcript, waits, and returns the analysis and the transcript, fenced as untrusted',
  o.isError === false && /<untrusted_data source="recording analysis">/.test(o.text) && /"score": 100/.test(o.text) && /Agent: Garage, hello/.test(o.text) && /app#conversation\//.test(o.text), o.text.slice(0, 900));
o = await owner('get_recording_analysis', { analyzer: 'Garage calls', external_id: 'mcp-1' });
check('get_recording_analysis reads it back by the sender\'s id', o.isError === false && /"score": 100/.test(o.text), o.text.slice(0, 300));
o = await viewer('analyze_recording', { analyzer: 'Garage calls', transcript: 'Agent: a\nCustomer: b' });
check('a viewer cannot run analyze_recording', o.isError === true, o.text);
o = await owner('update_chatbot', { chatbot: 'Garage calls', transcription: { model: 'elevenlabs/scribe-v3' } });
const draftNow = db.branches.find(b => b.id === 'br1').data;
check('update_chatbot changes an analyzer\'s transcription (on its draft), keeping what it was not given',
  o.isError === false && /transcription/.test(o.text) && draftNow.analyzer.model === 'elevenlabs/scribe-v3' && draftNow.analyzer.agentHint === 'A garage receptionist'
  && ANALYZER.analyzer.model === 'microsoft/mai-transcribe-2.5', `${o.text} ${JSON.stringify(draftNow.analyzer)}`);
o = await owner('update_chatbot', { chatbot: 'Garage bot', transcription: { language: 'he' } });
check('but a chatbot has no transcription', o.isError === true && /chatbot/.test(o.text), o.text);
o = await owner('get_chatbot', { chatbot: 'Garage calls' });
check('get_chatbot shows an analyzer as one: its transcription and its analysis', /recording analyzer/.test(o.text) && /"transcription"/.test(o.text) && /A garage receptionist/.test(o.text), o.text.slice(0, 600));

const unknown = [...new Set(db.unknown)].filter(x => !/^(select|insert|update|delete) .*(change_log|changes|item_changes|org_billing|usage_reset|llm_|error_log)/.test(x));
check('every analyzer query was one the probe knows (nothing silently empty)', !unknown.some(x => /analyzer|chat_sessions|conversation_analyses/.test(x)), unknown.join('\n'));

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);

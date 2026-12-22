/**
 * The steps that reach into the organization: its connections, its tables,
 * its AI Chatbots, its model key, and the files that reached it.
 *
 * Each is handed its settings already filled in, and `ctx` for where it is
 * running: `orgId` and `ownerId` (whose automation this is — everything is
 * looked up inside that organization, so a name or an id in a file can never
 * reach another organization's things), `actorId` (who the run acts for:
 * whoever published it, or whoever is testing it — a connection must be one
 * they may use), `automationId`, `baseUrl`.
 */
import { sql } from './_db.js';
import { useConnection } from './_connections.js';
import { enqueue, recipientOf } from './_waOutbox.js';
import { sendMail, searchMail, mailAttachment } from './_mail.js';
import { getTable, listRows, addRow, updateRow } from './_tables.js';
import { heldTurn } from './_handoffTurn.js';
import { getUserSettings, resolveApiConfig, resolveAgentApiConfig, configUsable, NOT_SET_UP_MESSAGE } from './_settings.js';
import { llmFetch, replyText } from './_llm.js';
import { fieldsToObject, waitSeconds } from './_automationSpec.js';
import { internalSecret } from './_auth.js';
import { safeFetch } from './_netGuard.js';
import { readDocuments, nameFromDisposition, providerReason, OCR_LIMITS } from './_ocr.js';
import { givenVariables } from './_convVars.js';

/* A cron job's script runs these steps too (api/cron-call.js), as itself. */
const source = (ctx) => ctx.source || `automation:${ctx.automationId || ''}`;
const usageOf = (ctx, cfg) => ctx.usage || { orgId: ctx.orgId || cfg.orgId || null, ownerId: ctx.ownerId, source: 'automation', itemType: 'automation', itemId: ctx.automationId || null };

/** The named connection, if the person this run acts for may use it. */
const connection = (config, ctx, kinds) =>
  useConnection({ orgId: ctx.orgId, name: config.connection, kinds, userId: ctx.actorId ?? ctx.ownerId ?? null });

/* ─────────────────── WhatsApp ─────────────────── */

async function whatsapp(config, ctx) {
  const conn = await connection(config, ctx, ['whatsapp']);
  const sent = await enqueue({ numberId: conn.data.numberId, to: config.to, text: config.text, source: source(ctx) });
  return { output: { queued: true, to: sent.to, from: conn.account }, port: 'out' };
}

const YES = /^\s*(yes|y|ok|okay|approve|approved|כן|מאשר|מאשרת|אשר|אישור|בסדר|👍|✅)\s*[.!]*\s*$/i;
const NO = /^\s*(no|n|reject|rejected|decline|לא|דחה|דוחה|לדחות|👎|❌)\s*[.!]*\s*$/i;

/** What a reply to an approval question means: 'yes', 'no', or null when it is neither. */
export function readAnswer(text) {
  if (YES.test(String(text || ''))) return 'yes';
  if (NO.test(String(text || ''))) return 'no';
  return null;
}

/**
 * Asks one person a yes/no question on WhatsApp and waits for the answer.
 * The run is parked until they reply (see `onWhatsAppMessage`), or until
 * the time allowed runs out, when it leaves by "timeout".
 */
async function approval(config, ctx) {
  const now = ctx.now ? ctx.now() : Date.now();
  if (ctx.parked) {
    const got = ctx.parked.answer;
    if (got) return { output: { answer: got.answer, approved: got.answer === 'yes', text: got.text || '', by: ctx.parked.phone }, port: got.answer };
    if (now >= ctx.parked.until) return { output: { answer: 'timeout', approved: false, text: '', by: ctx.parked.phone }, port: 'timeout' };
    return { park: ctx.parked };
  }
  const conn = await connection(config, ctx, ['whatsapp']);
  const phone = recipientOf(config.to);
  if (!phone || phone.includes('@')) throw new Error('an approval is asked of one person, so it needs a phone number with a country code');
  if (ctx.single) {
    return { output: { note: 'Testing this step on its own does not send the question. Run the automation to ask it.', to: phone }, port: 'yes' };
  }
  const hours = Math.max(0.1, Math.min(24 * 14, Number(config.timeoutHours) || 24));
  await enqueue({ numberId: conn.data.numberId, to: phone, source: source(ctx),
                  text: `${String(config.text || '').trim()}\n\nכן / לא · yes / no` });
  const until = now + hours * 3600 * 1000;
  return { park: { kind: 'approval', numberId: conn.data.numberId, phone, until },
           waitingOutput: { asked: phone, waitsUntil: new Date(until).toISOString() } };
}

/**
 * Waits for one person's next WhatsApp message to a connected number.
 *
 * It sends nothing itself: put a Send WhatsApp before it to ask the question.
 * The run is parked until the person writes (see `onWhatsAppMessage`), and
 * then goes on by "reply" with what they wrote — or by "timeout" when the
 * time allowed runs out first. The message that answers a waiting run is the
 * run's: it does not also start an automation or reach the number's chatbot.
 */
async function waReply(config, ctx) {
  const now = ctx.now ? ctx.now() : Date.now();
  if (ctx.parked) {
    const got = ctx.parked.answer;
    if (got) {
      return { output: { replied: true, text: got.text || '', from: ctx.parked.phone, name: got.name || '', kind: got.kind || 'text', at: got.at || null,
                         ...(got.file !== undefined ? { file: got.file } : {}) }, port: 'reply' };
    }
    if (now >= ctx.parked.until) return { output: { replied: false, text: '', from: ctx.parked.phone, name: '', kind: '', at: null }, port: 'timeout' };
    return { park: ctx.parked };
  }
  const conn = await connection(config, ctx, ['whatsapp']);
  const phone = recipientOf(config.from);
  /* Tested on its own there is nobody to wait for, and often no earlier test
     to say who it would be: it answers with an example so the steps after it
     have something to be wired to. */
  if (ctx.single) {
    return { output: { replied: true, text: 'An example reply — run the automation to wait for a real one.', from: phone || '', name: '', kind: 'text', at: new Date(now).toISOString() }, port: 'reply' };
  }
  if (!phone || phone.includes('@')) throw new Error('waits for one person, so it needs their phone number with a country code');
  const until = now + Math.max(10, waitSeconds(config)) * 1000;
  return { park: { kind: 'reply', numberId: conn.data.numberId, phone, until },
           waitingOutput: { waitingFor: phone, until: new Date(until).toISOString() } };
}

/* ─────────────────── mail ─────────────────── */

async function email(config, ctx) {
  const conn = await connection(config, ctx, ['gmail', 'microsoft']);
  const sent = await sendMail(conn, { to: config.to, cc: config.cc, subject: config.subject, body: config.body, html: config.html === true, attachments: config.attachments },
                              { fetchImpl: ctx.fetch });
  return { output: sent, port: 'out' };
}

async function emailSearch(config, ctx) {
  const conn = await connection(config, ctx, ['gmail', 'microsoft']);
  const messages = await searchMail(conn, { query: config.query, limit: config.limit }, { fetchImpl: ctx.fetch });
  return { output: { count: messages.length, messages }, port: 'out' };
}

/* ─────────────────── tables ─────────────────── */

const flat = (r) => ({ id: r.id, ...(r.data || {}) });

async function table(config, ctx) {
  const t = await getTable(String(config.table || ''), ctx.ownerId);
  if (!t) throw new Error('the table no longer exists, or is not this organization\'s');
  const action = config.action || 'find';
  if (action === 'find') {
    const { rows, total } = await listRows(t.id, { q: config.q == null ? '' : String(config.q), limit: config.limit || 20 });
    return { output: { table: t.name, total, count: rows.length, rows: rows.map(flat), first: rows.length ? flat(rows[0]) : null }, port: 'out' };
  }
  const values = fieldsToObject(config.fields, {});
  if (!Object.keys(values).length) throw new Error('has no values to write');
  const saved = action === 'update'
    ? await updateRow(t, String(config.rowId || ''), values, source(ctx))
    : await addRow(t, values, source(ctx));
  if (saved.error) throw new Error(`there is no row "${config.rowId}" in ${t.name}`);
  /* A column name the table does not have, or a value it would not take, is
     a mistake the author needs to see — not a row quietly saved without it. */
  const unknown = saved.unknown || [], refused = saved.refused || [];
  if (!Object.keys(saved.data || {}).length || (action !== 'update' && (unknown.length || refused.length))) {
    const why = [unknown.length ? `${t.name} has no column called ${unknown.map(x => `"${x}"`).join(', ')}` : '',
                 refused.length ? refused.map(x => `"${x.value}" is not a ${x.type}, which is what the column "${x.column}" holds`).join('; ') : '']
      .filter(Boolean).join('; ');
    if (!Object.keys(saved.data || {}).length) throw new Error(why || 'nothing was written');
  }
  return { output: { table: t.name, row: { id: saved.id, ...saved.data }, unknown, refused }, port: 'out' };
}

/* ─────────────────── AI Chatbot and plain AI ─────────────────── */

async function agent(config, ctx) {
  const [row] = await sql`select id, data, user_id from agents where id = ${String(config.agentId || '')} and org_id = ${ctx.orgId}`;
  if (!row) throw new Error('the AI Agent no longer exists, or is not this organization\'s');
  const message = String(config.message ?? '').trim();
  if (!message) throw new Error('has nothing to ask');
  const bot = { ...row.data, apiConfig: await resolveAgentApiConfig(row) };
  /* Its Variables fill the chatbot's {{variables}} (api/_convVars.js). */
  const variables = givenVariables(config.variables);
  /* It may ask another chatbot, or pass the question to one, which then answers it (api/_handoffTurn.js). */
  const turn = await heldTurn({ entry: { agentId: row.id, agent: bot }, messages: [{ role: 'user', content: message }], baseUrl: ctx.baseUrl, audience: 'internal', variables, facts: { channel: ctx.channel || 'automation' } });
  const last = turn.replies.filter((r) => r.text && r.text.trim()).pop();
  return { output: { text: turn.handoff && last ? last.text : turn.text, chatbot: turn.handoff ? turn.handoff.toName : row.data.name || '' }, port: 'out' };
}

/* ─────────────────── Phone call ─────────────────── */

/* Looked at again this often while the call is on, in case the word that it ended was missed. */
const CALL_CHECK_MS = 10 * 60 * 1000;

const outcomeList = (v) => (Array.isArray(v) ? v : String(v ?? '').split(/[,\n]/)).map((x) => String(x ?? '').trim()).filter(Boolean);
const fieldList = (v) => (Array.isArray(v) ? v : []).map((f) => (f && typeof f === 'object'
  ? { name: String(f.name ?? f.key ?? '').trim(), description: String(f.description ?? f.value ?? '').trim() }
  : { name: String(f ?? '').trim(), description: '' })).filter((f) => f.name);

/**
 * One of the organization's AI Agents calls one person, from one of its phone
 * numbers, and the run waits for the call to end: it goes on by "answered"
 * (a person talked) or "no_answer" (nobody did, after every attempt, or the
 * time allowed ran out), with what came of it. The call is placed as a call
 * campaign's is (api/_campaigns.js), so it is recorded, kept with the
 * conversations, and retried the same way; its Variables fill the agent's
 * {{variables}} and are what it knows of the person.
 */
async function phoneCall(config, ctx) {
  const now = ctx.now ? ctx.now() : Date.now();
  const calls = await import('./_campaigns.js');
  if (ctx.parked) {
    const got = await calls.automationCallResult(ctx.parked.targetId);
    if (got) return { output: got, port: got.answered ? 'answered' : 'no_answer' };
    if (now >= ctx.parked.until) {
      await calls.dropAutomationCall(ctx.parked.targetId);
      return { output: { answered: false, status: 'timeout', phone: ctx.parked.phone, outcome: '', note: '', summary: '', fields: {}, transcript: '', attempts: null, duration: null }, port: 'no_answer' };
    }
    return { park: { ...ctx.parked, checkAt: Math.min(ctx.parked.until, now + CALL_CHECK_MS) } };
  }
  const variables = givenVariables(config.variables);
  /* Tested on its own, nobody is called: it answers with an example so the steps after it have something to be wired to. */
  if (ctx.single) {
    return {
      output: {
        answered: true, status: 'talked', phone: String(config.to || ''), outcome: 'Goal reached', note: '',
        summary: 'An example — run the automation to place a real call.', fields: Object.fromEntries(fieldList(config.fields).map((f) => [f.name, ''])),
        transcript: 'Agent: …\nPerson: …', attempts: 1, duration: 0, variables,
      },
      port: 'answered',
    };
  }
  const attempts = Math.max(1, Math.min(5, Math.round(Number(config.attempts) || 1)));
  const retryMinutes = Math.max(30, Math.min(24 * 60, Math.round(Number(config.retryMinutes) || 30)));
  const created = await calls.createAutomationCall({
    orgId: ctx.orgId, userId: ctx.actorId ?? ctx.ownerId ?? null,
    automationId: ctx.automationId, runId: ctx.runId, stepId: ctx.stepId,
    agentId: config.agentId, from: config.from, to: config.to, name: config.name, variables,
    goal: config.goal, opening: config.opening, outcomes: outcomeList(config.outcomes), fields: fieldList(config.fields),
    language: config.language === 'en' ? 'en' : 'he', attempts, retryMinutes, onlyInHours: config.onlyInHours === true,
  });
  if (created.optedOut) {
    return { output: { answered: false, status: 'opted_out', phone: created.phone, outcome: '', note: 'This number asked not to be called again.', summary: '', fields: {}, transcript: '', attempts: 0, duration: null }, port: 'no_answer' };
  }
  const dialed = await calls.dialAutomationCall(created, ctx.baseUrl);
  if (dialed.result) return { output: dialed.result, port: dialed.result.answered ? 'answered' : 'no_answer' };
  /* Long enough for every attempt; at most a week. */
  const hours = Math.max(Number(config.waitHours) || 24, ((attempts - 1) * retryMinutes) / 60 + 1);
  const until = now + Math.min(hours, 24 * 7) * 3600 * 1000;
  return {
    park: { kind: 'call', targetId: created.target.id, campaignId: created.campaign.id, phone: created.phone, until, checkAt: Math.min(until, now + CALL_CHECK_MS) },
    waitingOutput: { calling: created.phone, placed: !!dialed.placed, ...(dialed.nextAt && !dialed.placed ? { callsAt: dialed.nextAt } : {}), waitsUntil: new Date(until).toISOString() },
  };
}

/* ─────────────────── Call campaign ─────────────────── */

/* Looked at again this often while the campaign runs, in case the word that it finished was missed. */
const CAMPAIGN_CHECK_MS = 15 * 60 * 1000;

/* A step's [{ key, value }] (or an object) as { key: value }, empty values left out. */
const pairs = (v) => {
  if (v && typeof v === 'object' && !Array.isArray(v)) return Object.fromEntries(Object.entries(v).filter(([k, x]) => k && x !== '' && x !== null && x !== undefined));
  return Object.fromEntries((Array.isArray(v) ? v : []).map((f) => [String((f && f.key) ?? '').trim(), f && f.value]).filter(([k, x]) => k && x !== '' && x !== null && x !== undefined));
};

/** Is this a file, or a list of files, rather than people? (What Read document takes.) */
const isFile = (v) => !!v && typeof v === 'object' && !Array.isArray(v) && (v.file === 'whatsapp' || v.file === 'email' || typeof v.data === 'string' || (typeof v.url === 'string' && Object.keys(v).length <= 3));

/**
 * The people a Call campaign step was handed, as rows: rows already (a Read
 * document step's {{step.rows}}, a table step's rows, a list of numbers), or
 * a step's whole output that has them, or a spreadsheet to read: an email's
 * attachments, a WhatsApp file, a link, a file's contents.
 */
async function peopleRows(value, config, ctx) {
  let v = value;
  if (typeof v === 'string' && /^\s*[[{]/.test(v)) { try { v = JSON.parse(v); } catch { /* not a list written as JSON */ } }
  if (v === null || v === undefined || v === '' || (Array.isArray(v) && !v.length)) {
    throw new Error('has nobody to call: point "People" at a list of people, such as {{trigger.attachments}} (an Excel file that came by email) or {{read.rows}}');
  }
  const files = Array.isArray(v) ? v.length && v.every(isFile) : isFile(v) || (typeof v === 'string' && /^(https?:|data:)/i.test(v.trim()));
  if (!files && v && typeof v === 'object' && !Array.isArray(v)) {
    if (Array.isArray(v.rows)) return { rows: v.rows, from: 'rows' };
    if (Array.isArray(v.attachments)) return peopleRows(v.attachments, config, ctx);
    throw new Error('was handed something that is not a list of people or a spreadsheet');
  }
  if (!files) {
    if (typeof v === 'string') return { rows: v.split(/[\n,;]+/).map((x) => x.trim()).filter(Boolean), from: 'numbers' };
    return { rows: v, from: 'rows' };
  }
  const read = await readDocuments(v, { mode: 'auto', io: {
    whatsappFile: async (id) => {
      const [row] = await sql`select name, mime, data from automation_files where id = ${id} and org_id = ${ctx.orgId}`;
      return row ? { bytes: Buffer.from(String(row.data || ''), 'base64'), name: row.name || '', mime: row.mime || '' } : null;
    },
    mailAttachment: async (name, ref) => mailAttachment(await connection({ connection: name }, ctx, ['gmail', 'microsoft']), ref, { fetchImpl: ctx.fetch, maxBytes: OCR_LIMITS.bytes }),
    download: (url) => download(url, ctx),
    textLayer: async () => { throw new Error('is a document, not a spreadsheet'); },
    model: async () => { throw new Error('is a document, not a spreadsheet'); },
  } }).catch((err) => { throw new Error(`could not read the list of people: ${err.message}`); });
  if (!Array.isArray(read.rows)) {
    throw new Error(`found no spreadsheet to read the people from${read.documents ? ` (it got ${read.documents.map((d) => `"${d.name}"`).join(', ')})` : ''}: send an Excel (.xlsx) or CSV file`);
  }
  const names = read.documents ? read.documents.filter((d) => d.columns).map((d) => d.name) : [read.name];
  return { rows: read.rows, from: 'file', files: names.filter(Boolean) };
}

/**
 * One of the organization's AI Agents calls a whole list of people, as a call
 * campaign (shown on the campaigns screen), and the run waits for the
 * campaign to finish; then it goes on with the report: the counts, each
 * person's outcome and summary, and the same as text, HTML and an Excel file.
 * The people come as rows, or as a spreadsheet the step reads (an Excel file
 * that came by email). How a campaign calls (hours, retries, do-not-call) is
 * api/_campaigns.js.
 */
async function campaign(config, ctx) {
  const now = ctx.now ? ctx.now() : Date.now();
  const calls = await import('./_campaigns.js');
  if (ctx.parked) {
    const report = await calls.campaignReport(ctx.orgId, ctx.parked.campaignId, { baseUrl: ctx.baseUrl });
    if (!report) throw new Error('the campaign was deleted before it finished');
    if (report.finished) return { output: report, port: 'out' };
    if (now >= ctx.parked.until) {
      /* The run goes on with what is known so far; the campaign keeps calling by itself. */
      await calls.detachCampaign(ctx.orgId, ctx.parked.campaignId);
      return { output: { ...report, timedOut: true }, port: 'out' };
    }
    return { park: { ...ctx.parked, checkAt: Math.min(ctx.parked.until, now + CAMPAIGN_CHECK_MS) } };
  }

  const got = await peopleRows(config.people, config, ctx);
  const { contacts, phoneColumn, nameColumn } = calls.contactsFromRows(got.rows, { phoneColumn: config.phoneColumn, nameColumn: config.nameColumn });
  const variables = pairs(config.variableColumns);
  const language = config.language === 'en' ? 'en' : 'he';
  const days = Math.max(0.1, Math.min(30, Number(config.waitDays) || 7));
  /* Tested on its own, nobody is called: it shows whom it would call, and answers with an example report. */
  if (ctx.single) {
    const { people, bad } = calls.cleanContacts(contacts);
    return {
      output: {
        note: 'An example: testing this step on its own calls nobody. Run the automation to start the campaign.',
        wouldCall: people.length, unreadable: bad, phoneColumn, nameColumn, columns: [...new Set(got.rows.filter((r) => r && typeof r === 'object').slice(0, 200).flatMap((r) => Object.keys(r)))],
        firstPeople: people.slice(0, 5).map((p) => ({ name: p.name, phone: p.phone, ...p.context })),
        campaignId: '', campaign: String(config.name || ''), status: 'done', finished: true,
        total: people.length, talked: 0, notReached: 0, optedOut: 0, skipped: 0, pending: 0, reachRate: 0, minutes: 0, outcomes: {},
        people: people.slice(0, 3).map((p) => ({ name: p.name, phone: p.phone, status: 'talked', statusText: language === 'en' ? 'Talked' : 'דיבר', outcome: '', summary: '', fields: {}, attempts: 1, duration: 0, link: '' })),
        text: '', html: '', file: null,
      },
      port: 'out',
    };
  }
  const created = await calls.createRunCampaign({
    orgId: ctx.orgId, userId: ctx.actorId ?? ctx.ownerId ?? null,
    automationId: ctx.automationId, automationName: ctx.automationName || '', runId: ctx.runId, stepId: ctx.stepId,
    agentId: config.agentId, from: config.from, contacts, tableId: config.table || '', rowValues: pairs(config.rowValues),
    name: config.name, kind: config.kind, consent: config.consent === true,
    goal: config.goal, opening: config.opening, outcomes: outcomeList(config.outcomes), fields: fieldList(config.fields), language,
    attempts: config.attempts ?? 3, retryMinutes: config.retryMinutes ?? 120, maxConcurrent: config.maxConcurrent ?? 3,
    onlyInHours: config.onlyInHours !== false, variables,
  });
  const until = now + days * 86400 * 1000;
  return {
    park: { kind: 'campaign', campaignId: created.campaign.id, until, checkAt: Math.min(until, now + CAMPAIGN_CHECK_MS) },
    waitingOutput: {
      campaignId: created.campaign.id, campaign: created.campaign.name, calling: created.people, unreadable: created.unreadable,
      optedOut: created.optedOut, phoneColumn, nameColumn, ...(created.rows ? { rowsAdded: created.rows.added, rowsFound: created.rows.found } : {}),
      waitsUntil: new Date(until).toISOString(),
    },
  };
}

function parseJsonReply(text) {
  const body = String(text || '').trim().replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '').trim();
  try { return JSON.parse(body); } catch { /* look for the object inside the words */ }
  const start = body.search(/[[{]/);
  const end = Math.max(body.lastIndexOf('}'), body.lastIndexOf(']'));
  if (start !== -1 && end > start) {
    try { return JSON.parse(body.slice(start, end + 1)); } catch { /* fall through */ }
  }
  throw new Error(`was asked for JSON and the model answered with something else: ${body.slice(0, 200)}`);
}

/** One prompt to the organization's model, answered as text or as JSON. */
async function ai(config, ctx) {
  // The step's own model, if the organization's list has it; otherwise the organization's default.
  const cfg = resolveApiConfig(await getUserSettings(ctx.ownerId), { model: config.model });
  if (!configUsable(cfg)) throw new Error(NOT_SET_UP_MESSAGE);
  const prompt = String(config.prompt ?? '').trim();
  if (!prompt) throw new Error('has no prompt');
  const wantsJson = !!config.json;
  const system = wantsJson
    ? 'Answer with a single JSON value and nothing else: no explanation, no code fence.'
    : 'Answer directly, with no preamble.';
  const fetchImpl = ctx.fetch || fetch;
  const meta = usageOf(ctx, cfg);
  const { ok, status, data: d } = await llmFetch({
    cfg, meta, fetchImpl,
    body: { max_tokens: 4000, messages: [{ role: 'system', content: system }, { role: 'user', content: prompt }] },
  });
  if (!ok) throw new Error((d.error && d.error.message) || `the model answered ${status}`);
  const text = replyText(d);
  if (!text) throw new Error('the model returned no answer');
  return { output: wantsJson ? parseJsonReply(text) : { text }, port: 'out' };
}

/* ─────────────────── Read document (OCR) ─────────────────── */

/** How long a call may take: `wantedMs`, cut to what the run has left. */
const within = (wantedMs, ctx) => Math.max(1000, Math.min(wantedMs, ctx && ctx.hardDeadline ? ctx.hardDeadline - Date.now() - 2000 : Infinity));

/** A document at a link, from the public internet only (api/_netGuard.js). */
async function download(url, ctx) {
  let response;
  try {
    response = await safeFetch(url, { timeoutMs: within(60_000, ctx), maxBytes: OCR_LIMITS.bytes, fetch: ctx.fetch, allowPrivate: !!ctx.allowPrivate });
  } catch (err) {
    if (err.code === 'TOO_LARGE') throw new Error(`the file at the link is larger than ${OCR_LIMITS.bytes / 1048576} MB, more than this step reads`);
    throw err;
  }
  if (!response.ok) throw new Error(`the link answered ${response.status}, not with the file`);
  return {
    bytes: Buffer.from(await response.arrayBuffer()),
    name: nameFromDisposition(response.headers.get('content-disposition')),
    mime: String(response.headers.get('content-type') || '').split(';')[0].trim(),
  };
}

/** A PDF's or a Word file's own text, by api/extract_file.py: `{ text, pages }`. */
async function textLayer(bytes, name, ctx) {
  if (!ctx.baseUrl) throw new Error('the text reader cannot be reached from here');
  const res = await (ctx.fetch || fetch)(`${String(ctx.baseUrl).replace(/\/+$/, '')}/api/extract-file`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Internal-Secret': internalSecret() },
    body: JSON.stringify({ filename: name, content_b64: bytes.toString('base64') }),
    signal: AbortSignal.timeout(within(60_000, ctx)),
  });
  const data = await res.json().catch(() => null);
  if (!data || typeof data !== 'object') throw new Error(`the text reader answered ${res.status}`);
  if (data.error) throw new Error(String(data.error));
  return { text: String(data.text || ''), pages: Number(data.pages) || null };
}

/** The organization's model (or the step's own) reads a scan or a photo. */
async function readWithModel(parts, config, ctx) {
  const cfg = resolveApiConfig(await getUserSettings(ctx.ownerId), { model: config.model });
  if (!configUsable(cfg)) throw new Error(NOT_SET_UP_MESSAGE);
  const meta = usageOf(ctx, cfg);
  const { ok, status, data: d } = await llmFetch({
    cfg, meta, fetchImpl: ctx.fetch || fetch,
    body: { max_tokens: OCR_LIMITS.answerTokens, messages: [{ role: 'user', content: parts }] },
  });
  if (!ok) throw new Error(`the model could not read the document: ${providerReason(d, status)}`);
  const choice = d && d.choices && d.choices[0];
  return { text: replyText(d), cut: !!choice && choice.finish_reason === 'length' };
}

/**
 * Reads a document — a PDF, a scan, a photo, a Word file — and hands on its
 * text. What it can be handed, and how each kind is read: api/_ocr.js.
 */
async function ocr(config, ctx) {
  const io = {
    whatsappFile: async (id) => {
      const [row] = await sql`select name, mime, data from automation_files where id = ${id} and org_id = ${ctx.orgId}`;
      return row ? { bytes: Buffer.from(String(row.data || ''), 'base64'), name: row.name || '', mime: row.mime || '' } : null;
    },
    mailAttachment: async (name, ref) => mailAttachment(await connection({ connection: name }, ctx, ['gmail', 'microsoft']), ref,
                                                         { fetchImpl: ctx.fetch, maxBytes: OCR_LIMITS.bytes }),
    download: (url) => download(url, ctx),
    textLayer: ({ bytes, name }) => textLayer(bytes, name, ctx),
    model: ({ parts }) => readWithModel(parts, config, ctx),
  };
  const output = await readDocuments(config.document, { name: String(config.name || ''), mode: config.mode === 'ai' ? 'ai' : 'auto', io });
  return { output, port: 'out' };
}

export const CONNECTED_RUNNERS = { whatsapp, approval, wa_reply: waReply, email, email_search: emailSearch, table, agent, ai, ocr, phone_call: phoneCall, campaign };

/**
 * Dashboards: widgets over three sources — conversations, automation runs and
 * issues — counted, grouped and drawn.
 *
 * A dashboard is `{ range, widgets }`. A widget says what to read (`source`),
 * which of it (`filters`), how to count it (`measure`: a count, the share
 * that matches `match`, or an average of a number), how to split it
 * (`groupBy`, and for bars and lines `splitBy`) and how to draw it (`type`:
 * number, bar, line, pie or table). Nothing in it is SQL: every field it names
 * is one of a closed list below, and the server reads plain rows and does the
 * counting here, so a dashboard can never ask the database for anything but
 * what these functions read — and only what the person looking may see.
 *
 * Rows are read once per source for the widest range any widget asks for, at
 * most MAX_ROWS of them, newest first; each widget then counts its own share.
 * Issues are the ones opened in the range and every one still open, whenever
 * it was opened: "open issues" means open now.
 * Days, weeks and months are the platform's (Asia/Jerusalem), like every
 * other date a person reads here.
 *
 * A conversation also carries its conversation analysis (api/_analysis.js),
 * when its AI Agent analyzes them: `analysis` is passed, failed or none (not
 * analyzed, or no goal applied), and `score` its 0–100, which a conversation
 * that was not scored does not have: an average of scores is of the scored ones.
 */
import { randomUUID } from 'node:crypto';
import { sql } from './_db.js';
import { member, readableIds, isOrgAdmin } from './_access.js';
import { PLATFORM_TZ } from './_now.js';

export const DASH_LIMITS = { perOrg: 60, widgets: 24, name: 80, title: 80, description: 400, filters: 8, tableRows: 50, groups: 30 };
export const MAX_ROWS = 50000;
export const SOURCES = ['conversations', 'runs', 'issues'];
export const WIDGET_TYPES = ['number', 'bar', 'line', 'pie', 'table'];
export const MEASURES = ['count', 'percent', 'avg'];
export const RANGES = ['today', '7d', '30d', '90d', 'month', '365d'];

/* What each source can be grouped, filtered and averaged by. */
export const FIELDS = {
  conversations: {
    group: ['tag', 'chatbot', 'channel', 'analysis', 'day', 'week', 'month'],
    filter: ['tag', 'chatbot', 'channel', 'analysis', 'messages', 'duration', 'score'],
    avg: ['messages', 'duration', 'score'],
    columns: ['started', 'chatbot', 'channel', 'tags', 'messages', 'duration', 'score', 'summary'],
  },
  runs: {
    group: ['tag', 'automation', 'status', 'trigger', 'day', 'week', 'month'],
    filter: ['tag', 'automation', 'status', 'trigger', 'duration'],
    avg: ['duration'],
    columns: ['started', 'automation', 'status', 'trigger', 'tags', 'duration'],
  },
  issues: {
    group: ['severity', 'status', 'chatbot', 'automation', 'assignee', 'tag', 'day', 'week', 'month'],
    filter: ['severity', 'status', 'chatbot', 'automation', 'assignee', 'tag'],
    avg: ['days_open'],
    columns: ['key', 'title', 'severity', 'status', 'assignee', 'chatbot', 'created'],
  },
};
const NUMERIC = new Set(['messages', 'duration', 'days_open', 'score']);
export const ANALYSIS_VALUES = ['passed', 'failed', 'none'];
const OPS = { list: ['is', 'is_not'], number: ['gt', 'lt'] };

const fail = (message, code, status = 400) => Object.assign(new Error(message), { code, status });
const str = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : '');

/* ─────────────────── the spec ─────────────────── */

function cleanFilters(source, list, where) {
  if (list == null) return [];
  if (!Array.isArray(list)) throw fail(`${where} is a list of { field, op, value }.`, 'BAD_DASHBOARD');
  if (list.length > DASH_LIMITS.filters) throw fail(`At most ${DASH_LIMITS.filters} filters in ${where}.`, 'BAD_DASHBOARD');
  return list.map((f) => {
    const field = String((f && f.field) || '');
    if (!FIELDS[source].filter.includes(field)) {
      throw fail(`A ${source} filter is on one of: ${FIELDS[source].filter.join(', ')} (not "${field}").`, 'BAD_DASHBOARD');
    }
    const numeric = NUMERIC.has(field);
    const op = String((f && f.op) || (numeric ? 'gt' : 'is'));
    if (!(numeric ? OPS.number : OPS.list).includes(op)) {
      throw fail(`The filter on ${field} takes ${(numeric ? OPS.number : OPS.list).join(' or ')}.`, 'BAD_DASHBOARD');
    }
    if (numeric) {
      const n = Number(f.value);
      if (!Number.isFinite(n)) throw fail(`The filter on ${field} needs a number.`, 'BAD_DASHBOARD');
      return { field, op, value: n };
    }
    const values = (Array.isArray(f.value) ? f.value : [f.value]).map((v) => String(v ?? '').trim()).filter(Boolean).slice(0, 50);
    if (!values.length) throw fail(`The filter on ${field} needs a value.`, 'BAD_DASHBOARD');
    return { field, op, value: values };
  });
}

/** One widget, checked and filled in with defaults. Throws a 400 naming what is wrong. */
export function cleanWidget(w, index = 0) {
  if (!w || typeof w !== 'object') throw fail('A widget is an object.', 'BAD_DASHBOARD');
  const type = String(w.type || 'number');
  if (!WIDGET_TYPES.includes(type)) throw fail(`A widget's type is one of: ${WIDGET_TYPES.join(', ')}.`, 'BAD_DASHBOARD');
  const source = String(w.source || 'conversations');
  if (!SOURCES.includes(source)) throw fail(`A widget's source is one of: ${SOURCES.join(', ')}.`, 'BAD_DASHBOARD');
  const F = FIELDS[source];
  const measure = String(w.measure || 'count');
  if (!MEASURES.includes(measure)) throw fail(`measure is count, percent (the share that matches "match") or avg (of a number).`, 'BAD_DASHBOARD');
  const out = {
    id: /^[\w-]{1,40}$/.test(String(w.id || '')) ? String(w.id) : `w${index + 1}`,
    type, source, measure,
    title: str(w.title, DASH_LIMITS.title),
    filters: cleanFilters(source, w.filters, 'filters'),
    size: [1, 2, 3].includes(Number(w.size)) ? Number(w.size) : (type === 'number' ? 1 : type === 'table' ? 3 : 2),
  };
  if (measure === 'percent') {
    out.match = cleanFilters(source, w.match, 'match');
    if (!out.match.length) throw fail('A percent widget needs "match": the filters of the part counted against the whole.', 'BAD_DASHBOARD');
  }
  if (measure === 'avg') {
    const field = String(w.field || '');
    if (!F.avg.includes(field)) throw fail(`An average of ${source} is of: ${F.avg.join(', ')}.`, 'BAD_DASHBOARD');
    out.field = field;
  }
  if (type === 'table') {
    const cols = Array.isArray(w.columns) && w.columns.length ? w.columns.map(String).filter((c) => F.columns.includes(c)) : F.columns;
    out.columns = cols.length ? cols : F.columns;
    out.limit = Math.max(1, Math.min(DASH_LIMITS.tableRows, parseInt(w.limit, 10) || 10));
    return out;
  }
  if (type !== 'number') {
    const groupBy = String(w.groupBy || (type === 'line' ? 'day' : F.group[0]));
    if (!F.group.includes(groupBy)) throw fail(`${source} are grouped by one of: ${F.group.join(', ')}.`, 'BAD_DASHBOARD');
    if (type === 'line' && !['day', 'week', 'month'].includes(groupBy)) throw fail('A line is grouped by day, week or month.', 'BAD_DASHBOARD');
    out.groupBy = groupBy;
    if (w.splitBy && (type === 'bar' || type === 'line')) {
      const splitBy = String(w.splitBy);
      if (!F.group.includes(splitBy) || ['day', 'week', 'month'].includes(splitBy) || splitBy === groupBy) {
        throw fail(`splitBy is another of: ${F.group.filter((g) => !['day', 'week', 'month'].includes(g)).join(', ')}.`, 'BAD_DASHBOARD');
      }
      out.splitBy = splitBy;
    }
    out.limit = Math.max(1, Math.min(DASH_LIMITS.groups, parseInt(w.limit, 10) || 10));
  }
  if (w.range != null && w.range !== '') {
    if (!RANGES.includes(String(w.range))) throw fail(`A range is one of: ${RANGES.join(', ')}.`, 'BAD_DASHBOARD');
    out.range = String(w.range);
  }
  return out;
}

/** A dashboard's whole spec, checked. */
export function cleanSpec(spec) {
  const s = spec && typeof spec === 'object' ? spec : {};
  const range = RANGES.includes(String(s.range)) ? String(s.range) : '30d';
  const list = Array.isArray(s.widgets) ? s.widgets : [];
  if (list.length > DASH_LIMITS.widgets) throw fail(`A dashboard has at most ${DASH_LIMITS.widgets} widgets.`, 'BAD_DASHBOARD');
  const widgets = list.map((w, i) => cleanWidget(w, i));
  const ids = new Set();
  for (const w of widgets) {
    while (ids.has(w.id)) w.id = `${w.id}_`;
    ids.add(w.id);
  }
  return { range, widgets };
}

/* ─────────────────── time ─────────────────── */

const dayFmt = new Intl.DateTimeFormat('en-CA', { timeZone: PLATFORM_TZ, year: 'numeric', month: '2-digit', day: '2-digit' });
/** YYYY-MM-DD on the platform's calendar. */
export const localDay = (d) => dayFmt.format(new Date(d));

/** The UTC instant a local calendar day starts at. */
function startOfLocalDay(ymd) {
  const [y, m, d] = ymd.split('-').map(Number);
  const guess = Date.UTC(y, m - 1, d);
  /* The zone's offset at that moment, read back from how it writes the time. */
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: PLATFORM_TZ, hour12: false, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })
    .formatToParts(new Date(guess)).reduce((o, p) => ({ ...o, [p.type]: p.value }), {});
  const asLocal = Date.UTC(+parts.year, +parts.month - 1, +parts.day, +parts.hour % 24, +parts.minute);
  return new Date(guess - (asLocal - guess));
}

/** `{ from, to }` for a range name, `to` being now. */
export function resolveRange(range, now = new Date()) {
  const to = new Date(now);
  const today = localDay(now);
  if (range === 'today') return { from: startOfLocalDay(today), to };
  if (range === 'month') return { from: startOfLocalDay(`${today.slice(0, 8)}01`), to };
  const days = { '7d': 7, '30d': 30, '90d': 90, '365d': 365 }[range] || 30;
  return { from: startOfLocalDay(localDay(new Date(now.getTime() - (days - 1) * 86400000))), to };
}

/** The bucket a moment falls in: '2026-12-04', the Sunday that starts its week, or '2026-12'. */
export function bucketOf(at, unit) {
  const day = localDay(at);
  if (unit === 'month') return day.slice(0, 7);
  if (unit === 'week') {
    const [y, m, d] = day.split('-').map(Number);
    const dt = new Date(Date.UTC(y, m - 1, d));
    dt.setUTCDate(dt.getUTCDate() - dt.getUTCDay());
    return dt.toISOString().slice(0, 10);
  }
  return day;
}

/** Every bucket from `from` to `to`, so a quiet day is drawn as zero rather than skipped. */
export function bucketsBetween(from, to, unit) {
  const out = [];
  const end = new Date(to).getTime();
  /* Noon of each local day: never on a daylight-saving edge, always inside its day. */
  for (let t = startOfLocalDay(localDay(from)).getTime() + 12 * 3600000; t <= end + 12 * 3600000; t += 86400000) {
    const b = bucketOf(Math.min(t, end), unit);
    if (out[out.length - 1] !== b) out.push(b);
    if (t >= end) break;
  }
  return out;
}

/* ─────────────────── counting ─────────────────── */

/** The values a row has for a field: a list, since a conversation carries several tags. */
function valuesOf(row, field) {
  switch (field) {
    case 'tag': return row.tags && row.tags.length ? row.tags : ['(none)'];
    case 'chatbot': return [row.agent_id || '(none)'];
    case 'automation': return [row.automation_id || '(none)'];
    case 'channel': return [row.channel || '(none)'];
    case 'status': return [row.status || '(none)'];
    case 'trigger': return [row.trigger || '(none)'];
    case 'severity': return [row.severity || '(none)'];
    case 'assignee': return [row.assignee_id || '(none)'];
    case 'analysis': return [ANALYSIS_VALUES.includes(row.analysis) ? row.analysis : 'none'];
    default: return [];
  }
}
/* A number a row has for a field, or null when it has none (a conversation never scored). */
const numberOf = (row, field) => {
  const v = field === 'messages' ? row.messages : field === 'duration' ? row.duration : field === 'days_open' ? row.days_open : field === 'score' ? row.score : null;
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

/** Whether a row passes every filter. A filter's values may name a tag (or chatbot…) by id or by name. */
export function passes(row, filters, names) {
  for (const f of filters || []) {
    if (NUMERIC.has(f.field)) {
      const n = numberOf(row, f.field);
      if (n === null) return false;
      if (f.op === 'gt' ? !(n > f.value) : !(n < f.value)) return false;
      continue;
    }
    const have = valuesOf(row, f.field);
    const want = new Set(f.value.map((v) => (names && names.idOf ? names.idOf(f.field, v) : v)));
    const hit = have.some((v) => want.has(v));
    if (f.op === 'is' ? !hit : hit) return false;
  }
  return true;
}

function measureOf(rows, w, names) {
  if (w.measure === 'percent') {
    if (!rows.length) return 0;
    const n = rows.filter((r) => passes(r, w.match, names)).length;
    return Math.round((n / rows.length) * 1000) / 10;
  }
  if (w.measure === 'avg') {
    const nums = rows.map((r) => numberOf(r, w.field)).filter((n) => n !== null);
    return nums.length ? Math.round((nums.reduce((a, b) => a + b, 0) / nums.length) * 10) / 10 : 0;
  }
  return rows.length;
}

function groupRows(rows, field) {
  const groups = new Map();
  for (const r of rows) {
    const keys = ['day', 'week', 'month'].includes(field) ? [bucketOf(r.at, field)] : valuesOf(r, field);
    for (const k of keys) {
      if (!groups.has(k)) groups.set(k, []);
      groups.get(k).push(r);
    }
  }
  return groups;
}

const labelOf = (names, field, key) => (names && names.label ? names.label(field, key) : key);

/**
 * One widget's numbers from rows already read: `{ value }` for a number,
 * `{ groups: [{ key, label, value, parts? }] }` for a bar or pie,
 * `{ buckets, series: [{ key, label, values }] }` for a line, `{ rows }` for
 * a table. `names` turns ids into names and back.
 */
export function computeWidget(w, allRows, { from, to, names } = {}) {
  /* An issue still open belongs to every range: "open issues" means the ones open now. */
  const inRange = allRows.filter((r) => {
    if (r.still_open) return true;
    const t = new Date(r.at).getTime();
    return (!from || t >= new Date(from).getTime()) && (!to || t <= new Date(to).getTime());
  });
  const rows = inRange.filter((r) => passes(r, w.filters, names));
  const unit = w.measure === 'percent' ? '%' : null;

  /* An average is of the rows that have the number: "of 12" is the 12 conversations that were scored. */
  const of = (list) => (w.measure === 'avg' ? list.filter((r) => numberOf(r, w.field) !== null).length : list.length);
  if (w.type === 'number') return { value: measureOf(rows, w, names), unit, of: of(rows) };

  if (w.type === 'table') {
    const list = [...rows].sort((a, b) => new Date(b.at) - new Date(a.at)).slice(0, w.limit || 10);
    return { rows: list.map((r) => rowForTable(r, w.columns, names)), of: rows.length };
  }

  if (w.type === 'line') {
    const buckets = bucketsBetween(from || (rows.length ? rows[rows.length - 1].at : new Date()), to || new Date(), w.groupBy);
    const seriesOf = (subset, key, label) => {
      const g = groupRows(subset, w.groupBy);
      return { key, label, values: buckets.map((b) => measureOf(g.get(b) || [], w, names)) };
    };
    if (!w.splitBy) return { buckets, series: [seriesOf(rows, 'all', '')], unit };
    const parts = [...groupRows(rows, w.splitBy).entries()].sort((a, b) => b[1].length - a[1].length).slice(0, Math.min(w.limit || 10, 8));
    return { buckets, series: parts.map(([k, subset]) => seriesOf(subset, k, labelOf(names, w.splitBy, k))), unit };
  }

  /* bar and pie */
  const time = ['day', 'week', 'month'].includes(w.groupBy);
  let entries = [...groupRows(rows, w.groupBy).entries()].map(([key, subset]) => ({
    key, label: time ? key : labelOf(names, w.groupBy, key), value: measureOf(subset, w, names), count: subset.length, subset,
  }));
  if (time) {
    const buckets = bucketsBetween(from || new Date(), to || new Date(), w.groupBy);
    const have = new Map(entries.map((e) => [e.key, e]));
    entries = buckets.map((b) => have.get(b) || { key: b, label: b, value: 0, count: 0, subset: [] });
  } else {
    entries.sort((a, b) => b.value - a.value || b.count - a.count);
    entries = entries.slice(0, w.limit || 10);
  }
  const groups = entries.map((e) => {
    const g = { key: e.key, label: e.label, value: e.value };
    if (w.splitBy) {
      g.parts = [...groupRows(e.subset, w.splitBy).entries()]
        .map(([k, subset]) => ({ key: k, label: labelOf(names, w.splitBy, k), value: measureOf(subset, w, names) }))
        .sort((a, b) => b.value - a.value);
    }
    return g;
  });
  return { groups, unit, of: rows.length };
}

function rowForTable(r, columns, names) {
  const out = { id: r.id };
  for (const c of columns) {
    if (c === 'started' || c === 'created') out[c] = r.at;
    else if (c === 'chatbot') out[c] = r.agent_id ? labelOf(names, 'chatbot', r.agent_id) : '';
    else if (c === 'automation') out[c] = r.automation_id ? labelOf(names, 'automation', r.automation_id) : '';
    else if (c === 'assignee') out[c] = r.assignee_id ? labelOf(names, 'assignee', r.assignee_id) : '';
    else if (c === 'tags') out[c] = (r.tags || []).map((t) => labelOf(names, 'tag', t));
    else out[c] = r[c] ?? null;
  }
  return out;
}

/* ─────────────────── reading ─────────────────── */

/** The rows of one source this person may see, from `from` on, newest first. */
async function readRows(source, me, seen, from) {
  const agents = [...seen.agents];
  const automations = [...seen.automations];
  if (source === 'conversations') {
    const rows = await sql`
      select cs.id, cs.agent_id, cs.source as channel, cs.started_at as at, cs.summary,
             jsonb_array_length(cs.messages) as messages,
             greatest(extract(epoch from (cs.updated_at - cs.started_at)), 0)::int as duration,
             coalesce((select array_agg(ct.tag_id) from conversation_tags ct where ct.session_id = cs.id and ct.state = 'on'), '{}') as tags,
             case when ca.status = 'done' then ca.score end as score,
             case when ca.status = 'done' and ca.passed is true then 'passed'
                  when ca.status = 'done' and ca.passed is false then 'failed' else 'none' end as analysis
      from chat_sessions cs join agents a on a.id = cs.agent_id
      left join conversation_analyses ca on ca.session_id = cs.id
      where a.org_id = ${me.orgId} and cs.source <> 'test' and cs.started_at >= ${from}
        and (${seen.all}::boolean or cs.agent_id = any(${agents}::text[]))
      order by cs.started_at desc
      limit ${MAX_ROWS}
    `;
    return rows;
  }
  if (source === 'runs') {
    return sql`
      select r.id, r.automation_id, r.status, r.source as trigger, r.started_at as at,
             greatest(extract(epoch from (coalesce(r.finished_at, now()) - r.started_at)), 0)::int as duration,
             coalesce((select array_agg(rt.tag_id) from run_tags rt where rt.run_id = r.id and rt.state = 'on'), '{}') as tags
      from automation_runs r join automations a on a.id = r.automation_id
      where a.org_id = ${me.orgId} and r.mode = 'live' and r.source <> 'pass' and r.started_at >= ${from}
        and (${seen.all}::boolean or r.automation_id = any(${automations}::text[]))
      order by r.started_at desc
      limit ${MAX_ROWS}
    `;
  }
  const rows = await sql`
    select i.id, i.number, i.title, i.severity, i.status, i.agent_id, i.automation_id, i.assignee_id,
           i.created_at as at,
           extract(epoch from (coalesce(i.resolved_at, now()) - i.created_at)) / 86400.0 as days_open,
           case when i.tag_id is null then '{}'::text[] else array[i.tag_id] end as tags,
           i.status in ('open', 'in_progress') as still_open
    from issues i
    where i.org_id = ${me.orgId} and (i.created_at >= ${from} or i.status in ('open', 'in_progress'))
      and (${seen.all}::boolean
           or (i.agent_id is not null and i.agent_id = any(${agents}::text[]))
           or (i.agent_id is null and i.automation_id is not null and i.automation_id = any(${automations}::text[]))
           or (i.agent_id is null and i.automation_id is null))
    order by i.created_at desc
    limit ${MAX_ROWS}
  `;
  return rows.map((r) => ({ ...r, key: `ISS-${String(r.number).padStart(4, '0')}`, days_open: Math.round(Number(r.days_open) * 10) / 10 }));
}

/** Ids ↔ names for the organization: tags, chatbots, automations, people, and the words for statuses. */
async function namesFor(me) {
  const [tags, agents, automations, users] = await Promise.all([
    sql`select id, name from tags where org_id = ${me.orgId}`,
    sql`select id, data->>'name' as name from agents where org_id = ${me.orgId}`,
    sql`select id, data->>'name' as name from automations where org_id = ${me.orgId}`,
    sql`select id, username as name from users where org_id = ${me.orgId}`,
  ]);
  const maps = {
    tag: new Map(tags.map((r) => [r.id, r.name])),
    chatbot: new Map(agents.map((r) => [r.id, r.name || '(unnamed)'])),
    automation: new Map(automations.map((r) => [r.id, r.name || '(unnamed)'])),
    assignee: new Map(users.map((r) => [r.id, r.name])),
  };
  const words = {
    status: { open: 'Open', in_progress: 'In progress', resolved: 'Resolved', closed: 'Closed', done: 'Done', failed: 'Failed', stopped: 'Stopped', running: 'Running', waiting: 'Waiting', queued: 'Queued' },
    severity: { high: 'High', medium: 'Medium', low: 'Low' },
    channel: { widget: 'Widget', whatsapp: 'WhatsApp', app: 'App', phone: 'Phone', video: 'Video', api: 'API', demo: 'Demo' },
    analysis: { passed: 'Passed', failed: 'Did not pass', none: 'Not analyzed' },
    trigger: { manual: 'Manual', webhook: 'Webhook', schedule: 'Schedule', whatsapp: 'WhatsApp', email: 'Email', table: 'Table row', call: 'Another automation' },
  };
  return {
    label(field, key) {
      if (key === '(none)') return field === 'tag' ? 'No tag' : field === 'assignee' ? 'Unassigned' : '—';
      if (maps[field]) return maps[field].get(key) || '(deleted)';
      if (words[field]) return words[field][key] || key;
      return key;
    },
    idOf(field, value) {
      const m = maps[field];
      if (!m || m.has(value)) return value;
      const lower = String(value).toLowerCase();
      for (const [id, name] of m) if (String(name).toLowerCase() === lower) return id;
      return value;
    },
  };
}

/** Every widget of a spec computed, for this person: `{ [widgetId]: data }`, plus `{ from, to }`. */
export async function computeSpec(user, spec, { range: override = null, now = new Date() } = {}) {
  const me = await member(user);
  if (!me || !me.orgId) throw fail('Not found', 'NOT_FOUND', 404);
  const clean = cleanSpec(spec);
  const range = override && RANGES.includes(override) ? override : clean.range;
  const ranges = clean.widgets.map((w) => resolveRange(w.range || range, now));
  const earliest = new Map();
  clean.widgets.forEach((w, i) => {
    const f = ranges[i].from.getTime();
    earliest.set(w.source, Math.min(earliest.get(w.source) ?? Infinity, f));
  });
  const [seen, names] = await Promise.all([readableIds(me), namesFor(me)]);
  const rowsBy = {};
  await Promise.all([...earliest.entries()].map(async ([source, from]) => {
    rowsBy[source] = await readRows(source, me, seen, new Date(from).toISOString());
  }));
  const data = {};
  clean.widgets.forEach((w, i) => {
    try {
      data[w.id] = computeWidget(w, rowsBy[w.source] || [], { ...ranges[i], names });
      if (rowsBy[w.source] && rowsBy[w.source].length >= MAX_ROWS) data[w.id].capped = MAX_ROWS;
    } catch (err) {
      data[w.id] = { error: err.message };
    }
  });
  const top = resolveRange(range, now);
  return { range, from: top.from, to: top.to, data };
}

/* ─────────────────── stored dashboards ─────────────────── */

const shapeDashboard = (r, me) => ({
  id: r.id,
  name: r.name,
  description: r.description,
  visibility: r.visibility,
  spec: r.spec && typeof r.spec === 'object' ? r.spec : { range: '30d', widgets: [] },
  createdBy: r.created_by_name || null,
  mine: !!me && r.created_by === me.userId,
  canEdit: canEditRow(me, r),
  createdAt: r.created_at,
  updatedAt: r.updated_at,
});

/** The maker, the organization's admin, or whoever may edit everything in it, for an organization's dashboard. */
function canEditRow(me, r) {
  if (!me) return false;
  if (r.created_by === me.userId || me.isPlatformAdmin || isOrgAdmin(me)) return true;
  return r.visibility === 'org' && me.orgAccess === 'edit';
}

async function rowFor(me, idOrName) {
  const key = String(idOrName || '').trim();
  if (!me || !me.orgId || !key) return null;
  const [row] = await sql`
    select d.*, u.username as created_by_name from dashboards d left join users u on u.id = d.created_by
    where d.org_id = ${me.orgId} and (d.id = ${key} or lower(d.name) = lower(${key}))
      and (d.visibility = 'org' or d.created_by = ${me.userId})
    order by (d.id = ${key}) desc, d.updated_at desc limit 1
  `;
  return row || null;
}

export async function listDashboards(user) {
  const me = await member(user);
  if (!me || !me.orgId) return { dashboards: [], canCreate: false };
  const rows = await sql`
    select d.*, u.username as created_by_name from dashboards d left join users u on u.id = d.created_by
    where d.org_id = ${me.orgId} and (d.visibility = 'org' or d.created_by = ${me.userId})
    order by lower(d.name)
  `;
  return { dashboards: rows.map((r) => shapeDashboard(r, me)), canCreate: true };
}

export async function getDashboard(user, idOrName) {
  const me = await member(user);
  const row = await rowFor(me, idOrName);
  return row ? shapeDashboard(row, me) : null;
}

function cleanMeta(input, { partial = false } = {}) {
  const i = input && typeof input === 'object' ? input : {};
  const out = {};
  if (!partial || i.name !== undefined) {
    const name = str(i.name, 200).replace(/\s+/g, ' ');
    if (!name) throw fail('A dashboard needs a name.', 'BAD_DASHBOARD');
    if (name.length > DASH_LIMITS.name) throw fail(`A dashboard's name is at most ${DASH_LIMITS.name} characters.`, 'BAD_DASHBOARD');
    out.name = name;
  }
  if (!partial || i.description !== undefined) out.description = str(i.description, DASH_LIMITS.description);
  if (!partial || i.visibility !== undefined) {
    const v = i.visibility == null ? 'org' : String(i.visibility);
    if (!['org', 'private'].includes(v)) throw fail('visibility is "org" (everyone in the organization) or "private" (only you).', 'BAD_DASHBOARD');
    out.visibility = v;
  }
  return out;
}

/** Anyone in an organization may make dashboards: they only show what each viewer may already see. */
export async function createDashboard(user, input) {
  const me = await member(user);
  if (!me || !me.orgId) throw fail('Not found', 'NOT_FOUND', 404);
  const meta = cleanMeta(input);
  const spec = cleanSpec(input && input.spec);
  const [{ n }] = await sql`select count(*)::int as n from dashboards where org_id = ${me.orgId}`;
  if (n >= DASH_LIMITS.perOrg) throw fail(`An organization has at most ${DASH_LIMITS.perOrg} dashboards.`, 'TOO_MANY', 409);
  const id = randomUUID();
  await sql`
    insert into dashboards (id, org_id, name, description, visibility, spec, created_by)
    values (${id}, ${me.orgId}, ${meta.name}, ${meta.description}, ${meta.visibility}, ${JSON.stringify(spec)}::jsonb, ${me.userId})
  `;
  return getDashboard(user, id);
}

export async function updateDashboard(user, idOrName, patch) {
  const me = await member(user);
  const row = await rowFor(me, idOrName);
  if (!row) throw fail('Dashboard not found', 'NOT_FOUND', 404);
  if (!canEditRow(me, row)) throw fail('You can view this dashboard but not change it. Duplicate it to make your own.', 'READ_ONLY', 403);
  const meta = cleanMeta(patch, { partial: true });
  /* Only its maker turns an organization's dashboard into a private one: nobody else's view may vanish. */
  if (meta.visibility === 'private' && row.visibility === 'org' && row.created_by !== me.userId) {
    throw fail('Only whoever made a dashboard can make it private.', 'READ_ONLY', 403);
  }
  const spec = patch && patch.spec !== undefined ? cleanSpec(patch.spec) : row.spec;
  await sql`
    update dashboards set
      name = ${meta.name ?? row.name}, description = ${meta.description ?? row.description},
      visibility = ${meta.visibility ?? row.visibility}, spec = ${JSON.stringify(spec)}::jsonb, updated_at = now()
    where id = ${row.id}
  `;
  return getDashboard(user, row.id);
}

export async function deleteDashboard(user, idOrName) {
  const me = await member(user);
  const row = await rowFor(me, idOrName);
  if (!row) throw fail('Dashboard not found', 'NOT_FOUND', 404);
  if (!(row.created_by === me.userId || me.isPlatformAdmin || isOrgAdmin(me))) {
    throw fail('Only whoever made a dashboard, or your organization\'s admin, may delete it.', 'READ_ONLY', 403);
  }
  await sql`delete from dashboards where id = ${row.id}`;
  return { ok: true, id: row.id, name: row.name };
}

/**
 * The dashboard every organization has without making one: what came in,
 * what it was tagged, and what is open. Not stored; "Duplicate" makes it yours.
 */
export const OVERVIEW = {
  id: 'overview',
  name: 'Overview',
  description: 'Conversations, tags, runs and issues at a glance.',
  builtIn: true,
  spec: {
    range: '30d',
    widgets: [
      { id: 'conv', type: 'number', title: 'Conversations', source: 'conversations', measure: 'count', size: 1 },
      { id: 'runs', type: 'number', title: 'Automation runs', source: 'runs', measure: 'count', size: 1 },
      { id: 'open', type: 'number', title: 'Open issues', source: 'issues', measure: 'count', filters: [{ field: 'status', op: 'is', value: ['open', 'in_progress'] }], size: 1 },
      { id: 'daily', type: 'line', title: 'Conversations per day', source: 'conversations', measure: 'count', groupBy: 'day', size: 2 },
      { id: 'tags', type: 'bar', title: 'Conversations by tag', source: 'conversations', measure: 'count', groupBy: 'tag', size: 1 },
      { id: 'bots', type: 'pie', title: 'By agent', source: 'conversations', measure: 'count', groupBy: 'chatbot', size: 1 },
      { id: 'runstat', type: 'bar', title: 'Runs by status', source: 'runs', measure: 'count', groupBy: 'status', size: 1 },
      { id: 'sev', type: 'bar', title: 'Issues by severity', source: 'issues', measure: 'count', groupBy: 'severity', splitBy: 'status', size: 1 },
      { id: 'recent', type: 'table', title: 'Latest issues', source: 'issues', measure: 'count', filters: [{ field: 'status', op: 'is_not', value: ['closed'] }], limit: 8, size: 3 },
    ],
  },
};

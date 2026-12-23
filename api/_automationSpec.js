/**
 * What an automation is, as data: its shape, the kinds of step there are, how
 * a value refers to another step's result, and what makes a definition valid.
 *
 * Nothing here touches the database or the network, so the canvas's rules and
 * the engine's rules are the same rules, and a probe can check them directly.
 *
 *   {
 *     name, description,
 *     trigger: { type, config, position },
 *     steps:   [{ id, type, name, config, position, onError, retries }],
 *     edges:   [{ from, port, to }]
 *   }
 *
 * The trigger is the node with id "trigger". An edge leaves a node by one of
 * its ports: most steps have one ("out"); an If has "yes" and "no"; a Switch
 * has one per case and "default"; a Loop has "each" (run for every item) and
 * "done" (run once after the last).
 */

import { queryNames, SQL_LIMITS } from './_sqlQuery.js';

export const TRIGGER_ID = 'trigger';

export const TRIGGERS = {
  manual:   { label: 'Manual run' },
  webhook:  { label: 'Webhook' },
  schedule: { label: 'Schedule' },
  whatsapp: { label: 'WhatsApp message' },
  email:    { label: 'New email' },
  table:    { label: 'New table row' },
  /* Things that happen on the platform itself (api/_automationEvents.js). */
  conversation_end: { label: 'Conversation ended', event: true },
  tag_added:        { label: 'Tag added', event: true },
  analysis_done:    { label: 'Conversation analyzed', event: true },
  campaign_done:    { label: 'Call campaign finished', event: true },
  issue_opened:     { label: 'Issue opened', event: true },
};
export const EVENT_TRIGGERS = Object.keys(TRIGGERS).filter((t) => TRIGGERS[t].event);

/*
 * An automation may start in more than one way. Its first trigger is
 * `trigger` (id "trigger"); any others are `moreTriggers`, each with an id of
 * its own ("trigger_2", "trigger_3" …) and connections out of it like any
 * step's. A run follows the connections of the trigger that started it, and
 * {{trigger.…}} is what that trigger handed in; {{run.trigger}} says which
 * one it was ({{run.triggerType}} its kind).
 */
export const MAX_TRIGGERS = 8;
export const isTriggerId = (id) => /^trigger(_\d{1,2})?$/.test(String(id || ''));
/* A trigger that may appear once: it has one address, or one Run button. */
const ONCE_ONLY = new Set(['webhook', 'manual']);

/** Every trigger of a definition, the first one first: [{ id, type, config, position }]. */
export function triggersOf(def) {
  if (!def) return [];
  const first = def.trigger ? [{ id: TRIGGER_ID, type: def.trigger.type, config: def.trigger.config || {}, position: def.trigger.position }] : [];
  const more = Array.isArray(def.moreTriggers) ? def.moreTriggers.filter((t) => t && isTriggerId(t.id) && t.id !== TRIGGER_ID) : [];
  return [...first, ...more.map((t) => ({ id: t.id, type: t.type, config: t.config || {}, position: t.position }))];
}

/** The definition's trigger with this id (the first one when the id is not one of them). */
export function triggerById(def, id) {
  const all = triggersOf(def);
  return all.find((t) => t.id === id) || all[0] || null;
}

/** Its triggers of one kind. */
export const triggersOfType = (def, type) => triggersOf(def).filter((t) => t.type === type);

export const STEPS = {
  code:   { label: 'Code',           ports: ['out'] },
  http:   { label: 'HTTP request',   ports: ['out'] },
  if:     { label: 'If',             ports: ['yes', 'no'] },
  switch: { label: 'Switch',         ports: null /* its cases, then "default" */ },
  set:    { label: 'Set values',     ports: ['out'] },
  loop:   { label: 'Loop',           ports: ['each', 'done'] },
  parallel: { label: 'Parallel',     ports: null /* its branches, then "done" */ },
  wait:   { label: 'Wait',           ports: ['out'] },
  call:   { label: 'Run automation', ports: ['out'] },
  output: { label: 'Output',         ports: [] },
  whatsapp:     { label: 'Send WhatsApp',   ports: ['out'] },
  approval:     { label: 'Ask for approval', ports: ['yes', 'no', 'timeout'] },
  wa_reply:     { label: 'Wait for WhatsApp reply', ports: ['reply', 'timeout'] },
  email:        { label: 'Send email',      ports: ['out'] },
  email_search: { label: 'Find emails',     ports: ['out'] },
  table:        { label: 'Table',           ports: ['out'] },
  agent:        { label: 'Ask AI Agent',  ports: ['out'] },
  phone_call:   { label: 'Phone call',      ports: ['answered', 'no_answer'] },
  campaign:     { label: 'Call campaign',   ports: ['out'] },
  ai:           { label: 'AI',              ports: ['out'] },
  ocr:          { label: 'Read document',   ports: ['out'] },
  /* One query on a database connection (api/_sqlQuery.js). */
  sql:          { label: 'SQL query',       ports: ['out'] },
  /* A headless browser goes through a site: signs in, fills, clicks, reads (api/_browserRun.js). */
  browser:      { label: 'Browser',         ports: ['out'] },
  /* A document from one of the organization's templates: PDF, Word or Excel (api/_docTemplate.js). */
  document:     { label: 'Create document', ports: ['out'] },
  /* A picture, a presentation or a video made in 8Legs Studio; the run waits for it, parked (api/automation-studio.js). */
  studio:       { label: 'Studio',          ports: ['out'] },
  /* One tool of one of the organization's MCP servers (api/_mcpServers.js). */
  mcp:          { label: 'MCP tool',        ports: ['out'] },
};

/* What a Studio step makes, and how long the run waits for it by default (minutes). */
export const STUDIO_STEP = {
  kinds: ['image', 'presentation', 'video'],
  aspects: ['16:9', '9:16', '1:1', '4:5', '4:3', '3:4'],
  waitMinutes: { image: 10, presentation: 20, video: 30 },
  maxWaitMinutes: 180,
};

/* What a Browser step can do, one action after another. */
export const BROWSER_ACTIONS = ['goto', 'click', 'fill', 'select', 'check', 'press', 'wait', 'read', 'read_table', 'screenshot'];
export const BROWSER_LIMITS = {
  actions: 50, timeoutSeconds: 120, defaultTimeout: 60, minTimeout: 5,
  waitSeconds: 30, readItems: 500, tableRows: 1000, textChars: 8000,
};
const BROWSER_SELECTOR = new Set(['click', 'fill', 'select', 'check', 'read', 'read_table']);
const BROWSER_NAMED = new Set(['read', 'read_table', 'screenshot']);
/* Actions that can send something to the site (a form, a button): the step then changes the world. */
export const BROWSER_ACTS = new Set(['click', 'fill', 'select', 'check', 'press']);
const blankText = (v) => v === undefined || v === null || String(v).trim() === '';

/* Steps that stop the run until something outside it happens. Inside a Loop
   or a Parallel, each item or branch then runs as a pass of its own (see
   api/_automationEngine.js). */
export const PARKING = new Set(['approval', 'wa_reply', 'phone_call', 'campaign', 'studio']);
/* Where an Approval step asks: WhatsApp (yes/no by reply), an email with a
   link, or the app (whoever may edit the automation answers it there). */
export const APPROVAL_CHANNELS = ['whatsapp', 'email', 'app'];

export const LIMITS = {
  steps: 100,
  loopItems: 500,
  waitInlineSeconds: 15,
  waitMaxDays: 30,
  /* "Wait until" a date: how far ahead it may be. */
  waitUntilMaxDays: 400,
  /* "Wait until" a table row holds: the shortest time between looks. */
  waitCheckMinutes: 1,
  callDepth: 4,
  /* A Parallel's branches, and how many items of a Loop may run at once. */
  branches: 10,
  loopConcurrency: 20,
  /* Loops and Parallels inside each other. */
  nesting: 3,
  outputBytes: 1024 * 1024,      /* what one step may hand to the next */
  storedBytes: 200 * 1024,       /* what the run log keeps of it */
  sampleBytes: 40 * 1024,        /* what the editor's field picker keeps of it */
};

/* Step ids are part of every reference to the step, so they stay simple. */
const ID = /^[a-z][a-z0-9_]{0,39}$/;
const RESERVED = new Set([TRIGGER_ID, 'secrets', 'vars', 'item', 'index', 'now', 'run']);

export function portsOf(step) {
  if (!step) return ['out'];
  if (isTriggerId(step.id)) return ['out'];
  if (step.type === 'switch') {
    const cases = Array.isArray(step.config && step.config.cases) ? step.config.cases : [];
    return [...cases.map(c => String(c.id)), 'default'];
  }
  if (step.type === 'parallel') return [...branchesOf(step).map(b => b.id), 'done'];
  if (step.type === 'wait' && step.config && step.config.mode === 'condition') return ['met', 'timeout'];
  return (STEPS[step.type] || {}).ports || ['out'];
}

/** A fresh automation: one trigger, nothing after it. */
export function blankAutomation(name, triggerType = 'manual') {
  return {
    name,
    description: '',
    trigger: { type: triggerType, config: defaultConfig(triggerType, true), position: { x: 80, y: 120 } },
    steps: [],
    edges: [],
  };
}

export function defaultConfig(type, isTrigger = false) {
  if (isTrigger) {
    if (type === 'manual') return { fields: [] };
    if (type === 'webhook') return { respond: 'now', secret: '' };
    if (type === 'schedule') return { mode: 'every', every: 1, unit: 'hours', time: '09:00', days: [0, 1, 2, 3, 4, 5, 6], cron: '0 9 * * *' };
    if (type === 'whatsapp') return { connection: '', match: 'any', text: '', from: '', alsoChatbot: false };
    if (type === 'email') return { connection: '', query: '' };
    if (type === 'table') return { table: '' };
    if (type === 'conversation_end') return { agentIds: [], channels: [], minMessages: 1 };
    if (type === 'tag_added') return { tagIds: [], items: 'conversation' };
    if (type === 'analysis_done') return { agentIds: [], when: 'any', score: 60 };
    if (type === 'campaign_done') return { campaignIds: [], agentIds: [] };
    if (type === 'issue_opened') return { severities: [] };
    return {};
  }
  switch (type) {
    case 'code': return { code: 'def run(**inputs):\n    return {"ok": True}\n', packages: '', inputs: [] };
    case 'http': return { method: 'GET', url: '', params: [], headers: [], auth: { type: 'none' },
                          bodyType: 'none', body: '', form: [], timeout: 30, failOnStatus: true };
    case 'if': return { match: 'all', conditions: [{ left: '', op: 'eq', right: '' }] };
    case 'switch': return { value: '', cases: [{ id: 'case_1', value: '' }] };
    case 'set': return { fields: [{ key: '', value: '' }] };
    case 'loop': return { items: '', concurrency: 1 };
    case 'parallel': return { branches: [{ id: 'branch_1', name: '' }, { id: 'branch_2', name: '' }], wait: 'all' };
    case 'wait': return { amount: 5, unit: 'minutes' };
    case 'call': return { automationId: '', fields: [] };
    case 'output': return { fields: [{ key: 'result', value: '' }] };
    case 'whatsapp': return { connection: '', to: '', text: '' };
    case 'approval': return { channel: 'whatsapp', connection: '', to: '', subject: '', text: '', fields: [], timeoutHours: 24 };
    case 'wa_reply': return { connection: '', from: '', amount: 1, unit: 'hours' };
    case 'email': return { connection: '', to: '', cc: '', subject: '', body: '', html: false, attachments: '' };
    case 'email_search': return { connection: '', query: '', limit: 10 };
    case 'table': return { table: '', action: 'find', q: '', limit: 20, rowId: '', fields: [] };
    case 'agent': return { agentId: '', message: '', variables: [] };
    case 'phone_call': return { agentId: '', from: '', to: '', name: '', variables: [], goal: '', opening: '', outcomes: [], fields: [],
                                language: 'he', attempts: 1, retryMinutes: 30, onlyInHours: false, waitHours: 24 };
    case 'campaign': return { agentId: '', from: '', people: '', phoneColumn: '', nameColumn: '', variableColumns: [], table: '', rowValues: [],
                              name: '', kind: 'service', consent: false, goal: '', opening: '', outcomes: [], fields: [], language: 'he',
                              attempts: 3, retryMinutes: 120, maxConcurrent: 3, onlyInHours: true, waitDays: 7 };
    case 'ai': return { prompt: '', json: false, model: '' };
    case 'ocr': return { document: '', mode: 'auto', model: '', name: '' };
    case 'sql': return { connection: '', query: '', params: [], limit: SQL_LIMITS.defaultRows, timeout: SQL_LIMITS.defaultTimeout };
    case 'browser': return { url: '', actions: [], timeout: BROWSER_LIMITS.defaultTimeout };
    case 'document': return { template: '', fields: [], from: '', fileName: '' };
    case 'mcp': return { server: '', tool: '', arguments: '', timeout: 60, failOnError: true };
    case 'studio': return { kind: 'image', words: '', brandKit: '', model: 'auto', aspect: '', count: 1, slides: 8, seconds: 8, improve: true, waitMinutes: 0 };
    default: return {};
  }
}

/* ─────────────────── references: {{ step.field }} ─────────────────── */

const EXPR = /\{\{\s*([^{}]+?)\s*\}\}/g;
const WHOLE = /^\s*\{\{\s*([^{}]+?)\s*\}\}\s*$/;

/** "http_1.body.items[0].name" → ['http_1', 'body', 'items', 0, 'name'] */
export function parsePath(path) {
  const out = [];
  const re = /([^.[\]]+)|\[(\d+)\]/g;
  let m;
  while ((m = re.exec(String(path)))) out.push(m[2] !== undefined ? Number(m[2]) : m[1]);
  return out;
}

export function lookup(scope, path) {
  let at = scope;
  for (const key of parsePath(path)) {
    if (at === null || at === undefined) return undefined;
    at = at[key];
  }
  return at;
}

function asText(value) {
  if (value === undefined || value === null) return '';
  if (typeof value === 'object') return JSON.stringify(value);
  return String(value);
}

/**
 * Fills the references in a value from `scope`.
 *
 * A string that is nothing but one reference becomes the thing it refers to,
 * with its type kept — a number stays a number, a list stays a list. A
 * reference inside a longer string is written into it as text.
 */
export function resolve(value, scope) {
  if (typeof value === 'string') {
    const whole = WHOLE.exec(value);
    if (whole) {
      const found = lookup(scope, whole[1]);
      return found === undefined ? null : found;
    }
    return value.replace(EXPR, (_, path) => asText(lookup(scope, path)));
  }
  if (Array.isArray(value)) return value.map(v => resolve(v, scope));
  if (value && typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) out[k] = resolve(v, scope);
    return out;
  }
  return value;
}

/** Every step a value refers to, e.g. to warn about a reference to nothing. */
export function referencesIn(value, found = new Set()) {
  if (typeof value === 'string') {
    for (const m of value.matchAll(EXPR)) {
      const [root] = parsePath(m[1]);
      if (root !== undefined) found.add(String(root));
    }
  } else if (Array.isArray(value)) {
    value.forEach(v => referencesIn(v, found));
  } else if (value && typeof value === 'object') {
    Object.values(value).forEach(v => referencesIn(v, found));
  }
  return found;
}

/**
 * A JSON body written as text, with references in it.
 *
 * A reference inside a string — `{"name": "Hi {{trigger.name}}"}` — is filled
 * after the text is parsed, so a value with a quote in it cannot break the
 * JSON. A bare one — `{"count": {{trigger.count}}}` — is not JSON as written;
 * it is read as standing for the whole value, type and all.
 */
export function resolveJsonText(text, scope) {
  const raw = String(text || '').trim();
  if (!raw) return undefined;
  let out = '';
  let inString = false;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (inString) {
      out += ch;
      if (ch === '\\') { out += raw[++i] ?? ''; continue; }
      if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') { inString = true; out += ch; continue; }
    if (ch === '{' && raw[i + 1] === '{') {
      const close = raw.indexOf('}}', i + 2);
      if (close !== -1) {
        out += JSON.stringify(`{{${raw.slice(i + 2, close)}}}`);
        i = close + 1;
        continue;
      }
    }
    out += ch;
  }
  let parsed;
  try { parsed = JSON.parse(out); }
  catch (err) { throw new Error(`The JSON body is not valid JSON: ${err.message}`); }
  return resolve(parsed, scope);
}

/* ─────────────────── the graph ─────────────────── */

export const edgeKey = (e) => `${e.from}|${e.port || 'out'}|${e.to}`;

/*
 * Loops and Parallels hold steps of their own: a Loop the steps reached from
 * its "each" port, a Parallel the steps reached from each of its branches.
 * Those steps run once per item, or once in their branch, and nothing outside
 * may lead into them; the steps after "done" are outside again.
 */
export const CONTAINERS = new Set(['loop', 'parallel']);

/** A Parallel's branches: [{ id, name }], as many as it may have. */
export function branchesOf(step) {
  const list = Array.isArray(step && step.config && step.config.branches) ? step.config.branches : [];
  return list.slice(0, LIMITS.branches).map(b => ({ id: String((b && b.id) || ''), name: String((b && b.name) || '') }));
}

/** The ports of a container that lead inside it. */
export const innerPorts = (step) => (step.type === 'loop' ? ['each'] : step.type === 'parallel' ? branchesOf(step).map(b => b.id) : []);

function reachFrom(edges, starts, self) {
  const body = new Set();
  const queue = [...starts];
  while (queue.length) {
    const id = queue.shift();
    if (body.has(id) || id === self) continue;
    body.add(id);
    for (const e of edges) if (e.from === id) queue.push(e.to);
  }
  return body;
}

/**
 * Which steps belong to each Loop and Parallel: `{ containerId: Set(stepIds) }`.
 * One inside another's body is in the outer set, and its own body is too.
 */
export function containerBodies(def) {
  const out = {};
  const edges = def.edges || [];
  for (const step of def.steps || []) {
    if (!CONTAINERS.has(step.type)) continue;
    const ports = innerPorts(step);
    out[step.id] = reachFrom(edges, edges.filter(e => e.from === step.id && ports.includes(e.port)).map(e => e.to), step.id);
  }
  return out;
}

/** Each branch of each Parallel: `{ parallelId: { branchId: Set(stepIds) } }`. */
export function branchBodies(def) {
  const out = {};
  const edges = def.edges || [];
  for (const step of def.steps || []) {
    if (step.type !== 'parallel') continue;
    out[step.id] = {};
    for (const b of branchesOf(step)) {
      out[step.id][b.id] = reachFrom(edges, edges.filter(e => e.from === step.id && e.port === b.id).map(e => e.to), step.id);
    }
  }
  return out;
}

/** Only the loops of containerBodies. */
export function loopBodies(def) {
  const all = containerBodies(def);
  const loops = new Set((def.steps || []).filter(s => s.type === 'loop').map(s => s.id));
  return Object.fromEntries(Object.entries(all).filter(([id]) => loops.has(id)));
}

/** The innermost Loop or Parallel each step sits in, or null: `{ stepId: containerId | null }`. */
export function ownerOf(def) {
  const bodies = containerBodies(def);
  const owner = {};
  for (const step of def.steps || []) {
    let best = null;
    for (const [loopId, body] of Object.entries(bodies)) {
      if (!body.has(step.id)) continue;
      if (best === null || bodies[best].has(loopId)) best = loopId;   /* the deeper one wins */
    }
    owner[step.id] = best;
  }
  return owner;
}

/** For a step whose innermost container is a Parallel, the branch it is in: `{ stepId: branchId }`. */
export function branchOfStep(def, owner = ownerOf(def)) {
  const branches = branchBodies(def);
  const out = {};
  for (const step of def.steps || []) {
    const of = owner[step.id] && branches[owner[step.id]];
    if (!of) continue;
    for (const [branchId, body] of Object.entries(of)) if (body.has(step.id)) { out[step.id] = branchId; break; }
  }
  return out;
}

/** Does this step stop the run until something outside it happens (or for long)? */
export const stepParks = (step) => !!step && (PARKING.has(step.type) || (step.type === 'wait' && waitParks(step.config)));

/**
 * The containers that hold a step that parks: their items or branches run as
 * passes of their own, so each can wait by itself. `{ containerId: true }`.
 */
export function parkedContainers(def, bodies = containerBodies(def)) {
  const byId = new Map((def.steps || []).map(s => [s.id, s]));
  const out = {};
  for (const [id, body] of Object.entries(bodies)) {
    if ([...body].some(x => stepParks(byId.get(x)))) out[id] = true;
  }
  return out;
}

function hasCycle(ids, edges) {
  const out = new Map(ids.map(id => [id, []]));
  for (const e of edges) if (out.has(e.from) && out.has(e.to)) out.get(e.from).push(e.to);
  const state = new Map();
  const visit = (id) => {
    if (state.get(id) === 2) return false;
    if (state.get(id) === 1) return true;
    state.set(id, 1);
    for (const next of out.get(id)) if (visit(next)) return true;
    state.set(id, 2);
    return false;
  };
  return ids.some(visit);
}

/**
 * Tidies a definition into the stored shape and says what is wrong with it.
 *
 * `errors` stop a publish and a run. `warnings` are things worth a look that
 * do not: a step nothing leads to, a reference to a step that does not exist.
 */
export function checkAutomation(input) {
  const errors = [];
  const incomplete = [];
  const warnings = [];
  const src = input && typeof input === 'object' ? input : {};

  const name = String(src.name || '').trim().slice(0, 80);
  if (!name) errors.push('The automation needs a name');

  const t = src.trigger && typeof src.trigger === 'object' ? src.trigger : {};
  if (!TRIGGERS[t.type]) errors.push(`Unknown trigger "${t.type || ''}" — use one of ${Object.keys(TRIGGERS).join(', ')}`);
  const trigger = {
    type: TRIGGERS[t.type] ? t.type : 'manual',
    config: t.config && typeof t.config === 'object' ? t.config : {},
    position: position(t.position, 80, 120),
  };
  const moreTriggers = [];
  const triggerIds = new Set([TRIGGER_ID]);
  const extra = Array.isArray(src.moreTriggers) ? src.moreTriggers : [];
  if (extra.length + 1 > MAX_TRIGGERS) errors.push(`An automation has at most ${MAX_TRIGGERS} triggers`);
  extra.slice(0, MAX_TRIGGERS - 1).forEach((x, i) => {
    const id = String((x && x.id) || '');
    if (!isTriggerId(id) || id === TRIGGER_ID) { errors.push(`Trigger ${i + 2}: its id must be trigger_2, trigger_3 and so on`); return; }
    if (triggerIds.has(id)) { errors.push(`Two triggers are called "${id}"`); return; }
    if (!TRIGGERS[x.type]) { errors.push(`${id}: unknown trigger "${x.type || ''}"`); return; }
    triggerIds.add(id);
    moreTriggers.push({
      id, type: x.type,
      config: x.config && typeof x.config === 'object' ? x.config : {},
      position: position(x.position, 80, 260 + i * 140),
    });
  });
  for (const type of ONCE_ONLY) {
    if ([trigger, ...moreTriggers].filter((x) => x.type === type).length > 1) {
      errors.push(`An automation can have one ${TRIGGERS[type].label} trigger`);
    }
  }

  const steps = [];
  const seen = new Set();
  const list = Array.isArray(src.steps) ? src.steps : [];
  if (list.length > LIMITS.steps) errors.push(`An automation holds at most ${LIMITS.steps} steps`);
  list.slice(0, LIMITS.steps).forEach((s, i) => {
    const id = String((s && s.id) || '');
    if (!ID.test(id)) { errors.push(`Step ${i + 1}: the id "${id}" must be lowercase letters, digits and _`); return; }
    if (RESERVED.has(id) || isTriggerId(id)) { errors.push(`Step ${i + 1}: "${id}" is a reserved name`); return; }
    if (seen.has(id)) { errors.push(`Two steps are called "${id}"`); return; }
    if (!STEPS[s.type]) { errors.push(`${id}: unknown step type "${s.type || ''}"`); return; }
    seen.add(id);
    steps.push({
      id, type: s.type,
      name: String(s.name || '').slice(0, 80),
      config: s.config && typeof s.config === 'object' ? s.config : {},
      position: position(s.position, 320 + i * 40, 120 + i * 40),
      onError: s.onError === 'continue' ? 'continue' : 'stop',
      retries: Math.max(0, Math.min(3, Number(s.retries) || 0)),
    });
  });

  const byId = new Map(steps.map(s => [s.id, s]));
  const edges = [];
  const edgeSeen = new Set();
  for (const e of Array.isArray(src.edges) ? src.edges : []) {
    const edge = { from: String((e && e.from) || ''), port: String((e && e.port) || 'out'), to: String((e && e.to) || '') };
    const from = triggerIds.has(edge.from) ? { id: edge.from } : byId.get(edge.from);
    if (!from || !byId.has(edge.to)) continue;                       /* an edge to a deleted step */
    if (!portsOf(from).includes(edge.port)) continue;                /* an edge from a deleted case */
    if (edge.from === edge.to || edgeSeen.has(edgeKey(edge))) continue;
    edgeSeen.add(edgeKey(edge));
    edges.push(edge);
  }

  const def = { name, description: String(src.description || '').slice(0, 400), trigger, ...(moreTriggers.length ? { moreTriggers } : {}), steps, edges };

  /* Steps written by hand or by a program come without a place on the canvas. */
  const unplaced = new Set(list.filter(s => s && !validPosition(s.position)).map(s => String(s.id)));
  if (unplaced.size) {
    const placed = layout(def);
    for (const s of steps) if (unplaced.has(s.id) && placed[s.id]) s.position = placed[s.id];
  }

  if (hasCycle([...triggerIds, ...steps.map(s => s.id)], edges)) {
    errors.push('The steps connect in a circle. To repeat steps, use a Loop.');
    return { automation: def, errors, warnings, structural: errors };
  }

  /* A Loop's or a Parallel's steps are its own: nothing outside may lead into them. */
  const bodies = containerBodies(def);
  for (const [loopId, body] of Object.entries(bodies)) {
    const box = byId.get(loopId);
    const inner = innerPorts(box);
    for (const e of edges) {
      if (!body.has(e.to)) continue;
      const fromInside = body.has(e.from) || (e.from === loopId && inner.includes(e.port));
      if (!fromInside) {
        errors.push(box.type === 'parallel'
          ? `"${label(byId.get(e.to))}" runs in a branch of "${label(box)}", so only steps in that branch can lead to it`
          : `"${label(byId.get(e.to))}" runs inside the loop "${label(box)}", so only steps in that loop can lead to it`);
      }
    }
    for (const id of body) {
      if (byId.get(id).type === 'output') {
        errors.push(box.type === 'parallel'
          ? `"${label(byId.get(id))}" is an Output inside a branch of "${label(box)}". Put it after its "done".`
          : `"${label(byId.get(id))}" is an Output inside a loop. Put it after the loop's "done".`);
      }
    }
  }
  /* A Parallel's branches stay apart: they meet again at its "done". */
  for (const [parallelId, branches] of Object.entries(branchBodies(def))) {
    const seenIn = new Map();
    for (const [branchId, body] of Object.entries(branches)) {
      for (const id of body) {
        if (seenIn.has(id) && seenIn.get(id) !== branchId) {
          errors.push(`"${label(byId.get(id))}" is reached from two branches of "${label(byId.get(parallelId))}". Branches do not meet: what comes after them goes on from its "done".`);
        }
        seenIn.set(id, branchId);
      }
      if (!body.size) {
        const b = branchesOf(byId.get(parallelId)).find(x => x.id === branchId);
        warnings.push(`The branch "${(b && b.name) || branchId}" of "${label(byId.get(parallelId))}" leads nowhere`);
      }
    }
  }
  /* How deep Loops and Parallels sit inside each other. */
  const owner = ownerOf(def);
  for (const s of steps) {
    if (!CONTAINERS.has(s.type)) continue;
    let deep = 1;
    for (let at = owner[s.id]; at && deep <= LIMITS.nesting; at = owner[at]) deep++;
    if (deep > LIMITS.nesting) {
      errors.push(`"${label(s)}" sits inside ${deep - 1} Loops or Parallels. They go at most ${LIMITS.nesting} deep inside each other.`);
    }
  }

  const reached = new Set(edges.map(e => e.to));
  for (const s of steps) {
    if (!reached.has(s.id)) warnings.push(`Nothing leads to "${label(s)}", so it never runs`);
    for (const ref of referencesIn(s.config)) {
      if (!RESERVED.has(ref) && !byId.has(ref)) warnings.push(`"${label(s)}" refers to "${ref}", which is not a step`);
    }
    for (const problem of configProblems(s)) incomplete.push(`${label(s)}: ${problem}`);
  }
  for (const problem of triggerProblems(trigger)) incomplete.push(`Trigger: ${problem}`);
  moreTriggers.forEach((x, i) => {
    for (const problem of triggerProblems(x)) incomplete.push(`Trigger ${i + 2}: ${problem}`);
    if (!edges.some((e) => e.from === x.id)) warnings.push(`Trigger ${i + 2} leads nowhere, so a run it starts does nothing`);
  });

  /* `structural` is what is wrong with the shape; the rest of `errors` is
     settings not filled in yet. A draft may be saved with the second kind. */
  return { automation: def, errors: [...errors, ...incomplete], warnings, structural: errors };
}

const label = (s) => (s && (s.name || s.id)) || '';

const validPosition = (p) => !!p && typeof p === 'object' && Number.isFinite(Number(p.x)) && Number.isFinite(Number(p.y));

function position(p, x, y) {
  return validPosition(p) ? { x: Math.round(Number(p.x)), y: Math.round(Number(p.y)) } : { x, y };
}

/**
 * A place for every step, in columns that read left to right from the
 * trigger: a step sits one column after the furthest step that leads to it.
 * Returns `{ stepId: { x, y } }`. Steps nothing leads to go in a last column.
 */
export function layout(def, { colWidth = 326, rowHeight = 118 } = {}) {
  const origin = def.trigger.position || { x: 80, y: 120 };
  const steps = def.steps || [];
  const edges = def.edges || [];
  const depth = Object.fromEntries(triggersOf(def).map((t) => [t.id, 0]));
  /* Longest path from the trigger; the graph has no circles, so this settles. */
  for (let pass = 0; pass <= steps.length; pass++) {
    let moved = false;
    for (const e of edges) {
      if (depth[e.from] === undefined) continue;
      if (depth[e.to] === undefined || depth[e.to] < depth[e.from] + 1) { depth[e.to] = depth[e.from] + 1; moved = true; }
    }
    if (!moved) break;
  }
  const last = Math.max(0, ...Object.values(depth));
  const columns = {};
  /* Within a column, a step follows the order of the connection that reaches it. */
  const rank = (id) => {
    const i = edges.findIndex(e => e.to === id);
    return i === -1 ? Number.MAX_SAFE_INTEGER : i;
  };
  for (const s of steps) {
    const col = depth[s.id] === undefined ? last + 1 : depth[s.id];
    (columns[col] = columns[col] || []).push(s.id);
  }
  const out = {};
  for (const [col, ids] of Object.entries(columns)) {
    ids.sort((a, b) => rank(a) - rank(b));
    ids.forEach((id, row) => {
      out[id] = { x: origin.x + Number(col) * colWidth, y: Math.round(origin.y + (row - (ids.length - 1) / 2) * rowHeight) };
    });
  }
  return out;
}

export function waitSeconds(config) {
  const n = Number(config && config.amount);
  if (!Number.isFinite(n) || n < 0) return 0;
  const unit = { seconds: 1, minutes: 60, hours: 3600, days: 86400 }[config.unit] || 60;
  return Math.round(n * unit);
}

/* ─────────────────── "wait until" ─────────────────── */

/*
 * A Wait step waits in one of three ways (config.mode):
 *   for        amount + unit, as it always has (the default)
 *   until      until a date and time: `at` (often a reference, such as an
 *              appointment's date in a table row), moved by `offsetAmount`
 *              `offsetUnit` `offsetDir` ("before"/"after") — a day before the
 *              appointment. A time already past goes on at once (late: true).
 *   condition  until a row of a table holds `conditions` (as an If's, where
 *              {{row.<column>}} is the row as it is now), looked at every
 *              `every` minutes; by "met" when it holds, by "timeout" after
 *              amount + unit.
 */
export const WAIT_MODES = ['for', 'until', 'condition'];
export const waitMode = (config) => (WAIT_MODES.includes(config && config.mode) ? config.mode : 'for');
/** Does a Wait step with these settings park the run (rather than pause in place)? */
export const waitParks = (config) => waitMode(config) !== 'for' || waitSeconds(config) > LIMITS.waitInlineSeconds;

export const WAIT_ZONE = 'Asia/Jerusalem';

/* How far ahead of UTC a time zone is at an instant, in ms. */
function zoneOffset(ts, zone) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
    timeZone: zone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
  }).formatToParts(new Date(ts)).map((p) => [p.type, p.value]));
  const asUtc = Date.UTC(+parts.year, +parts.month - 1, +parts.day, +parts.hour % 24, +parts.minute, +parts.second);
  return asUtc - Math.floor(ts / 1000) * 1000;
}
const realDay = (y, mo, d) => mo >= 1 && mo <= 12 && d >= 1 && new Date(Date.UTC(y, mo - 1, d)).getUTCDate() === d;
/* A wall-clock time in a zone, as an instant. */
function zoned(y, mo, d, h, mi, sec, zone) {
  const guess = Date.UTC(y, mo - 1, d, h, mi, sec);
  const first = guess - zoneOffset(guess, zone);
  return guess - zoneOffset(first, zone);
}

/**
 * A date and time as a person or a table writes it, as an instant (ms), or
 * null. ISO with a zone is taken as it is; without one, and day-first dates
 * (24/12/2026 09:30, 24.12.2026), are Israel time. A date alone is its
 * midnight. A number is ms since 1970 (or seconds, when it is small).
 */
export function parseWhen(value, zone = WAIT_ZONE) {
  if (value === null || value === undefined || value === '') return null;
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value.getTime();
  if (typeof value === 'number') return Number.isFinite(value) ? (value < 1e11 ? value * 1000 : value) : null;
  const text = String(value).trim();
  if (/^\d{9,13}$/.test(text)) return parseWhen(Number(text), zone);
  const time = (rest) => {
    const m = String(rest || '').trim().match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?$/);
    return rest && !m ? null : m ? [Number(m[1]), Number(m[2]), Number(m[3] || 0)] : [0, 0, 0];
  };
  let m = text.match(/^(\d{4})-(\d{1,2})-(\d{1,2})(?:[T ](\d{1,2}:\d{2}(?::\d{2})?)(\.\d+)?)?\s*(Z|[+-]\d{2}:?\d{2})?$/i);
  if (m) {
    if (m[6]) { const t = Date.parse(text.replace(' ', 'T')); return Number.isNaN(t) ? null : t; }
    const hm = time(m[4]);
    if (!hm) return null;
    const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
    if (!realDay(y, mo, d) || hm[0] > 23 || hm[1] > 59) return null;
    return zoned(y, mo, d, ...hm, zone);
  }
  m = text.match(/^(\d{1,2})[/.](\d{1,2})[/.](\d{2,4})(?:[ ,T]+(\d{1,2}:\d{2}(?::\d{2})?))?$/);
  if (m) {
    const hm = time(m[4]);
    if (!hm) return null;
    const y = m[3].length === 2 ? 2000 + Number(m[3]) : Number(m[3]);
    const [d, mo] = [Number(m[1]), Number(m[2])];
    if (!realDay(y, mo, d) || hm[0] > 23 || hm[1] > 59) return null;
    return zoned(y, mo, d, ...hm, zone);
  }
  const t = Date.parse(text);
  return Number.isNaN(t) ? null : t;
}

/** When a "wait until" step's time comes (ms), or null when `at` is not a date. */
export function waitTarget(config) {
  const at = parseWhen(config && config.at);
  if (at === null) return null;
  const shift = waitSeconds({ amount: config.offsetAmount, unit: config.offsetUnit || 'days' }) * 1000;
  return config.offsetDir === 'after' ? at + shift : at - shift;
}

function triggerProblems(trigger) {
  const c = trigger.config || {};
  if (trigger.type === 'schedule') {
    if (c.mode === 'cron') {
      if (String(c.cron || '').trim().split(/\s+/).length !== 5) return ['a cron schedule has five parts, like "0 9 * * *"'];
    } else if (c.mode === 'daily') {
      if (!/^\d{1,2}:\d{2}$/.test(String(c.time || ''))) return ['pick the time of day, like 09:00'];
      if (!Array.isArray(c.days) || !c.days.length) return ['pick at least one day'];
    } else if (!(Number(c.every) >= 1)) {
      return ['"every" must be 1 or more'];
    }
  }
  if (trigger.type === 'whatsapp' || trigger.type === 'email') {
    if (!String(c.connection || '').trim()) return ['pick the connection to listen on'];
    if (trigger.type === 'whatsapp' && c.match && c.match !== 'any' && !String(c.text || '').trim()) return ['say which text to look for'];
  }
  if (trigger.type === 'table' && !c.table) return ['pick the table to watch'];
  if (trigger.type === 'analysis_done' && c.when && c.when !== 'any') {
    const n = Number(c.score);
    if (!Number.isFinite(n) || n < 0 || n > 100) return ['the score to compare with is from 0 to 100'];
  }
  if (trigger.type === 'conversation_end' && c.minMessages !== undefined && !(Number(c.minMessages) >= 0)) {
    return ['the fewest messages is a number, 0 or more'];
  }
  return [];
}

function configProblems(step) {
  const c = step.config || {};
  switch (step.type) {
    case 'code':
      return String(c.code || '').trim() ? [] : ['has no code'];
    case 'http':
      return String(c.url || '').trim() ? [] : ['needs a URL'];
    case 'if':
      return Array.isArray(c.conditions) && c.conditions.length ? [] : ['needs at least one condition'];
    case 'switch': {
      const cases = Array.isArray(c.cases) ? c.cases : [];
      const ids = cases.map(x => String(x.id));
      if (ids.some(id => !ID.test(id) || id === 'default')) return ['every case needs a simple id'];
      return new Set(ids).size === ids.length ? [] : ['two cases share an id'];
    }
    case 'loop': {
      const out = String(c.items || '').trim() ? [] : ['needs the list to go over'];
      if (c.concurrency !== undefined && c.concurrency !== '' && !(Number.isInteger(Number(c.concurrency)) && Number(c.concurrency) >= 1 && Number(c.concurrency) <= LIMITS.loopConcurrency)) {
        out.push(`runs 1 to ${LIMITS.loopConcurrency} items at once`);
      }
      return out;
    }
    case 'parallel': {
      const raw = Array.isArray(c.branches) ? c.branches : [];
      const ids = raw.map(b => String((b && b.id) || ''));
      const out = [];
      if (raw.length < 2) out.push('needs at least two branches');
      if (raw.length > LIMITS.branches) out.push(`has at most ${LIMITS.branches} branches`);
      if (ids.some(id => !ID.test(id) || id === 'done')) out.push('every branch needs a simple id (lowercase letters, digits and _)');
      if (new Set(ids).size !== ids.length) out.push('two branches share an id');
      if (c.wait !== undefined && !['all', 'any'].includes(c.wait)) out.push('goes on when "all" branches finish, or "any" (the first)');
      return out;
    }
    case 'wait': {
      const mode = waitMode(c);
      const out = [];
      if (mode === 'until') {
        if (!String(c.at ?? '').trim()) out.push('needs the date and time to wait for');
        const off = Number(c.offsetAmount || 0);
        if (!Number.isFinite(off) || off < 0) out.push('the time before or after is a number, 0 or more');
        return out;
      }
      if (mode === 'condition') {
        if (!c.table) out.push('pick the table to look in');
        if (!String(c.rowId || '').trim()) out.push('needs the row to watch, such as {{trigger.rowId}}');
        if (!Array.isArray(c.conditions) || !c.conditions.length) out.push('needs at least one condition');
        if (!(Number(c.every ?? 5) >= LIMITS.waitCheckMinutes)) out.push(`looks at the row at most once a minute`);
        if (waitSeconds(c) < 60) out.push('needs how long to wait before giving up');
      }
      if (waitSeconds(c) > LIMITS.waitMaxDays * 86400) out.push(`can wait at most ${LIMITS.waitMaxDays} days`);
      return out;
    }
    case 'call':
      return c.automationId ? [] : ['pick the automation to run'];
    case 'whatsapp': {
      const out = [];
      if (!String(c.connection || '').trim()) out.push('pick the WhatsApp connection to send from');
      if (!String(c.to || '').trim()) out.push('needs who to send to');
      if (!String(c.text || '').trim()) out.push('needs the text to send');
      return out;
    }
    case 'approval': {
      const out = [];
      const channel = APPROVAL_CHANNELS.includes(c.channel) ? c.channel : 'whatsapp';
      if (c.channel !== undefined && !APPROVAL_CHANNELS.includes(c.channel)) out.push('the channel is whatsapp, email or app');
      if (channel === 'whatsapp' && !String(c.connection || '').trim()) out.push('pick the WhatsApp connection to send from');
      if (channel === 'email' && !String(c.connection || '').trim()) out.push('pick the mailbox to send from');
      if (channel !== 'app' && !String(c.to || '').trim()) out.push('needs who to ask');
      if (!String(c.text || '').trim()) out.push('needs the question to ask');
      const keys = (Array.isArray(c.fields) ? c.fields : []).map((f) => String((f && f.key) || '').trim()).filter(Boolean);
      if (keys.some((k) => !/^[A-Za-z_][A-Za-z0-9_]{0,39}$/.test(k))) out.push('a field to edit is named with letters, digits and _');
      if (new Set(keys).size !== keys.length) out.push('two fields to edit share a name');
      return out;
    }
    case 'wa_reply': {
      const out = [];
      if (!String(c.connection || '').trim()) out.push('pick the WhatsApp connection to listen on');
      if (!String(c.from || '').trim()) out.push('needs whose reply to wait for');
      if (waitSeconds(c) < 10) out.push('needs how long to wait for the reply');
      if (waitSeconds(c) > LIMITS.waitMaxDays * 86400) out.push(`can wait at most ${LIMITS.waitMaxDays} days`);
      return out;
    }
    case 'email': {
      const out = [];
      if (!String(c.connection || '').trim()) out.push('pick the mailbox to send from');
      if (!String(c.to || '').trim()) out.push('needs who to send to');
      return out;
    }
    case 'email_search':
      return String(c.connection || '').trim() ? [] : ['pick the mailbox to look in'];
    case 'table': {
      if (!c.table) return ['pick the table'];
      if (!['find', 'add', 'update'].includes(c.action || 'find')) return ['the action is find, add or update'];
      if (c.action === 'update' && !String(c.rowId || '').trim()) return ['needs the row to update'];
      return [];
    }
    case 'agent': {
      const out = [];
      if (!c.agentId) out.push('pick the AI Agent to ask');
      if (!String(c.message || '').trim()) out.push('needs what to ask');
      return out;
    }
    case 'phone_call': {
      const out = [];
      if (!c.agentId) out.push('pick the AI Agent that talks');
      if (!String(c.to || '').trim()) out.push('needs the phone number to call');
      return out;
    }
    case 'campaign': {
      const out = [];
      if (!c.agentId) out.push('pick the AI Agent that talks');
      const p = c.people;
      if (p === undefined || p === null || (typeof p === 'string' && !p.trim()) || (Array.isArray(p) && !p.length)) out.push('needs the people to call, such as {{trigger.attachments}} (an Excel file that came by email)');
      if (c.kind !== undefined && !['service', 'marketing'].includes(c.kind)) out.push('kind is "service" or "marketing"');
      if (c.kind === 'marketing' && c.consent !== true) out.push('a marketing campaign needs the declaration that everyone on the list agreed in writing to be called');
      const days = Number(c.waitDays ?? 7);
      if (!(days > 0) || days > LIMITS.waitMaxDays) out.push(`waits for the campaign between a few hours and ${LIMITS.waitMaxDays} days`);
      return out;
    }
    case 'ai':
      return String(c.prompt || '').trim() ? [] : ['needs a prompt'];
    case 'mcp': {
      const out = [];
      if (!String(c.server || '').trim()) out.push('needs one of the organization\'s MCP servers');
      if (!String(c.tool || '').trim()) out.push('needs the tool to run');
      if (typeof c.arguments === 'string' && c.arguments.trim()) {
        try { resolveJsonText(c.arguments, {}); } catch { out.push('its arguments are not JSON: { "name": "value", "other": "{{trigger.body.x}}" }'); }
      } else if (c.arguments !== undefined && c.arguments !== null && c.arguments !== '' && (typeof c.arguments !== 'object' || Array.isArray(c.arguments))) {
        out.push('its arguments are an object: { "name": value }');
      }
      const t = c.timeout;
      if (t !== undefined && t !== null && t !== '' && !(Number(t) >= 1 && Number(t) <= 120)) out.push('waits 1 to 120 seconds for the tool');
      return out;
    }
    case 'studio': {
      const out = [];
      /* A number written as a {{reference}} is checked when the run gets to it. */
      const bad = (v, lo, hi) => v !== undefined && v !== null && v !== '' && !/\{\{/.test(String(v)) && !(Number.isInteger(Number(v)) && Number(v) >= lo && Number(v) <= hi);
      if (!STUDIO_STEP.kinds.includes(c.kind)) out.push('makes a picture ("image"), a "presentation" or a "video"');
      if (blankText(c.words)) out.push('needs the words to make it from: what it shows, for whom, in which language');
      if (c.aspect && !STUDIO_STEP.aspects.includes(c.aspect)) out.push(`aspect is one of ${STUDIO_STEP.aspects.join(', ')}`);
      if (c.kind === 'image' && bad(c.count, 1, 4)) out.push('makes 1 to 4 pictures');
      if (c.kind === 'presentation' && bad(c.slides, 3, 25)) out.push('a presentation has 3 to 25 slides');
      if (c.kind === 'video' && bad(c.seconds, 2, 45)) out.push('a video is 2 to 45 seconds long');
      if (bad(c.waitMinutes, 0, STUDIO_STEP.maxWaitMinutes)) out.push(`waits at most ${STUDIO_STEP.maxWaitMinutes} minutes for it (0: ${STUDIO_STEP.waitMinutes.image} for a picture, ${STUDIO_STEP.waitMinutes.presentation} for a presentation, ${STUDIO_STEP.waitMinutes.video} for a video)`);
      return out;
    }
    case 'ocr': {
      const out = [];
      const d = c.document;
      if (d === undefined || d === null || (typeof d === 'string' && !d.trim())) out.push('needs the document to read, such as {{trigger.file}}');
      if (c.mode !== undefined && !['auto', 'ai'].includes(c.mode)) out.push('mode is "auto" or "ai"');
      return out;
    }
    case 'sql': {
      const out = [];
      if (!String(c.connection || '').trim()) out.push('pick the database connection');
      const q = String(c.query || '');
      if (!q.trim()) out.push('needs the query to run');
      if (q.length > SQL_LIMITS.queryChars) out.push(`the query is longer than ${SQL_LIMITS.queryChars} characters`);
      if (/\{\{/.test(q)) out.push('puts values in as parameters, never into the query\'s text: write :name in the query and give name its value under Parameters, instead of {{ }}');
      const params = Array.isArray(c.params) ? c.params : [];
      const keys = params.map(f => String((f && f.key) || '').trim()).filter(Boolean);
      if (params.length > SQL_LIMITS.params) out.push(`takes at most ${SQL_LIMITS.params} parameters`);
      const bad = keys.find(k => !/^[A-Za-z_][A-Za-z0-9_]{0,62}$/.test(k));
      if (bad) out.push(`the parameter "${bad}" is not a simple name (letters, digits and _, starting with a letter)`);
      const twice = keys.find((k, i) => keys.indexOf(k) !== i);
      if (twice) out.push(`has the parameter "${twice}" twice`);
      if (q.trim() && !/\{\{/.test(q)) {
        const missing = queryNames(q).filter(n => !keys.includes(n));
        if (missing.length) out.push(`uses ${missing.map(n => `:${n}`).join(', ')} in the query, which ${missing.length === 1 ? 'is not a parameter' : 'are not parameters'} — add ${missing.length === 1 ? 'it' : 'them'} under Parameters`);
      }
      const limit = Number(c.limit ?? SQL_LIMITS.defaultRows);
      if (!Number.isInteger(limit) || limit < 1 || limit > SQL_LIMITS.rows) out.push(`hands on 1 to ${SQL_LIMITS.rows} rows`);
      const timeout = Number(c.timeout ?? SQL_LIMITS.defaultTimeout);
      if (!(timeout >= 1) || timeout > SQL_LIMITS.timeoutSeconds) out.push(`waits 1 to ${SQL_LIMITS.timeoutSeconds} seconds for the database`);
      return out;
    }
    case 'browser': {
      const out = [];
      const url = String(c.url ?? '').trim();
      if (!url) out.push('needs the address to open first');
      else if (!/\{\{/.test(url) && !/^https?:\/\//i.test(url)) out.push('opens an address that starts with https://');
      const actions = Array.isArray(c.actions) ? c.actions : [];
      if (c.actions !== undefined && !Array.isArray(c.actions)) out.push('actions is a list');
      if (actions.length > BROWSER_LIMITS.actions) out.push(`does at most ${BROWSER_LIMITS.actions} actions`);
      const names = [];
      actions.slice(0, BROWSER_LIMITS.actions).forEach((a, i) => {
        const at = `action ${i + 1}`;
        if (!a || typeof a !== 'object') { out.push(`${at} is not an action`); return; }
        if (!BROWSER_ACTIONS.includes(a.do)) { out.push(`${at}: "${a.do}" is not one of ${BROWSER_ACTIONS.join(', ')}`); return; }
        if (BROWSER_SELECTOR.has(a.do) && blankText(a.selector)) out.push(`${at} (${a.do}) needs the element, such as #email, button[type=submit] or text=Sign in`);
        if ((a.do === 'fill' || a.do === 'select') && a.value === undefined) out.push(`${at} (${a.do}) needs the value to put in`);
        if (a.do === 'goto' && blankText(a.url)) out.push(`${at} (goto) needs the address`);
        if (a.do === 'press' && blankText(a.key)) out.push(`${at} (press) needs the key, such as Enter`);
        if (a.do === 'wait') {
          const secs = Number(a.seconds);
          if (blankText(a.selector) && !(secs > 0)) out.push(`${at} (wait) waits for an element, or for some seconds`);
          if (secs > BROWSER_LIMITS.waitSeconds) out.push(`${at} (wait) waits at most ${BROWSER_LIMITS.waitSeconds} seconds`);
        }
        if (BROWSER_NAMED.has(a.do)) {
          const name = String(a.name || '').trim();
          if (!/^[A-Za-z_][A-Za-z0-9_]{0,39}$/.test(name)) out.push(`${at} (${a.do}) needs a simple name for what it gets (letters, digits and _), read later as {{id.data.name}}`);
          else if (names.includes(name)) out.push(`two actions give "${name}"`);
          else names.push(name);
        }
      });
      const timeout = Number(c.timeout ?? BROWSER_LIMITS.defaultTimeout);
      if (!(timeout >= BROWSER_LIMITS.minTimeout) || timeout > BROWSER_LIMITS.timeoutSeconds) out.push(`takes ${BROWSER_LIMITS.minTimeout} to ${BROWSER_LIMITS.timeoutSeconds} seconds in all`);
      return out;
    }
    case 'document': {
      const out = [];
      if (blankText(c.template)) out.push('pick the document template (Document templates, in the sidebar)');
      if (c.fields !== undefined && !Array.isArray(c.fields)) out.push('fields is a list of { key, value }');
      const keys = (Array.isArray(c.fields) ? c.fields : []).map(f => String((f && f.key) || '').trim()).filter(Boolean);
      const twice = keys.find((k, i) => keys.indexOf(k) !== i);
      if (twice) out.push(`gives "${twice}" twice`);
      if (keys.length > 200) out.push('gives at most 200 values');
      return out;
    }
    default:
      return [];
  }
}

/** A step id nothing uses yet: http_1, http_2… */
export function freshId(def, type) {
  const used = new Set((def.steps || []).map(s => s.id));
  for (let n = 1; ; n++) {
    const id = `${type}_${n}`;
    if (!used.has(id)) return id;
  }
}

/* ─────────────────── conditions ─────────────────── */

export const OPS = ['eq', 'neq', 'contains', 'not_contains', 'starts', 'ends', 'gt', 'gte', 'lt', 'lte', 'empty', 'not_empty'];

const isBlank = (v) => v === null || v === undefined || v === '' ||
  (Array.isArray(v) && !v.length) || (typeof v === 'object' && !Array.isArray(v) && !Object.keys(v).length);

const num = (v) => (typeof v === 'number' ? v : (typeof v === 'string' && v.trim() !== '' && !Number.isNaN(Number(v)) ? Number(v) : null));

/** One comparison. Two things that both read as numbers compare as numbers. */
export function compare(left, op, right) {
  if (op === 'empty') return isBlank(left);
  if (op === 'not_empty') return !isBlank(left);
  const ln = num(left), rn = num(right);
  const both = ln !== null && rn !== null;
  const ls = asText(left), rs = asText(right);
  switch (op) {
    case 'eq': return both ? ln === rn : ls === rs;
    case 'neq': return both ? ln !== rn : ls !== rs;
    case 'contains': return Array.isArray(left) ? left.some(x => asText(x) === rs) : ls.includes(rs);
    case 'not_contains': return Array.isArray(left) ? !left.some(x => asText(x) === rs) : !ls.includes(rs);
    case 'starts': return ls.startsWith(rs);
    case 'ends': return ls.endsWith(rs);
    case 'gt': return both ? ln > rn : ls > rs;
    case 'gte': return both ? ln >= rn : ls >= rs;
    case 'lt': return both ? ln < rn : ls < rs;
    case 'lte': return both ? ln <= rn : ls <= rs;
    default: throw new Error(`Unknown comparison "${op}"`);
  }
}

/** `[{ key, value }]` → an object, skipping rows with no key. */
export function fieldsToObject(fields, scope) {
  const out = {};
  for (const f of Array.isArray(fields) ? fields : []) {
    const key = String((f && f.key) || '').trim();
    if (key) out[key] = resolve(f.value, scope);
  }
  return out;
}

/**
 * The 8Legs manual: what every screen is for, and the clicks for every job on
 * it, done by hand.
 *
 * One source, three readers, so none of them falls a release behind:
 *   - the Documentation screen (agentforge.html imports this file as it opens)
 *   - the MCP tool how_to_in_the_app (api/_mcpTools.js), for an outside AI
 *     asked "how do I…"
 *   - the platform assistant inside the app (its how_to_in_the_app tool)
 *
 * It runs in the browser and in Node alike, so it imports nothing but its
 * own sections.
 *
 * A section is one screen, or one tab of the AI Agent editor:
 *   { id, label, title, screen?, tab?, where, who?, keywords?, about, tasks: [{ id, title, who?, steps, keywords? }] }
 * `about` and `steps` are markdown with three additions:
 *   [[Publish]]                 words on a button, a tab or a field that read the same in both interface languages
 *   [[New table|טבלה חדשה]]     the same, with the Hebrew interface's words
 *   {origin}                    the address the app is served from
 * Every [[…]] must appear in agentforge.html as written, which
 * probes/manual-probe.mjs checks: rename a button and the probe names the
 * steps that still call it by its old name.
 * A link to [another section](#tables) or [one of its jobs](#tables/new-table)
 * is followed on the Documentation screen and named for the model elsewhere.
 */
import start from './sections/start.js';
import home from './sections/home.js';
import assistant from './sections/assistant.js';
import psa from './sections/psa.js';
import meetings from './sections/meetings.js';
import studio from './sections/studio.js';
import agents from './sections/agents.js';
import configuration from './sections/configuration.js';
import skills from './sections/skills.js';
import tools from './sections/tools.js';
import knowledge from './sections/knowledge.js';
import resources from './sections/resources.js';
import kv from './sections/kv.js';
import analysis from './sections/analysis.js';
import agentTags from './sections/agent-tags.js';
import voice from './sections/voice.js';
import video from './sections/video.js';
import whatsapp from './sections/whatsapp.js';
import tests from './sections/tests.js';
import exportTab from './sections/export.js';
import buildingAssistant from './sections/building-assistant.js';
import branches from './sections/branches.js';
import analyzers from './sections/analyzers.js';
import automations from './sections/automations.js';
import templates from './sections/templates.js';
import cron from './sections/cron.js';
import apps from './sections/apps.js';
import tables from './sections/tables.js';
import variables from './sections/variables.js';
import mcpServers from './sections/mcp-servers.js';
import jarvis from './sections/jarvis.js';
import connections from './sections/connections.js';
import campaigns from './sections/campaigns.js';
import interactions from './sections/interactions.js';
import dashboards from './sections/dashboards.js';
import issues from './sections/issues.js';
import tags from './sections/tags.js';
import team from './sections/team.js';
import settings from './sections/settings.js';
import admin from './sections/admin.js';
import connectAi from './sections/connect-ai.js';
import cli from './sections/cli.js';
import ops from './sections/ops.js';
import security from './sections/security.js';

/** In the order the Documentation screen lists them: the way the sidebar reads, top to bottom. */
export const SECTIONS = [
  start, home, assistant, psa, meetings, studio,
  agents, configuration, skills, tools, knowledge, resources, kv, analysis, agentTags,
  voice, video, whatsapp, tests, exportTab, branches, buildingAssistant, analyzers,
  automations, templates, cron, apps, tables, variables, mcpServers,
  jarvis, connections, campaigns,
  interactions, dashboards, issues, tags,
  team, settings, admin,
  connectAi, cli, ops, security,
];

/** The Documentation screen's contents in groups, the way the app's sidebar has them. */
export const GROUPS = [
  { id: 'start', en: 'Start here', he: 'מתחילים', ids: ['start', 'home', 'assistant', 'psa', 'meetings', 'studio'] },
  { id: 'agents', en: 'AI Agents', he: 'AI Agents', ids: ['agents', 'configuration', 'skills', 'tools', 'knowledge', 'resources', 'kv', 'analysis', 'agent-tags', 'voice', 'video', 'whatsapp', 'tests', 'export', 'branches', 'building-assistant', 'analyzers'] },
  { id: 'build', en: 'Build', he: 'בנייה', ids: ['automations', 'templates', 'cron', 'apps', 'tables', 'variables', 'mcp-servers'] },
  { id: 'channels', en: 'Channels', he: 'ערוצים', ids: ['jarvis', 'connections', 'campaigns'] },
  { id: 'monitor', en: 'Monitor', he: 'בקרה', ids: ['interactions', 'dashboards', 'issues', 'tags'] },
  { id: 'org', en: 'Organization', he: 'ארגון', ids: ['team', 'settings', 'admin'] },
  { id: 'more', en: 'Developers and the platform', he: 'מפתחים והפלטפורמה', ids: ['connect-ai', 'cli', 'ops', 'security'] },
];

/** The editor's tabs by the id the app uses, for links straight to one. */
export const AGENT_TABS = ['configuration', 'skills', 'tools', 'knowledge', 'tables', 'kv', 'analysis', 'tags', 'voice', 'video', 'whatsapp', 'manual tests', 'export', 'api'];

const BY_ID = new Map(SECTIONS.map(s => [s.id, s]));

export function sectionById(id) { return BY_ID.get(String(id || '').trim().toLowerCase()) || null; }

/** "tables/new-table" → { section, task }. */
export function taskById(id) {
  const [sid, tid] = String(id || '').trim().toLowerCase().split('/');
  const section = sectionById(sid);
  const task = section && (section.tasks || []).find(t => t.id === tid);
  return task ? { section, task } : null;
}

export const LABEL = /\[\[([^\]|]+?)(?:\|([^\]]+?))?\]\]/g;

/** Every [[…]] in a piece of text, as { en, he }. */
export function labelsIn(md) {
  const out = [];
  String(md || '').replace(LABEL, (_, en, he) => { out.push({ en, he: he || '' }); return _; });
  return out;
}

/** Everything a section holds as text, for the probe and the search. */
export function sectionTexts(s) {
  return [s.where, s.who, s.about, ...(s.tasks || []).flatMap(t => [t.who, t.steps])].filter(Boolean);
}

/** The link that opens a section's screen (and, given one, an AI Agent's tab). */
export function screenLink(s, origin, agentId) {
  if (!s || !origin) return '';
  if (s.tab && agentId) return `${origin}/app#agent/${agentId}/${s.tab.replace(/ /g, '-')}`;
  return s.screen ? `${origin}/app#${s.screen}` : '';
}
export function docsLink(id, origin) { return origin ? `${origin}/app#docs/${String(id).split('/')[0]}` : ''; }

/**
 * Markdown for a model or a person: each [[label]] becomes the words on the
 * screen in the person's interface language (the English beside a Hebrew one,
 * so either can be quoted), and a link inside the manual is named for what it
 * points at.
 */
export function resolve(md, { lang = 'en', origin = '' } = {}) {
  return String(md || '')
    .replace(LABEL, (_, en, he) => (lang === 'he' && he ? `**${he}** (${en})` : `**${en}**`))
    .replace(/\[([^\]]+)\]\(#([a-z0-9-]+)\/([a-z0-9-]+)\)/g, (_, text, s, t) => `${text} (how_to_in_the_app task "${s}/${t}")`)
    .replace(/\[([^\]]+)\]\(#([a-z0-9-]+)\)/g, (_, text, s) => `${text} (how_to_in_the_app section "${s}")`)
    .replace(/\{origin\}/g, origin || 'https://www.8legs.world');
}

function head(s, opts) {
  const link = screenLink(s, opts.origin, opts.agentId);
  return [
    `Where: ${resolve(s.where, opts)}`,
    s.who ? `Who can: ${resolve(s.who, opts)}` : '',
    link ? `Open it: ${link}` : '',
  ].filter(Boolean).join('\n');
}

function taskBlock(s, t, opts) {
  return [`### ${t.title}`, t.who ? `Who can: ${resolve(t.who, opts)}` : '', resolve(t.steps, opts)].filter(Boolean).join('\n\n');
}

/** The table of contents: every section with its screen, and every job by id. */
export function contents(opts = {}) {
  const lines = ['# The 8Legs manual — contents', '',
    'Read one section with section: "<id>", or one job with task: "<section>/<job>".', ''];
  for (const s of SECTIONS) {
    lines.push(`## ${s.title} — section "${s.id}"`);
    lines.push(`Where: ${resolve(s.where, opts)}`);
    for (const t of s.tasks || []) lines.push(`- ${t.title} — task "${s.id}/${t.id}"`);
    lines.push('');
  }
  return lines.join('\n');
}

/** One section whole: what it is, then every job on it step by step. */
export function sectionText(id, opts = {}) {
  const s = sectionById(id);
  if (!s) return null;
  const parts = [`# ${s.title}`, head(s, opts), resolve(s.about, opts).replace(/^## .*\n+/, '')];
  if ((s.tasks || []).length) {
    parts.push('## Step by step');
    for (const t of s.tasks) parts.push(taskBlock(s, t, opts));
  }
  return parts.filter(Boolean).join('\n\n');
}

/** One job: where it is done, and its steps. */
export function taskText(id, opts = {}) {
  const hit = taskById(id);
  if (!hit) return null;
  const { section: s, task: t } = hit;
  const others = (s.tasks || []).filter(x => x !== t).map(x => `"${s.id}/${x.id}" (${x.title})`);
  return [
    `# ${t.title} — ${s.title}`,
    head(s, opts),
    taskBlock(s, t, opts).replace(/^### .*\n+/, ''),
    others.length ? `Other jobs on this screen: ${others.join(', ')}.` : '',
  ].filter(Boolean).join('\n\n');
}

/* ── search ── */

const STOP = new Set(('a an and are as at be by can do does for from how i in is it me my of on or the to what where which who why with you your '
  + 'איך אני אנחנו את אתה של על עם מה לי זה זו יש אפשר רוצה צריך כדי גם או אם לא כן מי איפה למה').split(' '));
const PREFIX = /^[והבלמשכ]/;

function words(text) {
  return String(text || '').toLowerCase().replace(LABEL, (_, en, he) => `${en} ${he || ''}`)
    .split(/[^a-z0-9֐-׿]+/).filter(w => w && !STOP.has(w));
}
function stems(w) {
  const out = [w];
  if (/[֐-׿]/.test(w) && w.length > 3 && PREFIX.test(w)) out.push(w.slice(1));
  if (/^[a-z]+$/.test(w) && w.length > 4 && w.endsWith('s')) out.push(w.slice(0, -1));
  return out;
}
function bag(text) {
  const b = new Set();
  for (const w of words(text)) for (const s of stems(w)) b.add(s);
  return b;
}

let INDEX = null;
function index() {
  if (INDEX) return INDEX;
  INDEX = [];
  for (const s of SECTIONS) {
    const sTitle = bag(`${s.title} ${s.label || ''} ${(s.keywords || []).join(' ')}`);
    INDEX.push({ s, t: null, title: sTitle, body: bag(`${s.where} ${s.about}`) });
    for (const t of s.tasks || []) {
      INDEX.push({ s, t, title: bag(`${t.title} ${(t.keywords || []).join(' ')}`), section: sTitle, body: bag(t.steps) });
    }
  }
  return INDEX;
}

/** The jobs and sections that fit a question best, in English or Hebrew. */
export function find(query) {
  const q = [...new Set(words(query).flatMap(stems))];
  if (!q.length) return [];
  const scored = [];
  for (const e of index()) {
    let score = 0;
    let hits = 0;
    for (const w of q) {
      const inTitle = e.title.has(w);
      const inSection = e.section && e.section.has(w);
      const inBody = e.body.has(w);
      if (inTitle || inSection || inBody) hits++;
      score += (inTitle ? 4 : 0) + (inSection ? 2 : 0) + (inBody ? 1 : 0);
    }
    if (!hits) continue;
    score *= hits / q.length;             // every word of the question counts
    if (!e.t) score *= 0.8;               // a job answers "how" better than a whole chapter
    scored.push({ ...e, score });
  }
  return scored.sort((a, b) => b.score - a.score).slice(0, 8);
}

export function searchText(query, opts = {}) {
  const hits = find(query);
  if (!hits.length) return null;
  const best = hits.slice(0, 3);
  const parts = [`# The manual on "${String(query).slice(0, 80)}"`];
  for (const h of best) {
    parts.push(h.t
      ? [`## ${h.t.title} — ${h.s.title} (task "${h.s.id}/${h.t.id}")`, head(h.s, opts), taskBlock(h.s, h.t, opts).replace(/^### .*\n+/, '')].join('\n\n')
      : [`## ${h.s.title} (section "${h.s.id}")`, head(h.s, opts), `Jobs here: ${(h.s.tasks || []).map(t => `"${h.s.id}/${t.id}" (${t.title})`).join(', ') || 'none'}.`].join('\n\n'));
  }
  const more = hits.slice(3).map(h => (h.t ? `task "${h.s.id}/${h.t.id}" (${h.t.title})` : `section "${h.s.id}" (${h.s.title})`));
  if (more.length) parts.push(`Also close: ${more.join('; ')}.`);
  return parts.join('\n\n');
}

/**
 * What how_to_in_the_app answers, in the MCP server and in the app's own
 * assistant alike: a job ("section/job"), a whole section, a search, or with
 * none of them the contents. { text } or, for a name that is not in the
 * manual, { error } saying what there is.
 */
export function howTo({ search, section, task } = {}, opts = {}) {
  const ids = SECTIONS.map(s => s.id);
  if (task) {
    const id = String(task).includes('/') || !section ? String(task).trim() : `${section}/${String(task).trim()}`;
    const text = taskText(id, opts);
    if (text) return { text };
    const s = sectionById(id.split('/')[0]);
    return { error: s
      ? `No job "${id}". ${s.title} has: ${(s.tasks || []).map(t => `"${s.id}/${t.id}"`).join(', ')}.`
      : `No section "${id.split('/')[0]}". There is: ${ids.join(', ')}.` };
  }
  if (section) {
    const text = sectionText(section, opts);
    return text ? { text } : { error: `No section "${section}". There is: ${ids.join(', ')}.` };
  }
  if (search && String(search).trim()) {
    const text = searchText(search, opts);
    if (text) return { text };
    return { text: `Nothing in the manual fits "${String(search).trim().slice(0, 80)}". Here are its contents:\n\n${contents(opts)}` };
  }
  return { text: contents(opts) };
}

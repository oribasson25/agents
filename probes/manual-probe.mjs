/**
 * The manual (manual/) against the app it describes.
 *
 * The manual names buttons, tabs and fields as [[English|עברית]], and a model
 * quotes them to a person looking at the screen, so a name the screen no
 * longer shows is a wrong answer. This holds:
 *   - every [[…]] is written in agentforge.html as the manual writes it, in
 *     both languages; a label the interface translates is given its Hebrew
 *   - every screen of the sidebar and every tab of the AI Agent editor has
 *     its section, with jobs in it
 *   - every link inside the manual points at a section or a job that exists
 *   - both languages render with nothing left of the markup
 *   - the MCP tool answers: the contents, a section, a job, a search in
 *     either language, the person's own interface language by default, a
 *     link to the screen and to an AI Agent's own tab
 */
import fs from 'fs';

const ROOT = new URL('..', import.meta.url).pathname;
const M = await import(`${ROOT}manual/index.js`);
const raw = fs.readFileSync(`${ROOT}agentforge.html`, 'utf8');
/* The app writes an apostrophe inside a quoted string as \' and a few words with an entity. */
const html = raw.replace(/\\'/g, "'").replace(/&rsquo;/g, '’').replace(/&amp;/g, '&');

let failed = 0;
const check = (label, ok, detail = '') => {
  console.log(`${ok ? '✓' : '✗'} ${label}${!ok && detail ? `\n    ${detail}` : ''}`);
  if (!ok) failed++;
};
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/* ── the words on the screen ── */

const Q = `['"\`]`;
function bilingual(en, he) {
  return new RegExp(`\\bL\\(\\s*(${Q})${esc(en)}\\1\\s*,\\s*(${Q})${esc(he)}\\2`).test(html);
}
/** Where the English stands as a string or as text between tags. */
function shown(en) {
  return new RegExp(`(${Q})${esc(en)}\\1|>\\s*${esc(en)}\\s*<|>\\s*${esc(en)}\\s*\\{|\\}\\s*${esc(en)}\\s*<`).test(html);
}
/** The Hebrew the interface gives these English words, when it always translates them. */
function onlyBilingual(en) {
  const quoted = html.match(new RegExp(`(${Q})${esc(en)}\\1`, 'g')) || [];
  const firstArg = html.match(new RegExp(`\\bL\\(\\s*(${Q})${esc(en)}\\1\\s*,\\s*(${Q})((?:(?!\\2).)*)\\2`, 'g')) || [];
  const jsxText = new RegExp(`>\\s*${esc(en)}\\s*<`).test(html);
  if (!firstArg.length || jsxText || quoted.length > firstArg.length) return null;
  return firstArg.map(m => m.replace(/^L\(\s*.(?:[^'"`]*)\s*.\s*,\s*./, '').slice(0, -1));
}

const bad = [];
let count = 0;
for (const s of M.SECTIONS) {
  for (const text of M.sectionTexts(s)) {
    for (const { en, he } of M.labelsIn(text)) {
      count++;
      const where = `${s.id}: [[${en}${he ? `|${he}` : ''}]]`;
      if (he) {
        if (!bilingual(en, he) && !(shown(en) && html.includes(he))) bad.push(`${where} — not on any screen in these two languages`);
      } else if (!shown(en)) {
        bad.push(`${where} — not on any screen`);
      } else {
        const heb = onlyBilingual(en);
        if (heb) bad.push(`${where} — the Hebrew interface says ${[...new Set(heb)].join(' / ')}; write [[${en}|…]]`);
      }
    }
  }
}
check(`every one of the manual's ${count} on-screen words is on a screen, in the languages it is written in`, !bad.length, bad.slice(0, 40).join('\n    ') + (bad.length > 40 ? `\n    …and ${bad.length - 40} more` : ''));

/* ── every screen and every tab ── */

const crumbs = raw.match(/const NAV_CRUMBS = \{([\s\S]*?)\n\s*\};/)[1];
const screens = [...crumbs.matchAll(/^\s*([a-z]+):/gm)].map(m => m[1]);
const covered = new Set(M.SECTIONS.map(s => s.screen).filter(Boolean));
const noScreen = screens.filter(x => !covered.has(x));
check(`every screen of the app has its section (${screens.length})`, !noScreen.length, `missing: ${noScreen.join(', ')}`);

const tabsOf = (name) => [...raw.match(new RegExp(`const ${name} = \\[([\\s\\S]*?)\\];`))[1].matchAll(/id: '([^']+)'/g)].map(m => m[1]);
const tabs = [...new Set([...tabsOf('AGENT_NAV'), ...tabsOf('ANALYZER_NAV')])];
const tabSections = new Set(M.SECTIONS.map(s => s.tab).filter(Boolean));
const noTab = tabs.filter(t => !tabSections.has(t));
check(`every tab of the AI Agent editor has its section (${tabs.length})`, !noTab.length, `missing: ${noTab.join(', ')}`);
check('the manual knows every tab a link can open', tabs.every(t => M.AGENT_TABS.includes(t)), `AGENT_TABS lacks ${tabs.filter(t => !M.AGENT_TABS.includes(t)).join(', ')}`);

const empty = M.SECTIONS.filter(s => (s.screen || s.tab) && !(s.tasks || []).length).map(s => s.id);
check('every screen\'s section says how to do its jobs', !empty.length, `no jobs: ${empty.join(', ')}`);

/* ── the shape ── */

const ids = M.SECTIONS.map(s => s.id);
check('section ids are unique', new Set(ids).size === ids.length, ids.filter((x, i) => ids.indexOf(x) !== i).join(', '));
const shapeBad = [];
for (const s of M.SECTIONS) {
  if (!/^[a-z0-9-]+$/.test(s.id) || !s.title || !s.label || !s.where || !s.about) shapeBad.push(`${s.id}: needs id, label, title, where, about`);
  const tids = (s.tasks || []).map(t => t.id);
  if (new Set(tids).size !== tids.length) shapeBad.push(`${s.id}: a job id twice`);
  for (const t of s.tasks || []) {
    if (!/^[a-z0-9-]+$/.test(t.id) || !t.title || !t.steps) shapeBad.push(`${s.id}/${t.id}: needs id, title, steps`);
    else if (!/^1\. /m.test(t.steps)) shapeBad.push(`${s.id}/${t.id}: steps are a numbered list`);
  }
}
check('every section and job is well formed', !shapeBad.length, shapeBad.join('\n    '));

const grouped = M.GROUPS.flatMap(g => g.ids);
const ungrouped = ids.filter(id => grouped.filter(x => x === id).length !== 1);
const strays = grouped.filter(id => !M.sectionById(id));
check('the Documentation screen lists every section once, in a group', !ungrouped.length && !strays.length, `not once: ${ungrouped.join(', ')}; no such section: ${strays.join(', ')}`);

/* The Documentation screen draws the markdown itself, and a line run on
   straight after a list item, or a fence indented into one, would be drawn
   as something else than written. */
const mdBad = [];
for (const s of M.SECTIONS) {
  for (const [where, text] of [['about', s.about], ...(s.tasks || []).map(t => [t.id, t.steps])]) {
    const lines = String(text || '').split('\n');
    let code = false;
    lines.forEach((l, i) => {
      if (/^\s+```/.test(l)) mdBad.push(`${s.id}/${where}: an indented fence`);
      if (/^```/.test(l)) { code = !code; return; }
      if (code || !l.trim() || i === 0) return;
      if (/^(\s*)(-|\d+\.) /.test(lines[i - 1]) && !/^(\s*(-|\d+\.) |\s)/.test(l)) mdBad.push(`${s.id}/${where}: "${l.slice(0, 50)}" runs on from a list item`);
      if (/^\s+\S/.test(l) && !/^\s+(-|\d+\.) /.test(l)) mdBad.push(`${s.id}/${where}: "${l.slice(0, 50)}" is indented outside code`);
    });
    if (code) mdBad.push(`${s.id}/${where}: a fence left open`);
  }
}
check('the markdown is plain enough for the Documentation screen to draw', !mdBad.length, mdBad.join('\n    '));

const linkBad = [];
for (const s of M.SECTIONS) {
  for (const text of M.sectionTexts(s)) {
    for (const m of text.matchAll(/\]\(#([a-z0-9-]+)(?:\/([a-z0-9-]+))?\)/g)) {
      if (m[2] ? !M.taskById(`${m[1]}/${m[2]}`) : !M.sectionById(m[1])) linkBad.push(`${s.id} → #${m[1]}${m[2] ? `/${m[2]}` : ''}`);
    }
  }
}
check('every link inside the manual leads somewhere', !linkBad.length, linkBad.join('\n    '));

const leftover = [];
for (const lang of ['en', 'he']) {
  for (const s of M.SECTIONS) {
    const t = M.sectionText(s.id, { lang, origin: 'https://x.test' });
    if (/\[\[|\]\]|\{origin\}|«|»/.test(t)) leftover.push(`${lang} ${s.id}`);
  }
}
check('both languages render with nothing of the markup left', !leftover.length, leftover.join(', '));

const tasks = M.SECTIONS.reduce((n, s) => n + (s.tasks || []).length, 0);
console.log(`  ${M.SECTIONS.length} sections, ${tasks} jobs, ${count} on-screen words`);

/* ── the search ── */

const top = (q) => { const h = M.find(q)[0]; return h ? (h.t ? `${h.s.id}/${h.t.id}` : h.s.id) : ''; };
check('the search finds a job by its English words', top('make a new table').startsWith('tables/'), top('make a new table'));
check('the search finds a job by its Hebrew words', top('טבלה חדשה').startsWith('tables/'), top('טבלה חדשה'));
check('the search finds the global variables screen', top('global variable secret').startsWith('variables'), top('global variable secret'));

/* ── the MCP tool ── */

if (process.env.MANUAL_PROBE_MCP !== '0') {
  const T = await import(`${ROOT}api/_mcpTools.js`);
  const tool = T.toolByName.get('how_to_in_the_app');
  check('the MCP has how_to_in_the_app, read-only', !!tool && tool.readOnly);
  const fakeCtx = (lang) => ({
    baseUrl: 'https://app.test',
    call: async (method, path) => {
      if (path === 'settings') return { assistantLanguage: lang };
      if (path === 'agents') return [{ id: 'agent-1', name: 'Noa' }];
      throw new T.ToolError('Not found, or not visible to you.');
    },
  });
  const run = async (args, lang = 'en') => { try { return await tool.run(fakeCtx(lang), args); } catch (e) { return `ERROR ${e.message}`; } };
  const toc = await run({});
  check('no arguments: the contents, every section in it', M.SECTIONS.every(s => toc.includes(`section "${s.id}"`)));
  const tbl = await run({ section: 'tables' }, 'he');
  check('a section, in the person\'s Hebrew interface: Hebrew words first, with the English beside', tbl.includes('**טבלה חדשה** (New table)'), tbl.slice(0, 300));
  check('a section has its link', tbl.includes('https://app.test/app#tables'));
  const en = await run({ section: 'tables', language: 'en' }, 'he');
  check('language: "en" overrides the interface', en.includes('**New table**') && !en.includes('טבלה חדשה'));
  const firstTask = `tables/${M.sectionById('tables').tasks[0].id}`;
  const one = await run({ task: firstTask });
  check('a job: its steps and the other jobs of the screen', /\n1\. /.test(one) && one.includes('Other jobs'));
  const voice = await run({ section: 'voice', chatbot: 'Noa' });
  check('given an AI Agent, the link opens its own tab', voice.includes('https://app.test/app#agent/agent-1/voice'), voice.slice(0, 300));
  const he = await run({ search: 'איך מוסיפים משתנה גלובלי סודי' });
  check('a search in Hebrew answers with the steps', he.includes('variables') && /\n1\. /.test(he), he.slice(0, 200));
  const none = await run({ section: 'nope' });
  check('an unknown section is named, with what there is', /ERROR .*No section/.test(none), none.slice(0, 200));
}

if (failed) { console.log(`\n${failed} failed`); process.exit(1); }
console.log('\nall good');

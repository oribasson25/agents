/**
 * Turns an app into a folder of files and back again.
 *
 * The same contract `_agentFiles.js` keeps for agents, and for the same reason:
 *
 *     filesToApp(appToFiles(a), a).app  deep-equals  a
 *
 * Every push runs the second half against the live app, so a field this
 * forgets is a field a push deletes. `probes/app-probe.mjs` checks it.
 *
 * An app is simpler than an agent: its own files are stored as they are
 * (`app.files`), and `app.json` carries the rest — the name, the description,
 * which file opens first, and the AI Chatbots and Tables the app may reach.
 *
 * Three fields never come from a file. They are restored from the stored app:
 *
 *   slug       the app's address; fixed at creation so a link never moves
 *   access     who may open it; a push must not be able to publish an app
 *   createdAt  set once
 */
import { agentVersion, extrasOf, compact, json, parseJson, safeExtras } from './_agentFiles.js';

/* apiBy: who last switched legs.api on (or changed what it may use), set by saveApp, never by a file. */
const SERVER_OWNED = ['slug', 'access', 'createdAt', 'apiBy'];
const MAPPED = new Set(['id', 'name', 'description', 'entry', 'agents', 'tables', 'automations', 'ai', 'api', 'fetch', 'calls', 'files', ...SERVER_OWNED]);

/* Files the platform writes into the folder; an app cannot have its own. */
const GENERATED = new Set(['app.json', 'AGENTS.md', 'CLAUDE.md', '.gitignore']);

export const LIMITS = { files: 300, bytes: 2 * 1024 * 1024 };
const ALIAS = /^[A-Za-z0-9_-]{1,40}$/;

/** A path a browser can ask for and a filesystem can hold, and nothing else. */
export function badPath(path) {
  if (!path || path.length > 200) return 'is not a usable path';
  if (path.startsWith('/') || path.includes('\\') || path.includes('\u0000')) return 'is not a usable path';
  const parts = path.split('/');
  if (parts.some(p => !p || p === '.' || p === '..')) return 'is not a usable path';
  /* `~` opens a private link's token segment in the app's URL. */
  if (parts[0].startsWith('~')) return 'may not start with ~';
  /* .git and .8legs anywhere (any case) would be written into a checkout's
     own git or CLI state; and a dotfile is never served — a public app must
     not hand out a `.env` pushed by mistake. */
  if (parts.some(p => /^\.(git|8legs)$/i.test(p))) return 'is reserved';
  if (parts.some(p => p.startsWith('.'))) return 'starts with a dot; files and folders like that are not part of an app';
  return null;
}

/**
 * The app's content hash — what a push is checked against.
 *
 * `access` is left out: switching an app between private and public is not an
 * edit, and must not make somebody's checkout look stale.
 */
export function appVersion(app) {
  const { access, ...content } = app || {};
  return agentVersion(content);
}

/** `{ alias: id }` or `{ alias: { id, readonly } }`, checked for shape only. */
function checkLinks(value, label, errors) {
  if (value === undefined) return {};
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    errors.push(`app.json: ${label} must be an object of name → id`);
    return {};
  }
  for (const [alias, target] of Object.entries(value)) {
    if (!ALIAS.test(alias)) errors.push(`app.json: ${label}.${alias} — use letters, digits, - and _ for the name`);
    const id = typeof target === 'string' ? target : target && target.id;
    if (!id || typeof id !== 'string') errors.push(`app.json: ${label}.${alias} needs an id`);
  }
  return value;
}

/**
 * Whether the app may call a model directly (legs.ai), and on which.
 * app.json: "ai": true (the organization's default model), "ai": "<model id>",
 * or "ai": { "model": "<model id>" }. Absent or false: legs.ai is refused.
 */
export function aiOf(value) {
  if (value === true) return { model: '' };
  if (typeof value === 'string') return { model: value.trim() };
  if (value && typeof value === 'object' && !Array.isArray(value)) return { model: String(value.model || '').trim() };
  return null;
}

/**
 * What the app may do with the 8Legs API (legs.api), from app.json:
 *   "api": true                  every tool (a private app only: it acts as
 *                                the person who opened it)
 *   "api": ["list_tables", …]    only these tools (a private app acts as the
 *                                person who opened it; one open to anyone with
 *                                the link acts as whoever switched it on)
 * Absent or false: legs.api is refused. `{ all, tools }` or null.
 */
export function apiOf(value) {
  if (value === true) return { all: true, tools: [] };
  if (Array.isArray(value)) {
    const tools = [...new Set(value.map((t) => String(t || '').trim()).filter((t) => /^[a-z][a-z0-9_]{1,63}$/.test(t)))].slice(0, 200);
    return tools.length ? { all: false, tools } : null;
  }
  return null;
}

/** Whether the app may reach outside APIs through the platform (legs.fetch): "fetch": true. */
export const fetchOf = (value) => value === true;

/** Whether the app may have its linked AI Agents call people (legs.agent(name).call): "calls": true, or { "showWhatWasSaid": true }. */
export const callsOf = (value) => value === true || (!!value && typeof value === 'object' && !Array.isArray(value));

/**
 * Whether an app open to anyone with the link still shows what was said on
 * the calls it placed (summary, fields, note, transcript): "calls":
 * { "showWhatWasSaid": true }, the admin's choice for that app. A private app
 * always shows it.
 */
export const callsSaidOf = (value) => !!value && typeof value === 'object' && !Array.isArray(value) && value.showWhatWasSaid === true;

/* "calls" as app.json and the app keep it. */
const callsShape = (value) => (callsSaidOf(value) ? { showWhatWasSaid: true } : true);

/* A "calls" app.json may hold: true or false, or an object with showWhatWasSaid alone. */
const callsValid = (value) => typeof value === 'boolean'
  || (!!value && typeof value === 'object' && !Array.isArray(value)
    && Object.keys(value).every((k) => k === 'showWhatWasSaid') && (value.showWhatWasSaid === undefined || typeof value.showWhatWasSaid === 'boolean'));

/** The id behind a link, whichever of the two shapes it was written in. */
export const linkId = (target) => (typeof target === 'string' ? target : (target && target.id) || '');

/* ─────────────────── app → files ─────────────────── */

export function appToFiles(app) {
  const files = { ...(app.files || {}) };
  files['app.json'] = json(compact({
    version: '1.0',
    id: app.id,
    /* Shown so the folder says where it is served; a push cannot change it. */
    slug: app.slug,
    name: app.name || '',
    description: app.description || '',
    entry: app.entry || 'index.html',
    agents: app.agents || {},
    tables: app.tables || {},
    /* Left out of app.json until an app links one, so an app that never did
       reads exactly as it always has. */
    ...(Object.keys(app.automations || {}).length ? { automations: app.automations } : {}),
    ...(aiOf(app.ai) ? { ai: aiOf(app.ai).model ? { model: aiOf(app.ai).model } : true } : {}),
    ...(apiOf(app.api) ? { api: apiOf(app.api).all ? true : apiOf(app.api).tools } : {}),
    ...(fetchOf(app.fetch) ? { fetch: true } : {}),
    ...(callsOf(app.calls) ? { calls: callsShape(app.calls) } : {}),
    extras: extrasOf(app, MAPPED),
  }));
  files['.gitignore'] = ['.8legs/', 'node_modules/', '*.log', '.DS_Store', ''].join('\n');
  files['AGENTS.md'] = AGENTS_MD;
  files['CLAUDE.md'] = '@AGENTS.md\n';
  return files;
}

/* ─────────────────── files → app ─────────────────── */

export function filesToApp(files, existing = {}) {
  const errors = [];
  const config = parseJson(files, 'app.json', errors);
  if (!config) return { app: null, errors };
  if (typeof config !== 'object' || Array.isArray(config)) {
    return { app: null, errors: ['app.json must be an object'] };
  }

  if (!config.id) errors.push('app.json: id is required');
  const entry = config.entry || 'index.html';

  const own = {};
  let bytes = 0;
  for (const [path, content] of Object.entries(files)) {
    if (GENERATED.has(path)) continue;
    /* The CLI's bookkeeping, if somebody committed it. Not the app's. */
    if (path.startsWith('.8legs/')) continue;
    /* Dotfiles (.env, .github/, .vscode/) are left behind rather than failing
       the push: they are a checkout's, never the app's, and are not served.
       .git and .8legs further in are refused by badPath below. */
    if (path.split('/').some(p => p.startsWith('.') && p !== '.' && p !== '..' && !/^\.(git|8legs)$/i.test(p))) continue;
    const why = badPath(path);
    if (why) { errors.push(`${path} ${why}`); continue; }
    if (typeof content !== 'string') { errors.push(`${path} is not text`); continue; }
    bytes += Buffer.byteLength(content, 'utf8');
    own[path] = content;
  }
  const count = Object.keys(own).length;
  if (count > LIMITS.files) errors.push(`An app holds at most ${LIMITS.files} files; this has ${count}`);
  if (bytes > LIMITS.bytes) errors.push(`An app holds at most ${LIMITS.bytes / 1024 / 1024} MB; this is ${(bytes / 1024 / 1024).toFixed(1)} MB`);
  if (own[entry] === undefined) errors.push(`${entry} is missing (app.json names it as the entry)`);

  const agents = checkLinks(config.agents, 'agents', errors);
  const tables = checkLinks(config.tables, 'tables', errors);
  const automations = checkLinks(config.automations, 'automations', errors);
  if (config.api !== undefined && config.api !== false && !apiOf(config.api)) {
    errors.push('app.json: api is true (every 8Legs tool) or a list of tool names, e.g. ["list_tables", "start_call_campaign"]');
  }
  if (config.fetch !== undefined && typeof config.fetch !== 'boolean') errors.push('app.json: fetch is true or false');
  if (config.calls !== undefined && !callsValid(config.calls)) errors.push('app.json: calls is true, false, or { "showWhatWasSaid": true } (also show what was said in an app open to anyone with the link)');

  if (errors.length) return { app: null, errors };

  const app = compact({
    /* First, so nothing below it — the checked files above all — can be
       replaced from extras. */
    ...safeExtras(config.extras, MAPPED),
    id: config.id,
    name: config.name || '',
    description: config.description || '',
    entry,
    agents,
    tables,
    ...(Object.keys(automations).length ? { automations } : {}),
    ...(aiOf(config.ai) ? { ai: aiOf(config.ai) } : {}),
    ...(apiOf(config.api) ? { api: apiOf(config.api).all ? true : apiOf(config.api).tools } : {}),
    ...(fetchOf(config.fetch) ? { fetch: true } : {}),
    ...(callsOf(config.calls) ? { calls: callsShape(config.calls) } : {}),
    files: own,
  });
  for (const key of SERVER_OWNED) if (existing[key] !== undefined) app[key] = existing[key];
  return { app, errors: [] };
}

/* ─────────────────── a new app ─────────────────── */

/** What a freshly created app holds: enough to open, and to show the SDK. */
export function starterFiles(name) {
  const title = String(name || 'My app').replace(/[<>&"]/g, '');
  return {
    'index.html': `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${title}</title>
  <link rel="stylesheet" href="style.css">
</head>
<body>
  <main>
    <h1>${title}</h1>
    <p id="status">Loading…</p>
    <form id="ask" hidden>
      <input id="question" placeholder="Ask the AI Agent…" autocomplete="off">
      <button>Send</button>
    </form>
    <div id="thread"></div>
  </main>
  <script src="app.js"></script>
</body>
</html>
`,
    'app.js': `/* \`legs\` is the platform's handle, injected into every app page.
   Link an AI Agent or a Table in app.json, then reach it by the name you gave it:

     legs.agent('support').chat().send('hello')     -> the reply text
     legs.table('leads').rows()                     -> { rows, total, columns }
     legs.table('leads').add({ name: 'Dana' })
*/
const status = document.getElementById('status');
const form = document.getElementById('ask');
const thread = document.getElementById('thread');

const say = (who, text) => {
  const p = document.createElement('p');
  p.className = who;
  p.textContent = text;
  thread.appendChild(p);
  return p;
};

if (!legs.agents.length) {
  status.textContent = 'This app is live. Link an AI Agent in app.json to talk to it from here.';
} else {
  const chat = legs.agent(legs.agents[0]).chat();
  status.textContent = 'Connected to "' + legs.agents[0] + '".';
  form.hidden = false;
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const input = document.getElementById('question');
    const text = input.value.trim();
    if (!text) return;
    input.value = '';
    say('me', text);
    const reply = say('bot', '…');
    try { reply.textContent = await chat.send(text); }
    catch (err) { reply.textContent = 'Error: ' + err.message; }
  });
}
`,
    'style.css': `body { margin: 0; font: 16px/1.5 system-ui, sans-serif; background: #0f1117; color: #f0f0f5; }
main { max-width: 640px; margin: 0 auto; padding: 48px 20px; }
h1 { margin: 0 0 8px; letter-spacing: -0.02em; }
#status { color: #9ca3af; }
form { display: flex; gap: 8px; margin: 24px 0; }
input { flex: 1; padding: 10px 12px; border-radius: 10px; border: 1px solid #2a2d3e; background: #1e2130; color: inherit; font: inherit; }
button { padding: 10px 16px; border-radius: 10px; border: 0; background: #ef9f27; color: #111; font: inherit; font-weight: 600; cursor: pointer; }
#thread p { padding: 10px 14px; border-radius: 14px; margin: 8px 0; white-space: pre-wrap; }
#thread .me { background: #ef9f27; color: #111; margin-inline-start: 20%; }
#thread .bot { background: #1e2130; margin-inline-end: 20%; }
`,
  };
}

export const AGENTS_MD = `# 8Legs app

This folder is one app on [8legs.world](https://www.8legs.world): a small web
interface the platform hosts. Edit the files, then \`8legs push\` (or
\`git push\`, which the platform picks up). A push that validates is live at
once and kept as a version you can go back to.

| What to change | Where |
|---|---|
| The page that opens | \`index.html\` (or whatever \`entry\` names in \`app.json\`) |
| Scripts, styles, data | any other file; reference them with relative paths |
| Name and description | \`app.json\` |
| Which AI Agents and Tables the app may reach | \`agents\` and \`tables\` in \`app.json\` |
| The whole 8Legs API, outside APIs | \`api\` and \`fetch\` in \`app.json\` |
| Phone calls by a linked AI Agent | \`calls\` in \`app.json\` |

## The files are served as they are

There is no build step. If you use a bundler, commit its output. Files are
text (HTML, JS, CSS, JSON, SVG); binary assets are not carried.

## Talking to the platform

Every page gets a global \`legs\`:

\`\`\`js
legs.app                                  // { id, slug, name }
legs.agents, legs.tables                  // the names linked in app.json
legs.thumbnail                            // true in the Apps list thumbnail, where only info() and rows() work

const { name, openingMessage } = await legs.agent('support').info();
const chat = legs.agent('support').chat();
const reply = await chat.send('hello');   // keeps the conversation going

const leads = legs.table('leads');
const { rows, total, columns } = await leads.rows({ q: '', limit: 100 });
await leads.add({ name: 'Dana' });
await leads.update(rowId, { status: 'won' });
await leads.remove(rowId);

const result = await legs.automation('new_lead').run({ name: 'Dana' });  // what its Output returned

// A model directly, when app.json has "ai" (see below)
const summary = await legs.ai('Summarise in one line: ' + text);
const fields = await legs.ai({ system: 'You extract fields.', prompt: text, json: true });  // parsed JSON
const answer = await legs.ai({ messages: [{ role: 'user', content: 'hi' }], maxTokens: 500 });

// The whole 8Legs API, when app.json has "api" (see below): the same tools an
// AI assistant gets through the 8Legs MCP server, by name, with the same arguments
const bots = await legs.api('list_chatbots');                          // parsed JSON when the tool answers JSON, else its text
await legs.api('update_call_campaign', { campaign: 'Reminders', variables: { car_type: 'סוג רכב' } });
await legs.api('start_call_campaign', { campaign: 'Reminders', confirm: true });
const tools = await legs.api.tools();                                 // [{ name, title, description, inputSchema, readOnly }]
const raw = await legs.api.request('GET', 'tables');                  // the platform's REST endpoints ("api": true only): { status, data }

// Any outside API, through the platform (no CORS trouble), when app.json has "fetch": true
const r = await legs.fetch('https://api.example.com/v1/items?q=1', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: { a: 1 } });
// r = { status, ok, headers, body }  — body is parsed JSON when the answer is JSON. {{vars.NAME}} in the url, headers or body
// is the organization's global variable (not a secret one).

const me = await legs.me();   // who opened a private app: { id, username, role, organization }; null in a public one

// A phone call by a linked AI Agent, when app.json has "calls": true (see below)
const call = await legs.agent('sales').call('050-1234567', { name: 'Dana', variables: { car_type: 'Mazda 3' } });
// call = { id, status: 'waiting' | 'calling', phone, … }  (status 'opted_out' and id null: the number asked not to be called)
const now = await legs.calls.get(call.id);                // how it goes; once over: answered, outcome, summary, fields, transcript…
const done = await legs.calls.wait(call.id, { onUpdate: (c) => show(c.status) });   // resolves when the call is over
await legs.calls.cancel(call.id);                          // not placed if it is not on yet
const past = await legs.calls.list({ phone: '050-1234567', limit: 5 });  // the calls this app placed, newest first (to that number)
\`\`\`

Link them in \`app.json\` by the name your code will use:

\`\`\`json
"agents": { "support": "<agent id>" },
"tables": { "leads": "<table id>", "prices": { "id": "<table id>", "readonly": true } },
"automations": { "new_lead": "<automation id>" },
"ai": { "model": "openai/gpt-4o-mini" }
\`\`\`

\`"ai": true\` runs \`legs.ai\` on the organization's default model; a model id
runs it on that model if the organization's list has it, and on the default
otherwise. Without \`ai\`, \`legs.ai\` is refused. Anyone who can open the app
can make it call the model, and every call is charged to the organization —
switch it on only for an app that needs it.

### The 8Legs API: \`"api"\`

\`\`\`json
"api": true
"api": ["list_tables", "read_table", "start_call_campaign"]
\`\`\`

\`legs.api(tool, args)\` runs one of the 8Legs tools (chatbots, tables,
automations, apps, call campaigns, phone calls, conversations, knowledge,
Studio… everything the MCP server has, except the personal agents).
- In a **private** app it acts as the person who opened it, with exactly their
  access: it can do what they can do in 8Legs, nothing more.
  \`"api": true\` gives it every tool, and \`legs.api.request(method, path,
  { query, body })\` the platform's REST endpoints too.
- In an app **open to anyone with the link** there is no signed-in person: it
  acts as whoever switched \`api\` on, and only with a list of tools
  (\`true\` is refused there). Anyone who opens it can call those tools with
  any arguments, so list only what the page needs.
- Only the organization's admin can switch \`api\` on or change its list.
- A tool that refuses (no access, a missing argument) rejects with its reason.

### Outside APIs: \`"fetch"\`

\`"fetch": true\` lets the page call any public API through the platform with
\`legs.fetch(url, { method, headers, body })\` — answers of up to 1 MB, 30
seconds. Keys: put a non-secret one in a global variable and write
\`{{vars.NAME}}\`; a secret key belongs in an automation (an HTTP step with
\`{{vars.NAME}}\`), which the page runs with \`legs.automation(name).run()\`.

### Phone calls: \`"calls"\`

\`"calls": true\` lets the page have one of its linked AI Agents call a person:
\`legs.agent(name).call(phone, options)\`, e.g. from a "Call me" or "Call this
lead" button. The call is real, recorded and charged to the organization; the
agent talks by its own prompt and opening message, on one of the
organization's phone numbers.

| Option | |
|---|---|
| \`name\` | the person's name |
| \`variables\` | \`{ name: value }\` for the agent's \`{{variables}}\` (its opening message and prompt) — what it knows of the person |
| \`goal\` | what this call is for, added to the agent's prompt (English) |
| \`opening\` | what it says first, instead of its opening message |
| \`outcomes\` | the outcomes it picks from, e.g. \`["Booked", "Not interested"]\` |
| \`fields\` | \`[{ name, description }]\`: what to find out; read back as \`fields\` |
| \`language\` | \`he\` (default) or \`en\` |
| \`attempts\` | 1–5 tries when nobody answers (default 1), \`retryMinutes\` apart (≥30) |
| \`onlyInHours\` | true: Sun–Thu 09–20, Fri 09–13 Israel time; otherwise any time |
| \`from\` | one of the organization's numbers (default its first) |

\`legs.calls.get(id)\` says how it goes: \`status\` is \`waiting\` (\`callsAt\`),
\`calling\`, then \`talked\`, \`not_reached\`, \`opted_out\` or \`cancelled\`; once
\`over\` it has \`answered\`, \`outcome\`, \`duration\` and, in a private app,
\`summary\`, \`fields\`, \`note\` and \`transcript\`. \`legs.calls.list({ phone,
limit })\` gives the calls the app placed, newest first, each read the same way
(only those to \`phone\`, when given) — e.g. to show a lead's last call. An app
reads only the calls it placed.
- Only the organization's admin can switch \`calls\` on; while it is on, only
  the admin changes the app.
- A number on the organization's do-not-call list is not called, and a number
  already being called is not called again until that call is over.
- In an app open to anyone with the link: only numbers in the calling number's
  country, a few calls a minute, and what was said is not shown — unless the
  admin chose \`"calls": { "showWhatWasSaid": true }\`: then anyone with the
  link reads the summary, fields and transcript of the calls the app placed
  (e.g. a demo that shows its own call). Choose it only for an app whose
  calls may be read by whoever has its link.

## Accessible to everyone

Israeli law (IS 5568) and most others ask that a page work for people who use a
screen reader, the keyboard alone, large text or high contrast (WCAG 2.1 AA).
Build every page that way from the start:

- \`<html lang="he" dir="rtl">\` (or the page's own language), a \`<title>\`,
  one \`<h1>\`, and \`<main>\` around the content.
- Every field has a \`<label>\` (or \`aria-label\`); a placeholder is not one.
- Things you click are \`<button>\` or \`<a href>\`, never a bare \`<div>\`;
  a button with only an icon has an \`aria-label\`. Tab reaches each, Enter
  presses it, and focus shows (\`:focus-visible { outline: 2px solid … }\`;
  never \`outline: none\` without one).
- Text stands 4.5:1 against what is behind it (3:1 for large text, icons and
  edges). The brand amber #EF9F27 is a fill: text on it is near-black, and
  amber text on white is the darker #9a5b04.
- Colour is never the only sign: a state has a word or an icon too.
- A message that appears by itself (a reply, an error, "saved") goes into an
  \`aria-live="polite"\` region (\`role="status"\`, or \`role="log"\` for a chat).
- Text can grow to 200% without cutting anything off: sizes in \`rem\`, no
  fixed heights on text.
- Movement stops for people who ask: \`@media (prefers-reduced-motion: reduce)\`,
  and a video that plays by itself has a pause button.
- A popup is a \`<dialog>\` opened with \`showModal()\` (Escape closes it and
  focus comes back).

## Rules

- **Never change \`id\`.** It is how the platform matches this folder to the app.
- \`slug\` is the app's address and cannot be changed by a push.
- Whether the app is private or open to anyone with the link is set in the
  platform, not here.
- The page runs sandboxed: no cookies or localStorage, and it reaches the
  platform only through \`legs\`.
- Run \`8legs validate\` before pushing.
`;

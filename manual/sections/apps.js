export default {
  id: 'apps',
  label: "Apps",
  title: "Apps",
  screen: 'apps',
  where: '[[Build|בנייה]] › [[Apps]]',
  who: 'Anyone who may build in the organization',
  keywords: ['app', 'web page', 'internal tool', 'dashboard page', 'portal', 'form', 'html', 'site', 'אפליקציה', 'דף', 'ממשק', 'כלי פנימי', 'טופס', 'פורטל'],
  about: `An app is a small web interface of your own that the platform hosts: a dashboard over a table, a custom chat with one of your agents, an internal tool. It is a folder of web files — an HTML page, scripts, styles — served as they are at \`/a/<slug>/\`.

### Making one

On the [[Apps]] screen press [[New app|אפליקציה חדשה]] and name it. The name gives the app its address, which does not change afterwards. It starts with a working starter page, and it starts private.

### Editing it

- **In the platform** — the [[Files|קבצים]] tab edits any file; [[Save & publish|שמור ופרסם]] makes the edit live.
- **In your own editor** — [[Build on local IDE]] gives the command: \`8legs pull --app <slug>\`, edit, \`8legs push\`.
- **With git** — \`8legs git\` points the folder at the app’s GitHub repo. A \`git push\` to \`main\` that validates goes live; one that does not is marked ✗ on GitHub and the live app does not move. Other git branches are kept in git and not served.

There is no build step. If you use a bundler, commit what it produces. Files are text — HTML, JS, CSS, JSON, SVG — up to 300 files and 2 MB in all.

### What the folder holds

\`\`\`
app.json        id, name, description, entry page, linked agents and tables
index.html      the page that opens (app.json's "entry" can name another)
…               any other file, referenced by relative path
AGENTS.md       how to edit this app — for Claude Code
.8legs/lock.json  id and version
\`\`\`

### Reaching agents and tables

An app can use only what it links. Link an agent or a table on the app’s **AI Agents & Tables** tab (or in \`app.json\`), under a name your code will use. Every page then has a global \`legs\`:

\`\`\`
const { name, openingMessage } = await legs.agent('support').info();
const chat = legs.agent('support').chat();
const reply = await chat.send('hello');          // keeps the conversation

const leads = legs.table('leads');
const { rows, total, columns } = await leads.rows({ q: '', limit: 100 });
await leads.add({ name: 'Dana' });
await leads.update(rowId, { status: 'won' });
await leads.remove(rowId);
\`\`\`

A table can be linked **read-only**, and then the app can list its rows and nothing else.

The **Apps** list shows each app as a live thumbnail. There the page runs with \`legs.thumbnail\` set to \`true\` and can only read: \`info()\` and \`rows()\` work, while sending to an agent, writing to a table, running an automation and \`legs.ai()\` are refused, so looking at the list never costs anything or changes data.

### Asking a model directly

Switch on **AI** in the app’s Links (or put \`"ai": true\` in \`app.json\`) and the page can ask a model with no agent around it. It runs on the model chosen there, from the organization’s list, or on the organization’s default.

\`\`\`
const summary = await legs.ai('Summarise in one line: ' + text);
const fields = await legs.ai({ system: 'You extract fields.', prompt: text, json: true });  // parsed JSON
const reply = await legs.ai({ messages: [{ role: 'user', content: 'hi' }], maxTokens: 500 });
\`\`\`

> **Careful:** Anyone who can open the app can make it call the model, and every call is charged to the organization. Switch AI on only for an app that needs it, and give it a monthly limit in Team › Usage & limits.

### Anything the platform does: the 8Legs API

Switch on **The 8Legs API** in the app’s Links (or put \`"api": true\` in \`app.json\`) and the page can run any of the tools an outside assistant gets over MCP, with the same names, arguments and answers. In a private app it acts as whoever opens it, with their access. An app open to anyone with the link acts as the admin who switched it on, and only with the tools it lists: \`"api": ["list_tables", "read_table"]\`.

\`\`\`
const bots = await legs.api('list_chatbots');            // parsed JSON, or text
await legs.api('start_call_campaign', { campaign: 'Reminders', confirm: true });
const tools = await legs.api.tools();                    // what this app may run
const me = await legs.me();                              // who opened it (null when anyone can)
const raw = await legs.api.request('GET', 'tables');     // the REST endpoints, "api": true only
\`\`\`

> **Careful:** Only the organization’s admin can switch the API on, and while it is on only the admin can change the app. A private app’s address acts as the person it was opened for for 12 hours: share the app, not the address.

### Outside APIs

With \`"fetch": true\` the page calls any public API through the platform, with no CORS trouble. \`{{vars.NAME}}\` is filled from the organization’s global variables that are not secret.

\`\`\`
const r = await legs.fetch('https://api.example.com/items?q=1', { method: 'POST', headers: { Authorization: 'Bearer {{vars.EXAMPLE_TOKEN}}' }, body: { a: 1 } });
// → { status, ok, headers, body }  (body is parsed JSON when it is JSON)
\`\`\`

A secret key does not belong in a page: put the call in an automation (its steps take secrets) and run it with \`legs.automation(name).run(input)\`.

### Phone calls from a button

Switch on **Phone calls** in the app’s Links (or put \`"calls": true\` in \`app.json\`) and a button on the page can have one of its linked AI Agents call a person, from one of the organization’s numbers. The agent talks by its own prompt and opening message, and \`variables\` fill its \`{{variables}}\`, so it knows the person’s details from the first word.

\`\`\`
button.onclick = async () => {
  const call = await legs.agent('sales').call(lead.phone, {
    name: lead.name,
    variables: { car_type: lead.car },          // the agent's {{car_type}}
    fields: [{ name: 'test_drive', description: 'the day they want a test drive' }],
  });
  // → { id, status: 'waiting' | 'calling', phone }  (status 'opted_out': the number asked not to be called)
  const done = await legs.calls.wait(call.id, { onUpdate: c => status.textContent = c.status });
  // → { status: 'talked' | 'not_reached' | …, answered, outcome, summary, fields, transcript, duration }
};
await legs.calls.get(id);       // how it goes, at any time
await legs.calls.cancel(id);    // not placed if it is not on yet
await legs.calls.list({ phone: lead.phone, limit: 3 });   // the calls this app placed, newest first
\`\`\`

Other options: \`goal\`, \`opening\`, \`outcomes\`, \`language\` (\`he\`/\`en\`), \`attempts\` (1–5), \`retryMinutes\`, \`onlyInHours\` and \`from\` (one of the organization’s numbers). The call is recorded and kept with the conversations. An app reads only the calls it placed.

> **Careful:** Every call is real and costs money. Only the organization’s admin can switch calls on, and while they are on only the admin can change the app. A number on the do-not-call list is not called, and one already being called is not called again until that call ends. In an app anyone with the link can open: only numbers in the calling number’s country, a few calls a minute and 100 a day, and what was said is not shown on the page — unless the admin ticks **Show what was said** (\`"calls": { "showWhatWasSaid": true }\`), for an app such as a demo whose calls anyone with its link may read.

### Versions

Every save and every push is kept as a version, and exactly one is live. The [[Versions|גרסאות]] tab makes an earlier one live again at once; nothing is deleted by going back.

### Who can open it

- [[Private|פרטי]] (the default) — only you, signed in. The address alone opens nothing.
- [[Anyone with the link|כל מי שיש לו קישור]] — no sign-in. Whoever opens it can use the agents and tables the app links, so link a table read-only unless visitors are meant to write to it.

> **Careful:** An app’s page runs sandboxed, apart from the platform: it has no cookies or localStorage, and reaches your account only through \`legs\`.`,
  tasks: [
    {
      id: 'new',
      title: 'Make a new app',
      steps: `1. Open [[Apps]] and press [[New app|אפליקציה חדשה]].
2. Write its [[Name|שם]] (it gives the app its address, which does not change) and, optionally, [[What it is for|למה היא משמשת]].
3. Press [[Create app|צור אפליקציה]]. It opens with a working starter page, private to you.

> **Tip:** The fastest way to build one is to ask the assistant: “Build an app that shows today's leads from the Leads table, with a button to mark one as called.” See [Ask the assistant to build something](#home/build-by-asking).`,
    },
    {
      id: 'edit',
      title: 'Edit an app’s pages',
      steps: `1. Open the app › [[Files|קבצים]] and pick a file on the left.
2. Edit it. To add a file, type its path (pages/about.html) in the box under the editor and press +.
3. Press [[Save & publish|שמור ופרסם]]. The edit is live at once, and kept as a version.
4. [[Preview|תצוגה]] shows the live app; [[Open in a tab|פתח בלשונית]] opens it on its own.`,
    },
    {
      id: 'link',
      title: 'Let an app talk to an AI Agent, a table or an automation',
      steps: `1. Open the app › [[AI Agents & Tables|AI Agents וטבלאות]].
2. Under [[AI Agents]], [[Tables]] or [[Automations]], press [[+ Link one…|+ קשר…]] and pick it.
3. Keep or change [[The name your code uses|השם שהקוד שלך משתמש בו]], and mark a table [[read-only|קריאה בלבד]] unless the app should write to it.
4. Use it in the code with the line shown under it, such as await legs.table('leads').rows().
5. Further down, switch on [[This app may call a model|האפליקציה יכולה לקרוא למודל]], [[This app may use the 8Legs API|האפליקציה יכולה להשתמש ב-API של 8Legs]], [[This app may call outside APIs|האפליקציה יכולה לקרוא ל-API חיצוניים]] or [[This app may have its AI Agents call people|האפליקציה יכולה לגרום לסוכנים שלה להתקשר לאנשים]] if it needs them.
6. Press [[Save & publish|שמור ופרסם]].`,
    },
    {
      id: 'share',
      title: 'Share an app with people outside the organization',
      steps: `1. Open the app › [[Sharing & settings|שיתוף והגדרות]].
2. Under [[Who can open it|מי יכול לפתוח אותה]], choose [[Anyone with the link|כל מי שיש לו קישור]] (or [[Private|פרטי]] to close it again).
3. Copy the link shown and send it. Whoever opens it can use the AI Agents and tables the app links.`,
    },
    {
      id: 'rollback',
      title: 'Go back to an earlier version of an app',
      steps: `1. Open the app › [[Versions|גרסאות]].
2. Press [[Make live|הפוך לחיה]] on the version you want. It is live at once; nothing is deleted.`,
    },
    {
      id: 'delete',
      title: 'Delete an app',
      steps: `1. Open the app › [[Sharing & settings|שיתוף והגדרות]].
2. Press [[Delete this app|מחק את האפליקציה]] and confirm. Its address stops working.`,
    },
  ],
};

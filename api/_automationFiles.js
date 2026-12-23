/**
 * Turns an automation into a folder of files and back again.
 *
 * The same contract `_agentFiles.js` and `_appFiles.js` keep:
 *
 *     filesToAutomation(automationToFiles(a, id), { id }).automation  deep-equals  a
 *
 * for any `a` that came out of `checkAutomation`. A push runs the second half,
 * so a field this forgets is a field a push deletes; the probe checks it.
 *
 *   automation.json   what it does: the trigger, the steps, how they connect
 *   steps/<id>.py     the code of each Code step, as a file an editor can run
 *   layout.json       where each step sits on the canvas — and nothing else
 *
 * Where a step sits is kept apart on purpose. It changes whenever someone
 * drags a box, means nothing to the logic, and would bury every real change
 * in a diff. Delete the file, or leave a new step out of it, and the platform
 * places the step itself.
 *
 * Secrets are not here, and neither is whether the automation is switched on
 * or its webhook address: those belong to the platform, not to the folder.
 */
import { json, parseJson } from './_agentFiles.js';
import { checkAutomation, portsOf, TRIGGER_ID, STEPS, TRIGGERS, isTriggerId } from './_automationSpec.js';

/* Files the platform writes into the folder; an automation cannot have its own. */
const GENERATED = new Set(['AGENTS.md', 'CLAUDE.md', '.gitignore']);
const CODE = /^steps\/([a-z][a-z0-9_]{0,39})\.py$/;

/* ─────────────────── automation → files ─────────────────── */

export function automationToFiles(def, id) {
  const files = {};
  const layout = { [TRIGGER_ID]: def.trigger.position };
  for (const t of def.moreTriggers || []) layout[t.id] = t.position;
  const steps = [];
  for (const s of def.steps || []) {
    layout[s.id] = s.position;
    const { code, ...config } = s.config || {};
    const step = { id: s.id, type: s.type, name: s.name || '' };
    if (s.type === 'code') {
      files[`steps/${s.id}.py`] = String(code || '');
      step.config = config;
    } else {
      step.config = s.config || {};
    }
    if (s.onError === 'continue') step.onError = 'continue';
    if (s.retries) step.retries = s.retries;
    steps.push(step);
  }
  files['automation.json'] = json({
    version: '1.0',
    id,
    name: def.name || '',
    description: def.description || '',
    trigger: { type: def.trigger.type, config: def.trigger.config || {} },
    ...((def.moreTriggers || []).length ? { moreTriggers: def.moreTriggers.map((t) => ({ id: t.id, type: t.type, config: t.config || {} })) } : {}),
    steps,
    /* "out" is the port almost every connection leaves by; it goes unsaid. */
    edges: (def.edges || []).map(e => (e.port && e.port !== 'out' ? { from: e.from, port: e.port, to: e.to } : { from: e.from, to: e.to })),
  });
  files['layout.json'] = json(layout);
  files['.gitignore'] = ['.8legs/', '__pycache__/', '*.log', '.DS_Store', ''].join('\n');
  files['AGENTS.md'] = AGENTS_MD;
  files['CLAUDE.md'] = '@AGENTS.md\n';
  return files;
}

/* ─────────────────── files → automation ─────────────────── */

/**
 * The automation a folder describes, or everything wrong with the folder.
 *
 * Stricter than the canvas: the canvas quietly drops a connection to a step
 * that was just deleted, because that is what deleting a step means. In a
 * file, a connection to a step that is not there is a typo, and saying
 * nothing would make the push do something other than what was written.
 */
export function filesToAutomation(files, existing = {}) {
  const errors = [];
  const config = parseJson(files, 'automation.json', errors);
  if (!config) return { automation: null, errors };
  if (typeof config !== 'object' || Array.isArray(config)) {
    return { automation: null, errors: ['automation.json must be an object'] };
  }
  if (existing.id && config.id && config.id !== existing.id) {
    errors.push('automation.json: id does not match this automation — it must not be changed');
  }

  let layout = {};
  if (files['layout.json'] !== undefined) {
    const parsed = parseJson(files, 'layout.json', errors);
    if (parsed && (typeof parsed !== 'object' || Array.isArray(parsed))) errors.push('layout.json must be an object of step id → { x, y }');
    else if (parsed) layout = parsed;
  }

  const trigger = config.trigger && typeof config.trigger === 'object' ? config.trigger : {};
  if (!TRIGGERS[trigger.type]) errors.push(`automation.json: trigger.type must be one of ${Object.keys(TRIGGERS).join(', ')}`);
  if (config.moreTriggers !== undefined && !Array.isArray(config.moreTriggers)) errors.push('automation.json: moreTriggers must be a list');
  const moreTriggers = (Array.isArray(config.moreTriggers) ? config.moreTriggers : []).map((t, i) => {
    if (!t || typeof t !== 'object') { errors.push(`automation.json: moreTriggers[${i}] must be an object`); return null; }
    if (!TRIGGERS[t.type]) errors.push(`automation.json: moreTriggers[${i}].type must be one of ${Object.keys(TRIGGERS).join(', ')}`);
    return { id: t.id, type: t.type, config: t.config, position: layout[t.id] };
  }).filter(Boolean);
  const triggerIds = new Set([TRIGGER_ID, ...moreTriggers.map((t) => t.id).filter(isTriggerId)]);

  if (config.steps !== undefined && !Array.isArray(config.steps)) errors.push('automation.json: steps must be a list');
  const list = Array.isArray(config.steps) ? config.steps : [];
  const steps = [];
  const byId = new Map();
  list.forEach((s, i) => {
    if (!s || typeof s !== 'object') { errors.push(`automation.json: steps[${i}] must be an object`); return; }
    const step = {
      id: s.id, type: s.type, name: s.name || '',
      config: s.config && typeof s.config === 'object' ? { ...s.config } : {},
      position: layout[s.id],
      onError: s.onError, retries: s.retries,
    };
    if (s.type === 'code') {
      const path = `steps/${s.id}.py`;
      if (files[path] === undefined) errors.push(`${path} is missing (the code of the step "${s.id}")`);
      else if (typeof files[path] !== 'string') errors.push(`${path} is not text`);
      else step.config = { ...step.config, code: files[path] };
    }
    steps.push(step);
    if (typeof s.id === 'string') byId.set(s.id, step);
  });

  for (const path of Object.keys(files)) {
    if (GENERATED.has(path) || path === 'automation.json' || path === 'layout.json') continue;
    if (path.startsWith('.8legs/') || path.startsWith('.git/')) continue;
    const m = CODE.exec(path);
    if (m && byId.has(m[1]) && byId.get(m[1]).type === 'code') continue;
    if (m) errors.push(`${path} has no Code step called "${m[1]}" in automation.json`);
    else errors.push(`${path} is not part of an automation — it holds automation.json, layout.json and steps/<id>.py`);
  }

  if (config.edges !== undefined && !Array.isArray(config.edges)) errors.push('automation.json: edges must be a list');
  const edges = [];
  (Array.isArray(config.edges) ? config.edges : []).forEach((e, i) => {
    const edge = { from: String((e && e.from) || ''), port: String((e && e.port) || 'out'), to: String((e && e.to) || '') };
    const from = triggerIds.has(edge.from) ? { id: edge.from } : byId.get(edge.from);
    if (!from) { errors.push(`automation.json: edges[${i}] leaves "${edge.from}", which is not a step`); return; }
    if (!byId.has(edge.to)) { errors.push(`automation.json: edges[${i}] leads to "${edge.to}", which is not a step`); return; }
    if (STEPS[from.type] || triggerIds.has(from.id)) {
      const ports = portsOf(from);
      if (!ports.includes(edge.port)) {
        errors.push(`automation.json: edges[${i}] leaves "${edge.from}" by "${edge.port}"; it has ${ports.length ? ports.map(p => `"${p}"`).join(', ') : 'no way out'}`);
        return;
      }
    }
    edges.push(edge);
  });

  const { automation, structural } = checkAutomation({
    name: config.name || existing.name || '',
    description: config.description || '',
    trigger: { type: trigger.type, config: trigger.config, position: layout[TRIGGER_ID] },
    moreTriggers,
    steps, edges,
  });
  for (const problem of structural) if (!errors.includes(problem)) errors.push(problem);
  if (errors.length) return { automation: null, errors };
  return { automation, errors: [] };
}

export const AGENTS_MD = `# 8Legs automation

This folder is one automation on [8legs.world](https://www.8legs.world): a
trigger, then steps that run in order. Edit the files, then \`8legs push\`.

| What to change | Where |
|---|---|
| The trigger, the steps, how they connect | \`automation.json\` |
| The Python of a Code step | \`steps/<step id>.py\` |
| Where the boxes sit on the canvas | \`layout.json\` (optional — leave a step out and the platform places it) |

## Draft, test, publish

\`8legs push\` saves the **draft**. Nothing live changes.
\`8legs run\` runs the draft once, for real, and prints what every step returned.
\`8legs publish\` (or \`8legs push --publish\`) makes the draft what the trigger fires.
\`8legs versions\` lists what was published; \`8legs rollback <n>\` puts one back.

With git: \`main\` is what is published. A \`git push\` to main that validates
is published at once; one that does not is marked failed and changes nothing.

## automation.json

\`\`\`json
{
  "id": "…never change this…",
  "name": "New lead follow-up",
  "trigger": { "type": "webhook", "config": { "respond": "now" } },
  "steps": [
    { "id": "score", "type": "code", "name": "Score the lead",
      "config": { "inputs": [{ "key": "lead", "value": "{{trigger.body}}" }] } },
    { "id": "hot", "type": "if", "name": "Hot?",
      "config": { "match": "all", "conditions": [{ "left": "{{score.score}}", "op": "gte", "right": 80 }] } },
    { "id": "crm", "type": "http", "name": "Add to CRM",
      "config": { "method": "POST", "url": "https://api.example.com/leads",
                  "auth": { "type": "bearer", "token": "{{secrets.CRM_TOKEN}}" },
                  "bodyType": "json", "body": "{\\"name\\": \\"{{trigger.body.name}}\\"}" } }
  ],
  "edges": [
    { "from": "trigger", "to": "score" },
    { "from": "score", "to": "hot" },
    { "from": "hot", "port": "yes", "to": "crm" }
  ]
}
\`\`\`

A step \`id\` is lowercase letters, digits and \`_\`. Other steps refer to the
step by it, so renaming one means updating every \`{{id.…}}\` that reads it.

### Triggers

| type | config | what steps read |
|---|---|---|
| \`manual\` | \`fields: [{ key, value }]\` — the inputs, with example values | \`{{trigger.<key>}}\` |
| \`webhook\` | \`respond\`: \`"now"\` or \`"wait"\` (answer with the Output); \`secret\`: a secret's name to require in \`X-Hook-Secret\` | \`{{trigger.body}}\`, \`.query\`, \`.headers\`, \`.method\` |
| \`schedule\` | \`mode: "every"\` + \`every\`, \`unit\` (minutes/hours/days) · \`mode: "daily"\` + \`time\` ("09:00"), \`days\` (0=Sunday) · \`mode: "cron"\` + \`cron\`. Israel time. | \`{{trigger.scheduledFor}}\` |
| \`whatsapp\` | \`connection\`: a WhatsApp connection's name; \`match\`: \`"any"\`, \`"contains"\` or \`"starts"\` + \`text\`; \`from\`: phone numbers to listen to (empty = everyone); \`alsoChatbot\`: true to let the number's agent answer too | \`{{trigger.from}}\`, \`.name\`, \`.text\`, \`.kind\`; \`.file\` — the photo or document sent, when the automation has an \`ocr\` step |
| \`email\` | \`connection\`: a Gmail or Microsoft 365 connection's name; \`query\`: only mail matching this search | \`{{trigger.from}}\`, \`.subject\`, \`.text\`, \`.id\`, \`.attachments\` |
| \`table\` | \`table\`: a Table's id — fires for each row added to it | \`{{trigger.row.<column>}}\`, \`{{trigger.rowId}}\` |
| \`conversation_end\` | \`agentIds\` (empty = any agent), \`channels\` (\`phone\`, \`whatsapp\`, \`widget\`, \`app\`; empty = any), \`minMessages\` (the fewest customer messages; default 1) — a conversation with one of the organization's agents ended: a call hung up, the agent ended the chat, or 30 minutes of quiet. Test chats do not count. | \`{{trigger.conversation}}\` (\`ref\`, \`link\`, \`channel\`, \`agentId\`, \`agentName\`, \`phone\`, \`summary\`, \`details\`, \`messages\`, \`customerMessages\`, \`startedAt\`, \`endedAt\`), \`{{trigger.transcript}}\` |
| \`tag_added\` | \`tagIds\` (empty = any tag), \`items\`: \`"conversation"\` (default), \`"run"\` or \`"any"\` — a tag was put on, by a person, the model or a tool's outcome. A tag on the automation's own runs does not start it. | \`{{trigger.tag.name}}\`, \`.tag.id\`, \`.itemType\`, \`.by\` (person / ai / rule), \`.reason\`; the conversation as for \`conversation_end\`, or \`{{trigger.run.id}}\`, \`.run.automationId\` |
| \`analysis_done\` | \`agentIds\`, \`when\`: \`"any"\`, \`"below"\` / \`"above"\` (with \`score\` 0–100; above means at least), \`"failed"\` or \`"passed"\` — a conversation was analyzed (the agent's conversation analysis is on) | \`{{trigger.analysis.score}}\`, \`.analysis.passed\`, \`.analysis.passScore\`, \`.analysis.summary\`, \`.analysis.goals\`; the conversation |
| \`campaign_done\` | \`campaignIds\`, \`agentIds\` (empty = any) — a call campaign called everyone it was going to. A campaign the automation's own \`campaign\` step started does not start it. | \`{{trigger.campaign}}\`: the same report a \`campaign\` step returns (\`total\`, \`talked\`, \`people\`, \`text\`, \`html\`, \`file\` …) |
| \`issue_opened\` | \`severities\` (\`high\`, \`medium\`, \`low\`; empty = any) — an issue was opened, by a person or by a tag | \`{{trigger.issue.key}}\`, \`.issue.title\`, \`.issue.description\`, \`.issue.severity\`, \`.issue.status\`, \`.issue.openedBy\`; the conversation, when it is about one |

Every platform event also hands in \`{{trigger.event}}\`, its type. A
conversation is never named by its id (it can hold a phone number): use
\`ref\` and \`link\`. An automation hears only of events after it was
published, and only while it is switched on.

#### More than one trigger

An automation may start in up to 8 ways. The first trigger is \`trigger\`;
the others go in \`moreTriggers\`, each with an id of its own
(\`trigger_2\`, \`trigger_3\` …) and its own \`type\` and \`config\`:

\`\`\`json
"moreTriggers": [
  { "id": "trigger_2", "type": "schedule", "config": { "mode": "daily", "time": "08:00" } }
]
\`\`\`

Connect each one like a step (\`{ "from": "trigger_2", "to": "report" }\`); they
may lead to the same steps or to steps of their own. A run follows only the
connections of the trigger that started it, so a step that two triggers lead
to runs once. \`{{trigger.…}}\` is what that trigger handed in, and
\`{{run.trigger}}\` says which it was (\`{{run.triggerType}}\`: its kind), for
an \`if\` that tells them apart. One \`manual\` and one \`webhook\` at most; a
test, \`8legs run\` and another automation's \`call\` start the \`manual\` one
(the first trigger when there is none); \`8legs run --trigger trigger_2\`
starts that one. Their places on the canvas are in
\`layout.json\` under their ids.

### Steps

| type | config | ways out | returns |
|---|---|---|---|
| \`code\` | \`inputs: [{ key, value }]\`, \`packages\` (pip, comma separated) — the code is \`steps/<id>.py\` | out | whatever \`run\` returns |
| \`http\` | \`method\`, \`url\`, \`params\`, \`headers\` (\`[{ key, value, on }]\`), \`auth\` (\`none\`/\`bearer\`/\`basic\`/\`apikey\`), \`bodyType\` (\`none\`/\`json\`/\`form\`/\`text\`), \`body\`, \`form\`, \`timeout\`, \`failOnStatus\` | out | \`status\`, \`ok\`, \`headers\`, \`body\` |
| \`if\` | \`match\` (\`all\`/\`any\`), \`conditions: [{ left, op, right }]\` — op: eq, neq, contains, not_contains, starts, ends, gt, gte, lt, lte, empty, not_empty | yes, no | \`result\` |
| \`switch\` | \`value\`, \`cases: [{ id, value }]\` | each case id, default | \`case\` |
| \`loop\` | \`items\` — a list (at most 500), \`concurrency\` (items at once, 1–20, default 1) | each, done | \`count\`, \`results\` (what each item's last step returned, in order) |
| \`parallel\` | \`branches: [{ id, name }]\` (2–10; the id is its port), \`wait\` (\`all\`: go on when every branch has finished; \`any\`: when the first has, stopping the rest) | each branch id, done | \`branches\` (branch id → what its last step returned), \`first\`, \`finished\`; and every branch step's own result, as \`{{step_id.…}}\` |
| \`wait\` | \`mode\`: \`"for"\` (default) — \`amount\`, \`unit\` (seconds/minutes/hours/days) · \`"until"\` — \`at\` (a date and time, often a reference: \`{{trigger.row.appointment}}\`; Israel time when it has no zone; 2026-12-24 09:30 or 24/12/2026 09:30), \`offsetAmount\`, \`offsetUnit\`, \`offsetDir\` (\`before\`/\`after\`) · \`"condition"\` — \`table\`, \`rowId\`, \`match\` (all/any), \`conditions\` (as an \`if\`'s, reading the row as \`{{row.<column>}}\`), \`every\` (minutes between looks, ≥1), \`amount\` + \`unit\` (give up after, ≤30 days) | out; condition: met, timeout | for: \`waitedSeconds\`; until: \`until\`, \`late\` (the time had passed); condition: \`met\`, \`row\` |
| \`set\` | \`fields: [{ key, value }]\` | out | the fields |
| \`call\` | \`automationId\`, \`fields\` — runs another published automation | out | its Output |
| \`output\` | \`fields\` — what the automation returns | (none) | the fields |
| \`whatsapp\` | \`connection\`, \`to\` (a phone number with country code, or a group id), \`text\` | out | \`queued\`, \`to\` |
| \`approval\` | \`channel\`: \`"whatsapp"\` (default; \`connection\` a WhatsApp one, \`to\` a phone number), \`"email"\` (\`connection\` a mailbox, \`to\` an address, \`subject\`) or \`"app"\` (\`to\`: usernames, comma separated; empty = whoever may edit the automation); \`text\` (the question), \`fields: [{ key, value }]\` (values they may change before approving), \`timeoutHours\` — asks for yes or no and waits | yes, no, timeout | \`answer\`, \`approved\`, \`text\` (their note or reply), \`by\`, \`channel\`, \`fields\` (the values as approved), \`changed\` (which of them they changed) |
| \`wa_reply\` | \`connection\`, \`from\` (the person's phone number), \`amount\`, \`unit\` (minutes/hours/days) — waits for that person's next WhatsApp message. It sends nothing: put a \`whatsapp\` step before it to ask. | reply, timeout | \`text\`, \`replied\`, \`from\`, \`name\`, \`kind\`; \`file\` when they sent one and the automation has an \`ocr\` step |
| \`email\` | \`connection\`, \`to\`, \`subject\`, \`body\`, \`cc\`, \`html\` (true: the body is HTML), \`attachments\` (a file \`{ name, mime, data }\` in base64, or a list of them, e.g. a \`campaign\` step's \`{{id.file}}\`; 3 MB in all) | out | \`id\` |
| \`email_search\` | \`connection\`, \`query\`, \`limit\` | out | \`messages\` (from, subject, text, id, attachments) |
| \`table\` | \`table\` (id), \`action\`: \`find\` (\`q\`, \`limit\`), \`add\` (\`fields\`), \`update\` (\`rowId\`, \`fields\`) | out | \`rows\` / \`row\` |
| \`agent\` | \`agentId\`, \`message\`, \`variables: [{ key, value }]\` (optional: fills the agent's \`{{variables}}\`) — asks one of your AI Agents | out | \`text\` |
| \`phone_call\` | \`agentId\` (the AI Agent that talks), \`to\` (the number to call, e.g. \`{{trigger.row.Phone}}\`), \`from\` (one of the organization's phone numbers, its id or the number; empty = its first), \`variables: [{ key, value }]\` (fill the agent's \`{{variables}}\` and tell it about the person), \`name\`, \`goal\` (what the call is for, added to the agent's own prompt; optional), \`opening\` (instead of the agent's opening message; optional), \`outcomes\` (the outcomes it picks from; default Goal reached / Interested / Not interested / Call back later / Wrong person, said in the call's language), \`fields: [{ name, description }]\` (what to find out), \`language\` (\`he\`/\`en\`), \`attempts\` (1–5), \`retryMinutes\` (≥30), \`onlyInHours\` (true: Sun–Thu 09–20, Fri 09–13, Israel time; false: any time), \`waitHours\` (give up after; default 24) — the agent calls the person and the run waits for the call to end | answered, no_answer | \`answered\`, \`status\` (talked / not_reached / opted_out / timeout), \`outcome\`, \`note\`, \`summary\`, \`fields\`, \`transcript\`, \`attempts\`, \`duration\` (seconds), \`phone\`, \`conversationId\` |
| \`campaign\` | \`agentId\` (the AI Agent that talks), \`people\` (whom to call: a spreadsheet, e.g. \`{{trigger.attachments}}\` of an email with an Excel or CSV file, or rows, e.g. an \`ocr\` step's \`{{id.rows}}\`, or a list of phone numbers), \`phoneColumn\`, \`nameColumn\` (found by themselves when left empty), \`variableColumns: [{ key, value }]\` (the agent's variable ← the column that fills it; a column of the variable's own name fills it anyway), \`from\`, \`table\` (optional: each person is also a row of this table, found by phone or added, and what came of each call is written into it), \`rowValues: [{ key, value }]\` (put in every row it adds), \`name\`, \`kind\` (\`service\`/\`marketing\`; marketing needs \`consent: true\`), \`goal\`, \`opening\`, \`outcomes\`, \`fields: [{ name, description }]\`, \`language\`, \`attempts\` (1–5, default 3), \`retryMinutes\` (default 120), \`maxConcurrent\` (1–10, default 3), \`onlyInHours\` (default true), \`waitDays\` (give up waiting after; default 7) — starts a call campaign and the run waits until it is finished | out | \`finished\`, \`status\`, \`total\`, \`talked\`, \`notReached\`, \`optedOut\`, \`pending\`, \`reachRate\`, \`outcomes\` (outcome → how many), \`people\` (\`name\`, \`phone\`, \`status\`, \`outcome\`, \`summary\`, \`fields\`, \`link\`), \`text\`, \`html\` (the report, for an email), \`file\` (the report as an Excel file, for an email's \`attachments\`), \`campaignId\` |
| \`ai\` | \`prompt\`, \`json\` (true to get an object back), \`model\` (optional) | out | \`text\`, or the object |
| \`ocr\` | \`document\` — \`{{trigger.file}}\`, \`{{trigger.attachments}}\` (or one of them), a link, or a file's contents (base64, with \`name\`); \`mode\`: \`auto\` (a PDF's own text when it has some, the model for scans and photos) or \`ai\` (the model reads everything); \`model\` (optional) | out | \`text\`, \`name\`, \`type\`, \`pages\`, \`method\`; a spreadsheet also \`rows\` (objects by column name) and \`columns\`; for several: \`text\`, \`count\`, \`documents\`, \`skipped\` (not files it reads), \`failed\` (\`name\`, \`error\`), and \`rows\` of every spreadsheet |
| \`sql\` | \`connection\` (a database connection's name), \`query\` (one statement; a value goes in as \`:name\`, never as \`{{ }}\`), \`params: [{ key, value }]\` (each \`:name\`'s value, e.g. \`{ "key": "phone", "value": "{{trigger.from}}" }\`), \`limit\` (rows handed on, 1–5000, default 500), \`timeout\` (seconds, 1–120, default 30) | out | \`rows\` (objects by column), \`first\`, \`count\`, \`columns\`, \`rowCount\` (rows an insert/update/delete changed), \`truncated\`, \`insertId\` (MySQL) |
| \`browser\` | \`url\` (the page it opens first), \`actions: [{ do, … }]\` (at most 50, in order): \`goto\` (\`url\`), \`click\` (\`selector\`), \`fill\` (\`selector\`, \`value\`), \`select\` (\`selector\`, \`value\`: the option's text or value), \`check\` (\`selector\`, \`value\` true/false), \`press\` (\`key\`, optional \`selector\`), \`wait\` (\`selector\` to show, or \`seconds\` ≤ 30), \`read\` (\`selector\`, \`name\`; \`all: true\` for every match, \`attr\` for an attribute), \`read_table\` (\`selector\`, \`name\`), \`screenshot\` (\`name\`, \`full\`); \`timeout\` (seconds for all of it, 5–120, default 60) | out | \`url\`, \`title\`, \`text\` (the last page's), \`data\` (what each read, table and screenshot kept, by its name: a table is \`{ columns, rows }\`, a screenshot a file for an email's \`attachments\`), \`actions\` |
| \`studio\` | \`kind\`: \`image\`, \`presentation\` or \`video\`; \`words\` (what it shows, for whom, in which language: \`"A post for this week's offer: {{trigger.body.offer}}, in Hebrew"\`); \`brandKit\` (a Studio brand kit's name; empty = the default one; \`"none"\`); \`aspect\` (\`16:9\`, \`9:16\`, \`1:1\`, \`4:5\`, \`4:3\`, \`3:4\`; empty = the plan picks); \`count\` (pictures, 1–4); \`slides\` (3–25); \`seconds\` (a video, 2–45); \`model\` (\`auto\`); \`waitMinutes\` (0 = 10 for a picture, 20 for a presentation, 30 for a video; at most 180) | out | \`id\`, \`title\`, \`kind\`, \`link\` (its page in the Studio); a picture: \`image\`, \`images\` (addresses good for a week), \`file\` ({ name, mime, data } to attach); a presentation: \`slides\`, \`pptx\` (the PowerPoint, a week), \`image\`; a video: \`video\`, \`seconds\`, \`image\`; \`costUsd\` |
| \`document\` | \`template\` (a document template's name, from the Document templates screen), \`fields: [{ key, value }]\` (a value for each mark: \`{ "key": "client_name", "value": "{{trigger.body.name}}" }\`; a list for a \`{{#items}}\` section: \`{ "key": "items", "value": "{{sql_1.rows}}" }\`; \`client.name\` puts a value inside another), \`from\` (optional: an object whose keys are values too, such as \`{{ai_1}}\`; fields win), \`fileName\` (without the extension) | out | \`file\` ({ name, mime, data }: an email step attaches it), \`name\`, \`mime\`, \`size\`, \`link\` (downloads it for 30 days: for a WhatsApp message), \`kind\` (pdf, word or excel) |
| \`mcp\` | \`server\` (one of the organization's MCP servers, by name), \`tool\` (its name on that server), \`arguments\` (JSON text, references welcome: \`"{\\"title\\": \\"{{trigger.body.subject}}\\"}"\`), \`timeout\` (seconds, 1–120, default 60), \`failOnError\` (default true) | out | \`text\` (what the tool said), \`data\` (its structured answer, or its text read as JSON), \`isError\`, \`content\`, \`server\`, \`tool\` |

A \`wait\` step never holds anything up: a long wait, a wait until a date and a
wait for a row park the run, which goes on by itself when the time comes (a
row is looked at every \`every\` minutes).

Steps that wait (\`approval\`, \`wa_reply\`, \`phone_call\`, \`campaign\`, a
\`wait\` that parks) may sit inside a \`loop\` or a \`parallel\` branch. Each
item, or each branch, then runs as a pass of its own that waits by itself: a
loop asks for approval of each item, \`concurrency\` at a time, starting the
next as one is answered; a parallel asks two managers at once and goes on
when both (or, with \`wait: "any"\`, the first) have answered. Their steps show
in the run's log, each item's with its \`iteration\`. A pass that fails fails
its loop or parallel, and the passes still waiting are stopped.

An \`approval\` step by email sends an email with Approve and Reject buttons;
they open a page (\`/approve/…\`, good for that one question only) where the
person confirms, and changes the \`fields\` first if they want. In the app it
waits under Approvals on the Automations screen (and list_approvals /
answer_approval over MCP). On WhatsApp the person replies yes or no (כן / לא);
with \`fields\` the message also carries the page's link. The steps after read
what was approved as \`{{id.fields.<key>}}\`, so an email drafted by an \`ai\`
step can be approved, corrected, then sent:
\`fields: [{ "key": "reply", "value": "{{draft.text}}" }]\`, then a Send email
with \`body\` \`{{ask.fields.reply}}\`.

A \`phone_call\` step places a real call (a recorded one, kept with the
agent's conversations) the moment it runs, or at the next calling hour with
\`onlyInHours\`. No answer, busy or a voicemail is tried again after
\`retryMinutes\`, up to \`attempts\`. While the call is on the run waits;
it goes on by \`answered\` when a person talked, by \`no_answer\` otherwise. A
number that asked not to be called again is not called (\`no_answer\`,
status \`opted_out\`). Inside a \`loop\` it calls each item's person (as many
at once as the loop's \`concurrency\`); a \`campaign\` step is better for a
long list.

A \`campaign\` step (Call campaign) starts a call campaign, shown on the
campaigns screen like any other, and the run waits, parked, until it is
finished: everyone called, within calling hours, with retries, never a number
that asked not to be called. Then it goes on with the report, ready for a
Send email step: \`html\` as the body (with \`html: true\`) and \`file\` as an
attachment. It calls for real, in a test run too; testing the step on its
own reads the list and shows whom it would call. Stopping the run pauses the
campaign; when \`waitDays\` runs out first, the run goes on with the report
so far (\`finished: false\`) and the campaign keeps calling. Rows it adds to
\`table\` do not start that table's automations.

An \`ocr\` step (Read document) reads PDF, Word (.docx), Excel (.xlsx), CSV
and pictures (JPEG, PNG, WebP, GIF) up to 10 MB, and hands on the text as it
is written; a spreadsheet's rows come as \`rows\` too (its first sheet; the
first row names the columns). Put an
\`ai\` step with \`json: true\` after it to pull out fields (an invoice's
number and total), and a \`table\` step to keep them. A WhatsApp file is kept
30 days and only for an automation with an \`ocr\` step; an email attachment
is fetched from the mailbox when it is read.

A \`sql\` step runs one query on a database the organization connected under
Connections (PostgreSQL, MySQL or SQL Server). Values never go into the
query's text: the query names them \`:name\` and \`params\` gives each one, so
whatever a customer wrote cannot change what the query does (\`{{ }}\` in a
query is refused). \`select * from orders where phone = :phone and status =
:status\` with \`params\` phone ← \`{{trigger.from}}\` and status ← \`open\`. A
PostgreSQL cast is still \`::\` (\`:id::int\`). An object or a list is sent as
JSON text. Testing the step on its own runs the query in a transaction that is
then undone; a test run of the whole automation changes the database for
real. A query that changes the database is never run twice when a run is
picked up again after a crash.

A \`browser\` step goes through a site the way a person would, for a system
with no API: it opens \`url\`, then does \`actions\` in order. A selector is
CSS (\`#email\`, \`input[name=user]\`, \`button[type=submit]\`) or the words on
an element (\`text=Sign in\`). A password comes from \`{{secrets.NAME}}\` or
\`{{vars.NAME}}\` and is kept out of the run's log. Each \`read\`,
\`read_table\` and \`screenshot\` keeps what it got under its \`name\`:
\`{{browser_1.data.balance}}\`, \`{{browser_1.data.orders.rows}}\`. It signs in
for that run only (cookies do not carry over to the next run), loads only
public addresses, and fails naming the action that did not work ("action 3
(click text=Sign in) could not find …"). Testing it on its own does the
actions for real.

A \`document\` step fills one of the organization's document templates (a
quote, a contract, an invoice, a report) and hands on the file: a PDF (a page
designed in 8Legs), or the organization's own Word or Excel file. A template
marks each value \`{{name}}\`, and rows that repeat \`{{#items}} … {{/items}}\`;
the step gives each mark its value under \`fields\`. Send it on with an email
step (\`attachments: "{{document_1.file}}"\`) or its \`link\` in a WhatsApp
message. Templates are made on the Document templates screen (or with
save_document_template); the step names one.

An \`mcp\` step runs one tool of one of the organization's MCP servers (the MCP
screen in 8Legs): \`{ "server": "Linear", "tool": "create_issue", "arguments":
"{\\"title\\": \\"{{trigger.body.subject}}\\"}" }\`. It hands on \`text\`, \`data\` and
\`isError\`, and acts on the other side for real, in a test too.

A \`studio\` step makes a picture, a presentation or a video in 8Legs Studio
from its \`words\`, in the organization's brand kit, and the run waits for it
(parked; a video takes minutes). A schedule trigger and a studio step make a
weekly post on their own; an email or WhatsApp step sends \`{{studio_1.file}}\`
or \`{{studio_1.image}}\`. It is paid for in 8Legs tokens, in a test run too;
testing the step on its own only plans it and answers what it would cost.

Any step may also carry \`"onError": "continue"\` (the next step reads the
failure as \`{{id.error}}\`) and \`"retries": 1..3\`.

### References

A value reads an earlier step as \`{{step_id.field.deeper[0]}}\`, the trigger
as \`{{trigger.…}}\`, a secret as \`{{secrets.NAME}}\`, one of the
organization's global variables as \`{{vars.NAME}}\`, and inside a loop
\`{{item}}\` and \`{{index}}\`. A value that is nothing but one reference keeps
its type (a number stays a number, a list a list); inside longer text it is
written in as text.

A loop's body is every step reached from its \`each\` port, and a parallel
branch's every step reached from its port. Nothing outside may connect into
them, and two branches never meet: what comes after them goes on from the
parallel's \`done\`, where every branch step's result can be read. Loops and
parallels go at most 3 deep inside each other.

## A Code step

\`\`\`python
import os

def run(**inputs):
    lead = inputs["lead"]            # the step's inputs, by key
    token = os.environ["CRM_TOKEN"]  # the automation's secrets, and the
                                     # organization's global variables
    return {"score": 90}             # a dict, list, number or text
\`\`\`

\`{{ }}\` is never filled in inside the code — pass values in through \`inputs\`.

## Rules

- **Never change \`id\`** in automation.json. It is how the platform matches this folder to the automation.
- **Secrets never land here.** Set them in the platform (Settings, on the automation) and refer to them by name.
- A \`connection\` is named, not copied: the account behind it is connected in the platform, under Connections.
- Only \`automation.json\`, \`layout.json\` and \`steps/<id>.py\` are carried; any other file is refused.
- Run \`8legs validate\` before pushing.
`;

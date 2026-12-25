export default {
  id: 'automations',
  label: "Automations",
  title: "Automations",
  screen: 'automations',
  where: '[[Build|בנייה]] › [[Automations]]',
  who: 'Anyone who may build in the organization',
  keywords: ['workflow', 'zapier', 'n8n', 'trigger', 'webhook', 'schedule', 'cron', 'step', 'flow', 'integration', 'run', 'אוטומציה', 'תהליך', 'טריגר', 'תזמון', 'וובהוק', 'צעד', 'זרימה'],
  about: `An automation is a workflow the platform runs for you: one **trigger**, then **steps** that run in the order you connect them. You draw it once on a canvas, and it runs every time the trigger fires.

### Triggers

- **Manual run** — someone presses Run, or an agent, an app or another automation runs it. Its input fields are what it expects to be handed.
- **Webhook** — a request to the automation’s own address. It can answer at once, or wait and answer with the automation’s Output. It can require a secret header.
- **Schedule** — every N minutes, hours or days; at a time of day on chosen days; or cron. Israel time.
- **WhatsApp message** — a direct message to one of your linked numbers: every message, or ones starting with or containing some text, from anyone or from listed numbers.
- **New email** — mail arriving in a connected mailbox, optionally only mail matching a search. Looked at once a minute.
- **New table row** — a row added to one of your Tables, by a person, an agent or an app.

### Steps

- **Code** — Python: \`def run(**inputs)\` returns a value. Any pip package; secrets arrive in \`os.environ\`.
- **HTTP request** — method, address, query, headers, auth (bearer, basic, API key) and a JSON, form or text body. **Send** runs it on the spot; **Import cURL** fills it from a command.
- **If**, **Switch**, **Loop**, **Wait** — branch on a condition, pick a path by a value, repeat steps for each item of a list (up to 500), pause for seconds or days.
- **Set values**, **Output**, **Run automation** — name values for later, say what the automation returns, run another automation and use its Output.
- **Send WhatsApp** — from a connected number, to a phone number or a group.
- **Wait for WhatsApp reply** — parks the run until one person writes to the connected number, then goes on by *they replied* with what they wrote, or by *no answer* when the time allowed is up. It sends nothing itself: Send WhatsApp, then wait, then an If on the reply, and so on for a whole conversation.
- **Ask for approval** — asks one person a yes/no question on WhatsApp and waits. The run goes on by *yes*, *no*, or *no answer* once the time allowed is up.
- **Send email**, **Find emails** — through a connected Gmail or Microsoft 365 mailbox.
- **Table** — find rows, add a row, update a row.
- **Ask AI Agent** — one of your agents answers, with its prompt, knowledge and tools. Its **Variables** fill the agent’s \`{{variables}}\`.
- **Phone call** — one of your agents calls a person from one of the organization’s numbers, and the run waits, parked, until the call is over. It goes on by *they talked* or *not reached*, with the outcome, a summary, what the agent noted down and the transcript. Its **Variables** fill the agent’s \`{{variables}}\` (the car type, the date of the appointment). A test run calls for real, and someone on the do-not-call list is never called.
- **AI** — one prompt to the organization’s model, answered as text or as JSON.
- **SQL query** — a query on your own Postgres, MySQL or SQL Server database, through a saved connection, with \`:name\` values sent apart from the query.
- **Browser** — opens a site in a real browser, signs in, fills forms, clicks and reads what is on the page. For systems with no API.
- **MCP tool** — runs one tool of a server connected under **MCP**, with its arguments as JSON (values from earlier steps inside). Hands on \`{{id.text}}\` and, when the tool gives data or its text is JSON, \`{{id.data}}\`.
- **Create document** — a PDF, Word or Excel file from one of your **Document templates**, filled with the run’s values. Attach \`{{id.file}}\` to an email, or send \`{{id.link}}\` on WhatsApp.
- **Studio** — a picture, a presentation or a video made in 8Legs Studio from words, in your brand kit: a weekly post made on its own. The run waits, parked, until it is ready, then hands on \`{{id.image}}\`, \`{{id.file}}\`, \`{{id.pptx}}\` or \`{{id.video}}\`. It is paid for in 8Legs tokens; testing the step on its own only plans it and says the price.

### Passing data between steps

Every step returns something, and later steps read it by the step’s id:

\`\`\`
{{trigger.body.name}}      what a webhook was sent
{{score.value}}            a field of what the step "score" returned
{{http_1.body.items[0]}}   deeper, and into lists
{{secrets.CRM_TOKEN}}      a secret
{{item}}  {{index}}        inside a loop
\`\`\`

The \`{ }\` button beside a field lists the real fields earlier steps returned in the last test, so run a test once and pick from actual data. A field that is nothing but one reference keeps its type — a number stays a number, a list a list.

### Draft, test, publish

The canvas edits a **draft** and saves as you go. [[Test|בדיקה]] runs the draft once, *for real* — requests are sent, messages go out, rows are written — and the canvas shows what ran and what each step returned. [[Test this step|בדוק את הצעד]] runs one step against the last test’s data. [[Publish|פרסם]] makes the draft what the trigger fires; the live version keeps running untouched until you publish again. Every publish is a version you can put back, and a published automation can be switched off.

### Runs

Every firing is kept for 30 days on the [[Runs|ריצות]] tab, with what each step was given and returned. A long Wait or an approval parks the run; it carries on by itself. A step can be set to try again, and to carry on after a failure — the next step then reads what went wrong as \`{{step.error}}\`.

### Secrets

Keys and passwords go in the automation’s [[Settings|הגדרות]] tab, not in a step. A value is written once and never shown again, and wherever it would appear in a run log it is masked.

### In your own editor

\`\`\`
8legs pull --automation "New lead follow-up"
  automation.json   the trigger, the steps, how they connect
  steps/<id>.py     the code of each Code step
  layout.json       where the boxes sit (optional)

8legs push          saves the draft
8legs run           runs the draft, prints every step
8legs publish       makes it live
8legs versions      /  8legs rollback 2
\`\`\`

With git (\`8legs git\`), \`main\` is what is published: a push to main that validates is published at once, and one that does not is marked ✗ and changes nothing.

### From an agent, an app, or the assistant

- **An agent** runs the automations ticked in its Resources tab, mid-conversation, and uses what they return.
- **An app** runs the ones it links: \`await legs.automation('name').run(input)\`.
- **The assistant** writes one from a description — “when a WhatsApp starts with ‘refund’, ask me to approve and tell the customer” — tests it, and publishes it when you say so.`,
  tasks: [
    {
      id: 'new',
      title: 'Make a new automation',
      steps: `1. Open [[Automations]] and press [[New automation|אוטומציה חדשה]].
2. Choose [[Start empty|להתחיל ריק]], or [[Start from a template|להתחיל מתבנית]] and pick one (scoring a new lead, answering WhatsApp with AI, asking a manager to approve, a morning summary by email…).
3. Write a [[Name|שם]] and, for an empty one, choose [[What starts it|מה מפעיל אותה]] (you can change it later).
4. Press [[Create automation|צור אוטומציה]]. The canvas opens with the trigger on it.`,
    },
    {
      id: 'trigger',
      title: 'Choose what starts it (the trigger)',
      steps: `1. Open the automation and press the trigger on the canvas. Its settings open beside it.
2. Press [[Change|שינוי]] and pick one: [[Manual run|הרצה ידנית]], [[Webhook]], [[Schedule|תזמון]], [[WhatsApp message|הודעת וואטסאפ]], [[New email|מייל חדש]], [[New table row|שורה חדשה בטבלה]], or [[Something on the platform|משהו בפלטפורמה]] ([[Conversation ended|שיחה הסתיימה]], [[Tag added|תגית נוספה]], [[Conversation analyzed|שיחה נותחה]], [[Call campaign finished|קמפיין שיחות הסתיים]], [[Issue opened|נפתחה תקלה]]).
3. Fill in its settings:
   - [[Webhook]]: copy [[Its address|הכתובת שלה]] into the system that will call it; choose [[What the caller gets back|מה מקבל מי שקורא]]; optionally [[Require a secret header|לדרוש כותרת סודית]].
   - [[Schedule|תזמון]]: [[Every…|כל…]] some [[minutes|דקות]], [[hours|שעות]] or [[days|ימים]], or [[At a time of day|בשעה ביום]] on chosen days. Times are Israel time.
   - [[Manual run|הרצה ידנית]]: the [[Input fields|שדות קלט]] it expects ([[Add a field|הוסף שדה]]).
4. To have more than one trigger, press [[Add trigger|הוסף טריגר]] on the canvas. A trigger fires only once the automation is published and switched on.`,
    },
    {
      id: 'add-step',
      title: 'Add a step',
      steps: `1. Open the automation and press the + on the trigger (or on the step the new one should follow), or press [[Add step|הוסף צעד]].
2. In [[Add a step|הוספת צעד]], pick one: under [[Do something|לעשות משהו]] code, an HTTP request or AI; under [[Reach people|להגיע לאנשים]] WhatsApp, email, a phone call or an approval; under [[Your platform|הפלטפורמה שלך]] a table, an AI Agent, a document or Studio; under [[Your systems|המערכות שלך]] SQL, a browser or an MCP tool; under [[Decide and repeat|להחליט ולחזור]] If, Switch, Loop, Parallel or Wait; under [[Finish|לסיים]] Output.
3. Fill in its settings in the panel. Give it a clear name in [[Name this step|שם לצעד]].
4. To connect boxes by hand, drag from a box's dot to another box; press a line to remove it ([[Remove this connection|הסר את החיבור]]). [[Tidy|סדר]] arranges everything in columns.`,
    },
    {
      id: 'values',
      title: 'Use a value from an earlier step',
      steps: `1. Run a test once (see [Test the draft](#automations/test)), so every step knows the real fields it returned.
2. Open the step that needs the value, and in the field press the { } button ([[Insert a value from an earlier step|הוספת ערך מצעד קודם]]).
3. Search in [[Search fields…|חיפוש שדות…]] and press the field. It goes in as {{step.field}}; you can also type it yourself (for example {{trigger.body.name}}).`,
    },
    {
      id: 'test',
      title: 'Test the draft',
      steps: `1. Open the automation and press [[Test|בדיקה]] at the top. If it is greyed out, fix the problems listed first.
2. In [[Test the draft|בדיקת הטיוטה]], fill in what the trigger hands in (an example is filled in for you), and press [[Run test|הרץ בדיקה]].
3. It runs for real: requests are sent, messages go out, rows are written. The canvas marks each step, and the bar at the bottom ([[Last test|בדיקה אחרונה]]) shows what each one was given and returned.
4. To run a single step again on the last test's data, open it and press [[Test this step|בדוק את הצעד]].`,
    },
    {
      id: 'publish',
      title: 'Publish it and switch it on or off',
      steps: `1. Open the automation and press [[Publish|פרסם]] (later, [[Publish changes|פרסם שינויים]]). From now on the trigger fires the published version; editing changes only the draft until you publish again.
2. To stop it firing without deleting it, press [[Switch off|כבה]]; [[Switch on|הפעל]] starts it again.`,
    },
    {
      id: 'runs',
      title: 'See what ran, and why a run failed',
      steps: `1. Open the automation › [[Runs|ריצות]]. Choose [[All|הכול]], [[Live|חי]] or [[Tests|בדיקות]].
2. Press a run: each step, [[What it was given|מה הוא קיבל]], what it [[Returned|הוחזר]] and what it [[Printed|הודפס]], and the error of a step that failed.
3. [[Show on the canvas|הצג בקנבס]] marks the run on the canvas; [[Stop this run|עצור את הריצה]] stops one that is still waiting.
4. Runs are kept for 30 days.`,
    },
    {
      id: 'failures',
      title: 'Retry a step, or carry on when it fails',
      steps: `1. Open the automation and press the step.
2. Under [[If this step fails|אם הצעד נכשל]], choose [[Stop the run|לעצור את הריצה]] or [[Carry on|להמשיך]]. Carrying on, the next step reads what went wrong as {{step.error}}.
3. Under [[Try again first|לנסות שוב קודם]], choose how many times, or [[No|לא]].
4. Publish.`,
    },
    {
      id: 'secrets',
      title: 'Give an automation an API key or password',
      steps: `1. Open the automation › [[Settings|הגדרות]].
2. Under [[Secrets|סודות]], write a name (API_KEY) and the [[value|ערך]], and press [[Save secret|שמור סוד]]. It is never shown again, and is masked in run logs.
3. In a step, use it as {{secrets.API_KEY}}; in a Code step it is os.environ["API_KEY"].
4. A value every automation and AI Agent of the organization shares goes in [Global variables](#variables/add) instead.`,
    },
    {
      id: 'approvals',
      title: 'Approve or reject a request an automation is waiting on',
      steps: `1. Open [[Automations]]. Requests for you show at the top under [[Waiting for your approval|מחכים לאישור שלך]] (they also reach you on WhatsApp).
2. Optionally write [[A note (optional)|הערה (לא חובה)]], then press [[Approve|לאשר]] or [[Reject|לדחות]]. The run carries on by your answer.`,
    },
    {
      id: 'rollback',
      title: 'Put back an earlier published version',
      steps: `1. Open the automation › [[Settings|הגדרות]] › [[Published versions|גרסאות שפורסמו]].
2. Press [[Put back|החזר]] on the version and confirm. It becomes both the draft and what runs; unpublished draft changes are lost.`,
    },
    {
      id: 'delete',
      title: 'Delete an automation',
      steps: `1. Open the automation › [[Settings|הגדרות]].
2. Press [[Delete this automation|מחק את האוטומציה]] and confirm. Its versions, secrets and runs go with it.`,
    },
  ],
};

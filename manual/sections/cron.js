export default {
  id: 'cron',
  label: "Cron jobs",
  title: "Cron jobs",
  screen: 'cron',
  where: '[[Build|בנייה]] › [[Cron jobs]]',
  who: 'The organization’s admins only',
  keywords: ['cron', 'script', 'python', 'scheduled job', 'every day', 'nightly', 'sync', 'report', 'סקריפט', 'פייתון', 'משימה מתוזמנת', 'כל יום', 'סנכרון', 'קרון'],
  about: `A cron job is a Python script the platform runs on a schedule you pick, or when you press [[Run now|הרצה עכשיו]], that can do everything in 8Legs: read and write Tables, ask your AI Agents and models, send email and WhatsApp messages, run Automations, and use any of the tools an AI has over MCP. They are under [[Cron jobs]] in the sidebar, for the organization’s admins only, because a script reaches everything.

Use one when the work is easier to write than to draw: joining tables, a report from several places, syncing with another system. When it is a trigger and a few steps, or has to wait for a person or a phone call, an **Automation** fits better, and a script can run one.

### The script

It runs from top to bottom. (A script that only defines \`run()\` or \`main()\` has it called.) What it prints is kept with every run, and an error is shown with its line. \`legs\` is there without importing it:

\`\`\`
from datetime import date, timedelta

yesterday = (date.today() - timedelta(days=1)).isoformat()
leads = legs.table("Leads").rows(where={"Date": yesterday})
print(len(leads), "leads")
if leads:
    summary = legs.ai(f"Sum up these leads for the sales manager: {leads}")
    legs.email("manager@example.com", "Yesterday's leads", summary)
\`\`\`

- \`legs.table("Leads")\`: \`.rows(search="", where={"Status": "new"}, limit=None)\` gives every row as a dict by column name, with its \`"_id"\`; \`.add({…})\`, \`.update(row, {…})\`, \`.delete(row)\`, \`.columns\`.
- \`legs.ai(prompt, json=False, model="")\`: a model’s answer. \`legs.ask("Maya", "…")\`: one of your AI Agents answers.
- \`legs.email(to, subject, body, html=False, cc=None, attachments=None)\`, \`legs.search_email("from:x newer_than:1d")\`, \`legs.whatsapp(to, text)\`: through what is under **Connections**. When several are connected, say which with \`connection="Name"\`.
- \`legs.read_document(link)\`: the text of a PDF, scan, photo or Word file, and the rows of a spreadsheet.
- \`legs.sql("select * from orders where id = :id", {"id": 7})\`: one query on a database under **Connections**. Values go in the dict and the query names them \`:name\`.
- \`legs.browser(url, [{"do": "click", "selector": "text=Sign in"}, …])\`: a headless browser goes through a site and returns what it read.
- \`legs.document("Price quote", {"client_name": "Dana"})\`: a PDF, Word or Excel file from one of your **Document templates**, with a link that downloads it for 30 days.
- \`legs.run_automation("Name", {…})\`: runs a published automation and returns its status and output.
- \`legs.list_conversations(chatbot="Maya")\`, \`legs.place_call(…)\`: any 8Legs tool, by its name. \`legs.tools()\` lists them all with what they take. \`legs.request("GET", "tables")\` calls one of the platform’s endpoints.
- \`os.environ["CRM_API_KEY"]\`: the organization’s global variables. A secret one is hidden in what the run printed.
- Anything refused raises \`legs.LegsError\`, with the reason in it.

### When it runs

At a time on the days you pick, every so many minutes, hours or days (as often as every minute), once, by a cron line, or only by hand. Times are Israel time, in the script as well (\`date.today()\`), and it may start up to a minute late. A turn that comes while the last run is still going is skipped, so a job never overlaps itself. A run may take up to 4 minutes; a longer job does part of the work each time, marking what it handled in a table. A run that failed is not tried again until its next turn.

### Whom it acts as

The admin who last wrote its script, with everything they can do. If they leave the organization or stop being its admin, the job keeps running on its schedule through another of its admins, for the organization: it then reaches everything of the organization’s, but nothing personal of that admin’s. A script cannot start another cron job, or answer a personal agent’s card. Inviting people, API tokens, model keys and connecting accounts stay in the browser.

> **Careful:** Running a script is real: messages go out and rows are written. While you build one, have it print what it would do. Models and AI Agents it asks are charged to the organization, under “Cron jobs” in the usage.

### From an AI (MCP)

Claude, or any AI connected over MCP, can do all of it: \`list_cron_jobs\`, \`get_cron_job\`, \`save_cron_job\`, \`run_cron_job\`, \`get_cron_job_run\`, \`stop_cron_job_run\` and \`delete_cron_job\`. Say what should happen and when; it writes the script, runs it, reads what it printed and puts it on its schedule.

The last 300 runs of each job are kept, for up to 30 days.`,
  tasks: [
    {
      id: 'new',
      title: 'Write a cron job and put it on a schedule',
      who: 'The organization’s admins',
      steps: `1. Open [[Cron jobs]] and press [[New cron job|Cron job חדש]].
2. Write its [[Name|שם]] and, under [[What it does|מה הוא עושה]], a line for the people who see it.
3. Write the Python in [[Script|סקריפט]]. [[What a script can do|מה סקריפט יכול לעשות]] shows ready lines for the legs object (tables, models, AI Agents, email, WhatsApp, databases, automations); press [[Copy|העתקה]] on one to use it.
4. Add pip packages under [[Python packages|חבילות פייתון]], separated by commas.
5. Under [[When it runs|מתי הוא רץ]], choose [[At set times|בשעות קבועות]] (a time on chosen days), [[Every…|כל…]] some minutes, hours or days, [[Once|פעם אחת]], cron, or [[By hand|ידני]]. Times are Israel time.
6. Press [[Save and run|שמירה והרצה]] to try it at once, or [[Save|שמירה]]. While you build it, have it print what it would do rather than do it.`,
    },
    {
      id: 'run',
      title: 'Run a cron job now and read what it printed',
      steps: `1. Open [[Cron jobs]] and press [[Run now|הרצה עכשיו]] on its card (or inside it).
2. [[Output|פלט]] shows what it printed and [[Returned|הוחזר]], once it is done (up to 4 minutes). [[Stop|עצירה]] ends it early.
3. Earlier runs are listed under [[Runs|הרצות]].`,
    },
    {
      id: 'pause',
      title: 'Pause a cron job’s schedule',
      steps: `1. Open the cron job.
2. Switch off [[Schedule|תזמון]] next to [[When it runs|מתי הוא רץ]] and press [[Save|שמירה]]. It shows [[Switched off|כבוי]]; you can still run it by hand.`,
    },
    {
      id: 'delete',
      title: 'Delete a cron job',
      steps: `1. Open the cron job and press [[Delete|מחיקה]].
2. Confirm. Its runs go with it.`,
    },
  ],
};

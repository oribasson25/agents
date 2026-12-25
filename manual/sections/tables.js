export default {
  id: 'tables',
  label: "Tables",
  title: "Tables",
  screen: 'tables',
  where: '[[Build|בנייה]] › [[Tables]]',
  who: 'Anyone who may build in the organization',
  keywords: ['table', 'spreadsheet', 'rows', 'columns', 'database', 'price list', 'leads', 'bookings', 'טבלה', 'טבלאות', 'שורות', 'עמודות', 'גיליון', 'מחירון', 'לידים', 'הזמנות'],
  about: `A table is rows your account keeps — a price list, bookings, leads, stock — and your agents read from them and write into them mid-conversation. Unlike Knowledge, which is text pulled in by relevance, a table is structured data you can search, add to and update.

A table belongs **to the account, not to one agent**. Several of them can read the same table, and that is the whole point: one price list serves the sales agent and the support agent alike.

### Making one

On the [[Tables]] screen: a name, a sentence explaining what is in it, and columns. Each column has a type — \`text\`, \`number\`, \`date\` or \`yes/no\` — and values are stored in that shape. A number that is not a number is not stored, and a date is stored as a day.

> **Tip:** The sentence explaining the table is what an agent reads to decide when to use it. It is worth the effort.

### Who can reach it

Every agent has a [[Resources]] tab of its own, where you tick which tables it may touch. Unticked means it does not exist for that agent, which is not given the tools at all.

### What it may do

- \`table_list\` — which tables it has and what their columns are
- \`table_find\` — search; every row comes back with a \`row_id\`
- \`table_add_row\` — add a row
- \`table_update_row\` — update a row by its \`row_id\`; only the fields sent change

> **Careful:** An agent never deletes a row and never reshapes a table. Deleting is yours alone, on the Tables screen.

It works the same on every channel — the test chat, the widget and WhatsApp run the same code.

### Writing in any language

A column is matched by name however it was written — spacing, case, underscores and dashes all wash out — so an agent naming a Hebrew column slightly differently still writes into it. And a tool call that saved nothing **says so**, naming the columns it could not place, rather than reporting “added a row” over an empty one.

### Who wrote what

Every row remembers who added it — you, or the agent whose name appears at the foot of the sheet. A row that looks wrong is a row you can trace.

### The assistant, too

You can ask the platform assistant to “make me a bookings table with a number, a customer and a status” and it will. It also reads and writes rows, and can connect a table to an agent.`,
  tasks: [
    {
      id: 'new',
      title: 'Make a new table',
      steps: `1. Open [[Tables]] and press [[New table|טבלה חדשה]].
2. Write its [[Name|שם]] and [[What is in it|מה יש בה]]: the AI Agents read this sentence to decide when to use it, so say it plainly (“every order, its status and when it is due”).
3. Under [[Columns|עמודות]], give each a [[column name|שם העמודה]] and a type (text, number, date or yes/no). [[Add column|הוסף עמודה]] adds another; [[Remove|הסר]] takes one away.
4. Press [[Create table|צור טבלה]].
5. To let an AI Agent use it, tick it on the agent's [[Resources]] tab: see [Give an AI Agent a table](#resources/table).`,
    },
    {
      id: 'rows',
      title: 'Add, change or delete rows by hand',
      steps: `1. Open [[Tables]] and press the table.
2. Press [[Add row|הוסף שורה]] for a new row.
3. Press a cell to change it; Enter saves it and Esc leaves it as it was.
4. To delete a row, press its bin ([[Delete row|מחק שורה]]).
5. [[Search every cell|חיפוש בכל התאים]] finds rows by anything in them.`,
    },
    {
      id: 'who-uses',
      title: 'See which AI Agents use a table and who wrote last',
      steps: `1. Open [[Tables]] and press the table.
2. At the foot of the sheet, [[Read and written by|קוראים וכותבים]] lists the AI Agents that use it, and [[Last written by|נכתב לאחרונה על ידי]] who wrote last.`,
    },
    {
      id: 'delete',
      title: 'Delete a table',
      steps: `1. Open [[Tables]] and press the table.
2. Press [[Delete|מחק]] at the top and confirm with [[Delete table|מחק טבלה]]. Its rows go with it, and AI Agents, apps and automations that used it lose it.`,
    },
  ],
};

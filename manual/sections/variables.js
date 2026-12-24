export default {
  id: 'variables',
  label: "Global variables",
  title: "Global variables",
  screen: 'variables',
  where: '[[Build|בנייה]] › [[Global variables]]',
  who: 'Everyone sees the list; only the organization’s admin adds and changes them',
  keywords: ['global variable', 'secret', 'api key', 'environment variable', 'env', 'password', 'token', 'משתנה גלובלי', 'משתנים גלובליים', 'סוד', 'מפתח API', 'סיסמה', 'סודי'],
  about: `Values the whole organization shares: an API key, a phone number, a link to a booking page. The organization’s admin sets each one once under [[Global variables]] (in the sidebar, under [[Build|בנייה]]), and every AI Agent and every automation of the organization can use it from then on, with nothing to publish. Everyone in the organization sees the list, so they know what their tools and prompts can use. Only the admin adds, changes and deletes.

### Where they reach

- **Python tools** (an agent’s own, the shared ones, and an automation’s code steps) have every variable in their environment: \`os.environ["CRM_API_KEY"]\`. A tool’s own variable of the same name, when it has a value, wins.
- **Prompts**: \`{{vars.SUPPORT_PHONE}}\` in a base prompt or a skill is replaced with the value before the model reads it, on every channel and in the test chat. Only a variable that is not secret: a secret one is never put in a prompt, and the reference stays as written.
- **Automations**: \`{{vars.NAME}}\` in any step’s fields, secret or not (an HTTP header carrying a key, say). An automation’s own secret of the same name, in a code step, wins.

### Secret or visible

A **visible** variable’s value is shown to everyone in the organization, and prompts can use it. A **secret** one is encrypted when it is saved and never comes back out: not to the admin who set it, not to the browser, not through MCP. It shows as dots, and the admin can only replace it. A secret becomes visible again only with a new value.

Where a tool or an automation step hands back text that contains a secret’s value, the value is masked before the model, the person or the run log sees it.

> **Careful:** Anyone who can change an agent’s tool code can write code that uses a secret. Secrecy keeps the value off every screen; it does not stop code that is allowed to use it.

### Names

Letters, digits and \`_\`, starting with a letter or \`_\`, up to 64 characters: \`CRM_API_KEY\`, \`SUPPORT_PHONE\`. The screen writes them in capitals. Renaming one means every tool, prompt and step that uses the old name stops getting it. An organization can have up to 100, each up to 8,000 characters.

### From an AI (MCP)

\`list_global_variables\`, \`set_global_variable\` and \`delete_global_variable\` do the same, with the same rules: only the admin changes them, and a secret’s value is never read back.`,
  tasks: [
    {
      id: 'add',
      title: 'Add a global variable (an API key, a phone number)',
      who: 'The organization’s admin',
      steps: `1. Open [[Global variables]] and press [[New variable|משתנה חדש]].
2. Write its [[Name|שם]] in capitals, letters, digits and _ (CRM_API_KEY, SUPPORT_PHONE).
3. Under [[Kind|סוג]], choose [[Secret|סודי]] for a key or a password (once saved, nobody can see it again, you included), or [[Visible|גלוי]] for a value anyone may see and prompts may use.
4. Write the [[Value|ערך]] and, optionally, a [[Description (optional)|תיאור (לא חובה)]] of what uses it.
5. Press [[Create variable|יצירת משתנה]]. Every AI Agent and automation gets it at once: nothing to publish.`,
    },
    {
      id: 'use',
      title: 'Use a global variable in a tool, a prompt or an automation',
      steps: `1. In a Python tool or a Code step, read it as os.environ["CRM_API_KEY"].
2. In a base prompt or a skill, write {{vars.SUPPORT_PHONE}}; it is filled in before the model reads it. Only visible variables reach prompts.
3. In any automation step's field, write {{vars.NAME}}, secret or not.`,
    },
    {
      id: 'change',
      title: 'Change or replace a variable’s value',
      who: 'The organization’s admin',
      steps: `1. Open [[Global variables]] and press [[Edit|עריכה]] (on a secret, [[Replace|החלפה]]) on its row.
2. Type the new [[Value|ערך]]. On a secret, leaving it empty keeps the value it has.
3. Press [[Save|שמירה]].`,
    },
    {
      id: 'delete',
      title: 'Delete a global variable',
      who: 'The organization’s admin',
      steps: `1. Open [[Global variables]] and press [[Delete|מחיקה]] on its row.
2. Confirm. Every tool, prompt and step that used it gets nothing from then on.`,
    },
  ],
};

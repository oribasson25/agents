export default {
  id: 'resources',
  label: 'Resources',
  title: 'Resources: tables and automations (AI Agent tab)',
  tab: 'tables',
  where: '[[AI Agents]] › open an AI Agent › [[Resources]]',
  who: 'Anyone with edit access to the AI Agent',
  keywords: ['table access', 'automation access', 'connect table', 'טבלה לסוכן', 'אוטומציה לסוכן'],
  about: `Tables and automations belong to the organization, not to one AI Agent, so several can share them. This tab ticks which ones this AI Agent may use.

- [[Which tables this AI Agent can use|אילו טבלאות ה-AI Agent הזה יכול להשתמש בהן]] — with one ticked, it gets four tools it calls mid-conversation: \`table_list\`, \`table_find\`, \`table_add_row\` and \`table_update_row\`. Say in its prompt when to use them, or it will decide for itself.
- [[Which automations this AI Agent can run|אילו אוטומציות ה-AI Agent הזה יכול להריץ]] — with one ticked, it gets \`automation_list\` and \`automation_run\`. An automation runs only once it is published and switched on, and it needs a description so the AI Agent knows when to run it.`,
  tasks: [
    {
      id: 'table',
      title: 'Let an AI Agent read and write a table',
      keywords: ['leads', 'orders', 'save to table', 'לשמור בטבלה', 'לידים'],
      steps: `1. Make the table first if it does not exist ([Make a table](#tables/new)).
2. Open the AI Agent › [[Resources]].
3. Under [[Which tables this AI Agent can use|אילו טבלאות ה-AI Agent הזה יכול להשתמש בהן]], tick the table.
4. In the base prompt or a skill, say when to look rows up or add one (“save every lead to the Leads table with name, phone and what they want”).
5. Test it, then publish.`,
    },
    {
      id: 'automation',
      title: 'Let an AI Agent run an automation',
      steps: `1. Open the AI Agent › [[Resources]].
2. Under [[Which automations this AI Agent can run|אילו אוטומציות ה-AI Agent הזה יכול להריץ]], tick it. A line under it warns when it has no description, is switched off, or is not published yet: fix that on the [[Automations]] screen.
3. Say in the prompt when to run it. Test, then publish.`,
    },
  ],
};

export default {
  id: 'team',
  label: "Team & permissions",
  title: "Organizations and permissions",
  screen: 'team',
  where: '[[Organization|ארגון]] › [[Team]] (in a personal account: [[Account|חשבון]] › [[Usage & limits]])',
  who: 'The organization’s admins',
  keywords: ['team', 'users', 'members', 'invite', 'add a person', 'permissions', 'roles', 'admin', 'usage', 'cost', 'spending limit', 'צוות', 'משתמשים', 'הרשאות', 'הוספת משתמש', 'אדמין', 'שימוש', 'עלויות', 'מגבלת הוצאה'],
  about: `Everything — AI Agents, Tables, Apps, conversations, the model key — belongs to an **organization**, and every person belongs to exactly one. Several people can work on the same agents, each seeing and changing only what they were given.

### Who is who

- **The platform admin** creates organizations, each with its first admin, under **Admin → Organizations**, and can open the people of any of them.
- **An organization’s admin** sees and changes everything in it, adds and removes its people under [[Team]], sets up the models in [[Settings]], and runs the organization’s own **WhatsApp agent** — its WhatsApp numbers and the people and groups on them, and no one else’s.
- **A member** sees what they were given, and nothing else in the platform tells them more exists.

### What a member reaches

Each member has a level **across the organization** — no access, view or edit — for every AI Agent, Table and App. [[Item by item|לפי פריט]] on the Team screen replaces it for one item, either way: “views everything but edits the sales agent”, or “edits everything except the price list”.

- **View** — the screens open read-only, with a *View only* mark. An agent can still be tested, and its conversations read. \`8legs pull\` works; a push is refused.
- **Edit** — everything, including publishing, branches, knowledge and channels.
- Adding new agents, tables and apps is for the admin and for members who can edit across the organization.

> **Tip:** The organization’s models (its own Claude or OpenAI key, or 8Legs tokens) are set up by its admin in [[Settings]]; see [Set up the models](#settings/models).

### People

- A new person gets a **temporary password**, shown once to whoever added them. Their first sign-in asks them to replace it. Anyone can change their own password in Settings.
- Removing a person never removes their work: what they were responsible for passes to the admin who removed them.
- An organization always keeps at least one admin.`,
  tasks: [
    {
      id: 'add-person',
      title: 'Add a person to the organization',
      steps: `1. Open [[Team]] and press [[Add a person|הוספת משתמש]].
2. Write their [[Username|שם משתמש]] and choose the [[Role|תפקיד]]: [[Member|חבר/ה]] or [[Admin|אדמין]].
3. For a member, choose what they get [[Across the organization|בכל הארגון]]: [[No access|אין גישה]], [[View|צפייה]] or [[Edit|עריכה]].
4. Press [[Add|הוספה]]. A temporary password is shown once: copy it and give it to them. Their first sign-in asks them to replace it.`,
    },
    {
      id: 'item-access',
      title: 'Give a person access to one AI Agent, table or app',
      steps: `1. Open [[Team]] and press [[Item by item|לפי פריט]] on the person's row.
2. For each AI Agent, table, app or automation, choose [[No access|אין גישה]], [[View|צפייה]] or [[Edit|עריכה]]. A choice that differs from their level across the organization is marked [[Override|שונה לפריט]].
3. Go back with [[← Team|צוות →]]. It applies at once.`,
    },
    {
      id: 'reset-password',
      title: 'Reset a person’s password',
      steps: `1. Open [[Team]] and press [[Reset password|איפוס סיסמה]] on their row.
2. A new temporary password is shown once: copy it and give it to them.`,
    },
    {
      id: 'remove-person',
      title: 'Remove a person',
      steps: `1. Open [[Team]] and press [[Remove|הסרה]] on their row, then confirm.
2. Their work stays: what they were responsible for passes to you. An organization always keeps at least one admin.`,
    },
    {
      id: 'usage',
      title: 'See what the models cost this month',
      steps: `1. Open [[Team]] › [[Usage & limits|שימוש ומגבלות]].
2. Read [[Cost this month|עלות החודש]] (or [[Charged this month|חויב החודש]]) and where the models come from.
3. [[By what used it|לפי מה שהשתמש]] splits it by AI Agent, app, automation and the rest; [[By person|לפי אדם]] by who set it off.`,
    },
    {
      id: 'limit',
      title: 'Cap what one AI Agent, app or automation may spend in a month',
      steps: `1. Open [[Team]] › [[Usage & limits|שימוש ומגבלות]].
2. Under [[By what used it|לפי מה שהשתמש]] (the link under it lists everything in the organization, not only what was used), press [[Set a limit|הגדרת מגבלה]] next to it.
3. Write the amount per month and press [[Save|שמור]]. At its limit an AI Agent answers with a short “not available” message until the 1st or until you raise it. [[Remove|הסר]] lifts the limit.
4. A limit per person is set the same way, under [[By person|לפי אדם]].`,
    },
    {
      id: 'to-organization',
      title: 'Turn a personal account into an organization',
      steps: `1. Open [[Usage & limits]] in the sidebar and press [[Turn into an organization|הפיכה לארגון]].
2. Write the [[Organization name|שם הארגון]] and press [[Turn into an organization|הפיכה לארגון]]. You become its admin and can add people under [[Team]].`,
    },
  ],
};

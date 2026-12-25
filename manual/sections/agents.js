export default {
  id: 'agents',
  label: 'AI Agents',
  title: 'AI Agents',
  screen: 'agents',
  where: 'Sidebar › [[Build|בנייה]] › [[AI Agents]]',
  who: 'Everyone sees the AI Agents their role allows; changing one needs edit access to it, and making one needs permission to create things',
  keywords: ['agent', 'chatbot', 'bot', 'create agent', 'new agent', 'סוכן', 'צ׳אטבוט', 'בוט', 'סוכן חדש'],
  about: `An AI Agent (the platform's word for a chatbot) is one definition: a name and colour, an opening message, a base prompt, skills, Python tools, knowledge, the tables and automations it may use, and its channels: the test chat, a widget on a website, WhatsApp, voice and phone calls, and video calls.

### The list

Each AI Agent is a card (or a row: [[Grid]] / [[List]] at the right switches) with its name, what it is made of, and whether it is [[Live|פעיל]], [[Edited|נערך]] (a draft waits to be published) or [[Blank|ריק]] (no base prompt yet). [[Test]] on it opens a real conversation through the live channel, recorded in [[Interactions]]. Its ⋯ menu has [[Edit|עריכה]], [[Edit with AI|עריכה עם AI]] (describe a change in words, on Home), [[Duplicate|שכפול]], [[Export|ייצוא]] and [[Delete|מחיקה]]. Someone who may only view an AI Agent sees [[Open|פתיחה]] instead of Edit, and a [[View only|צפייה בלבד]] mark.

### A new AI Agent

[[New AI Agent]] offers two kinds: [[Advanced]], which opens the editor on an empty AI Agent, and a [[Recording analyzer|מנתח הקלטות]], which does not chat at all (see [Recording analyzers](#analyzers)). To have one built for you by answering questions instead, use [[Build with the assistant]].

### The editor

Across the top: the AI Agent's name, the version you are looking at (the branch chip: main, its draft, or a named branch), whether that version is [[Draft]], [[Live]] or an [[Experiment]], and on the right [[Test]], which talks to exactly the version on screen. Below that, while there are unpublished changes, a bar with [[Publish|פרסם]] and [[Discard draft|בטל טיוטה]] (see [Drafts, publishing and branches](#branches)).

Down the left, the tabs: [[Configuration]], [[Skills]], [[Tools]], [[Knowledge]], [[Resources]], [[KV]], [[Analysis]], [[Tags]], [[Voice call]], [[Video call]], [[WhatsApp]], [[Manual tests]] and [[Export]]. Each has its own section in this guide.

There is no Save button: every change is saved a moment after you stop typing, onto the draft. Customers keep talking to the published version until you publish.

### Every AI Agent knows what time it is

The date, the weekday and the time are put at the head of its prompt on every turn, in its own time zone (set on [[Configuration]]), so “tomorrow at 10” means the right day.

> **Careful:** Deleting an AI Agent deletes its knowledge and its conversations too, and closes its WhatsApp channel and widget. There is no undo.`,
  tasks: [
    {
      id: 'new',
      title: 'Make a new AI Agent by hand',
      keywords: ['create', 'new', 'build', 'ליצור', 'חדש'],
      steps: `1. Open [[AI Agents]] in the sidebar and press [[New AI Agent]].
2. Press [[Advanced]]. The editor opens on an AI Agent called “New AI Agent”.
3. On [[Configuration]], set its name, colour and opening message, and write its base prompt: see [Configuration](#configuration/identity).
4. Add a skill for each job it does ([Skills](#skills/add)), tools if it must reach another system ([Tools](#tools/add)), and what it should know ([Knowledge](#knowledge/add-text)).
5. Press [[Test]] at the top right to talk to it.
6. A brand-new AI Agent is live as it is; from then on every change lands on a draft, which you publish when it is right ([Publish](#branches/publish)).`,
    },
    {
      id: 'find',
      title: 'Find an AI Agent',
      steps: `1. Open [[AI Agents]].
2. Type in [[Search AI Agents]], or narrow the list with [[All branches]] (those with a given branch) and [[All channels]] (those on a given channel).
3. [[Grid]] and [[List]] at the right switch between cards and rows.
4. Press the card, or [[Edit|עריכה]] in its ⋯ menu, to open the editor.`,
    },
    {
      id: 'test-live',
      title: 'Talk to an AI Agent as a customer would',
      steps: `1. On [[AI Agents]], press [[Test]] on its card. This is a real conversation through the live channel: it runs the published version (or the branches, by their share of traffic) and is recorded in [[Interactions]].
2. To test the version you are editing instead (its draft or a branch), open the AI Agent and press [[Test]] at the top right of the editor: see [Test a draft](#tests/test-chat).`,
    },
    {
      id: 'edit-with-ai',
      title: 'Change an AI Agent by describing the change',
      steps: `1. On [[AI Agents]], open the ⋯ menu on its card and press [[Edit with AI|עריכה עם AI]].
2. Home opens with the AI Agent as the subject. Write the change in words (“also ask for an email”, “never promise a price”) and press Enter.
3. The assistant changes the draft, after asking you. Publish when it is right ([Publish](#branches/publish)).`,
    },
    {
      id: 'duplicate',
      title: 'Copy an AI Agent',
      steps: `1. On [[AI Agents]], open the ⋯ menu on its card.
2. Press [[Duplicate|שכפול]]. A copy named “… (Copy)”, with its prompts, skills and tools, appears in the list.
3. Its knowledge documents do not come along, and its channels must be set up again: a WhatsApp number or a phone number belongs to one AI Agent.`,
    },
    {
      id: 'delete',
      title: 'Delete an AI Agent',
      steps: `1. On [[AI Agents]], open the ⋯ menu on its card.
2. Press [[Delete|מחיקה]] and confirm. Its knowledge, conversations, widget and WhatsApp channel go with it, and there is no undo.`,
    },
  ],
};

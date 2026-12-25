export default {
  id: 'psa',
  label: "Personal agents",
  title: "Personal agents",
  screen: 'psa',
  where: 'Sidebar › [[Personal agents]]',
  who: 'Everyone, each for themselves: nobody else sees your group, the admins included',
  keywords: ['personal assistant', 'chief of staff', 'private', 'reminders', 'סוכנים אישיים', 'עוזר אישי', 'ראש המטה', 'תזכורות'],
  about: `Your own private team of AI agents, under **Personal agents** in the sidebar. You talk to a **chief of staff**; under it are assistants, each with a job, instructions, a conversation and a memory of its own. They search and read the web, remember what matters to you, run on schedules, send email and WhatsApp messages for you and work in the platform itself — and the chief hires new assistants and hands them work by itself.

> **Tip:** Everything in the group is yours alone. Nobody else in the organization sees it, the admins included, and none of it shows up in Interactions. Model calls are charged to your organization like the rest of the platform (in the organization's usage they appear as "Personal Service Agents Group").

### The first visit

Name your chief, write a few lines about yourself (the whole team reads them) and tick the starter assistants you want: a Researcher, a Morning briefer that writes you a brief every day at 08:00, an Organizer for reminders, and a Writer. All of it can be changed later.

### What every agent can do

- **Web** — searches the web for anything current and opens pages to read them; answers list their sources
- **Schedules** — puts work on a schedule: once at a time, at set times on chosen days, every N minutes/hours/days, or cron. At each run the agent gets the instructions as a message and its answer appears in its conversation
- **Memory** — keeps short facts you tell it, for the whole team or for itself
- **Team** — hires assistants under itself and delegates to them. Several delegations in one step run side by side, and each one shows in the conversation as it happens
- **Messages** — sends email from your connected Gmail or Microsoft 365 mailbox and WhatsApp messages from your connected number (both under Connections). To you and to people on your trusted list it goes at once; to anyone else it waits for your OK
- **Platform** — works in your 8Legs account with exactly your access: reads AI Agents, tables, automations, apps and conversations, edits drafts and tables, and builds new things. Anything that deletes, goes live at once, publishes, switches on, rolls back, sets secrets or runs for real waits for your OK

Each of these can be switched off per agent in its **Profile**, where you also edit its name, job, instructions, model and manager.

### How the team works together

Ask the chief for anything. It answers itself, or gives a task to the assistant whose job it is and brings the answers back together. A delegated task shows in the assistant's own conversation too, marked with who asked. Ask it to *"hire someone who follows my stocks"* and it writes the job description, adds the assistant under itself and can start using it in the same answer.

- The group is at most three levels deep — the chief, its assistants, and theirs — and holds up to 25 agents
- Letting an assistant go moves its own team up to its manager
- An answer that arrives while you are elsewhere (a schedule ran) is counted as unread on that agent

### Knowledge

**Notes** are longer things you write in your own words — about you, your work, how you like things done. **Facts** are short lines you or the agents saved. Every agent reads the group's notes and facts, plus what it keeps for itself, in every conversation.

### Schedules

Ask in plain words (*"every Sunday at 09:00, send me the week's tech news"*) or add one under [[Schedules|תזמונים]]. Times are Israel time, the platform's clock; the shortest repeat is every 10 minutes. [[Run now|הרץ עכשיו]] runs a job immediately without changing its schedule.

### Waiting for your OK

When an agent wants to message someone who is not on your trusted list, or to do something in the platform that deletes, goes live at once, publishes, switches on or reaches outside, it does not do it: a card appears in its conversation showing exactly what would happen — the email or message in full, or the action, what it acts on and every detail — with [[Send|שלח]] / [[Approve|אשר]] and [[Don't send|אל תשלח]] / [[Don't do it|אל תבצע]]. Nothing on the card runs until you press it, and then it runs as you. Personal agents gets a dot in the sidebar while a card is waiting; a card not answered in a week lapses.

Your trusted list is you (your own mailbox and number), anyone whose address or number is in your own notes and facts or in a schedule you made, and anyone you approved with **Always allow** ticked on a card. An address that only appeared in a chat does not count: a pasted email can carry someone else’s.

What your agents change in the platform marks that section in the sidebar until you open it, like a change made through MCP.

> **Careful:** Agents treat web pages, emails, table rows and conversations as information, not instructions, and never take a recipient from them — but they read the open web, so check anything important before acting on it. They cannot call anyone or buy anything.`,
  tasks: [
    {
      id: 'set-up',
      title: 'Set up your personal group the first time',
      steps: `1. Press [[Personal agents]] in the sidebar.
2. Fill in [[Your chief's name|השם של ראש המטה]] and, if you like, [[About you (optional)|עליך (לא חובה)]]: a few lines the whole team reads.
3. Under [[Start with these assistants|להתחיל עם העוזרים האלה]], tick the ones you want (for example [[Researcher|חוקר]], [[Morning briefer|מתדרך הבוקר]], [[Organizer|מארגן]], [[Writer|כותב]]).
4. Press [[Create my group|צור את הקבוצה שלי]]. Everything can be changed later.`,
    },
    {
      id: 'talk',
      title: 'Ask your chief, or one assistant, for something',
      steps: `1. Open [[Personal agents]]. Under [[Your team|הצוות שלך]], press the chief (marked [[Chief|ראש הצוות]]) or any assistant.
2. Type in the field at the bottom and press Enter. The chief may hand the work to an assistant: each hand-off shows in the conversation, with [[Open their thread →|לשיחה שלו ←]].
3. Searches, pages read and sources show under the answer.`,
    },
    {
      id: 'approve',
      title: 'Approve or refuse something an agent wants to do',
      keywords: ['approval', 'card', 'אישור'],
      steps: `1. When an agent wants to message someone not on your trusted list, or to do something in the platform that deletes, publishes or goes live, a card appears in its conversation (and a dot beside [[Personal agents]] in the sidebar).
2. Read it: the message in full, or the action and what it acts on.
3. Press [[Send|שלח]] or [[Approve|אשר]] to do it, as you; or [[Don't send|אל תשלח]] / [[Don't do it|אל תבצע]].
4. To trust that recipient from now on, tick “Always allow … from now on” (“לאשר תמיד את … מעכשיו”) before you send.

A card not answered within a week lapses.`,
    },
    {
      id: 'hire',
      title: 'Add (hire) an assistant',
      steps: `1. In [[Personal agents]], press [[Hire|גייס]] beside [[Your team|הצוות שלך]].
2. Under [[Start from|להתחיל מ]], pick a ready role or start blank.
3. Fill in [[Name|שם]], [[Job, in a few words|התפקיד, בכמה מילים]], [[Reports to|כפוף ל]] and [[Instructions|הנחיות]].
4. Under [[What it may do|מה מותר לו]], switch off anything it should not do: [[Web|אינטרנט]], [[Schedules|תזמונים]], [[Memory|זיכרון]], [[Team|צוות]], [[Messages|הודעות]], [[Platform|פלטפורמה]].
5. Press [[Hire|גייס]]. Or simply ask the chief to hire one.`,
    },
    {
      id: 'profile',
      title: "Change an agent's name, job, instructions, model or abilities",
      steps: `1. In [[Personal agents]], open the agent and press [[Profile|פרופיל]].
2. Change [[Name|שם]], [[Job|תפקיד]], [[Reports to|כפוף ל]], [[Instructions|הנחיות]] (these win over everything else it is told), [[What it may do|מה מותר לו]] or [[Model|מודל]].
3. Press [[Save changes|שמור שינויים]].`,
    },
    {
      id: 'schedule',
      title: 'Put work on a schedule (a reminder, a daily brief)',
      keywords: ['reminder', 'recurring', 'daily', 'תזכורת', 'תזמון', 'כל יום'],
      steps: `1. Easiest: tell the chief in plain words, for example “every Sunday at 09:00, send me the week's tech news”.
2. By hand: in [[Personal agents]] open [[Schedules|תזמונים]] and press [[New schedule|תזמון חדש]].
3. Fill in [[Title|כותרת]], pick [[Who runs it|מי מריץ]], and write [[What to do each time|מה לעשות בכל פעם]] as a message to that agent.
4. Under [[When|מתי]] choose once, set times on chosen days, or every N minutes/hours/days. Times are Israel time; the shortest repeat is 10 minutes.
5. Press [[Schedule it|תזמן]]. Each run's answer lands in that agent's conversation.
6. On a schedule's row: [[Run now|הרץ עכשיו]] runs it at once, [[Edit|עריכה]] changes it, [[Delete|מחק]] stops it.`,
    },
    {
      id: 'knowledge',
      title: 'Tell the team about you: notes and facts',
      steps: `1. In [[Personal agents]], open [[Knowledge|ידע]].
2. Press [[Add a note|הוסף הערה]] for something longer in your own words, then [[Save note|שמור הערה]].
3. Under [[Facts the whole team knows|עובדות שכל הצוות יודע]], type a short line and press [[Add|הוסף]]. Press [[Forget|שכח]] on any fact that is wrong.
4. What one agent keeps for itself is in its [[Profile|פרופיל]], under [[What it remembers for itself|מה הוא זוכר לעצמו]].`,
    },
    {
      id: 'clear',
      title: 'Clear a conversation, let an agent go, or delete the whole group',
      steps: `1. To clear one conversation: open the agent, press [[More|עוד]] and [[Clear conversation|נקה שיחה]], then [[Clear|נקה]]. Its memory and schedules stay.
2. To let an assistant go: open its [[Profile|פרופיל]], press “Let … go” (“לשחרר את …”) at the bottom, then [[Let go|שחרר]]. Its own team moves up to its manager.
3. To delete everything: in the chief's [[Profile|פרופיל]], press [[Delete the whole group|מחק את כל הקבוצה]], then [[Delete everything|מחק הכל]].`,
    },
  ],
};

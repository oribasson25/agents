export default {
  id: 'tags',
  label: "Tags",
  title: "Tags",
  screen: 'tags',
  where: '[[Monitor|בקרה]] › [[Tags]]',
  who: 'The organization’s admin makes general tags; anyone may tag a conversation by hand',
  keywords: ['label', 'categorize', 'classify', 'tool failed', 'apply to past', 'backfill', 'תיוג', 'תגית', 'תגיות כלליות', 'סיווג', 'כלי נכשל'],
  about: `Labels for conversations and automation runs — “Lead”, “Unhappy customer”, “Wrong answer”. They filter Interactions and the runs of an automation, and they are what Dashboards count.

### General tags and an agent’s own

- **General tags** cover every AI Agent’s conversations (and, if you choose, automation runs). The organization’s admin, or someone who may edit everything, makes them on the **Tags** page.
- **An AI Agent’s own tags** cover only its conversations (or those of the few agents a tag lists): “Test drive booked” for a car advisor, “Refund promised” for a support agent. They are made on the agent’s **Tags** tab, by anyone who may edit that agent, and they show on the Tags page too, under the agents’ own tags.

A conversation is judged by the general tags and by its agent’s own. A tag works at once: it is not part of the agent’s draft. A tag’s name is unique in the organization, and an organization has at most 200 tags.

### Three kinds

- **Put on by the model** (an AI tag). Its description is the rule: the model reads each conversation and puts the tag on when the description matches. Write it as a rule and say what does not count: “The customer asked for a price or a quote. A question about opening hours does not count.”
- **Put on by a tool’s result** (a tool tag). You pick a tool of the agent (saving a row to a table, sending an email, running an automation, one of its own Python tools) or **any tool**, and whether it **failed** or **succeeded**. The tag lands on every conversation in which it did: “Lead not saved” when table_update_row failed, “Email sent” when send_email succeeded. No model is asked, so it costs nothing; its reason names the tool and what it answered. On **any tool**, “succeeded” means tools ran and none failed. Conversations only.
- **Put on by people**. Only by hand, from the panel beside a conversation or a run (or through MCP).

### When the model reads

A WhatsApp or widget conversation has no end — the customer just stops writing — so it is read **half an hour after it goes quiet**, and read again if the customer comes back and it goes quiet again. An automation run is read once it finishes. One short model call judges every tag due on it at once and writes a one-line summary; it is charged to your organization and appears as “Tagging” in the organization's usage, under [[Team]].

A tool tag is checked at the same moment, from the tools each answer ran, without a model.

A new tag judges conversations from the moment it is made. [[Apply to past|הפעלה על העבר]] goes back 7, 30 or 90 days: it first says how many conversations and runs it would read and roughly what that costs (a tool tag: nothing), and only then does it.

> **Tip:** A person’s choice wins. A tag someone takes off is never put back by the model or a tool’s result; a tag someone puts on stays.

### Scope, and opening issues

A tag applies to conversations, to automation runs, or both, of every agent (automation) or only of the ones you choose. Tick [[Open an issue whenever it is put on|לפתוח בעיה בכל פעם שהיא מוצמדת]] and it opens an issue, with the severity you pick, the first time it lands on a conversation or a run — a tag “Wrong price quoted” that opens a high issue is a fixing queue that fills itself.

Changing what a tag covers, or turning it back on, starts its window again from now, so a change never quietly sends months of conversations to the model.`,
  tasks: [
    {
      id: 'new',
      title: 'Make a tag the model puts on by itself',
      who: 'The organization’s admin (anyone may make tags for the AI Agents they may edit)',
      steps: `1. Open [[Tags]] and press [[New tag|תגית חדשה]].
2. Write a [[Name|שם]] (“Unhappy customer”), or press one of the ideas above the form.
3. Leave [[Who puts it on|מי מצמיד אותה]] on [[The model, by the description|המודל, לפי התיאור]].
4. In [[Description — the rule the model applies it by|תיאור — הכלל שלפיו המודל מצמיד אותה]], write the rule and what does not count: “The customer asked for a price or a quote. A question about opening hours does not count.”
5. Under [[Applies to|חלה על]], tick [[Conversations|שיחות]] and choose [[Of every AI Agent (a general tag)|של כל ה-AI Agents (תגית כללית)]], or [[Of these AI Agents only (their own tag)|רק של ה-AI Agents האלה (תגית שלהם)]] and tick them. Tick [[Automation runs|ריצות של אוטומציות]] too if runs should be judged.
6. Press [[Create tag|יצירת תגית]]. New conversations are judged by it about half an hour after they go quiet.`,
    },
    {
      id: 'tool-tag',
      title: 'Tag conversations in which a tool failed (or succeeded)',
      steps: `1. Open [[Tags]] and press [[New tag|תגית חדשה]], or press [[New tag for this agent|תגית חדשה לסוכן]] on an AI Agent's [[Tags]] tab.
2. Write a [[Name|שם]] (“Lead not saved”).
3. Under [[Who puts it on|מי מצמיד אותה]], choose [[A tool's result|תוצאה של כלי]].
4. Under [[When|מתי]], pick the tool from the list (or [[Any tool|כל כלי]], or [[Another tool, by its name…|כלי אחר, לפי השם…]] and type it) and press [[Failed|נכשל]] or [[Succeeded|הצליח]].
5. Optionally say in [[Description|תיאור]] what it means for the team, choose the AI Agents under [[Applies to|חלה על]], and tick [[Open an issue whenever it is put on|לפתוח בעיה בכל פעם שהיא מוצמדת]].
6. Press [[Create tag|יצירת תגית]]. It costs nothing: it is read from the tools that ran, with no model call.`,
    },
    {
      id: 'issues',
      title: 'Have a tag open an issue each time it lands',
      steps: `1. Open [[Tags]] and press [[Edit|עריכה]] on the tag (or make a new one).
2. Tick [[Open an issue whenever it is put on|לפתוח בעיה בכל פעם שהיא מוצמדת]] and pick the severity next to it.
3. Press [[Save|שמירה]]. Each conversation or run it lands on opens an issue in [Issues](#issues).`,
    },
    {
      id: 'past',
      title: 'Tag past conversations',
      steps: `1. Open [[Tags]] (or the AI Agent's [[Tags]] tab) and press [[Apply to past|הפעלה על העבר]] on the tag's card.
2. Under [[How far back|כמה אחורה]], choose 7, 30 or 90 days.
3. Read how many conversations and runs it would read and about what it costs (a tool tag is free).
4. Press the [[Tag|תיוג]] button to start. They are tagged over the next few minutes; press [[Done|סיום]].`,
    },
    {
      id: 'by-hand',
      title: 'Put a tag on a conversation by hand, or take one off',
      who: 'Anyone in the organization',
      steps: `1. Open the conversation in [[Interactions]] (or a run of an automation).
2. In the panel beside it, press + next to [[Tags|תגיות]] ([[Add a tag|הוספת תגית]]) and pick from [[Choose a tag…|בחירת תגית…]].
3. To take a tag off, press ✕ next to it ([[Take it off|הסרה]]).

> **Tip:** A person's choice wins: a tag taken off by hand is never put back by the model or a tool, and one put on by hand stays.`,
    },
    {
      id: 'off-delete',
      title: 'Turn a tag off, or delete it',
      steps: `1. Open [[Tags]] and find the tag's card.
2. Press [[Turn off|כיבוי]]: it stops being put on, and conversations already tagged keep it. [[Turn on|הפעלה]] starts it again from now.
3. Or press the bin on the card and confirm with [[Delete|מחק]]: it comes off every conversation and run. Issues it opened stay.`,
    },
  ],
};

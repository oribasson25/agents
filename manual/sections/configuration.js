export default {
  id: 'configuration',
  label: 'Configuration',
  title: 'Configuration (AI Agent tab)',
  tab: 'configuration',
  where: '[[AI Agents]] › open an AI Agent › [[Configuration]]',
  who: 'Anyone with edit access to the AI Agent',
  keywords: ['base prompt', 'system prompt', 'opening message', 'name', 'avatar', 'model', 'time zone', 'dlp', 'variables', 'פרומפט', 'הודעת פתיחה', 'מודל', 'אזור זמן', 'משתנים'],
  about: `Who the AI Agent is and the rules that always hold.

### Identity

- [[Name|שם]] — shown on its card, in the widget and in [[Interactions]].
- Its colour — the mark beside its name everywhere.
- [[Opening message|הודעת פתיחה]] — the first thing it says, in the widget, the test chat and a call.

### Variables

Write \`{{name}}\` (say \`{{car type}}\`) in the opening message, the base prompt or a skill, and each conversation fills it in: a call campaign from the person's row (the column of the same name, or the one the campaign picks), an automation's Phone call or Ask AI Agent step from its variables. The AI Agent is told every value it was given. Case, spaces, \`_\` and \`-\` do not matter: \`{{Car_Type}}\` is \`{{car type}}\`. Under [[Variables|משתנים]], give each one a [[Default value|ערך ברירת מחדל]] for conversations that bring none (the website, a call that came in, the test chat). \`{{vars.NAME}}\` is something else: one of the organization's [global variables](#variables), the same in every conversation.

### The model and the time zone

[[Model|מודל]] picks the model every channel of this AI Agent runs on, from what the organization's model source offers (see [where the models come from](#settings/models)); left empty it is the organization's default. Like everything here it lands on the draft and goes live when you publish. [[Time zone|אזור זמן]] is the zone of the date and time the AI Agent is told on every turn.

### Data protection (DLP)

Two switches: [[Credit card|כרטיס אשראי]] numbers and [[Israeli ID|תעודת זהות]] numbers. When on, what the person wrote is masked to \`[MASKED]\` before it reaches the model, the history is kept masked (so the original never shows in Interactions), and the AI Agent is told not to repeat identifying data. It is a layer, not a guarantee.

### Base prompt

[[Base prompt|פרומפט בסיס]] is [[Always active, on every channel|פעיל תמיד, בכל ערוץ]]: who the AI Agent is, the language and tone, the rules that always hold, and when to switch to each skill. Task procedures belong in skills, so the always-on prompt stays short. \`## Headings\` fold ([[Collapse all|לקפל הכל]] / [[Expand all|לפתוח הכל]]), and [[Preview]] highlights \`@tool\` and \`#Skill\` mentions. What the model gets is this prompt, then the knowledge pulled in for the conversation, then the skill it is in.

> **Tip:** Say the language, the tone, what is allowed and what is not, and what to do when there is no answer. A detailed prompt invents less.`,
  tasks: [
    {
      id: 'identity',
      title: "Set an AI Agent's name, colour and opening message",
      steps: `1. Open the AI Agent from [[AI Agents]]; it opens on [[Configuration]].
2. Under [[Identity|זהות]], press the colour mark to pick a colour, and fill in [[Name|שם]] and [[Opening message|הודעת פתיחה]].
3. It saves by itself onto the draft. Publish to make it live ([Publish](#branches/publish)).`,
    },
    {
      id: 'base-prompt',
      title: 'Write or change the base prompt',
      keywords: ['system prompt', 'instructions', 'הנחיות', 'פרומפט'],
      steps: `1. Open the AI Agent › [[Configuration]].
2. Write in [[Base prompt|פרומפט בסיס]]. Use \`## Section\` headings; [[Edit]] and [[Preview]] at the top switch between typing and reading.
3. To have it written or changed for you, press [[Ask AI|שאל AI]] beside the title and say what you want: the assistant writes into the prompt, and you see what changed.
4. Press [[Test]] at the top right to try it on the draft.`,
    },
    {
      id: 'variables',
      title: 'Use conversation variables like {{name}}',
      keywords: ['placeholder', 'personalize', 'משתנה', 'שם הלקוח'],
      steps: `1. Write \`{{name}}\` (or any name) in the opening message, the base prompt or a skill.
2. On [[Configuration]], under [[Variables|משתנים]], it now has a row: fill in [[Default value|ערך ברירת מחדל]] for conversations that bring none, and [[What it is|מה זה]] so the AI Agent knows its meaning.
3. A call campaign fills it from the person's row; an automation's Phone call or Ask AI Agent step from its Variables.
4. A variable no text uses any more shows [[no text uses it|אף טקסט לא משתמש בו]], with [[Remove|הסרה]].`,
    },
    {
      id: 'model',
      title: 'Run one AI Agent on a different model',
      steps: `1. Open the AI Agent › [[Configuration]].
2. Under [[Model|מודל]], pick one of the models the organization's source offers; leave it empty for the organization's default.
3. Test it, then publish: the model is part of the draft like the prompt.`,
    },
    {
      id: 'time-zone',
      title: "Set the AI Agent's time zone",
      steps: `1. Open the AI Agent › [[Configuration]].
2. Under [[Time zone|אזור זמן]], pick the zone. It decides what “today”, “tomorrow” and “now” mean to it on every channel.`,
    },
    {
      id: 'dlp',
      title: 'Mask credit card and ID numbers (DLP)',
      keywords: ['privacy', 'mask', 'פרטיות', 'מיסוך', 'אשראי'],
      steps: `1. Open the AI Agent › [[Configuration]].
2. Under [[Data protection (DLP)|הגנת מידע (DLP)]], switch on [[Credit card|כרטיס אשראי]], [[Israeli ID|תעודת זהות]] or both.
3. Publish. From then on those numbers reach neither the model nor the stored history.`,
    },
  ],
};

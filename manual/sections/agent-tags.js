export default {
  id: 'agent-tags',
  label: "Agent tags",
  title: "Tags (AI Agent tab)",
  tab: 'tags',
  where: '[[AI Agents]] › open an AI Agent › [[Tags]]',
  who: 'Anyone with edit access to the AI Agent makes its own tags; the general ones are the admin’s',
  keywords: ['label', 'tag conversations', 'categorize', 'classify', 'תיוג', 'תגית', 'סיווג שיחות', 'תווית'],
  about: `The tags this AI Agent’s conversations are judged by: its **own** tags, made here, and the organization’s **general** tags, made on the [Tags](#tags) screen. The model puts a tag on by its description about half an hour after a conversation goes quiet; a tool tag lands when a tool failed or succeeded. Tags filter [Interactions](#interactions) and fill [Dashboards](#dashboards).

A tag works at once: it is not part of the agent’s draft, so there is nothing to publish.

Each tag card shows how many conversations it was put on in the last 30 days, whom else it covers, and whether it opens an issue.`,
  tasks: [
    {
      id: 'new',
      title: 'Make a tag for this AI Agent’s conversations',
      steps: `1. Open the AI Agent › [[Tags]] and press [[New tag for this agent|תגית חדשה לסוכן]].
2. Write a [[Name|שם]] (“Test drive booked”), or press one of the ideas above the form to fill it in.
3. Under [[Who puts it on|מי מצמיד אותה]], choose:
   - [[The model, by the description|המודל, לפי התיאור]], and write the rule in [[Description — the rule the model applies it by|תיאור — הכלל שלפיו המודל מצמיד אותה]]. Say what counts and what does not.
   - [[A tool's result|תוצאה של כלי]], then pick the tool (or [[Any tool|כל כלי]]) and [[Failed|נכשל]] or [[Succeeded|הצליח]]. It costs nothing: no model reads the conversation.
   - [[Only people|רק אנשים]], for a tag your team puts on by hand.
4. [[Applies to|חלה על]] already has [[Conversations|שיחות]] of this agent ticked. To cover more of your agents, tick them under [[Of these AI Agents only (their own tag)|רק של ה-AI Agents האלה (תגית שלהם)]].
5. To have every hit become a to-do, tick [[Open an issue whenever it is put on|לפתוח בעיה בכל פעם שהיא מוצמדת]] and pick its severity.
6. Press [[Create tag|יצירת תגית]]. From now on each new conversation is judged by it; for earlier ones see [Tag past conversations](#tags/past).`,
    },
    {
      id: 'edit',
      title: 'Change, turn off or delete one of its tags',
      steps: `1. Open the AI Agent › [[Tags]] and find the card under [[This AI Agent's tags|התגיות של הסוכן]].
2. Press [[Edit|עריכה]] to change the name, the rule or what it covers, then [[Save|שמירה]]. Changing what it covers starts its window again from now.
3. Press [[Turn off|כיבוי]] to stop it being put on (and [[Turn on|הפעלה]] to start again). Conversations already tagged keep it.
4. To delete it, press the bin on the card and confirm with [[Delete|מחק]]. It comes off every conversation; issues it opened stay.`,
    },
    {
      id: 'general',
      title: 'See or change the organization’s general tags',
      steps: `1. Open the AI Agent › [[Tags]]. The general ones are listed under [[General tags|תגיות כלליות]]; they judge this agent’s conversations too.
2. They are changed on the Tags screen: press [[Open Tags|פתיחת Tags]] (the organization’s admin edits them there).`,
    },
  ],
};

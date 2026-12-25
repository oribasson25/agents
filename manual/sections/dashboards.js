export default {
  id: 'dashboards',
  label: "Dashboards",
  title: "Dashboards",
  screen: 'dashboards',
  where: '[[Monitor|בקרה]] › [[Dashboards]]',
  who: 'Everyone; each person sees only the numbers of what they may see',
  keywords: ['dashboard', 'chart', 'graph', 'report', 'metrics', 'statistics', 'kpi', 'widget', 'דשבורד', 'גרף', 'דוח', 'מדדים', 'סטטיסטיקה', 'ווידג׳ט', 'נתונים'],
  about: `Numbers over your conversations, automation runs and issues. Every organization has the built-in Overview; anyone can make more, for everyone in the organization or only for themselves. Each person sees only the numbers of the agents and automations they may see.

### A widget

- [[Show as|תצוגה]] — a number, bars, a line over time, a pie, or a table of the newest rows.
- [[Of|של]] — conversations, automation runs (live ones) or issues.
- [[Count|ספירה]] — how many; the percent of them that match a part (“Lead rate”: conversations tagged Lead out of all); or an average (messages, length, the conversation analysis score, days an issue stayed open).
- [[Grouped by|מקובץ לפי]] and [[Split by|מפוצל לפי]] — tag, agent, channel, analysis (passed, did not pass, not analyzed), automation, status, severity, assignee, or day, week, month. A conversation with two tags counts under each.
- [[Only these|רק אלה]] — filters, all of which must hold: a tag is or is not, an agent, a channel, more or less than so many messages or seconds…

When an AI Agent analyzes its conversations (its Analysis tab), a dashboard can show how they do: the average score, filtered to that agent and drawn as a line by day, and the share that passed. An average score is of the conversations that were scored; one not analyzed is not a zero.

The range is the dashboard’s (today, 7, 30 or 90 days, this month, a year), changed at the top; a widget can keep its own. Days are Israel time. [[Edit|עריכה]] adds, changes, moves and removes widgets, with a live preview; [[Duplicate|שכפול]] makes any dashboard, the Overview included, your own to change.

> **Tip:** Ask an AI connected over MCP: “make me a dashboard of leads per day by channel and the lead rate per agent” — it builds it, and get_dashboard lets it read the numbers back to you.`,
  tasks: [
    {
      id: 'new',
      title: 'Make a new dashboard',
      steps: `1. Open [[Dashboards]] and press [[New dashboard|דשבורד חדש]].
2. Write its [[Name|שם]] and [[What it is for|למה הוא משמש]], and choose [[Who sees it|מי רואה אותו]]: [[Everyone in the organization|כל הארגון]] or [[Only me|רק אני]].
3. Press [[Save|שמירה]], then add widgets (below).

> **Tip:** To start from the built-in Overview, open it and press [[Duplicate|שכפול]]: the copy is yours to change.`,
    },
    {
      id: 'widget',
      title: 'Add a chart or a number to a dashboard',
      steps: `1. Open the dashboard and press [[Edit|עריכה]], then [[Add widget|הוספת ווידג׳ט]].
2. Write a [[Title|כותרת]] and choose [[Show as|תצוגה]]: a number, bars, a line, a pie or a table.
3. Under [[Of|של]], choose conversations, automation runs or issues.
4. Under [[Count|ספירה]], choose [[How many|כמה]], [[Percent of them|אחוז מהם]] (then say the part under [[Counted as the part|נספר כחלק]], such as tagged Lead), or [[Average|ממוצע]] and [[Average of|ממוצע של]] what (messages, length, analysis score…).
5. Choose [[Grouped by|מקובץ לפי]] and, if you like, [[Split by|מפוצל לפי]]: tag, agent, channel, analysis, day, week, month…
6. Under [[Only these|רק אלה]], press [[Add a filter|הוספת סינון]] to count only some (one agent, a channel, a tag).
7. Choose the [[Width|רוחב]] and, if it should differ from the dashboard's, its [[Range|טווח]]. The [[Preview|תצוגה מקדימה]] shows the result. Press [[Add|הוספה]], then [[Done|סיום]].`,
    },
    {
      id: 'score',
      title: 'Follow an AI Agent’s analysis score',
      steps: `1. Have the AI Agent analyze its conversations (see [Conversation analysis](#analysis/set-up)).
2. Open a dashboard › [[Edit|עריכה]] › [[Add widget|הוספת ווידג׳ט]], show it as a line, of conversations.
3. Under [[Count|ספירה]], choose [[Average|ממוצע]] of the score, group by day, and under [[Only these|רק אלה]] add a filter for that AI Agent. Press [[Add|הוספה]].`,
    },
    {
      id: 'range',
      title: 'Change the dates a dashboard shows',
      steps: `1. Open the dashboard.
2. Pick the range at the top: today, 7, 30 or 90 days, this month or a year. Days are Israel time.`,
    },
    {
      id: 'edit-delete',
      title: 'Move, change or remove widgets, or delete a dashboard',
      steps: `1. Open the dashboard and press [[Edit|עריכה]].
2. On a widget, [[Move earlier|הזזה אחורה]] / [[Move later|הזזה קדימה]] move it, [[Edit|עריכה]] changes it and [[Remove|הסרה]] takes it off. [[Settings|הגדרות]] renames the dashboard or changes who sees it.
3. To delete the dashboard, press the bin and confirm. The conversations, runs and issues stay.
4. Press [[Done|סיום]].`,
    },
  ],
};

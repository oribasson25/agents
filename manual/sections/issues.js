export default {
  id: 'issues',
  label: "Issues",
  title: "Issues",
  screen: 'issues',
  where: '[[Monitor|בקרה]] › [[Issues]]',
  who: 'Anyone who can see the AI Agent or automation the issue is about',
  keywords: ['bug', 'problem', 'ticket', 'fix', 'mistake', 'wrong answer', 'ISS', 'בעיה', 'בעיות', 'תקלה', 'באג', 'טעות', 'תשובה שגויה', 'כרטיס'],
  about: `Something somebody has to fix, noticed in a conversation or an automation run. Each issue has a number (\`ISS-0012\`), a title, a description, a **severity** (high, medium, low), a **status** (open, in progress, resolved, closed) and an assignee, and points at where it showed: a message, a run step, or a whole agent or automation.

### Opening one

- Hover a message in [[Interactions]] or in [[Manual tests]] and choose [[Issue|בעיה]].
- In an automation’s [[Runs|ריצות]], open a step and choose [[Open an issue about this step|פתיחת בעיה על הצעד]].
- [[New issue|בעיה חדשה]] on the Issues page, for something not tied to one message.
- A tag set to open issues opens one by itself.
- An AI connected over MCP: “open a high issue about message 3 of that conversation”.

### The Issues page

Tabs by status with their counts, filters by severity, agent and assignee, a search over titles, descriptions, quoted messages and numbers, and CSV export. Opening an issue shows the conversation around the message it is about; everything on it is changed in place. Closing keeps the record; deleting erases it (whoever opened it, or the organization’s admin).

Whoever may see an agent or an automation may read, open and update its issues. A new issue puts a dot on Issues in the sidebar of everyone else who may see it.

> **Tip:** One issue per cause. When the same mistake happens in many conversations, say so in one issue rather than opening one each time.`,
  tasks: [
    {
      id: 'from-message',
      title: 'Open an issue about a message',
      steps: `1. Open the conversation in [[Interactions]] (or a test in [[Manual tests]]), or a run of an automation.
2. Hover the message and press [[Issue|בעיה]] (for an automation, open the step and press [[Open an issue about this step|פתיחת בעיה על הצעד]]).
3. Write a [[Title|כותרת]] (“Quoted the wrong price for an installation”) and a [[Description|תיאור]] of what happened and what should have.
4. Pick the [[Severity|חומרה]] and, optionally, an [[Assignee|אחראי]]. Press [[Open issue|פתיחת בעיה]].`,
    },
    {
      id: 'new',
      title: 'Open an issue that is not about one message',
      steps: `1. Open [[Issues]] and press [[New issue|בעיה חדשה]].
2. Fill in the [[Title|כותרת]], [[Description|תיאור]], [[Severity|חומרה]] and [[Assignee|אחראי]], and press [[Open issue|פתיחת בעיה]].`,
    },
    {
      id: 'work',
      title: 'Take an issue, and mark it fixed',
      steps: `1. Open [[Issues]]. The tabs by status ([[Open|פתוחה]], [[In progress|בטיפול]], [[Resolved|נפתרה]], [[Closed|סגורה]], [[All|הכול]]) show their counts; filter by severity, AI Agent or assignee ([[Mine|שלי]]), or search.
2. Press the issue. [[Where it showed|איפה זה קרה]] shows the conversation around the message; [[Open the conversation|פתיחת השיחה]] opens all of it.
3. Change [[Status|סטטוס]], [[Severity|חומרה]] or [[Assignee|אחראי]] in place: set it to [[In progress|בטיפול]] while you work, and [[Resolved|נפתרה]] once fixed.`,
    },
    {
      id: 'auto',
      title: 'Have issues opened by themselves',
      steps: `1. Make or edit a tag (see [Make a tag](#tags/new)).
2. Tick [[Open an issue whenever it is put on|לפתוח בעיה בכל פעם שהיא מוצמדת]] and pick the severity. Each conversation or run it lands on opens an issue.`,
    },
    {
      id: 'export-delete',
      title: 'Export issues, or delete one',
      steps: `1. Open [[Issues]] and press [[Export CSV|ייצוא CSV]] to download the issues listed.
2. To delete one, open it and press [[Delete|מחיקה]]. It is gone for good; closing it keeps the record.`,
    },
  ],
};

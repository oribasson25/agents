export default {
  id: 'campaigns',
  label: "Call campaigns",
  title: "Call campaigns",
  screen: 'campaigns',
  where: '[[Channels|ערוצים]] › [[Call campaigns]]',
  who: 'The organization’s admin creates and starts them',
  keywords: ['outbound', 'call list', 'dialer', 'campaign', 'reminders', 'calling', 'do not call', 'קמפיין', 'קמפיין שיחות', 'שיחות יוצאות', 'חייגן', 'רשימת חיוג', 'לא להתקשר', 'תזכורות'],
  about: `A call campaign has one of your phone numbers call a list of people, and an AI Agent talks to each: appointment reminders, a follow-up on a request, a survey, a sale. The list is an Excel file, a table of the platform, or numbers you type. Each call’s outcome, a summary and what the agent noted down are kept per person, and, for a table, written back into the person’s row.

The agent runs each call as it is set up: its opening message and what its prompt says the call is for, in the voice of its [Voice call](#voice) tab. To change what it says, change the agent. A column of the list can fill the agent’s {{variables}} (the date of the appointment, the car type), so each call is about that person.

A campaign is saved as a draft: nobody is called until you start it. It calls only within its calling hours (Israel time), a few at a time, and tries again when there was no answer (two hours later) or a voicemail (the next day). Anyone on the organization’s **do-not-call** list is never called, and a person who asks on a call not to be called again is added to it.

> **Careful:** Real people get these calls, in your organization’s name, and every call costs money. A marketing campaign needs every person’s prior written consent (Israeli Communications Law, section 30A); you are asked to declare it before it starts.

An automation can also start a campaign (the [[Call campaign|קמפיין שיחות]] step) and go on once it is finished.`,
  tasks: [
    {
      id: 'new',
      title: 'Set up a call campaign',
      steps: `1. Have a phone number and an AI Agent ready: see [Add a phone number](#connections/phone-number). Test the agent with a call first.
2. Open [[Call campaigns]] and press [[New campaign|קמפיין חדש]].
3. Write its [[Name|שם]] (“Appointment reminders, December”).
4. Under [[Whom to call|למי להתקשר]], choose:
   - [[Upload Excel|העלאת אקסל]], press [[Choose a file|בחירת קובץ]], and pick the [[Phone column|עמודת טלפון]] (and a [[Name column (optional)|עמודת שם (לא חובה)]]);
   - [[Table|טבלה בפלטפורמה]], and pick the table and its phone column; what came of each call is written into the person's row;
   - [[Type numbers|הקלדת מספרים]], one a line, alone or with a name.
5. Pick the [[AI Agent|AI Agent]] and [[Call from|להתקשר מ]] (the number).
6. Under [[Variables|משתנים]], match each of the agent's {{variables}} to a column ([[The column of the same name|העמודה באותו שם]] is chosen when there is one).
7. Under [[Kind of call|סוג השיחה]], choose [[Service|שירות]] or [[Marketing|שיווק]].
8. Open [[Calling hours and attempts|שעות חיוג וניסיונות]] to set the hours for [[Sun–Thu|א׳–ה׳]], [[Friday|שישי]] and [[Saturday|שבת]], [[Calls at once|שיחות במקביל]] and [[Attempts per person|ניסיונות לכל אדם]].
9. Press [[Create draft|יצירת טיוטה]]. Nobody is called yet.`,
    },
    {
      id: 'start',
      title: 'Start, pause or resume a campaign',
      steps: `1. Open [[Call campaigns]] and press the campaign.
2. Press [[Start calling|להתחיל לחייג]]. Read how many people will be called, who is skipped (do-not-call, already called, unreadable numbers) and about what it costs.
3. For a marketing campaign, tick the consent declaration. Press [[Start calling|להתחיל לחייג]].
4. [[Pause|השהיה]] stops it calling; [[Resume|להמשיך]] goes on from where it stopped.`,
    },
    {
      id: 'results',
      title: 'Follow a campaign and download its results',
      steps: `1. Open [[Call campaigns]] and press the campaign.
2. The counts at the top show [[To call|בתור]], [[On a call|בשיחה]], [[Talked|דיברו]], [[Not reached|לא הושגו]] and [[Skipped|דולגו]]. Each person's row has the [[Status|סטטוס]], [[Outcome|תוצאה]], [[Summary|סיכום]] and [[Attempts|ניסיונות]]; open a call to read or hear it.
3. Press [[Download results (CSV)|הורדת תוצאות (CSV)]] for everything in a file.`,
    },
    {
      id: 'do-not-call',
      title: 'Add a number to the do-not-call list',
      steps: `1. Open [[Call campaigns]] and press [[Do not call|לא להתקשר]].
2. Type the number and press [[Add|הוספה]]. No campaign or automation will call it.
3. Numbers marked [[Asked on a call|ביקש בשיחה]] were added by the agent when the person asked. [[Remove|הסרה]] takes a number off.`,
    },
    {
      id: 'edit-delete',
      title: 'Change or delete a campaign',
      steps: `1. Open [[Call campaigns]] and press the campaign.
2. [[Edit|עריכה]] changes it; a new file or list replaces the numbers not called yet. Press [[Save|שמירה]].
3. [[Delete|מחיקה]] removes the campaign and its list of calls; what it wrote into a table stays.`,
    },
  ],
};

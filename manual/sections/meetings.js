export default {
  id: 'meetings',
  label: "Meetings",
  title: "Meetings",
  screen: 'meetings',
  where: 'Sidebar › [[Meetings]]',
  keywords: ['meeting', 'video call', 'video meeting', 'zoom', 'meet', 'teams', 'translation', 'translate', 'live translation', 'interpreter', 'transcript', 'summary', 'guest', 'share screen', 'recording', 'פגישה', 'פגישות', 'שיחת וידאו', 'תרגום', 'תרגום חי', 'מתורגמן', 'תמלול', 'סיכום פגישה', 'אורח', 'שיתוף מסך', 'הקלטה'],
  about: `Video meetings of up to 8 people and up to an hour, on a link you send. Whoever opens the link types their name and waits until you let them in; they need no account. Everyone is let in by the host, people of your own organization too.

Each meeting has four switches, and a switch that is off costs nothing:

- [[Transcript|תמלול]] — everything said is written down, with who said it and when.
- [[Live translation|תרגום חי]] — each person chooses, inside the meeting, whom to hear translated, into which language (Hebrew, English, Arabic, Russian or Spanish), and in a woman's or a man's voice, or as captions only. They hear the translation instead of the person's own voice. Tokens are spent only on the people someone chose to translate.
- [[Summary at the end|סיכום בסוף]] — once the meeting ends: a summary, what was decided, the tasks with who takes each, and the open questions.
- [[Record the sound|הקלטת השמע]] — the host's browser records the meeting's sound as MP3 while the host is in it. Free, and kept 30 days.

Transcripts, translation and summaries run on 8Legs tokens, charged to the host's organization, guests included. The video itself costs your organization nothing. Each meeting's [[Cost|עלות]] tab shows what it spent.

### In the meeting

The meeting opens in its own tab, in the browser's language (Hebrew or English). Along the bottom: microphone, camera, **Share screen** (from a computer; a phone can watch a shared screen but not share one), the side panel, and **Leave**. In the side panel:

- **Hearing and translation** — for each person: **Original**, **Translated voice** or **Translated captions**, the language, and **Woman** or **Man** for the voice. Each person's choices are their own. Headphones keep a translation from being heard again by the microphone.
- **People** — who is waiting, with **Let in**, **Not now** and **Remove**, and **Lock the meeting** so no one new can ask to join. Only the host sees these.
- **Transcript** — what was said so far, while [[Transcript|תמלול]] is on.
- **AI** — the host turns each switch on or off during the meeting; it takes hold for everyone at once.

A meeting ends when the host presses [[End for everyone|סיום לכולם]], when its hour is up (a warning comes 5 minutes before), or when no one has been in it for 5 minutes. A meeting that ended cannot be opened again.

> **Note:** The video minutes are shared by the whole platform each month. When they are almost used up, no new meeting can start until the 1st; one that is on can finish.

### From an AI (MCP)

Claude, or any AI connected over MCP, can make and read meetings: \`list_meetings\`, \`get_meeting\`, \`create_meeting\`, \`update_meeting\`, \`end_meeting\` and \`delete_meeting\`. Opening the meeting and letting people in stay with you, in the browser.`,
  tasks: [
    {
      id: 'new',
      title: 'Make a meeting and send its link',
      steps: `1. Open [[Meetings]] and press [[New meeting|פגישה חדשה]].
2. Write its [[Title|כותרת]]. [[When (optional)|מתי (לא חובה)]] is only for your list; the meeting starts when you open it.
3. Pick the [[Meeting language|שפת הפגישה]], the one you speak. The summary is written in it.
4. Switch [[Transcript|תמלול]], [[Live translation|תרגום חי]], [[Summary at the end|סיכום בסוף]] and [[Record the sound|הקלטת השמע]] on or off. With all of them off, the meeting uses no tokens at all.
5. Press [[Create meeting|יצירת פגישה]], then [[Copy link|העתקת קישור]] and send the link to the people you are meeting.`,
      keywords: ['new meeting', 'create meeting', 'meeting link', 'invite', 'פגישה חדשה', 'קישור לפגישה', 'הזמנה'],
    },
    {
      id: 'start',
      title: 'Start a meeting and let people in',
      steps: `1. Open [[Meetings]] and press [[Start|התחלה]] beside the meeting (or [[Join|כניסה]] if it is already on). It opens in a new tab.
2. Allow the microphone and the camera, check your name and press **Start the meeting**. The hour starts now.
3. When someone opens the link, a card shows their name: press **Let in**, or **Not now**. People who are waiting are also listed under **People** in the side panel.
4. To take someone out, press **Remove** beside their name. To let no one new ask, switch on **Lock the meeting**.
5. To end it, press **Leave** and choose [[End for everyone|סיום לכולם]]. Leaving alone keeps it going for the others.`,
      keywords: ['start meeting', 'host', 'let in', 'approve', 'admit', 'remove', 'lock', 'להתחיל פגישה', 'אישור משתתף', 'לאשר', 'הוצאה', 'נעילה'],
    },
    {
      id: 'join',
      title: 'Join a meeting from a link (for the people you invite)',
      steps: `1. Open the link. No account is needed.
2. Write **Your name**, pick **I speak** (the language you will speak), and allow the microphone and the camera.
3. Press **Ask to join** and wait until the host lets you in.
4. Use Chrome, Safari or Edge, on a computer or a phone. Sharing a screen takes a computer.`,
      keywords: ['guest', 'join meeting', 'join from link', 'אורח', 'להצטרף לפגישה'],
    },
    {
      id: 'translate',
      title: 'Hear someone translated into your language',
      steps: `1. In the meeting, open the side panel and its **Hearing and translation** tab.
2. Beside the person, choose **Translated voice** (you hear the translation instead of them) or **Translated captions** (you hear them and read the translation).
3. Pick the language under **Into**, and **Woman** or **Man** for the voice.
4. **Original** puts their own voice back. Your choices are yours alone: everyone picks their own.`,
      keywords: ['translate', 'translation', 'voice', 'captions', 'subtitles', 'תרגום', 'כתוביות', 'קול'],
    },
    {
      id: 'share-screen',
      title: 'Share your screen',
      steps: `1. In the meeting, on a computer, press **Share screen** and pick a screen, a window or a tab.
2. Everyone sees it large, phones too. Press **Stop sharing** to end it.`,
      keywords: ['share screen', 'screen share', 'present', 'שיתוף מסך'],
    },
    {
      id: 'switches',
      title: 'Turn the transcript, translation, summary or recording on or off',
      steps: `1. Before the meeting: open it under [[Meetings]], press [[Edit|עריכה]], change the switches and press [[Save|שמירה]].
2. During the meeting: open the side panel's **AI** tab and switch any of them; it takes hold for everyone at once. Only the host can.`,
      keywords: ['switch off', 'turn off', 'tokens', 'cost', 'לכבות', 'טוקנים', 'עלות'],
    },
    {
      id: 'after',
      title: 'Read the summary and the transcript, or download the recording',
      steps: `1. Open [[Meetings]] and press the meeting.
2. [[Summary|סיכום]] shows what was decided, the tasks and the open questions, a minute or so after it ended. [[Write it again|לכתוב מחדש]] writes it anew.
3. [[Transcript|תמלול]] has every line with who said it; [[Download .txt|הורדה כקובץ טקסט]] saves it.
4. [[People|משתתפים]] lists who asked to join, who came in and for how long. [[Recording|הקלטה]] plays the sound, with [[Download MP3|הורדת MP3]]. [[Cost|עלות]] shows the tokens it used.`,
      keywords: ['meeting summary', 'transcript', 'download', 'recording', 'tasks', 'decisions', 'סיכום פגישה', 'תמלול', 'הורדה', 'משימות', 'החלטות'],
    },
    {
      id: 'delete',
      title: 'Delete a meeting',
      steps: `1. Open the meeting under [[Meetings]] and press [[Delete|מחיקה]].
2. Confirm. Its transcript, summary and recording are deleted with it.`,
    },
    {
      id: 'livekit',
      title: 'Switch meetings on for the platform (LiveKit)',
      who: 'Platform admins',
      steps: `1. Make a project at cloud.livekit.io (the free plan is enough to start). In it, under Settings › Keys, make an API key.
2. Open [[Admin]] › [[Platform]] and find [[Meetings (LiveKit)|פגישות (LiveKit)]].
3. Paste the project's address (wss://…livekit.cloud), its API key and its API secret, and press [[Save|שמירה]]. LiveKit is asked about them first; keys it refuses are not saved.
4. [[Meeting minutes this month|דקות פגישה החודש]] shows how many are used. Set [[Minutes a month|דקות בחודש]] to your LiveKit plan's minutes; new meetings stop at 95% of them.`,
      keywords: ['livekit', 'enable meetings', 'meeting minutes', 'להפעיל פגישות', 'דקות פגישה'],
    },
  ],
};

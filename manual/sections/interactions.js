export default {
  id: 'interactions',
  label: "Interactions",
  title: "Interactions",
  screen: 'interactions',
  where: '[[Monitor|בקרה]] › [[Interactions]]',
  who: 'Everyone, for the AI Agents they can see',
  keywords: ['conversations', 'transcripts', 'chats', 'calls', 'history', 'search conversations', 'recording', 'download transcript', 'export csv', 'שיחות', 'תמלילים', 'היסטוריה', 'חיפוש שיחה', 'הקלטה', 'הורדת שיחה'],
  about: `A sidebar tab gathering every conversation your agents have had, on every channel.

### The columns

- [[AI Agent]] — which one answered
- [[Channel]] — Widget, WhatsApp, Phone call, Video call, App, Test chat, Recording…
- [[Started]], [[Duration]] and [[Messages]]
- [[Score|ציון]] — when the agent analyzes its conversations
- [[Opening message]] — the first thing said; pressing the row opens the whole conversation
- [[Tags|תגיות]] — and a red flag with a number when issues are open about it

### Filtering and search

The filters sit above the list: agent, channel, tag, score, date and length, and [[More filters]] for exact dates, seconds and messages. [[Search every message]] searches **the whole content of every message**, not just the preview. The column headings sort on click, and [[Clear filters]] resets everything.

### Tags and issues on a conversation

The tag filter keeps only the conversations with one tag. Opening a conversation shows the transcript in the platform’s chat look, and beside it a panel: its tags (who put each on, and the model’s reason), the issues about it, a one-line summary the model wrote when it tagged it, and the plain facts.

- **Hover a message** to copy it or open an issue about exactly that message. A message an issue is open about wears a red outline and the issue’s number under it.
- **+ beside** [[Tags|תגיות]] puts a tag on by hand; the ✕ beside one takes it off. Your choice wins: the model never puts back a tag you took off.

### A link to one conversation

Every conversation has an ID of its own, ten letters and digits such as \`k7m2x9q4ab\`, shown beside its date when it is open, and a link made of it: \`…/app#conversation/k7m2x9q4ab\`. [[Copy link|העתקת קישור]] at the top of an open conversation copies the link, and while a conversation is open the address bar shows the same link. Whoever opens it, after signing in, lands in Interactions with that conversation open. It works for anyone who can see that AI Agent; for anyone else it says the conversation is not there.

The ID is not the conversation’s internal id: that one carries the caller’s phone number on a call or WhatsApp, so it never goes in a link. The search box finds a conversation by its ID, and over MCP \`get_conversation\` takes the ID or the whole link, so you can paste a link to an assistant and ask about it.

### Downloading a conversation

[[Download|הורדה]] at the top of an open conversation keeps it as files, named after the AI Agent, the date and time, and the conversation’s ID (never the caller’s number):

- **Transcript (.txt)**, for every conversation: a few lines about it (the AI Agent, the channel, when it started and how long it was, its ID and link), then who said what. A call’s lines carry the time into the call, and an answer the caller cut off says so; a chat’s carry the time of day. Tool calls are left out. It is plain UTF-8, so Hebrew opens right in any editor.
- **Recording**, where there is one: a phone call’s (.mp3, both sides) once the call is over, and a recording sent to a recording analyzer, in the format it was sent in, while it is kept (two days). While a call is still on, or when there is no recording, the item is greyed and says why. Twilio finishes a call’s recording a minute or two after it ends; asked for sooner, it says it is not ready yet.

Website voice chats, the demo on the site and the Test panel are not recorded, so they have a transcript only. Over MCP, \`get_phone_call\` and \`get_recording_analysis\` give a link that downloads the recording.`,
  tasks: [
    {
      id: 'find',
      title: 'Find a conversation',
      steps: `1. Open [[Interactions]].
2. Type in [[Search every message]]: it searches the whole text of every message, and finds a conversation by its ID too.
3. Narrow the list with [[All AI Agents]], [[All channels]], [[Any tag|כל תגית]], [[Any score|כל ציון]], [[Any date]] and [[Any length]]. [[More filters]] adds dates, seconds and a minimum of messages; [[Clear filters]] resets them.
4. Press a column heading ([[Started]], [[Duration]], [[Messages]], [[Score|ציון]]) to sort by it.
5. Press a row to open the conversation.`,
    },
    {
      id: 'read',
      title: 'Read a conversation, with what the agent did',
      steps: `1. Open it from [[Interactions]].
2. [[Conversation|שיחה]] shows who said what, with each tool the agent ran (press one to see what it was given and returned) and any handoff to another agent.
3. Beside it, the panel shows the conversation's facts ([[Channel|ערוץ]], [[Started|התחילה]], [[Length|משך]], for a call the [[Caller|מתקשר]] and the recording), its tags and issues.
4. [[Analysis|ניתוח]] shows its summary, goals and score; [[KV]] what the agent noted down.`,
    },
    {
      id: 'link',
      title: 'Send someone a link to a conversation',
      steps: `1. Open the conversation in [[Interactions]].
2. Press [[Copy link|העתקת קישור]] at the top. Whoever can see that AI Agent opens it with the link, after signing in.
3. To copy just its ID, press the [[ID|מזהה]] in the panel.`,
    },
    {
      id: 'download',
      title: 'Download a conversation’s transcript or recording',
      steps: `1. Open the conversation in [[Interactions]].
2. Press [[Download|הורדה]] at the top and choose [[Transcript (.txt)|תמלול (.txt)]] or the recording. A phone call's recording is ready a minute or two after it ends, and kept for two days.`,
    },
    {
      id: 'export',
      title: 'Export the list of conversations to a spreadsheet',
      steps: `1. Open [[Interactions]] and filter it down to what you want.
2. Press [[Export CSV]]. It downloads the conversations listed.`,
    },
    {
      id: 'issue',
      title: 'Open an issue about a conversation or one message',
      steps: `1. Open the conversation in [[Interactions]].
2. For the whole conversation, press [[Open an issue about this conversation|פתיחת בעיה על השיחה]]; for one message, hover it and press the flag.
3. Write what is wrong, pick the severity and save. It shows in [Issues](#issues), linked to the conversation.`,
    },
  ],
};

export default {
  id: 'analyzers',
  label: "Recording analyzers",
  title: "Recording analyzers",
  tab: 'api',
  where: '[[AI Agents]] › [[New AI Agent]] › [[Recording analyzer|מנתח הקלטות]]; then its [[Analysis]] and [[API]] tabs',
  who: 'Anyone who may make AI Agents',
  keywords: ['recording', 'call recording', 'transcript', 'transcribe', 'call center', 'quality', 'speech analytics', 'API key', 'הקלטה', 'הקלטות', 'תמלול', 'מוקד', 'ניתוח שיחות טלפון', 'בקרת איכות'],
  about: `A recording analyzer is an AI Agent that does not chat. Your own systems — a call center, a CRM, a phone exchange — send it **recordings of calls, or transcripts**, over its API. It transcribes each one with the speakers told apart, works out which of them is your representative, and gives it the same analysis a chatbot’s conversations get: a summary, your success goals and a score from 0 to 100.

### Making one

- [[AI Agents]] › [[New AI Agent]] › [[Recording analyzer|מנתח הקלטות]].
- On its [[Analysis]] tab: its name, how recordings are transcribed (the model, the language, who the representative is, and words the recordings use so they are spelled right), the summary instructions, the success goals and the pass mark — as described under Conversation analysis.
- It has a draft like any agent: recordings sent with the key are analyzed by the **published** version, so publish once it is right. A recording you try from its API tab uses the draft.

### Its API

- On its [[API]] tab: its address, \`{origin}/api/analyze/<its id>\`, and [[Make a key|יצירת מפתח]]. The key is shown once; keep it in your system’s secrets. A new key stops the old one.
- Send \`Authorization: Bearer <key>\` and a JSON body with one of: \`audioUrl\` (a link to the file), \`transcript\` (lines like \`Agent: …\` / \`Customer: …\`, or \`נציג:\` / \`לקוח:\`, or any names), or \`upload\` to send the file itself in parts of 2 MB.
- Optional: \`externalId\` (your own id: sending it again gives back the first result), \`metadata\` (your fields, shown on the conversation), \`occurredAt\`, \`language\` and \`callbackUrl\`.
- It takes about a minute. The result is posted to your callbackUrl, signed with \`X-8Legs-Signature\` (an HMAC-SHA256 with the callback secret on the API tab), or ask for it with \`GET ?job=<id>\` or \`?externalId=<id>\`.
- Up to 50 MB a recording — MP3, WAV, M4A, OGG/Opus, FLAC, WebM or AAC — and 60 a minute.

### Where you see it

- Every recording becomes a conversation in [[Interactions]], channel “Recording”, with its transcript, the recording itself to listen to, your metadata in its KV tab, and its Analysis tab.
- The recording is kept for **two days**, then deleted; the transcript and the analysis stay.
- The API tab lists the latest recordings with their scores; through MCP, create_recording_analyzer, analyze_recording and get_recording_analysis.

> **Tip:** Transcription runs on 8Legs tokens, about $0.10 an hour of audio, listed as “Recording transcription”; the analysis is one call on your organization’s model. An organization on its own model key can send transcripts, not audio.`,
  tasks: [
    {
      id: 'new',
      title: 'Make a recording analyzer',
      steps: `1. Open [[AI Agents]] and press [[New AI Agent]].
2. Press [[Recording analyzer|מנתח הקלטות]].
3. On its [[Analysis]] tab, under [[Transcription|תמלול]], pick the [[Model|מודל]] and [[Language|שפה]], describe [[Who the representative is|מי הנציג]] (“A service representative of the clinic; answers the phone in its name”), and list [[Words the recordings use|מילים שמופיעות בהקלטות]] so they are spelled right.
4. Write the summary instructions, the success goals and the pass mark, as for a chatbot (see [Conversation analysis](#analysis/set-up)).
5. Try a recording (below), then [publish](#branches/publish): recordings sent with the key are analyzed by the published version.`,
    },
    {
      id: 'try',
      title: 'Try a recording or a transcript by hand',
      steps: `1. Open the analyzer › [[API]].
2. Under [[Try a recording|לנסות הקלטה]], choose a file (or paste a transcript) and press [[Analyze|לנתח]].
3. About a minute later it shows under [[Latest recordings|הקלטות אחרונות]] with its score. Open it to read the transcript, the summary and each goal.`,
    },
    {
      id: 'key',
      title: 'Make an API key so your system can send recordings',
      steps: `1. Open the analyzer › [[API]].
2. Copy its [[Address|כתובת]].
3. Under [[Key|מפתח]], press [[Make a key|יצירת מפתח]] and copy it at once: it is shown only this time. Keep it in your system's secrets.
4. Under [[How to call it|איך קוראים לו]], pick [[A link|קישור]], [[A file|קובץ]] or [[A transcript|תמלול]] for a ready example, and [[The result|התוצאה]] for what comes back.
5. If your system takes a callback, press [[Show the secret|להציג את הסוד]] under [[Callback signature|חתימת callback]] and check each callback with it ([[Check a callback|בדיקת callback]] shows how).

> **Careful:** [[Make a new key|מפתח חדש]] stops the old key at once. [[Turn the API off|לכבות את ה-API]] stops every key.`,
    },
    {
      id: 'results',
      title: 'See the analyzed recordings',
      steps: `1. Open [[Interactions]] and filter by the channel Recording (or open the analyzer › [[API]] › [[Latest recordings|הקלטות אחרונות]]).
2. Open one: its transcript with the speakers, the recording to listen to (kept for two days), your metadata in its [[KV]] tab, and its [[Analysis|ניתוח]] tab.`,
    },
  ],
};

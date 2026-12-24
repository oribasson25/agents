export default {
  id: 'voice',
  label: "Voice call",
  title: "Voice and phone calls (AI Agent tab)",
  tab: 'voice',
  where: '[[AI Agents]] › open an AI Agent › [[Voice call]]',
  who: 'Anyone with edit access to the AI Agent',
  keywords: ['voice', 'phone', 'call', 'speak', 'accent', 'pronounce', 'keypad', 'DTMF', 'interrupt', 'text to speech', 'speech to text', 'קול', 'שיחה קולית', 'טלפון', 'הגייה', 'ניקוד', 'מקלדת', 'קטיעה', 'קריין'],
  about: `How the AI Agent sounds and behaves on a call: on the [[Voice call]] tab's own test call, in the video call, and on a real phone number. The left side holds the settings; the right side is a live call with the draft, in your browser, to hear each change.

The agent speaks and thinks with the same prompt, skills, tools and knowledge as in a chat. What is set here is only the call: the voice, the models that hear and speak, the language and pace, the model that answers on calls, sounds, and the call’s rules (who speaks first, cutting in, the keypad). Like every other setting it lands on the draft, so publish to have callers hear it.

A real phone number is connected to the agent in [Connections](#connections/phone-number). Hanging up (end_call) and passing the call to a person (transfer_call) are tools: see [Let it end a call](#tools/end-call) and [Let it transfer a call](#tools/transfer-call).

> **Tip:** Every test call is saved in [[Manual tests]], with its recording, so you can listen to it again.`,
  tasks: [
    {
      id: 'test-call',
      title: 'Talk to the AI Agent out loud',
      steps: `1. Open the AI Agent › [[Voice call]].
2. Press [[Start a call|התחלת שיחה]] and allow the microphone when the browser asks.
3. Talk. It answers as soon as you pause; you can cut in while it speaks. Headphones help it hear you over itself.
4. [[Mute|השתק]] stops it hearing you; [[End call|סיום שיחה]] hangs up. The call is saved in [[Manual tests]].`,
    },
    {
      id: 'voice',
      title: 'Choose its voice',
      steps: `1. Open the AI Agent › [[Voice call]].
2. Under [[Voice|קול]], choose whether it [[Speaks as|מדבר/ת בתור]] [[A woman|אישה]] or [[A man|גבר]]. In Hebrew it also speaks of itself in that form, in chats too.
3. Narrow the list with [[Speaks|מדבר]] (the language) and [[Provider|ספק]], or type in the search box to find a voice by name or style.
4. Press [[Hear it|האזנה]] on a voice to hear a sample, and press the voice to pick it. The link under the list shows more voices.
5. Try it in a test call, then publish.`,
    },
    {
      id: 'language-pace',
      title: 'Set the call’s language and speed',
      steps: `1. Open the AI Agent › [[Voice call]] › [[Language and pace|שפה וקצב]].
2. Under [[The call is in|השיחה ב]], choose [[Hebrew|עברית]], [[English|אנגלית]] or [[Either|כל שפה]].
3. Under [[Pace|קצב]], choose [[Slower|איטי]], [[Normal|רגיל]] or [[Faster|מהיר]].
4. Publish to have callers hear it.`,
    },
    {
      id: 'pronunciation',
      title: 'Fix a word it says wrong',
      steps: `1. Open the AI Agent › [[Voice call]] › [[Pronunciation|הגייה]] and press [[＋ Add a word|＋ הוספת מילה]].
2. In [[The word, as written|המילה, כמו שנכתבת]], write the word as the agent writes it.
3. In [[Say it as|להגיד כך]], write how to say it: with nikud, spelled the way it sounds, or in other letters.
4. Compare [[How the agent says it without this|איך הסוכן אומר את זה בלי התיקון]] and [[How the agent will say it|איך הסוכן יגיד את זה]]. If nothing changed, the voice ignores nikud: spell it by its sound instead.
5. Keep [[Also after ו/ה/ב/כ/ל/מ/ש|גם אחרי ו/ה/ב/כ/ל/מ/ש]] ticked so “ובסון” is fixed too.
6. To hear a whole sentence, write it under [[Hear a sentence the way the agent will say it|לשמוע משפט כמו שהסוכן יגיד אותו]] and press [[Hear|השמעה]]. Publish when it sounds right. The transcript keeps the word as written.`,
    },
    {
      id: 'gender-words',
      title: 'Change the words it says differently to a man and to a woman',
      steps: `1. Open the AI Agent › [[Voice call]] › [[Pronunciation|הגייה]], and find [[Said to a man or to a woman|לפי מי שמדברים איתו]].
2. Press [[Show the words|הצגת המילים]]. Each row has a [[Word|מילה]], how it is said [[To a man|לגבר]] and [[To a woman|לאישה]].
3. Change a row, press [[＋ Add a word|＋ הוספת מילה]] for a new one, or [[Remove|הסרה]]. Hear each with [[Hear it said to a man|לשמוע איך זה נאמר לגבר]] / [[Hear it said to a woman|לשמוע איך זה נאמר לאישה]].
4. [[Back to the fixed set|החזרה לסט הקבוע]] undoes your changes. Publish when done.`,
    },
    {
      id: 'speech-models',
      title: 'Change the models that speak and hear',
      steps: `1. Open the AI Agent › [[Voice call]] › [[Speech models|מודלים של דיבור]].
2. Pick [[Speaks with (text to speech)|מקריא עם (טקסט לדיבור)]] and [[Hears with (speech to text)|שומע עם (דיבור לטקסט)]]. Under each, its price and how fast it starts.
3. On phone lines, switch on [[Check short answers against the conversation|לבדוק תשובות קצרות מול השיחה]]: a short answer is heard a second time by a model that knows the question, about a second slower but far fewer mistakes.
4. Under [[Model on calls|המודל בשיחות]], pick [[Which model answers on calls|איזה מודל עונה בשיחות]]. Calls run on a quick model of their own; prices are per million tokens.
5. Test a call and publish.`,
    },
    {
      id: 'sounds',
      title: 'Add a sound while it thinks, or office noise',
      steps: `1. Open the AI Agent › [[Voice call]] › [[Sounds on the call|צלילים בשיחה]].
2. Under [[While the agent thinks|בזמן שהסוכן חושב]], choose [[Silence|שקט]], [[Typing|הקלדה]] or [[Paper|דפדוף נייר]] ([[Hear it|האזנה]] plays it).
3. Under [[Office noise during the whole call|רעש משרד לאורך כל השיחה]], choose [[Off|כבוי]], [[Weak|חלש]], [[Medium|בינוני]] or [[Strong|חזק]].
4. Publish.`,
    },
    {
      id: 'call-rules',
      title: 'Choose who speaks first and whether the caller can cut in',
      steps: `1. Open the AI Agent › [[Voice call]] › [[On the call|במהלך השיחה]].
2. Under [[Who speaks first|מי מדבר ראשון]], choose [[The agent: its opening message|הסוכן: הודעת הפתיחה]] or [[The caller|המתקשר]]. The opening message is written in [[Configuration]] (see [Set its opening message](#configuration/identity)).
3. Under [[The caller can cut the agent off|המתקשר יכול לקטוע את הסוכן]], choose [[Any time|בכל רגע]], [[Not during the opening|לא בזמן הפתיחה]] or [[Never|אף פעם]].
4. Publish.`,
    },
    {
      id: 'keypad',
      title: 'Let callers type numbers on the keypad',
      steps: `1. Open the AI Agent › [[Voice call]] › [[On the call|במהלך השיחה]].
2. Switch on [[Callers can type on the keypad|המתקשר יכול להקיש במקלדת]].
3. Choose the [[End key|מקש סיום]]: [[# Pound|# סולמית]] or [[* Star|* כוכבית]]. Without it, what was typed is sent after 6 seconds of no key.
4. Say in the base prompt or a skill when to ask for it: “Ask for the ID number and tell the caller to type it and press pound.”
5. Publish. The agent gets exactly the digits typed.`,
    },
  ],
};

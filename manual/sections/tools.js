export default {
  id: 'tools',
  label: 'Tools',
  title: 'Tools (AI Agent tab)',
  tab: 'tools',
  where: '[[AI Agents]] › open an AI Agent › [[Tools]] (the list of tools opens under it in the left rail)',
  who: 'Anyone with edit access to the AI Agent; shared tools: whoever may edit them in the organization',
  keywords: ['tool', 'python', 'function', 'api', 'code', 'send_email', 'gmail', 'transfer', 'hang up', 'shared tool', 'mcp', 'כלי', 'טול', 'קוד', 'פייתון', 'מייל', 'העברת שיחה'],
  about: `Tools are what an AI Agent does beyond talking. The left rail, under [[Tools]], lists them in four groups:
- [[Built-in]] — \`send_email\` (sends from a Gmail account connected to this AI Agent), \`end_call\` (hangs up once the goodbye is heard), \`transfer_call\` (passes a phone call to another number or extension), \`transfer_to_agent\` (hands the conversation, with everything it knew, to another AI Agent of the organization) and \`ask_agent\` (asks another AI Agent in the background).
- [[Python tools]] — this AI Agent's own code.
- [[Organization (shared)|של הארגון (משותפים)]] — Python tools the organization keeps once, which every AI Agent of it has (live at once, no draft). An AI Agent's own tool of the same name wins.
- [[MCP servers|שרתי MCP]] — the organization's connected MCP servers (see [MCP servers](#mcp-servers)): switch one on, and leave out any of its tools.

### Python tools — the contract

The code runs in an isolated function and must define \`run\`:

\`\`\`
import os
import urllib.request, json

def run(**kwargs):
    city = kwargs.get("city", "")
    key  = os.environ.get("WEATHER_KEY", "")
    url  = f"https://api.example.com/w?city={city}&key={key}"
    try:
        with urllib.request.urlopen(url, timeout=10) as r:
            data = json.loads(r.read())
        return f"{data['temp']}°C, {data['desc']}"
    except Exception as e:
        return f"Could not fetch the weather: {e}"
\`\`\`

- Declared [[Parameters]] arrive as \`kwargs\`; what \`run\` returns goes to the model as the result.
- The standard library is there, plus what you list under Packages (pip, comma-separated).
- There is no lasting disk; outbound HTTPS is allowed. Return a readable error rather than raising.
- [[Environment Variables]] are key–value pairs the code reads with \`os.environ["KEY"]\`. The organization's [global variables](#variables) are there too. The assistant is given their names, never their values.

### When it runs

The model calls a tool by itself when the conversation needs it; mention it as \`@tool_name\` in a prompt to steer it. A tool can also run [[When a conversation starts|כשהשיחה מתחילה]] (with the caller's number, the WhatsApp name, the channel or a set value as its inputs), and on a voice call it can say a sentence [[On voice calls, if it takes a while|בשיחה קולית, אם הוא לוקח זמן]].

### Gmail for send_email

Each AI Agent sends from its own connected Gmail. The platform asks Google only to send (it cannot read, search or delete mail). While the platform's Google app is in Google's testing mode, only addresses added as test users can connect, and Google ends the connection every seven days; reconnect when it stops.

> **Careful:** Renaming a tool after mentioning it in a prompt breaks the mention: change the prompt too.`,
  tasks: [
    {
      id: 'add',
      title: 'Add a Python tool',
      keywords: ['new tool', 'api call', 'integration', 'כלי חדש', 'אינטגרציה'],
      steps: `1. Open the AI Agent › [[Tools]].
2. Press [[＋ New tool]] in the left rail.
3. In the panel on the right, fill in [[Name]] (\`snake_case\`, the name the model calls) and [[Description]] (when to use it).
4. Under [[Parameters]], press [[＋ Add param]] for each input: its name, type and a description for the model.
5. Write the code in the middle: a \`def run(**kwargs)\`. Or press [[Ask AI|שאל AI]] beside [[Code|קוד]] and describe what it should do.
6. List pip packages under Packages, and keys under [[Environment Variables]].
7. Try it: see [Run a tool to check it](#tools/run).
8. Mention it in the base prompt or a skill (\`@tool_name\`), test the AI Agent, then publish.`,
    },
    {
      id: 'run',
      title: 'Run a tool to check it',
      steps: `1. Open the AI Agent › [[Tools]] and pick the tool in the left rail.
2. In the panel under the code, on [[Input]], fill in a value for each parameter.
3. Press [[Run]]. The panel switches to [[Output]] when it worked, or [[Errors]] when it did not; a coloured dot marks which.
4. Fix and run again. The tool runs for real: requests it sends are sent.`,
    },
    {
      id: 'secrets',
      title: 'Give a tool an API key',
      keywords: ['secret', 'api key', 'env', 'מפתח', 'סוד'],
      steps: `1. If several tools or AI Agents need it, put it in [Global variables](#variables/add) instead, once.
2. Otherwise, open the AI Agent › [[Tools]], pick the tool, and under [[Environment Variables]] add a [[KEY]] and its [[value]].
3. In the code read it with \`os.environ["KEY"]\`.`,
    },
    {
      id: 'on-start',
      title: 'Run a tool as every conversation starts',
      keywords: ['crm lookup', 'caller', 'start', 'בתחילת שיחה'],
      steps: `1. Open the AI Agent › [[Tools]] and pick one of its own Python tools.
2. Under [[When a conversation starts|כשהשיחה מתחילה]], choose [[Run it by itself|להריץ לבד]] instead of [[Don't run it|לא להריץ]].
3. For each parameter, pick what it gets: [[Caller's phone number|מספר הטלפון של הפונה]], [[Name on WhatsApp|השם בוואטסאפ]], [[Channel|ערוץ]], [[Conversation id|מזהה השיחה]] or [[A set value|ערך קבוע]].
4. Its answer is in front of the AI Agent from the first turn (a customer looked up by their number, say).`,
    },
    {
      id: 'announce',
      title: 'Say something on a call while a slow tool runs',
      steps: `1. Open the AI Agent › [[Tools]] and pick the tool.
2. Under [[On voice calls, if it takes a while|בשיחה קולית, אם הוא לוקח זמן]], choose [[A set sentence|משפט קבוע]] (said word for word) or [[AI writes it|AI מנסח]] (optionally say what to mention), instead of [[Say nothing|לא לומר כלום]].
3. Set [[After|אחרי]] how many [[seconds|שניות]] it is said, if the tool is still running by then.`,
    },
    {
      id: 'email',
      title: 'Let an AI Agent send email (send_email and Gmail)',
      keywords: ['gmail', 'email', 'מייל', 'ג׳ימייל'],
      steps: `1. Open the AI Agent › [[Tools]] and press \`send_email\` under [[Built-in]].
2. Switch on [[Available to the AI Agent]].
3. Under [[Gmail account]], press [[Connect Gmail]]. Google opens: pick the account and allow. You come back to the same screen, which shows the connected address.
4. Tell it in the prompt when to send email. Publish.
5. [[Disconnect]] removes the connection at once.`,
    },
    {
      id: 'end-call',
      title: 'Let an AI Agent hang up a call',
      steps: `1. Open the AI Agent › [[Tools]] and press \`end_call\` under [[Built-in]].
2. Switch on [[Available to the AI Agent|זמין ל-AI Agent]]. It hangs up once its goodbye has been heard, on voice and phone calls.`,
    },
    {
      id: 'transfer-call',
      title: 'Let an AI Agent transfer a phone call to a person or a department',
      keywords: ['transfer', 'human', 'representative', 'extension', 'העברה לנציג', 'שלוחה'],
      steps: `1. Open the AI Agent › [[Tools]] and press \`transfer_call\` under [[Built-in]].
2. Switch on [[Available to the AI Agent|זמין ל-AI Agent]].
3. Under [[Destinations|יעדים]], press [[＋ Add a destination|＋ הוספת יעד]] and fill in [[Name|שם]], [[Phone number|מספר טלפון]], optionally an [[Extension|שלוחה]], and [[When to transfer here|מתי להעביר לכאן]].
4. Publish. On a phone call it passes the call on; a voice call in the editor only shows where it would go.`,
    },
    {
      id: 'handoff',
      title: 'Let an AI Agent pass the conversation to, or ask, another AI Agent',
      keywords: ['handoff', 'transfer to agent', 'ask agent', 'העברה לסוכן', 'סוכן אחר'],
      steps: `1. Open the AI Agent › [[Tools]] and press \`transfer_to_agent\` (to hand the conversation over, with everything it knew) or \`ask_agent\` (to ask in the background and answer itself) under [[Built-in]].
2. Switch on [[Available to the AI Agent|זמין ל-AI Agent]].
3. Press [[＋ Add an AI Agent|＋ הוספת AI Agent]] and pick one, then fill in [[When to pass the conversation to it|מתי להעביר אליו]] (or [[What to ask it|על מה לשאול אותו]]).
4. Publish. Once handed over, the other AI Agent carries on in its own voice and does not hand it back.`,
    },
    {
      id: 'shared',
      title: 'Make a tool every AI Agent of the organization has (shared tool)',
      steps: `1. Open any AI Agent › [[Tools]].
2. Under [[Organization (shared)|של הארגון (משותפים)]] in the left rail, press [[＋ New shared tool|＋ טול משותף חדש]].
3. Write it like any Python tool. A change applies to every AI Agent at once, with no draft.
4. To keep it from one AI Agent, open that AI Agent, pick the tool and switch off [[On for this agent|פעיל בסוכן הזה]].`,
    },
    {
      id: 'mcp',
      title: "Give an AI Agent an MCP server's tools",
      steps: `1. The organization's admin connects the server first, on the [[MCP]] screen (see [Connect an MCP server](#mcp-servers/connect)).
2. Open the AI Agent › [[Tools]], and under [[MCP servers|שרתי MCP]] in the left rail press the server.
3. Switch on [[Available to the AI Agent|זמין ל-AI Agent]], and under [[Its tools|הכלים שלו]] untick any it should not use (those that delete are marked [[deletes|מוחק]]).
4. Publish.`,
    },
    {
      id: 'delete',
      title: 'Delete a tool',
      steps: `1. Open the AI Agent › [[Tools]] and pick the tool.
2. Press the bin ([[Delete tool]]) and confirm. Take its \`@name\` out of the prompts, then publish.`,
    },
  ],
};
